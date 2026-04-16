import unittest
from types import SimpleNamespace

from apps.workers.scanner.worker import ScannerWorker
from domains.signals.sequence_projection_snapshot_enricher import SequenceProjectionSnapshotEnricher


class StubScannerWorker(ScannerWorker):
    def __init__(self) -> None:
        super().__init__(bucket_count=8, cooldown_minutes=30)
        self.snapshots = {}
        self.calibration_snapshot = None
        self.duplicate = None
        self.persisted = []
        self.events = []
        self.decisions = []
        self.escalations = []

    async def load_market_snapshot(self, symbol, session, *, priority=0):
        del session, priority
        return self.snapshots.get(symbol)

    async def load_active_calibration_snapshot(self, session):
        del session
        return self.calibration_snapshot

    async def find_recent_duplicate(self, session, *, symbol, signal_type, dedupe_key):
        del session, symbol, signal_type, dedupe_key
        return self.duplicate

    async def persist_signal(self, session, candidate, *, dedupe_key):
        del session, dedupe_key
        self.persisted.append(candidate)
        return 101

    async def publish_signal_generated(
        self, session, *, signal_id, candidate, dedupe_key
    ):
        del session
        self.events.append(
            {
                "signal_id": signal_id,
                "symbol": candidate["symbol"],
                "dedupe_key": dedupe_key,
            }
        )

    async def record_decision(
        self,
        session,
        *,
        run_id,
        symbol,
        decision,
        reason,
        signal_type,
        score,
        suppressed,
        dedupe_key,
        decision_trace=None,
    ):
        del session
        self.decisions.append(
            {
                "run_id": run_id,
                "symbol": symbol,
                "decision": decision,
                "reason": reason,
                "signal_type": signal_type,
                "score": score,
                "suppressed": suppressed,
                "dedupe_key": dedupe_key,
                "decision_trace": decision_trace,
            }
        )

    async def submit_tradingagents_review(
        self,
        session,
        *,
        symbol,
        priority,
        candidate,
        alert_decision,
    ):
        del session
        request = {
            "request_id": f"TA-{symbol}-001",
            "status": "submitted",
            "priority": priority,
            "decision_level": alert_decision.get("decision_level"),
            "signal_type": candidate.get("type"),
        }
        self.escalations.append(request)
        return request


class ScannerWorkerTest(unittest.IsolatedAsyncioTestCase):
    async def test_process_symbol_emits_signal_and_records_decision(self) -> None:
        worker = StubScannerWorker()
        worker.snapshots["AAPL"] = {
            "direction": "buy",
            "price": 182.4,
            "confidence": 82,
            "probability": 0.76,
            "momentum_score": 0.79,
            "analysis": {"volume_confirmed": True, "trend_confirmed": True},
            "reasons": ["Momentum expansion"],
        }

        result = await worker.process_symbol(object(), run_id=11, symbol="AAPL", priority=3)

        self.assertEqual(result["status"], "emitted")
        self.assertEqual(len(worker.persisted), 1)
        self.assertEqual(len(worker.events), 1)
        self.assertEqual(result["recipient_count"], 0)
        self.assertEqual(worker.decisions[-1]["decision"], "emitted")
        self.assertEqual(
            worker.decisions[-1]["decision_trace"]["meta_gate"]["decision_level"],
            "L2",
        )
        self.assertEqual(
            worker.decisions[-1]["decision_trace"]["selection"]["strategy"],
            "trend_continuation",
        )

    async def test_process_symbol_records_suppression_without_emitting(self) -> None:
        worker = StubScannerWorker()
        worker.snapshots["MSFT"] = {
            "direction": "sell",
            "price": 401.2,
            "confidence": 71,
            "probability": 0.68,
            "reasons": ["Failed breakout"],
        }
        worker.duplicate = object()

        result = await worker.process_symbol(object(), run_id=12, symbol="MSFT")

        self.assertEqual(result["status"], "suppressed")
        self.assertEqual(worker.persisted, [])
        self.assertEqual(worker.events, [])
        self.assertEqual(worker.decisions[-1]["decision"], "suppressed")
        self.assertTrue(worker.decisions[-1]["suppressed"])
        self.assertTrue(worker.decisions[-1]["decision_trace"]["dedupe"]["cooldown_active"])

    async def test_process_symbol_persists_without_publishing_when_alert_is_record_only(self) -> None:
        worker = StubScannerWorker()
        worker.snapshots["AMD"] = {"direction": "buy", "price": 101.5}
        worker.live_strategy_engine = SimpleNamespace(
            build_signal_candidate=lambda *_args, **_kwargs: {
                "symbol": "AMD",
                "type": "buy",
                "score": 58,
                "price": 101.5,
                "reasons": ["Early continuation setup"],
                "analysis": {
                    "alert_decision": {
                        "decision_level": "L3",
                        "persist_allowed": True,
                        "publish_allowed": False,
                        "escalate_allowed": False,
                        "suppressed_reasons": [],
                        "deferred_reasons": ["combined-score-below-publish-threshold"],
                    }
                },
            }
        )

        result = await worker.process_symbol(object(), run_id=16, symbol="AMD")

        self.assertEqual(result["status"], "recorded")
        self.assertEqual(len(worker.persisted), 1)
        self.assertEqual(worker.events, [])
        self.assertEqual(worker.decisions[-1]["decision"], "recorded")
        self.assertEqual(
            worker.decisions[-1]["reason"],
            "combined-score-below-publish-threshold",
        )
        self.assertEqual(
            worker.decisions[-1]["decision_trace"]["meta_gate"]["decision_level"],
            "L3",
        )
        self.assertFalse(
            worker.decisions[-1]["decision_trace"]["runtime"]["should_publish"]
        )

    async def test_process_symbol_escalates_l4_candidates_to_tradingagents(self) -> None:
        worker = StubScannerWorker()
        worker.snapshots["NFLX"] = {"direction": "buy", "price": 622.1}
        worker.live_strategy_engine = SimpleNamespace(
            build_signal_candidate=lambda *_args, **_kwargs: {
                "symbol": "NFLX",
                "type": "buy",
                "score": 64,
                "price": 622.1,
                "reasons": ["Conflicting experts require review"],
                "analysis": {
                    "expert_signals": {
                        "kronos_signal": {"direction": "buy"},
                        "fingpt_signal": {"direction": "sell"},
                    },
                    "alert_decision": {
                        "decision_level": "L4",
                        "persist_allowed": True,
                        "publish_allowed": False,
                        "escalate_allowed": True,
                        "suppressed_reasons": [],
                        "deferred_reasons": ["strategy-degradation-detected"],
                        "composite_score": 17.5,
                        "score_components": {"combined_score": 17.5},
                    },
                },
            }
        )

        result = await worker.process_symbol(object(), run_id=17, symbol="NFLX", priority=5)

        self.assertEqual(result["status"], "recorded")
        self.assertEqual(len(worker.persisted), 1)
        self.assertEqual(worker.escalations[0]["request_id"], "TA-NFLX-001")
        self.assertEqual(
            worker.persisted[0]["analysis"]["tradingagents_request"]["request_id"],
            "TA-NFLX-001",
        )
        self.assertIn("tradingagents_escalated:TA-NFLX-001", worker.decisions[-1]["reason"])
        self.assertEqual(
            worker.decisions[-1]["decision_trace"]["escalation"]["request_id"],
            "TA-NFLX-001",
        )

    async def test_process_symbol_suppresses_candidates_rejected_by_strategy_engine(self) -> None:
        worker = StubScannerWorker()
        worker.snapshots["TSLA"] = {
            "direction": "buy",
            "price": 250.0,
            "timeframe": "1d",
            "market_regime": "trend",
            "confidence": 40,
            "probability": 0.4,
            "analysis": {"setup_quality": 45},
            "strategy_rankings": [
                {
                    "strategy_name": "mean_reversion",
                    "rank": 1,
                    "score": 4.0,
                    "degradation": 14.0,
                    "symbols_covered": 12,
                    "evidence": {"stable": False, "best_window_days": 30, "windows": {"30": {}}},
                }
            ],
        }

        result = await worker.process_symbol(object(), run_id=14, symbol="TSLA")

        self.assertEqual(result["status"], "suppressed")
        self.assertEqual(worker.persisted, [])
        self.assertEqual(worker.events, [])
        self.assertIn("signal-confidence-weak", worker.decisions[-1]["reason"])
        self.assertIn(
            "signal-confidence-weak",
            worker.decisions[-1]["decision_trace"]["meta_gate"]["suppressed_reasons"],
        )

    async def test_process_symbol_records_skip_when_snapshot_missing(self) -> None:
        worker = StubScannerWorker()

        result = await worker.process_symbol(object(), run_id=13, symbol="NVDA")

        self.assertEqual(result["status"], "skipped")
        self.assertEqual(worker.decisions[-1]["reason"], "market_snapshot_unavailable")
        self.assertFalse(worker.decisions[-1]["decision_trace"]["snapshot"]["available"])

    async def test_process_symbol_injects_active_calibration_snapshot(self) -> None:
        worker = StubScannerWorker()
        worker.calibration_snapshot = {
            "version": "signals-v2-review-20260411",
            "source": "manual_review",
            "strategy_weights": {"trend_continuation": 1.12},
            "score_multipliers": {"confidence": 1.08},
            "atr_multipliers": {"trend": 2.4},
            "expert_signal_weights": {"kronos_signal": 1.1},
        }
        worker.snapshots["AAPL"] = {
            "direction": "buy",
            "price": 182.4,
            "confidence": 82,
            "probability": 0.76,
            "momentum_score": 0.79,
            "analysis": {"volume_confirmed": True, "trend_confirmed": True},
            "reasons": ["Momentum expansion"],
        }

        result = await worker.process_symbol(object(), run_id=15, symbol="AAPL", priority=2)

        self.assertEqual(result["status"], "emitted")
        self.assertEqual(
            worker.persisted[0]["analysis"]["calibration_version"],
            "signals-v2-review-20260411",
        )
        self.assertEqual(
            worker.persisted[0]["analysis"]["strategy_selection"]["calibration_version"],
            "signals-v2-review-20260411",
        )
        self.assertEqual(
            worker.persisted[0]["analysis"]["calibration_snapshot"]["expert_signal_weights"]["kronos_signal"],
            1.1,
        )

    async def test_merge_snapshot_enrichment_persists_model_forecast_metadata(self) -> None:
        snapshot = {
            "direction": "buy",
            "price": 182.4,
            "analysis": {"trend_confirmed": True},
            "reasons": ["Momentum expansion"],
        }

        enriched = ScannerWorker._merge_snapshot_enrichment(
            snapshot,
            {
                "analysis": {"forecast_context_bar_count": 120},
                "model_forecast": {
                    "source": "sequence_projection",
                    "direction": "up",
                    "confidence": 81.5,
                    "probability": 0.73,
                    "predicted_return_pct": 3.2,
                    "horizon_bars": 5,
                },
                "reasons": ["Projection forecast +3.20% over 5 bars"],
            },
        )

        self.assertEqual(enriched["analysis"]["forecast_context_bar_count"], 120)
        self.assertEqual(enriched["analysis"]["model_forecast"]["direction"], "buy")
        self.assertEqual(
            enriched["analysis"]["expert_signals"]["model_forecast"]["direction"],
            "buy",
        )
        self.assertEqual(enriched["analysis"]["model_forecast"]["horizon_bars"], 5)
        self.assertEqual(len(enriched["reasons"]), 2)

    async def test_resolve_snapshot_history_limit_uses_forecast_context_when_enricher_enabled(self) -> None:
        enricher = SequenceProjectionSnapshotEnricher(
            lookback_bars=180,
            horizon_bars=5,
            min_history_bars=60,
        )
        worker = ScannerWorker(
            market_snapshot_enricher=enricher,
            snapshot_bar_limit=60,
            forecast_context_bar_limit=180,
        )

        self.assertEqual(worker._resolve_snapshot_history_limit(), 180)


if __name__ == "__main__":
    unittest.main()
