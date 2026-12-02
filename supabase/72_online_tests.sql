-- 72_online_tests.sql — Online Tests & Student Submissions (v189)
--
-- Two tenant-scoped tables:
--   1. public.ss_online_tests — tests created by School Admin / Teacher
--      with JSONB questions (MCQ, Fill-in-the-blank, True/False),
--      duration, status (Draft / Published / Closed), and bulk import support.
--   2. public.ss_test_submissions — student attempts with answers JSONB,
--      auto-graded score, total_marks, and submitted_at timestamp.
--
-- Both tables follow the exact owner-only RLS pattern of ss_timetable (SQL 55),
-- with authenticated + service_role grants and covering indexes on school_id.

create table if not exists public.ss_online_tests (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.ss_schools (id) on delete cascade,
  local_id text not null,
  title text not null,
  cls text not null,
  subject text not null default '',
  duration_min smallint not null default 30 check (duration_min between 1 and 300),
  total_marks integer not null default 0 check (total_marks >= 0),
  status text not null default 'Draft' check (status in ('Draft', 'Published', 'Closed')),
  questions jsonb not null default '[]'::jsonb,
  created_by text not null default '',
  due_date text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists ss_online_tests_school_idx on public.ss_online_tests (school_id);
create index if not exists ss_online_tests_cls_status_idx on public.ss_online_tests (school_id, cls, status);

alter table public.ss_online_tests enable row level security;

drop policy if exists ss_owner_all_ss_online_tests on public.ss_online_tests;
create policy ss_owner_all_ss_online_tests on public.ss_online_tests
  for all to authenticated
  using (public.ss_school_owner(school_id) = auth.uid() or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = auth.uid() or public.is_ss_admin());

grant select, insert, update, delete on public.ss_online_tests to authenticated;
grant select, insert, update, delete on public.ss_online_tests to service_role;

create table if not exists public.ss_test_submissions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.ss_schools (id) on delete cascade,
  local_id text not null,
  test_local_id text not null,
  student_local_id text not null,
  student_name text not null default '',
  cls text not null default '',
  answers jsonb not null default '{}'::jsonb,
  score integer not null default 0,
  total_marks integer not null default 0,
  submitted_at timestamptz not null default now()
);
create index if not exists ss_test_submissions_school_idx on public.ss_test_submissions (school_id);
create index if not exists ss_test_submissions_test_idx on public.ss_test_submissions (school_id, test_local_id);

alter table public.ss_test_submissions enable row level security;

drop policy if exists ss_owner_all_ss_test_submissions on public.ss_test_submissions;
create policy ss_owner_all_ss_test_submissions on public.ss_test_submissions
  for all to authenticated
  using (public.ss_school_owner(school_id) = auth.uid() or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = auth.uid() or public.is_ss_admin());

grant select, insert, update, delete on public.ss_test_submissions to authenticated;
grant select, insert, update, delete on public.ss_test_submissions to service_role;
