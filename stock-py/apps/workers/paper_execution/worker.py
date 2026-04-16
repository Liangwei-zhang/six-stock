from __future__ import annotations

import inspect
from typing import Any

from domains.execution.paper_account_store import PaperAccountStore
from domains.execution.vnpy_bridge import VnpyBridgeGateway


class PaperExecutionWorker:
    def __init__(
        self,
        *,
        bridge: VnpyBridgeGateway | None = None,
        paper_store: PaperAccountStore | None = None,
    ) -> None:
        self.paper_store = paper_store or PaperAccountStore()
        self.bridge = bridge or VnpyBridgeGateway(paper_store=self.paper_store)

    async def process_event(self, topic: str, payload: dict[str, Any]) -> dict[str, Any]:
        if topic == "signal.generated":
            return await self._handle_signal_generated(payload)
        if topic == "tradingagents.terminal":
            return await self._handle_tradingagents_terminal(payload)
        return {"handled": False}

    async def _handle_signal_generated(self, payload: dict[str, Any]) -> dict[str, Any]:
        analysis = payload.get("analysis") if isinstance(payload.get("analysis"), dict) else {}
        alert_decision = analysis.get("alert_decision") if isinstance(analysis.get("alert_decision"), dict) else {}
        if not bool(alert_decision.get("publish_allowed")):
            return {"handled": False, "reason": "publish_not_allowed"}

        side = self._normalize_signal_side(payload.get("signal_type"))
        if side is None:
            return {"handled": False, "reason": "unsupported_signal_type"}

        price = self._coerce_float(payload.get("price"))
        if price is None or price <= 0:
            return {"handled": False, "reason": "invalid_price"}

        suggested_fraction = self._coerce_float(
            (analysis.get("position_sizing") or {}).get("suggested_fraction")
            if isinstance(analysis.get("position_sizing"), dict)
            else None
        ) or 0.0
        if suggested_fraction <= 0:
            return {"handled": False, "reason": "zero_sizing"}

        account = await self.paper_store.get_account_summary()
        cash = float(account.get("cash") or 0.0)
        notional = round(cash * suggested_fraction, 2)
        if notional <= 0:
            return {"handled": False, "reason": "insufficient_cash"}

        result = await self.bridge.submit_order(
            symbol=str(payload.get("symbol") or "").upper(),
            side=side,
            price=price,
            notional=notional,
            external_ref=f"signal:{payload.get('signal_id')}",
            source="stock-py.signal_generated",
            metadata={
                "signal_id": payload.get("signal_id"),
                "signal_score": payload.get("score"),
                "signal_source": "signal.generated",
                "decision_level": alert_decision.get("decision_level"),
                "strategy_window": payload.get("strategy_window") or analysis.get("strategy_window"),
                "market_regime": payload.get("market_regime") or analysis.get("market_regime"),
            },
        )
        await self._publish_trade_event(result)
        return {"handled": True, "result": result}

    async def _handle_tradingagents_terminal(self, payload: dict[str, Any]) -> dict[str, Any]:
        status = str(payload.get("status") or "").strip().lower()
        final_action = str(payload.get("final_action") or "").strip().lower()
        if status != "completed" or final_action not in {"buy", "sell", "add", "reduce"}:
            return {"handled": False, "reason": "not_actionable"}

        trigger_context = payload.get("trigger_context") if isinstance(payload.get("trigger_context"), dict) else {}
        signal_context = trigger_context.get("signal") if isinstance(trigger_context.get("signal"), dict) else {}
        price = self._coerce_float(signal_context.get("price"))
        if price is None or price <= 0:
            return {"handled": False, "reason": "invalid_price"}

        side = "buy" if final_action in {"buy", "add"} else "sell"
        account = await self.paper_store.get_account_summary()
        suggested_fraction = 0.02 if side == "buy" else 1.0
        notional = round(float(account.get("cash") or 0.0) * suggested_fraction, 2) if side == "buy" else None
        quantity = None
        if side == "sell":
            positions = account.get("positions") if isinstance(account.get("positions"), list) else []
            for position in positions:
                if str(position.get("symbol") or "").upper() == str(payload.get("ticker") or "").upper():
                    quantity = float(position.get("quantity") or 0.0)
                    break
            if not quantity:
                return {"handled": False, "reason": "position_unavailable"}

        result = await self.bridge.submit_order(
            symbol=str(payload.get("ticker") or payload.get("symbol") or "").upper(),
            side=side,
            price=price,
            quantity=quantity,
            notional=notional,
            external_ref=f"tradingagents:{payload.get('request_id')}",
            source="stock-py.tradingagents_terminal",
            metadata={
                "request_id": payload.get("request_id"),
                "review_id": (payload.get("structured_review") or {}).get("review_id")
                if isinstance(payload.get("structured_review"), dict)
                else None,
                "final_action": final_action,
                "signal_score": signal_context.get("score"),
                "signal_source": "tradingagents.terminal",
            },
        )
        await self._publish_trade_event(result)
        return {"handled": True, "result": result}

    async def _publish_trade_event(self, execution: dict[str, Any]) -> None:
        from infra.db.session import get_session_factory
        from infra.events.outbox import OutboxPublisher

        session_factory = get_session_factory()
        session = session_factory()
        try:
            if str(execution.get("status") or "").lower() != "executed":
                return
            await OutboxPublisher(session).publish_after_commit(
                topic="trade.action.recorded",
                key=str(execution.get("execution_id") or execution.get("external_ref") or "paper-trade"),
                payload={
                    "trade_id": execution.get("execution_id"),
                    "user_id": None,
                    "symbol": execution.get("symbol"),
                    "action": execution.get("side"),
                    "status": "confirmed",
                    "actual_shares": execution.get("quantity"),
                    "actual_price": execution.get("price"),
                    "actual_amount": execution.get("amount"),
                    "occurred_at": execution.get("occurred_at"),
                    "source": execution.get("source"),
                    "bridge_mode": execution.get("bridge_mode"),
                    "external_ref": execution.get("external_ref"),
                    "realized_pnl": execution.get("realized_pnl"),
                    "metadata": execution.get("metadata") or {},
                },
            )
            commit = getattr(session, "commit", None)
            if callable(commit):
                result = commit()
                if inspect.isawaitable(result):
                    await result
        finally:
            close = getattr(session, "close", None)
            if callable(close):
                result = close()
                if inspect.isawaitable(result):
                    await result

    @staticmethod
    def _normalize_signal_side(value: Any) -> str | None:
        normalized = str(value or "").strip().lower()
        if normalized in {"buy", "split_buy"}:
            return "buy"
        if normalized in {"sell", "split_sell"}:
            return "sell"
        return None

    @staticmethod
    def _coerce_float(value: Any) -> float | None:
        if value in (None, ""):
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None
