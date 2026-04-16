from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Any

import requests


DEFAULT_BASE_URL = "http://127.0.0.1:8012"


def register_cli_subcommand(subparsers: argparse._SubParsersAction[argparse.ArgumentParser]) -> None:
    parser = subparsers.add_parser("publish-proposal", help="Publish a strategy proposal into six-stock Promotion Gate")
    parser.add_argument("--input", type=Path, help="JSON proposal file")
    parser.add_argument("--proposal-id")
    parser.add_argument("--strategy-family")
    parser.add_argument("--source-strategy")
    parser.add_argument("--timeframe", default="1d")
    parser.add_argument("--score", type=float)
    parser.add_argument("--degradation", type=float, default=0.0)
    parser.add_argument("--symbols-covered", type=int, default=0)
    parser.add_argument("--thesis")
    parser.add_argument("--report-url")
    parser.add_argument("--top-symbol", action="append", default=[])
    parser.add_argument("--win-rate", type=float)
    parser.add_argument("--trade-count", type=int)
    parser.add_argument("--sharpe-ratio", type=float)
    parser.add_argument("--total-return-percent", type=float)
    parser.add_argument("--evidence-json", type=Path)
    parser.add_argument("--base-url", default=os.getenv("SIX_STOCK_BASE_URL", DEFAULT_BASE_URL))
    parser.add_argument("--secret", default=os.getenv("INTERNAL_SIDECAR_SECRET", ""))
    parser.add_argument("--timeout", type=float, default=float(os.getenv("SIX_STOCK_TIMEOUT_SECONDS", "10")))


def _read_json(path: Path | None) -> dict[str, Any]:
    if path is None:
        return {}
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"{path} must contain a JSON object")
    return payload


def _merge_metrics(payload: dict[str, Any], args: argparse.Namespace) -> None:
    metrics = dict(payload.get("metrics") or {})
    if args.win_rate is not None:
        metrics["win_rate"] = args.win_rate
    if args.trade_count is not None:
        metrics["trade_count"] = args.trade_count
    if args.sharpe_ratio is not None:
        metrics["sharpe_ratio"] = args.sharpe_ratio
    if args.total_return_percent is not None:
        metrics["total_return_percent"] = args.total_return_percent
    if metrics:
        payload["metrics"] = metrics


def build_proposal_from_args(args: argparse.Namespace) -> dict[str, Any]:
    payload = _read_json(args.input)
    payload.setdefault("source", "vibe_trading")

    if args.proposal_id:
        payload["proposal_id"] = args.proposal_id
    if args.strategy_family:
        payload["strategy_family"] = args.strategy_family
    if args.source_strategy:
        payload["source_strategy"] = args.source_strategy
    if args.score is not None:
        payload["score"] = args.score

    payload.setdefault("timeframe", args.timeframe)
    payload["degradation"] = float(payload.get("degradation", args.degradation))
    payload["symbols_covered"] = int(payload.get("symbols_covered", args.symbols_covered))

    if args.thesis:
        payload["thesis"] = args.thesis
    if args.report_url:
        payload["report_url"] = args.report_url
    if args.top_symbol:
        payload["top_symbols"] = [symbol.strip().upper() for symbol in args.top_symbol if symbol.strip()]

    evidence = dict(payload.get("evidence") or {})
    evidence.update(_read_json(args.evidence_json))
    if args.thesis and "thesis" not in evidence:
        evidence["thesis"] = args.thesis
    if args.report_url and "report_url" not in evidence:
        evidence["report_url"] = args.report_url
    if args.top_symbol and "top_symbols" not in evidence:
        evidence["top_symbols"] = [symbol.strip().upper() for symbol in args.top_symbol if symbol.strip()]
    if evidence:
        payload["evidence"] = evidence

    _merge_metrics(payload, args)

    required = ["proposal_id", "strategy_family", "score"]
    missing = [field for field in required if payload.get(field) in (None, "", [])]
    if missing:
        raise ValueError(f"missing required fields: {', '.join(missing)}")
    return payload


def submit_strategy_proposal(
    payload: dict[str, Any],
    *,
    base_url: str,
    secret: str,
    timeout: float,
) -> dict[str, Any]:
    if not secret.strip():
        raise ValueError("INTERNAL_SIDECAR_SECRET is required")

    response = requests.post(
        f"{base_url.rstrip('/')}/v1/internal/strategy-incubation/proposals",
        json=payload,
        headers={
            "Content-Type": "application/json",
            "X-Internal-Sidecar-Secret": secret.strip(),
        },
        timeout=timeout,
    )
    response.raise_for_status()
    result = response.json()
    if not isinstance(result, dict):
        raise ValueError("six-stock returned a non-object response")
    return result


def handle_cli_namespace(args: argparse.Namespace) -> int:
    payload = build_proposal_from_args(args)
    result = submit_strategy_proposal(
        payload,
        base_url=args.base_url,
        secret=args.secret,
        timeout=args.timeout,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0
