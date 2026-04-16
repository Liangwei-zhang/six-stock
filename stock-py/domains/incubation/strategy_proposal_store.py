from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from infra.core.config import get_settings


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class StrategyProposalStore:
    def __init__(self, root: str | Path | None = None) -> None:
        settings = get_settings()
        base_root = Path(root) if root is not None else Path(settings.object_storage_root)
        self.root = base_root / "strategy-incubation"
        self.proposals_root = self.root / "proposals"

    async def save_proposal(self, proposal: dict[str, Any]) -> dict[str, Any]:
        self.proposals_root.mkdir(parents=True, exist_ok=True)
        proposal_id = str(proposal.get("proposal_id") or "").strip()
        if not proposal_id:
            raise ValueError("proposal_id is required")
        payload = dict(proposal)
        payload.setdefault("submitted_at", utcnow().isoformat())
        (self.proposals_root / f"{proposal_id}.json").write_text(
            json.dumps(payload, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        return payload

    async def list_proposals(self, *, limit: int = 50) -> list[dict[str, Any]]:
        if not self.proposals_root.exists():
            return []
        items: list[dict[str, Any]] = []
        for path in sorted(self.proposals_root.glob("*.json"), reverse=True):
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if isinstance(payload, dict):
                items.append(payload)
            if len(items) >= max(int(limit), 1):
                break
        return items

    async def list_active_promotions(self, *, timeframe: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
        items = await self.list_proposals(limit=max(limit * 5, limit))
        normalized_timeframe = str(timeframe or "").strip().lower()
        promotions: list[dict[str, Any]] = []
        for item in items:
            decision = item.get("decision") if isinstance(item.get("decision"), dict) else {}
            ranking_payload = decision.get("ranking_payload") if isinstance(decision.get("ranking_payload"), dict) else {}
            if not decision.get("approved") or not ranking_payload:
                continue
            if normalized_timeframe and str(ranking_payload.get("timeframe") or "").strip().lower() != normalized_timeframe:
                continue
            promotions.append(ranking_payload)
        promotions.sort(
            key=lambda item: (
                float(item.get("score") or 0.0),
                -float(item.get("degradation") or 0.0),
            ),
            reverse=True,
        )
        for index, item in enumerate(promotions, start=1):
            item["rank"] = int(item.get("rank") or (100 + index))
        return promotions[: max(int(limit), 1)]
