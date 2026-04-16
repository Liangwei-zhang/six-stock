CREATE TABLE IF NOT EXISTS tradingagents_analysis_records (
    request_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    ticker TEXT NOT NULL,
    analysis_date DATE NOT NULL,
    trigger_type TEXT NOT NULL,
    trigger_context JSONB NOT NULL DEFAULT '{}'::jsonb,
    submitted_at TIMESTAMPTZ NOT NULL,
    last_polled_at TIMESTAMPTZ,
    last_webhook_received_at TIMESTAMPTZ,
    tradingagents_status TEXT NOT NULL,
    final_action TEXT,
    decision_summary TEXT,
    completed_at TIMESTAMPTZ,
    error_code TEXT,
    error_message TEXT,
    youtube_video_id TEXT,
    youtube_url TEXT,
    result_payload JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT tradingagents_analysis_records_status_check
        CHECK (tradingagents_status IN ('queued', 'running', 'succeeded', 'failed', 'canceled'))
);

CREATE UNIQUE INDEX IF NOT EXISTS tradingagents_analysis_records_job_id_idx
    ON tradingagents_analysis_records (job_id);

CREATE INDEX IF NOT EXISTS tradingagents_analysis_records_ticker_submitted_idx
    ON tradingagents_analysis_records (ticker, submitted_at DESC);

CREATE INDEX IF NOT EXISTS tradingagents_analysis_records_status_submitted_idx
    ON tradingagents_analysis_records (tradingagents_status, submitted_at DESC);