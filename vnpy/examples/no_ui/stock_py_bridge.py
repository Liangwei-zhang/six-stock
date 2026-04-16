#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse


DATA_DIR = Path(os.getenv("STOCK_PY_BRIDGE_DATA_DIR", ".local/stock-py-bridge"))
ORDERS_PATH = DATA_DIR / "orders.jsonl"
LOCK = threading.Lock()


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


def read_orders(limit: int = 50) -> list[dict[str, Any]]:
    if not ORDERS_PATH.exists():
        return []
    rows: list[dict[str, Any]] = []
    with LOCK:
        for raw in ORDERS_PATH.read_text(encoding="utf-8").splitlines():
            if not raw.strip():
                continue
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if isinstance(payload, dict):
                rows.append(payload)
    return rows[-max(limit, 1):]


def append_order(order: dict[str, Any]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with LOCK:
        with ORDERS_PATH.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(order, ensure_ascii=False) + "\n")


def build_execution(payload: dict[str, Any]) -> dict[str, Any]:
    symbol = str(payload.get("symbol") or "").strip().upper()
    side = str(payload.get("side") or "").strip().lower()
    price = float(payload.get("price") or 0.0)
    quantity = float(payload.get("quantity") or 0.0)
    notional = float(payload.get("notional") or 0.0)

    if not symbol:
        raise ValueError("symbol is required")
    if side not in {"buy", "sell"}:
        raise ValueError("side must be buy or sell")
    if price <= 0:
        raise ValueError("price must be positive")
    if quantity <= 0 and notional > 0:
        quantity = round(notional / price, 6)
    if quantity <= 0:
        raise ValueError("quantity or notional must be positive")

    amount = round(price * quantity, 2)
    return {
        "execution_id": f"vnpy-{int(time.time() * 1000)}",
        "symbol": symbol,
        "side": side,
        "status": "executed",
        "price": round(price, 6),
        "quantity": quantity,
        "amount": amount,
        "cash_after": 0.0,
        "realized_pnl": 0.0,
        "source": str(payload.get("source") or "vnpy.bridge"),
        "external_ref": payload.get("external_ref"),
        "occurred_at": utcnow(),
        "bridge_mode": "vnpy",
        "metadata": payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {},
    }


class StockPyBridgeHandler(BaseHTTPRequestHandler):
    server_version = "stock-py-vnpy-bridge/1.0"

    def _json_response(self, status: int, payload: dict[str, Any] | list[dict[str, Any]]) -> None:
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self._json_response(
                HTTPStatus.OK,
                {
                    "status": "ok",
                    "service": "vnpy.bridge",
                    "orders": len(read_orders(limit=10_000)),
                    "timestamp": utcnow(),
                },
            )
            return
        if parsed.path == "/orders":
            params = parse_qs(parsed.query)
            limit = int(params.get("limit", ["50"])[0] or 50)
            self._json_response(HTTPStatus.OK, read_orders(limit=limit))
            return
        self._json_response(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def do_POST(self) -> None:  # noqa: N802
        if urlparse(self.path).path != "/orders":
            self._json_response(HTTPStatus.NOT_FOUND, {"error": "not_found"})
            return

        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length).decode("utf-8")
        try:
            payload = json.loads(raw or "{}")
            if not isinstance(payload, dict):
                raise ValueError("request payload must be a JSON object")
            execution = build_execution(payload)
        except (ValueError, json.JSONDecodeError) as exc:
            self._json_response(HTTPStatus.BAD_REQUEST, {"error": "invalid_order", "detail": str(exc)})
            return

        append_order(execution)
        self._json_response(HTTPStatus.OK, execution)

    def log_message(self, format: str, *args: object) -> None:
        return


def main() -> int:
    host = os.getenv("STOCK_PY_BRIDGE_HOST", "127.0.0.1")
    port = int(os.getenv("STOCK_PY_BRIDGE_PORT", "8051"))
    server = ThreadingHTTPServer((host, port), StockPyBridgeHandler)
    print(f"vnpy bridge listening on http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
