from __future__ import annotations

from datetime import datetime
import json
import logging
import mimetypes
from pathlib import Path
import shutil
from typing import Callable

from fastapi.responses import FileResponse
import requests

from tradingagents.video.capture import capture_package_screenshots
from tradingagents.video.generator import build_report_video_package, write_report_video_package
from tradingagents.video.materials import (
    build_material_index,
    count_material_assets,
    resolve_material_type,
    resolve_materials_dir,
    save_manual_material_selection,
)
from tradingagents.video.package_io import (
    load_capture_index,
    load_material_index,
    load_scene_manifest,
    load_shot_overrides,
    resolve_package_paths,
    write_json,
)
from tradingagents.video.remote_materials import (
    RemoteMaterialCandidate,
    build_remote_material_queries,
    download_remote_material_candidate,
    normalize_remote_material_providers,
    search_remote_material_candidates,
)
from tradingagents.video.render import render_package_video
from tradingagents.video.tts import normalize_tts_provider, synthesize_package_audio

from tradingagents.service.report_artifacts import JobReportArtifactManager
from tradingagents.service.config import ServiceSettings
from tradingagents.service.errors import ServiceError


logger = logging.getLogger(__name__)


def render_video_studio_page(settings: ServiceSettings) -> str:
    initial_state = json.dumps(
        {
            "title": settings.title,
            "version": settings.version,
            "adminTokenConfigured": settings.admin_token is not None,
        },
        separators=(",", ":"),
    )
    page = """<!doctype html>
<html lang="zh-CN">
    <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>TradingAgents Video Studio</title>
        <style>
            :root {
                color-scheme: light;
                --bg: #f6efe5;
                --bg-deep: #ead8c0;
                --panel: rgba(255, 248, 239, 0.84);
                --panel-strong: #fff9f2;
                --ink: #172533;
                --muted: #5c6d7a;
                --line: rgba(23, 37, 51, 0.12);
                --line-strong: rgba(23, 37, 51, 0.22);
                --accent: #c55d29;
                --accent-deep: #92401d;
                --accent-soft: rgba(197, 93, 41, 0.12);
                --ok: #25754f;
                --warn: #b67114;
                --danger: #b13f37;
                --shadow: 0 24px 60px rgba(88, 58, 29, 0.16);
                --radius-xl: 30px;
                --radius-lg: 24px;
                --radius-md: 18px;
                --radius-sm: 14px;
            }
            * { box-sizing: border-box; }
            body {
                margin: 0;
                min-height: 100vh;
                color: var(--ink);
                font-family: "Avenir Next", "Trebuchet MS", "Segoe UI", sans-serif;
                background:
                    radial-gradient(circle at top left, rgba(197, 93, 41, 0.2), transparent 28%),
                    radial-gradient(circle at 88% 12%, rgba(37, 117, 79, 0.14), transparent 20%),
                    linear-gradient(160deg, #fbf4ec 0%, var(--bg) 50%, var(--bg-deep) 100%);
            }
            body::before {
                content: "";
                position: fixed;
                inset: 0;
                pointer-events: none;
                opacity: 0.28;
                background-image:
                    linear-gradient(rgba(255, 255, 255, 0.14) 1px, transparent 1px),
                    linear-gradient(90deg, rgba(255, 255, 255, 0.14) 1px, transparent 1px);
                background-size: 32px 32px;
            }
            main {
                position: relative;
                z-index: 1;
                width: min(1540px, calc(100vw - 28px));
                margin: 0 auto;
                padding: 22px 0 34px;
            }
            .hero, .panel {
                border: 1px solid var(--line);
                background: var(--panel);
                backdrop-filter: blur(12px);
                box-shadow: var(--shadow);
            }
            .hero {
                display: grid;
                gap: 18px;
                padding: 26px;
                border-radius: var(--radius-xl);
                animation: rise 260ms ease-out;
            }
            .hero-top {
                display: flex;
                justify-content: space-between;
                gap: 20px;
                align-items: flex-start;
            }
            .hero-copy { display: grid; gap: 10px; max-width: 66rem; }
            .eyebrow {
                margin: 0;
                font: 700 12px/1.2 "Trebuchet MS", "Segoe UI", sans-serif;
                letter-spacing: 0.18em;
                text-transform: uppercase;
                color: var(--accent-deep);
            }
            .hero-copy h3 {
                margin: 0;
                font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
                font-size: clamp(2.5rem, 5vw, 4.8rem);
                line-height: 0.92;
            }
            .subtitle {
                margin: 0;
                color: var(--muted);
                line-height: 1.7;
                font-size: 1.03rem;
                max-width: 64rem;
            }
            .button-row, .status-row, .hero-actions, .toolbar-row, .picker-row, .selection-actions {
                display: flex;
                gap: 10px;
                flex-wrap: wrap;
            }
            .shell-grid {
                display: grid;
                grid-template-columns: minmax(0, 1.6fr) minmax(360px, 0.92fr);
                gap: 18px;
                margin-top: 18px;
                align-items: start;
            }
            .panel {
                border-radius: var(--radius-lg);
                padding: 20px;
                animation: rise 320ms ease-out;
            }
            .panel + .panel { margin-top: 18px; }
            .panel-header {
                display: flex;
                justify-content: space-between;
                align-items: flex-start;
                gap: 12px;
                margin-bottom: 16px;
            }
            .panel-title { margin: 0; font-size: 1.06rem; }
            .panel-note { margin: 6px 0 0; color: var(--muted); line-height: 1.6; }
            .badge {
                display: inline-flex;
                align-items: center;
                min-height: 36px;
                padding: 8px 12px;
                border-radius: 999px;
                border: 1px solid transparent;
                background: rgba(255, 255, 255, 0.8);
                font: 700 12px/1.2 "Trebuchet MS", "Segoe UI", sans-serif;
                letter-spacing: 0.02em;
            }
            .badge[data-tone="ok"] { color: var(--ok); background: rgba(37, 117, 79, 0.1); border-color: rgba(37, 117, 79, 0.2); }
            .badge[data-tone="warn"] { color: var(--warn); background: rgba(182, 113, 20, 0.12); border-color: rgba(182, 113, 20, 0.18); }
            .badge[data-tone="danger"] { color: var(--danger); background: rgba(177, 63, 55, 0.11); border-color: rgba(177, 63, 55, 0.2); }
            .badge[data-tone="neutral"] { color: var(--ink); border-color: var(--line); }
            .metric-grid {
                display: grid;
                grid-template-columns: repeat(4, minmax(0, 1fr));
                gap: 12px;
            }
            .metric-card, .package-card, .shot-card, .asset-card {
                border: 1px solid var(--line);
                border-radius: var(--radius-md);
                background: var(--panel-strong);
            }
            .metric-card {
                padding: 14px;
                display: grid;
                gap: 8px;
            }
            .metric-label {
                color: var(--muted);
                font-size: 0.82rem;
                text-transform: uppercase;
                letter-spacing: 0.08em;
            }
            .metric-value {
                font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
                font-size: 1rem;
                line-height: 1;
            }
            .metric-subtext { color: var(--muted); font-size: 0.9rem; min-height: 1.2em; }
            .field-grid {
                display: grid;
                grid-template-columns: minmax(0, 1fr) minmax(220px, 0.55fr);
                gap: 12px;
            }
            label {
                display: grid;
                gap: 8px;
                color: var(--muted);
                font-size: 0.9rem;
            }
            input, select, button {
                font: inherit;
            }
            input, select {
                width: 100%;
                border-radius: 16px;
                border: 1px solid var(--line);
                background: rgba(255, 255, 255, 0.88);
                padding: 12px 14px;
                color: var(--ink);
            }
            input:focus, select:focus {
                outline: 2px solid rgba(197, 93, 41, 0.2);
                outline-offset: 2px;
            }
            button {
                border: 0;
                border-radius: 999px;
                padding: 10px 16px;
                cursor: pointer;
                transition: transform 120ms ease, background 120ms ease, color 120ms ease;
            }
            button:hover { transform: translateY(-1px); }
            .button-primary { background: var(--accent); color: #fffaf5; }
            .button-primary:hover { background: var(--accent-deep); }
            .button-ghost {
                background: rgba(255, 255, 255, 0.72);
                color: var(--ink);
                border: 1px solid var(--line);
            }
            .button-soft {
                background: var(--accent-soft);
                color: var(--accent-deep);
                border: 1px solid rgba(197, 93, 41, 0.16);
            }
            .button-danger {
                background: rgba(177, 63, 55, 0.12);
                color: var(--danger);
                border: 1px solid rgba(177, 63, 55, 0.18);
            }
            .preview-grid {
                display: grid;
                grid-template-columns: minmax(0, 1.16fr) minmax(0, 0.84fr);
                gap: 18px;
            }
            .preview-frame {
                border-radius: var(--radius-md);
                overflow: hidden;
                border: 1px solid var(--line);
                background: #1a2632;
                min-height: 320px;
            }
            video, iframe, img {
                display: block;
                width: 100%;
                height: 100%;
                object-fit: cover;
                border: 0;
                background: #1a2632;
            }
            iframe { min-height: 320px; background: #ffffff; }
            .packages-list, .shots-list, .assets-grid {
                display: grid;
                gap: 12px;
            }
            .package-card {
                padding: 14px;
                display: grid;
                gap: 8px;
                cursor: pointer;
                transition: transform 120ms ease, border-color 120ms ease, box-shadow 120ms ease;
            }
            .package-card:hover, .shot-card:hover, .asset-card:hover {
                transform: translateY(-1px);
                border-color: var(--line-strong);
                box-shadow: 0 12px 24px rgba(88, 58, 29, 0.08);
            }
            .package-card[data-active="true"], .shot-card[data-active="true"], .asset-card[data-active="true"] {
                border-color: rgba(197, 93, 41, 0.44);
                box-shadow: 0 14px 28px rgba(197, 93, 41, 0.14);
            }
            .package-title, .shot-title, .asset-title {
                font-weight: 700;
                color: var(--ink);
            }
            .package-meta, .shot-meta, .asset-meta, .muted {
                color: var(--muted);
                font-size: 0.92rem;
                line-height: 1.55;
            }
            .shots-toolbar {
                display: flex;
                justify-content: space-between;
                gap: 12px;
                align-items: center;
                margin-bottom: 14px;
            }
            .shots-list {
                grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
            }
            .shot-card {
                padding: 14px;
                display: grid;
                gap: 10px;
                cursor: pointer;
            }
            .shot-preview {
                aspect-ratio: 16 / 9;
                border-radius: 14px;
                overflow: hidden;
                border: 1px solid var(--line);
                background: linear-gradient(145deg, rgba(23, 37, 51, 0.94), rgba(56, 39, 28, 0.88));
            }
            .shot-title-row, .asset-title-row {
                display: flex;
                justify-content: space-between;
                gap: 10px;
                align-items: flex-start;
            }
            .asset-toolbar {
                display: grid;
                gap: 12px;
                margin-bottom: 14px;
            }
            .assets-grid {
                grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
            }
            .asset-card {
                padding: 12px;
                display: grid;
                gap: 10px;
                cursor: pointer;
            }
            .asset-preview {
                aspect-ratio: 16 / 9;
                border-radius: 14px;
                overflow: hidden;
                border: 1px solid var(--line);
                background: linear-gradient(145deg, rgba(23, 37, 51, 0.94), rgba(56, 39, 28, 0.88));
            }
            .empty-state {
                border: 1px dashed rgba(23, 37, 51, 0.18);
                border-radius: var(--radius-md);
                padding: 26px;
                text-align: center;
                background: rgba(255, 255, 255, 0.38);
                color: var(--muted);
                line-height: 1.7;
            }
            .status-line {
                min-height: 24px;
                color: var(--muted);
                font-size: 0.95rem;
            }
            .status-line[data-tone="danger"] { color: var(--danger); }
            .status-line[data-tone="ok"] { color: var(--ok); }
            .inline-code {
                font-family: "SFMono-Regular", Consolas, monospace;
                font-size: 0.9em;
                word-break: break-all;
            }
            .toggle-field {
                display: inline-flex;
                align-items: center;
                gap: 10px;
                color: var(--muted);
                font-size: 0.92rem;
            }
            .toggle-field input {
                width: auto;
                margin: 0;
            }
            .feedback-box {
                min-height: 24px;
                color: var(--muted);
                font-size: 0.95rem;
                line-height: 1.6;
            }
            .feedback-box[data-tone="ok"] { color: var(--ok); }
            .feedback-box[data-tone="warn"] { color: var(--warn); }
            .feedback-box[data-tone="danger"] { color: var(--danger); }
            .stack { display: grid; gap: 18px; }
            .hidden { display: none !important; }
            @keyframes rise {
                from { opacity: 0; transform: translateY(8px); }
                to { opacity: 1; transform: translateY(0); }
            }
            @media (max-width: 1120px) {
                .shell-grid, .preview-grid, .field-grid {
                    grid-template-columns: 1fr;
                }
                .metric-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            }
            @media (max-width: 720px) {
                main { width: min(100vw, calc(100vw - 16px)); }
                .hero, .panel { padding: 16px; }
                .hero-top, .shots-toolbar { flex-direction: column; align-items: stretch; }
                .metric-grid { grid-template-columns: 1fr; }
                .assets-grid, .shots-list { grid-template-columns: 1fr; }
            }
        </style>
    </head>
    <body>
        <main>
            <section class="hero">
                <div class="hero-top">
                    <div class="hero-copy">
                        <p class="eyebrow">TradingAgents Video Studio</p>
                        <h3>直接预览分镜，手选素材，再回看成片。</h3>
                        <p class="subtitle">参考 MoneyPrinterTurbo 的前端工作台思路，这个页面把 package、素材、报告快照和最终视频放到同一个界面里。你可以先选一个已有 video package，再逐镜头替换素材并触发重新渲染。</p>
                    </div>
                    <div class="hero-actions">
                        <span class="badge" data-tone="neutral" id="build-version"></span>
                        <a class="badge" data-tone="neutral" href="/admin">返回管理台</a>
                    </div>
                </div>
                <div class="metric-grid">
                    <div class="metric-card">
                        <div class="metric-label">当前 Package</div>
                        <div class="metric-value" id="metric-package">0</div>
                        <div class="metric-subtext" id="metric-package-subtext">未加载</div>
                    </div>
                    <div class="metric-card">
                        <div class="metric-label">Scenes / Shots</div>
                        <div class="metric-value" id="metric-scenes">0 / 0</div>
                        <div class="metric-subtext" id="metric-scenes-subtext">等待 package</div>
                    </div>
                    <div class="metric-card">
                        <div class="metric-label">素材池</div>
                        <div class="metric-value" id="metric-assets">0</div>
                        <div class="metric-subtext" id="metric-assets-subtext">本地素材</div>
                    </div>
                    <div class="metric-card">
                        <div class="metric-label">手选 Override</div>
                        <div class="metric-value" id="metric-manual">0</div>
                        <div class="metric-subtext" id="metric-manual-subtext">等待 package</div>
                    </div>
                </div>
            </section>

            <div class="shell-grid">
                <section class="stack">
                    <section class="panel">
                        <div class="panel-header">
                            <div>
                                <h2 class="panel-title">从报告生成 Package</h2>
                                <p class="panel-note">把现有 markdown 报告或 Request ID 直接拉进 Studio，自动写出 package；也可以顺手准备静音音频和本地 HTML 截图，让它马上进入可编辑工作流。</p>
                            </div>
                            <div class="button-row">
                                <button class="button-primary" id="create-package-button" type="button">生成并载入</button>
                                <button class="button-ghost" id="create-package-reset-button" type="button">清空表单</button>
                            </div>
                        </div>
                        <div class="field-grid">
                            <label>
                                报告 markdown 路径或 Request ID
                                <input id="create-report-path-input" type="text" placeholder="例如 /abs/path/to/report.md 或 req:abcd1234" autocomplete="off" />
                            </label>
                            <label>
                                输出目录（可选）
                                <input id="create-output-dir-input" type="text" placeholder="默认使用 <report>-video_package" autocomplete="off" />
                            </label>
                        </div>
                        <div class="field-grid" style="margin-top: 12px;">
                            <label>
                                目标时长（分钟）
                                <input id="create-target-minutes-input" type="number" step="0.25" min="1" max="20" value="7.25" />
                            </label>
                            <label>
                                Shot 密度
                                <select id="create-shot-density-select">
                                    <option value="detailed">detailed</option>
                                    <option value="standard">standard</option>
                                </select>
                            </label>
                        </div>
                        <div class="field-grid" style="margin-top: 12px;">
                            <label>
                                Render template
                                <input id="create-render-template-input" type="text" value="editorial_v1" autocomplete="off" />
                            </label>
                            <label>
                                TTS provider
                                <select id="create-tts-provider-select">
                                    <option value="silent">silent</option>
                                    <option value="edge">edge</option>
                                    <option value="gtts">gtts</option>
                                    <option value="openai">openai</option>
                                </select>
                            </label>
                        </div>
                        <label style="margin-top: 12px; display: grid; gap: 8px;">
                            Service Base URL（可选）
                            <input id="create-service-base-url-input" type="text" placeholder="例如 http://127.0.0.1:8020" autocomplete="off" />
                        </label>
                        <div class="selection-actions" style="margin-top: 12px;">
                            <label class="toggle-field">
                                <input id="create-prepare-assets-checkbox" type="checkbox" checked />
                                同时准备截图和音频
                            </label>
                            <label class="toggle-field">
                                <input id="create-overwrite-checkbox" type="checkbox" />
                                覆盖已有输出目录
                            </label>
                        </div>
                        <div class="feedback-box" data-tone="neutral" id="create-package-feedback">支持直接输入 report.md 路径或 Request ID；若勾选“同时准备截图和音频”，会尝试生成静音音频并抓本地 HTML 截图。</div>
                    </section>

                    <section class="panel">
                        <div class="panel-header">
                            <div>
                                <h2 class="panel-title">Package 选择</h2>
                                <p class="panel-note">优先从仓库里自动发现已有的 video package，也支持手动输入 package 目录。</p>
                            </div>
                            <div class="button-row">
                                <button class="button-ghost" id="refresh-packages-button" type="button">刷新列表</button>
                                <button class="button-primary" id="load-package-button" type="button">加载 Package</button>
                            </div>
                        </div>
                        <div class="field-grid">
                            <label>
                                发现到的 package
                                <select id="package-select">
                                    <option value="">选择一个 package…</option>
                                </select>
                            </label>
                            <label>
                                管理员 Token
                                <input id="admin-token-input" type="password" placeholder="可选，写操作时使用" autocomplete="off" />
                            </label>
                        </div>
                        <label style="margin-top: 12px; display: grid; gap: 8px;">
                            手动输入 package 目录
                            <input id="package-path-input" type="text" placeholder="例如 /abs/path/to/video_package" autocomplete="off" />
                        </label>
                        <div class="status-line" id="status-line"></div>
                        <div class="packages-list" id="packages-list"></div>
                    </section>

                    <section class="panel">
                        <div class="panel-header">
                            <div>
                                <h2 class="panel-title">最终效果与报告快照</h2>
                                <p class="panel-note">左侧看当前成片，右侧直接看 package 内的 `report-view.html`，调素材时不用来回切窗口。</p>
                            </div>
                            <div class="toolbar-row">
                                <button class="button-soft" id="reload-package-button" type="button">刷新摘要</button>
                                <button class="button-primary" id="render-button" type="button">重新渲染当前 Package</button>
                            </div>
                        </div>
                        <div class="preview-grid">
                            <div>
                                <div class="preview-frame" id="video-frame">
                                    <div class="empty-state" id="video-empty">还没有加载 package，或者该 package 尚未生成 `render/final-video.mp4`。</div>
                                    <video class="hidden" id="preview-video" controls preload="metadata"></video>
                                </div>
                                <p class="panel-note" id="video-caption">加载 package 后会显示当前成片。</p>
                            </div>
                            <div>
                                <div class="preview-frame" id="report-frame">
                                    <div class="empty-state" id="report-empty">还没有加载 package，或者该 package 尚未写出 `report-view.html`。</div>
                                    <iframe class="hidden" id="report-iframe" title="report preview"></iframe>
                                </div>
                                <p class="panel-note" id="report-caption">报告快照用于对照 HTML 内容和镜头计划。</p>
                            </div>
                        </div>
                    </section>

                    <section class="panel">
                        <div class="shots-toolbar">
                            <div>
                                <h2 class="panel-title">镜头选择</h2>
                                <p class="panel-note">先选 shot，再去右侧素材池里指定 override。未手选的镜头会继续走自动匹配。</p>
                            </div>
                            <span class="badge" data-tone="neutral" id="selected-shot-badge">未选中镜头</span>
                        </div>
                        <div class="shots-list" id="shots-list">
                            <div class="empty-state">加载 package 后会在这里展示按 scene / shot 拆开的镜头卡片。</div>
                        </div>
                    </section>
                </section>

                <aside class="stack">
                    <section class="panel">
                        <div class="panel-header">
                            <div>
                                <h2 class="panel-title">Package 摘要</h2>
                                <p class="panel-note">这里显示当前 package 的路径、模板、远端素材下载量和当前 override 状态。</p>
                            </div>
                        </div>
                        <div class="stack" id="package-summary">
                            <div class="empty-state">还没有选择 package。</div>
                        </div>
                    </section>

                    <section class="panel">
                        <div class="panel-header">
                            <div>
                                <h2 class="panel-title">镜头精修</h2>
                                <p class="panel-note">这里可以调整当前 shot 的顺序、时长权重、运镜和视频素材起始秒数。保存后会写入 package 内的 `render/shot-overrides.json`。</p>
                            </div>
                        </div>
                        <div class="stack" id="shot-controls-panel">
                            <div class="empty-state">先从左侧选中一个 shot，再在这里做精修。</div>
                        </div>
                    </section>

                    <section class="panel">
                        <div class="panel-header">
                            <div>
                                <h2 class="panel-title">远端素材搜索</h2>
                                <p class="panel-note">针对当前 shot 直接搜 Wikimedia、Pexels 或 Pixabay。找到合适素材后，可以一键下载进 package 并自动绑定到当前镜头。</p>
                            </div>
                        </div>
                        <div class="asset-toolbar">
                            <div class="field-grid">
                                <label>
                                    Provider
                                    <select id="remote-provider-select">
                                        <option value="wikimedia">Wikimedia</option>
                                        <option value="pexels">Pexels</option>
                                        <option value="pixabay">Pixabay</option>
                                    </select>
                                </label>
                                <label>
                                    搜索词
                                    <input id="remote-query-input" type="text" placeholder="选中 shot 后可直接搜推荐词" autocomplete="off" />
                                </label>
                            </div>
                            <div class="selection-actions" id="remote-suggestion-list"></div>
                            <div class="selection-actions">
                                <button class="button-soft" id="remote-search-button" type="button">搜索远端素材</button>
                                <button class="button-ghost" id="remote-search-reset-button" type="button">清空结果</button>
                            </div>
                        </div>
                        <div class="assets-grid" id="remote-results-grid">
                            <div class="empty-state">选中 shot 后，可以用推荐词直接查远端素材。</div>
                        </div>
                    </section>

                    <section class="panel">
                        <div class="panel-header">
                            <div>
                                <h2 class="panel-title">素材池</h2>
                                <p class="panel-note">点击素材卡就会把它绑定到当前选中的 shot。点击“恢复自动匹配”可以回退到自动索引。</p>
                            </div>
                        </div>
                        <div class="asset-toolbar">
                            <label>
                                搜索素材
                                <input id="asset-filter-input" type="text" placeholder="按文件名或路径筛选" autocomplete="off" />
                            </label>
                            <div class="selection-actions">
                                <button class="button-ghost" id="filter-videos-button" type="button">只看视频</button>
                                <button class="button-ghost" id="filter-images-button" type="button">只看图片</button>
                                <button class="button-ghost" id="filter-clear-button" type="button">清空过滤</button>
                                <button class="button-danger" id="reset-selection-button" type="button">恢复自动匹配</button>
                            </div>
                        </div>
                        <div class="assets-grid" id="assets-grid">
                            <div class="empty-state">加载 package 后会读取 `materials/` 下的本地素材。</div>
                        </div>
                    </section>
                </aside>
            </div>
        </main>

        <script>
            const initialState = __INITIAL_STATE__;
            const state = {
                packages: [],
                packageDir: "",
                packageData: null,
                selectedShotKey: "",
                assetTypeFilter: "all",
                textFilter: "",
                remoteCandidates: [],
            };

            const els = {
                buildVersion: document.getElementById("build-version"),
                createReportPathInput: document.getElementById("create-report-path-input"),
                createOutputDirInput: document.getElementById("create-output-dir-input"),
                createTargetMinutesInput: document.getElementById("create-target-minutes-input"),
                createShotDensitySelect: document.getElementById("create-shot-density-select"),
                createRenderTemplateInput: document.getElementById("create-render-template-input"),
                createTtsProviderSelect: document.getElementById("create-tts-provider-select"),
                createServiceBaseUrlInput: document.getElementById("create-service-base-url-input"),
                createPrepareAssetsCheckbox: document.getElementById("create-prepare-assets-checkbox"),
                createOverwriteCheckbox: document.getElementById("create-overwrite-checkbox"),
                createPackageButton: document.getElementById("create-package-button"),
                createPackageResetButton: document.getElementById("create-package-reset-button"),
                createPackageFeedback: document.getElementById("create-package-feedback"),
                packageSelect: document.getElementById("package-select"),
                packagePathInput: document.getElementById("package-path-input"),
                refreshPackagesButton: document.getElementById("refresh-packages-button"),
                loadPackageButton: document.getElementById("load-package-button"),
                reloadPackageButton: document.getElementById("reload-package-button"),
                renderButton: document.getElementById("render-button"),
                packagesList: document.getElementById("packages-list"),
                statusLine: document.getElementById("status-line"),
                previewVideo: document.getElementById("preview-video"),
                videoEmpty: document.getElementById("video-empty"),
                reportIframe: document.getElementById("report-iframe"),
                reportEmpty: document.getElementById("report-empty"),
                videoCaption: document.getElementById("video-caption"),
                reportCaption: document.getElementById("report-caption"),
                metricPackage: document.getElementById("metric-package"),
                metricPackageSubtext: document.getElementById("metric-package-subtext"),
                metricScenes: document.getElementById("metric-scenes"),
                metricScenesSubtext: document.getElementById("metric-scenes-subtext"),
                metricAssets: document.getElementById("metric-assets"),
                metricAssetsSubtext: document.getElementById("metric-assets-subtext"),
                metricManual: document.getElementById("metric-manual"),
                metricManualSubtext: document.getElementById("metric-manual-subtext"),
                shotsList: document.getElementById("shots-list"),
                assetsGrid: document.getElementById("assets-grid"),
                selectedShotBadge: document.getElementById("selected-shot-badge"),
                packageSummary: document.getElementById("package-summary"),
                shotControlsPanel: document.getElementById("shot-controls-panel"),
                adminTokenInput: document.getElementById("admin-token-input"),
                assetFilterInput: document.getElementById("asset-filter-input"),
                filterVideosButton: document.getElementById("filter-videos-button"),
                filterImagesButton: document.getElementById("filter-images-button"),
                filterClearButton: document.getElementById("filter-clear-button"),
                resetSelectionButton: document.getElementById("reset-selection-button"),
                remoteProviderSelect: document.getElementById("remote-provider-select"),
                remoteQueryInput: document.getElementById("remote-query-input"),
                remoteSuggestionList: document.getElementById("remote-suggestion-list"),
                remoteSearchButton: document.getElementById("remote-search-button"),
                remoteSearchResetButton: document.getElementById("remote-search-reset-button"),
                remoteResultsGrid: document.getElementById("remote-results-grid"),
            };

            els.buildVersion.textContent = `${initialState.title} · ${initialState.version}`;

            const savedToken = window.localStorage.getItem("tradingagents.videoStudio.adminToken") || "";
            if (savedToken) {
                els.adminTokenInput.value = savedToken;
            }

            function setStatus(message, tone = "neutral") {
                els.statusLine.textContent = message || "";
                els.statusLine.dataset.tone = tone;
            }

            function setCreatePackageFeedback(messages, tone = "neutral") {
                const lines = Array.isArray(messages)
                    ? messages.filter(Boolean)
                    : [messages].filter(Boolean);
                els.createPackageFeedback.dataset.tone = tone;
                if (!lines.length) {
                    els.createPackageFeedback.innerHTML = "";
                    return;
                }
                els.createPackageFeedback.innerHTML = lines
                    .map((line) => `<div>${escapeHtml(line)}</div>`)
                    .join("");
            }

            function escapeHtml(value) {
                return String(value || "")
                    .replaceAll("&", "&amp;")
                    .replaceAll("<", "&lt;")
                    .replaceAll(">", "&gt;")
                    .replaceAll('"', "&quot;")
                    .replaceAll("'", "&#39;");
            }

            function adminHeaders() {
                const token = els.adminTokenInput.value.trim();
                if (token) {
                    window.localStorage.setItem("tradingagents.videoStudio.adminToken", token);
                    return {"X-TradingAgents-Admin-Token": token};
                }
                window.localStorage.removeItem("tradingagents.videoStudio.adminToken");
                return {};
            }

            async function requestJson(url, options = {}) {
                const response = await fetch(url, options);
                if (!response.ok) {
                    let message = `HTTP ${response.status}`;
                    try {
                        const payload = await response.json();
                        message = payload?.detail?.message || payload?.detail?.code || message;
                    } catch (error) {
                        const text = await response.text();
                        if (text) {
                            message = text;
                        }
                    }
                    throw new Error(message);
                }
                return response.json();
            }

            function mediaUrl(relativePath) {
                if (!state.packageDir || !relativePath) {
                    return "";
                }
                return `/studio/video/api/media?package_dir=${encodeURIComponent(state.packageDir)}&relative_path=${encodeURIComponent(relativePath)}`;
            }

            function shotKey(sceneIndex, shotIndex) {
                return `${sceneIndex}:${shotIndex}`;
            }

            function flattenShots(packageData) {
                if (!packageData) {
                    return [];
                }
                return packageData.scenes.flatMap((scene) => scene.shots.map((shot) => ({...shot, sceneTitle: scene.title})));
            }

            function getSelectedShot() {
                return flattenShots(state.packageData).find((item) => shotKey(item.sceneIndex, item.shotIndex) === state.selectedShotKey) || null;
            }

            function renderPackages() {
                const options = ['<option value="">选择一个 package…</option>'];
                const cards = [];
                for (const item of state.packages) {
                    const active = state.packageDir && item.packageDir === state.packageDir;
                    options.push(`<option value="${escapeHtml(item.packageDir)}" ${active ? "selected" : ""}>${escapeHtml(item.label)}</option>`);
                    cards.push(`
                        <button class="package-card" data-package-dir="${escapeHtml(item.packageDir)}" data-active="${active ? "true" : "false"}" type="button">
                            <div class="package-title">${escapeHtml(item.label)}</div>
                            <div class="package-meta">${escapeHtml(item.packageDir)}</div>
                            <div class="status-row">
                                <span class="badge" data-tone="${item.finalVideoExists ? "ok" : "warn"}">${item.finalVideoExists ? "已有成片" : "待渲染"}</span>
                                <span class="badge" data-tone="neutral">素材 ${item.materialAssetCount}</span>
                                <span class="badge" data-tone="neutral">${escapeHtml(item.updatedAtLabel)}</span>
                            </div>
                        </button>
                    `);
                }
                els.packageSelect.innerHTML = options.join("");
                els.packagesList.innerHTML = cards.join("") || '<div class="empty-state">当前允许目录里还没有发现 `scene-manifest.json`。可以手动输入 package 目录。</div>';
                for (const node of els.packagesList.querySelectorAll("[data-package-dir]")) {
                    node.addEventListener("click", () => {
                        els.packagePathInput.value = node.dataset.packageDir || "";
                        loadPackage(node.dataset.packageDir || "");
                    });
                }
            }

            function renderPreview(packageData) {
                const videoPath = packageData?.outputVideoRelativePath || "";
                if (videoPath) {
                    els.previewVideo.src = `${mediaUrl(videoPath)}&ts=${Date.now()}`;
                    els.previewVideo.classList.remove("hidden");
                    els.videoEmpty.classList.add("hidden");
                    els.videoCaption.textContent = `当前成片: ${videoPath}`;
                } else {
                    els.previewVideo.pause();
                    els.previewVideo.removeAttribute("src");
                    els.previewVideo.load();
                    els.previewVideo.classList.add("hidden");
                    els.videoEmpty.classList.remove("hidden");
                    els.videoCaption.textContent = "该 package 还没有最终视频输出。";
                }

                const reportPath = packageData?.reportHtmlRelativePath || "";
                if (reportPath) {
                    els.reportIframe.src = mediaUrl(reportPath);
                    els.reportIframe.classList.remove("hidden");
                    els.reportEmpty.classList.add("hidden");
                    els.reportCaption.textContent = `报告快照: ${reportPath}`;
                } else {
                    els.reportIframe.removeAttribute("src");
                    els.reportIframe.classList.add("hidden");
                    els.reportEmpty.classList.remove("hidden");
                    els.reportCaption.textContent = "该 package 缺少 `report-view.html`。";
                }
            }

            function renderMetrics(packageData) {
                if (!packageData) {
                    els.metricPackage.textContent = "0";
                    els.metricPackageSubtext.textContent = "未加载";
                    els.metricScenes.textContent = "0 / 0";
                    els.metricScenesSubtext.textContent = "等待 package";
                    els.metricAssets.textContent = "0";
                    els.metricAssetsSubtext.textContent = "本地素材";
                    els.metricManual.textContent = "0";
                    els.metricManualSubtext.textContent = "等待 package";
                    return;
                }
                els.metricPackage.textContent = packageData.ticker || packageData.reportTitle || "PACKAGE";
                els.metricPackageSubtext.textContent = packageData.requestId || packageData.packageDir;
                els.metricScenes.textContent = `${packageData.stats.sceneCount} / ${packageData.stats.shotCount}`;
                els.metricScenesSubtext.textContent = `${packageData.shotDensity || "unknown"} · 截图 ${packageData.stats.captureSceneCount}/${packageData.stats.sceneCount} · 音频 ${packageData.stats.audioSceneCount}/${packageData.stats.sceneCount}`;
                els.metricAssets.textContent = String(packageData.stats.materialAssetCount);
                els.metricAssetsSubtext.textContent = `远端下载 ${packageData.stats.remoteDownloadedCount}`;
                els.metricManual.textContent = String(packageData.stats.manualSelectionCount);
                els.metricManualSubtext.textContent = packageData.stats.shotOverrideCount > 0
                    ? `素材手选 ${packageData.stats.manualSelectionCount} · 参数精修 ${packageData.stats.shotOverrideCount}`
                    : (packageData.stats.manualSelectionCount > 0 ? "这些镜头会压过自动匹配" : "当前全部使用自动匹配");
            }

            function renderSummary(packageData) {
                if (!packageData) {
                    els.packageSummary.innerHTML = '<div class="empty-state">还没有选择 package。</div>';
                    return;
                }
                const remoteBadgeTone = packageData.stats.remoteDownloadedCount > 0 ? "ok" : "neutral";
                els.packageSummary.innerHTML = `
                    <div class="metric-card">
                        <div class="metric-label">Package 路径</div>
                        <div class="inline-code">${escapeHtml(packageData.packageDir)}</div>
                    </div>
                    <div class="metric-card">
                        <div class="metric-label">报告 / 请求</div>
                        <div>${escapeHtml(packageData.reportTitle || "Untitled")}</div>
                        <div class="muted">${escapeHtml(packageData.requestId || "无 request id")}</div>
                    </div>
                    <div class="status-row">
                        <span class="badge" data-tone="neutral">${escapeHtml(packageData.ticker || "Ticker 未知")}</span>
                        <span class="badge" data-tone="neutral">${escapeHtml(packageData.shotDensity || "shot density 未知")}</span>
                        <span class="badge" data-tone="${remoteBadgeTone}">远端素材 ${packageData.stats.remoteDownloadedCount}</span>
                        <span class="badge" data-tone="${packageData.stats.finalVideoExists ? "ok" : "warn"}">${packageData.stats.finalVideoExists ? "可预览成片" : "尚未成片"}</span>
                    </div>
                    <div class="metric-card">
                        <div class="metric-label">文件</div>
                        <div class="muted">Material index: ${escapeHtml(packageData.materialIndexRelativePath || "无")}</div>
                        <div class="muted">Shot overrides: ${escapeHtml(packageData.shotOverridesRelativePath || "无")}</div>
                        <div class="muted">Final video: ${escapeHtml(packageData.outputVideoRelativePath || "无")}</div>
                        <div class="muted">HTML snapshot: ${escapeHtml(packageData.reportHtmlRelativePath || "无")}</div>
                        <div class="muted">Capture scenes: ${packageData.stats.captureSceneCount}/${packageData.stats.sceneCount}</div>
                        <div class="muted">Audio scenes: ${packageData.stats.audioSceneCount}/${packageData.stats.sceneCount}</div>
                    </div>
                `;
            }

            function looksLikeReportPathInput(rawValue) {
                return /^[A-Za-z]:[\\/]/.test(rawValue)
                    || rawValue.startsWith("\\\\")
                    || rawValue.startsWith("/")
                    || rawValue.startsWith("./")
                    || rawValue.startsWith("../")
                    || rawValue.startsWith("~/")
                    || /[\\/]/.test(rawValue)
                        || /\\.(?:md|markdown)$/i.test(rawValue);
            }

            function suggestOutputDirFromReportInput() {
                if (els.createOutputDirInput.value.trim()) {
                    return;
                }
                const rawPath = els.createReportPathInput.value.trim();
                if (!rawPath || !looksLikeReportPathInput(rawPath)) {
                    return;
                }
                const separator = rawPath.includes("\\\\") && !rawPath.includes("/") ? "\\\\" : "/";
                const normalized = rawPath.replace(/[\\\\/]+$/, "");
                const parts = normalized.split(/[\\\\/]/).filter(Boolean);
                const filename = parts.pop();
                if (!filename) {
                    return;
                }
                const stem = filename.replace(/\\.[^.]+$/, "") || filename;
                const parent = rawPath.startsWith("/") ? `/${parts.join(separator)}` : parts.join(separator);
                els.createOutputDirInput.value = parent ? `${parent}${separator}${stem}-video_package` : `${stem}-video_package`;
                if (document.activeElement === els.createOutputDirInput) {
                    els.createOutputDirInput.select();
                }
            }

            function resetCreatePackageForm() {
                els.createReportPathInput.value = "";
                els.createOutputDirInput.value = "";
                els.createTargetMinutesInput.value = "7.25";
                els.createShotDensitySelect.value = "detailed";
                els.createRenderTemplateInput.value = "editorial_v1";
                els.createTtsProviderSelect.value = "silent";
                els.createServiceBaseUrlInput.value = "";
                els.createPrepareAssetsCheckbox.checked = true;
                els.createOverwriteCheckbox.checked = false;
                setCreatePackageFeedback("支持直接输入 report.md 路径或 Request ID；若勾选“同时准备截图和音频”，会尝试生成静音音频并抓本地 HTML 截图。", "neutral");
            }

            async function createPackageFromReport() {
                const reportInput = els.createReportPathInput.value.trim();
                if (!reportInput) {
                    setStatus("请先输入报告路径或 Request ID。", "warn");
                    setCreatePackageFeedback("报告路径或 Request ID 不能为空。", "warn");
                    return;
                }
                setStatus("正在从报告生成 package…");
                setCreatePackageFeedback("正在生成 package 并准备工作台资产…", "neutral");
                try {
                    const payload = await requestJson("/studio/video/api/create-package", {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            ...adminHeaders(),
                        },
                        body: JSON.stringify({
                            reportPath: reportInput,
                            outputDir: els.createOutputDirInput.value.trim() || null,
                            serviceBaseUrl: els.createServiceBaseUrlInput.value.trim() || null,
                            targetMinutes: Number(els.createTargetMinutesInput.value || 7.25),
                            shotDensity: els.createShotDensitySelect.value || "detailed",
                            renderTemplate: els.createRenderTemplateInput.value.trim() || "editorial_v1",
                            ttsProvider: els.createTtsProviderSelect.value || "silent",
                            prepareRenderAssets: els.createPrepareAssetsCheckbox.checked,
                            overwrite: els.createOverwriteCheckbox.checked,
                        }),
                    });
                    state.packageDir = payload.package.packageDir;
                    state.packageData = payload.package;
                    state.selectedShotKey = "";
                    state.remoteCandidates = [];
                    els.packagePathInput.value = payload.package.packageDir;
                    if (payload.packages?.items) {
                        state.packages = payload.packages.items;
                    }
                    renderPackages();
                    updateStudio(payload.package);

                    const preparedAssets = payload.preparedAssets || {};
                    const feedback = [
                        `已创建 package: ${payload.package.packageDir}`,
                        `源报告: ${payload.reportPath}`,
                    ];
                    if (preparedAssets.requested) {
                        feedback.push(
                            `已准备音频 ${preparedAssets.audioSceneCount || 0}/${payload.package.stats.sceneCount}，截图 ${preparedAssets.captureSceneCount || 0}/${payload.package.stats.sceneCount}，TTS provider: ${preparedAssets.audioProvider || "silent"}`
                        );
                    }
                    for (const warning of payload.warnings || []) {
                        feedback.push(`提示: ${warning}`);
                    }
                    const tone = (payload.warnings || []).length ? "warn" : "ok";
                    setCreatePackageFeedback(feedback, tone);
                    setStatus((payload.warnings || []).length ? "Package 已创建，但仍有准备提示。" : "Package 已创建并已载入。", tone);
                } catch (error) {
                    setCreatePackageFeedback(error.message || String(error), "danger");
                    setStatus(error.message || String(error), "danger");
                }
            }

            function renderShots(packageData) {
                const shots = flattenShots(packageData);
                if (!shots.length) {
                    els.shotsList.innerHTML = '<div class="empty-state">这个 package 里没有可显示的 shot。</div>';
                    els.selectedShotBadge.textContent = "未选中镜头";
                    return;
                }
                if (!state.selectedShotKey) {
                    state.selectedShotKey = shotKey(shots[0].sceneIndex, shots[0].shotIndex);
                }
                const current = getSelectedShot();
                els.selectedShotBadge.textContent = current ? `当前镜头 · Scene ${current.sceneIndex} / Shot ${current.shotIndex}` : "未选中镜头";
                els.shotsList.innerHTML = shots.map((shot) => {
                    const active = shotKey(shot.sceneIndex, shot.shotIndex) === state.selectedShotKey;
                    const previewPath = shot.previewRelativePath;
                    const preview = previewPath
                        ? (shot.previewType === "video"
                            ? `<video muted loop playsinline preload="metadata" src="${escapeHtml(mediaUrl(previewPath))}"></video>`
                            : `<img alt="${escapeHtml(shot.label)}" src="${escapeHtml(mediaUrl(previewPath))}" />`)
                        : '<div class="empty-state" style="height:100%; display:grid; place-items:center;">无预览</div>';
                    const selection = shot.selection?.name || "自动截图/默认画面";
                    const modeTone = shot.selection?.selectionMode === "manual" ? "ok" : (shot.selection ? "neutral" : "warn");
                    const modeText = shot.selection?.selectionMode === "manual" ? "手动" : (shot.selection ? "自动" : "未匹配");
                    const controls = shot.controls || {};
                    return `
                        <article class="shot-card" data-shot-key="${escapeHtml(shotKey(shot.sceneIndex, shot.shotIndex))}" data-active="${active ? "true" : "false"}">
                            <div class="shot-preview">${preview}</div>
                            <div class="shot-title-row">
                                <div>
                                    <div class="shot-title">Scene ${shot.sceneIndex} / Shot ${shot.shotIndex}</div>
                                    <div class="shot-meta">${escapeHtml(shot.label)}</div>
                                </div>
                                <span class="badge" data-tone="${modeTone}">${modeText}</span>
                            </div>
                            <div class="shot-meta">${escapeHtml(shot.sceneTitle || "")}</div>
                            <div class="shot-meta">当前素材: ${escapeHtml(selection)}</div>
                            <div class="shot-meta">顺序 ${escapeHtml(String(controls.timelineOrder ?? shot.shotIndex))} · 权重 ${escapeHtml(String(controls.durationWeight ?? 1))} · 运镜 ${escapeHtml(controls.cameraMove || shot.cameraMove || "focus_push")}</div>
                        </article>
                    `;
                }).join("");
                for (const node of els.shotsList.querySelectorAll("[data-shot-key]")) {
                    node.addEventListener("click", () => {
                        state.selectedShotKey = node.dataset.shotKey || "";
                        state.remoteCandidates = [];
                        renderShots(state.packageData);
                        renderShotControls(state.packageData);
                        renderRemoteSuggestions(state.packageData);
                        renderRemoteResults(state.packageData);
                        renderAssets(state.packageData);
                    });
                }
            }

            function renderAssets(packageData) {
                const assets = packageData?.assets || [];
                const currentShot = getSelectedShot();
                if (!assets.length) {
                    els.assetsGrid.innerHTML = '<div class="empty-state">当前 package 的 `materials/` 下还没有可用素材。</div>';
                    return;
                }
                const textFilter = state.textFilter.trim().toLowerCase();
                const visibleAssets = assets.filter((asset) => {
                    if (state.assetTypeFilter !== "all" && asset.materialType !== state.assetTypeFilter) {
                        return false;
                    }
                    if (!textFilter) {
                        return true;
                    }
                    const haystack = `${asset.name} ${asset.relativePath}`.toLowerCase();
                    return haystack.includes(textFilter);
                });
                if (!visibleAssets.length) {
                    els.assetsGrid.innerHTML = '<div class="empty-state">当前过滤条件下没有素材。</div>';
                    return;
                }
                els.assetsGrid.innerHTML = visibleAssets.map((asset) => {
                    const active = currentShot?.selection?.relativePath === asset.relativePath;
                    const preview = asset.materialType === "video"
                        ? `<video muted loop playsinline preload="metadata" src="${escapeHtml(mediaUrl(asset.relativePath))}"></video>`
                        : `<img alt="${escapeHtml(asset.name)}" src="${escapeHtml(mediaUrl(asset.relativePath))}" />`;
                    return `
                        <article class="asset-card" data-relative-path="${escapeHtml(asset.relativePath)}" data-active="${active ? "true" : "false"}">
                            <div class="asset-preview">${preview}</div>
                            <div class="asset-title-row">
                                <div class="asset-title">${escapeHtml(asset.name)}</div>
                                <span class="badge" data-tone="neutral">${asset.materialType === "video" ? "VIDEO" : "IMAGE"}</span>
                            </div>
                            <div class="asset-meta">${escapeHtml(asset.relativePath)}</div>
                            <div class="asset-meta">已被 ${asset.selectionCount} 个镜头使用</div>
                        </article>
                    `;
                }).join("");
                for (const node of els.assetsGrid.querySelectorAll("[data-relative-path]")) {
                    node.addEventListener("click", async () => {
                        if (!currentShot) {
                            setStatus("请先选择一个镜头，再指定素材。", "warn");
                            return;
                        }
                        await saveMaterialSelection(node.dataset.relativePath || "");
                    });
                }
            }

            function renderShotControls(packageData) {
                const currentShot = getSelectedShot();
                if (!packageData || !currentShot) {
                    els.shotControlsPanel.innerHTML = '<div class="empty-state">先从左侧选中一个 shot，再在这里做精修。</div>';
                    return;
                }
                const controls = currentShot.controls || {};
                const cameraMoves = ["focus_push", "zoom_in", "zoom_out", "pan_lr", "pan_rl", "compare_sweep", "path_sweep", "drift_up", "drift_down"];
                const cropBiases = ["top", "upper", "center", "bottom", "left", "right"];
                const cameraMoveOptions = cameraMoves.map((value) => `<option value="${value}" ${controls.cameraMove === value ? "selected" : ""}>${value}</option>`).join("");
                const cropBiasOptions = cropBiases.map((value) => `<option value="${value}" ${controls.cropBias === value ? "selected" : ""}>${value}</option>`).join("");
                els.shotControlsPanel.innerHTML = `
                    <div class="metric-card">
                        <div class="metric-label">当前镜头</div>
                        <div>Scene ${currentShot.sceneIndex} / Shot ${currentShot.shotIndex}</div>
                        <div class="muted">${escapeHtml(currentShot.label || "")}</div>
                    </div>
                    <div class="field-grid">
                        <label>
                            时间线顺序
                            <input id="timeline-order-input" type="number" step="0.1" min="0" value="${escapeHtml(String(controls.timelineOrder ?? currentShot.shotIndex))}" />
                        </label>
                        <label>
                            时长权重
                            <input id="duration-weight-input" type="number" step="0.05" min="0.05" value="${escapeHtml(String(controls.durationWeight ?? 1))}" />
                        </label>
                    </div>
                    <div class="field-grid">
                        <label>
                            运镜模式
                            <select id="camera-move-select">${cameraMoveOptions}</select>
                        </label>
                        <label>
                            取景偏置
                            <select id="crop-bias-select">${cropBiasOptions}</select>
                        </label>
                    </div>
                    <div class="field-grid">
                        <label>
                            动效强度
                            <input id="motion-strength-input" type="number" step="0.01" min="0.02" value="${escapeHtml(String(controls.motionStrength ?? 0.16))}" />
                        </label>
                        <label>
                            视频素材起始秒数
                            <input id="clip-start-input" type="number" step="0.1" min="0" value="${escapeHtml(String(controls.materialClipStartSeconds ?? 0))}" />
                        </label>
                    </div>
                    <div class="selection-actions">
                        <button class="button-soft" id="save-shot-controls-button" type="button">保存镜头精修</button>
                        <button class="button-danger" id="reset-shot-controls-button" type="button">清空镜头精修</button>
                    </div>
                    <p class="panel-note">当前 override ${controls.hasOverride ? "已启用" : "未启用"}。顺序和权重会直接影响 scene 内 shot 的拼接分配；起始秒数会作用到视频类素材。</p>
                `;
                document.getElementById("save-shot-controls-button")?.addEventListener("click", () => saveShotControls(false));
                document.getElementById("reset-shot-controls-button")?.addEventListener("click", () => saveShotControls(true));
            }

            function renderRemoteSuggestions(packageData) {
                const currentShot = getSelectedShot();
                if (!packageData || !currentShot) {
                    els.remoteSuggestionList.innerHTML = "";
                    els.remoteQueryInput.value = "";
                    return;
                }
                const suggestions = currentShot.remoteQueries || [];
                if (!els.remoteQueryInput.value.trim() && suggestions.length) {
                    els.remoteQueryInput.value = suggestions[0];
                }
                els.remoteSuggestionList.innerHTML = suggestions.map((query) => `
                    <button class="button-ghost" data-remote-query="${escapeHtml(query)}" type="button">${escapeHtml(query)}</button>
                `).join("");
                for (const node of els.remoteSuggestionList.querySelectorAll("[data-remote-query]")) {
                    node.addEventListener("click", () => {
                        els.remoteQueryInput.value = node.dataset.remoteQuery || "";
                    });
                }
            }

            function renderRemoteResults(packageData) {
                const currentShot = getSelectedShot();
                if (!packageData || !currentShot) {
                    els.remoteResultsGrid.innerHTML = '<div class="empty-state">选中 shot 后，才会在这里展示远端搜索结果。</div>';
                    return;
                }
                if (!state.remoteCandidates.length) {
                    els.remoteResultsGrid.innerHTML = '<div class="empty-state">还没有远端搜索结果。可以直接用推荐词搜索，也可以手动改 query。</div>';
                    return;
                }
                els.remoteResultsGrid.innerHTML = state.remoteCandidates.map((candidate, index) => {
                    const preview = candidate.materialType === "video"
                        ? `<video muted loop playsinline preload="metadata" src="${escapeHtml(candidate.url)}"></video>`
                        : `<img alt="${escapeHtml(candidate.name || candidate.query || 'remote material')}" src="${escapeHtml(candidate.url)}" />`;
                    return `
                        <article class="asset-card" data-remote-index="${index}">
                            <div class="asset-preview">${preview}</div>
                            <div class="asset-title-row">
                                <div class="asset-title">${escapeHtml(candidate.name || candidate.query || `candidate-${index + 1}`)}</div>
                                <span class="badge" data-tone="neutral">${escapeHtml((candidate.provider || els.remoteProviderSelect.value || "wikimedia").toUpperCase())}</span>
                            </div>
                            <div class="asset-meta">${escapeHtml(candidate.query || "")}</div>
                            <div class="asset-meta">${escapeHtml(candidate.materialType || "video")} · ${escapeHtml([candidate.width, candidate.height].filter(Boolean).join("x") || "尺寸未知")}</div>
                            <div class="selection-actions">
                                <button class="button-soft" type="button" data-remote-download="${index}">下载并绑定</button>
                                ${candidate.pageUrl ? `<a class="button-ghost" href="${escapeHtml(candidate.pageUrl)}" target="_blank" rel="noreferrer">来源页</a>` : ""}
                            </div>
                        </article>
                    `;
                }).join("");
                for (const node of els.remoteResultsGrid.querySelectorAll("[data-remote-download]")) {
                    node.addEventListener("click", async () => {
                        await downloadRemoteCandidate(Number(node.dataset.remoteDownload || -1));
                    });
                }
            }

            async function saveShotControls(reset) {
                const currentShot = getSelectedShot();
                if (!state.packageDir || !currentShot) {
                    setStatus("请先加载 package 并选中一个 shot。", "warn");
                    return;
                }
                const overrides = reset
                    ? {}
                    : {
                        timelineOrder: Number(document.getElementById("timeline-order-input")?.value || currentShot.shotIndex),
                        durationWeight: Number(document.getElementById("duration-weight-input")?.value || 1),
                        cameraMove: document.getElementById("camera-move-select")?.value || "focus_push",
                        cropBias: document.getElementById("crop-bias-select")?.value || "center",
                        motionStrength: Number(document.getElementById("motion-strength-input")?.value || 0.16),
                        materialClipStartSeconds: Number(document.getElementById("clip-start-input")?.value || 0),
                    };
                setStatus(reset ? "正在清空镜头精修…" : "正在保存镜头精修…");
                try {
                    const payload = await requestJson("/studio/video/api/shot-overrides", {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            ...adminHeaders(),
                        },
                        body: JSON.stringify({
                            packageDir: state.packageDir,
                            sceneIndex: currentShot.sceneIndex,
                            shotIndex: currentShot.shotIndex,
                            overrides,
                        }),
                    });
                    updateStudio(payload);
                    setStatus(reset ? "镜头精修已清空。" : "镜头精修已保存。", "ok");
                } catch (error) {
                    setStatus(error.message || String(error), "danger");
                }
            }

            async function searchRemoteCandidates() {
                const currentShot = getSelectedShot();
                if (!state.packageDir || !currentShot) {
                    setStatus("请先加载 package 并选中一个 shot。", "warn");
                    return;
                }
                const provider = els.remoteProviderSelect.value || "wikimedia";
                const query = els.remoteQueryInput.value.trim();
                setStatus(`正在搜索 ${provider} 远端素材…`);
                try {
                    const params = new URLSearchParams({
                        package_dir: state.packageDir,
                        scene_index: String(currentShot.sceneIndex),
                        shot_index: String(currentShot.shotIndex),
                        provider,
                    });
                    if (query) {
                        params.set("query", query);
                    }
                    const payload = await requestJson(`/studio/video/api/remote-search?${params.toString()}`);
                    state.remoteCandidates = payload.items || [];
                    renderRemoteResults(state.packageData);
                    setStatus(`远端搜索完成，返回 ${state.remoteCandidates.length} 个候选。`, "ok");
                } catch (error) {
                    state.remoteCandidates = [];
                    renderRemoteResults(state.packageData);
                    setStatus(error.message || String(error), "danger");
                }
            }

            async function downloadRemoteCandidate(index) {
                const currentShot = getSelectedShot();
                const candidate = state.remoteCandidates[index];
                if (!state.packageDir || !currentShot || !candidate) {
                    setStatus("当前没有可下载的远端候选素材。", "warn");
                    return;
                }
                setStatus("正在下载远端素材并绑定到当前镜头…");
                try {
                    const payload = await requestJson("/studio/video/api/remote-download", {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            ...adminHeaders(),
                        },
                        body: JSON.stringify({
                            packageDir: state.packageDir,
                            sceneIndex: currentShot.sceneIndex,
                            shotIndex: currentShot.shotIndex,
                            autoSelect: true,
                            candidate,
                        }),
                    });
                    updateStudio(payload.package);
                    setStatus(`远端素材已下载并绑定: ${payload.downloadedRelativePath || "materials/"}`, "ok");
                } catch (error) {
                    setStatus(error.message || String(error), "danger");
                }
            }

            function updateStudio(packageData) {
                state.packageData = packageData;
                renderMetrics(packageData);
                renderPreview(packageData);
                renderSummary(packageData);
                renderShots(packageData);
                renderShotControls(packageData);
                renderRemoteSuggestions(packageData);
                renderRemoteResults(packageData);
                renderAssets(packageData);
            }

            async function fetchPackages() {
                setStatus("正在刷新可用 package…");
                try {
                    const payload = await requestJson("/studio/video/api/packages");
                    state.packages = payload.items || [];
                    renderPackages();
                    setStatus(`已发现 ${state.packages.length} 个 package。`, "ok");
                } catch (error) {
                    setStatus(error.message || String(error), "danger");
                }
            }

            async function loadPackage(explicitPackageDir = "") {
                const nextPackageDir = (explicitPackageDir || els.packagePathInput.value || els.packageSelect.value || "").trim();
                if (!nextPackageDir) {
                    setStatus("请输入 package 目录，或者先从发现列表里选择一个。", "warn");
                    return;
                }
                setStatus("正在读取 package 摘要…");
                try {
                    const payload = await requestJson(`/studio/video/api/package?package_dir=${encodeURIComponent(nextPackageDir)}`);
                    state.packageDir = payload.packageDir;
                    state.selectedShotKey = "";
                    state.remoteCandidates = [];
                    els.packagePathInput.value = payload.packageDir;
                    renderPackages();
                    updateStudio(payload);
                    setStatus(`已加载 package: ${payload.packageDir}`, "ok");
                } catch (error) {
                    setStatus(error.message || String(error), "danger");
                }
            }

            async function saveMaterialSelection(relativePath) {
                const currentShot = getSelectedShot();
                if (!state.packageDir || !currentShot) {
                    setStatus("当前没有选中的 package 或 shot。", "warn");
                    return;
                }
                setStatus("正在保存镜头素材选择…");
                try {
                    const payload = await requestJson("/studio/video/api/material-selection", {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            ...adminHeaders(),
                        },
                        body: JSON.stringify({
                            packageDir: state.packageDir,
                            sceneIndex: currentShot.sceneIndex,
                            shotIndex: currentShot.shotIndex,
                            materialRelativePath: relativePath || null,
                        }),
                    });
                    updateStudio(payload);
                    setStatus(relativePath ? "素材绑定成功。" : "已恢复自动匹配。", "ok");
                } catch (error) {
                    setStatus(error.message || String(error), "danger");
                }
            }

            async function rerenderPackage() {
                if (!state.packageDir) {
                    setStatus("请先加载一个 package。", "warn");
                    return;
                }
                setStatus("正在重新渲染当前 package，这一步可能需要一点时间…");
                try {
                    const payload = await requestJson("/studio/video/api/render", {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            ...adminHeaders(),
                        },
                        body: JSON.stringify({ packageDir: state.packageDir }),
                    });
                    updateStudio(payload.package);
                    setStatus(`渲染完成: ${payload.outputVideoRelativePath || "render/final-video.mp4"}`, "ok");
                } catch (error) {
                    setStatus(error.message || String(error), "danger");
                }
            }

            els.packageSelect.addEventListener("change", () => {
                if (els.packageSelect.value) {
                    els.packagePathInput.value = els.packageSelect.value;
                }
            });
            els.createReportPathInput.addEventListener("blur", suggestOutputDirFromReportInput);
            els.createPackageButton.addEventListener("click", createPackageFromReport);
            els.createPackageResetButton.addEventListener("click", resetCreatePackageForm);
            els.loadPackageButton.addEventListener("click", () => loadPackage());
            els.reloadPackageButton.addEventListener("click", () => loadPackage(state.packageDir));
            els.refreshPackagesButton.addEventListener("click", fetchPackages);
            els.renderButton.addEventListener("click", rerenderPackage);
            els.assetFilterInput.addEventListener("input", () => {
                state.textFilter = els.assetFilterInput.value || "";
                renderAssets(state.packageData);
            });
            els.filterVideosButton.addEventListener("click", () => {
                state.assetTypeFilter = "video";
                renderAssets(state.packageData);
            });
            els.filterImagesButton.addEventListener("click", () => {
                state.assetTypeFilter = "image";
                renderAssets(state.packageData);
            });
            els.filterClearButton.addEventListener("click", () => {
                state.assetTypeFilter = "all";
                state.textFilter = "";
                els.assetFilterInput.value = "";
                renderAssets(state.packageData);
            });
            els.resetSelectionButton.addEventListener("click", () => saveMaterialSelection(""));
            els.remoteSearchButton.addEventListener("click", searchRemoteCandidates);
            els.remoteSearchResetButton.addEventListener("click", () => {
                state.remoteCandidates = [];
                els.remoteQueryInput.value = "";
                renderRemoteSuggestions(state.packageData);
                renderRemoteResults(state.packageData);
            });

            resetCreatePackageForm();
            fetchPackages();
        </script>
    </body>
</html>
"""
    return page.replace("__INITIAL_STATE__", initial_state)


def discover_video_packages(settings: ServiceSettings, *, limit: int = 24) -> dict[str, object]:
    items: list[dict[str, object]] = []
    seen: set[Path] = set()
    for root in _allowed_roots(settings):
        if not root.exists() or not root.is_dir():
            continue
        for manifest_path in root.rglob("scene-manifest.json"):
            package_dir = manifest_path.parent.resolve()
            if package_dir in seen:
                continue
            seen.add(package_dir)
            try:
                manifest = load_scene_manifest(package_dir)
            except Exception:
                continue
            paths = resolve_package_paths(package_dir)
            materials_dir = resolve_materials_dir(package_dir)
            updated_at_ts = max(
                manifest_path.stat().st_mtime,
                paths.output_video_path.stat().st_mtime if paths.output_video_path.is_file() else manifest_path.stat().st_mtime,
            )
            items.append(
                {
                    "packageDir": str(package_dir),
                    "label": _package_label(manifest=manifest, package_dir=package_dir),
                    "reportTitle": manifest.get("reportTitle") or package_dir.name,
                    "ticker": manifest.get("ticker"),
                    "requestId": manifest.get("requestId"),
                    "finalVideoExists": paths.output_video_path.is_file(),
                    "materialAssetCount": count_material_assets(materials_dir),
                    "updatedAt": updated_at_ts,
                    "updatedAtLabel": _format_timestamp_label(updated_at_ts),
                }
            )
    items.sort(key=lambda item: float(item.get("updatedAt", 0.0)), reverse=True)
    return {"items": items[: max(limit, 1)]}


def create_video_studio_package(
    settings: ServiceSettings,
    *,
    report_path: str | Path,
    output_dir: str | Path | None,
    service_base_url: str | None,
    target_minutes: float,
    shot_density: str,
    render_template: str,
    tts_provider: str,
    prepare_render_assets: bool,
    overwrite: bool,
    synthesize_package_audio_impl: Callable[..., object] = synthesize_package_audio,
    capture_package_screenshots_impl: Callable[..., object] = capture_package_screenshots,
) -> dict[str, object]:
    resolved_report_path = resolve_video_studio_report_path(settings, report_path)
    resolved_output_dir = resolve_video_studio_output_dir(settings, output_dir, resolved_report_path)

    if resolved_output_dir.exists():
        if any(resolved_output_dir == root for root in _allowed_roots(settings)):
            raise ServiceError(
                status_code=400,
                code="video_package_output_invalid",
                message="output_dir must be a dedicated package directory, not a workspace/runtime root",
                retryable=False,
            )
        if any(resolved_output_dir.iterdir()) and not (resolved_output_dir / "scene-manifest.json").is_file() and not overwrite:
            raise ServiceError(
                status_code=409,
                code="video_package_output_exists",
                message="output_dir already contains files; choose an empty directory or pass overwrite=true for an existing package directory",
                retryable=False,
            )
        if any(resolved_output_dir.iterdir()) and not (resolved_output_dir / "scene-manifest.json").is_file() and overwrite:
            raise ServiceError(
                status_code=400,
                code="video_package_output_invalid",
                message="overwrite=true is only allowed for an existing package directory containing scene-manifest.json",
                retryable=False,
            )
        if not overwrite:
            raise ServiceError(
                status_code=409,
                code="video_package_output_exists",
                message="output_dir already exists; pass overwrite=true to replace it",
                retryable=False,
            )
        shutil.rmtree(resolved_output_dir)

    package = build_report_video_package(
        resolved_report_path,
        service_base_url=str(service_base_url).strip() or None,
        target_duration_seconds=max(int(float(target_minutes) * 60), 60),
        shot_density=str(shot_density or "detailed").strip() or "detailed",
        render_template=str(render_template or "editorial_v1").strip() or "editorial_v1",
    )
    write_report_video_package(package, resolved_output_dir)

    warnings: list[str] = []
    audio_provider = normalize_tts_provider(str(tts_provider or "silent"))

    if prepare_render_assets:
        try:
            synthesize_package_audio_impl(
                resolved_output_dir,
                provider=audio_provider,
                overwrite=True,
            )
        except Exception as exc:
            if audio_provider != "silent":
                warnings.append(
                    f"TTS provider {audio_provider} failed and Studio fell back to silent audio: {exc}"
                )
                synthesize_package_audio_impl(
                    resolved_output_dir,
                    provider="silent",
                    overwrite=True,
                )
                audio_provider = "silent"
            else:
                raise

        try:
            capture_package_screenshots_impl(
                resolved_output_dir,
                html_report_url=None,
                overwrite=True,
            )
        except Exception as exc:
            logger.warning("studio package capture preparation failed", exc_info=True)
            warnings.append(
                "Screenshot capture failed; install Playwright Chromium or prepare local materials before rendering. "
                f"Details: {exc}"
            )

    return {
        "createdPackageDir": str(resolved_output_dir),
        "reportPath": str(resolved_report_path),
        "warnings": warnings,
        "preparedAssets": {
            "requested": bool(prepare_render_assets),
            "audioProvider": audio_provider,
            "audioSceneCount": _count_audio_scenes(resolved_output_dir),
            "captureSceneCount": _count_capture_scenes(resolved_output_dir),
        },
        "package": load_video_studio_package(settings, resolved_output_dir),
        "packages": discover_video_packages(settings),
    }


def load_video_studio_package(settings: ServiceSettings, package_dir: str | Path) -> dict[str, object]:
    resolved_package_dir = resolve_video_studio_package_dir(settings, package_dir)
    paths = resolve_package_paths(resolved_package_dir)
    manifest = load_scene_manifest(resolved_package_dir)
    capture_index = load_capture_index(resolved_package_dir)
    shot_overrides = load_shot_overrides(resolved_package_dir)
    materials_dir = resolve_materials_dir(resolved_package_dir)
    if materials_dir is not None and count_material_assets(materials_dir) > 0:
        build_material_index(resolved_package_dir, materials_dir=materials_dir)
    material_index = load_material_index(resolved_package_dir)
    remote_manifest = _load_optional_json(paths.materials_dir / "remote-materials.json")
    capture_entries = {
        (int(entry.get("sceneIndex", 0)), int(entry.get("shotIndex", 1))): entry
        for entry in capture_index.get("entries", [])
        if _is_int(entry.get("sceneIndex")) and _is_int(entry.get("shotIndex"))
    }
    material_entries = {
        (int(entry.get("sceneIndex", 0)), int(entry.get("shotIndex", 1))): entry
        for entry in material_index.get("entries", [])
        if _is_int(entry.get("sceneIndex")) and _is_int(entry.get("shotIndex"))
    }
    override_entries = {
        (int(entry.get("sceneIndex", 0)), int(entry.get("shotIndex", 1))): entry
        for entry in shot_overrides.get("entries", [])
        if _is_int(entry.get("sceneIndex")) and _is_int(entry.get("shotIndex"))
    }
    selection_counts: dict[str, int] = {}
    for entry in material_index.get("entries", []):
        raw_path = str(entry.get("materialPath") or "").strip()
        if raw_path:
            selection_counts[raw_path] = selection_counts.get(raw_path, 0) + 1

    scenes_payload: list[dict[str, object]] = []
    shot_count = 0
    manual_count = 0
    for scene in manifest.get("scenes", []):
        scene_index = int(scene.get("index", 0))
        shots_payload: list[dict[str, object]] = []
        for shot in _iter_scene_shots(scene):
            shot_index = int(shot.get("shot_index", 1))
            shot_count += 1
            material_entry = material_entries.get((scene_index, shot_index))
            override_entry = override_entries.get((scene_index, shot_index))
            selection_payload = _build_selection_payload(
                package_dir=resolved_package_dir,
                material_entry=material_entry,
            )
            if selection_payload is not None and selection_payload.get("selectionMode") == "manual":
                manual_count += 1
            capture_path = _resolve_capture_preview_path(
                package_dir=resolved_package_dir,
                scene_index=scene_index,
                shot_index=shot_index,
                capture_entry=capture_entries.get((scene_index, shot_index)),
            )
            preview_relative_path = selection_payload.get("relativePath") if selection_payload is not None else _relative_to_package(resolved_package_dir, capture_path)
            preview_type = selection_payload.get("materialType") if selection_payload is not None else (resolve_material_type(capture_path) or "image")
            remote_queries = build_remote_material_queries(manifest=manifest, scene=scene, shot=shot)[:4]
            shots_payload.append(
                {
                    "sceneIndex": scene_index,
                    "shotIndex": shot_index,
                    "label": shot.get("label") or f"Shot {shot_index}",
                    "focusTargets": list(shot.get("focus_targets") or []),
                    "cameraMove": shot.get("camera_move"),
                    "durationWeight": shot.get("duration_weight"),
                    "controls": _build_shot_controls_payload(shot=shot, override_entry=override_entry),
                    "remoteQueries": remote_queries,
                    "selection": selection_payload,
                    "captureRelativePath": _relative_to_package(resolved_package_dir, capture_path),
                    "previewRelativePath": preview_relative_path,
                    "previewType": preview_type,
                }
            )
        scenes_payload.append(
            {
                "sceneIndex": scene_index,
                "title": scene.get("title", f"Scene {scene_index}"),
                "objective": scene.get("objective"),
                "shots": shots_payload,
            }
        )

    asset_payload = _build_asset_payload(
        package_dir=resolved_package_dir,
        materials_dir=materials_dir,
        selection_counts=selection_counts,
    )
    capture_scene_count = _count_capture_scenes(resolved_package_dir)
    audio_scene_count = _count_audio_scenes(resolved_package_dir)
    return {
        "packageDir": str(resolved_package_dir),
        "reportTitle": manifest.get("reportTitle") or resolved_package_dir.name,
        "ticker": manifest.get("ticker"),
        "requestId": manifest.get("requestId"),
        "shotDensity": manifest.get("shotDensity"),
        "renderTemplate": manifest.get("renderTemplate"),
        "materialsDir": str(materials_dir) if materials_dir is not None else None,
        "materialIndexRelativePath": _relative_to_package(resolved_package_dir, paths.material_index_path),
        "outputVideoRelativePath": _relative_to_package(resolved_package_dir, paths.output_video_path),
        "reportHtmlRelativePath": _relative_to_package(resolved_package_dir, paths.html_snapshot_path),
        "captionsRelativePath": _relative_to_package(resolved_package_dir, paths.captions_path),
        "remoteMaterialsRelativePath": _relative_to_package(resolved_package_dir, paths.materials_dir / "remote-materials.json"),
        "shotOverridesRelativePath": _relative_to_package(resolved_package_dir, paths.shot_overrides_path),
        "stats": {
            "sceneCount": len(scenes_payload),
            "shotCount": shot_count,
            "materialAssetCount": len(asset_payload),
            "manualSelectionCount": manual_count,
            "shotOverrideCount": len(override_entries),
            "remoteDownloadedCount": int(remote_manifest.get("downloadedCount", 0)) if isinstance(remote_manifest, dict) else 0,
            "captureSceneCount": capture_scene_count,
            "audioSceneCount": audio_scene_count,
            "finalVideoExists": bool(paths.output_video_path.is_file()),
        },
        "assets": asset_payload,
        "scenes": scenes_payload,
    }


def save_video_studio_material_selection(
    settings: ServiceSettings,
    *,
    package_dir: str | Path,
    scene_index: int,
    shot_index: int,
    material_relative_path: str | None,
) -> dict[str, object]:
    resolved_package_dir = resolve_video_studio_package_dir(settings, package_dir)
    relative_value = str(material_relative_path or "").strip()
    candidate_path: Path | None = None
    if relative_value:
        candidate_path = _resolve_package_relative_path(
            package_dir=resolved_package_dir,
            relative_path=relative_value,
            expect_file=True,
        )
    save_manual_material_selection(
        resolved_package_dir,
        scene_index=scene_index,
        shot_index=shot_index,
        material_path=candidate_path,
    )
    return load_video_studio_package(settings, resolved_package_dir)


def save_video_studio_shot_overrides(
    settings: ServiceSettings,
    *,
    package_dir: str | Path,
    scene_index: int,
    shot_index: int,
    overrides: dict[str, object],
) -> dict[str, object]:
    resolved_package_dir = resolve_video_studio_package_dir(settings, package_dir)
    scene, shot = _resolve_scene_and_shot(resolved_package_dir, scene_index=scene_index, shot_index=shot_index)
    normalized_override = _normalize_shot_override_payload(overrides)
    paths = resolve_package_paths(resolved_package_dir)
    existing = load_shot_overrides(resolved_package_dir)
    entries = [
        entry
        for entry in existing.get("entries", [])
        if not (
            int(entry.get("sceneIndex", -1)) == int(scene_index)
            and int(entry.get("shotIndex", -1)) == int(shot_index)
        )
    ]
    if normalized_override:
        entries.append(
            {
                "sceneIndex": int(scene_index),
                "sceneTitle": scene.get("title", "Scene"),
                "shotIndex": int(shot_index),
                "shotLabel": shot.get("label") or f"Shot {int(shot_index)}",
                **normalized_override,
            }
        )

    if entries:
        write_json(paths.shot_overrides_path, {"version": 1, "entries": entries})
    elif paths.shot_overrides_path.exists():
        paths.shot_overrides_path.unlink()

    return load_video_studio_package(settings, resolved_package_dir)


def search_video_studio_remote_candidates(
    settings: ServiceSettings,
    *,
    package_dir: str | Path,
    scene_index: int,
    shot_index: int,
    provider: str,
    query: str | None = None,
    limit: int = 12,
    search_remote_material_candidates_impl: Callable[..., list[RemoteMaterialCandidate]] = search_remote_material_candidates,
) -> dict[str, object]:
    resolved_package_dir = resolve_video_studio_package_dir(settings, package_dir)
    normalized_provider = normalize_remote_material_providers([provider])[0]
    manifest = load_scene_manifest(resolved_package_dir)
    scene, shot = _resolve_scene_and_shot(resolved_package_dir, scene_index=scene_index, shot_index=shot_index)
    raw_query = str(query or "").strip()
    queries = [raw_query] if raw_query else build_remote_material_queries(manifest=manifest, scene=scene, shot=shot)[:4]
    items: list[dict[str, object]] = []
    seen_urls: set[str] = set()

    try:
        with requests.Session() as session:
            for current_query in queries:
                candidates = search_remote_material_candidates_impl(
                    session=session,
                    provider=normalized_provider,
                    query=current_query,
                )
                for candidate in candidates:
                    if candidate.url in seen_urls:
                        continue
                    seen_urls.add(candidate.url)
                    items.append(_serialize_remote_candidate(candidate))
                    if len(items) >= max(limit, 1):
                        break
                if len(items) >= max(limit, 1):
                    break
    except (RuntimeError, ValueError, requests.RequestException) as exc:
        raise ServiceError(
            status_code=502,
            code="remote_material_search_failed",
            message=str(exc) or "remote material search failed",
            retryable=True,
        ) from exc

    return {
        "provider": normalized_provider,
        "queries": queries,
        "items": items,
    }


def download_video_studio_remote_candidate(
    settings: ServiceSettings,
    *,
    package_dir: str | Path,
    scene_index: int,
    shot_index: int,
    candidate_payload: dict[str, object],
    auto_select: bool = True,
    download_remote_material_candidate_impl: Callable[..., Path | None] = download_remote_material_candidate,
) -> dict[str, object]:
    resolved_package_dir = resolve_video_studio_package_dir(settings, package_dir)
    _resolve_scene_and_shot(resolved_package_dir, scene_index=scene_index, shot_index=shot_index)
    normalized_provider = normalize_remote_material_providers([str(candidate_payload.get("provider") or "")])[0]
    materials_dir = resolve_package_paths(resolved_package_dir).materials_dir
    materials_dir.mkdir(parents=True, exist_ok=True)
    candidate = RemoteMaterialCandidate(
        provider=normalized_provider,
        query=str(candidate_payload.get("query") or "").strip() or f"scene-{scene_index}-shot-{shot_index}",
        url=str(candidate_payload.get("url") or "").strip(),
        material_type=str(candidate_payload.get("materialType") or "video").strip().lower() or "video",
        page_url=str(candidate_payload.get("pageUrl") or "").strip() or None,
        duration_seconds=_coerce_optional_float(candidate_payload.get("durationSeconds"), minimum=0.0),
        width=_coerce_optional_int(candidate_payload.get("width"), minimum=1),
        height=_coerce_optional_int(candidate_payload.get("height"), minimum=1),
    )
    if not candidate.url:
        raise ServiceError(
            status_code=400,
            code="remote_material_candidate_invalid",
            message="candidate url is required",
            retryable=False,
        )

    ordinal = _next_remote_material_ordinal(
        materials_dir=materials_dir,
        scene_index=scene_index,
        shot_index=shot_index,
        provider=normalized_provider,
    )
    try:
        with requests.Session() as session:
            destination_path = download_remote_material_candidate_impl(
                session=session,
                candidate=candidate,
                materials_dir=materials_dir,
                scene_index=scene_index,
                shot_index=shot_index,
                ordinal=ordinal,
            )
    except (RuntimeError, ValueError, requests.RequestException) as exc:
        raise ServiceError(
            status_code=502,
            code="remote_material_download_failed",
            message=str(exc) or "remote material download failed",
            retryable=True,
        ) from exc

    if destination_path is None:
        raise ServiceError(
            status_code=502,
            code="remote_material_download_failed",
            message="remote material download produced no file",
            retryable=True,
        )

    _append_remote_material_manifest(
        package_dir=resolved_package_dir,
        scene_index=scene_index,
        shot_index=shot_index,
        candidate=candidate,
        destination_path=destination_path,
    )
    if auto_select:
        save_manual_material_selection(
            resolved_package_dir,
            scene_index=scene_index,
            shot_index=shot_index,
            material_path=destination_path,
        )
    else:
        build_material_index(resolved_package_dir, materials_dir=materials_dir)

    return {
        "downloadedRelativePath": _relative_to_package(resolved_package_dir, destination_path),
        "package": load_video_studio_package(settings, resolved_package_dir),
    }


def render_video_studio_package(
    settings: ServiceSettings,
    *,
    package_dir: str | Path,
    render_package_video_impl: Callable[..., Path] = render_package_video,
    capture_package_screenshots_impl: Callable[..., object] = capture_package_screenshots,
) -> dict[str, object]:
    resolved_package_dir = resolve_video_studio_package_dir(settings, package_dir)
    materials_dir = resolve_materials_dir(resolved_package_dir)
    missing_capture_paths = _list_missing_primary_capture_paths(resolved_package_dir)
    if missing_capture_paths:
        try:
            capture_package_screenshots_impl(
                resolved_package_dir,
                html_report_url=None,
                overwrite=False,
            )
        except FileNotFoundError as exc:
            raise ServiceError(
                status_code=409,
                code="video_capture_source_missing",
                message=str(exc) or "no HTML report source is available for screenshot capture",
                retryable=False,
            ) from exc
        except RuntimeError as exc:
            message = str(exc) or "video screenshot capture failed"
            normalized_message = message.lower()
            if "playwright" in normalized_message or "chromium" in normalized_message or "video extras" in normalized_message:
                raise ServiceError(
                    status_code=503,
                    code="video_capture_dependency_missing",
                    message=message,
                    retryable=False,
                ) from exc
            raise ServiceError(
                status_code=500,
                code="video_capture_failed",
                message=message,
                retryable=True,
            ) from exc
        missing_capture_paths = _list_missing_primary_capture_paths(resolved_package_dir)
        if missing_capture_paths:
            raise ServiceError(
                status_code=409,
                code="video_render_assets_missing",
                message=f"scene screenshot missing: {missing_capture_paths[0]}",
                retryable=False,
            )

    try:
        output_path = render_package_video_impl(
            resolved_package_dir,
            output_path=resolve_package_paths(resolved_package_dir).output_video_path,
            materials_dir=materials_dir,
            overwrite=True,
            burn_subtitles=True,
            embed_subtitles=True,
        )
    except FileNotFoundError as exc:
        raise ServiceError(
            status_code=409,
            code="video_render_assets_missing",
            message=str(exc) or "video render assets are missing",
            retryable=False,
        ) from exc
    except ValueError as exc:
        raise ServiceError(
            status_code=400,
            code="video_render_invalid",
            message=str(exc) or "video render request is invalid",
            retryable=False,
        ) from exc
    except RuntimeError as exc:
        message = str(exc) or "video render failed"
        normalized_message = message.lower()
        if "video extras" in normalized_message or "imageio-ffmpeg" in normalized_message:
            raise ServiceError(
                status_code=503,
                code="video_render_dependency_missing",
                message=message,
                retryable=False,
            ) from exc
        raise ServiceError(
            status_code=500,
            code="video_render_failed",
            message=message,
            retryable=True,
        ) from exc
    return {
        "outputVideoRelativePath": _relative_to_package(resolved_package_dir, output_path),
        "package": load_video_studio_package(settings, resolved_package_dir),
    }


def _list_missing_primary_capture_paths(package_dir: str | Path) -> list[Path]:
    manifest = load_scene_manifest(package_dir)
    paths = resolve_package_paths(package_dir)
    missing_paths: list[Path] = []
    for scene in manifest.get("scenes", []):
        scene_index = int(scene.get("index", 0))
        capture_path = paths.captures_dir / f"scene-{scene_index:02d}.png"
        if not capture_path.is_file():
            missing_paths.append(capture_path)
    return missing_paths


__all__ = [
    "create_video_studio_package",
    "discover_video_packages",
    "download_video_studio_remote_candidate",
    "load_video_studio_package",
    "render_video_studio_package",
    "render_video_studio_page",
    "resolve_video_studio_media_response",
    "resolve_video_studio_output_dir",
    "resolve_video_studio_package_dir",
    "resolve_video_studio_report_path",
    "save_video_studio_material_selection",
    "save_video_studio_shot_overrides",
    "search_video_studio_remote_candidates",
]


def resolve_video_studio_media_response(
    settings: ServiceSettings,
    *,
    package_dir: str | Path,
    relative_path: str,
) -> FileResponse:
    resolved_package_dir = resolve_video_studio_package_dir(settings, package_dir)
    candidate = _resolve_package_relative_path(
        package_dir=resolved_package_dir,
        relative_path=relative_path,
        expect_file=True,
    )
    media_type, _ = mimetypes.guess_type(candidate.name)
    if candidate.suffix.lower() == ".md":
        media_type = media_type or "text/markdown; charset=utf-8"
    if candidate.suffix.lower() == ".srt":
        media_type = media_type or "text/plain; charset=utf-8"
    if candidate.suffix.lower() == ".json":
        media_type = media_type or "application/json"
    return FileResponse(candidate, media_type=media_type)


def resolve_video_studio_package_dir(settings: ServiceSettings, package_dir: str | Path) -> Path:
    raw_value = str(package_dir or "").strip()
    if not raw_value:
        raise ServiceError(
            status_code=400,
            code="video_package_required",
            message="package_dir is required",
            retryable=False,
        )

    candidate = Path(raw_value).expanduser().resolve()
    if not candidate.is_dir():
        raise ServiceError(
            status_code=404,
            code="video_package_not_found",
            message="video package directory not found",
            retryable=False,
        )
    if not (candidate / "scene-manifest.json").is_file():
        raise ServiceError(
            status_code=400,
            code="video_package_invalid",
            message="package_dir must contain scene-manifest.json",
            retryable=False,
        )
    if not any(_is_within(candidate, root) for root in _allowed_roots(settings)):
        raise ServiceError(
            status_code=403,
            code="video_package_forbidden",
            message="video package must stay inside the workspace/runtime roots",
            retryable=False,
        )
    return candidate


def _try_resolve_video_studio_report_candidate(report_input: str) -> Path | None:
    try:
        return Path(report_input).expanduser().resolve()
    except (OSError, RuntimeError, ValueError):
        return None


def _validate_video_studio_report_candidate(settings: ServiceSettings, candidate: Path) -> Path:
    if not candidate.is_file():
        raise ServiceError(
            status_code=404,
            code="video_report_not_found",
            message="report markdown file not found",
            retryable=False,
        )
    if candidate.suffix.lower() not in {".md", ".markdown"}:
        raise ServiceError(
            status_code=400,
            code="video_report_invalid",
            message="report input must resolve to a markdown file",
            retryable=False,
        )
    if not any(_is_within(candidate, root) for root in _allowed_roots(settings)):
        raise ServiceError(
            status_code=403,
            code="video_report_forbidden",
            message="report markdown must stay inside the workspace/runtime roots",
            retryable=False,
        )
    return candidate


def resolve_video_studio_report_path(settings: ServiceSettings, report_path: str | Path) -> Path:
    raw_value = str(report_path or "").strip()
    if not raw_value:
        raise ServiceError(
            status_code=400,
            code="video_report_required",
            message="report_path is required",
            retryable=False,
        )

    candidate = _try_resolve_video_studio_report_candidate(raw_value)
    if candidate is not None and candidate.is_file():
        return _validate_video_studio_report_candidate(settings, candidate)

    artifact_manager = JobReportArtifactManager(settings.report_artifacts_dir)
    artifact = artifact_manager.find_report_by_request_id(raw_value)
    if artifact is not None:
        return _validate_video_studio_report_candidate(settings, artifact.markdown_path.resolve())

    raise ServiceError(
        status_code=404,
        code="video_report_not_found",
        message="reportPath must be a markdown file path or a Request ID for an existing generated report",
        retryable=False,
    )


def resolve_video_studio_output_dir(
    settings: ServiceSettings,
    output_dir: str | Path | None,
    report_path: Path,
) -> Path:
    raw_value = str(output_dir or "").strip()
    candidate = (
        Path(raw_value).expanduser().resolve()
        if raw_value
        else (report_path.parent / f"{report_path.stem}-video_package").resolve()
    )
    if candidate.exists() and not candidate.is_dir():
        raise ServiceError(
            status_code=400,
            code="video_package_output_invalid",
            message="output_dir must be a directory path",
            retryable=False,
        )
    if any(candidate == root for root in _allowed_roots(settings)):
        raise ServiceError(
            status_code=400,
            code="video_package_output_invalid",
            message="output_dir must be a dedicated package directory, not a workspace/runtime root",
            retryable=False,
        )
    if not any(_is_within(candidate, root) for root in _allowed_roots(settings)):
        raise ServiceError(
            status_code=403,
            code="video_package_output_forbidden",
            message="output_dir must stay inside the workspace/runtime roots",
            retryable=False,
        )
    return candidate


def _allowed_roots(settings: ServiceSettings) -> tuple[Path, ...]:
    workspace_root = Path.cwd().resolve()
    candidates = [
        workspace_root,
        (workspace_root / "runtime_reports").resolve(),
        (workspace_root / "results").resolve(),
        Path(settings.report_artifacts_dir).expanduser().resolve(),
    ]
    deduplicated: list[Path] = []
    for candidate in candidates:
        if candidate not in deduplicated:
            deduplicated.append(candidate)
    return tuple(deduplicated)


def _package_label(*, manifest: dict, package_dir: Path) -> str:
    ticker = str(manifest.get("ticker") or "").strip()
    title = str(manifest.get("reportTitle") or package_dir.name).strip()
    request_id = str(manifest.get("requestId") or "").strip()
    if ticker and title and ticker not in title:
        label = f"{ticker} · {title}"
    else:
        label = title or ticker or package_dir.name
    if request_id:
        return f"{label} · {request_id}"
    return label


def _format_timestamp_label(timestamp_value: float) -> str:
    return datetime.fromtimestamp(timestamp_value).strftime("%Y-%m-%d %H:%M")


def _iter_scene_shots(scene: dict) -> list[dict]:
    raw_shots = scene.get("shots")
    if isinstance(raw_shots, list) and raw_shots:
        return raw_shots
    return [
        {
            "shot_index": 1,
            "label": scene.get("title", "Scene"),
            "focus_targets": list(scene.get("focus_targets") or []),
        }
    ]


def _resolve_scene_and_shot(package_dir: Path, *, scene_index: int, shot_index: int) -> tuple[dict, dict]:
    manifest = load_scene_manifest(package_dir)
    scene = next((item for item in manifest.get("scenes", []) if int(item.get("index", 0)) == int(scene_index)), None)
    if scene is None:
        raise ServiceError(
            status_code=404,
            code="video_scene_not_found",
            message="scene not found in package manifest",
            retryable=False,
        )
    shot = next((item for item in _iter_scene_shots(scene) if int(item.get("shot_index", 1)) == int(shot_index)), None)
    if shot is None:
        raise ServiceError(
            status_code=404,
            code="video_shot_not_found",
            message="shot not found in package manifest",
            retryable=False,
        )
    return scene, shot


def _build_shot_controls_payload(*, shot: dict, override_entry: dict | None) -> dict[str, object]:
    timeline_order = _coerce_optional_float(
        (override_entry or {}).get("timelineOrder", (override_entry or {}).get("timeline_order")),
        minimum=0.0,
    )
    duration_weight = _coerce_optional_float(
        (override_entry or {}).get("durationWeight", (override_entry or {}).get("duration_weight")),
        minimum=0.05,
    )
    motion_strength = _coerce_optional_float(
        (override_entry or {}).get("motionStrength", (override_entry or {}).get("motion_strength")),
        minimum=0.02,
    )
    clip_start_seconds = _coerce_optional_float(
        (override_entry or {}).get("materialClipStartSeconds", (override_entry or {}).get("material_clip_start_seconds")),
        minimum=0.0,
    )
    return {
        "timelineOrder": timeline_order if timeline_order is not None else float(int(shot.get("shot_index", 1))),
        "durationWeight": duration_weight if duration_weight is not None else float(shot.get("duration_weight", 1.0) or 1.0),
        "cameraMove": str((override_entry or {}).get("cameraMove", (override_entry or {}).get("camera_move")) or shot.get("camera_move") or "focus_push"),
        "cropBias": str((override_entry or {}).get("cropBias", (override_entry or {}).get("crop_bias")) or shot.get("crop_bias") or "center"),
        "motionStrength": motion_strength if motion_strength is not None else float(shot.get("motion_strength", 0.16) or 0.16),
        "materialClipStartSeconds": clip_start_seconds if clip_start_seconds is not None else 0.0,
        "hasOverride": override_entry is not None,
    }


def _normalize_shot_override_payload(overrides: dict[str, object]) -> dict[str, object]:
    normalized: dict[str, object] = {}

    timeline_order = _coerce_optional_float(overrides.get("timelineOrder"), minimum=0.0)
    if timeline_order is not None:
        normalized["timelineOrder"] = timeline_order

    duration_weight = _coerce_optional_float(overrides.get("durationWeight"), minimum=0.05)
    if duration_weight is not None:
        normalized["durationWeight"] = duration_weight

    camera_move = str(overrides.get("cameraMove") or "").strip()
    if camera_move:
        normalized["cameraMove"] = camera_move

    crop_bias = str(overrides.get("cropBias") or "").strip()
    if crop_bias:
        normalized["cropBias"] = crop_bias

    motion_strength = _coerce_optional_float(overrides.get("motionStrength"), minimum=0.02)
    if motion_strength is not None:
        normalized["motionStrength"] = motion_strength

    clip_start_seconds = _coerce_optional_float(overrides.get("materialClipStartSeconds"), minimum=0.0)
    if clip_start_seconds is not None:
        normalized["materialClipStartSeconds"] = clip_start_seconds

    return normalized


def _serialize_remote_candidate(candidate: RemoteMaterialCandidate) -> dict[str, object]:
    return {
        "provider": candidate.provider,
        "query": candidate.query,
        "url": candidate.url,
        "materialType": candidate.material_type,
        "pageUrl": candidate.page_url,
        "durationSeconds": candidate.duration_seconds,
        "width": candidate.width,
        "height": candidate.height,
        "name": Path(candidate.url).name or Path(candidate.page_url or candidate.url).name,
    }


def _append_remote_material_manifest(
    *,
    package_dir: Path,
    scene_index: int,
    shot_index: int,
    candidate: RemoteMaterialCandidate,
    destination_path: Path,
) -> None:
    manifest_path = resolve_package_paths(package_dir).materials_dir / "remote-materials.json"
    payload = _load_optional_json(manifest_path)
    if not isinstance(payload, dict):
        payload = {
            "version": 1,
            "providers": [],
            "materialsDir": str(resolve_package_paths(package_dir).materials_dir),
            "downloadedCount": 0,
            "entries": [],
        }
    entries = list(payload.get("entries") or [])
    entries.append(
        {
            "sceneIndex": int(scene_index),
            "shotIndex": int(shot_index),
            "provider": candidate.provider,
            "query": candidate.query,
            "remoteUrl": candidate.url,
            "pageUrl": candidate.page_url,
            "downloadedPath": str(destination_path),
            "durationSeconds": candidate.duration_seconds,
        }
    )
    providers = list(dict.fromkeys([*list(payload.get("providers") or []), candidate.provider]))
    write_json(
        manifest_path,
        {
            "version": 1,
            "providers": providers,
            "materialsDir": str(resolve_package_paths(package_dir).materials_dir),
            "downloadedCount": len(entries),
            "entries": entries,
        },
    )


def _next_remote_material_ordinal(*, materials_dir: Path, scene_index: int, shot_index: int, provider: str) -> int:
    prefix = f"scene-{scene_index:02d}-shot-{shot_index:02d}-{provider}-"
    return sum(1 for path in materials_dir.iterdir() if path.is_file() and path.name.startswith(prefix)) + 1


def _coerce_optional_float(value: object, *, minimum: float | None = None) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if minimum is not None:
        parsed = max(parsed, minimum)
    return parsed


def _coerce_optional_int(value: object, *, minimum: int | None = None) -> int | None:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    if minimum is not None:
        parsed = max(parsed, minimum)
    return parsed


def _build_asset_payload(
    *,
    package_dir: Path,
    materials_dir: Path | None,
    selection_counts: dict[str, int],
) -> list[dict[str, object]]:
    if materials_dir is None or not materials_dir.is_dir():
        return []
    items: list[dict[str, object]] = []
    for path in sorted(materials_dir.rglob("*")):
        if not path.is_file():
            continue
        material_type = resolve_material_type(path)
        if material_type is None:
            continue
        relative_path = _relative_to_package(package_dir, path)
        if relative_path is None:
            continue
        items.append(
            {
                "name": path.name,
                "relativePath": relative_path,
                "materialType": material_type,
                "selectionCount": selection_counts.get(str(path.resolve()), 0),
            }
        )
    return items


def _build_selection_payload(*, package_dir: Path, material_entry: dict | None) -> dict[str, object] | None:
    if material_entry is None:
        return None
    raw_path = str(material_entry.get("materialPath") or "").strip()
    if not raw_path:
        return None
    candidate = Path(raw_path).expanduser().resolve()
    if not candidate.is_file():
        return None
    relative_path = _relative_to_package(package_dir, candidate)
    if relative_path is None:
        return None
    return {
        "name": candidate.name,
        "relativePath": relative_path,
        "materialType": str(material_entry.get("materialType") or resolve_material_type(candidate) or "image"),
        "selectionMode": str(material_entry.get("selectionMode") or "auto"),
        "matchedBy": material_entry.get("matchedBy"),
        "score": material_entry.get("score"),
    }


def _resolve_capture_preview_path(
    *,
    package_dir: Path,
    scene_index: int,
    shot_index: int,
    capture_entry: dict | None,
) -> Path | None:
    if capture_entry is not None:
        raw_path = str(capture_entry.get("path") or "").strip()
        if raw_path:
            candidate = Path(raw_path).expanduser().resolve()
            if candidate.is_file() and _is_within(candidate, package_dir):
                return candidate
    shot_path = package_dir / "captures" / f"scene-{scene_index:02d}-shot-{shot_index:02d}.png"
    if shot_path.is_file():
        return shot_path
    scene_path = package_dir / "captures" / f"scene-{scene_index:02d}.png"
    if scene_path.is_file():
        return scene_path
    return None


def _resolve_package_relative_path(*, package_dir: Path, relative_path: str, expect_file: bool) -> Path:
    raw_value = str(relative_path or "").strip()
    if not raw_value:
        raise ServiceError(
            status_code=400,
            code="relative_path_required",
            message="relative_path is required",
            retryable=False,
        )
    candidate = (package_dir / raw_value).resolve()
    if not _is_within(candidate, package_dir):
        raise ServiceError(
            status_code=403,
            code="video_package_path_forbidden",
            message="requested path must stay inside the selected package",
            retryable=False,
        )
    if expect_file and not candidate.is_file():
        raise ServiceError(
            status_code=404,
            code="video_package_file_not_found",
            message="requested package file was not found",
            retryable=False,
        )
    return candidate


def _relative_to_package(package_dir: Path, path: Path | None) -> str | None:
    if path is None:
        return None
    candidate = Path(path).expanduser().resolve()
    if not candidate.is_file():
        return None
    try:
        return candidate.relative_to(package_dir).as_posix()
    except ValueError:
        return None


def _is_int(value: object) -> bool:
    try:
        int(value)
    except (TypeError, ValueError):
        return False
    return True


def _is_within(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


def _load_optional_json(path: Path) -> dict | list | None:
    if not path.is_file():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def _count_capture_scenes(package_dir: str | Path) -> int:
    paths = resolve_package_paths(package_dir)
    manifest = load_scene_manifest(package_dir)
    return sum(
        1
        for scene in manifest.get("scenes", [])
        if (paths.captures_dir / f"scene-{int(scene.get('index', 0)):02d}.png").is_file()
    )


def _count_audio_scenes(package_dir: str | Path) -> int:
    paths = resolve_package_paths(package_dir)
    manifest = load_scene_manifest(package_dir)
    return sum(
        1
        for scene in manifest.get("scenes", [])
        if (paths.audio_dir / f"scene-{int(scene.get('index', 0)):02d}.wav").is_file()
    )