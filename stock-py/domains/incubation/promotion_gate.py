from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from domains.signals.strategy_profiles import resolve_strategy_name


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class PromotionGate:
    MIN_SCORE = 1.1
    MAX_DEGRADATION = 12.0
    MIN_WIN_RATE = 52.0
    MIN_TRADE_COUNT = 20
    MIN_SHARPE_RATIO = 0.4

    def evaluate(self, proposal: dict[str, Any]) -> dict[str, Any]:
        reasons: list[str] = []
        approved = True

        strategy_family = resolve_strategy_name(
            proposal.get("strategy_family") or proposal.get("strategy_name")
        )
        if strategy_family is None:
            approved = False
            reasons.append("strategy family does not map to a production selector profile")

        score = self._coerce_float(proposal.get("score")) or 0.0
        degradation = self._coerce_float(proposal.get("degradation")) or 0.0
        metrics = proposal.get("metrics") if isinstance(proposal.get("metrics"), dict) else {}
        win_rate = self._coerce_float(metrics.get("win_rate")) or 0.0
        trade_count = int(self._coerce_float(metrics.get("trade_count")) or 0)
        sharpe_ratio = self._coerce_float(metrics.get("sharpe_ratio")) or 0.0

        if score < self.MIN_SCORE:
            approved = False
            reasons.append(f"score {score:.2f} is below promotion threshold {self.MIN_SCORE:.2f}")
        if degradation > self.MAX_DEGRADATION:
            approved = False
            reasons.append(
                f"degradation {degradation:.2f} exceeds max {self.MAX_DEGRADATION:.2f}"
            )
        if win_rate < self.MIN_WIN_RATE:
            approved = False
            reasons.append(f"win_rate {win_rate:.2f}% is below {self.MIN_WIN_RATE:.2f}%")
        if trade_count < self.MIN_TRADE_COUNT:
            approved = False
            reasons.append(
                f"trade_count {trade_count} is below {self.MIN_TRADE_COUNT}"
            )
        if sharpe_ratio < self.MIN_SHARPE_RATIO:
            approved = False
            reasons.append(
                f"sharpe_ratio {sharpe_ratio:.2f} is below {self.MIN_SHARPE_RATIO:.2f}"
            )

        promoted_at = utcnow().isoformat() if approved else None
        if approved:
            reasons.append("proposal promoted into experimental ranking pool")

        evidence = proposal.get("evidence") if isinstance(proposal.get("evidence"), dict) else {}
        ranking_payload = None
        if approved and strategy_family is not None:
            ranking_payload = {
                "strategy_name": strategy_family,
                "timeframe": str(proposal.get("timeframe") or "1d").strip().lower() or "1d",
                "rank": int(self._coerce_float(proposal.get("rank_hint")) or 99),
                "score": round(score, 4),
                "degradation": round(degradation, 4),
                "symbols_covered": int(self._coerce_float(proposal.get("symbols_covered")) or 0),
                "evidence": {
                    "source": "vibe_trading",
                    "proposal_id": proposal.get("proposal_id"),
                    "source_strategy": proposal.get("source_strategy"),
                    "stable": True,
                    "top_symbols": proposal.get("top_symbols") or evidence.get("top_symbols") or [],
                    "metrics": dict(metrics),
                    "thesis": proposal.get("thesis") or evidence.get("thesis"),
                    "report_url": proposal.get("report_url") or evidence.get("report_url"),
                },
            }

        return {
            "approved": approved,
            "evaluated_at": utcnow().isoformat(),
            "promoted_at": promoted_at,
            "strategy_family": strategy_family,
            "reasons": reasons,
            "ranking_payload": ranking_payload,
        }

    @staticmethod
    def _coerce_float(value: Any) -> float | None:
        if value in (None, ""):
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None
