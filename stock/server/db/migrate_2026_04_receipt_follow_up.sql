-- 2026-04 receipt follow-up migration
-- 用法：psql "$DATABASE_URL" -f server/db/migrate_2026_04_receipt_follow_up.sql

BEGIN;

DO $$
BEGIN
  CREATE TYPE receipt_follow_up_status AS ENUM ('none','pending','claimed','resolved');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE message_receipts
  ADD COLUMN IF NOT EXISTS manual_follow_up_status receipt_follow_up_status NOT NULL DEFAULT 'none';

ALTER TABLE message_receipts
  ADD COLUMN IF NOT EXISTS manual_follow_up_assignee TEXT;

ALTER TABLE message_receipts
  ADD COLUMN IF NOT EXISTS manual_follow_up_claimed_at TIMESTAMPTZ;

ALTER TABLE message_receipts
  ADD COLUMN IF NOT EXISTS manual_follow_up_note TEXT;

ALTER TABLE message_receipts
  ADD COLUMN IF NOT EXISTS manual_follow_up_updated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_message_receipts_manual_follow_up
  ON message_receipts (manual_follow_up_status, ack_deadline_at ASC, created_at DESC)
  WHERE manual_follow_up_status <> 'none';

UPDATE message_receipts
SET manual_follow_up_status = 'pending',
    manual_follow_up_updated_at = COALESCE(manual_follow_up_updated_at, now()),
    updated_at = now()
WHERE ack_required = true
  AND acknowledged_at IS NULL
  AND ack_deadline_at IS NOT NULL
  AND ack_deadline_at <= now()
  AND manual_follow_up_status = 'none';

COMMIT;