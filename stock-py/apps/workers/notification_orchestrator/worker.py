from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterable, Iterator, Sequence

from domains.signals.audience_service import SignalAudienceResolver
from infra.core.config import get_settings
from infra.http.http_client import get_http_client_factory

logger = logging.getLogger(__name__)


@dataclass(slots=True)
class PreparedNotification:
    user_id: int
    type: str
    title: str
    body: str
    signal_id: str | None = None
    trade_id: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)
    ack_required: bool = False
    ack_deadline_at: datetime | None = None
    channels: list[str] = field(default_factory=list)


class NotificationOrchestratorWorker:
    def __init__(
        self,
        default_channels: Sequence[str] = ("push", "email"),
        *,
        fanout_batch_size: int | None = None,
        push_dispatch_batch_size: int | None = None,
    ) -> None:
        settings = get_settings()
        self.default_channels = tuple(default_channels)
        self.fanout_batch_size = max(
            int(fanout_batch_size or settings.notification_fanout_batch_size),
            1,
        )
        self.push_dispatch_batch_size = max(
            int(push_dispatch_batch_size or settings.push_dispatch_batch_size),
            1,
        )

    async def process_events(
        self,
        events: Iterable[tuple[str, dict[str, Any]]],
    ) -> dict[str, int]:
        stats = {"events": 0, "created": 0, "requested": 0}
        for topic, payload in events:
            result = await self.process_event(topic, payload)
            stats["events"] += 1
            stats["created"] += result["created"]
            stats["requested"] += result["requested"]
        return stats

    async def process_event(self, topic: str, payload: dict[str, Any]) -> dict[str, int]:
        if topic == "signal.generated":
            await self.relay_signal_generated_to_bridge(payload)
        elif topic == "tradingagents.terminal":
            await self.relay_tradingagents_terminal_to_bridge(payload)
        if topic == "signal.generated" and not self._has_recipients(payload):
            return await self._fanout_signal_generated(payload)

        prepared = self.normalize_event(topic, payload)
        if not prepared:
            logger.info("Skipped topic=%s because no recipient could be resolved", topic)
            return {"created": 0, "requested": 0}

        from infra.db.session import get_session_factory

        session_factory = get_session_factory()
        async with session_factory() as session:
            result = await self._save_prepared_notifications(prepared, session)
            await session.commit()
            return result

    async def _fanout_signal_generated(self, payload: dict[str, Any]) -> dict[str, int]:
        from infra.db.session import get_session_factory
        from infra.events.outbox import OutboxPublisher

        symbol = str(payload.get("symbol") or "").strip().upper()
        if not symbol:
            logger.info("Skipped signal fan-out because symbol is missing")
            return {"created": 0, "requested": 0}

        signal_id = self._string_or_none(payload.get("signal_id"))
        try:
            score = float(payload.get("score") or 0)
        except (TypeError, ValueError):
            score = 0.0

        batches = 0
        recipients = 0
        session_factory = get_session_factory()
        async with session_factory() as session:
            audience = SignalAudienceResolver(session)
            publisher = OutboxPublisher(session)

            async for user_ids in audience.iter_recipient_batches(
                symbol,
                score,
                batch_size=self.fanout_batch_size,
            ):
                batches += 1
                recipients += len(user_ids)
                await publisher.publish_after_commit(
                    topic="notification.batch.requested",
                    key=f"{signal_id}:{batches}" if signal_id else str(batches),
                    payload=self._build_batch_payload(payload, user_ids, batch_no=batches),
                )
                await session.commit()

        logger.info(
            "Signal fan-out finished signal_id=%s symbol=%s batches=%s recipients=%s",
            signal_id,
            symbol,
            batches,
            recipients,
        )
        return {"created": 0, "requested": 0}

    async def _save_prepared_notifications(
        self,
        prepared: list[PreparedNotification],
        session: Any,
    ) -> dict[str, int]:
        from domains.notifications.repository import (
            MessageOutboxRepository,
            NotificationRepository,
            ReceiptRepository,
        )
        from infra.events.outbox import OutboxPublisher

        notification_repository = NotificationRepository(session)
        receipt_repository = ReceiptRepository(session)
        outbox_repository = MessageOutboxRepository(session)
        publisher = OutboxPublisher(session)

        notifications = await notification_repository.bulk_create(
            [
                {
                    "user_id": item.user_id,
                    "signal_id": item.signal_id,
                    "trade_id": item.trade_id,
                    "type": item.type,
                    "title": item.title,
                    "body": item.body,
                    "metadata": item.metadata or None,
                }
                for item in prepared
            ]
        )

        requested = 0
        push_outbox_ids: list[str] = []

        for item, notification in zip(prepared, notifications):
            receipt = await receipt_repository.create_receipt(
                notification_id=notification.id,
                user_id=notification.user_id,
                ack_required=item.ack_required,
                ack_deadline_at=item.ack_deadline_at,
            )

            outbox_rows = [
                {
                    "notification_id": notification.id,
                    "user_id": notification.user_id,
                    "channel": channel,
                    "payload": {
                        "title": notification.title,
                        "body": notification.body,
                        "subject": notification.title,
                        "notification_type": notification.type,
                        "signal_id": notification.signal_id,
                        "trade_id": notification.trade_id,
                        "receipt_id": receipt.id,
                        "metadata": item.metadata or {},
                        "url": "/app/notifications",
                        "tag": f"notification-{notification.id}",
                    },
                }
                for channel in item.channels
            ]

            if not outbox_rows:
                continue

            outbox_items = await outbox_repository.bulk_create(outbox_rows)
            for outbox_item in outbox_items:
                requested += 1
                if outbox_item.channel == "push":
                    push_outbox_ids.append(outbox_item.id)

        for outbox_ids in self._chunked(push_outbox_ids, self.push_dispatch_batch_size):
            await publisher.publish_after_commit(
                topic="notification.push.batch.requested",
                key=outbox_ids[0],
                payload={
                    "channel": "push",
                    "outbox_ids": outbox_ids,
                    "batch_size": len(outbox_ids),
                },
            )

        return {"created": len(notifications), "requested": requested}

    async def relay_signal_generated_to_bridge(self, payload: dict[str, Any]) -> bool:
        bridge_payload = self._build_bridge_alert_payload(payload)
        return await self._relay_bridge_payload(
            event_name="signal.generated",
            symbol=payload.get("symbol"),
            bridge_payload=bridge_payload,
        )

    async def relay_tradingagents_terminal_to_bridge(self, payload: dict[str, Any]) -> bool:
        bridge_payload = self._build_tradingagents_bridge_payload(payload)
        return await self._relay_bridge_payload(
            event_name="tradingagents.terminal",
            symbol=self._first_value(payload.get("ticker"), payload.get("symbol")),
            bridge_payload=bridge_payload,
        )

    async def _relay_bridge_payload(
        self,
        *,
        event_name: str,
        symbol: Any,
        bridge_payload: dict[str, Any] | None,
    ) -> bool:
        settings = get_settings()
        base_url = str(settings.stock_alert_bridge_base_url or "").strip().rstrip("/")
        if not settings.stock_alert_bridge_enabled or not base_url:
            return False

        if bridge_payload is None:
            return False

        try:
            client = await get_http_client_factory().get_internal_client()
            response = await client.post(
                f"{base_url}/alerts",
                json=bridge_payload,
                timeout=float(settings.stock_alert_bridge_timeout_seconds),
            )
            response.raise_for_status()
            return True
        except Exception:
            logger.exception(
                "Failed relaying %s to stock alert bridge symbol=%s",
                event_name,
                symbol,
            )
            return False

    def _build_bridge_alert_payload(
        self,
        payload: dict[str, Any],
    ) -> dict[str, Any] | None:
        symbol = self._string_or_none(payload.get("symbol"))
        signal_type = self._normalize_bridge_signal_type(payload.get("signal_type"))
        price = self._coerce_float(payload.get("price"))
        score = self._coerce_float(payload.get("score"))
        if symbol is None or signal_type is None or price is None or score is None:
            return None

        analysis = payload.get("analysis") if isinstance(payload.get("analysis"), dict) else {}
        alert_decision = (
            analysis.get("alert_decision")
            if isinstance(analysis.get("alert_decision"), dict)
            else {}
        )
        exit_levels = analysis.get("exit_levels") if isinstance(analysis.get("exit_levels"), dict) else {}
        emitted_at = self._first_value(
            payload.get("generated_at"),
            analysis.get("generated_at"),
            analysis.get("emitted_at"),
        )
        timestamp = self._timestamp_ms(emitted_at)
        decision_level = self._string_or_none(
            self._first_value(
                alert_decision.get("decision_level"),
                analysis.get("decision_level"),
            )
        )

        bridge_alert = {
            "id": self._string_or_none(payload.get("signal_id")),
            "symbol": symbol.upper(),
            "type": signal_type,
            "level": decision_level,
            "price": round(price, 6),
            "score": round(score, 4),
            "reasons": [
                str(reason).strip()
                for reason in list(payload.get("reasons") or [])
                if str(reason).strip()
            ],
            "message": self._string_or_none(payload.get("message")),
            "timestamp": timestamp,
            "takeProfit": self._coerce_float(
                self._first_value(
                    exit_levels.get("take_profit_1"),
                    analysis.get("take_profit_1"),
                    payload.get("take_profit_1"),
                )
            ),
            "stopLoss": self._coerce_float(
                self._first_value(
                    exit_levels.get("stop_loss"),
                    analysis.get("stop_loss"),
                    payload.get("stop_loss"),
                )
            ),
            "strategyWindow": self._string_or_none(
                self._first_value(payload.get("strategy_window"), analysis.get("strategy_window"))
            ),
            "marketRegime": self._string_or_none(
                self._first_value(payload.get("market_regime"), analysis.get("market_regime"))
            ),
            "publishAllowed": bool(alert_decision.get("publish_allowed", False)),
            "escalateAllowed": bool(alert_decision.get("escalate_allowed", False)),
            "persistAllowed": bool(alert_decision.get("persist_allowed", True)),
        }

        return {
            "source": "stock-py",
            "emittedAt": timestamp,
            "alert": {key: value for key, value in bridge_alert.items() if value is not None},
            "analysis": analysis,
        }

    def _build_tradingagents_bridge_payload(
        self,
        payload: dict[str, Any],
    ) -> dict[str, Any] | None:
        trigger_context = (
            payload.get("trigger_context") if isinstance(payload.get("trigger_context"), dict) else {}
        )
        signal_context = (
            trigger_context.get("signal")
            if isinstance(trigger_context.get("signal"), dict)
            else {}
        )
        result_payload = (
            payload.get("result_payload") if isinstance(payload.get("result_payload"), dict) else {}
        )
        structured_review = (
            payload.get("structured_review") if isinstance(payload.get("structured_review"), dict) else {}
        )
        if not structured_review and isinstance(result_payload.get("structured_review"), dict):
            structured_review = dict(result_payload.get("structured_review") or {})
        gate_adjustment = (
            payload.get("gate_adjustment") if isinstance(payload.get("gate_adjustment"), dict) else {}
        )
        if not gate_adjustment and isinstance(structured_review.get("gate_adjustment"), dict):
            gate_adjustment = dict(structured_review.get("gate_adjustment") or {})

        symbol = self._string_or_none(
            self._first_value(
                payload.get("ticker"),
                payload.get("symbol"),
                structured_review.get("symbol"),
            )
        )
        signal_type = self._normalize_terminal_bridge_signal_type(
            signal_context.get("type"),
            payload.get("final_action"),
        )
        price = self._coerce_float(signal_context.get("price"))
        base_score = self._coerce_float(
            self._first_value(
                trigger_context.get("composite_score"),
                signal_context.get("score"),
            )
        )
        if symbol is None or signal_type is None or price is None or base_score is None:
            return None

        alert_decision = self._build_tradingagents_alert_decision(trigger_context, gate_adjustment)
        score_delta = self._coerce_float(gate_adjustment.get("score_delta")) or 0.0
        adjusted_score = max(0.0, min(100.0, base_score + score_delta))
        emitted_at = self._first_value(
            payload.get("completed_at"),
            payload.get("submitted_at"),
        )
        timestamp = self._timestamp_ms(emitted_at)
        deferred_reasons_raw = trigger_context.get("deferred_reasons")
        if isinstance(deferred_reasons_raw, str):
            deferred_reasons = [deferred_reasons_raw]
        elif isinstance(deferred_reasons_raw, list):
            deferred_reasons = deferred_reasons_raw
        else:
            deferred_reasons = []

        expert_signals = (
            trigger_context.get("expert_signals")
            if isinstance(trigger_context.get("expert_signals"), dict)
            else {}
        )
        normalized_expert_signals = dict(expert_signals)
        normalized_expert_signals["version"] = str(normalized_expert_signals.get("version") or "v1")
        if structured_review:
            normalized_expert_signals["tradingagents_review"] = structured_review

        available_sources = self._available_expert_sources(normalized_expert_signals)
        source_availability = {source: True for source in available_sources}
        alert_decision["available_sources"] = available_sources
        alert_decision["source_availability"] = source_availability
        normalized_expert_signals["alert_decision"] = dict(alert_decision)
        normalized_expert_signals["meta_gate"] = dict(alert_decision)

        request_status = str(self._first_value(payload.get("status"), "completed")).lower()
        decision_summary = self._string_or_none(
            self._first_value(
                payload.get("decision_summary"),
                structured_review.get("thesis"),
            )
        )
        reasons = [
            str(reason).strip()
            for reason in [
                decision_summary,
                structured_review.get("thesis"),
                gate_adjustment.get("reasoning"),
                *deferred_reasons,
            ]
            if str(reason).strip()
        ]

        bridge_alert = {
            "id": f"ta-{self._string_or_none(payload.get('request_id')) or symbol.lower()}",
            "symbol": symbol.upper(),
            "type": signal_type,
            "level": alert_decision.get("decision_level"),
            "price": round(price, 6),
            "score": round(adjusted_score, 4),
            "reasons": reasons[:6],
            "message": decision_summary
            or f"TradingAgents 复核已完成，建议动作：{self._action_label(str(payload.get('final_action') or 'hold'))}。",
            "timestamp": timestamp,
            "strategyWindow": self._string_or_none(signal_context.get("strategy_window")),
            "marketRegime": self._string_or_none(signal_context.get("market_regime")),
            "publishAllowed": alert_decision.get("publish_allowed"),
            "escalateAllowed": alert_decision.get("escalate_allowed"),
            "persistAllowed": alert_decision.get("persist_allowed"),
        }
        analysis = {
            "generated_at": self._string_or_none(payload.get("completed_at")),
            "decision_summary": decision_summary,
            "tradingagents_request": {
                "request_id": self._string_or_none(payload.get("request_id")),
                "job_id": self._string_or_none(payload.get("job_id")),
                "status": request_status,
            },
            "alert_decision": alert_decision,
            "expert_signals": normalized_expert_signals,
        }

        return {
            "source": "stock-py.tradingagents",
            "emittedAt": timestamp,
            "alert": {key: value for key, value in bridge_alert.items() if value is not None},
            "analysis": analysis,
        }

    def normalize_event(self, topic: str, payload: dict[str, Any]) -> list[PreparedNotification]:
        if topic in {"signal.generated", "notification.batch.requested"}:
            return self._normalize_signal_generated(payload)
        if topic == "tradingagents.terminal":
            return self._normalize_tradingagents_terminal(payload)
        raise ValueError(f"Unsupported notification topic: {topic}")

    def _normalize_signal_generated(self, payload: dict[str, Any]) -> list[PreparedNotification]:
        signal = payload.get("signal") if isinstance(payload.get("signal"), dict) else {}
        symbol = str(
            self._first_value(
                payload.get("symbol"),
                payload.get("ticker"),
                signal.get("symbol"),
                "UNKNOWN",
            )
        ).upper()
        signal_type = str(
            self._first_value(
                payload.get("signal_type"),
                payload.get("action"),
                signal.get("signal_type"),
                "signal",
            )
        ).lower()
        price = self._first_value(
            payload.get("price"),
            payload.get("entry_price"),
            signal.get("entry_price"),
        )

        title_map = {
            "buy": f"买入信号：{symbol}",
            "sell": f"卖出信号：{symbol}",
            "split_buy": f"分批买入信号：{symbol}",
            "split_sell": f"分批卖出信号：{symbol}",
        }
        body_map = {
            "buy": self._signal_body(symbol, price, "检测到买入机会。"),
            "sell": self._signal_body(symbol, price, "检测到卖出机会。"),
            "split_buy": self._signal_body(symbol, price, "检测到分批买入机会。"),
            "split_sell": self._signal_body(
                symbol,
                price,
                "检测到分批卖出机会。",
            ),
        }

        title = title_map.get(signal_type, f"信号触发：{symbol}")
        body = body_map.get(
            signal_type,
            self._signal_body(symbol, price, "检测到新的交易信号。"),
        )
        metadata = {
            "symbol": symbol,
            "signal_type": signal_type,
            "price": price,
        }
        signal_id = self._string_or_none(payload.get("signal_id") or signal.get("id"))
        channels = self._normalize_channels(payload.get("channels"))
        ack_deadline_at = self._parse_datetime(payload.get("ack_deadline_at"))
        ack_required = bool(payload.get("ack_required", False))

        return [
            PreparedNotification(
                user_id=user_id,
                type="signal.generated",
                title=title,
                body=body,
                signal_id=signal_id,
                metadata=metadata,
                ack_required=ack_required,
                ack_deadline_at=ack_deadline_at,
                channels=channels,
            )
            for user_id in self._normalize_user_ids(payload)
        ]

    def _normalize_tradingagents_terminal(
        self,
        payload: dict[str, Any],
    ) -> list[PreparedNotification]:
        result_payload = (
            payload.get("result_payload") if isinstance(payload.get("result_payload"), dict) else {}
        )
        symbol = str(
            self._first_value(
                payload.get("symbol"),
                payload.get("ticker"),
                result_payload.get("symbol"),
                result_payload.get("ticker"),
                "UNKNOWN",
            )
        ).upper()
        final_action = str(
            self._first_value(
                payload.get("final_action"),
                result_payload.get("final_action"),
                "completed",
            )
        ).lower()
        status = str(self._first_value(payload.get("status"), "completed")).lower()
        normalized_status = "completed" if status == "succeeded" else status
        decision_summary = str(
            self._first_value(
                payload.get("decision_summary"),
                result_payload.get("decision_summary"),
                f"TradingAgents 分析已完成，建议动作：{self._action_label(final_action)}。",
            )
        )

        if normalized_status != "completed":
            title = f"AI 分析{self._status_label(normalized_status)}：{symbol}"
        elif final_action in {"buy", "sell", "add"}:
            title = f"AI 建议{self._action_label(final_action)}：{symbol}"
        else:
            title = f"AI 分析完成：{symbol}"

        metadata = {
            "request_id": payload.get("request_id"),
            "job_id": payload.get("job_id"),
            "status": normalized_status,
            "final_action": final_action,
        }
        channels = self._normalize_channels(payload.get("channels"))
        ack_deadline_at = self._parse_datetime(payload.get("ack_deadline_at"))
        ack_required = bool(payload.get("ack_required", final_action in {"buy", "sell", "add"}))

        return [
            PreparedNotification(
                user_id=user_id,
                type="tradingagents.terminal",
                title=title,
                body=decision_summary,
                trade_id=self._string_or_none(payload.get("trade_id")),
                metadata=metadata,
                ack_required=ack_required,
                ack_deadline_at=ack_deadline_at,
                channels=channels,
            )
            for user_id in self._normalize_user_ids(payload)
        ]

    @staticmethod
    def _chunked(values: Sequence[str], chunk_size: int) -> Iterator[list[str]]:
        for start in range(0, len(values), chunk_size):
            yield list(values[start : start + chunk_size])

    @staticmethod
    def _has_recipients(payload: dict[str, Any]) -> bool:
        if payload.get("user_ids"):
            return True
        if payload.get("recipients"):
            return True
        if payload.get("users"):
            return True
        return payload.get("user_id") not in (None, "")

    def _build_batch_payload(
        self,
        payload: dict[str, Any],
        user_ids: list[int],
        *,
        batch_no: int,
    ) -> dict[str, Any]:
        return {
            "signal_id": self._string_or_none(payload.get("signal_id")),
            "symbol": payload.get("symbol"),
            "signal_type": payload.get("signal_type"),
            "price": payload.get("price"),
            "channels": payload.get("channels"),
            "ack_required": payload.get("ack_required"),
            "ack_deadline_at": payload.get("ack_deadline_at"),
            "dedupe_key": payload.get("dedupe_key"),
            "user_ids": user_ids,
            "fanout_batch_no": batch_no,
            "fanout_batch_size": len(user_ids),
        }

    def _normalize_user_ids(self, payload: dict[str, Any]) -> list[int]:
        user_ids: list[int] = []

        for value in payload.get("user_ids") or []:
            normalized = self._coerce_user_id(value)
            if normalized is not None:
                user_ids.append(normalized)

        for container_key in ("recipients", "users"):
            for value in payload.get(container_key) or []:
                if isinstance(value, dict):
                    normalized = self._coerce_user_id(value.get("user_id", value.get("id")))
                else:
                    normalized = self._coerce_user_id(value)
                if normalized is not None:
                    user_ids.append(normalized)

        direct_user_id = self._coerce_user_id(payload.get("user_id"))
        if direct_user_id is not None:
            user_ids.append(direct_user_id)

        unique_user_ids: list[int] = []
        seen: set[int] = set()
        for user_id in user_ids:
            if user_id not in seen:
                seen.add(user_id)
                unique_user_ids.append(user_id)
        return unique_user_ids

    def _normalize_channels(self, raw_channels: Any) -> list[str]:
        candidates = (
            raw_channels if isinstance(raw_channels, (list, tuple, set)) else self.default_channels
        )
        normalized: list[str] = []
        seen: set[str] = set()
        for value in candidates:
            channel = str(value).strip().lower()
            if channel not in {"push", "email"}:
                continue
            if channel in seen:
                continue
            seen.add(channel)
            normalized.append(channel)
        return normalized

    @staticmethod
    def _signal_body(symbol: str, price: Any, fallback: str) -> str:
        if price in (None, ""):
            return f"{fallback} 标的：{symbol}。"
        return f"{fallback} 标的：{symbol}，入场价：{price}。"

    @staticmethod
    def _action_label(action: str) -> str:
        mapping = {
            "buy": "买入",
            "sell": "卖出",
            "add": "加仓",
            "reduce": "减仓",
            "hold": "观望",
            "completed": "已完成",
        }
        normalized = str(action or "").strip().lower()
        return mapping.get(normalized, normalized or "未知动作")

    @staticmethod
    def _status_label(status: str) -> str:
        mapping = {
            "queued": "排队中",
            "completed": "完成",
            "succeeded": "完成",
            "running": "进行中",
            "pending": "待执行",
            "failed": "失败",
            "error": "异常",
            "canceled": "已取消",
            "cancelled": "已取消",
        }
        normalized = str(status or "").strip().lower()
        return mapping.get(normalized, normalized or "未知状态")

    @staticmethod
    def _parse_datetime(value: Any) -> datetime | None:
        if isinstance(value, datetime):
            return value
        if isinstance(value, str) and value:
            try:
                return datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError:
                return None
        return None

    @staticmethod
    def _first_value(*values: Any) -> Any:
        for value in values:
            if value not in (None, "", [], {}):
                return value
        return None

    @staticmethod
    def _coerce_user_id(value: Any) -> int | None:
        if value in (None, ""):
            return None
        try:
            return int(value)
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _coerce_float(value: Any) -> float | None:
        if value in (None, ""):
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _string_or_none(value: Any) -> str | None:
        if value in (None, ""):
            return None
        return str(value)

    @staticmethod
    def _normalize_bridge_signal_type(value: Any) -> str | None:
        normalized = str(value or "").strip().lower()
        if normalized in {"buy", "split_buy"}:
            return "buy"
        if normalized in {"sell", "split_sell"}:
            return "sell"
        if normalized in {"top", "bottom"}:
            return normalized
        return None

    def _normalize_terminal_bridge_signal_type(self, signal_type: Any, final_action: Any) -> str | None:
        normalized_signal_type = self._normalize_bridge_signal_type(signal_type)
        if normalized_signal_type is not None:
            return normalized_signal_type

        normalized_action = str(final_action or "").strip().lower()
        if normalized_action in {"buy", "add"}:
            return "buy"
        if normalized_action in {"sell", "reduce"}:
            return "sell"
        return None

    @staticmethod
    def _available_expert_sources(expert_signals: dict[str, Any]) -> list[str]:
        available_sources: list[str] = []
        for key in (
            "model_forecast",
            "kronos_signal",
            "fingpt_signal",
            "factor_snapshot",
            "tradingagents_review",
        ):
            value = expert_signals.get(key)
            if isinstance(value, dict) and value:
                available_sources.append(key)
        return available_sources

    def _build_tradingagents_alert_decision(
        self,
        trigger_context: dict[str, Any],
        gate_adjustment: dict[str, Any],
    ) -> dict[str, Any]:
        score_delta = self._coerce_float(gate_adjustment.get("score_delta")) or 0.0
        base_score = self._coerce_float(trigger_context.get("composite_score"))
        normalized_action = str(gate_adjustment.get("action") or "").strip().lower()
        deferred_reasons_raw = trigger_context.get("deferred_reasons")
        if isinstance(deferred_reasons_raw, str):
            deferred_reasons = [deferred_reasons_raw]
        elif isinstance(deferred_reasons_raw, list):
            deferred_reasons = deferred_reasons_raw
        else:
            deferred_reasons = []

        decision_level = "L4"
        publish_allowed = False
        if normalized_action == "upgrade_to_publish":
            decision_level = "L2"
            publish_allowed = True
        elif normalized_action == "downgrade_to_watch":
            decision_level = "L5" if score_delta <= -10 else "L3"

        return {
            "decision_level": decision_level,
            "persist_allowed": True,
            "publish_allowed": publish_allowed,
            "escalate_allowed": False,
            "deferred_reasons": [
                str(reason).strip()
                for reason in deferred_reasons
                if str(reason).strip()
            ],
            "composite_score": (
                max(0.0, min(100.0, base_score + score_delta))
                if base_score is not None
                else None
            ),
            "score_components": {
                str(key): float(value)
                for key, value in dict(trigger_context.get("score_components") or {}).items()
                if self._coerce_float(value) is not None
            },
        }

    @staticmethod
    def _timestamp_ms(value: Any) -> int:
        parsed = NotificationOrchestratorWorker._parse_datetime(value)
        if parsed is not None:
            return int(parsed.timestamp() * 1000)
        numeric = NotificationOrchestratorWorker._coerce_float(value)
        if numeric is not None:
            if numeric > 10_000_000_000:
                return int(numeric)
            return int(numeric * 1000)
        return int(datetime.now(timezone.utc).timestamp() * 1000)


async def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    )
    logger.info("Notification orchestrator worker is ready to process mapped events.")


if __name__ == "__main__":
    asyncio.run(main())
