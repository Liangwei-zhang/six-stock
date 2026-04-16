"""
Projection mapper for TradingAgents responses.
"""

from typing import Any, Dict, Optional

from domains.tradingagents.schemas import (
    TradingAgentsGateAdjustment,
    TradingAgentsProjection,
    TradingAgentsStructuredReview,
)


class TradingAgentsProjectionMapper:
    """Maps API responses to projection schemas."""

    MAX_GATE_ADJUSTMENT = 15.0
    _REVIEW_CORE_FIELDS = {
        "review_id",
        "trigger",
        "confidence",
        "thesis",
        "key_risks",
        "supporting_signals",
        "valuation_view",
        "timing_view",
        "report_markdown",
        "gate_adjustment",
    }

    _STATUS_MAPPING = {
        "queued": "pending",
        "pending": "pending",
        "submitted": "submitted",
        "running": "running",
        "succeeded": "completed",
        "completed": "completed",
        "failed": "failed",
        "error": "failed",
        "canceled": "failed",
        "cancelled": "failed",
        "timeout": "timeout",
    }

    _FINAL_ACTION_MAPPING = {
        "buy": "buy",
        "sell": "sell",
        "hold": "hold",
        "no_action": "no_action",
        "add": "add",
        "reduce": "reduce",
    }

    @classmethod
    def to_internal_status(
        cls,
        status: Any,
        *,
        http_status: int | None = None,
    ) -> str:
        normalized = str(status or "").strip().lower()
        if normalized:
            return cls._STATUS_MAPPING.get(normalized, "running")
        if http_status == 200:
            return "completed"
        if http_status == 409:
            return "failed"
        if http_status == 202:
            return "running"
        return "running"

    @classmethod
    def normalize_final_action(cls, action: Any) -> Optional[str]:
        if action in (None, ""):
            return None
        normalized = str(action).strip().lower().replace(" ", "_")
        return cls._FINAL_ACTION_MAPPING.get(normalized, normalized)

    @staticmethod
    def _extract_projection_payload(payload: dict) -> dict:
        if isinstance(payload.get("projection"), dict):
            return payload["projection"]
        return payload

    @classmethod
    def _normalize_gate_adjustment(
        cls,
        value: Any,
    ) -> Optional[TradingAgentsGateAdjustment]:
        if not isinstance(value, dict):
            return None
        action = value.get("action")
        score_delta = cls._coerce_float(value.get("score_delta")) or 0.0
        bounded_score_delta = max(-cls.MAX_GATE_ADJUSTMENT, min(cls.MAX_GATE_ADJUSTMENT, score_delta))
        return TradingAgentsGateAdjustment(
            action=str(action).strip().lower() if action not in (None, "") else None,
            score_delta=bounded_score_delta,
            reasoning=value.get("reasoning"),
        )

    @classmethod
    def _normalize_structured_review(
        cls,
        review_payload: Any,
    ) -> Optional[TradingAgentsStructuredReview]:
        if not isinstance(review_payload, dict):
            return None

        gate_adjustment = cls._normalize_gate_adjustment(review_payload.get("gate_adjustment"))
        confidence = cls._coerce_float(review_payload.get("confidence"))
        final_action = cls.normalize_final_action(review_payload.get("final_action"))
        return TradingAgentsStructuredReview(
            review_id=cls._coerce_string(review_payload.get("review_id")),
            symbol=cls._coerce_string(review_payload.get("symbol")),
            trigger=cls._coerce_string(review_payload.get("trigger")),
            final_action=final_action,
            confidence=confidence,
            thesis=cls._coerce_string(review_payload.get("thesis")),
            key_risks=cls._normalize_string_list(review_payload.get("key_risks")),
            supporting_signals=cls._normalize_string_list(review_payload.get("supporting_signals")),
            valuation_view=cls._coerce_string(review_payload.get("valuation_view")),
            timing_view=cls._coerce_string(review_payload.get("timing_view")),
            report_markdown=cls._coerce_string(review_payload.get("report_markdown")),
            gate_adjustment=gate_adjustment,
        )

    @classmethod
    def _extract_structured_review(
        cls,
        payload: dict,
        result_payload: Optional[dict],
    ) -> Optional[TradingAgentsStructuredReview]:
        direct_review = payload.get("structured_review") or payload.get("review")
        if isinstance(direct_review, dict):
            return cls._normalize_structured_review(direct_review)

        if isinstance(result_payload, dict):
            nested_review = result_payload.get("structured_review") or result_payload.get("review")
            if isinstance(nested_review, dict):
                return cls._normalize_structured_review(nested_review)

        # Backward-compatible support for review-shaped payloads without
        # manufacturing an empty structured review from plain final_action/status fields.
        if cls._looks_like_structured_review(payload):
            return cls._normalize_structured_review(payload)
        if isinstance(result_payload, dict) and cls._looks_like_structured_review(result_payload):
            return cls._normalize_structured_review(result_payload)
        return None

    @classmethod
    def _normalized_result_payload(
        cls,
        result_payload: Optional[dict],
        structured_review: Optional[TradingAgentsStructuredReview],
    ) -> Optional[dict]:
        if result_payload is None and structured_review is None:
            return None
        normalized = dict(result_payload or {})
        if structured_review is not None:
            review_payload = structured_review.model_dump(mode="json", exclude_none=True)
            normalized["structured_review"] = review_payload
            if structured_review.review_id is not None:
                normalized["review_id"] = structured_review.review_id
            if structured_review.gate_adjustment is not None:
                normalized["gate_adjustment"] = structured_review.gate_adjustment.model_dump(
                    mode="json",
                    exclude_none=True,
                )
        return normalized

    @classmethod
    def _looks_like_structured_review(cls, value: Any) -> bool:
        if not isinstance(value, dict):
            return False
        return any(field in value for field in cls._REVIEW_CORE_FIELDS)

    @staticmethod
    def from_webhook_payload(payload: dict) -> TradingAgentsProjection:
        """
        Map a webhook payload to TradingAgentsProjection.

        Expected webhook payload:
        {
            "request_id": "TA-20240404-abc123",
            "job_id": "job-xyz",
            "status": "completed|failed|timeout",
            "final_action": "buy|sell|hold|no_action",
            "decision_summary": "...",
            "result_payload": {...},
            "timestamp": "2024-04-04T12:00:00Z"
        }
        """
        projection_payload = TradingAgentsProjectionMapper._extract_projection_payload(payload)
        status = projection_payload.get("tradingagents_status") or projection_payload.get("status")
        result_payload = projection_payload.get("result_payload")
        if result_payload is None and isinstance(payload.get("result_payload"), dict):
            result_payload = payload.get("result_payload")
        if not isinstance(result_payload, dict):
            result_payload = None

        structured_review = TradingAgentsProjectionMapper._extract_structured_review(
            projection_payload,
            result_payload,
        )
        result_payload = TradingAgentsProjectionMapper._normalized_result_payload(
            result_payload,
            structured_review,
        )

        final_action = (
            projection_payload.get("final_action")
            or payload.get("final_action")
            or (structured_review.final_action if structured_review is not None else None)
            or TradingAgentsProjectionMapper.extract_final_action(result_payload)
        )
        decision_summary = (
            projection_payload.get("decision_summary")
            or projection_payload.get("error_message")
            or payload.get("decision_summary")
            or payload.get("error_message")
            or (structured_review.thesis if structured_review is not None else None)
        )

        return TradingAgentsProjection(
            request_id=str(projection_payload.get("request_id") or payload.get("request_id") or ""),
            job_id=projection_payload.get("job_id") or payload.get("job_id"),
            tradingagents_status=TradingAgentsProjectionMapper.to_internal_status(
                status,
                http_status=payload.get("http_status"),
            ),
            final_action=TradingAgentsProjectionMapper.normalize_final_action(final_action),
            decision_summary=decision_summary,
            review_id=structured_review.review_id if structured_review is not None else None,
            structured_review=structured_review,
            gate_adjustment=structured_review.gate_adjustment if structured_review is not None else None,
            result_payload=result_payload,
        )

    @staticmethod
    def from_poll_response(
        request_id: str,
        job_id: str,
        poll_data: Dict[str, Any],
    ) -> TradingAgentsProjection:
        """
        Map a polling response to TradingAgentsProjection.

        Expected poll response:
        {
            "status": "completed|running|failed",
            "final_action": "buy|sell|hold|no_action",
            "decision_summary": "...",
            "result": {...}
        }
        """
        status = poll_data.get("tradingagents_status") or poll_data.get("status")
        result_payload = poll_data.get("result_payload")
        if result_payload is None:
            result_payload = poll_data.get("result")
        if not isinstance(result_payload, dict):
            result_payload = None

        structured_review = TradingAgentsProjectionMapper._extract_structured_review(
            poll_data,
            result_payload,
        )
        result_payload = TradingAgentsProjectionMapper._normalized_result_payload(
            result_payload,
            structured_review,
        )

        final_action = (
            poll_data.get("final_action")
            or (structured_review.final_action if structured_review is not None else None)
            or TradingAgentsProjectionMapper.extract_final_action(result_payload)
        )
        decision_summary = (
            poll_data.get("decision_summary")
            or poll_data.get("error_message")
            or (structured_review.thesis if structured_review is not None else None)
        )

        return TradingAgentsProjection(
            request_id=request_id,
            job_id=str(poll_data.get("job_id") or job_id),
            tradingagents_status=TradingAgentsProjectionMapper.to_internal_status(
                status,
                http_status=poll_data.get("http_status"),
            ),
            final_action=TradingAgentsProjectionMapper.normalize_final_action(final_action),
            decision_summary=decision_summary,
            review_id=structured_review.review_id if structured_review is not None else None,
            structured_review=structured_review,
            gate_adjustment=structured_review.gate_adjustment if structured_review is not None else None,
            result_payload=result_payload,
        )

    @staticmethod
    def from_status_check(
        request_id: str,
        job_id: str,
        status_data: Dict[str, Any],
    ) -> TradingAgentsProjection:
        """
        Map a status check response to TradingAgentsProjection.

        Expected status response:
        {
            "status": "pending|submitted|running|completed|failed|timeout",
            "progress": 0.75,
            ...
        }
        """
        status = status_data.get("tradingagents_status") or status_data.get("status")

        return TradingAgentsProjection(
            request_id=request_id,
            job_id=job_id,
            tradingagents_status=TradingAgentsProjectionMapper.to_internal_status(status),
            final_action=None,
            decision_summary=None,
            result_payload=None,
        )

    @staticmethod
    def extract_final_action(result_payload: Optional[dict]) -> Optional[str]:
        """Extract final action from result payload."""
        if not result_payload:
            return None

        # Try common paths for final action
        if "final_action" in result_payload:
            return result_payload["final_action"]
        if "decision" in result_payload:
            decision = result_payload["decision"]
            if isinstance(decision, dict):
                return decision.get("action")
            return decision
        if "analysis" in result_payload:
            analysis = result_payload["analysis"]
            if isinstance(analysis, dict):
                return analysis.get("recommendation")
        if "structured_review" in result_payload:
            review = result_payload["structured_review"]
            if isinstance(review, dict):
                return review.get("final_action")

        return None

    @staticmethod
    def _coerce_float(value: Any) -> Optional[float]:
        if value in (None, ""):
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _coerce_string(value: Any) -> Optional[str]:
        if value in (None, ""):
            return None
        normalized = str(value).strip()
        return normalized or None

    @classmethod
    def _normalize_string_list(cls, value: Any) -> list[str]:
        if not isinstance(value, list):
            return []
        normalized: list[str] = []
        for item in value:
            coerced = cls._coerce_string(item)
            if coerced is not None:
                normalized.append(coerced)
        return normalized
