-- 2026-04 backtest analytics foundation migration
-- 用法：psql "$DATABASE_URL" -f server/db/migrate_2026_04_backtest_analytics_foundation.sql

BEGIN;

CREATE TABLE IF NOT EXISTS backtest_runs (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  strategy_id         TEXT NOT NULL,
  strategy_version    TEXT NOT NULL DEFAULT '1.0.0',
  scope_type          TEXT NOT NULL,
  scope_value         TEXT NOT NULL,
  timeframe           TEXT NOT NULL DEFAULT '1d',
  date_from           DATE NOT NULL,
  date_to             DATE NOT NULL,
  params_json         JSONB NOT NULL DEFAULT '{}'::jsonb,
  position_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status              TEXT NOT NULL DEFAULT 'running'
                      CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  started_at          TIMESTAMPTZ,
  finished_at         TIMESTAMPTZ,
  created_by          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra               JSONB NOT NULL DEFAULT '{}'::jsonb,
  CHECK (date_from <= date_to)
);

CREATE INDEX IF NOT EXISTS idx_backtest_runs_scope_status_created
  ON backtest_runs (scope_type, scope_value, timeframe, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_backtest_runs_completed_finished
  ON backtest_runs (scope_type, scope_value, timeframe, finished_at DESC, created_at DESC)
  WHERE status = 'completed';
CREATE INDEX IF NOT EXISTS idx_backtest_runs_created
  ON backtest_runs (created_at DESC);

CREATE TABLE IF NOT EXISTS backtest_metrics (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id            UUID NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
  symbol            TEXT NOT NULL,
  strategy_id       TEXT NOT NULL,
  trade_count       INTEGER NOT NULL DEFAULT 0,
  win_count         INTEGER NOT NULL DEFAULT 0,
  loss_count        INTEGER NOT NULL DEFAULT 0,
  win_rate          NUMERIC(10,6),
  total_return_pct  NUMERIC(18,8),
  total_pnl         NUMERIC(18,6),
  avg_win_pct       NUMERIC(18,8),
  avg_loss_pct      NUMERIC(18,8),
  profit_factor     NUMERIC(18,8),
  sharpe            NUMERIC(18,8),
  max_drawdown_pct  NUMERIC(18,8),
  avg_holding_days  NUMERIC(18,6),
  score             NUMERIC(18,8),
  extra             JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_backtest_metrics_run_score
  ON backtest_metrics (run_id, score DESC, total_pnl DESC);
CREATE INDEX IF NOT EXISTS idx_backtest_metrics_symbol_strategy
  ON backtest_metrics (symbol, strategy_id, created_at DESC);

CREATE TABLE IF NOT EXISTS strategy_rankings (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol            TEXT NOT NULL,
  timeframe         TEXT NOT NULL DEFAULT '1d',
  window_from       DATE NOT NULL,
  window_to         DATE NOT NULL,
  strategy_id       TEXT NOT NULL,
  strategy_version  TEXT NOT NULL DEFAULT '1.0.0',
  rank              INTEGER NOT NULL,
  score             NUMERIC(18,8),
  win_rate          NUMERIC(10,6),
  total_return_pct  NUMERIC(18,8),
  sharpe            NUMERIC(18,8),
  max_drawdown_pct  NUMERIC(18,8),
  trade_count       INTEGER NOT NULL DEFAULT 0,
  source_run_id     UUID REFERENCES backtest_runs(id) ON DELETE SET NULL,
  computed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra             JSONB NOT NULL DEFAULT '{}'::jsonb,
  CHECK (window_from <= window_to),
  UNIQUE (symbol, timeframe, window_from, window_to, strategy_id, strategy_version)
);

CREATE INDEX IF NOT EXISTS idx_strategy_rankings_symbol_timeframe_window
  ON strategy_rankings (symbol, timeframe, window_to DESC, computed_at DESC, rank ASC);
CREATE INDEX IF NOT EXISTS idx_strategy_rankings_source_run
  ON strategy_rankings (source_run_id, rank ASC)
  WHERE source_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_strategy_rankings_computed_at
  ON strategy_rankings (computed_at DESC);

CREATE TABLE IF NOT EXISTS backtest_trades (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id              UUID NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
  symbol              TEXT NOT NULL,
  strategy_id         TEXT NOT NULL,
  entry_ts            TIMESTAMPTZ NOT NULL,
  entry_price         NUMERIC(18,6) NOT NULL,
  entry_reason        TEXT,
  entry_signal_score  NUMERIC(18,8),
  position_size       NUMERIC(18,8) NOT NULL,
  exit_ts             TIMESTAMPTZ NOT NULL,
  exit_price          NUMERIC(18,6) NOT NULL,
  exit_reason         TEXT,
  pnl_amount          NUMERIC(18,8),
  pnl_pct             NUMERIC(18,8),
  extra               JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_backtest_trades_run_exit
  ON backtest_trades (run_id, exit_ts DESC);
CREATE INDEX IF NOT EXISTS idx_backtest_trades_symbol_strategy_exit
  ON backtest_trades (symbol, strategy_id, exit_ts DESC);

CREATE TABLE IF NOT EXISTS signal_stats (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  strategy_id        TEXT NOT NULL,
  signal_type        TEXT NOT NULL,
  symbol             TEXT NOT NULL,
  trigger_ts         TIMESTAMPTZ NOT NULL,
  trigger_price      NUMERIC(18,6) NOT NULL,
  signal_score       NUMERIC(18,8),
  horizon_days       INTEGER NOT NULL,
  future_return_pct  NUMERIC(18,8),
  max_upside_pct     NUMERIC(18,8),
  max_downside_pct   NUMERIC(18,8),
  is_success         BOOLEAN,
  market_regime      TEXT,
  source_run_id      UUID REFERENCES backtest_runs(id) ON DELETE SET NULL,
  extra              JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signal_stats_strategy_signal_regime_trigger
  ON signal_stats (strategy_id, signal_type, market_regime, trigger_ts DESC);
CREATE INDEX IF NOT EXISTS idx_signal_stats_symbol_trigger
  ON signal_stats (symbol, trigger_ts DESC);
CREATE INDEX IF NOT EXISTS idx_signal_stats_source_run
  ON signal_stats (source_run_id, trigger_ts DESC)
  WHERE source_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_signal_stats_trigger
  ON signal_stats (trigger_ts DESC);

COMMIT;