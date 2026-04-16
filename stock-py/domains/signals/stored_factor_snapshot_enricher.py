from __future__ import annotations

from typing import Any

from domains.signals.factor_snapshot_store import FactorSnapshotStore


class StoredFactorSnapshotEnricher:
    """
    Load the latest precomputed factor snapshot from shared storage.
    """

    def __init__(
        self,
        *,
        store: FactorSnapshotStore | None = None,
    ) -> None:
        self.store = store or FactorSnapshotStore()

    async def __call__(
        self,
        symbol: str,
        session: Any,
        snapshot: dict[str, Any],
        bars: list[dict[str, Any]],
        priority: int = 0,
    ) -> dict[str, Any] | None:
        del session, bars, priority

        analysis = snapshot.get("analysis") if isinstance(snapshot.get("analysis"), dict) else {}
        if isinstance(snapshot.get("factor_snapshot"), dict) or isinstance(
            analysis.get("factor_snapshot"), dict
        ):
            return None

        factor_snapshot = await self.store.get_latest_snapshot(symbol)
        if factor_snapshot is None:
            return None
        return {
            "analysis": {"factor_snapshot": factor_snapshot},
            "expert_signals": {"factor_snapshot": factor_snapshot},
        }
