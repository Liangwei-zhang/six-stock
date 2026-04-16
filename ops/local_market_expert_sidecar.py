#!/usr/bin/env python3
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlparse


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


def coerce_float(value: Any, default: float = 0.0) -> float:
    try:
        if value in (None, ""):
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def compute_kronos_signal(payload: dict[str, Any]) -> dict[str, Any]:
    bars = payload.get("bars") if isinstance(payload.get("bars"), list) else []
    snapshot = payload.get("snapshot") if isinstance(payload.get("snapshot"), dict) else {}
    symbol = str(payload.get("symbol") or snapshot.get("symbol") or "UNKNOWN").strip().upper()

    closes = [coerce_float(item.get("close")) for item in bars if isinstance(item, dict)]
    last_close = closes[-1] if closes else 0.0
    prev_close = closes[-2] if len(closes) >= 2 else last_close
    baseline_close = closes[0] if closes else last_close

    path_return_pct = ((last_close - baseline_close) / baseline_close * 100.0) if baseline_close > 0 else 0.0
    recent_return_pct = ((last_close - prev_close) / prev_close * 100.0) if prev_close > 0 else 0.0
    regime_bonus = 0.2 if str(snapshot.get("market_regime") or "").strip().lower() == "trend" else 0.0
    combined_return = path_return_pct + (recent_return_pct * 0.6) + regime_bonus

    direction = "buy" if combined_return >= 0.35 else "sell" if combined_return <= -0.35 else "neutral"
    confidence = min(0.95, max(0.35, 0.55 + min(abs(combined_return) / 8.0, 0.35)))
    target_price = round(last_close * (1 + (combined_return / 100.0)), 4) if last_close > 0 else 0.0

    return {
        "kronos_signal": {
            "source": "kronos.local",
            "direction": direction,
            "confidence": round(confidence, 4),
            "probability": round(confidence, 4),
            "predicted_return_pct": round(combined_return, 4),
            "target_price": target_price,
            "horizon_bars": max(5, min(len(closes), 20)) if closes else 5,
            "context_bars": len(closes),
            "sample_count": len(closes),
            "generated_at": utcnow(),
            "symbol": symbol,
        }
    }


def compute_fingpt_signal(payload: dict[str, Any]) -> dict[str, Any]:
    bars = payload.get("bars") if isinstance(payload.get("bars"), list) else []
    snapshot = payload.get("snapshot") if isinstance(payload.get("snapshot"), dict) else {}
    analysis = snapshot.get("analysis") if isinstance(snapshot.get("analysis"), dict) else {}
    symbol = str(payload.get("symbol") or snapshot.get("symbol") or "UNKNOWN").strip().upper()

    momentum_score = coerce_float(snapshot.get("momentum_score"), 0.0)
    dislocation_pct = coerce_float(snapshot.get("dislocation_pct"), 0.0)
    setup_quality = coerce_float(analysis.get("setup_quality"), 55.0)
    headline_count = max(len(bars), int(coerce_float(snapshot.get("headline_count"), 0.0)), 6)

    sentiment_score = (momentum_score * 100.0) - (abs(dislocation_pct) * 120.0) + (setup_quality - 55.0)
    sentiment = "positive" if sentiment_score >= 8.0 else "negative" if sentiment_score <= -8.0 else "neutral"
    confidence = min(92.0, max(51.0, 58.0 + min(abs(sentiment_score), 24.0)))
    summary = {
        "positive": f"{symbol} retained constructive momentum with setup quality confirmation.",
        "negative": f"{symbol} shows weakening tone after dislocation and softer setup quality.",
        "neutral": f"{symbol} has mixed textual tone and is waiting for clearer confirmation.",
    }[sentiment]

    return {
        "fingpt_signal": {
            "source": "fingpt.local",
            "sentiment": sentiment,
            "confidence": round(confidence, 2),
            "headline_count": headline_count,
            "summary": summary,
            "generated_at": utcnow(),
            "symbol": symbol,
        }
    }


class LocalMarketExpertSidecarHandler(BaseHTTPRequestHandler):
    server_version = "local-market-expert-sidecar/1.0"

    def _json_response(self, status: int, payload: dict[str, Any]) -> None:
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length).decode("utf-8")
        payload = json.loads(raw or "{}")
        if not isinstance(payload, dict):
            raise ValueError("request payload must be a JSON object")
        return payload

    def do_GET(self) -> None:  # noqa: N802
        if urlparse(self.path).path == "/health":
            self._json_response(
                HTTPStatus.OK,
                {
                    "status": "ok",
                    "service": "local-market-expert-sidecar",
                    "endpoints": ["/v1/forecast/kronos", "/v1/analysis/fingpt"],
                    "generated_at": utcnow(),
                },
            )
            return
        self._json_response(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        try:
            payload = self._read_json()
        except (ValueError, json.JSONDecodeError) as exc:
            self._json_response(HTTPStatus.BAD_REQUEST, {"error": "invalid_payload", "detail": str(exc)})
            return

        if path == "/v1/forecast/kronos":
            self._json_response(HTTPStatus.OK, compute_kronos_signal(payload))
            return
        if path == "/v1/analysis/fingpt":
            self._json_response(HTTPStatus.OK, compute_fingpt_signal(payload))
            return
        self._json_response(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def log_message(self, format: str, *args: object) -> None:
        return


def main() -> int:
    host = os.getenv("MARKET_EXPERT_SIDECAR_HOST", "127.0.0.1")
    port = int(os.getenv("MARKET_EXPERT_SIDECAR_PORT", "8031"))
    server = ThreadingHTTPServer((host, port), LocalMarketExpertSidecarHandler)
    print(f"local market expert sidecar listening on http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
