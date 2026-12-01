-- School Saathi — 64_ai_memory.sql (Enterprise AI OS: memory layer)
-- Durable per-school memory for the base core: facts, preferences and
-- decisions the orchestrator reads BEFORE acting and updates AFTER
-- acting, so the AI remembers a school across conversations instead of
-- starting from zero every time. Short-term conversation context lives
-- in ss_ai_conversations / ss_ai_messages (SQL 62); this table is the
-- long-term store. One row per (school, kind, key); upsert on conflict.
-- Safe to re-run (IF NOT EXISTS / IF NOT EXISTS).

-- SERVER-ONLY table: RLS is enabled with NO policies and NO grants to
-- anon or authenticated. Only the service_role key (Edge Functions)
-- can read or write it; any direct client access is denied by default.
create table if not exists public.ss_ai_memory (
  id         uuid primary key default gen_random_uuid(),
  school_id  uuid not null references public.ss_schools(id) on delete cascade,
  kind       text not null check (kind in ('fact', 'preference', 'decision', 'note')),
  key        text not null,
  value      text not null,
  source     text not null default 'chat',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id, kind, key)
);
create index if not exists idx_ss_ai_memory_school_kind
  on public.ss_ai_memory (school_id, kind);

alter table public.ss_ai_memory enable row level security;

grant select, insert, update, delete on public.ss_ai_memory to service_role;
