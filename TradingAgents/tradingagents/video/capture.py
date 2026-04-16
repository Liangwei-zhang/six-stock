from __future__ import annotations

import asyncio
from pathlib import Path
import shutil

from .package_io import load_scene_manifest, resolve_package_paths, write_json


ANCHOR_ALIASES: dict[str, tuple[str, ...]] = {
    "执行决策": ("执行决策", "Executive Decision"),
    "市场报告": ("市场报告", "Market Report"),
    "情绪报告": ("情绪报告", "Sentiment Report"),
    "新闻报告": ("新闻报告", "News Report"),
    "基本面报告": ("基本面报告", "Fundamentals Report"),
    "投资计划与辩论整合": (
        "投资计划与辩论整合",
        "Investment Plan and Debate Integration",
        "Investment Debate",
        "Investment Plan",
    ),
}

CAPTURE_FONT_STYLE = """
@import url('https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@400;500;600;700&family=Noto+Serif+SC:wght@500;600;700&display=swap');

body,
article.report,
article.report * {
    font-family: "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "WenQuanYi Micro Hei", "Source Han Sans SC", "Segoe UI", "Avenir Next", sans-serif !important;
}

h1,
h2,
h3,
h4,
article.report h1,
article.report h2,
article.report h3,
article.report h4 {
    font-family: "Noto Serif SC", "Songti SC", "STSong", "SimSun", "Source Han Serif SC", Georgia, "Times New Roman", serif !important;
}
"""

CAPTURE_MARK_STYLE = """
[data-video-anchor='true'] {
    outline: 4px solid rgba(180, 90, 54, 0.88);
    background: rgba(180, 90, 54, 0.08);
    border-radius: 8px;
    scroll-margin-top: 120px;
}
[data-video-focus='true'] {
    outline: 3px solid rgba(33, 80, 166, 0.76);
    background: rgba(33, 80, 166, 0.08);
    border-radius: 8px;
}
"""


def capture_package_screenshots(
    package_dir: str | Path,
    *,
    html_report_url: str | None = None,
    width: int = 1920,
    height: int = 1080,
    top_padding: int = 120,
    shot_padding: int = 24,
    overwrite: bool = False,
) -> list[Path]:
    return asyncio.run(
        _capture_package_screenshots_async(
            package_dir,
            html_report_url=html_report_url,
            width=width,
            height=height,
            top_padding=top_padding,
            shot_padding=shot_padding,
            overwrite=overwrite,
        )
    )


async def _capture_package_screenshots_async(
    package_dir: str | Path,
    *,
    html_report_url: str | None,
    width: int,
    height: int,
    top_padding: int,
    shot_padding: int,
    overwrite: bool,
) -> list[Path]:
    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        raise RuntimeError(
            "Playwright is required for scene screenshots. Install the video extras and run `python -m playwright install chromium`."
        ) from exc

    manifest = load_scene_manifest(package_dir)
    paths = resolve_package_paths(package_dir)
    paths.captures_dir.mkdir(parents=True, exist_ok=True)
    source_url = _resolve_html_source(manifest=manifest, paths=paths, html_report_url=html_report_url)

    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(headless=True)
        page = await browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1)
        await page.goto(source_url, wait_until="networkidle")
        await page.locator("article.report").wait_for(timeout=30000)
        await page.add_style_tag(content=CAPTURE_FONT_STYLE)
        await page.evaluate(
            """
            async () => {
                if (document.fonts && document.fonts.ready) {
                    try {
                        await document.fonts.ready;
                    } catch (_) {
                        // Continue even when remote font fetching is blocked.
                    }
                }
            }
            """
        )
        await page.add_style_tag(content=CAPTURE_MARK_STYLE)

        captured_paths: list[Path] = []
        capture_entries: list[dict[str, object]] = []

        for scene in manifest.get("scenes", []):
            scene_index = int(scene["index"])
            primary_output_path = paths.captures_dir / f"scene-{scene_index:02d}.png"

            for shot in _iter_scene_shots(scene):
                shot_index = int(shot.get("shot_index", 1))
                output_path = paths.captures_dir / f"scene-{scene_index:02d}-shot-{shot_index:02d}.png"

                await _clear_capture_marks(page)
                anchor_box = await _position_page_for_capture(
                    page,
                    capture_item=shot,
                    top_padding=top_padding,
                )
                focus_boxes = await _highlight_focus_targets(
                    page,
                    shot.get("focus_targets", []),
                    anchor_box=anchor_box,
                )
                crop_rect = _compute_crop_rect(
                    viewport_width=width,
                    viewport_height=height,
                    anchor_box=anchor_box,
                    focus_boxes=focus_boxes,
                    crop_bias=str(shot.get("crop_bias") or scene.get("crop_bias") or "center"),
                    capture_mode=str(shot.get("capture_mode") or scene.get("capture_mode") or "focus"),
                    motion_strength=float(shot.get("motion_strength") or scene.get("motion_strength") or 0.16),
                    shot_padding=shot_padding,
                )

                if overwrite or not output_path.exists():
                    await page.screenshot(path=str(output_path), full_page=False, animations="disabled")
                if shot_index == 1 and (overwrite or not primary_output_path.exists()):
                    shutil.copy2(output_path, primary_output_path)

                captured_paths.append(output_path)
                capture_entries.append(
                    {
                        "sceneIndex": scene_index,
                        "sceneTitle": scene["title"],
                        "shotIndex": shot_index,
                        "shotLabel": shot.get("label") or f"Shot {shot_index}",
                        "path": str(output_path),
                        "previewPath": str(primary_output_path),
                        "sourceUrl": source_url,
                        "viewport": {"width": width, "height": height},
                        "captureMode": shot.get("capture_mode") or scene.get("capture_mode") or "focus",
                        "cameraProfile": shot.get("camera_profile") or scene.get("camera_profile") or "editorial_card",
                        "cameraMove": shot.get("camera_move") or scene.get("camera_move") or "focus_push",
                        "cropBias": shot.get("crop_bias") or scene.get("crop_bias") or "center",
                        "motionStrength": float(shot.get("motion_strength") or scene.get("motion_strength") or 0.16),
                        "focusTargets": list(shot.get("focus_targets") or []),
                        "anchorBox": anchor_box,
                        "focusBoxes": focus_boxes,
                        "cropRect": crop_rect,
                        "focusPoint": crop_rect["focusPoint"],
                    }
                )

        await browser.close()

    write_json(
        paths.capture_index_path,
        {
            "version": 2,
            "viewport": {"width": width, "height": height},
            "entries": capture_entries,
        },
    )
    return captured_paths


def _iter_scene_shots(scene: dict) -> list[dict]:
    raw_shots = scene.get("shots")
    if isinstance(raw_shots, list) and raw_shots:
        return raw_shots
    return [
        {
            "shot_index": 1,
            "label": scene.get("title", "Scene"),
            "capture_anchor": scene.get("capture_anchor", "TOP"),
            "capture_mode": scene.get("capture_mode", "focus"),
            "camera_profile": scene.get("camera_profile", "editorial_card"),
            "camera_move": scene.get("camera_move", "focus_push"),
            "crop_bias": scene.get("crop_bias", "center"),
            "motion_strength": scene.get("motion_strength", 0.16),
            "focus_targets": list(scene.get("focus_targets") or []),
        }
    ]


def _resolve_html_source(*, manifest: dict, paths, html_report_url: str | None) -> str:
    if html_report_url:
        return html_report_url
    if paths.html_snapshot_path.is_file():
        return paths.html_snapshot_path.as_uri()
    manifest_url = manifest.get("htmlReportUrl")
    if manifest_url:
        return str(manifest_url)
    raise FileNotFoundError("No HTML report source is available for screenshot capture.")


async def _clear_capture_marks(page) -> None:
    await page.evaluate(
        """
        () => {
            for (const node of document.querySelectorAll('[data-video-anchor="true"]')) {
                node.removeAttribute('data-video-anchor');
            }
            for (const node of document.querySelectorAll('[data-video-focus="true"]')) {
                node.removeAttribute('data-video-focus');
            }
        }
        """
    )


async def _position_page_for_capture(page, *, capture_item: dict, top_padding: int) -> dict[str, float] | None:
    capture_mode = str(capture_item.get("capture_mode", "section"))
    anchor = str(capture_item.get("capture_anchor") or "TOP")

    if capture_mode == "top" or anchor.upper() == "TOP":
        await page.evaluate("window.scrollTo(0, 0)")
        await page.wait_for_timeout(250)
        return None

    locator = await _find_anchor_locator(page, _anchor_candidates(anchor))
    if locator is None:
        # Anchor misses should not stop the entire capture pipeline.
        await page.wait_for_timeout(120)
        return None

    try:
        await locator.scroll_into_view_if_needed()
    except Exception:
        return None

    box = await locator.bounding_box()
    if box is not None:
        desired_y = _desired_anchor_y(capture_mode, top_padding)
        current_scroll = await page.evaluate("window.scrollY")
        target_scroll = max(current_scroll + box["y"] - desired_y, 0)
        await page.evaluate("(y) => window.scrollTo(0, y)", target_scroll)
        await page.wait_for_timeout(200)
        box = await locator.bounding_box()
    try:
        await locator.evaluate("node => node.setAttribute('data-video-anchor', 'true')")
    except Exception:
        pass
    await page.wait_for_timeout(250)
    return _round_rect(box)


async def _find_anchor_locator(page, candidates: list[str]):
    for candidate in candidates:
        for locator in (
            page.get_by_role("heading", name=candidate, exact=True).first,
            page.get_by_role("heading", name=candidate, exact=False).first,
            page.get_by_text(candidate, exact=True).first,
            page.get_by_text(candidate, exact=False).first,
        ):
            try:
                await locator.wait_for(timeout=1400)
                return locator
            except Exception:
                continue
    return None


def _anchor_candidates(anchor: str) -> list[str]:
    raw_anchor = anchor.strip()
    if not raw_anchor:
        return []

    for aliases in ANCHOR_ALIASES.values():
        if raw_anchor in aliases:
            unique = []
            for candidate in (raw_anchor, *aliases):
                if candidate not in unique:
                    unique.append(candidate)
            return unique
    return [raw_anchor]


def _desired_anchor_y(capture_mode: str, top_padding: int) -> float:
    if capture_mode in {"table", "compare"}:
        return max(top_padding * 0.72, 72)
    if capture_mode in {"path", "focus"}:
        return max(top_padding * 0.95, 96)
    return float(top_padding)


async def _highlight_focus_targets(
    page,
    targets: list[str],
    *,
    anchor_box: dict[str, float] | None,
) -> list[dict[str, float | str]]:
    if not targets:
        return []

    anchor_y = None
    if anchor_box is not None:
        try:
            anchor_y = float(anchor_box["y"]) + float(anchor_box["height"]) / 2.0
        except (TypeError, ValueError, KeyError):
            anchor_y = None

    boxes = await page.evaluate(
        """
        ({ targets, anchorY }) => {
            const result = [];
            const nodes = Array.from(document.querySelectorAll('article.report *'));
            const seen = new Set();
            const viewportHeight = window.innerHeight || 1080;
            const viewportWidth = window.innerWidth || 1920;
            const focusAnchorY = Number.isFinite(anchorY) ? anchorY : viewportHeight / 2;

            for (const target of targets) {
                const normalizedTarget = (target || '').trim().toLowerCase();
                if (!normalizedTarget) continue;

                let bestNode = null;
                let bestRect = null;
                let bestScore = Number.POSITIVE_INFINITY;

                for (const node of nodes) {
                    const text = (node.innerText || node.textContent || '').trim();
                    if (!text || !text.toLowerCase().includes(normalizedTarget)) {
                        continue;
                    }

                    const rect = node.getBoundingClientRect();
                    if (rect.width < 8 || rect.height < 8) {
                        continue;
                    }

                    // Keep targeting local to the current viewport to avoid stale matches in other scenes.
                    if (rect.bottom < -48 || rect.top > viewportHeight + 48) {
                        continue;
                    }

                    const centerX = rect.x + rect.width / 2;
                    const centerY = rect.y + rect.height / 2;
                    const score = Math.abs(centerY - focusAnchorY) + Math.abs(centerX - viewportWidth / 2) * 0.2;

                    if (score < bestScore) {
                        bestScore = score;
                        bestNode = node;
                        bestRect = {
                            text: target,
                            x: rect.x,
                            y: rect.y,
                            width: rect.width,
                            height: rect.height,
                        };
                    }
                }

                if (!bestNode || !bestRect) {
                    continue;
                }

                const key = `${Math.round(bestRect.x)}:${Math.round(bestRect.y)}:${Math.round(bestRect.width)}:${Math.round(bestRect.height)}`;
                if (seen.has(key)) {
                    continue;
                }

                seen.add(key);
                bestNode.setAttribute('data-video-focus', 'true');
                result.push(bestRect);
            }
            return result;
        }
        """,
        {"targets": targets, "anchorY": anchor_y},
    )
    return [_round_rect(box) | {"text": str(box.get("text", ""))} for box in boxes]


def _compute_crop_rect(
    *,
    viewport_width: int,
    viewport_height: int,
    anchor_box: dict[str, float] | None,
    focus_boxes: list[dict[str, float | str]],
    crop_bias: str,
    capture_mode: str,
    motion_strength: float,
    shot_padding: int,
) -> dict[str, object]:
    scale_by_mode = {
        "top": 1.0,
        "focus": 0.68,
        "table": 0.82,
        "compare": 0.9,
        "path": 0.78,
    }
    base_scale = scale_by_mode.get(capture_mode, 0.8)
    normalized_strength = max(0.0, min(motion_strength, 0.35))
    crop_scale = max(0.56, min(0.98, base_scale - normalized_strength * 0.18))

    focus_x, focus_y = _resolve_focus_point(
        viewport_width=viewport_width,
        viewport_height=viewport_height,
        anchor_box=anchor_box,
        focus_boxes=focus_boxes,
        crop_bias=crop_bias,
    )

    crop_width = max(240.0, viewport_width * crop_scale - shot_padding * 2)
    crop_height = max(180.0, viewport_height * crop_scale - shot_padding * 2)
    crop_x = _clamp(focus_x - crop_width / 2, 0.0, viewport_width - crop_width)
    crop_y = _clamp(focus_y - crop_height / 2, 0.0, viewport_height - crop_height)

    return {
        "x": round(crop_x, 2),
        "y": round(crop_y, 2),
        "width": round(crop_width, 2),
        "height": round(crop_height, 2),
        "focusPoint": {
            "x": round(_clamp(focus_x / viewport_width, 0.0, 1.0), 4),
            "y": round(_clamp(focus_y / viewport_height, 0.0, 1.0), 4),
        },
    }


def _resolve_focus_point(
    *,
    viewport_width: int,
    viewport_height: int,
    anchor_box: dict[str, float] | None,
    focus_boxes: list[dict[str, float | str]],
    crop_bias: str,
) -> tuple[float, float]:
    geometry_boxes = [box for box in focus_boxes if all(key in box for key in ("x", "y", "width", "height"))]
    if geometry_boxes:
        min_x = min(float(box["x"]) for box in geometry_boxes)
        max_x = max(float(box["x"]) + float(box["width"]) for box in geometry_boxes)
        min_y = min(float(box["y"]) for box in geometry_boxes)
        max_y = max(float(box["y"]) + float(box["height"]) for box in geometry_boxes)
        return ((min_x + max_x) / 2, (min_y + max_y) / 2)

    if anchor_box is not None:
        return (
            float(anchor_box["x"]) + float(anchor_box["width"]) / 2,
            float(anchor_box["y"]) + float(anchor_box["height"]) / 2,
        )

    bias_x, bias_y = _bias_point(crop_bias)
    return (viewport_width * bias_x, viewport_height * bias_y)


def _bias_point(crop_bias: str) -> tuple[float, float]:
    return {
        "top": (0.5, 0.24),
        "upper": (0.5, 0.34),
        "center": (0.5, 0.5),
        "bottom": (0.5, 0.72),
        "left": (0.34, 0.5),
        "right": (0.66, 0.5),
    }.get(crop_bias, (0.5, 0.5))


def _clamp(value: float, minimum: float, maximum: float) -> float:
    return max(minimum, min(value, maximum))


def _round_rect(rect: dict[str, float] | None) -> dict[str, float] | None:
    if rect is None:
        return None
    return {
        "x": round(float(rect["x"]), 2),
        "y": round(float(rect["y"]), 2),
        "width": round(float(rect["width"]), 2),
        "height": round(float(rect["height"]), 2),
    }