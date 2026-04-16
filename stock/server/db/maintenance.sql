-- ═══════════════════════════════════════════════════════════════
-- 分區維護腳本 — 每月月底由 cron 或 CI 執行
-- 用法：psql $DATABASE_URL -f server/db/maintenance.sql
-- ═══════════════════════════════════════════════════════════════

-- ① 為下一個月建立 notifications 分區（若已存在則忽略）
DO $$
DECLARE
  next_month  DATE := date_trunc('month', now()) + interval '1 month';
  table_name  TEXT := 'notifications_' || to_char(next_month, 'YYYY_MM');
  from_val    TEXT := to_char(next_month, 'YYYY-MM-01');
  to_val      TEXT := to_char(next_month + interval '1 month', 'YYYY-MM-01');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE relname = table_name AND relkind = 'r'
  ) THEN
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF notifications FOR VALUES FROM (%L) TO (%L)',
      table_name, from_val, to_val
    );
    RAISE NOTICE 'Created partition: %', table_name;
  ELSE
    RAISE NOTICE 'Partition already exists: %', table_name;
  END IF;
END $$;

-- ② 為下一個月建立 user_events 分區（若已存在則忽略）
DO $$
DECLARE
  next_month  DATE := date_trunc('month', now()) + interval '1 month';
  table_name  TEXT := 'user_events_' || to_char(next_month, 'YYYY_MM');
  from_val    TEXT := to_char(next_month, 'YYYY-MM-01');
  to_val      TEXT := to_char(next_month + interval '1 month', 'YYYY-MM-01');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE relname = table_name AND relkind = 'r'
  ) THEN
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF user_events FOR VALUES FROM (%L) TO (%L)',
      table_name, from_val, to_val
    );
    RAISE NOTICE 'Created partition: %', table_name;
  ELSE
    RAISE NOTICE 'Partition already exists: %', table_name;
  END IF;
END $$;

-- ③ 清理過期 email_codes（超過 1 天的已使用/過期記錄）
DELETE FROM email_codes
WHERE expires_at < now() - interval '1 day';

-- ④ 清理過期 sessions
DELETE FROM sessions
WHERE expires_at < now();

-- ⑤ 將過期 pending trade_log 標記為 expired
UPDATE trade_log
SET status = 'expired'
WHERE status = 'pending' AND expires_at < now();

-- ⑥ 清理 3 個月前的已完成/失敗 email_queue
DELETE FROM email_queue
WHERE status IN ('sent', 'failed')
  AND created_at < now() - interval '3 months';

-- ⑦ 清理 30 天前的 shadowed/processed message_outbox
DELETE FROM message_outbox
WHERE status IN ('shadowed', 'processed')
  AND created_at < now() - interval '30 days';

-- ⑧ 清理 90 天前的 inactive push_subscriptions
DELETE FROM push_subscriptions
WHERE is_active = false
  AND last_seen_at < now() - interval '90 days';
