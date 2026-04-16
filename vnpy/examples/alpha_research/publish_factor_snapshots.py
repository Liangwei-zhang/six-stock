#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any
from urllib import error, request


def _read_payload(input_path: str | None) -> dict[str, Any]:
    if input_path:
        raw = Path(input_path).read_text(encoding="utf-8")
    else:
        raw = sys.stdin.read()

    payload = json.loads(raw)
    if isinstance(payload, list):
        payload = {"snapshots": payload}
    if not isinstance(payload, dict) or not isinstance(payload.get("snapshots"), list):
        raise ValueError("payload must be a JSON object with a 'snapshots' list or a bare JSON list")
    return payload


def _normalize_payload(payload: dict[str, Any], default_source: str) -> dict[str, Any]:
    snapshots: list[dict[str, Any]] = []
    for item in payload.get("snapshots") or []:
        if not isinstance(item, dict):
            continue
        normalized = dict(item)
        normalized["symbol"] = str(normalized.get("symbol") or "").strip().upper()
        if not normalized["symbol"]:
            continue
        normalized.setdefault("source", default_source)
        snapshots.append(normalized)
    if not snapshots:
        raise ValueError("no valid factor snapshots found")
    return {"snapshots": snapshots}


def publish_factor_snapshots(
    payload: dict[str, Any],
    *,
    base_url: str,
    secret: str,
    timeout: float,
) -> dict[str, Any]:
    upstream = f"{base_url.rstrip('/')}/v1/internal/factor-snapshots/batch"
    req = request.Request(
        upstream,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "X-Internal-Sidecar-Secret": secret,
        },
        method="POST",
    )
    with request.urlopen(req, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Publish vnpy.alpha factor snapshots into six-stock")
    parser.add_argument("--input", help="JSON file containing {'snapshots': [...]} or a bare list")
    parser.add_argument("--base-url", default=os.getenv("SIX_STOCK_BASE_URL", "http://127.0.0.1:8012"))
    parser.add_argument("--secret", default=os.getenv("INTERNAL_SIDECAR_SECRET", ""))
    parser.add_argument("--source", default=os.getenv("VNPY_ALPHA_SOURCE", "vnpy.alpha"))
    parser.add_argument("--timeout", type=float, default=float(os.getenv("SIX_STOCK_TIMEOUT_SECONDS", "10")))
    args = parser.parse_args(argv)

    if not args.secret.strip():
        print("INTERNAL_SIDECAR_SECRET is required", file=sys.stderr)
        return 2

    try:
        payload = _normalize_payload(_read_payload(args.input), args.source)
        result = publish_factor_snapshots(
            payload,
            base_url=args.base_url,
            secret=args.secret.strip(),
            timeout=args.timeout,
        )
    except FileNotFoundError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except (ValueError, json.JSONDecodeError) as exc:
        print(f"invalid payload: {exc}", file=sys.stderr)
        return 2
    except error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        print(f"upstream rejected request: {exc.code} {detail}", file=sys.stderr)
        return 1
    except error.URLError as exc:
        print(f"unable to reach six-stock: {exc.reason}", file=sys.stderr)
        return 1

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
