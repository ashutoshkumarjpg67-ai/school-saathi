-- School Saathi — 66_ai_automation_runs.sql (Enterprise AI OS: automation audit log)
-- Append-only record of every automation run (one row per run): what
-- ran, when, whether it succeeded, failed, was skipped by permission,
-- or only created a draft for approval — plus token usage and estimated
-- cost so Settings / Usage can show the true cost of automation.
-- The idempotency_key lets the runner retry safely: re-running with the
-- same key must not send/act twice. It is nullable, and PostgreSQL
-- allows multiple NULLs in a unique constraint, so runs without a key
-- (e.g. manual drafts) are never blocked by each other.
-- Safe to re-run (IF NOT EXISTS / IF NOT EXISTS).

-- SERVER-ONLY table: RLS is enabled with NO policies and NO grants to
-- anon or authenticated. Only the service_role key (Edge Functions)
-- can read or write it; any direct client access is denied by default.
create table if not exists public.ss_ai_automation_runs (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.ss_schools(id) on delete cascade,
  task_key        text not null,
  run_at          timestamptz not null default now(),
  status          text not null check (status in ('ok', 'failed', 'skipped', 'draft_created')),
  details_json    jsonb not null default '{}'::jsonb,
  idempotency_key text,
  tokens_in       integer not null default 0 check (tokens_in >= 0),
  tokens_out      integer not null default 0 check (tokens_out >= 0),
  est_cost_usd    numeric not null default 0,
  unique (idempotency_key)
);
create index if not exists idx_ss_ai_automation_runs_school_run
  on public.ss_ai_automation_runs (school_id, run_at desc);

alter table public.ss_ai_automation_runs enable row level security;

grant select, insert, update, delete on public.ss_ai_automation_runs to service_role;
