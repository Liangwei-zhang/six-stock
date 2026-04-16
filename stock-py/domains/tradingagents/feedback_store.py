from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from infra.core.config import get_settings


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class TradingAgentsFeedbackStore:
    def __init__(self, root: str | Path | None = None) -> None:
        settings = get_settings()
        base_root = Path(root) if root is not None else Path(settings.object_storage_root)
        self.root = base_root / "tradingagents-feedback"

    async def list_feedback(self, review_id: str, *, limit: int = 20) -> list[dict[str, Any]]:
        path = self._review_path(review_id)
        if not path.exists():
            return []

        items: list[dict[str, Any]] = []
        for raw in path.read_text(encoding="utf-8").splitlines():
            if not raw.strip():
                continue
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if isinstance(payload, dict):
                items.append(payload)

        items.sort(key=lambda item: str(item.get("submitted_at") or ""), reverse=True)
        return items[: max(int(limit), 1)]

    async def record_feedback(self, review_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        normalized_review_id = str(review_id or "").strip()
        if not normalized_review_id:
            raise ValueError("review_id is required")

        normalized: dict[str, Any] = {
            "feedback_id": str(payload.get("feedback_id") or uuid.uuid4().hex),
            "review_id": normalized_review_id,
            "signal_id": self._coerce_text(payload.get("signal_id")),
            "symbol": self._coerce_text(payload.get("symbol"), uppercase=True),
            "feedback_type": self._normalize_feedback_type(payload.get("feedback_type")),
            "helpful": self._coerce_bool(payload.get("helpful")),
            "notes": self._coerce_text(payload.get("notes")),
            "source": self._coerce_text(payload.get("source")) or "stock.desktop",
            "submitted_at": self._coerce_datetime(payload.get("submitted_at")) or utcnow().isoformat(),
        }
        if normalized["feedback_type"] is None:
            raise ValueError("feedback_type is required")

        self.root.mkdir(parents=True, exist_ok=True)
        path = self._review_path(normalized_review_id)
        with path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(normalized, ensure_ascii=False, sort_keys=True) + "\n")
        return normalized

    def _review_path(self, review_id: str) -> Path:
        safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", str(review_id or "").strip()) or "unknown"
        return self.root / f"{safe_name}.jsonl"

    @staticmethod
    def _coerce_text(value: Any, *, uppercase: bool = False) -> str | None:
        if value in (None, ""):
            return None
        text = str(value).strip()
        if not text:
            return None
        return text.upper() if uppercase else text

    @staticmethod
    def _coerce_bool(value: Any) -> bool | None:
        if isinstance(value, bool):
            return value
        return None

    @staticmethod
    def _coerce_datetime(value: Any) -> str | None:
        if isinstance(value, datetime):
            if value.tzinfo is None:
                value = value.replace(tzinfo=timezone.utc)
            return value.astimezone(timezone.utc).isoformat()
        if isinstance(value, str) and value.strip():
            return value.strip()
        return None

    @staticmethod
    def _normalize_feedback_type(value: Any) -> str | None:
        if value in (None, ""):
            return None
        normalized = str(value).strip().lower().replace(" ", "_")
        mapping = {
            "follow": "follow",
            "watch": "watch",
            "ignore": "ignore",
        }
        return mapping.get(normalized, normalized)
