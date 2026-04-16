#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import sys
from typing import Any
from urllib import error, request


DEFAULT_STOCK_URL = "http://127.0.0.1:3000"
ALTERNATE_STOCK_URL = "http://127.0.0.1:3001"
DEFAULT_STOCK_PY_URL = "http://127.0.0.1:8000"
LEGACY_STOCK_PY_URL = "http://127.0.0.1:8012"


def fetch_json(url: str, *, timeout: float) -> dict[str, Any]:
    with request.urlopen(url, timeout=timeout) as response:
        payload = json.loads(response.read().decode("utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"{url} did not return a JSON object")
    return payload


def render_status(project: dict[str, Any]) -> str:
    label = str(project.get("label") or project.get("key") or "unknown")
    status = str(project.get("status") or "unknown").upper()
    mode = str(project.get("mode") or "unknown")
    detail = str(project.get("detail") or "").strip()
    endpoint = str(project.get("endpoint") or "").strip()
    updated_at = str(project.get("updated_at") or "").strip()
    suffix = f" | {detail}" if detail else ""
    if endpoint:
        suffix += f" | {endpoint}"
    if updated_at:
        suffix += f" | updated {updated_at}"
    return f"- {label:<14} [{status:<8}] ({mode}){suffix}"


def evaluate_projects(projects: list[dict[str, Any]], *, strict: bool) -> int:
    failing_statuses = {"degraded"}
    if strict:
        failing_statuses |= {"disabled", "idle"}
    failures = [
        project for project in projects
        if str(project.get("status") or "").strip().lower() in failing_statuses
    ]
    return 1 if failures else 0


def candidate_urls(primary: str, *fallbacks: str) -> list[str]:
    candidates = [primary, *fallbacks]
    deduped: list[str] = []
    for candidate in candidates:
        if candidate and candidate not in deduped:
            deduped.append(candidate)
    return deduped


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Check six-stock seven-project integration status from stock or stock-py.",
    )
    parser.add_argument("--stock-url", default=DEFAULT_STOCK_URL)
    parser.add_argument("--stock-py-url", default=DEFAULT_STOCK_PY_URL)
    parser.add_argument("--timeout", type=float, default=5.0)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--json", action="store_true", dest="as_json")
    args = parser.parse_args(argv)

    snapshot: dict[str, Any]
    source = ""
    stock_urls = candidate_urls(
        args.stock_url,
        ALTERNATE_STOCK_URL if args.stock_url == DEFAULT_STOCK_URL else "",
    )
    stock_py_urls = candidate_urls(
        args.stock_py_url,
        LEGACY_STOCK_PY_URL if args.stock_py_url == DEFAULT_STOCK_PY_URL else "",
    )

    last_error: Exception | None = None
    for stock_url in stock_urls:
        try:
            snapshot = fetch_json(f"{stock_url.rstrip('/')}/integrations/status", timeout=args.timeout)
            source = f"stock ({stock_url})"
            break
        except Exception as exc:
            last_error = exc
    else:
        for stock_py_url in stock_py_urls:
            try:
                snapshot = fetch_json(
                    f"{stock_py_url.rstrip('/')}/v1/integrations/status",
                    timeout=args.timeout,
                )
                source = f"stock-py ({stock_py_url})"
                break
            except Exception as exc:
                last_error = exc
        else:
            if isinstance(last_error, error.URLError):
                print(f"unable to reach stock or stock-py: {last_error.reason}", file=sys.stderr)
                return 2
            if last_error is not None:
                print(f"unable to load integration snapshot: {last_error}", file=sys.stderr)
                return 2
            print("unable to reach stock or stock-py", file=sys.stderr)
            return 2

    projects = snapshot.get("projects")
    if not isinstance(projects, list):
        print("integration snapshot missing projects[]", file=sys.stderr)
        return 2

    if args.as_json:
        print(json.dumps({"source": source, **snapshot}, ensure_ascii=False, indent=2))
        return evaluate_projects([item for item in projects if isinstance(item, dict)], strict=args.strict)

    print(f"six-stock integration snapshot via {source}")
    print(f"generated_at: {snapshot.get('generated_at')}")
    for item in projects:
        if isinstance(item, dict):
            print(render_status(item))
    return evaluate_projects([item for item in projects if isinstance(item, dict)], strict=args.strict)


if __name__ == "__main__":
    raise SystemExit(main())
