from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(slots=True)
class AlertRuntimePlan:
    decision_level: str
    persist_allowed: bool
    publish_allowed: bool
    escalate_allowed: bool
    suppressed_reasons: list[str]
    deferred_reasons: list[str]
    status: str
    reason: str
    suppressed: bool
    should_publish: bool
    should_escalate: bool


class AlertEngine:
    """
    Translate MetaGate alert decisions into scanner runtime actions.
    """

    def build_runtime_plan(
        self,
        alert_decision: Any,
        *,
        escalation_request_id: str | None = None,
    ) -> AlertRuntimePlan:
        payload = alert_decision if isinstance(alert_decision, dict) else {}
        decision_level = str(payload.get("decision_level") or "L5").strip().upper()
        persist_allowed = bool(payload.get("persist_allowed", True))
        publish_allowed = bool(payload.get("publish_allowed", True))
        escalate_allowed = bool(payload.get("escalate_allowed", False))
        suppressed_reasons = self._normalize_reason_list(payload.get("suppressed_reasons"))
        deferred_reasons = self._normalize_reason_list(payload.get("deferred_reasons"))

        suppressed = (not persist_allowed) or bool(suppressed_reasons)
        should_escalate = (
            not suppressed and escalate_allowed and decision_level == "L4"
        )
        should_publish = not suppressed and publish_allowed

        if suppressed:
            return AlertRuntimePlan(
                decision_level=decision_level,
                persist_allowed=persist_allowed,
                publish_allowed=False,
                escalate_allowed=escalate_allowed,
                suppressed_reasons=suppressed_reasons,
                deferred_reasons=deferred_reasons,
                status="suppressed",
                reason=self._join_reasons(suppressed_reasons) or "strategy-suppressed",
                suppressed=True,
                should_publish=False,
                should_escalate=False,
            )

        if should_publish:
            return AlertRuntimePlan(
                decision_level=decision_level,
                persist_allowed=True,
                publish_allowed=True,
                escalate_allowed=escalate_allowed,
                suppressed_reasons=suppressed_reasons,
                deferred_reasons=deferred_reasons,
                status="emitted",
                reason="signal_generated",
                suppressed=False,
                should_publish=True,
                should_escalate=should_escalate,
            )

        reasons = list(deferred_reasons)
        if escalation_request_id:
            reasons.append(f"tradingagents_escalated:{escalation_request_id}")

        return AlertRuntimePlan(
            decision_level=decision_level,
            persist_allowed=True,
            publish_allowed=False,
            escalate_allowed=escalate_allowed,
            suppressed_reasons=suppressed_reasons,
            deferred_reasons=deferred_reasons,
            status="recorded",
            reason=self._join_reasons(reasons) or decision_level or "persisted-not-published",
            suppressed=False,
            should_publish=False,
            should_escalate=should_escalate,
        )

    @staticmethod
    def _normalize_reason_list(value: Any) -> list[str]:
        if not isinstance(value, list):
            return []
        return [str(item).strip() for item in value if str(item).strip()]

    @staticmethod
    def _join_reasons(reasons: list[str]) -> str | None:
        items = [str(reason).strip() for reason in reasons if str(reason).strip()]
        return "; ".join(items) if items else None
