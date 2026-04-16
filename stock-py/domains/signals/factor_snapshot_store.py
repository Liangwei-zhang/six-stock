from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from infra.core.config import get_settings


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class FactorSnapshotStore:
    """
    File-backed store for vnpy.alpha factor snapshots.

    The offline factor factory can publish per-symbol snapshots into shared local
    storage, and the scanner reads the latest payload as a lightweight lookup.
    """

    def __init__(self, root: str | Path | None = None) -> None:
        settings = get_settings()
        base_root = Path(root) if root is not None else Path(settings.object_storage_root)
        self.root = base_root / "factor-snapshots"
        self.latest_root = self.root / "latest"

    async def get_latest_snapshot(self, symbol: str) -> dict[str, Any] | None:
        path = self._symbol_path(symbol)
        if not path.exists():
            return None
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        if not isinstance(payload, dict):
            return None
        return self._normalize_payload(payload, symbol=symbol)

    async def list_latest_snapshots(self, *, limit: int = 50) -> list[dict[str, Any]]:
        if not self.latest_root.exists():
            return []

        snapshots: list[dict[str, Any]] = []
        for path in sorted(self.latest_root.glob("*.json")):
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if not isinstance(payload, dict):
                continue
            snapshot = self._normalize_payload(payload)
            if snapshot is not None:
                snapshots.append(snapshot)

        snapshots.sort(
            key=lambda item: (
                item.get("updated_at") or "",
                item.get("as_of_date") or "",
                item.get("symbol") or "",
            ),
            reverse=True,
        )
        return snapshots[: max(int(limit), 1)]

    async def upsert_snapshots(self, snapshots: list[dict[str, Any]]) -> dict[str, Any]:
        normalized_items: list[dict[str, Any]] = []
        self.latest_root.mkdir(parents=True, exist_ok=True)

        for item in snapshots:
            snapshot = self._normalize_payload(item)
            if snapshot is None:
                continue
            normalized_items.append(snapshot)
            path = self._symbol_path(str(snapshot["symbol"]))
            path.write_text(
                json.dumps(snapshot, indent=2, sort_keys=True) + "\n",
                encoding="utf-8",
            )

        manifest = {
            "updated_at": utcnow().isoformat(),
            "count": len(normalized_items),
            "symbols": [str(item["symbol"]) for item in normalized_items],
        }
        (self.root / "manifest.json").write_text(
            json.dumps(manifest, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        return manifest

    def _symbol_path(self, symbol: str) -> Path:
        normalized = str(symbol or "").strip().upper()
        return self.latest_root / f"{normalized}.json"

    @classmethod
    def _normalize_payload(
        cls,
        payload: dict[str, Any],
        *,
        symbol: str | None = None,
    ) -> dict[str, Any] | None:
        normalized_symbol = str(
            payload.get("symbol") or symbol or ""
        ).strip().upper()
        if not normalized_symbol:
            return None

        normalized: dict[str, Any] = {
            "symbol": normalized_symbol,
            "source": str(payload.get("source") or "vnpy.alpha").strip() or "vnpy.alpha",
            "updated_at": cls._coerce_datetime_string(payload.get("updated_at")) or utcnow().isoformat(),
        }
        for key in ("as_of_date", "model_name", "dataset_fingerprint", "notes"):
            value = payload.get(key)
            if value not in (None, ""):
                normalized[key] = str(value).strip()

        for key in ("score", "rank_pct"):
            numeric = cls._coerce_float(payload.get(key))
            if numeric is not None:
                normalized[key] = round(numeric, 6)

        features = payload.get("features")
        if isinstance(features, dict) and features:
            normalized["features"] = {
                str(name): round(float(value), 6)
                for name, value in features.items()
                if cls._coerce_float(value) is not None
            }

        extra = payload.get("extra")
        if isinstance(extra, dict) and extra:
            normalized["extra"] = dict(extra)

        return normalized

    @staticmethod
    def _coerce_float(value: Any) -> float | None:
        if value in (None, ""):
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _coerce_datetime_string(value: Any) -> str | None:
        if isinstance(value, datetime):
            if value.tzinfo is None:
                value = value.replace(tzinfo=timezone.utc)
            return value.astimezone(timezone.utc).isoformat()
        if isinstance(value, str) and value.strip():
            return value.strip()
        return None
