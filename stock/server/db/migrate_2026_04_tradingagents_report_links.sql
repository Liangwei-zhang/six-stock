ALTER TABLE tradingagents_analysis_records
  ADD COLUMN IF NOT EXISTS report_uri TEXT,
  ADD COLUMN IF NOT EXISTS result_uri TEXT;

UPDATE tradingagents_analysis_records
SET report_uri = COALESCE(report_uri, result_payload->>'report_uri'),
    result_uri = COALESCE(result_uri, result_payload->>'result_uri')
WHERE result_payload IS NOT NULL
  AND (
    report_uri IS NULL
    OR result_uri IS NULL
  );