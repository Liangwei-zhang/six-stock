from __future__ import annotations

import argparse
import asyncio
import json
import os
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from infra.db.models.backtest import StrategyRankingModel
from infra.db.models.base import Base
from infra.db.models.market_data import OhlcvModel
from infra.db.models.symbols import SymbolModel

SYMBOLS: tuple[str, ...] = (
    'AAPL',
    'MSFT',
    'NVDA',
    'AMZN',
    'META',
    'AVGO',
    'LLY',
    'COST',
)

DEFAULT_DATABASE_URL = 'sqlite+aiosqlite:///./.local/benchmarks/live-strategy-goal-ci.sqlite3'
DEFAULT_SOURCE = 'history.archive.adjusted'
DEFAULT_TIMEFRAME = '1d'
DEFAULT_BAR_COUNT = 120
DEFAULT_FIXTURE_PROFILE = 'mixed_regimes'

CYCLE_PATTERNS: dict[str, tuple[float, ...]] = {
    'trend': (0.18, -0.06, 0.12, -0.04, 0.09, -0.03),
    'range': (0.62, -0.74, 0.58, -0.66, 0.41, -0.37),
    'volatile': (1.0, -0.78, 0.86, -0.64, 0.71, -0.55),
}

PROFILE_SEGMENTS: dict[str, tuple[tuple[int, float, float, str], ...]] = {
    'trend_up': (
        (40, 0.22, 0.16, 'trend'),
        (40, 0.26, 0.18, 'trend'),
        (40, 0.31, 0.20, 'trend'),
    ),
    'breakout_up': (
        (70, 0.03, 0.12, 'range'),
        (20, 0.08, 0.18, 'trend'),
        (30, 0.52, 0.24, 'trend'),
    ),
    'range_rotation': (
        (120, 0.0, 0.42, 'range'),
    ),
    'late_reversal_down': (
        (55, 0.22, 0.12, 'trend'),
        (25, 0.10, 0.16, 'trend'),
        (40, -0.34, 0.26, 'volatile'),
    ),
    'mean_reversion_rebound': (
        (60, -0.12, 0.14, 'trend'),
        (20, -0.42, 0.20, 'volatile'),
        (40, 0.28, 0.18, 'trend'),
    ),
    'volatile_breakout': (
        (50, 0.0, 0.34, 'volatile'),
        (20, 0.06, 0.38, 'volatile'),
        (50, 0.44, 0.28, 'volatile'),
    ),
    'trend_exhaustion': (
        (60, 0.26, 0.14, 'trend'),
        (30, 0.12, 0.18, 'range'),
        (30, -0.12, 0.20, 'trend'),
    ),
    'range_breakdown_recovery': (
        (45, 0.02, 0.24, 'range'),
        (25, -0.28, 0.26, 'volatile'),
        (50, 0.18, 0.22, 'trend'),
    ),
}

MIXED_PROFILE_BY_SYMBOL: dict[str, str] = {
    'AAPL': 'trend_up',
    'MSFT': 'breakout_up',
    'NVDA': 'late_reversal_down',
    'AMZN': 'range_rotation',
    'META': 'mean_reversion_rebound',
    'AVGO': 'volatile_breakout',
    'LLY': 'trend_exhaustion',
    'COST': 'range_breakdown_recovery',
}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description='Seed a deterministic benchmark fixture for run_live_strategy_goal_benchmark.py.',
    )
    parser.add_argument(
        '--database-url',
        default=os.environ.get('DATABASE_URL', DEFAULT_DATABASE_URL),
        help='Target SQLAlchemy database URL.',
    )
    parser.add_argument('--timeframe', default=DEFAULT_TIMEFRAME)
    parser.add_argument('--source', default=DEFAULT_SOURCE)
    parser.add_argument('--bar-count', type=int, default=DEFAULT_BAR_COUNT)
    parser.add_argument(
        '--fixture-profile',
        choices=('trend_only', 'mixed_regimes'),
        default=DEFAULT_FIXTURE_PROFILE,
        help='Deterministic market-shape profile to seed, default: mixed_regimes',
    )
    return parser


def ensure_database_parent(database_url: str) -> None:
    url = make_url(database_url)
    if not str(url.drivername).startswith('sqlite') or not url.database:
        return
    Path(url.database).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)


def build_trend_bars(symbol: str, *, symbol_index: int, bar_count: int, timeframe: str, source: str) -> list[dict[str, Any]]:
    bars: list[dict[str, Any]] = []
    current_price = 100.0 + (symbol_index * 6.5)
    start_at = datetime(2025, 1, 6, tzinfo=UTC) + timedelta(days=symbol_index)

    for offset in range(bar_count):
        base_drift = 0.55 + (symbol_index * 0.025)
        tailwind = 0.18 if offset >= (bar_count - 30) else 0.0
        cycle = (((offset + symbol_index) % 6) - 2.5) * 0.08
        open_price = max(0.01, current_price - 0.16 + (cycle * 0.25))
        close_price = max(0.01, current_price + base_drift + tailwind + cycle)
        high_price = max(open_price, close_price) + 0.34 + ((offset % 3) * 0.03)
        low_price = max(0.01, min(open_price, close_price) - 0.24 - ((offset % 2) * 0.02))
        volume = 1_000_000 + (offset * 1_500) + (symbol_index * 22_000)
        bars.append(
            {
                'symbol': symbol,
                'timeframe': timeframe,
                'bar_time': start_at + timedelta(days=offset),
                'open': round(open_price, 6),
                'high': round(high_price, 6),
                'low': round(low_price, 6),
                'close': round(close_price, 6),
                'volume': round(volume, 4),
                'source': source,
            }
        )
        current_price = close_price

    return bars


def build_segmented_bars(
    symbol: str,
    *,
    symbol_index: int,
    bar_count: int,
    timeframe: str,
    source: str,
    profile_name: str,
) -> list[dict[str, Any]]:
    bars: list[dict[str, Any]] = []
    current_price = 95.0 + (symbol_index * 7.5)
    start_at = datetime(2025, 1, 6, tzinfo=UTC) + timedelta(days=symbol_index)
    segments = PROFILE_SEGMENTS[profile_name]
    offset = 0
    segment_index = 0

    while offset < bar_count:
        if segment_index < len(segments):
            length, drift, swing, cycle_key = segments[segment_index]
        else:
            length, drift, swing, cycle_key = segments[-1]
        cycle = CYCLE_PATTERNS[cycle_key]
        for local_index in range(length):
            if offset >= bar_count:
                break
            cycle_value = cycle[local_index % len(cycle)]
            delta = drift + (cycle_value * swing)
            open_price = max(0.01, current_price - (0.16 + (swing * 0.18)) + (cycle_value * swing * 0.08))
            close_price = max(0.01, current_price + delta)
            spread = max(0.22, abs(delta) * 0.65 + 0.18 + (swing * 0.5))
            high_price = max(open_price, close_price) + spread
            low_price = max(0.01, min(open_price, close_price) - (spread * 0.82))
            volume = 950_000 + (offset * 1_700) + (symbol_index * 24_000) + int(abs(delta) * 280_000)
            bars.append(
                {
                    'symbol': symbol,
                    'timeframe': timeframe,
                    'bar_time': start_at + timedelta(days=offset),
                    'open': round(open_price, 6),
                    'high': round(high_price, 6),
                    'low': round(low_price, 6),
                    'close': round(close_price, 6),
                    'volume': round(volume, 4),
                    'source': source,
                }
            )
            current_price = close_price
            offset += 1
        segment_index += 1

    return bars


def build_fixture_bars(
    symbol: str,
    *,
    symbol_index: int,
    bar_count: int,
    timeframe: str,
    source: str,
    fixture_profile: str,
) -> list[dict[str, Any]]:
    if fixture_profile == 'trend_only':
        return build_trend_bars(
            symbol,
            symbol_index=symbol_index,
            bar_count=bar_count,
            timeframe=timeframe,
            source=source,
        )
    profile_name = MIXED_PROFILE_BY_SYMBOL.get(symbol, 'trend_up')
    return build_segmented_bars(
        symbol,
        symbol_index=symbol_index,
        bar_count=bar_count,
        timeframe=timeframe,
        source=source,
        profile_name=profile_name,
    )


def build_ranking_rows(*, symbol_count: int, timeframe: str) -> list[StrategyRankingModel]:
    as_of_date = datetime(2026, 4, 12, 9, 30, tzinfo=UTC)
    definitions = (
        ('trend_following', 1, 17.6, 1.2, True),
        ('breakout', 2, 17.2, 1.4, True),
        ('mean_reversion', 3, 16.8, 1.6, True),
        ('rsi_reversion', 4, 15.9, 1.8, True),
        ('bollinger_reversion', 5, 15.4, 2.1, True),
        ('buy_and_hold', 6, 12.8, 0.8, True),
        ('sma_cross', 7, 12.1, 1.0, True),
    )
    top_symbols = [
        {'symbol': symbol, 'score': round(1.4 - (index * 0.08), 4)}
        for index, symbol in enumerate(SYMBOLS[:5])
    ]

    rows: list[StrategyRankingModel] = []
    for strategy_name, rank, score, degradation, stable in definitions:
        evidence = {
            'stable': stable,
            'best_window_days': 90,
            'windows': {
                '30': {'score': round(score * 1.02, 4)},
                '90': {'score': round(score, 4)},
                '180': {'score': round(score * 0.96, 4)},
            },
            'top_symbols': top_symbols,
        }
        rows.append(
            StrategyRankingModel(
                strategy_name=strategy_name,
                timeframe=timeframe,
                rank=rank,
                score=score,
                degradation=degradation,
                symbols_covered=symbol_count,
                evidence=json.dumps(evidence, ensure_ascii=True),
                as_of_date=as_of_date,
            )
        )
    return rows


async def seed_fixture(
    database_url: str,
    *,
    timeframe: str,
    source: str,
    bar_count: int,
    fixture_profile: str,
) -> dict[str, Any]:
    ensure_database_parent(database_url)
    engine = create_async_engine(database_url, future=True)
    session_factory = async_sessionmaker(engine, expire_on_commit=False)

    async with engine.begin() as connection:
        await connection.run_sync(
            lambda sync_connection: Base.metadata.drop_all(
                sync_connection,
                tables=[OhlcvModel.__table__, StrategyRankingModel.__table__, SymbolModel.__table__],
            )
        )
        await connection.run_sync(
            lambda sync_connection: Base.metadata.create_all(
                sync_connection,
                tables=[SymbolModel.__table__, OhlcvModel.__table__, StrategyRankingModel.__table__],
            )
        )

    async with session_factory() as session:
        symbol_rows = [
            SymbolModel(
                symbol=symbol,
                name=f'{symbol} Fixture',
                asset_type='EQUITY',
                exchange='FIXTURE',
                is_active=True,
            )
            for symbol in SYMBOLS
        ]
        session.add_all(symbol_rows)
        await session.flush()

        bars_inserted = 0
        profile_by_symbol: dict[str, str] = {}
        for index, symbol_row in enumerate(symbol_rows):
            bars = build_fixture_bars(
                symbol_row.symbol,
                symbol_index=index,
                bar_count=bar_count,
                timeframe=timeframe,
                source=source,
                fixture_profile=fixture_profile,
            )
            profile_by_symbol[symbol_row.symbol] = (
                'trend_up' if fixture_profile == 'trend_only' else MIXED_PROFILE_BY_SYMBOL.get(symbol_row.symbol, 'trend_up')
            )
            session.add_all(
                [
                    OhlcvModel(
                        symbol_id=symbol_row.id,
                        symbol=bar['symbol'],
                        timeframe=bar['timeframe'],
                        bar_time=bar['bar_time'],
                        open=bar['open'],
                        high=bar['high'],
                        low=bar['low'],
                        close=bar['close'],
                        volume=bar['volume'],
                        source=bar['source'],
                    )
                    for bar in bars
                ]
            )
            bars_inserted += len(bars)

        ranking_rows = build_ranking_rows(symbol_count=len(symbol_rows), timeframe=timeframe)
        session.add_all(ranking_rows)
        await session.commit()

    await engine.dispose()

    return {
        'database_url': database_url,
        'symbol_count': len(SYMBOLS),
        'bar_count_per_symbol': bar_count,
        'bars_inserted': bars_inserted,
        'ranking_count': len(ranking_rows),
        'fixture_profile': fixture_profile,
        'timeframe': timeframe,
        'source': source,
        'symbols': list(SYMBOLS),
        'profile_counts': dict(Counter(profile_by_symbol.values())),
        'profiles': profile_by_symbol,
    }


def main() -> int:
    args = build_parser().parse_args()
    summary = asyncio.run(
        seed_fixture(
            args.database_url,
            timeframe=str(args.timeframe).strip().lower() or DEFAULT_TIMEFRAME,
            source=str(args.source).strip() or DEFAULT_SOURCE,
            bar_count=max(int(args.bar_count), 60),
            fixture_profile=str(args.fixture_profile).strip().lower() or DEFAULT_FIXTURE_PROFILE,
        )
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())