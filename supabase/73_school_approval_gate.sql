-- 73_school_approval_gate.sql — One-time Super Admin approval gate for new school registrations (v192)
--
-- Adds approved (default false) and approved_at to public.ss_schools.
-- All existing schools already on the platform are marked approved = true
-- so no existing school is ever interrupted.
-- New schools created via signup start with approved = false and cannot
-- log in until a verified Super Admin approves them ONCE via admin-approve-school.

alter table public.ss_schools
  add column if not exists approved boolean not null default false,
  add column if not exists approved_at timestamptz;

update public.ss_schools
  set approved = true,
      approved_at = coalesce(approved_at, now())
  where approved = false;
