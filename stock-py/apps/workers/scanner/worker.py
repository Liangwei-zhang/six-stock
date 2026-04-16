from __future__ import annotations

import asyncio
import inspect
import json
import logging
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Sequence

from domains.signals.alert_engine import AlertEngine
from domains.signals.dedupe_policy import SignalDedupePolicy
from domains.signals.live_strategy_engine import LiveStrategyEngine
from infra.observability.runtime_monitoring import run_runtime_monitored

logger = logging.getLogger(__name__)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class ScannerWorker:
    def __init__(
        self,
        *,
        poll_interval_seconds: float = 300,
        bucket_count: int = 32,
        cooldown_minutes: int = 60,
        live_strategy_engine: LiveStrategyEngine | None = None,
        market_snapshot_provider: Any | None = None,
        market_snapshot_enricher: Any | None = None,
        snapshot_bar_limit: int = 60,
        forecast_context_bar_limit: int = 240,
    ) -> None:
        self.poll_interval = max(float(poll_interval_seconds), 1.0)
        self.bucket_count = bucket_count
        self.cooldown_minutes = cooldown_minutes
        self.live_strategy_engine = live_strategy_engine or LiveStrategyEngine()
        self.alert_engine = AlertEngine()
        self.market_snapshot_provider = market_snapshot_provider
        self.market_snapshot_enricher = market_snapshot_enricher
        self.snapshot_bar_limit = max(int(snapshot_bar_limit), 20)
        self.forecast_context_bar_limit = max(
            int(forecast_context_bar_limit),
            self.snapshot_bar_limit,
        )
        self.dedupe_policy = SignalDedupePolicy(cooldown_minutes=cooldown_minutes)
        self._running = False
        self.strategy_ranking_cache_ttl_seconds = 300
        self._strategy_rankings_cache: dict[str, tuple[datetime, list[dict[str, Any]]]] = {}
        self.calibration_snapshot_cache_ttl_seconds = 300
        self._active_calibration_snapshot_cache: tuple[datetime, dict[str, Any] | None] | None = None

    async def run_forever(
        self,
        *,
        bucket_ids: Sequence[int] | None = None,
        initial_delay: float = 5.0,
    ) -> None:
        logger.info("Starting scanner worker")
        await asyncio.sleep(initial_delay)
        self._running = True
        while self._running:
            try:
                await self.run_once(bucket_ids=bucket_ids)
            except Exception:
                logger.exception("Scanner worker cycle failed")
            await asyncio.sleep(self.poll_interval)
        logger.info("Scanner worker stopped")

    async def run_once(self, *, bucket_ids: Sequence[int] | None = None) -> dict[str, int]:
        items = await self.list_scan_buckets()
        grouped: dict[int, list[dict[str, Any]]] = defaultdict(list)
        for item in items:
            bucket_item = self._normalize_bucket_item(item)
            grouped[bucket_item["bucket_id"]].append(bucket_item)

        selected = set(bucket_ids or grouped.keys())
        stats = {
            "buckets": 0,
            "scanned": 0,
            "emitted": 0,
            "suppressed": 0,
            "skipped": 0,
            "errors": 0,
        }
        for bucket_id in sorted(selected):
            bucket_items = grouped.get(bucket_id, [])
            if not bucket_items:
                continue
            result = await self.process_bucket(bucket_id, bucket_items)
            stats["buckets"] += 1
            stats["scanned"] += result["scanned"]
            stats["emitted"] += result["emitted"]
            stats["suppressed"] += result["suppressed"]
            stats["skipped"] += result["skipped"]
            stats["errors"] += result["errors"]
        return stats

    async def process_bucket(
        self,
        bucket_id: int,
        bucket_items: Sequence[dict[str, Any]],
    ) -> dict[str, int]:
        session = await self.open_session()
        run = None
        stats = {"scanned": 0, "emitted": 0, "suppressed": 0, "skipped": 0, "errors": 0}
        try:
            run = await self.create_run(session, bucket_id)
            for item in bucket_items:
                stats["scanned"] += 1
                try:
                    result = await self.process_symbol(
                        session,
                        run_id=self._extract_run_id(run),
                        symbol=item["symbol"],
                        priority=item.get("priority", 0),
                    )
                except Exception as exc:
                    stats["errors"] += 1
                    await self.record_decision(
                        session,
                        run_id=self._extract_run_id(run),
                        symbol=item["symbol"],
                        decision="error",
                        reason=f"{type(exc).__name__}: {exc}",
                        signal_type=None,
                        score=None,
                        suppressed=False,
                        dedupe_key=None,
                        decision_trace=self._build_decision_trace(
                            decision="error",
                            reason=f"{type(exc).__name__}: {exc}",
                            priority=item.get("priority", 0),
                            stage="process_symbol",
                            error=exc,
                        ),
                    )
                    logger.exception("Scanner worker failed processing symbol=%s", item["symbol"])
                    continue

                if result["status"] == "emitted":
                    stats["emitted"] += 1
                elif result["status"] == "suppressed":
                    stats["suppressed"] += 1
                else:
                    stats["skipped"] += 1

            await self.finish_run(
                session,
                run,
                status="completed",
                scanned_count=stats["scanned"],
                emitted_count=stats["emitted"],
                suppressed_count=stats["suppressed"],
                error_message=None,
            )
            await self.commit_session(session)
            return stats
        except Exception as exc:
            if run is not None:
                await self.finish_run(
                    session,
                    run,
                    status="failed",
                    scanned_count=stats["scanned"],
                    emitted_count=stats["emitted"],
                    suppressed_count=stats["suppressed"],
                    error_message=str(exc),
                )
                await self.commit_session(session)
            raise
        finally:
            await self.close_session(session)

    async def process_symbol(
        self,
        session: Any,
        *,
        run_id: int,
        symbol: str,
        priority: int = 0,
    ) -> dict[str, Any]:
        snapshot = await self.load_market_snapshot(symbol, session, priority=priority)
        if not snapshot:
            await self.record_decision(
                session,
                run_id=run_id,
                symbol=symbol,
                decision="skipped",
                reason="market_snapshot_unavailable",
                signal_type=None,
                score=None,
                suppressed=False,
                dedupe_key=None,
                decision_trace=self._build_decision_trace(
                    decision="skipped",
                    reason="market_snapshot_unavailable",
                    priority=priority,
                    snapshot=None,
                    stage="snapshot",
                ),
            )
            return {"status": "skipped"}

        context: dict[str, Any] = {"priority": priority}
        try:
            calibration_snapshot = await self.load_active_calibration_snapshot(session)
        except Exception:
            logger.exception("Scanner worker failed loading active calibration snapshot")
            calibration_snapshot = None
        if calibration_snapshot:
            context["calibration_snapshot"] = calibration_snapshot

        candidate = self.live_strategy_engine.build_signal_candidate(
            symbol,
            snapshot,
            context,
        )
        if candidate is None:
            await self.record_decision(
                session,
                run_id=run_id,
                symbol=symbol,
                decision="skipped",
                reason="candidate_not_generated",
                signal_type=None,
                score=None,
                suppressed=False,
                dedupe_key=None,
                decision_trace=self._build_decision_trace(
                    decision="skipped",
                    reason="candidate_not_generated",
                    priority=priority,
                    snapshot=snapshot,
                    stage="candidate",
                ),
            )
            return {"status": "skipped"}

        candidate_data = self._candidate_to_dict(candidate)
        strategy_window = str(
            candidate_data.get("strategy_window")
            or candidate_data.get("analysis", {}).get("strategy_window")
            or "default"
        )
        market_regime = str(
            candidate_data.get("market_regime")
            or candidate_data.get("analysis", {}).get("market_regime")
            or "unknown"
        )
        dedupe_key = self.dedupe_policy.build_dedupe_key(
            symbol,
            str(candidate_data["type"]),
            strategy_window,
            market_regime,
        )

        alert_decision = (
            candidate_data.get("analysis", {}).get("alert_decision")
            if isinstance(candidate_data.get("analysis"), dict)
            else {}
        )
        runtime_plan = self.alert_engine.build_runtime_plan(alert_decision)
        base_trace = self._build_decision_trace(
            decision=str(runtime_plan.status),
            reason=str(runtime_plan.reason),
            priority=priority,
            snapshot=snapshot,
            candidate=candidate_data,
            alert_decision=alert_decision,
            runtime_plan=runtime_plan,
            dedupe_key=dedupe_key,
        )
        if runtime_plan.suppressed:
            await self.record_decision(
                session,
                run_id=run_id,
                symbol=symbol,
                decision="suppressed",
                reason=runtime_plan.reason,
                signal_type=str(candidate_data["type"]),
                score=self._coerce_int(candidate_data.get("score")),
                suppressed=True,
                dedupe_key=dedupe_key,
                decision_trace=base_trace,
            )
            return {"status": "suppressed", "dedupe_key": dedupe_key}

        duplicate = await self.find_recent_duplicate(
            session,
            symbol=symbol,
            signal_type=str(candidate_data["type"]),
            dedupe_key=dedupe_key,
        )
        if duplicate is not None:
            await self.record_decision(
                session,
                run_id=run_id,
                symbol=symbol,
                decision="suppressed",
                reason="cooldown_active",
                signal_type=str(candidate_data["type"]),
                score=self._coerce_int(candidate_data.get("score")),
                suppressed=True,
                dedupe_key=dedupe_key,
                decision_trace=self._build_decision_trace(
                    decision="suppressed",
                    reason="cooldown_active",
                    priority=priority,
                    snapshot=snapshot,
                    candidate=candidate_data,
                    alert_decision=alert_decision,
                    runtime_plan=runtime_plan,
                    dedupe_key=dedupe_key,
                    cooldown_active=True,
                ),
            )
            return {"status": "suppressed", "dedupe_key": dedupe_key}

        escalation_result = None
        if runtime_plan.should_escalate:
            escalation_result = await self.submit_tradingagents_review(
                session,
                symbol=symbol,
                priority=priority,
                candidate=candidate_data,
                alert_decision=alert_decision,
            )
            if escalation_result:
                analysis = dict(candidate_data.get("analysis") or {})
                analysis["tradingagents_request"] = escalation_result
                candidate_data["analysis"] = analysis

        signal_id = await self.persist_signal(session, candidate_data, dedupe_key=dedupe_key)
        if runtime_plan.should_publish:
            await self.publish_signal_generated(
                session,
                signal_id=signal_id,
                candidate=candidate_data,
                dedupe_key=dedupe_key,
            )
            await self.record_decision(
                session,
                run_id=run_id,
                symbol=symbol,
                decision="emitted",
                reason="signal_generated",
                signal_type=str(candidate_data["type"]),
                score=self._coerce_int(candidate_data.get("score")),
                suppressed=False,
                dedupe_key=dedupe_key,
                decision_trace=self._build_decision_trace(
                    decision="emitted",
                    reason="signal_generated",
                    priority=priority,
                    snapshot=snapshot,
                    candidate=candidate_data,
                    alert_decision=alert_decision,
                    runtime_plan=runtime_plan,
                    dedupe_key=dedupe_key,
                    escalation_result=escalation_result,
                ),
            )
            return {
                "status": "emitted",
                "signal_id": signal_id,
                "dedupe_key": dedupe_key,
                "recipient_count": 0,
            }

        recorded_runtime_plan = (
            self.alert_engine.build_runtime_plan(
                alert_decision,
                escalation_request_id=(
                    str(escalation_result.get("request_id"))
                    if isinstance(escalation_result, dict) and escalation_result.get("request_id")
                    else None
                ),
            )
        )
        await self.record_decision(
            session,
            run_id=run_id,
            symbol=symbol,
            decision="recorded",
            reason=recorded_runtime_plan.reason,
            signal_type=str(candidate_data["type"]),
            score=self._coerce_int(candidate_data.get("score")),
            suppressed=False,
            dedupe_key=dedupe_key,
            decision_trace=self._build_decision_trace(
                decision="recorded",
                reason=recorded_runtime_plan.reason,
                priority=priority,
                snapshot=snapshot,
                candidate=candidate_data,
                alert_decision=alert_decision,
                runtime_plan=recorded_runtime_plan,
                dedupe_key=dedupe_key,
                escalation_result=escalation_result,
            ),
        )
        return {
            "status": "recorded",
            "signal_id": signal_id,
            "dedupe_key": dedupe_key,
            "recipient_count": 0,
        }

    async def submit_tradingagents_review(
        self,
        session: Any,
        *,
        symbol: str,
        priority: int,
        candidate: dict[str, Any],
        alert_decision: dict[str, Any],
    ) -> dict[str, Any] | None:
        try:
            from domains.tradingagents.orchestrator import TradingAgentsOrchestrator
        except Exception:
            logger.exception("Scanner worker failed importing TradingAgents orchestrator")
            return None

        analysis = dict(candidate.get("analysis") or {})
        trigger_context = {
            "source": "scanner.meta_gate",
            "priority": int(priority),
            "decision_level": alert_decision.get("decision_level"),
            "composite_score": alert_decision.get("composite_score"),
            "deferred_reasons": list(alert_decision.get("deferred_reasons") or []),
            "score_components": dict(alert_decision.get("score_components") or {}),
            "signal": {
                "type": candidate.get("type"),
                "score": candidate.get("score"),
                "price": candidate.get("price"),
                "reasons": list(candidate.get("reasons") or []),
                "strategy_window": candidate.get("strategy_window"),
                "market_regime": candidate.get("market_regime"),
            },
            "expert_signals": dict(analysis.get("expert_signals") or {}),
        }
        analysis_date = candidate.get("generated_at") or utcnow()
        if isinstance(analysis_date, str):
            try:
                analysis_date = datetime.fromisoformat(analysis_date.replace("Z", "+00:00"))
            except ValueError:
                analysis_date = utcnow()

        try:
            response = await TradingAgentsOrchestrator(session=session).submit_from_scanner(
                ticker=symbol,
                analysis_date=analysis_date,
                trigger_context=trigger_context,
            )
        except Exception:
            logger.exception("Scanner worker failed submitting TradingAgents escalation for %s", symbol)
            return None

        if hasattr(response, "model_dump"):
            return dict(response.model_dump(mode="json"))
        if isinstance(response, dict):
            return dict(response)
        return {
            "request_id": getattr(response, "request_id", None),
            "job_id": getattr(response, "job_id", None),
            "status": getattr(response, "status", None),
            "message": getattr(response, "message", None),
        }

    async def list_scan_buckets(self) -> list[dict[str, Any]]:
        session = await self.open_session()
        try:
            from domains.signals.active_symbols_service import ActiveSymbolsService

            items = await ActiveSymbolsService(session).list_scan_buckets(self.bucket_count)
            return [self._normalize_bucket_item(item) for item in items]
        finally:
            await self.close_session(session)

    async def open_session(self) -> Any:
        from infra.db.session import get_session_factory

        session_factory = get_session_factory()
        return session_factory()

    async def close_session(self, session: Any) -> None:
        close = getattr(session, "close", None)
        if callable(close):
            result = close()
            if inspect.isawaitable(result):
                await result

    async def commit_session(self, session: Any) -> None:
        commit = getattr(session, "commit", None)
        if callable(commit):
            result = commit()
            if inspect.isawaitable(result):
                await result

    async def create_run(self, session: Any, bucket_id: int) -> Any:
        from domains.signals.repository import ScannerRunRepository

        return await ScannerRunRepository(session).create_run(bucket_id)

    async def finish_run(
        self,
        session: Any,
        run: Any,
        *,
        status: str,
        scanned_count: int,
        emitted_count: int,
        suppressed_count: int,
        error_message: str | None,
    ) -> Any:
        from domains.signals.repository import ScannerRunRepository

        return await ScannerRunRepository(session).finish_run(
            run,
            status=status,
            scanned_count=scanned_count,
            emitted_count=emitted_count,
            suppressed_count=suppressed_count,
            error_message=error_message,
        )

    async def record_decision(
        self,
        session: Any,
        *,
        run_id: int,
        symbol: str,
        decision: str,
        reason: str,
        signal_type: str | None,
        score: int | None,
        suppressed: bool,
        dedupe_key: str | None,
        decision_trace: dict[str, Any] | None = None,
    ) -> Any:
        from domains.signals.repository import ScannerRunRepository
        from infra.events.outbox import OutboxPublisher

        record = await ScannerRunRepository(session).create_decision(
            run_id=run_id,
            symbol=symbol,
            decision=decision,
            reason=reason,
            signal_type=signal_type,
            score=score,
            suppressed=suppressed,
            dedupe_key=dedupe_key,
            decision_trace=decision_trace,
        )
        await OutboxPublisher(session).publish_after_commit(
            topic="scanner.decision.recorded",
            key=str(getattr(record, "id", "")),
            payload={
                "decision_id": getattr(record, "id", None),
                "run_id": run_id,
                "symbol": symbol,
                "decision": decision,
                "reason": reason,
                "signal_type": signal_type,
                "score": score,
                "suppressed": suppressed,
                "dedupe_key": dedupe_key,
                "strategy": self._extract_decision_trace_strategy(decision_trace),
                "decision_trace": decision_trace,
            },
        )
        return record

    async def load_market_snapshot(
        self, symbol: str, session: Any, *, priority: int = 0
    ) -> dict[str, Any] | None:
        if self.market_snapshot_provider is not None:
            result = self.market_snapshot_provider(symbol, session)
            if inspect.isawaitable(result):
                return await result
            return result

        from domains.market_data.repository import OhlcvRepository
        from domains.market_data.scanner_snapshot_service import ScannerSnapshotService

        history_limit = self._resolve_snapshot_history_limit()
        bars = await OhlcvRepository(session).get_recent_bars(
            symbol,
            timeframe="1d",
            limit=history_limit,
        )
        snapshot = ScannerSnapshotService().build_snapshot(symbol, bars, timeframe="1d")
        if snapshot is None:
            return None
        snapshot = self._annotate_snapshot_history(
            snapshot,
            history_limit=history_limit,
            bar_count=len(bars),
        )
        rankings = await self.load_strategy_rankings(
            session,
            timeframe=str(snapshot.get("timeframe") or "1d"),
        )
        if rankings:
            snapshot["strategy_rankings"] = rankings
        if self.market_snapshot_enricher is not None:
            snapshot = await self.enrich_market_snapshot(
                symbol,
                session,
                snapshot=snapshot,
                bars=bars,
                priority=priority,
            )
        return snapshot

    async def enrich_market_snapshot(
        self,
        symbol: str,
        session: Any,
        *,
        snapshot: dict[str, Any],
        bars: list[dict[str, Any]],
        priority: int = 0,
    ) -> dict[str, Any]:
        if self.market_snapshot_enricher is None:
            return snapshot
        result = self.market_snapshot_enricher(symbol, session, dict(snapshot), list(bars), priority)
        if inspect.isawaitable(result):
            result = await result
        return self._merge_snapshot_enrichment(snapshot, result)

    async def load_active_calibration_snapshot(self, session: Any) -> dict[str, Any] | None:
        cached = self._active_calibration_snapshot_cache
        now = utcnow()
        if cached is not None:
            fetched_at, payload = cached
            if (now - fetched_at).total_seconds() < self.calibration_snapshot_cache_ttl_seconds:
                return self._clone_calibration_snapshot(payload)

        from domains.signals.calibration_repository import SignalCalibrationSnapshotRepository

        snapshot = await SignalCalibrationSnapshotRepository(session).get_active_snapshot()
        payload = None
        if isinstance(snapshot, dict):
            payload = {
                "version": snapshot.get("version"),
                "source": snapshot.get("source"),
                "strategy_weights": dict(snapshot.get("strategy_weights") or {}),
                "score_multipliers": dict(snapshot.get("score_multipliers") or {}),
                "atr_multipliers": dict(snapshot.get("atr_multipliers") or {}),
                "expert_signal_weights": dict(snapshot.get("expert_signal_weights") or {}),
                "probability_calibration": dict(snapshot.get("probability_calibration") or {}),
            }
        self._active_calibration_snapshot_cache = (now, payload)
        return self._clone_calibration_snapshot(payload)

    async def load_strategy_rankings(
        self,
        session: Any,
        *,
        timeframe: str,
    ) -> list[dict[str, Any]]:
        normalized_timeframe = str(timeframe or "1d").strip().lower()
        cached = self._strategy_rankings_cache.get(normalized_timeframe)
        now = utcnow()
        if cached is not None:
            fetched_at, payload = cached
            if (now - fetched_at).total_seconds() < self.strategy_ranking_cache_ttl_seconds:
                return payload

        from domains.analytics.backtest.repository import BacktestRepository
        from domains.incubation.strategy_proposal_store import StrategyProposalStore

        rows = await BacktestRepository(session).list_latest_rankings(
            timeframe=normalized_timeframe,
            limit=20,
        )
        payload = [self._strategy_ranking_to_dict(row) for row in rows]
        promoted_rows = await StrategyProposalStore().list_active_promotions(
            timeframe=normalized_timeframe,
            limit=8,
        )
        payload.extend(dict(row) for row in promoted_rows if isinstance(row, dict))
        self._strategy_rankings_cache[normalized_timeframe] = (now, payload)
        return payload

    async def find_recent_duplicate(
        self,
        session: Any,
        *,
        symbol: str,
        signal_type: str,
        dedupe_key: str,
    ) -> Any | None:
        from domains.signals.repository import SignalRepository

        return await SignalRepository(session).find_recent_duplicate(
            symbol=symbol,
            signal_type=signal_type,
            dedupe_key=dedupe_key,
            cooldown_minutes=self.cooldown_minutes,
        )

    async def persist_signal(
        self, session: Any, candidate: dict[str, Any], *, dedupe_key: str
    ) -> int:
        from domains.signals.repository import SignalRepository

        analysis = dict(candidate.get("analysis") or {})
        strategy_window = str(
            candidate.get("strategy_window") or analysis.get("strategy_window") or "default"
        )
        market_regime = str(
            candidate.get("market_regime") or analysis.get("market_regime") or "unknown"
        )
        signal = await SignalRepository(session).create_signal(
            {
                "symbol": candidate["symbol"],
                "signal_type": candidate["type"],
                "status": "pending",
                "entry_price": candidate["price"],
                "stop_loss": candidate.get("stop_loss"),
                "take_profit_1": candidate.get("take_profit_1"),
                "take_profit_2": candidate.get("take_profit_2"),
                "take_profit_3": candidate.get("take_profit_3"),
                "probability": candidate.get("probability") or analysis.get("probability") or 0,
                "confidence": candidate.get("confidence") or candidate.get("score") or 0,
                "risk_reward_ratio": candidate.get("risk_reward_ratio")
                or analysis.get("risk_reward_ratio"),
                "sfp_validated": bool(analysis.get("sfp_validated", False)),
                "chooch_validated": bool(analysis.get("chooch_validated", False)),
                "fvg_validated": bool(analysis.get("fvg_validated", False)),
                "validation_status": str(analysis.get("validation_status", "validated")),
                "atr_value": analysis.get("atr_value"),
                "atr_multiplier": analysis.get("atr_multiplier", 2.0),
                "reasoning": self._join_reasons(candidate.get("reasons") or []),
                "analysis": analysis,
                "source": "scanner.worker",
                "strategy_window": strategy_window,
                "market_regime": market_regime,
                "dedupe_key": dedupe_key,
                "generated_at": candidate.get("generated_at") or utcnow(),
            }
        )
        return int(getattr(signal, "id"))

    async def resolve_recipients(self, session: Any, *, symbol: str, score: float) -> list[int]:
        from domains.signals.audience_service import SignalAudienceResolver

        return await SignalAudienceResolver(session).resolve_recipient_ids(symbol, score)

    async def publish_signal_generated(
        self,
        session: Any,
        *,
        signal_id: int,
        candidate: dict[str, Any],
        dedupe_key: str,
    ) -> None:
        from infra.events.outbox import OutboxPublisher

        analysis = dict(candidate.get("analysis") or {})
        strategy_window = str(
            candidate.get("strategy_window") or analysis.get("strategy_window") or "default"
        )
        market_regime = str(
            candidate.get("market_regime") or analysis.get("market_regime") or "unknown"
        )
        publisher = OutboxPublisher(session)
        await publisher.publish_after_commit(
            topic="signal.generated",
            key=str(signal_id),
            payload={
                "signal_id": str(signal_id),
                "symbol": candidate["symbol"],
                "signal_type": candidate["type"],
                "price": candidate["price"],
                "score": candidate.get("score"),
                "reasons": candidate.get("reasons") or [],
                "analysis": analysis,
                "source": "scanner.worker",
                "user_ids": [],
                "strategy_window": strategy_window,
                "market_regime": market_regime,
                "dedupe_key": dedupe_key,
            },
        )
        await publisher.publish_after_commit(
            topic="ops.audit.logged",
            key=str(signal_id),
            payload={
                "entity": "signal",
                "entity_id": signal_id,
                "action": "scanner.generated",
                "source": "scanner.worker",
                "symbol": candidate["symbol"],
                "signal_type": candidate["type"],
            },
        )

    def stop(self) -> None:
        self._running = False

    @staticmethod
    def _candidate_to_dict(candidate: Any) -> dict[str, Any]:
        if hasattr(candidate, "model_dump"):
            return dict(candidate.model_dump())
        if isinstance(candidate, dict):
            return dict(candidate)
        raise TypeError("Unsupported candidate type")

    @staticmethod
    def _clone_calibration_snapshot(payload: dict[str, Any] | None) -> dict[str, Any] | None:
        if not isinstance(payload, dict):
            return None
        return {
            "version": payload.get("version"),
            "source": payload.get("source"),
            "strategy_weights": dict(payload.get("strategy_weights") or {}),
            "score_multipliers": dict(payload.get("score_multipliers") or {}),
            "atr_multipliers": dict(payload.get("atr_multipliers") or {}),
            "expert_signal_weights": dict(payload.get("expert_signal_weights") or {}),
            "probability_calibration": dict(payload.get("probability_calibration") or {}),
        }

    def _resolve_snapshot_history_limit(self) -> int:
        if self.market_snapshot_enricher is None:
            return self.snapshot_bar_limit
        return max(self.snapshot_bar_limit, self.forecast_context_bar_limit)

    def _annotate_snapshot_history(
        self,
        snapshot: dict[str, Any],
        *,
        history_limit: int,
        bar_count: int,
    ) -> dict[str, Any]:
        enriched = dict(snapshot)
        analysis = dict(enriched.get("analysis") or {})
        analysis.setdefault("history_bar_count", int(bar_count))
        analysis.setdefault("history_bar_limit", int(history_limit))
        if self.market_snapshot_enricher is not None:
            analysis.setdefault("forecast_context_bar_limit", int(self.forecast_context_bar_limit))
        enriched["analysis"] = analysis
        return enriched

    @classmethod
    def _build_decision_trace(
        cls,
        *,
        decision: str,
        reason: str,
        priority: int | None = None,
        snapshot: dict[str, Any] | None = None,
        candidate: dict[str, Any] | None = None,
        alert_decision: dict[str, Any] | None = None,
        runtime_plan: Any | None = None,
        dedupe_key: str | None = None,
        cooldown_active: bool | None = None,
        escalation_result: dict[str, Any] | None = None,
        stage: str | None = None,
        error: Exception | None = None,
    ) -> dict[str, Any]:
        trace: dict[str, Any] = {
            "version": 1,
            "decision": str(decision).strip().lower(),
            "reason": str(reason).strip(),
        }
        if priority is not None:
            trace["priority"] = int(priority)
        if stage:
            trace["stage"] = str(stage).strip()

        snapshot_trace = cls._build_snapshot_trace(snapshot)
        if snapshot_trace:
            trace["snapshot"] = snapshot_trace

        signal_trace = cls._build_signal_trace(candidate)
        if signal_trace:
            trace["signal"] = signal_trace

        selection_trace = cls._build_selection_trace(candidate)
        if selection_trace:
            trace["selection"] = selection_trace

        meta_gate_trace = cls._build_meta_gate_trace(alert_decision)
        if meta_gate_trace:
            trace["meta_gate"] = meta_gate_trace

        runtime_trace = cls._build_runtime_trace(runtime_plan)
        if runtime_trace:
            trace["runtime"] = runtime_trace

        dedupe_trace = cls._build_dedupe_trace(
            dedupe_key=dedupe_key,
            cooldown_active=cooldown_active,
        )
        if dedupe_trace:
            trace["dedupe"] = dedupe_trace

        escalation_trace = cls._build_escalation_trace(escalation_result)
        if escalation_trace:
            trace["escalation"] = escalation_trace

        if error is not None:
            trace["error"] = {
                "type": type(error).__name__,
                "message": str(error),
            }

        return cls._compact_trace(trace)

    @classmethod
    def _merge_snapshot_enrichment(
        cls,
        snapshot: dict[str, Any],
        enrichment: dict[str, Any] | None,
    ) -> dict[str, Any]:
        if enrichment is None:
            return snapshot
        if not isinstance(enrichment, dict):
            raise TypeError("market_snapshot_enricher must return a dict or None")

        merged = dict(snapshot)
        analysis = dict(merged.get("analysis") or {})
        enrichment_analysis = enrichment.get("analysis")
        if enrichment_analysis is not None:
            if not isinstance(enrichment_analysis, dict):
                raise TypeError("market_snapshot_enricher analysis payload must be a dict")
            analysis.update(enrichment_analysis)

        model_forecast = enrichment.get("model_forecast")
        if model_forecast is not None:
            if not isinstance(model_forecast, dict):
                raise TypeError("model_forecast enrichment must be a dict")
            normalized_model_forecast = cls._normalize_model_forecast(model_forecast)
            analysis["model_forecast"] = normalized_model_forecast
            expert_signals = cls._normalize_expert_signals(analysis.get("expert_signals"))
            expert_signals["model_forecast"] = normalized_model_forecast
            analysis["expert_signals"] = expert_signals

        expert_signals_payload = enrichment.get("expert_signals")
        if expert_signals_payload is not None:
            if not isinstance(expert_signals_payload, dict):
                raise TypeError("expert_signals enrichment must be a dict")
            expert_signals = cls._normalize_expert_signals(analysis.get("expert_signals"))
            analysis["expert_signals"] = cls._merge_expert_signals(
                expert_signals,
                expert_signals_payload,
            )
            if (
                "model_forecast" in analysis["expert_signals"]
                and "model_forecast" not in analysis
            ):
                analysis["model_forecast"] = dict(analysis["expert_signals"]["model_forecast"])

        for field_name in (
            "direction",
            "price",
            "last_price",
            "current_price",
            "confidence",
            "probability",
            "risk_reward_ratio",
            "stop_loss",
            "take_profit_1",
            "take_profit_2",
            "take_profit_3",
            "score",
            "market_regime",
            "market_regime_detail",
            "strategy_window",
            "timeframe",
        ):
            value = enrichment.get(field_name)
            if value not in (None, ""):
                merged[field_name] = value

        if "reasons" in enrichment:
            merged["reasons"] = cls._merge_reason_lists(
                merged.get("reasons"),
                enrichment.get("reasons"),
            )

        merged["analysis"] = analysis
        return merged

    @classmethod
    def _build_snapshot_trace(cls, snapshot: dict[str, Any] | None) -> dict[str, Any] | None:
        if not isinstance(snapshot, dict):
            return {"available": False}

        analysis = snapshot.get("analysis") if isinstance(snapshot.get("analysis"), dict) else {}
        payload = {
            "available": True,
            "timeframe": snapshot.get("timeframe") or snapshot.get("strategy_window"),
            "direction": snapshot.get("direction"),
            "price": cls._coerce_float(
                snapshot.get("price")
                or snapshot.get("entry_price")
                or snapshot.get("last_price")
                or snapshot.get("current_price")
                or snapshot.get("close")
            ),
            "market_regime": snapshot.get("market_regime") or analysis.get("market_regime"),
            "market_regime_detail": snapshot.get("market_regime_detail")
            or analysis.get("market_regime_detail"),
            "history_bar_count": cls._coerce_int(analysis.get("history_bar_count")),
            "forecast_context_bar_limit": cls._coerce_int(
                analysis.get("forecast_context_bar_limit")
            ),
        }
        return cls._compact_trace(payload)

    @classmethod
    def _build_signal_trace(cls, candidate: dict[str, Any] | None) -> dict[str, Any] | None:
        if not isinstance(candidate, dict):
            return None
        analysis = candidate.get("analysis") if isinstance(candidate.get("analysis"), dict) else {}
        return cls._compact_trace(
            {
                "symbol": candidate.get("symbol"),
                "type": candidate.get("type"),
                "score": cls._coerce_float(candidate.get("score")),
                "price": cls._coerce_float(candidate.get("price")),
                "confidence": cls._coerce_float(
                    candidate.get("confidence", analysis.get("confidence"))
                ),
                "probability": cls._coerce_float(
                    candidate.get("probability", analysis.get("probability"))
                ),
                "risk_reward_ratio": cls._coerce_float(
                    candidate.get("risk_reward_ratio", analysis.get("risk_reward_ratio"))
                ),
                "reasons": cls._normalize_string_list(candidate.get("reasons")),
            }
        )

    @classmethod
    def _build_selection_trace(cls, candidate: dict[str, Any] | None) -> dict[str, Any] | None:
        if not isinstance(candidate, dict):
            return None
        analysis = candidate.get("analysis") if isinstance(candidate.get("analysis"), dict) else {}
        selection = (
            analysis.get("strategy_selection")
            if isinstance(analysis.get("strategy_selection"), dict)
            else {}
        )
        return cls._compact_trace(
            {
                "strategy": selection.get("strategy") or analysis.get("strategy"),
                "source": selection.get("source"),
                "source_strategy": selection.get("source_strategy"),
                "rank": cls._coerce_int(selection.get("rank")),
                "ranking_score": cls._coerce_float(selection.get("ranking_score")),
                "combined_score": cls._coerce_float(selection.get("combined_score")),
                "signal_fit_score": cls._coerce_float(selection.get("signal_fit_score")),
                "regime_bias": cls._coerce_float(selection.get("regime_bias")),
                "degradation_penalty": cls._coerce_float(selection.get("degradation_penalty")),
                "market_regime": candidate.get("market_regime") or analysis.get("market_regime"),
                "market_regime_detail": selection.get("market_regime_detail")
                or analysis.get("market_regime_detail"),
                "strategy_window": candidate.get("strategy_window")
                or analysis.get("strategy_window"),
                "stable": selection.get("stable"),
                "calibration_version": selection.get("calibration_version")
                or analysis.get("calibration_version"),
                "strategy_weight": cls._coerce_float(selection.get("strategy_weight")),
            }
        )

    @classmethod
    def _build_meta_gate_trace(cls, alert_decision: dict[str, Any] | None) -> dict[str, Any] | None:
        if not isinstance(alert_decision, dict):
            return None
        return cls._compact_trace(
            {
                "decision_level": alert_decision.get("decision_level"),
                "persist_allowed": alert_decision.get("persist_allowed"),
                "publish_allowed": alert_decision.get("publish_allowed"),
                "escalate_allowed": alert_decision.get("escalate_allowed"),
                "suppressed_reasons": cls._normalize_string_list(
                    alert_decision.get("suppressed_reasons")
                ),
                "deferred_reasons": cls._normalize_string_list(
                    alert_decision.get("deferred_reasons")
                ),
                "current_signal_score": cls._coerce_float(alert_decision.get("current_signal_score")),
                "ranking_score": cls._coerce_float(alert_decision.get("ranking_score")),
                "combined_score": cls._coerce_float(alert_decision.get("combined_score")),
                "signal_fit_score": cls._coerce_float(alert_decision.get("signal_fit_score")),
                "regime_bias": cls._coerce_float(alert_decision.get("regime_bias")),
                "degradation_penalty": cls._coerce_float(alert_decision.get("degradation_penalty")),
                "composite_score": cls._coerce_float(alert_decision.get("composite_score")),
                "calibrated_prob": cls._coerce_float(alert_decision.get("calibrated_prob")),
                "disagreement_score": cls._coerce_float(alert_decision.get("disagreement_score")),
                "available_sources": list(alert_decision.get("available_sources") or []),
                "source_availability": dict(alert_decision.get("source_availability") or {}),
                "direction_votes": dict(alert_decision.get("direction_votes") or {}),
                "weights_used": dict(alert_decision.get("weights_used") or {}),
                "score_components": dict(alert_decision.get("score_components") or {}),
            }
        )

    @classmethod
    def _build_runtime_trace(cls, runtime_plan: Any | None) -> dict[str, Any] | None:
        if runtime_plan is None:
            return None
        return cls._compact_trace(
            {
                "status": getattr(runtime_plan, "status", None),
                "reason": getattr(runtime_plan, "reason", None),
                "decision_level": getattr(runtime_plan, "decision_level", None),
                "suppressed": getattr(runtime_plan, "suppressed", None),
                "should_publish": getattr(runtime_plan, "should_publish", None),
                "should_escalate": getattr(runtime_plan, "should_escalate", None),
                "persist_allowed": getattr(runtime_plan, "persist_allowed", None),
                "publish_allowed": getattr(runtime_plan, "publish_allowed", None),
                "escalate_allowed": getattr(runtime_plan, "escalate_allowed", None),
                "suppressed_reasons": cls._normalize_string_list(
                    getattr(runtime_plan, "suppressed_reasons", None)
                ),
                "deferred_reasons": cls._normalize_string_list(
                    getattr(runtime_plan, "deferred_reasons", None)
                ),
            }
        )

    @classmethod
    def _build_dedupe_trace(
        cls,
        *,
        dedupe_key: str | None,
        cooldown_active: bool | None,
    ) -> dict[str, Any] | None:
        return cls._compact_trace(
            {
                "dedupe_key": dedupe_key,
                "cooldown_active": cooldown_active,
            }
        )

    @classmethod
    def _build_escalation_trace(
        cls,
        escalation_result: dict[str, Any] | None,
    ) -> dict[str, Any] | None:
        if not isinstance(escalation_result, dict):
            return None
        return cls._compact_trace(
            {
                "request_id": escalation_result.get("request_id"),
                "job_id": escalation_result.get("job_id"),
                "status": escalation_result.get("status"),
                "message": escalation_result.get("message"),
                "decision_level": escalation_result.get("decision_level"),
                "priority": cls._coerce_int(escalation_result.get("priority")),
            }
        )

    @classmethod
    def _extract_decision_trace_strategy(cls, decision_trace: dict[str, Any] | None) -> str | None:
        if not isinstance(decision_trace, dict):
            return None
        selection = (
            decision_trace.get("selection")
            if isinstance(decision_trace.get("selection"), dict)
            else {}
        )
        strategy = selection.get("strategy")
        if strategy in (None, ""):
            return None
        return str(strategy).strip()

    @classmethod
    def _normalize_model_forecast(cls, payload: dict[str, Any]) -> dict[str, Any]:
        normalized: dict[str, Any] = {}
        consumed = {
            "source",
            "model_name",
            "model_version",
            "timeframe",
            "mode",
            "direction",
            "confidence",
            "probability",
            "predicted_return_pct",
            "target_price",
            "expected_volatility",
            "risk_reward_ratio",
            "horizon_bars",
            "context_bars",
            "sample_count",
            "generated_at",
            "notes",
        }

        for key in ("source", "model_name", "model_version", "timeframe", "mode"):
            value = payload.get(key)
            if value not in (None, ""):
                normalized[key] = str(value).strip()

        direction = cls._normalize_forecast_direction(payload.get("direction"))
        if direction is not None:
            normalized["direction"] = direction

        for key in (
            "confidence",
            "probability",
            "predicted_return_pct",
            "target_price",
            "expected_volatility",
            "risk_reward_ratio",
        ):
            numeric = cls._coerce_float(payload.get(key))
            if numeric is None:
                continue
            if key == "predicted_return_pct" and -1.0 <= numeric <= 1.0:
                numeric *= 100.0
            normalized[key] = round(float(numeric), 6)

        for key in ("horizon_bars", "context_bars", "sample_count"):
            integer = cls._coerce_int(payload.get(key))
            if integer is not None:
                normalized[key] = integer

        generated_at = payload.get("generated_at")
        if hasattr(generated_at, "isoformat"):
            normalized["generated_at"] = generated_at.isoformat()
        elif isinstance(generated_at, str) and generated_at.strip():
            normalized["generated_at"] = generated_at.strip()

        notes = payload.get("notes")
        if isinstance(notes, list):
            normalized["notes"] = [
                str(note).strip() for note in notes if str(note).strip()
            ]

        for key, value in payload.items():
            key_text = str(key).strip()
            if not key_text or key_text in consumed or value in (None, "", [], {}):
                continue
            if isinstance(value, (bool, int, float, str)):
                normalized[key_text] = value
        return normalized

    @classmethod
    def _normalize_expert_signals(cls, payload: Any) -> dict[str, Any]:
        if not isinstance(payload, dict):
            return {}
        normalized: dict[str, Any] = {}
        model_forecast = payload.get("model_forecast")
        if isinstance(model_forecast, dict):
            normalized["model_forecast"] = cls._normalize_model_forecast(model_forecast)
        for key, value in payload.items():
            key_text = str(key).strip()
            if not key_text or key_text == "model_forecast" or value in (None, "", [], {}):
                continue
            if isinstance(value, dict):
                normalized[key_text] = dict(value)
            elif isinstance(value, list):
                normalized[key_text] = list(value)
            elif isinstance(value, (bool, int, float, str)):
                normalized[key_text] = value
        return normalized

    @classmethod
    def _merge_expert_signals(
        cls,
        existing: dict[str, Any],
        additions: dict[str, Any],
    ) -> dict[str, Any]:
        merged = cls._normalize_expert_signals(existing)
        incoming = cls._normalize_expert_signals(additions)
        for key, value in incoming.items():
            if key == "model_forecast" and isinstance(value, dict):
                merged["model_forecast"] = cls._normalize_model_forecast(value)
                continue
            merged[key] = value
        return merged

    @staticmethod
    def _normalize_bucket_item(item: Any) -> dict[str, Any]:
        if hasattr(item, "model_dump"):
            data = item.model_dump()
        elif isinstance(item, dict):
            data = dict(item)
        else:
            data = {
                "bucket_id": int(getattr(item, "bucket_id")),
                "symbol": str(getattr(item, "symbol")),
                "priority": int(getattr(item, "priority", 0)),
            }
        return {
            "bucket_id": int(data["bucket_id"]),
            "symbol": str(data["symbol"]).upper(),
            "priority": int(data.get("priority", 0)),
        }

    @classmethod
    def _compact_trace(cls, payload: dict[str, Any]) -> dict[str, Any] | None:
        compacted: dict[str, Any] = {}
        for key, value in payload.items():
            normalized = cls._compact_trace_value(value)
            if normalized is None:
                continue
            compacted[str(key)] = normalized
        return compacted or None

    @classmethod
    def _compact_trace_value(cls, value: Any) -> Any:
        if value is None:
            return None
        if isinstance(value, dict):
            return cls._compact_trace(value)
        if isinstance(value, list):
            items = [cls._compact_trace_value(item) for item in value]
            filtered = [item for item in items if item is not None]
            return filtered or None
        if isinstance(value, str):
            text = value.strip()
            return text or None
        return value

    @staticmethod
    def _normalize_string_list(value: Any) -> list[str]:
        if isinstance(value, str):
            values = [value]
        elif isinstance(value, (list, tuple, set)):
            values = list(value)
        else:
            return []
        normalized: list[str] = []
        for item in values:
            text = str(item).strip()
            if text:
                normalized.append(text)
        return normalized

    @staticmethod
    def _strategy_ranking_to_dict(row: Any) -> dict[str, Any]:
        if isinstance(row, dict):
            data = dict(row)
        else:
            data = {
                "strategy_name": getattr(row, "strategy_name", None),
                "timeframe": getattr(row, "timeframe", None),
                "rank": getattr(row, "rank", None),
                "score": getattr(row, "score", None),
                "degradation": getattr(row, "degradation", None),
                "symbols_covered": getattr(row, "symbols_covered", None),
                "evidence": getattr(row, "evidence", None),
                "as_of_date": getattr(row, "as_of_date", None),
            }

        evidence = data.get("evidence")
        if isinstance(evidence, str):
            try:
                evidence = json.loads(evidence)
            except json.JSONDecodeError:
                evidence = {}
        if not isinstance(evidence, dict):
            evidence = {}

        as_of_date = data.get("as_of_date")
        if hasattr(as_of_date, "isoformat"):
            as_of_date = as_of_date.isoformat()

        return {
            "strategy_name": str(data.get("strategy_name") or "").strip(),
            "timeframe": str(data.get("timeframe") or "1d").strip().lower(),
            "rank": int(data.get("rank") or 0),
            "score": float(data.get("score") or 0.0),
            "degradation": float(data.get("degradation") or 0.0),
            "symbols_covered": int(data.get("symbols_covered") or 0),
            "evidence": evidence,
            "as_of_date": as_of_date,
        }

    @staticmethod
    def _join_reasons(reasons: list[str]) -> str | None:
        items = [str(reason).strip() for reason in reasons if str(reason).strip()]
        return "; ".join(items) if items else None

    @staticmethod
    def _should_escalate_to_tradingagents(alert_decision: Any) -> bool:
        if not isinstance(alert_decision, dict):
            return False
        return bool(alert_decision.get("escalate_allowed")) and str(
            alert_decision.get("decision_level") or ""
        ).strip().upper() == "L4"

    @staticmethod
    def _merge_reason_lists(existing: Any, additions: Any) -> list[str]:
        merged: list[str] = []
        for value in (existing, additions):
            if isinstance(value, str):
                candidates = [value]
            elif isinstance(value, (list, tuple, set)):
                candidates = list(value)
            else:
                candidates = []
            for item in candidates:
                text = str(item).strip()
                if text and text not in merged:
                    merged.append(text)
        return merged

    @staticmethod
    def _extract_run_id(run: Any) -> int:
        return int(getattr(run, "id", run))

    @staticmethod
    def _coerce_int(value: Any) -> int | None:
        if value in (None, ""):
            return None
        try:
            return int(float(value))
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
    def _normalize_forecast_direction(value: Any) -> str | None:
        normalized = str(value or "").strip().lower().replace("-", "_")
        if normalized in {"buy", "split_buy", "up", "bullish", "long"}:
            return "buy"
        if normalized in {"sell", "split_sell", "down", "bearish", "short"}:
            return "sell"
        return None


def build_default_scanner_worker() -> ScannerWorker:
    from domains.signals.composite_market_snapshot_enricher import (
        CompositeMarketSnapshotEnricher,
    )
    from domains.signals.factor_snapshot_lookup_enricher import (
        FactorSnapshotLookupEnricher,
    )
    from domains.signals.fingpt_signal_enricher import FinGPTSignalEnricher
    from domains.signals.kronos_signal_enricher import KronosSignalEnricher
    from domains.signals.sequence_projection_snapshot_enricher import (
        SequenceProjectionSnapshotEnricher,
    )
    from domains.signals.stored_factor_snapshot_enricher import (
        StoredFactorSnapshotEnricher,
    )
    from infra.core.config import get_settings

    settings = get_settings()
    enrichers: list[Any] = [
        StoredFactorSnapshotEnricher(),
        FactorSnapshotLookupEnricher(),
    ]
    forecast_context_bar_limit = settings.scanner_forecast_context_bar_limit
    if settings.scanner_projection_forecast_enabled:
        enrichers.append(
            SequenceProjectionSnapshotEnricher(
            lookback_bars=settings.scanner_projection_lookback_bars,
            horizon_bars=settings.scanner_projection_horizon_bars,
            min_history_bars=settings.scanner_projection_min_history_bars,
            )
        )
        forecast_context_bar_limit = max(
            forecast_context_bar_limit,
            settings.scanner_projection_lookback_bars,
        )
    if settings.scanner_kronos_enabled and settings.scanner_kronos_base_url:
        enrichers.append(
            KronosSignalEnricher(
                base_url=settings.scanner_kronos_base_url,
                secret=settings.internal_sidecar_secret,
                timeout_seconds=settings.scanner_kronos_timeout_seconds,
                min_history_bars=settings.scanner_kronos_min_history_bars,
            )
        )
        forecast_context_bar_limit = max(
            forecast_context_bar_limit,
            settings.scanner_kronos_min_history_bars,
        )
    if settings.scanner_fingpt_enabled and settings.scanner_fingpt_base_url:
        enrichers.append(
            FinGPTSignalEnricher(
                base_url=settings.scanner_fingpt_base_url,
                secret=settings.internal_sidecar_secret,
                timeout_seconds=settings.scanner_fingpt_timeout_seconds,
            )
        )
    market_snapshot_enricher = (
        CompositeMarketSnapshotEnricher(enrichers) if enrichers else None
    )

    return ScannerWorker(
        poll_interval_seconds=settings.scanner_poll_interval_seconds,
        snapshot_bar_limit=settings.scanner_snapshot_bar_limit,
        forecast_context_bar_limit=forecast_context_bar_limit,
        market_snapshot_enricher=market_snapshot_enricher,
    )


async def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    )
    result = await run_runtime_monitored(
        "scanner",
        "worker",
        build_default_scanner_worker().run_once,
        metadata={"mode": "batch"},
        final_status="completed",
    )
    logger.info("Scanner cycle finished: %s", result)


if __name__ == "__main__":
    asyncio.run(main())
