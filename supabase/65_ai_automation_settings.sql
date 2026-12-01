-- School Saathi — 65_ai_automation_settings.sql (Enterprise AI OS: permission layer)
-- Per-task automation permissions plus the global kill switch. The
-- orchestrator checks these INSIDE the loop before any automated write:
-- a task runs only when its permission allows it, and nothing automated
-- runs at all while the school is paused. Defaults are safe: a missing
-- row means 'ask' (draft for approval, never auto-send).
-- Safe to re-run (IF NOT EXISTS).

-- SERVER-ONLY tables: RLS is enabled with NO policies and NO grants to
-- anon or authenticated. Only the service_role key (Edge Functions)
-- can read or write them; any direct client access is denied by default.

-- The 8 automation task keys (kept as data, not a CHECK, so new tasks
-- can be added without a migration):
--   principal_briefing   - daily morning briefing for the principal
--   finance_reminder     - fee-due reminders to parents
--   absence_alert        - alert when a student is absent
--   homework_notice      - homework posted / due notices
--   admission_followup   - follow-up with admission enquiries
--   holiday_notice       - holiday announcements
--   academic_report      - weekly/monthly academic progress reports
--   timetable_conflict   - alert on timetable clashes / teacher absence
create table if not exists public.ss_ai_automation_settings (
  id         uuid primary key default gen_random_uuid(),
  school_id  uuid not null references public.ss_schools(id) on delete cascade,
  task_key   text not null,
  permission text not null default 'ask' check (permission in ('ask', 'always_allow', 'not_allow')),
  updated_at timestamptz not null default now(),
  unique (school_id, task_key)
);
create index if not exists idx_ss_ai_automation_settings_school
  on public.ss_ai_automation_settings (school_id);

-- One row per school. No row = not paused. Pausing stops every
-- automated task for the school (drafts already created stay as drafts).
create table if not exists public.ss_ai_automation_global (
  school_id  uuid primary key references public.ss_schools(id) on delete cascade,
  paused     boolean not null default false,
  paused_at  timestamptz,
  paused_by  text,
  updated_at timestamptz not null default now()
);

alter table public.ss_ai_automation_settings enable row level security;
alter table public.ss_ai_automation_global  enable row level security;

grant select, insert, update, delete on public.ss_ai_automation_settings to service_role;
grant select, insert, update, delete on public.ss_ai_automation_global  to service_role;
