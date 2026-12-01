-- School Saathi — 70_ai_automation_budgets.sql (Enterprise AI OS: Phase 0 "Trust the runner", item 0.5)
-- Cost guardrails: per-school / per-task run caps + warning threshold,
-- and run -> approval/task traceability (FKs from the approval and task
-- tables back to the run that created them).
-- Depends on SQL 66 (ss_ai_automation_runs) and SQL 62
-- (ss_ai_action_approvals, ss_ai_tasks). Safe to re-run
-- (IF NOT EXISTS / pg_constraint guards, repo style).
--
-- ============ CAP SEMANTICS (the runner code implements exactly this) ============
-- A row in ss_ai_automation_budgets is a cap for ONE (school_id, task_key).
-- task_key '*' is the SCHOOL-WIDE cap row; any other task_key (e.g.
-- 'principal_briefing', see SQL 65 for the 8 task keys) is a PER-TASK cap
-- row for that task in that school. unique (school_id, task_key) means a
-- school has at most one row per task, plus at most one '*' row.
--
-- 1. A ROW'S EXPLICIT VALUES ALWAYS WIN. If a row exists for
--    (school_id, task_key), the runner enforces that row's
--    max_runs_per_day / warn_at_runs, whatever they are — the code
--    defaults below do NOT apply to that (school, task).
-- 2. WHEN NO ROW EXISTS, the code defaults apply:
--      school-wide ('*'): 32 runs/day, warn at 75% (24 runs);
--      per-task:           4 runs/day, warn at 75% (3 runs).
--    "No row" means no row for that exact (school_id, task_key) AND,
--    for the per-task check, no '*' row either — the per-task default of
--    4 is the fallback only when the school has no cap row at all for
--    that task.
-- 3. A PER-TASK ROW CREATED WITHOUT EXPLICIT VALUES GETS 32 FROM THE
--    TABLE DEFAULT, NOT 4. The table default max_runs_per_day = 32
--    applies to EVERY row inserted without an explicit value, including
--    per-task rows. The code-level per-task default of 4 applies ONLY
--    when no row exists at all (rule 2). Consequence: inserting a bare
--    per-task row RAISES that task's cap from 4 to 32. To cap a single
--    task at 4, insert the row WITH max_runs_per_day = 4 (and
--    warn_at_runs = 3) explicitly — never rely on the table default.
-- 4. warn_at_runs default 24 is 75% of the table-default cap of 32.
--    If you set an explicit max_runs_per_day, set warn_at_runs
--    explicitly too (75% of your cap) — otherwise the row still warns
--    at 24 runs regardless of the cap you chose.
-- 5. A cap breach is a HARD STOP: the runner does not start the run
--    (it logs a 'skipped' run row). Crossing warn_at_runs only warns
--    (surfaced in Settings / Usage); it does not stop runs.
-- ================================================================================
--
-- SERVER-ONLY table (mirrors SQL 66): RLS enabled with NO policies and
-- NO grants to anon or authenticated. Only the service_role key (Edge
-- Functions) can read or write it; any direct client access is denied by
-- default. The school owner never edits caps directly — caps change only
-- through server-side code / a future admin flow.
--
-- Verified against 62_ai_foundation.sql before writing: neither
-- ss_ai_action_approvals nor ss_ai_tasks has a run_id column yet, so both
-- get one here. Both tables keep their existing owner-only RLS policies
-- and authenticated grants unchanged — run_id is a nullable link column
-- only; it grants nothing and exposes nothing new.
--
-- ROLLBACK (no user data is touched — budgets are config rows, run_id is
-- a nullable link; dropping them loses no school records):
--   drop table if exists public.ss_ai_automation_budgets;
--   alter table public.ss_ai_action_approvals drop constraint if exists fk_ss_ai_action_approvals_run_id;
--   alter table public.ss_ai_action_approvals drop column if exists run_id;
--   alter table public.ss_ai_tasks drop constraint if exists fk_ss_ai_tasks_run_id;
--   alter table public.ss_ai_tasks drop column if exists run_id;

-- (a) Budgets table: per-school / per-task run caps.
create table if not exists public.ss_ai_automation_budgets (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.ss_schools(id) on delete cascade,
  task_key        text not null default '*',
  max_runs_per_day integer not null default 32 check (max_runs_per_day > 0),
  warn_at_runs    integer not null default 24 check (warn_at_runs >= 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (school_id, task_key)
);
create index if not exists idx_ss_ai_automation_budgets_school
  on public.ss_ai_automation_budgets (school_id);

alter table public.ss_ai_automation_budgets enable row level security;

grant select, insert, update, delete on public.ss_ai_automation_budgets to service_role;

-- (b) run_id on ss_ai_action_approvals: which automation run created
-- this approval (nullable — approvals from the chat flow have no run).
-- ON DELETE SET NULL: deleting a run row never deletes the approval;
-- the link just clears, so the approval stays reviewable.
alter table public.ss_ai_action_approvals
  add column if not exists run_id uuid;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'fk_ss_ai_action_approvals_run_id'
      and conrelid = 'public.ss_ai_action_approvals'::regclass
  ) then
    alter table public.ss_ai_action_approvals
      add constraint fk_ss_ai_action_approvals_run_id
      foreign key (run_id) references public.ss_ai_automation_runs(id)
      on delete set null;
  end if;
end $$;
create index if not exists idx_ss_ai_action_approvals_run_id
  on public.ss_ai_action_approvals (run_id);

-- (b) run_id on ss_ai_tasks: which automation run created this task
-- (nullable — tasks from the chat flow have no run). Same SET NULL rule.
alter table public.ss_ai_tasks
  add column if not exists run_id uuid;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'fk_ss_ai_tasks_run_id'
      and conrelid = 'public.ss_ai_tasks'::regclass
  ) then
    alter table public.ss_ai_tasks
      add constraint fk_ss_ai_tasks_run_id
      foreign key (run_id) references public.ss_ai_automation_runs(id)
      on delete set null;
  end if;
end $$;
create index if not exists idx_ss_ai_tasks_run_id
  on public.ss_ai_tasks (run_id);
