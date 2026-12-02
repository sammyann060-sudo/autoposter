ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS retry_after TIMESTAMPTZ;
ALTER TABLE scheduled_posts ENABLE ROW LEVEL SECURITY;
INSERT INTO schema_migrations(version) VALUES ('003_supabase_scheduler.sql') ON CONFLICT (version) DO NOTHING;
