-- ═══════════════════════════════════════════════════════════════
-- Stock 訂閱系統 — PostgreSQL Schema
-- 版本: v1.0.0  日期: 2026-03-28
-- ═══════════════════════════════════════════════════════════════

-- ═══ 擴展 ═══
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ═══ 枚舉類型 ═══
CREATE TYPE user_plan     AS ENUM ('free','pro','premium');
CREATE TYPE signal_type   AS ENUM ('buy','sell','add','stop_loss');
CREATE TYPE trade_action  AS ENUM ('buy','sell','add');
CREATE TYPE trade_status  AS ENUM ('pending','confirmed','adjusted','ignored','expired');
CREATE TYPE email_status  AS ENUM ('pending','sending','sent','failed');
CREATE TYPE message_outbox_status AS ENUM ('shadowed','pending','processing','processed','failed');
CREATE TYPE receipt_follow_up_status AS ENUM ('none','pending','claimed','resolved');
CREATE TYPE order_status  AS ENUM ('pending','paid','refunded','cancelled');

-- ═══════════ 3.1 users ═══════════
CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL,
  name          TEXT,
  plan          user_plan NOT NULL DEFAULT 'free',
  locale        TEXT NOT NULL DEFAULT 'zh-CN',
  timezone      TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  is_active     BOOLEAN NOT NULL DEFAULT true,
  last_login_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra         JSONB DEFAULT '{}'::jsonb
);

CREATE UNIQUE INDEX idx_users_email   ON users (lower(email));
CREATE INDEX        idx_users_active  ON users (is_active) WHERE is_active = true;
CREATE INDEX        idx_users_plan    ON users (plan);

-- ═══════════ 3.2 email_codes ═══════════
CREATE TABLE email_codes (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email      TEXT NOT NULL,
  code       TEXT NOT NULL,
  purpose    TEXT NOT NULL DEFAULT 'login',
  ip         INET,
  used_at    TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_email_codes_lookup ON email_codes (lower(email), code)
  WHERE used_at IS NULL;
CREATE INDEX idx_email_codes_expire ON email_codes (expires_at)
  WHERE used_at IS NULL;

-- ═══════════ 3.3 sessions ═══════════
CREATE TABLE sessions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  TEXT NOT NULL UNIQUE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_info JSONB DEFAULT '{}'::jsonb,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sessions_user   ON sessions (user_id);
CREATE INDEX idx_sessions_expire ON sessions (expires_at);

-- ═══════════ 3.4 symbols ═══════════
CREATE TABLE symbols (
  symbol      TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  name_zh     TEXT,
  asset_type  TEXT NOT NULL DEFAULT 'equity',
  exchange    TEXT,
  sector      TEXT,
  market_cap  BIGINT,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra       JSONB DEFAULT '{}'::jsonb
);

CREATE INDEX idx_symbols_trgm_name   ON symbols USING gin (name gin_trgm_ops);
CREATE INDEX idx_symbols_trgm_symbol ON symbols USING gin (symbol gin_trgm_ops);
CREATE INDEX idx_symbols_type        ON symbols (asset_type);

-- ═══════════ 3.5 ohlcv ═══════════
CREATE TABLE ohlcv (
  symbol  TEXT NOT NULL REFERENCES symbols(symbol),
  ts      TIMESTAMPTZ NOT NULL,
  tf      TEXT NOT NULL DEFAULT '1d',
  o       NUMERIC(18,6) NOT NULL,
  h       NUMERIC(18,6) NOT NULL,
  l       NUMERIC(18,6) NOT NULL,
  c       NUMERIC(18,6) NOT NULL,
  v       BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (symbol, tf, ts)
);

CREATE INDEX idx_ohlcv_recent ON ohlcv (symbol, tf, ts DESC);

-- 3.5.1 ohlcv_anomalies (bad-row quarantine + anomaly reporting)
CREATE TABLE IF NOT EXISTS ohlcv_anomalies (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source     TEXT NOT NULL DEFAULT 'import-history',
  symbol     TEXT,
  ts         TIMESTAMPTZ,
  line_no    BIGINT,
  reason     TEXT NOT NULL,
  raw_line   TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ohlcv_anomalies_symbol_created
  ON ohlcv_anomalies (symbol, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ohlcv_anomalies_reason_created
  ON ohlcv_anomalies (reason, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ohlcv_anomalies_source_created
  ON ohlcv_anomalies (source, created_at DESC);

-- ═══════════ 3.6 user_account ═══════════
CREATE TABLE user_account (
  user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  total_capital NUMERIC(18,2) NOT NULL,
  currency      TEXT NOT NULL DEFAULT 'USD',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra         JSONB DEFAULT '{}'::jsonb
);

-- ═══════════ 3.7 user_watchlist ═══════════
CREATE TABLE user_watchlist (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol     TEXT NOT NULL REFERENCES symbols(symbol),
  notify     BOOLEAN NOT NULL DEFAULT true,
  min_score  SMALLINT NOT NULL DEFAULT 65
             CHECK (min_score BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra      JSONB DEFAULT '{}'::jsonb,
  UNIQUE (user_id, symbol)
);

CREATE INDEX idx_watchlist_symbol ON user_watchlist (symbol)  WHERE notify = true;
CREATE INDEX idx_watchlist_user   ON user_watchlist (user_id);

-- ═══════════ 3.8 user_portfolio ═══════════
CREATE TABLE user_portfolio (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol        TEXT NOT NULL REFERENCES symbols(symbol),
  shares        NUMERIC(18,6) NOT NULL,
  avg_cost      NUMERIC(18,6) NOT NULL,
  total_capital NUMERIC(18,2) NOT NULL,
  target_profit NUMERIC(5,4) NOT NULL DEFAULT 0.15,
  stop_loss     NUMERIC(5,4) NOT NULL DEFAULT 0.08,
  notify        BOOLEAN NOT NULL DEFAULT true,
  notes         TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra         JSONB DEFAULT '{}'::jsonb,
  UNIQUE (user_id, symbol)
);

CREATE INDEX idx_portfolio_symbol ON user_portfolio (symbol)  WHERE notify = true;
CREATE INDEX idx_portfolio_user   ON user_portfolio (user_id);

-- ═══════════ 3.9 signals ═══════════
CREATE TABLE signals (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol     TEXT NOT NULL,
  type       signal_type NOT NULL,
  score      SMALLINT NOT NULL CHECK (score BETWEEN 0 AND 100),
  price      NUMERIC(18,6) NOT NULL,
  reasons    TEXT[] NOT NULL DEFAULT '{}',
  analysis   JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_signals_symbol ON signals (symbol, created_at DESC);
CREATE INDEX idx_signals_type   ON signals (type, created_at DESC);

-- ═══════════ 3.10 trade_log ═══════════
CREATE TABLE trade_log (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id),
  symbol           TEXT NOT NULL,
  action           trade_action NOT NULL,

  -- 系統建議
  suggested_shares NUMERIC(18,6) NOT NULL,
  suggested_price  NUMERIC(18,6) NOT NULL,
  suggested_amount NUMERIC(18,2) NOT NULL,

  -- 用戶實際（確認後填入）
  actual_shares    NUMERIC(18,6),
  actual_price     NUMERIC(18,6),
  actual_amount    NUMERIC(18,2),

  -- 狀態與安全
  signal_id        UUID REFERENCES signals(id),
  status           trade_status NOT NULL DEFAULT 'pending',
  link_token       TEXT NOT NULL,
  link_sig         TEXT NOT NULL,
  confirmed_at     TIMESTAMPTZ,
  expires_at       TIMESTAMPTZ NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra            JSONB DEFAULT '{}'::jsonb
);

CREATE INDEX idx_trade_user    ON trade_log (user_id, created_at DESC);
CREATE INDEX idx_trade_pending ON trade_log (status, expires_at)
  WHERE status = 'pending';
CREATE UNIQUE INDEX idx_trade_link_token ON trade_log (link_token);

-- ═══════════ 3.11 push_subscriptions ═══════════
CREATE TABLE push_subscriptions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id    TEXT NOT NULL,
  endpoint     TEXT NOT NULL,
  provider     TEXT NOT NULL DEFAULT 'webpush',
  public_key   TEXT,
  auth_key     TEXT,
  user_agent   TEXT,
  locale       TEXT,
  timezone     TEXT,
  is_active    BOOLEAN NOT NULL DEFAULT true,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra        JSONB DEFAULT '{}'::jsonb,
  UNIQUE (user_id, device_id)
);

CREATE INDEX idx_push_subscriptions_user_active
  ON push_subscriptions (user_id, last_seen_at DESC)
  WHERE is_active = true;
CREATE INDEX idx_push_subscriptions_user_active_delivery
  ON push_subscriptions (user_id, last_seen_at DESC, created_at DESC)
  WHERE is_active = true;
CREATE INDEX idx_push_subscriptions_provider_active
  ON push_subscriptions (provider, last_seen_at DESC)
  WHERE is_active = true;

-- ═══════════ 3.12 notifications (按月分區) ═══════════
CREATE TABLE notifications (
  id         UUID NOT NULL DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL,
  signal_id  UUID,
  trade_id   UUID,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT,
  is_read    BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE notifications_2026_03 PARTITION OF notifications
  FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');
CREATE TABLE notifications_2026_04 PARTITION OF notifications
  FOR VALUES FROM ('2026-04-01') TO ('2026-05-01');
CREATE TABLE notifications_2026_05 PARTITION OF notifications
  FOR VALUES FROM ('2026-05-01') TO ('2026-06-01');
CREATE TABLE notifications_2026_06 PARTITION OF notifications
  FOR VALUES FROM ('2026-06-01') TO ('2026-07-01');
CREATE TABLE notifications_2026_07 PARTITION OF notifications
  FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');
CREATE TABLE notifications_2026_08 PARTITION OF notifications
  FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
CREATE TABLE notifications_2026_09 PARTITION OF notifications
  FOR VALUES FROM ('2026-09-01') TO ('2026-10-01');
CREATE TABLE notifications_2026_10 PARTITION OF notifications
  FOR VALUES FROM ('2026-10-01') TO ('2026-11-01');
CREATE TABLE notifications_2026_11 PARTITION OF notifications
  FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE notifications_2026_12 PARTITION OF notifications
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
CREATE TABLE notifications_default  PARTITION OF notifications DEFAULT;

CREATE INDEX idx_notif_user ON notifications (user_id, created_at DESC);

-- ═══════════ 3.13 email_queue ═══════════
CREATE TABLE email_queue (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      UUID NOT NULL,
  email        TEXT NOT NULL,
  subject      TEXT NOT NULL,
  body_html    TEXT NOT NULL,
  priority     SMALLINT NOT NULL DEFAULT 5,
  status       email_status NOT NULL DEFAULT 'pending',
  attempts     SMALLINT NOT NULL DEFAULT 0,
  max_attempts SMALLINT NOT NULL DEFAULT 3,
  locked_by    TEXT,
  locked_at    TIMESTAMPTZ,
  error        TEXT,
  sent_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_email_pending ON email_queue (priority, created_at)
  WHERE status = 'pending';
CREATE INDEX idx_email_locked  ON email_queue (locked_by, locked_at)
  WHERE status = 'sending';

-- ═══════════ 3.14 message_outbox ═══════════
CREATE TABLE message_outbox (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_system TEXT NOT NULL DEFAULT 'stock',
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal_id     UUID,
  trade_id      UUID,
  status        message_outbox_status NOT NULL DEFAULT 'shadowed',
  channels      TEXT[] NOT NULL DEFAULT '{}',
  payload       JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempts      SMALLINT NOT NULL DEFAULT 0,
  locked_by     TEXT,
  locked_at     TIMESTAMPTZ,
  last_error    TEXT,
  processed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_message_outbox_status_created ON message_outbox (status, created_at DESC);
CREATE INDEX idx_message_outbox_user_created   ON message_outbox (user_id, created_at DESC);
CREATE INDEX idx_message_outbox_locked         ON message_outbox (locked_by, locked_at)
  WHERE status = 'processing';

-- ═══════════ 3.15 message_receipts ═══════════
CREATE TABLE message_receipts (
  id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id       UUID,
  user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal_id             UUID REFERENCES signals(id) ON DELETE SET NULL,
  trade_id              UUID REFERENCES trade_log(id) ON DELETE SET NULL,
  source_system         TEXT NOT NULL DEFAULT 'stock',
  message_type          TEXT NOT NULL,
  channels              TEXT[] NOT NULL DEFAULT '{}',
  ack_required          BOOLEAN NOT NULL DEFAULT false,
  ack_deadline_at       TIMESTAMPTZ,
  opened_at             TIMESTAMPTZ,
  acknowledged_at       TIMESTAMPTZ,
  manual_follow_up_status     receipt_follow_up_status NOT NULL DEFAULT 'none',
  manual_follow_up_assignee   TEXT,
  manual_follow_up_claimed_at TIMESTAMPTZ,
  manual_follow_up_note       TEXT,
  manual_follow_up_updated_at TIMESTAMPTZ,
  last_delivery_channel TEXT,
  last_delivery_status  TEXT NOT NULL DEFAULT 'queued',
  last_delivery_error   TEXT,
  last_sent_at          TIMESTAMPTZ,
  escalation_level      INTEGER NOT NULL DEFAULT 0,
  last_escalated_at     TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_message_receipts_notification
  ON message_receipts (notification_id)
  WHERE notification_id IS NOT NULL;
CREATE INDEX idx_message_receipts_user_created
  ON message_receipts (user_id, created_at DESC);
CREATE INDEX idx_message_receipts_ack_pending
  ON message_receipts (ack_required, acknowledged_at, ack_deadline_at)
  WHERE ack_required = true AND acknowledged_at IS NULL;
CREATE INDEX idx_message_receipts_delivery_status
  ON message_receipts (last_delivery_status, last_sent_at DESC);
CREATE INDEX idx_message_receipts_manual_follow_up
  ON message_receipts (manual_follow_up_status, ack_deadline_at ASC, created_at DESC)
  WHERE manual_follow_up_status <> 'none';

-- ═══════════ 3.15a message_receipts_archive ═══════════
CREATE TABLE message_receipts_archive (
  id                          BIGINT NOT NULL,
  notification_id             UUID,
  user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal_id                   UUID REFERENCES signals(id) ON DELETE SET NULL,
  trade_id                    UUID REFERENCES trade_log(id) ON DELETE SET NULL,
  source_system               TEXT NOT NULL DEFAULT 'stock',
  message_type                TEXT NOT NULL,
  channels                    TEXT[] NOT NULL DEFAULT '{}',
  ack_required                BOOLEAN NOT NULL DEFAULT false,
  ack_deadline_at             TIMESTAMPTZ,
  opened_at                   TIMESTAMPTZ,
  acknowledged_at             TIMESTAMPTZ,
  manual_follow_up_status     receipt_follow_up_status NOT NULL DEFAULT 'none',
  manual_follow_up_assignee   TEXT,
  manual_follow_up_claimed_at TIMESTAMPTZ,
  manual_follow_up_note       TEXT,
  manual_follow_up_updated_at TIMESTAMPTZ,
  last_delivery_channel       TEXT,
  last_delivery_status        TEXT NOT NULL DEFAULT 'queued',
  last_delivery_error         TEXT,
  last_sent_at                TIMESTAMPTZ,
  escalation_level            INTEGER NOT NULL DEFAULT 0,
  last_escalated_at           TIMESTAMPTZ,
  created_at                  TIMESTAMPTZ NOT NULL,
  updated_at                  TIMESTAMPTZ NOT NULL,
  archived_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, archived_at)
) PARTITION BY RANGE (archived_at);

CREATE TABLE message_receipts_archive_2026_03 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');
CREATE TABLE message_receipts_archive_2026_04 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-04-01') TO ('2026-05-01');
CREATE TABLE message_receipts_archive_2026_05 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-05-01') TO ('2026-06-01');
CREATE TABLE message_receipts_archive_2026_06 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-06-01') TO ('2026-07-01');
CREATE TABLE message_receipts_archive_2026_07 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');
CREATE TABLE message_receipts_archive_2026_08 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
CREATE TABLE message_receipts_archive_2026_09 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-09-01') TO ('2026-10-01');
CREATE TABLE message_receipts_archive_2026_10 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-10-01') TO ('2026-11-01');
CREATE TABLE message_receipts_archive_2026_11 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE message_receipts_archive_2026_12 PARTITION OF message_receipts_archive
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
CREATE TABLE message_receipts_archive_default PARTITION OF message_receipts_archive DEFAULT;

CREATE INDEX idx_message_receipts_archive_notification_user
  ON message_receipts_archive (notification_id, user_id, created_at DESC)
  WHERE notification_id IS NOT NULL;
CREATE INDEX idx_message_receipts_archive_user_created
  ON message_receipts_archive (user_id, created_at DESC);
CREATE INDEX idx_message_receipts_archive_archived_at
  ON message_receipts_archive (archived_at DESC);

-- ═══════════ 3.15 user_events (按月分區) ═══════════
CREATE TABLE user_events (
  id         UUID NOT NULL DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL,
  event      TEXT NOT NULL,
  payload    JSONB DEFAULT '{}'::jsonb,
  ip         INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE user_events_2026_03 PARTITION OF user_events
  FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');
CREATE TABLE user_events_2026_04 PARTITION OF user_events
  FOR VALUES FROM ('2026-04-01') TO ('2026-05-01');
CREATE TABLE user_events_2026_05 PARTITION OF user_events
  FOR VALUES FROM ('2026-05-01') TO ('2026-06-01');
CREATE TABLE user_events_2026_06 PARTITION OF user_events
  FOR VALUES FROM ('2026-06-01') TO ('2026-07-01');
CREATE TABLE user_events_2026_07 PARTITION OF user_events
  FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');
CREATE TABLE user_events_2026_08 PARTITION OF user_events
  FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
CREATE TABLE user_events_2026_09 PARTITION OF user_events
  FOR VALUES FROM ('2026-09-01') TO ('2026-10-01');
CREATE TABLE user_events_2026_10 PARTITION OF user_events
  FOR VALUES FROM ('2026-10-01') TO ('2026-11-01');
CREATE TABLE user_events_2026_11 PARTITION OF user_events
  FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE user_events_2026_12 PARTITION OF user_events
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
CREATE TABLE user_events_default  PARTITION OF user_events DEFAULT;

CREATE INDEX idx_events_user ON user_events (user_id, created_at DESC);

-- ═══════════ 3.16 tradingagents_analysis_records ═══════════
CREATE TABLE tradingagents_analysis_records (
  request_id                TEXT PRIMARY KEY,
  job_id                    TEXT NOT NULL UNIQUE,
  ticker                    TEXT NOT NULL,
  analysis_date             DATE NOT NULL,
  trigger_type              TEXT NOT NULL DEFAULT 'unknown',
  trigger_context           JSONB NOT NULL DEFAULT '{}'::jsonb,
  submitted_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_polled_at            TIMESTAMPTZ,
  last_webhook_received_at  TIMESTAMPTZ,
  tradingagents_status      TEXT NOT NULL CHECK (tradingagents_status IN ('queued', 'running', 'succeeded', 'failed', 'canceled')),
  final_action              TEXT,
  decision_summary          TEXT,
  error_code                TEXT,
  error_message             TEXT,
  report_uri                TEXT,
  result_uri                TEXT,
  youtube_video_id          TEXT,
  youtube_url               TEXT,
  result_payload            JSONB,
  attempt_count             INTEGER NOT NULL DEFAULT 0,
  started_at                TIMESTAMPTZ,
  finished_at               TIMESTAMPTZ,
  duration_ms               INTEGER,
  is_delayed                BOOLEAN NOT NULL DEFAULT false,
  delayed_at                TIMESTAMPTZ,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_tradingagents_status_submitted
  ON tradingagents_analysis_records (tradingagents_status, submitted_at ASC);
CREATE INDEX idx_tradingagents_ticker_submitted
  ON tradingagents_analysis_records (ticker, submitted_at DESC);
CREATE INDEX idx_tradingagents_delay_status
  ON tradingagents_analysis_records (is_delayed, tradingagents_status, submitted_at ASC);

-- ═══════════ 3.16a 回測與信號分析 ═══════════
CREATE TABLE backtest_runs (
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

CREATE INDEX idx_backtest_runs_scope_status_created
  ON backtest_runs (scope_type, scope_value, timeframe, status, created_at DESC);
CREATE INDEX idx_backtest_runs_completed_finished
  ON backtest_runs (scope_type, scope_value, timeframe, finished_at DESC, created_at DESC)
  WHERE status = 'completed';
CREATE INDEX idx_backtest_runs_created
  ON backtest_runs (created_at DESC);

CREATE TABLE backtest_metrics (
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

CREATE INDEX idx_backtest_metrics_run_score
  ON backtest_metrics (run_id, score DESC, total_pnl DESC);
CREATE INDEX idx_backtest_metrics_symbol_strategy
  ON backtest_metrics (symbol, strategy_id, created_at DESC);

CREATE TABLE strategy_rankings (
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

CREATE INDEX idx_strategy_rankings_symbol_timeframe_window
  ON strategy_rankings (symbol, timeframe, window_to DESC, computed_at DESC, rank ASC);
CREATE INDEX idx_strategy_rankings_source_run
  ON strategy_rankings (source_run_id, rank ASC)
  WHERE source_run_id IS NOT NULL;
CREATE INDEX idx_strategy_rankings_computed_at
  ON strategy_rankings (computed_at DESC);

CREATE TABLE backtest_trades (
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

CREATE INDEX idx_backtest_trades_run_exit
  ON backtest_trades (run_id, exit_ts DESC);
CREATE INDEX idx_backtest_trades_symbol_strategy_exit
  ON backtest_trades (symbol, strategy_id, exit_ts DESC);

CREATE TABLE signal_stats (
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

CREATE INDEX idx_signal_stats_strategy_signal_regime_trigger
  ON signal_stats (strategy_id, signal_type, market_regime, trigger_ts DESC);
CREATE INDEX idx_signal_stats_symbol_trigger
  ON signal_stats (symbol, trigger_ts DESC);
CREATE INDEX idx_signal_stats_source_run
  ON signal_stats (source_run_id, trigger_ts DESC)
  WHERE source_run_id IS NOT NULL;
CREATE INDEX idx_signal_stats_trigger
  ON signal_stats (trigger_ts DESC);

-- ═══════════ 3.17 sys_config ═══════════
CREATE TABLE sys_config (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  note       TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO sys_config (key, value, note) VALUES
  ('max_watchlist_free',  '10',  'free 用戶最多關注數'),
  ('max_portfolio_free',  '5',   'free 用戶最多持倉數'),
  ('max_watchlist_pro',   '50',  'pro 用戶最多關注數'),
  ('max_portfolio_pro',   '20',  'pro 用戶最多持倉數'),
  ('scanner_interval',    '300', 'Scanner 掃描間隔（秒）'),
  ('email_merge_window',  '300', '郵件合併窗口（秒）'),
  ('trade_expires_hours', '24',  '交易建議過期時間（小時）');

-- ═══════════ 3.18 預留表 ═══════════
CREATE TABLE orders (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id),
  plan           user_plan NOT NULL,
  amount         NUMERIC(10,2) NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'USD',
  payment_method TEXT,
  status         order_status NOT NULL DEFAULT 'pending',
  paid_at        TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra          JSONB DEFAULT '{}'::jsonb
);

CREATE TABLE posts (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id),
  title      TEXT NOT NULL,
  content    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra      JSONB DEFAULT '{}'::jsonb
);

CREATE TABLE signal_outcomes (
  signal_id    UUID NOT NULL REFERENCES signals(id),
  check_days   INT NOT NULL,
  price_then   NUMERIC(18,6) NOT NULL,
  price_now    NUMERIC(18,6) NOT NULL,
  pnl_pct      NUMERIC(8,4) NOT NULL,
  checked_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (signal_id, check_days)
);

-- ═══════════ 3.19 物化視圖 active_symbols ═══════════
CREATE MATERIALIZED VIEW active_symbols AS
  SELECT DISTINCT symbol FROM (
    SELECT symbol FROM user_watchlist WHERE notify = true
    UNION
    SELECT symbol FROM user_portfolio WHERE notify = true
  ) sub;

CREATE UNIQUE INDEX idx_active_symbols ON active_symbols (symbol);

-- ═══════════ 維護備注 ═══════════
-- 每月自動創建下月分區（cron 任務）
-- 每季度清理 3 個月前的 email_queue (status IN ('sent','failed'))
-- 每日將已終態的舊 message_receipts 歸檔到 message_receipts_archive
-- 每天清理過期的 email_codes (expires_at < now() - interval '1 day')
-- 每天清理過期的 sessions (expires_at < now())
-- 每天過期未操作的 trade_log (status='pending' AND expires_at < now())
