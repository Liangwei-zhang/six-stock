-- 2026-04 message_receipts_archive monthly partition migration
-- 用法：psql "$DATABASE_URL" -f server/db/migrate_2026_04_message_receipts_archive_partitioning.sql

BEGIN;

DO $$
BEGIN
  CREATE TYPE receipt_follow_up_status AS ENUM ('none','pending','claimed','resolved');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
DECLARE
  archive_regclass REGCLASS;
  archive_is_partitioned BOOLEAN := false;
BEGIN
  SELECT to_regclass('public.message_receipts_archive') INTO archive_regclass;

  IF archive_regclass IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM pg_partitioned_table
      WHERE partrelid = archive_regclass
    )
      INTO archive_is_partitioned;
  END IF;

  IF archive_regclass IS NULL THEN
    EXECUTE $create_archive$
      CREATE TABLE public.message_receipts_archive (
        id                          BIGINT NOT NULL,
        notification_id             UUID,
        user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        signal_id                   UUID REFERENCES signals(id) ON DELETE SET NULL,
        trade_id                    UUID REFERENCES trade_log(id) ON DELETE SET NULL,
        source_system               TEXT NOT NULL DEFAULT 'stock',
        message_type                TEXT NOT NULL,
        channels                    TEXT[] NOT NULL DEFAULT '{}'::text[],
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
      ) PARTITION BY RANGE (archived_at)
    $create_archive$;
  ELSIF NOT archive_is_partitioned THEN
    IF to_regclass('public.message_receipts_archive_legacy') IS NOT NULL THEN
      RAISE EXCEPTION 'message_receipts_archive_legacy already exists, please inspect migration state before rerunning';
    END IF;

    EXECUTE 'ALTER TABLE public.message_receipts_archive RENAME TO message_receipts_archive_legacy';

    EXECUTE $create_archive$
      CREATE TABLE public.message_receipts_archive (
        id                          BIGINT NOT NULL,
        notification_id             UUID,
        user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        signal_id                   UUID REFERENCES signals(id) ON DELETE SET NULL,
        trade_id                    UUID REFERENCES trade_log(id) ON DELETE SET NULL,
        source_system               TEXT NOT NULL DEFAULT 'stock',
        message_type                TEXT NOT NULL,
        channels                    TEXT[] NOT NULL DEFAULT '{}'::text[],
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
      ) PARTITION BY RANGE (archived_at)
    $create_archive$;
  END IF;
END $$;

DO $$
DECLARE
  legacy_start DATE;
  legacy_end DATE;
  partition_cursor DATE := date_trunc('month', now())::date;
  partition_end DATE := (date_trunc('month', now()) + interval '8 months')::date;
  partition_name TEXT;
BEGIN
  IF to_regclass('public.message_receipts_archive_legacy') IS NOT NULL THEN
    SELECT date_trunc('month', MIN(archived_at))::date,
           date_trunc('month', MAX(archived_at))::date
      INTO legacy_start, legacy_end
      FROM public.message_receipts_archive_legacy;

    IF legacy_start IS NOT NULL AND legacy_start < partition_cursor THEN
      partition_cursor := legacy_start;
    END IF;

    IF legacy_end IS NOT NULL AND legacy_end > partition_end THEN
      partition_end := legacy_end;
    END IF;
  END IF;

  WHILE partition_cursor <= partition_end LOOP
    partition_name := format(
      'message_receipts_archive_%s',
      to_char(partition_cursor, 'YYYY_MM')
    );

    IF to_regclass(format('public.%I', partition_name)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE public.%I PARTITION OF public.message_receipts_archive FOR VALUES FROM (%L) TO (%L)',
        partition_name,
        partition_cursor::text,
        (partition_cursor + interval '1 month')::date::text
      );
    END IF;

    partition_cursor := (partition_cursor + interval '1 month')::date;
  END LOOP;

  IF to_regclass('public.message_receipts_archive_default') IS NULL THEN
    EXECUTE 'CREATE TABLE public.message_receipts_archive_default PARTITION OF public.message_receipts_archive DEFAULT';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_message_receipts_archive_notification_user
  ON message_receipts_archive (notification_id, user_id, created_at DESC)
  WHERE notification_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_message_receipts_archive_user_created
  ON message_receipts_archive (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_message_receipts_archive_archived_at
  ON message_receipts_archive (archived_at DESC);

DO $$
BEGIN
  IF to_regclass('public.message_receipts_archive_legacy') IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.message_receipts_archive (
    id,
    notification_id,
    user_id,
    signal_id,
    trade_id,
    source_system,
    message_type,
    channels,
    ack_required,
    ack_deadline_at,
    opened_at,
    acknowledged_at,
    manual_follow_up_status,
    manual_follow_up_assignee,
    manual_follow_up_claimed_at,
    manual_follow_up_note,
    manual_follow_up_updated_at,
    last_delivery_channel,
    last_delivery_status,
    last_delivery_error,
    last_sent_at,
    escalation_level,
    last_escalated_at,
    created_at,
    updated_at,
    archived_at
  )
  SELECT
    id,
    notification_id,
    user_id,
    signal_id,
    trade_id,
    source_system,
    message_type,
    channels,
    ack_required,
    ack_deadline_at,
    opened_at,
    acknowledged_at,
    manual_follow_up_status,
    manual_follow_up_assignee,
    manual_follow_up_claimed_at,
    manual_follow_up_note,
    manual_follow_up_updated_at,
    last_delivery_channel,
    last_delivery_status,
    last_delivery_error,
    last_sent_at,
    escalation_level,
    last_escalated_at,
    created_at,
    updated_at,
    COALESCE(archived_at, updated_at, created_at, now()) AS archived_at
  FROM public.message_receipts_archive_legacy
  ORDER BY COALESCE(archived_at, updated_at, created_at, now()), id;

  DROP TABLE public.message_receipts_archive_legacy;
END $$;

COMMIT;