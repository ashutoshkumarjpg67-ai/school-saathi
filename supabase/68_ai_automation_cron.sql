-- 68_ai_automation_cron.sql — pg_cron schedules for the AI automation runner (Phase 2)
-- Project: School Saathi (bsjqeeeemwimzldrehpw). Run ONLY against this project.
-- Idempotent: safe to re-run (cron.schedule upserts by job name; Vault secret
-- is created only if missing).
--
-- ============ DEPLOY CHECKLIST (do these in order) ============
-- 1. Run migrations 64–67 first (ss_ai_memory, settings, runs, indexes).
-- 2. Enable extensions in Supabase Dashboard -> Database -> Extensions:
--    pg_cron and pg_net (both required for the schedules below).
-- 3. This file creates the Vault secret 'automation_secret' (random UUID).
--    Read it back once:
--      select decrypted_secret from vault.decrypted_secrets where name = 'automation_secret';
--    Then set the SAME value as the Edge Function secret (Supabase CLI):
--      npx supabase secrets set AUTOMATION_SECRET=<value> --project-ref bsjqeeeemwimzldrehpw
--    The runner refuses every call until AUTOMATION_SECRET is set (fail closed).
-- 4. Deploy the function:
--      npx supabase functions deploy ai-automation-runner --project-ref bsjqeeeemwimzldrehpw
-- 5. Verify with a manual run (replace <secret>):
--      curl -X POST https://bsjqeeeemwimzldrehpw.supabase.co/functions/v1/ai-automation-runner \
--        -H 'Content-Type: application/json' -H 'x-automation-secret: <secret>' \
--        -d '{"taskKeys":["principal_briefing"]}'
--    Then check: select * from ss_ai_automation_runs order by run_at desc limit 5;
--    and Approvals -> AI Tasks in the app for the briefing draft.
-- 6. Cron times (UTC trap — 9 AM IST = 03:30 UTC; 6 PM IST = 12:30 UTC):
--    morning 03:30 UTC (09:00 IST): briefing + absence + finance reminders
--    evening 12:30 UTC (18:00 IST): homework, admission, holiday, academic, timetable
-- ==============================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Shared secret for cron -> runner authentication (created once, random).
do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'automation_secret') then
    perform vault.create_secret(
      gen_random_uuid()::text,
      'automation_secret',
      'Shared secret for the ai-automation-runner cron trigger (pg_cron -> Edge Function). Must match the AUTOMATION_SECRET Edge Function secret.'
    );
  end if;
end $$;

-- Morning batch: 03:30 UTC = 09:00 IST every day.
select cron.schedule(
  'ai-automation-morning',
  '30 3 * * *',
  $$
  select net.http_post(
    url := 'https://bsjqeeeemwimzldrehpw.supabase.co/functions/v1/ai-automation-runner',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-automation-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'automation_secret')
    ),
    body := jsonb_build_object('taskKeys', array['principal_briefing', 'absence_alert', 'finance_reminder']),
    timeout_milliseconds := 55000
  );
  $$
);

-- Evening batch: 12:30 UTC = 18:00 IST every day.
select cron.schedule(
  'ai-automation-evening',
  '30 12 * * *',
  $$
  select net.http_post(
    url := 'https://bsjqeeeemwimzldrehpw.supabase.co/functions/v1/ai-automation-runner',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-automation-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'automation_secret')
    ),
    body := jsonb_build_object('taskKeys', array['homework_notice', 'admission_followup', 'holiday_notice', 'academic_report', 'timetable_conflict']),
    timeout_milliseconds := 55000
  );
  $$
);
