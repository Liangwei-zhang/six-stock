from __future__ import annotations

import argparse
import asyncio
import json
import logging
from pathlib import Path
from statistics import mean
from typing import Any

from apps.workers.scanner.worker import ScannerWorker
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from domains.analytics.backtest.experiment_tracking import capture_code_version
from domains.analytics.backtest.service import BacktestService
from domains.market_data.scanner_snapshot_service import ScannerSnapshotService
from domains.signals.live_strategy_engine import LiveStrategyEngine
from domains.signals.sequence_projection_snapshot_enricher import SequenceProjectionSnapshotEnricher
from infra.db.models.backtest import StrategyRankingModel
from infra.db.models.market_data import OhlcvModel
from infra.db.session import get_session_factory

logger = logging.getLogger(__name__)

DEFAULT_TIMEFRAME = "1d"
DEFAULT_SOURCE = "history.archive.adjusted"
DEFAULT_LIMIT = 200
DEFAULT_MIN_BARS = 365
DEFAULT_LOOKBACK_BARS = 365
DEFAULT_TEST_BARS = 90
DEFAULT_RANKING_WINDOWS = (30, 90, 180)
DEFAULT_BASELINE = "legacy_heuristic"
DEFAULT_RANKING_SOURCE = "latest_substantial_db"
DEFAULT_FORECAST_SOURCE = "none"
DEFAULT_SUBSTANTIAL_RANKING_COUNT = 7
DEFAULT_SUBSTANTIAL_SYMBOLS_COVERED = 100
TARGET_NEW_WIN_RATE = 65.58
TARGET_ABSOLUTE_UPLIFT = 10.89
TARGET_RELATIVE_UPLIFT = 19.92
DEFAULT_FORECAST_LOOKBACK_BARS = 120
DEFAULT_FORECAST_MIN_HISTORY_BARS = 60
DEFAULT_FORECAST_HORIZON_BARS = 5

LIVE_TO_BACKTEST_STRATEGY = {
    "breakout": "breakout",
    "mean_reversion": "mean_reversion",
    "range_rotation": "rsi_reversion",
    "trend_continuation": "trend_following",
    "volatility_breakout": "breakout",
}


def parse_csv_values(value: str | None) -> list[str]:
    if not value:
        return []
    return [item.strip() for item in str(value).split(",") if item.strip()]


def parse_windows(value: str | None) -> tuple[int, ...]:
    parsed = [int(item) for item in parse_csv_values(value)]
    return tuple(parsed or DEFAULT_RANKING_WINDOWS)


async def select_symbol_universe(
    *,
    session: AsyncSession,
    timeframe: str,
    source: str | None,
    min_bars: int,
    limit: int | None,
) -> list[str]:
    statement = (
        select(OhlcvModel.symbol, func.count().label("bar_count"))
        .where(OhlcvModel.timeframe == timeframe.strip().lower())
        .group_by(OhlcvModel.symbol)
        .having(func.count() >= int(min_bars))
        .order_by(func.count().desc(), OhlcvModel.symbol.asc())
    )
    if source:
        statement = statement.where(OhlcvModel.source == source)
    if limit:
        statement = statement.limit(int(limit))

    rows = (await session.execute(statement)).all()
    return [str(row.symbol).strip().upper() for row in rows]


async def load_recent_bars(
    session: AsyncSession,
    *,
    symbol: str,
    timeframe: str,
    source: str | None,
    limit: int,
) -> list[dict[str, Any]]:
    statement = (
        select(OhlcvModel)
        .where(
            OhlcvModel.symbol == symbol.strip().upper(),
            OhlcvModel.timeframe == timeframe.strip().lower(),
        )
        .order_by(OhlcvModel.bar_time.desc())
        .limit(limit)
    )
    if source:
        statement = statement.where(OhlcvModel.source == source)

    result = await session.execute(statement)
    rows = list(result.scalars().all())
    rows.reverse()
    return [
        {
            "timestamp": row.bar_time,
            "open": float(row.open),
            "high": float(row.high),
            "low": float(row.low),
            "close": float(row.close),
            "volume": float(row.volume),
            "symbol": row.symbol,
            "timeframe": row.timeframe,
            "source": row.source,
        }
        for row in rows
    ]


async def load_latest_substantial_ranking_batch(
    session: AsyncSession,
    *,
    timeframe: str,
    min_ranking_count: int,
    min_symbols_covered: int,
) -> dict[str, Any] | None:
    latest_as_of = (
        await session.execute(
            select(StrategyRankingModel.as_of_date)
            .where(StrategyRankingModel.timeframe == timeframe.strip().lower())
            .group_by(StrategyRankingModel.as_of_date)
            .having(
                func.count() >= int(min_ranking_count),
                func.max(StrategyRankingModel.symbols_covered) >= int(min_symbols_covered),
            )
            .order_by(StrategyRankingModel.as_of_date.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if latest_as_of is None:
        return None

    rows = list(
        (
            await session.execute(
                select(StrategyRankingModel)
                .where(
                    StrategyRankingModel.timeframe == timeframe.strip().lower(),
                    StrategyRankingModel.as_of_date == latest_as_of,
                )
                .order_by(StrategyRankingModel.rank.asc(), StrategyRankingModel.id.asc())
            )
        ).scalars().all()
    )
    rankings = [
        {
            "strategy_name": row.strategy_name,
            "timeframe": row.timeframe,
            "rank": row.rank,
            "score": float(row.score),
            "degradation": float(row.degradation),
            "symbols_covered": int(row.symbols_covered or 0),
            "evidence": json.loads(row.evidence) if row.evidence else {},
        }
        for row in rows
    ]
    return {
        "as_of_date": latest_as_of,
        "ranking_count": len(rankings),
        "rankings": rankings,
    }


def resolve_concrete_strategy(strategy_name: str) -> str:
    normalized = str(strategy_name or "").strip().lower()
    return LIVE_TO_BACKTEST_STRATEGY.get(normalized, normalized or "rsi_reversion")


def resolve_legacy_heuristic_strategy(snapshot: dict[str, Any]) -> str:
    dislocation = abs(float(snapshot.get("dislocation_pct") or 0.0))
    momentum = float(snapshot.get("momentum_score") or 0.0)
    volatility = float(snapshot.get("volatility_score") or 0.0)

    if dislocation >= 0.03:
        return "mean_reversion"
    if momentum >= 0.65:
        return "trend_following"
    if volatility >= 0.75:
        return "breakout"
    return "rsi_reversion"


def resolve_baseline_strategy(baseline: str, snapshot: dict[str, Any]) -> str:
    normalized = str(baseline or DEFAULT_BASELINE).strip().lower()
    if normalized == "legacy_heuristic":
        return resolve_legacy_heuristic_strategy(snapshot)
    return "rsi_reversion"


def aggregate_trade_metrics(results: list[dict[str, Any]]) -> dict[str, Any]:
    trades = [trade for result in results for trade in list(result.get("trades") or [])]
    trade_count = len(trades)
    winning_trades = sum(1 for trade in trades if float(trade.get("return_percent") or 0.0) > 0)
    return {
        "symbol_count": len(results),
        "trade_count": trade_count,
        "winning_trades": winning_trades,
        "win_rate": round((winning_trades / trade_count * 100.0) if trade_count else 0.0, 4),
        "mean_total_return_percent": round(
            mean(float(result["metrics"].get("total_return_percent") or 0.0) for result in results),
            4,
        )
        if results
        else 0.0,
        "mean_trade_count_per_symbol": round((trade_count / len(results)) if results else 0.0, 4),
    }


def calculate_relative_uplift_percent(*, new_win_rate: float, baseline_win_rate: float) -> float | None:
    if baseline_win_rate <= 0:
        return None if new_win_rate > baseline_win_rate else 0.0
    return round(((new_win_rate - baseline_win_rate) / baseline_win_rate) * 100.0, 4)


def build_goal_evaluation(
    *,
    new_win_rate: float,
    baseline_win_rate: float,
    target_new_win_rate: float,
    target_absolute_uplift: float,
    target_relative_uplift: float,
) -> dict[str, Any]:
    absolute_uplift = round(new_win_rate - baseline_win_rate, 4)
    relative_uplift = calculate_relative_uplift_percent(
        new_win_rate=new_win_rate,
        baseline_win_rate=baseline_win_rate,
    )
    relative_check: dict[str, Any] = {
        "actual": relative_uplift,
        "target": round(target_relative_uplift, 4),
        "passed": (
            new_win_rate > baseline_win_rate
            if relative_uplift is None
            else relative_uplift >= round(target_relative_uplift, 4)
        ),
    }
    if relative_uplift is None:
        relative_check["basis"] = "baseline_win_rate_zero"

    checks = {
        "new_win_rate": {
            "actual": round(new_win_rate, 4),
            "target": round(target_new_win_rate, 4),
            "passed": round(new_win_rate, 4) >= round(target_new_win_rate, 4),
        },
        "absolute_uplift_pp": {
            "actual": absolute_uplift,
            "target": round(target_absolute_uplift, 4),
            "passed": absolute_uplift >= round(target_absolute_uplift, 4),
        },
        "relative_uplift_percent": relative_check,
    }
    return {
        "met": all(item["passed"] for item in checks.values()),
        "checks": checks,
    }


def build_rankings_from_training_data(
    *,
    service: BacktestService,
    training_bars_by_symbol: dict[str, list[dict[str, Any]]],
    timeframe: str,
    ranking_windows: tuple[int, ...],
) -> list[dict[str, Any]]:
    rankings: list[dict[str, Any]] = []
    for strategy_name in service.SUPPORTED_STRATEGIES:
        per_window: dict[int, dict[str, Any]] = {}
        for window_days in ranking_windows:
            window_results: list[dict[str, Any]] = []
            for symbol, train_bars in training_bars_by_symbol.items():
                result = service._run_backtest_from_bars(
                    symbol=symbol,
                    window_days=window_days,
                    strategy_name=strategy_name,
                    timeframe=timeframe,
                    bars=service._slice_bars_to_window(train_bars, window_days),
                )
                if result is None:
                    continue
                window_results.append(result)

            aggregate_metrics = service._aggregate_window_results(window_results)
            if aggregate_metrics is None:
                continue

            top_symbols = sorted(
                (
                    {
                        "symbol": item["symbol"],
                        "return_percent": item["metrics"]["total_return_percent"],
                        "trade_count": item["metrics"]["trade_count"],
                    }
                    for item in window_results
                ),
                key=lambda item: item["return_percent"],
                reverse=True,
            )[:5]
            per_window[window_days] = {
                "score": service._ranking_score(aggregate_metrics),
                "symbols_covered": len(window_results),
                "metrics": aggregate_metrics,
                "top_symbols": top_symbols,
            }

        if not per_window:
            continue

        degradation = service.calculate_degradation(
            {window: payload["score"] for window, payload in per_window.items()}
        )
        evidence = service.build_strategy_evidence(strategy_name, per_window, degradation)
        overall_score = round(
            mean(payload["score"] for payload in per_window.values()) - degradation,
            4,
        )
        rankings.append(
            {
                "strategy_name": strategy_name,
                "timeframe": timeframe,
                "score": overall_score,
                "degradation": degradation,
                "symbols_covered": sum(payload["symbols_covered"] for payload in per_window.values()),
                "evidence": evidence,
            }
        )

    rankings.sort(key=lambda item: item["score"], reverse=True)
    for index, ranking in enumerate(rankings, start=1):
        ranking["rank"] = index
    return rankings


def build_forecast_enricher(args: argparse.Namespace) -> Any | None:
    forecast_source = str(getattr(args, "forecast_source", DEFAULT_FORECAST_SOURCE) or "").strip().lower()
    if forecast_source == "sequence_projection":
        return SequenceProjectionSnapshotEnricher(
            lookback_bars=max(int(getattr(args, "forecast_lookback_bars", DEFAULT_FORECAST_LOOKBACK_BARS)), 20),
            horizon_bars=max(int(getattr(args, "forecast_horizon_bars", DEFAULT_FORECAST_HORIZON_BARS)), 1),
            min_history_bars=max(
                int(getattr(args, "forecast_min_history_bars", DEFAULT_FORECAST_MIN_HISTORY_BARS)),
                20,
            ),
        )
    return None


def _coerce_float(value: Any) -> float | None:
    if value in (None, ""):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _normalize_percentage(value: Any) -> float | None:
    normalized = _coerce_float(value)
    if normalized is None:
        return None
    if normalized <= 1.0:
        normalized *= 100.0
    return max(0.0, min(100.0, normalized))


def _normalize_fraction(value: Any) -> float | None:
    normalized = _coerce_float(value)
    if normalized is None:
        return None
    if normalized > 1.0:
        normalized /= 100.0
    return max(0.0, min(1.0, normalized))


def _normalize_direction(value: Any) -> str | None:
    normalized = str(value or "").strip().lower().replace("-", "_")
    if normalized in {"buy", "split_buy", "up", "bullish", "long"}:
        return "buy"
    if normalized in {"sell", "split_sell", "down", "bearish", "short"}:
        return "sell"
    return None


def _normalize_return_percent(value: Any) -> float | None:
    normalized = _coerce_float(value)
    if normalized is None:
        return None
    if -1.0 <= normalized <= 1.0:
        normalized *= 100.0
    return normalized


def normalize_benchmark_model_forecast(model_forecast: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(model_forecast, dict):
        return None
    normalized = dict(model_forecast)
    predicted_return_pct = _normalize_return_percent(model_forecast.get("predicted_return_pct"))
    if predicted_return_pct is not None:
        predicted_return_pct = max(-15.0, min(15.0, predicted_return_pct))
        normalized["predicted_return_pct"] = round(predicted_return_pct, 6)

    direction = _normalize_direction(model_forecast.get("direction"))
    inferred_direction = None
    if predicted_return_pct is not None:
        if predicted_return_pct >= 0.35:
            inferred_direction = "buy"
        elif predicted_return_pct <= -0.35:
            inferred_direction = "sell"

    normalized["direction"] = inferred_direction or direction
    return normalized


def apply_forecast_signal_to_snapshot(
    snapshot: dict[str, Any],
    model_forecast: dict[str, Any] | None,
) -> dict[str, Any]:
    if not isinstance(model_forecast, dict):
        return snapshot

    adjusted_snapshot = dict(snapshot)
    analysis = (
        dict(adjusted_snapshot.get("analysis") or {})
        if isinstance(adjusted_snapshot.get("analysis"), dict)
        else {}
    )

    forecast_direction = _normalize_direction(model_forecast.get("direction"))
    heuristic_direction = _normalize_direction(adjusted_snapshot.get("direction"))
    aligned = analysis.get("forecast_trend_alignment")
    if forecast_direction and heuristic_direction:
        aligned = forecast_direction == heuristic_direction
    elif aligned is not None:
        aligned = bool(aligned)

    forecast_confidence = _normalize_percentage(model_forecast.get("confidence"))
    forecast_probability = _normalize_fraction(model_forecast.get("probability"))
    predicted_return_pct = _normalize_return_percent(model_forecast.get("predicted_return_pct"))
    current_confidence = _normalize_percentage(
        adjusted_snapshot.get("confidence", analysis.get("confidence"))
    ) or 50.0
    current_probability = _normalize_fraction(
        adjusted_snapshot.get("probability", analysis.get("probability"))
    ) or 0.5
    current_momentum = max(0.0, _coerce_float(adjusted_snapshot.get("momentum_score")) or 0.0)
    current_trend = max(0.0, _coerce_float(adjusted_snapshot.get("trend_strength")) or 0.0)
    current_volatility = max(0.0, _coerce_float(adjusted_snapshot.get("volatility_score")) or 0.0)
    current_dislocation = abs(_coerce_float(adjusted_snapshot.get("dislocation_pct")) or 0.0)
    current_setup_quality = _normalize_percentage(analysis.get("setup_quality")) or 50.0

    strength_candidates: list[float] = []
    if forecast_confidence is not None:
        strength_candidates.append(forecast_confidence / 100.0)
    if forecast_probability is not None:
        strength_candidates.append(max(0.0, abs(forecast_probability - 0.5) * 2.0))
    if predicted_return_pct is not None:
        strength_candidates.append(min(abs(predicted_return_pct) / 4.5, 1.0))
    strength = max(strength_candidates or [0.0])

    if aligned is True:
        adjusted_snapshot["confidence"] = round(
            max(current_confidence, forecast_confidence or 0.0, 55.0 + (strength * 35.0)),
            4,
        )
        adjusted_snapshot["probability"] = round(
            max(current_probability, forecast_probability or 0.0, 0.56 + (strength * 0.22)),
            6,
        )
        adjusted_snapshot["momentum_score"] = round(
            max(current_momentum, 0.48 + (strength * 0.45)),
            6,
        )
        adjusted_snapshot["trend_strength"] = round(
            max(current_trend, 0.4 + (strength * 0.5)),
            6,
        )
        adjusted_snapshot["volatility_score"] = round(
            max(current_volatility, 0.2 + (strength * 0.2)),
            6,
        )
        adjusted_snapshot["market_regime"] = "trend"
        analysis["trend_confirmed"] = True
        analysis.setdefault("reversal_confirmed", False)
        analysis["setup_quality"] = round(max(current_setup_quality, 58.0 + (strength * 30.0)), 4)
    elif aligned is False:
        adjusted_snapshot["confidence"] = round(
            min(current_confidence, max(28.0, 62.0 - (strength * 28.0))),
            4,
        )
        adjusted_snapshot["probability"] = round(
            min(current_probability, max(0.3, 0.58 - (strength * 0.24))),
            6,
        )
        adjusted_snapshot["momentum_score"] = round(
            max(0.05, min(current_momentum, 0.52 - (strength * 0.22))),
            6,
        )
        adjusted_snapshot["trend_strength"] = round(
            max(0.05, min(current_trend, 0.46 - (strength * 0.2))),
            6,
        )
        adjusted_snapshot["volatility_score"] = round(
            max(current_volatility, 0.26 + (strength * 0.24)),
            6,
        )
        adjusted_snapshot["dislocation_pct"] = round(
            max(current_dislocation, min(abs(predicted_return_pct or 0.0) / 100.0, 0.06)),
            6,
        )
        adjusted_snapshot["market_regime"] = "range"
        analysis["reversal_confirmed"] = True
        analysis["trend_confirmed"] = False
        analysis["setup_quality"] = round(max(current_setup_quality, 54.0 + (strength * 24.0)), 4)

    analysis["forecast_trend_alignment"] = aligned
    analysis["forecast_influenced_snapshot"] = True
    analysis["forecast_influence_strength"] = round(strength, 6)
    analysis["forecast_input_direction"] = forecast_direction
    adjusted_snapshot["analysis"] = analysis
    return adjusted_snapshot


def enrich_snapshot_with_forecast(
    *,
    symbol: str,
    snapshot: dict[str, Any],
    training_bars: list[dict[str, Any]],
    forecast_enricher: Any | None,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    if forecast_enricher is None:
        return snapshot, None

    enrichment = forecast_enricher(symbol, None, snapshot, training_bars, 0)
    if enrichment is None:
        return snapshot, None

    enriched_snapshot = ScannerWorker._merge_snapshot_enrichment(snapshot, enrichment)
    analysis = enriched_snapshot.get("analysis") if isinstance(enriched_snapshot.get("analysis"), dict) else {}
    model_forecast = analysis.get("model_forecast") if isinstance(analysis.get("model_forecast"), dict) else None
    normalized_model_forecast = normalize_benchmark_model_forecast(model_forecast)
    if normalized_model_forecast is not None:
        enriched_snapshot = apply_forecast_signal_to_snapshot(
            enriched_snapshot,
            normalized_model_forecast,
        )
    return enriched_snapshot, normalized_model_forecast


def evaluate_selection_outcome(
    *,
    service: BacktestService,
    symbol: str,
    timeframe: str,
    test_bars: list[dict[str, Any]],
    window_days: int,
    selection: dict[str, Any],
) -> dict[str, Any]:
    alert_decision = selection.get("alert_decision") if isinstance(selection, dict) else None
    selection_strategy = str(selection.get("strategy") or "").strip() or None
    source_strategy = str(
        selection.get("source_strategy") or selection.get("strategy") or ""
    ).strip() or None
    if isinstance(alert_decision, dict) and not alert_decision.get("publish_allowed", True):
        return {
            "status": "suppressed",
            "selection_strategy": selection_strategy,
            "source_strategy": source_strategy,
            "suppressed_record": {
                "symbol": symbol,
                "selection_strategy": selection_strategy,
                "source_strategy": source_strategy,
                "suppressed_reasons": list(alert_decision.get("suppressed_reasons") or []),
            },
        }

    concrete_strategy = resolve_concrete_strategy(source_strategy or selection_strategy or "")
    result = service._run_backtest_from_bars(
        symbol=symbol,
        window_days=window_days,
        strategy_name=concrete_strategy,
        timeframe=timeframe,
        bars=test_bars,
    )
    if result is None:
        return {
            "status": "skipped",
            "selection_strategy": selection_strategy,
            "source_strategy": source_strategy,
            "concrete_strategy": concrete_strategy,
            "skipped_record": {
                "symbol": symbol,
                "reason": "new_strategy_unavailable",
                "strategy": concrete_strategy,
            },
        }

    return {
        "status": "published",
        "selection_strategy": selection_strategy,
        "source_strategy": source_strategy,
        "concrete_strategy": concrete_strategy,
        "result": result,
    }


def build_variant_metrics(
    *,
    results: list[dict[str, Any]],
    published_symbols: list[str],
    suppressed_records: list[dict[str, Any]],
) -> dict[str, Any]:
    return {
        **aggregate_trade_metrics(results),
        "published_symbol_count": len(published_symbols),
        "suppressed_symbol_count": len(suppressed_records),
    }


def build_forecast_comparison_report(
    *,
    ranking_only_metrics: dict[str, Any],
    forecast_metrics: dict[str, Any],
    forecast_records: list[dict[str, Any]],
    selection_change_records: list[dict[str, Any]],
) -> dict[str, Any]:
    aligned_count = sum(1 for record in forecast_records if record.get("trend_alignment") is True)
    diverged_count = sum(1 for record in forecast_records if record.get("trend_alignment") is False)
    predicted_return_values = [
        float(record["predicted_return_pct"])
        for record in forecast_records
        if record.get("predicted_return_pct") not in (None, "")
    ]
    confidence_values = [
        float(record["confidence"])
        for record in forecast_records
        if record.get("confidence") not in (None, "")
    ]
    publish_decision_change_count = sum(
        1 for record in selection_change_records if record.get("publish_decision_changed")
    )
    return {
        "ranking_only_metrics": ranking_only_metrics,
        "forecast_enriched_metrics": forecast_metrics,
        "evaluated_symbol_count": len(forecast_records),
        "aligned_symbol_count": aligned_count,
        "diverged_symbol_count": diverged_count,
        "selection_change_count": len(selection_change_records),
        "publish_decision_change_count": publish_decision_change_count,
        "avg_predicted_return_pct": round(mean(predicted_return_values), 4)
        if predicted_return_values
        else None,
        "avg_forecast_confidence": round(mean(confidence_values), 4)
        if confidence_values
        else None,
        "forecast_preview": forecast_records[:20],
        "changed_symbols_preview": selection_change_records[:20],
    }


async def run_goal_benchmark(args: argparse.Namespace) -> dict[str, Any]:
    if args.test_bars >= args.lookback_bars:
        raise RuntimeError("test bars must be smaller than lookback bars")

    session_factory = get_session_factory()
    service = BacktestService()
    engine = LiveStrategyEngine()
    snapshot_service = ScannerSnapshotService()
    forecast_enricher = build_forecast_enricher(args)
    timeframe = args.timeframe.strip().lower()
    ranking_windows = tuple(window for window in parse_windows(args.ranking_windows) if window > 0)
    ranking_batch_meta: dict[str, Any] | None = None

    async with session_factory() as session:
        symbols = await select_symbol_universe(
            session=session,
            timeframe=timeframe,
            source=args.source or None,
            min_bars=args.min_bars,
            limit=args.limit,
        )
        if not symbols:
            raise RuntimeError("No symbols matched the requested benchmark universe")

        bars_by_symbol: dict[str, list[dict[str, Any]]] = {}
        for symbol in symbols:
            bars = await load_recent_bars(
                session,
                symbol=symbol,
                timeframe=timeframe,
                source=args.source or None,
                limit=args.lookback_bars,
            )
            if len(bars) >= args.lookback_bars:
                bars_by_symbol[symbol] = bars

        if args.ranking_source == "latest_substantial_db":
            ranking_batch_meta = await load_latest_substantial_ranking_batch(
                session,
                timeframe=timeframe,
                min_ranking_count=args.substantial_ranking_count,
                min_symbols_covered=args.substantial_symbols_covered,
            )

    if not bars_by_symbol:
        raise RuntimeError("No symbols had enough recent bars for the goal benchmark")

    training_bars_by_symbol = {
        symbol: bars[: args.lookback_bars - args.test_bars]
        for symbol, bars in bars_by_symbol.items()
        if len(bars) >= args.lookback_bars
    }
    test_bars_by_symbol = {
        symbol: bars[-args.test_bars :]
        for symbol, bars in bars_by_symbol.items()
        if len(bars) >= args.lookback_bars
    }

    if args.ranking_source == "latest_substantial_db":
        if ranking_batch_meta is None:
            raise RuntimeError(
                "No substantial persisted ranking batch was found; rerun benchmark rankings or use --ranking-source train_window"
            )
        rankings = list(ranking_batch_meta["rankings"])
    else:
        rankings = build_rankings_from_training_data(
            service=service,
            training_bars_by_symbol=training_bars_by_symbol,
            timeframe=timeframe,
            ranking_windows=ranking_windows,
        )
        ranking_batch_meta = {
            "ranking_count": len(rankings),
            "ranking_windows": list(ranking_windows),
        }
    if not rankings:
        raise RuntimeError("Unable to build training rankings for the goal benchmark")

    baseline_results: list[dict[str, Any]] = []
    new_results: list[dict[str, Any]] = []
    ranking_only_results: list[dict[str, Any]] = []
    baseline_results_by_symbol: dict[str, dict[str, Any]] = {}
    published_symbols: list[str] = []
    ranking_only_published_symbols: list[str] = []
    suppressed_records: list[dict[str, Any]] = []
    ranking_only_suppressed_records: list[dict[str, Any]] = []
    skipped_symbols: list[dict[str, Any]] = []
    forecast_records: list[dict[str, Any]] = []
    selection_change_records: list[dict[str, Any]] = []

    for symbol, train_bars in training_bars_by_symbol.items():
        test_bars = test_bars_by_symbol[symbol]
        snapshot = snapshot_service.build_snapshot(symbol, train_bars, timeframe=timeframe)
        if snapshot is None:
            skipped_symbols.append({"symbol": symbol, "reason": "snapshot_unavailable"})
            continue

        baseline_strategy = resolve_baseline_strategy(args.baseline, snapshot)
        baseline_result = service._run_backtest_from_bars(
            symbol=symbol,
            window_days=args.test_bars,
            strategy_name=baseline_strategy,
            timeframe=timeframe,
            bars=test_bars,
        )
        if baseline_result is not None:
            baseline_results.append(baseline_result)
            baseline_results_by_symbol[symbol] = baseline_result

        selection = engine.select_strategy(
            symbol,
            {
                **snapshot,
                "strategy_rankings": rankings,
            },
            context={"timeframe": timeframe},
        )
        ranking_only_outcome = evaluate_selection_outcome(
            service=service,
            symbol=symbol,
            timeframe=timeframe,
            test_bars=test_bars,
            window_days=args.test_bars,
            selection=selection,
        )
        if ranking_only_outcome["status"] == "published":
            ranking_only_published_symbols.append(symbol)
            ranking_only_results.append(ranking_only_outcome["result"])
        elif ranking_only_outcome["status"] == "suppressed":
            ranking_only_suppressed_records.append(ranking_only_outcome["suppressed_record"])

        active_selection = selection
        active_outcome = ranking_only_outcome
        if forecast_enricher is not None:
            forecast_snapshot, model_forecast = enrich_snapshot_with_forecast(
                symbol=symbol,
                snapshot=snapshot,
                training_bars=train_bars,
                forecast_enricher=forecast_enricher,
            )
            forecast_selection = engine.select_strategy(
                symbol,
                {
                    **forecast_snapshot,
                    "strategy_rankings": rankings,
                },
                context={"timeframe": timeframe},
            )
            active_selection = forecast_selection
            active_outcome = evaluate_selection_outcome(
                service=service,
                symbol=symbol,
                timeframe=timeframe,
                test_bars=test_bars,
                window_days=args.test_bars,
                selection=forecast_selection,
            )

            forecast_analysis = (
                forecast_snapshot.get("analysis")
                if isinstance(forecast_snapshot.get("analysis"), dict)
                else {}
            )
            if model_forecast is not None:
                forecast_records.append(
                    {
                        "symbol": symbol,
                        "forecast_direction": model_forecast.get("direction"),
                        "predicted_return_pct": model_forecast.get("predicted_return_pct"),
                        "confidence": model_forecast.get("confidence"),
                        "probability": model_forecast.get("probability"),
                        "trend_alignment": forecast_analysis.get("forecast_trend_alignment"),
                        "selection_strategy": active_outcome.get("selection_strategy"),
                        "selection_status": active_outcome.get("status"),
                    }
                )

            publish_decision_changed = ranking_only_outcome["status"] != active_outcome["status"]
            strategy_changed = (
                str(ranking_only_outcome.get("source_strategy") or ranking_only_outcome.get("selection_strategy") or "")
                != str(active_outcome.get("source_strategy") or active_outcome.get("selection_strategy") or "")
            )
            if publish_decision_changed or strategy_changed:
                selection_change_records.append(
                    {
                        "symbol": symbol,
                        "ranking_only_status": ranking_only_outcome["status"],
                        "forecast_enriched_status": active_outcome["status"],
                        "ranking_only_strategy": ranking_only_outcome.get("selection_strategy"),
                        "forecast_enriched_strategy": active_outcome.get("selection_strategy"),
                        "ranking_only_source_strategy": ranking_only_outcome.get("source_strategy"),
                        "forecast_enriched_source_strategy": active_outcome.get("source_strategy"),
                        "publish_decision_changed": publish_decision_changed,
                        "forecast_direction": model_forecast.get("direction") if model_forecast else None,
                        "predicted_return_pct": model_forecast.get("predicted_return_pct") if model_forecast else None,
                        "trend_alignment": forecast_analysis.get("forecast_trend_alignment"),
                    }
                )

        if active_outcome["status"] == "suppressed":
            suppressed_records.append(active_outcome["suppressed_record"])
            continue
        if active_outcome["status"] == "skipped":
            skipped_symbols.append(active_outcome["skipped_record"])
            continue

        published_symbols.append(symbol)
        new_results.append(active_outcome["result"])

    baseline_metrics = aggregate_trade_metrics(baseline_results)
    new_metrics = build_variant_metrics(
        results=new_results,
        published_symbols=published_symbols,
        suppressed_records=suppressed_records,
    )
    ranking_only_metrics = build_variant_metrics(
        results=ranking_only_results,
        published_symbols=ranking_only_published_symbols,
        suppressed_records=ranking_only_suppressed_records,
    )
    suppressed_subset_metrics = aggregate_trade_metrics(
        [
            baseline_results_by_symbol[item["symbol"]]
            for item in suppressed_records
            if item["symbol"] in baseline_results_by_symbol
        ]
    )
    published_subset_metrics = aggregate_trade_metrics(
        [baseline_results_by_symbol[symbol] for symbol in published_symbols if symbol in baseline_results_by_symbol]
    )
    goal = build_goal_evaluation(
        new_win_rate=float(new_metrics["win_rate"]),
        baseline_win_rate=float(baseline_metrics["win_rate"]),
        target_new_win_rate=args.target_new_win_rate,
        target_absolute_uplift=args.target_absolute_uplift,
        target_relative_uplift=args.target_relative_uplift,
    )
    relative_uplift_percent = calculate_relative_uplift_percent(
        new_win_rate=float(new_metrics["win_rate"]),
        baseline_win_rate=float(baseline_metrics["win_rate"]),
    )

    report = {
        "timeframe": timeframe,
        "source": args.source,
        "baseline": args.baseline,
        "ranking_source": args.ranking_source,
        "evaluation_variant": "forecast_enriched" if forecast_enricher is not None else "ranking_only",
        "goal": goal,
        "comparison": {
            "baseline_win_rate": baseline_metrics["win_rate"],
            "new_win_rate": new_metrics["win_rate"],
            "absolute_uplift_pp": round(new_metrics["win_rate"] - baseline_metrics["win_rate"], 4),
            "relative_uplift_percent": relative_uplift_percent,
            "relative_uplift_basis": (
                "baseline_win_rate_zero"
                if relative_uplift_percent is None and new_metrics["win_rate"] > baseline_metrics["win_rate"]
                else None
            ),
        },
        "universe": {
            "requested_limit": args.limit,
            "eligible_symbol_count": len(bars_by_symbol),
            "symbol_preview": list(bars_by_symbol)[:20],
            "lookback_bars": args.lookback_bars,
            "train_bars": args.lookback_bars - args.test_bars,
            "test_bars": args.test_bars,
            "min_bars": args.min_bars,
        },
        "baseline_metrics": baseline_metrics,
        "new_metrics": new_metrics,
        "suppression_diagnostics": {
            "suppressed_symbols": suppressed_records,
            "baseline_on_suppressed_subset": suppressed_subset_metrics,
            "baseline_on_published_subset": published_subset_metrics,
        },
        "forecast_enrichment": {
            "enabled": forecast_enricher is not None,
            "source": str(getattr(args, "forecast_source", DEFAULT_FORECAST_SOURCE) or DEFAULT_FORECAST_SOURCE),
            "lookback_bars": getattr(args, "forecast_lookback_bars", None) if forecast_enricher is not None else None,
            "min_history_bars": getattr(args, "forecast_min_history_bars", None) if forecast_enricher is not None else None,
            "horizon_bars": getattr(args, "forecast_horizon_bars", None) if forecast_enricher is not None else None,
            "comparison": (
                build_forecast_comparison_report(
                    ranking_only_metrics=ranking_only_metrics,
                    forecast_metrics=new_metrics,
                    forecast_records=forecast_records,
                    selection_change_records=selection_change_records,
                )
                if forecast_enricher is not None
                else None
            ),
        },
        "ranking_batch": ranking_batch_meta,
        "rankings_preview": rankings[:5],
        "skipped_symbols": skipped_symbols,
        "code_version": capture_code_version(),
    }
    return report


def build_argument_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run the archive-backed live strategy goal benchmark and enforce win-rate targets.",
    )
    parser.add_argument("--timeframe", default=DEFAULT_TIMEFRAME, help="Target timeframe, default: 1d")
    parser.add_argument(
        "--source",
        default=DEFAULT_SOURCE,
        help=f"Optional source filter for symbol universe selection, default: {DEFAULT_SOURCE}",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=DEFAULT_LIMIT,
        help=f"Universe size cap after eligibility filtering, default: {DEFAULT_LIMIT}",
    )
    parser.add_argument(
        "--min-bars",
        type=int,
        default=DEFAULT_MIN_BARS,
        help=f"Minimum bars required per symbol, default: {DEFAULT_MIN_BARS}",
    )
    parser.add_argument(
        "--lookback-bars",
        type=int,
        default=DEFAULT_LOOKBACK_BARS,
        help=f"Recent bars loaded per symbol, default: {DEFAULT_LOOKBACK_BARS}",
    )
    parser.add_argument(
        "--test-bars",
        type=int,
        default=DEFAULT_TEST_BARS,
        help=f"Out-of-sample test bars at the end of the lookback window, default: {DEFAULT_TEST_BARS}",
    )
    parser.add_argument(
        "--ranking-windows",
        default=",".join(str(item) for item in DEFAULT_RANKING_WINDOWS),
        help="Comma-separated training ranking windows, default: 30,90,180",
    )
    parser.add_argument(
        "--baseline",
        choices=("rsi_proxy", "legacy_heuristic"),
        default=DEFAULT_BASELINE,
        help="Baseline used for comparison, default: legacy_heuristic",
    )
    parser.add_argument(
        "--ranking-source",
        choices=("latest_substantial_db", "train_window"),
        default=DEFAULT_RANKING_SOURCE,
        help="Where ranking inputs come from, default: latest_substantial_db",
    )
    parser.add_argument(
        "--forecast-source",
        choices=("none", "sequence_projection"),
        default=DEFAULT_FORECAST_SOURCE,
        help="Optional forecast enrichment used for shadow comparison and active evaluation, default: none",
    )
    parser.add_argument(
        "--forecast-lookback-bars",
        type=int,
        default=DEFAULT_FORECAST_LOOKBACK_BARS,
        help=f"Lookback bars for forecast enrichment, default: {DEFAULT_FORECAST_LOOKBACK_BARS}",
    )
    parser.add_argument(
        "--forecast-min-history-bars",
        type=int,
        default=DEFAULT_FORECAST_MIN_HISTORY_BARS,
        help=f"Minimum history bars required before forecast enrichment applies, default: {DEFAULT_FORECAST_MIN_HISTORY_BARS}",
    )
    parser.add_argument(
        "--forecast-horizon-bars",
        type=int,
        default=DEFAULT_FORECAST_HORIZON_BARS,
        help=f"Forecast horizon bars used by the enrichment model, default: {DEFAULT_FORECAST_HORIZON_BARS}",
    )
    parser.add_argument(
        "--substantial-ranking-count",
        type=int,
        default=DEFAULT_SUBSTANTIAL_RANKING_COUNT,
        help=f"Minimum ranking rows required for a persisted batch to be treated as substantial, default: {DEFAULT_SUBSTANTIAL_RANKING_COUNT}",
    )
    parser.add_argument(
        "--substantial-symbols-covered",
        type=int,
        default=DEFAULT_SUBSTANTIAL_SYMBOLS_COVERED,
        help=f"Minimum symbols_covered required for a persisted batch to be treated as substantial, default: {DEFAULT_SUBSTANTIAL_SYMBOLS_COVERED}",
    )
    parser.add_argument(
        "--target-new-win-rate",
        type=float,
        default=TARGET_NEW_WIN_RATE,
        help=f"Minimum new-logic win rate target, default: {TARGET_NEW_WIN_RATE}",
    )
    parser.add_argument(
        "--target-absolute-uplift",
        type=float,
        default=TARGET_ABSOLUTE_UPLIFT,
        help=f"Minimum absolute uplift target in percentage points, default: {TARGET_ABSOLUTE_UPLIFT}",
    )
    parser.add_argument(
        "--target-relative-uplift",
        type=float,
        default=TARGET_RELATIVE_UPLIFT,
        help=f"Minimum relative uplift target in percent, default: {TARGET_RELATIVE_UPLIFT}",
    )
    parser.add_argument(
        "--allow-goal-miss",
        action="store_true",
        help="Return exit code 0 even when the benchmark misses one or more goal thresholds.",
    )
    parser.add_argument(
        "--output",
        default=None,
        help="Optional JSON report output path.",
    )
    return parser


def main() -> int:
    parser = build_argument_parser()
    args = parser.parse_args()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    report = asyncio.run(run_goal_benchmark(args))
    if args.output:
        output_path = Path(args.output)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(report, ensure_ascii=False, indent=2, default=str) + "\n")
    print(json.dumps(report, ensure_ascii=False, indent=2, default=str))
    if report["goal"]["met"] or args.allow_goal_miss:
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())