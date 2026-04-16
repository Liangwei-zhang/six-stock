-- 2026-04 distribution foundation migration
-- 用法：psql "$DATABASE_URL" -f server/db/migrate_2026_04_distribution_foundation.sql

BEGIN;

DO $$
BEGIN
  CREATE TYPE message_outbox_status AS ENUM ('shadowed','pending','processing','processed','failed');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE receipt_follow_up_status AS ENUM ('none','pending','claimed','resolved');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS push_subscriptions (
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
  extra        JSONB DEFAULT '{}'::jsonb
);

ALTER TABLE push_subscriptions
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'webpush',
  ADD COLUMN IF NOT EXISTS public_key TEXT,
  ADD COLUMN IF NOT EXISTS auth_key TEXT,
  ADD COLUMN IF NOT EXISTS user_agent TEXT,
  ADD COLUMN IF NOT EXISTS locale TEXT,
  ADD COLUMN IF NOT EXISTS timezone TEXT,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS extra JSONB DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_user_device
  ON push_subscriptions (user_id, device_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_active
  ON push_subscriptions (user_id, last_seen_at DESC)
  WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_provider_active
  ON push_subscriptions (provider, last_seen_at DESC)
  WHERE is_active = true;

CREATE TABLE IF NOT EXISTS message_outbox (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_system TEXT NOT NULL DEFAULT 'stock',
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal_id     UUID,
  trade_id      UUID,
  status        message_outbox_status NOT NULL DEFAULT 'shadowed',
  channels      TEXT[] NOT NULL DEFAULT '{}'::text[],
  payload       JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempts      SMALLINT NOT NULL DEFAULT 0,
  locked_by     TEXT,
  locked_at     TIMESTAMPTZ,
  last_error    TEXT,
  processed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE message_outbox
  ADD COLUMN IF NOT EXISTS source_system TEXT NOT NULL DEFAULT 'stock',
  ADD COLUMN IF NOT EXISTS trade_id UUID,
  ADD COLUMN IF NOT EXISTS status message_outbox_status NOT NULL DEFAULT 'shadowed',
  ADD COLUMN IF NOT EXISTS channels TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS attempts SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_by TEXT,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_error TEXT,
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_message_outbox_status_created
  ON message_outbox (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_message_outbox_user_created
  ON message_outbox (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_message_outbox_locked
  ON message_outbox (locked_by, locked_at)
  WHERE status = 'processing';

CREATE TABLE IF NOT EXISTS message_receipts (
  id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id       UUID,
  user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal_id             UUID REFERENCES signals(id) ON DELETE SET NULL,
  trade_id              UUID REFERENCES trade_log(id) ON DELETE SET NULL,
  source_system         TEXT NOT NULL DEFAULT 'stock',
  message_type          TEXT NOT NULL,
  channels              TEXT[] NOT NULL DEFAULT '{}'::text[],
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

ALTER TABLE message_receipts
  ADD COLUMN IF NOT EXISTS trade_id UUID REFERENCES trade_log(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_system TEXT NOT NULL DEFAULT 'stock',
  ADD COLUMN IF NOT EXISTS channels TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS manual_follow_up_status receipt_follow_up_status NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS manual_follow_up_assignee TEXT,
  ADD COLUMN IF NOT EXISTS manual_follow_up_claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS manual_follow_up_note TEXT,
  ADD COLUMN IF NOT EXISTS manual_follow_up_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_delivery_channel TEXT,
  ADD COLUMN IF NOT EXISTS last_delivery_status TEXT NOT NULL DEFAULT 'queued',
  ADD COLUMN IF NOT EXISTS last_delivery_error TEXT,
  ADD COLUMN IF NOT EXISTS last_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS escalation_level INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_escalated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS idx_message_receipts_notification
  ON message_receipts (notification_id)
  WHERE notification_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_message_receipts_user_created
  ON message_receipts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_message_receipts_ack_pending
  ON message_receipts (ack_required, acknowledged_at, ack_deadline_at)
  WHERE ack_required = true AND acknowledged_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_message_receipts_delivery_status
  ON message_receipts (last_delivery_status, last_sent_at DESC);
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