-- School Saathi — 62_ai_foundation.sql (Phase 2: Enterprise AI OS Foundation)
-- Adds 6 tenant-isolated AI tables reusing public.ss_schools(id) as the canonical
-- school tenant key. All tables enforce PostgreSQL Row Level Security (owner-only
-- via ss_school_owner(school_id) = (select auth.uid()) OR is_ss_admin()).
-- Non-admin roles (teacher, staff, principal, accountant, parent) access AI
-- strictly through server-side Edge Functions using verified session tokens.
-- Safe to re-run (IF NOT EXISTS / DROP POLICY IF EXISTS).

create table if not exists public.ss_ai_conversations (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.ss_schools(id) on delete cascade,
  actor_role   text not null check (actor_role in ('school','superadmin','principal','accountant','staff','teacher','parent')),
  actor_id     text not null,
  title        text not null default 'New Conversation',
  active_agent text not null default 'principal',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists idx_ss_ai_conv_school_actor
  on public.ss_ai_conversations (school_id, actor_id, updated_at desc);

create table if not exists public.ss_ai_messages (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.ss_schools(id) on delete cascade,
  conversation_id uuid not null references public.ss_ai_conversations(id) on delete cascade,
  sender          text not null check (sender in ('user','assistant','system')),
  agent_name      text not null default 'orchestrator',
  content         text not null,
  structured_json jsonb,
  tool_calls_json jsonb,
  tokens_in       integer not null default 0 check (tokens_in >= 0),
  tokens_out      integer not null default 0 check (tokens_out >= 0),
  latency_ms      integer not null default 0 check (latency_ms >= 0),
  created_at      timestamptz not null default now()
);
create index if not exists idx_ss_ai_msg_conv
  on public.ss_ai_messages (conversation_id, created_at asc);
create index if not exists idx_ss_ai_msg_school
  on public.ss_ai_messages (school_id, created_at desc);

create table if not exists public.ss_ai_action_approvals (
  id                uuid primary key default gen_random_uuid(),
  school_id         uuid not null references public.ss_schools(id) on delete cascade,
  conversation_id   uuid references public.ss_ai_conversations(id) on delete set null,
  requested_by_role text not null,
  requested_by_id   text not null,
  agent_name        text not null,
  action_type       text not null,
  target_table      text not null,
  preview_summary   text not null,
  payload_json      jsonb not null default '{}'::jsonb,
  idempotency_key   text not null unique,
  status            text not null default 'pending' check (status in ('pending','approved','rejected','executed','rolled_back','failed')),
  reviewed_by_id    text,
  reviewed_at       timestamptz,
  executed_at       timestamptz,
  execution_result  jsonb,
  rollback_payload  jsonb,
  created_at        timestamptz not null default now()
);
create index if not exists idx_ss_ai_appr_school_status
  on public.ss_ai_action_approvals (school_id, status, created_at desc);

create table if not exists public.ss_ai_tasks (
  id                     uuid primary key default gen_random_uuid(),
  school_id              uuid not null references public.ss_schools(id) on delete cascade,
  title                  text not null,
  description            text not null default '',
  assigned_to_role       text not null default 'school',
  priority               text not null default 'medium' check (priority in ('low','medium','high')),
  due_date               date,
  status                 text not null default 'open' check (status in ('open','in_progress','done','cancelled')),
  created_by_agent       text not null default 'operations',
  source_conversation_id uuid references public.ss_ai_conversations(id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index if not exists idx_ss_ai_tasks_school_status
  on public.ss_ai_tasks (school_id, status, due_date);

create table if not exists public.ss_ai_usage_logs (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.ss_schools(id) on delete cascade,
  actor_role   text not null,
  actor_id     text not null,
  agent_name   text not null,
  model        text not null,
  tokens_in    integer not null default 0 check (tokens_in >= 0),
  tokens_out   integer not null default 0 check (tokens_out >= 0),
  est_cost_usd numeric(10,6) not null default 0,
  latency_ms   integer not null default 0 check (latency_ms >= 0),
  status       text not null default 'ok',
  created_at   timestamptz not null default now()
);
create index if not exists idx_ss_ai_usage_school_time
  on public.ss_ai_usage_logs (school_id, created_at desc);

create table if not exists public.ss_ai_audit_logs (
  id                    uuid primary key default gen_random_uuid(),
  school_id             uuid not null references public.ss_schools(id) on delete cascade,
  actor_role            text not null,
  actor_id              text not null,
  agent_name            text not null,
  event_type            text not null,
  prompt_injection_flag boolean not null default false,
  redaction_applied     boolean not null default true,
  details_json          jsonb not null default '{}'::jsonb,
  created_at            timestamptz not null default now()
);
create index if not exists idx_ss_ai_audit_school_time
  on public.ss_ai_audit_logs (school_id, created_at desc);

-- Enable RLS on all 6 AI tables
alter table public.ss_ai_conversations    enable row level security;
alter table public.ss_ai_messages         enable row level security;
alter table public.ss_ai_action_approvals enable row level security;
alter table public.ss_ai_tasks            enable row level security;
alter table public.ss_ai_usage_logs       enable row level security;
alter table public.ss_ai_audit_logs       enable row level security;

-- Owner-only tenant isolation policies (matching 02_rls.sql pattern)
drop policy if exists ss_owner_all_ss_ai_conversations on public.ss_ai_conversations;
create policy ss_owner_all_ss_ai_conversations on public.ss_ai_conversations
  for all to authenticated
  using (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin());

drop policy if exists ss_owner_all_ss_ai_messages on public.ss_ai_messages;
create policy ss_owner_all_ss_ai_messages on public.ss_ai_messages
  for all to authenticated
  using (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin());

drop policy if exists ss_owner_all_ss_ai_action_approvals on public.ss_ai_action_approvals;
create policy ss_owner_all_ss_ai_action_approvals on public.ss_ai_action_approvals
  for all to authenticated
  using (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin());

drop policy if exists ss_owner_all_ss_ai_tasks on public.ss_ai_tasks;
create policy ss_owner_all_ss_ai_tasks on public.ss_ai_tasks
  for all to authenticated
  using (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin());

drop policy if exists ss_owner_all_ss_ai_usage_logs on public.ss_ai_usage_logs;
create policy ss_owner_all_ss_ai_usage_logs on public.ss_ai_usage_logs
  for all to authenticated
  using (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin());

drop policy if exists ss_owner_all_ss_ai_audit_logs on public.ss_ai_audit_logs;
create policy ss_owner_all_ss_ai_audit_logs on public.ss_ai_audit_logs
  for all to authenticated
  using (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin());

grant select, insert, update, delete on public.ss_ai_conversations    to authenticated;
grant select, insert, update, delete on public.ss_ai_messages         to authenticated;
grant select, insert, update, delete on public.ss_ai_action_approvals to authenticated;
grant select, insert, update, delete on public.ss_ai_tasks            to authenticated;
grant select, insert, update, delete on public.ss_ai_usage_logs       to authenticated;
grant select, insert, update, delete on public.ss_ai_audit_logs       to authenticated;

grant select, insert, update, delete on public.ss_ai_conversations, public.ss_ai_messages, public.ss_ai_action_approvals, public.ss_ai_tasks, public.ss_ai_usage_logs, public.ss_ai_audit_logs to service_role;
