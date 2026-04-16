CREATE TABLE IF NOT EXISTS tradingagents_analysis_records (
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

CREATE INDEX IF NOT EXISTS idx_tradingagents_status_submitted
  ON tradingagents_analysis_records (tradingagents_status, submitted_at ASC);

CREATE INDEX IF NOT EXISTS idx_tradingagents_ticker_submitted
  ON tradingagents_analysis_records (ticker, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_tradingagents_delay_status
  ON tradingagents_analysis_records (is_delayed, tradingagents_status, submitted_at ASC);