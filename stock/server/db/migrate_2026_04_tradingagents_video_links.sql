ALTER TABLE tradingagents_analysis_records
  ADD COLUMN IF NOT EXISTS youtube_video_id TEXT,
  ADD COLUMN IF NOT EXISTS youtube_url TEXT;

UPDATE tradingagents_analysis_records
SET youtube_video_id = COALESCE(youtube_video_id, result_payload->>'youtube_video_id'),
    youtube_url = COALESCE(youtube_url, result_payload->>'youtube_url')
WHERE result_payload IS NOT NULL
  AND (
    youtube_video_id IS NULL
    OR youtube_url IS NULL
  );
