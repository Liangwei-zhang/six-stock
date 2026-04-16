from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from infra.core.config import get_settings


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class PaperAccountStore:
    def __init__(
        self,
        *,
        root: str | Path | None = None,
        account_id: str | None = None,
        initial_cash: float | None = None,
    ) -> None:
        settings = get_settings()
        base_root = Path(root) if root is not None else Path(settings.object_storage_root)
        self.root = base_root / "paper-account"
        self.account_id = str(account_id or settings.paper_account_id or "paper-default").strip()
        self.initial_cash = float(
            initial_cash
            if initial_cash is not None
            else settings.paper_account_initial_cash
        )
        self.account_root = self.root / self.account_id
        self.positions_root = self.account_root / "positions"
        self.fills_root = self.account_root / "fills"
        self.account_path = self.account_root / "account.json"

    async def get_account_summary(self) -> dict[str, Any]:
        account = self._load_account()
        positions = self._load_positions()
        positions_value = round(
            sum(float(item.get("quantity") or 0.0) * float(item.get("last_price") or 0.0) for item in positions),
            2,
        )
        account["positions"] = positions
        account["positions_value"] = positions_value
        account["equity"] = round(float(account.get("cash") or 0.0) + positions_value, 2)
        account["updated_at"] = account.get("updated_at") or utcnow().isoformat()
        account["fills_count"] = len(list(self.fills_root.glob("*.json"))) if self.fills_root.exists() else 0
        return account

    async def list_fills(self, *, limit: int = 50) -> list[dict[str, Any]]:
        if not self.fills_root.exists():
            return []
        items: list[dict[str, Any]] = []
        for path in sorted(self.fills_root.glob("*.json"), reverse=True):
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if isinstance(payload, dict):
                items.append(payload)
            if len(items) >= max(int(limit), 1):
                break
        return items

    async def execute_order(
        self,
        *,
        symbol: str,
        side: str,
        price: float,
        quantity: float | None = None,
        notional: float | None = None,
        external_ref: str | None = None,
        source: str = "vnpy.paper_bridge",
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        self._ensure_roots()
        if external_ref:
            existing = self._load_existing_fill(external_ref)
            if existing is not None:
                return existing

        normalized_symbol = str(symbol or "").strip().upper()
        normalized_side = str(side or "").strip().lower()
        normalized_price = max(float(price or 0.0), 0.0)
        if not normalized_symbol or normalized_side not in {"buy", "sell", "add", "reduce"} or normalized_price <= 0:
            return self._rejected_fill(
                symbol=normalized_symbol or str(symbol or "").upper(),
                side=normalized_side,
                price=normalized_price,
                external_ref=external_ref,
                source=source,
                reason="invalid_order",
                metadata=metadata,
            )

        side_for_position = "buy" if normalized_side in {"buy", "add"} else "sell"
        account = self._load_account()
        positions = self._load_positions_map()
        current_position = dict(positions.get(normalized_symbol) or {})
        cash = float(account.get("cash") or self.initial_cash)
        resolved_quantity = self._resolve_quantity(
            side=side_for_position,
            price=normalized_price,
            cash=cash,
            current_quantity=float(current_position.get("quantity") or 0.0),
            quantity=quantity,
            notional=notional,
        )
        if resolved_quantity <= 0:
            return self._rejected_fill(
                symbol=normalized_symbol,
                side=side_for_position,
                price=normalized_price,
                external_ref=external_ref,
                source=source,
                reason="insufficient_capacity",
                metadata=metadata,
            )

        occurred_at = utcnow().isoformat()
        execution_id = self._fill_id(occurred_at=occurred_at, external_ref=external_ref, symbol=normalized_symbol)
        gross_amount = round(resolved_quantity * normalized_price, 2)
        realized_pnl = 0.0

        if side_for_position == "buy":
            new_cash = round(cash - gross_amount, 2)
            quantity_before = float(current_position.get("quantity") or 0.0)
            avg_cost_before = float(current_position.get("avg_cost") or 0.0)
            total_quantity = quantity_before + resolved_quantity
            avg_cost = (
                ((quantity_before * avg_cost_before) + gross_amount) / total_quantity
                if total_quantity > 0
                else normalized_price
            )
            entry_score = self._coerce_float((metadata or {}).get("signal_score"))
            positions[normalized_symbol] = {
                "symbol": normalized_symbol,
                "quantity": round(total_quantity, 6),
                "avg_cost": round(avg_cost, 6),
                "last_price": round(normalized_price, 6),
                "market_value": round(total_quantity * normalized_price, 2),
                "entry_score": entry_score,
                "entry_source": (metadata or {}).get("signal_source"),
                "updated_at": occurred_at,
            }
        else:
            quantity_before = float(current_position.get("quantity") or 0.0)
            avg_cost_before = float(current_position.get("avg_cost") or 0.0)
            if quantity_before <= 0:
                return self._rejected_fill(
                    symbol=normalized_symbol,
                    side=side_for_position,
                    price=normalized_price,
                    external_ref=external_ref,
                    source=source,
                    reason="position_unavailable",
                    metadata=metadata,
                )
            new_cash = round(cash + gross_amount, 2)
            realized_pnl = round((normalized_price - avg_cost_before) * resolved_quantity, 2)
            remaining = round(quantity_before - resolved_quantity, 6)
            if remaining > 0:
                positions[normalized_symbol] = {
                    "symbol": normalized_symbol,
                    "quantity": remaining,
                    "avg_cost": round(avg_cost_before, 6),
                    "last_price": round(normalized_price, 6),
                    "market_value": round(remaining * normalized_price, 2),
                    "updated_at": occurred_at,
                }
            else:
                positions.pop(normalized_symbol, None)

        account["cash"] = new_cash
        account["updated_at"] = occurred_at
        account["last_execution_at"] = occurred_at
        account["realized_pnl"] = round(float(account.get("realized_pnl") or 0.0) + realized_pnl, 2)

        self._write_account(account)
        self._write_positions(positions)

        fill = {
            "execution_id": execution_id,
            "account_id": self.account_id,
            "symbol": normalized_symbol,
            "side": side_for_position,
            "status": "executed",
            "price": round(normalized_price, 6),
            "quantity": round(resolved_quantity, 6),
            "amount": gross_amount,
            "cash_after": new_cash,
            "realized_pnl": realized_pnl,
            "source": source,
            "external_ref": external_ref,
            "occurred_at": occurred_at,
            "metadata": dict(metadata or {}),
        }
        if side_for_position == "sell" and current_position.get("entry_score") not in (None, ""):
            fill["metadata"]["entry_score"] = current_position.get("entry_score")
            fill["metadata"]["entry_source"] = current_position.get("entry_source")
        self._write_fill(fill)
        return fill

    async def reset_account(self) -> dict[str, Any]:
        if self.account_root.exists():
            for path in sorted(self.fills_root.glob("*.json")) if self.fills_root.exists() else []:
                path.unlink()
            for path in sorted(self.positions_root.glob("*.json")) if self.positions_root.exists() else []:
                path.unlink()
        account = self._default_account()
        self._ensure_roots()
        self._write_account(account)
        return await self.get_account_summary()

    def _ensure_roots(self) -> None:
        self.positions_root.mkdir(parents=True, exist_ok=True)
        self.fills_root.mkdir(parents=True, exist_ok=True)
        if not self.account_path.exists():
            self._write_account(self._default_account())

    def _default_account(self) -> dict[str, Any]:
        now = utcnow().isoformat()
        return {
            "account_id": self.account_id,
            "mode": "paper",
            "cash": round(self.initial_cash, 2),
            "realized_pnl": 0.0,
            "created_at": now,
            "updated_at": now,
            "last_execution_at": None,
        }

    def _load_account(self) -> dict[str, Any]:
        self._ensure_roots()
        try:
            payload = json.loads(self.account_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            payload = self._default_account()
        return payload if isinstance(payload, dict) else self._default_account()

    def _write_account(self, payload: dict[str, Any]) -> None:
        self.account_root.mkdir(parents=True, exist_ok=True)
        self.account_path.write_text(
            json.dumps(payload, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )

    def _load_positions(self) -> list[dict[str, Any]]:
        return list(self._load_positions_map().values())

    def _load_positions_map(self) -> dict[str, dict[str, Any]]:
        if not self.positions_root.exists():
            return {}
        positions: dict[str, dict[str, Any]] = {}
        for path in sorted(self.positions_root.glob("*.json")):
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if isinstance(payload, dict) and payload.get("symbol"):
                positions[str(payload["symbol"]).upper()] = payload
        return positions

    def _write_positions(self, positions: dict[str, dict[str, Any]]) -> None:
        self.positions_root.mkdir(parents=True, exist_ok=True)
        for path in self.positions_root.glob("*.json"):
            path.unlink()
        for symbol, payload in positions.items():
            (self.positions_root / f"{symbol}.json").write_text(
                json.dumps(payload, indent=2, sort_keys=True) + "\n",
                encoding="utf-8",
            )

    def _write_fill(self, payload: dict[str, Any]) -> None:
        self.fills_root.mkdir(parents=True, exist_ok=True)
        (self.fills_root / f"{payload['execution_id']}.json").write_text(
            json.dumps(payload, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )

    def _load_existing_fill(self, external_ref: str) -> dict[str, Any] | None:
        for path in sorted(self.fills_root.glob("*.json")) if self.fills_root.exists() else []:
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if isinstance(payload, dict) and payload.get("external_ref") == external_ref:
                return payload
        return None

    @staticmethod
    def _resolve_quantity(
        *,
        side: str,
        price: float,
        cash: float,
        current_quantity: float,
        quantity: float | None,
        notional: float | None,
    ) -> float:
        if quantity not in (None, ""):
            try:
                resolved = float(quantity)
            except (TypeError, ValueError):
                resolved = 0.0
        elif notional not in (None, ""):
            try:
                resolved = float(notional) / price if price > 0 else 0.0
            except (TypeError, ValueError):
                resolved = 0.0
        else:
            resolved = 0.0

        if side == "buy":
            max_affordable = cash / price if price > 0 else 0.0
            resolved = min(resolved, max_affordable)
        else:
            resolved = min(resolved, current_quantity)
        return round(max(resolved, 0.0), 6)

    @staticmethod
    def _fill_id(*, occurred_at: str, external_ref: str | None, symbol: str) -> str:
        compact_time = occurred_at.replace(":", "").replace("-", "").replace("+00:00", "Z")
        suffix = (external_ref or symbol).replace("/", "-").replace(":", "-")
        return f"{compact_time}-{suffix}"

    def _rejected_fill(
        self,
        *,
        symbol: str,
        side: str,
        price: float,
        external_ref: str | None,
        source: str,
        reason: str,
        metadata: dict[str, Any] | None,
    ) -> dict[str, Any]:
        occurred_at = utcnow().isoformat()
        fill = {
            "execution_id": self._fill_id(occurred_at=occurred_at, external_ref=external_ref, symbol=symbol or "UNKNOWN"),
            "account_id": self.account_id,
            "symbol": symbol,
            "side": side,
            "status": "rejected",
            "price": round(float(price or 0.0), 6),
            "quantity": 0.0,
            "amount": 0.0,
            "cash_after": float(self._load_account().get("cash") or self.initial_cash),
            "realized_pnl": 0.0,
            "source": source,
            "external_ref": external_ref,
            "occurred_at": occurred_at,
            "reason": reason,
            "metadata": dict(metadata or {}),
        }
        self._write_fill(fill)
        return fill

    @staticmethod
    def _coerce_float(value: Any) -> float | None:
        if value in (None, ""):
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None
