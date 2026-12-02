-- School Saathi — 71_scan_fixes.sql
-- Resolves Supabase Performance Advisor lints found in the v186 full-app scan:
--   1. Covering indexes for 3 unindexed foreign keys on AI/RAG tables (lint 0001).
--   2. Removes duplicate permissive SELECT policies on ss_platform_settings (lint 0006)
--      while preserving SQL 25's no-DELETE protection for admins.
-- Safe to re-run (IF NOT EXISTS / DROP POLICY IF EXISTS).

create index if not exists idx_ss_ai_appr_conv
  on public.ss_ai_action_approvals (conversation_id)
  where conversation_id is not null;

create index if not exists idx_ss_ai_tasks_source_conv
  on public.ss_ai_tasks (source_conversation_id)
  where source_conversation_id is not null;

create index if not exists idx_ss_doc_chunks_doc_id
  on public.ss_school_document_chunks (document_id);

-- ss_settings_public_read already grants SELECT to both anon and authenticated;
-- keep INSERT and UPDATE admin-only, and never allow DELETE on ss_platform_settings.
drop policy if exists ss_settings_admin_write on public.ss_platform_settings;
drop policy if exists ss_settings_admin_select on public.ss_platform_settings;
drop policy if exists ss_settings_admin_insert on public.ss_platform_settings;
drop policy if exists ss_settings_admin_update on public.ss_platform_settings;

create policy ss_settings_admin_insert on public.ss_platform_settings
  for insert to authenticated
  with check (public.is_ss_admin());

create policy ss_settings_admin_update on public.ss_platform_settings
  for update to authenticated
  using (public.is_ss_admin())
  with check (public.is_ss_admin());
