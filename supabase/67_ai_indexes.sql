-- School Saathi — 67_ai_indexes.sql (Enterprise AI OS: index audit for the AI tables)
-- AUDIT RESULT: every index requested for the existing AI tables already
-- exists in 62_ai_foundation.sql, so this file creates NO new index.
-- The five CREATE INDEX IF NOT EXISTS statements below repeat the
-- existing definitions under their existing names, so re-running this
-- file is a verified no-op. Deliberately NOT creating the same columns
-- under new names (e.g. idx_ai_usage_school_created): that would create
-- true duplicate indexes — same columns, extra write cost on every
-- insert, zero query benefit.
--
-- Requested name                      -> already exists as (SQL 62)
--   idx_ai_usage_school_created       -> idx_ss_ai_usage_school_time
--                                        on ss_ai_usage_logs (school_id, created_at desc)
--   idx_ai_conversations_school_actor -> idx_ss_ai_conv_school_actor
--                                        on ss_ai_conversations (school_id, actor_id, updated_at desc)
--   idx_ai_messages_conversation      -> idx_ss_ai_msg_conv
--                                        on ss_ai_messages (conversation_id, created_at asc)
--   idx_ai_approvals_school_status    -> idx_ss_ai_appr_school_status
--                                        on ss_ai_action_approvals (school_id, status, created_at desc)
--   idx_ai_tasks_school_status        -> idx_ss_ai_tasks_school_status
--                                        on ss_ai_tasks (school_id, status, due_date);
--                                        the (school_id, status) prefix of this
--                                        index already serves (school_id, status)
--                                        lookups, so no narrower index is needed.
-- ss_ai_audit_logs is not listed above: it already has
-- idx_ss_ai_audit_school_time on (school_id, created_at desc) in SQL 62.
-- Safe to re-run (IF NOT EXISTS).

create index if not exists idx_ss_ai_usage_school_time
  on public.ss_ai_usage_logs (school_id, created_at desc);

create index if not exists idx_ss_ai_conv_school_actor
  on public.ss_ai_conversations (school_id, actor_id, updated_at desc);

create index if not exists idx_ss_ai_msg_conv
  on public.ss_ai_messages (conversation_id, created_at asc);

create index if not exists idx_ss_ai_appr_school_status
  on public.ss_ai_action_approvals (school_id, status, created_at desc);

create index if not exists idx_ss_ai_tasks_school_status
  on public.ss_ai_tasks (school_id, status, due_date);
