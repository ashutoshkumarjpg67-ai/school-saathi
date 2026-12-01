# Secret rotation runbook — AI automation runner (Phase 0, item 0.6)

Project: School Saathi (`bsjqeeeemwimzldrehpw`).
Runner: `ai-automation-runner`
(`https://bsjqeeeemwimzldrehpw.supabase.co/functions/v1/ai-automation-runner`).

## The two stores (why drift is possible)

The same shared secret lives in **two** places, and nothing keeps them in
sync automatically:

| Store | Name | Read by | When it is read |
|---|---|---|---|
| Supabase Vault | `automation_secret` | pg_cron jobs `ai-automation-morning` / `ai-automation-evening` (SQL 68) via `net.http_post` header `x-automation-secret` | At fire time — 03:30 UTC (09:00 IST) and 12:30 UTC (18:00 IST) every day |
| Edge Function secrets | `AUTOMATION_SECRET` | The runner, on every request | At request time; the runner refuses every call until it is set (fail closed) |

If either side changes without the other, the cron trigger starts getting
401s and the morning/evening runs silently stop. This runbook is how you
prove the two values match **without ever seeing either value**, and how
you rotate them when they must change.

## Golden rule — read this first

**NEVER print, log, paste, or record either secret value anywhere** — not
in chat, not in a file, not in a ticket, not in terminal history, not in a
screenshot. Every command below is written so the value only ever lives
in shell memory (a `read -s` variable) or inside the SQL Editor session
that writes it to Vault, and is cleared with `unset` afterwards. If you
ever catch a value in a log, a chat message, or a file: that copy is
compromised material — delete it, and rotate again following this runbook,
because the old value is only dead once it stops working everywhere, and
a leaked copy is still a copy until then.

Do **not** use the read-back query from SQL 68 (`select decrypted_secret
from vault.decrypted_secrets where name = 'automation_secret'`) as a
routine check: it prints the Vault value on screen. It exists for
first-time provisioning only. The value-free check below replaces it.

## The value-free match check

Two independent observations, neither of which exposes a value, together
prove "both stores hold the same secret":

### (1) Canary invocation — proves the candidate equals the env secret

Invoke the runner once with the secret you hold, passed securely. HTTP
**200 proves the candidate equals `AUTOMATION_SECRET`** (the runner
accepted it); **401 proves mismatch**. Any other status (e.g. 500) is
NOT a secret mismatch — it is a runner/model error; investigate that
separately and do not "fix" it by rotating secrets.

```bash
# Type the candidate secret blind (nothing echoes, nothing is logged).
# Never type it as part of a command line, and never echo it.
read -s CANDIDATE_SECRET

curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  https://bsjqeeeemwimzldrehpw.supabase.co/functions/v1/ai-automation-runner \
  -H 'Content-Type: application/json' \
  -H "x-automation-secret: $CANDIDATE_SECRET" \
  -d '{"taskKeys":["principal_briefing"]}'

unset CANDIDATE_SECRET
```

Notes:

- Only the HTTP status code is printed (`-o /dev/null` discards the body,
  which can contain run details). Record **only the code**: `200` or
  `401`.
- The canary is a **real run**: it inserts a row in
  `ss_ai_automation_runs` and may create a briefing draft in Approvals.
  That is the proof, not a side effect to clean up — expect the new run
  row. Running it outside school hours is fine; a draft briefing is
  harmless.
- Use `read -s` (not a pasted command line) so the value never enters
  shell history. Run it in a fresh shell and `unset` immediately after.

### (2) Cron firing — proves the Vault value equals the env secret

The cron path reads the Vault value at fire time and sends it to the
runner. A **successful scheduled firing proves the Vault value matches
the env value** — no secret ever leaves the database to do this check.
Verify after the next scheduled firing (03:30 UTC / 12:30 UTC):

```sql
-- (a) The firing happened and the runner accepted it: a fresh run row,
--     status ok / draft_created (not failed), at the expected time.
select run_at, task_key, status
from ss_ai_automation_runs
order by run_at desc limit 10;

-- (b) No auth failure on the cron side: the last firings of both jobs
--     succeeded, with no 401 in the return message.
select jobname, status, return_message, start_time
from cron.job_run_details
where jobname like 'ai-automation-%'
order by start_time desc limit 10;
```

`(1) 200` **and** `(2) a clean firing` together establish "both match".
Either one alone proves only its own side.

### Reading the result (diagnostic matrix)

| Canary | Next cron firing | Meaning |
|---|---|---|
| 200 | succeeds | Both match. Nothing to do. |
| 200 | fails with 401 | The **Vault value is stale** — the env secret is fine (the canary proves it). Rotate the Vault side only (step 2 below), then re-check the next firing. |
| 401 | fails with 401 | The **env secret is stale or wrong** — or both sides changed. Check which side was last touched; update the Edge Function secret (step 3), canary again. |
| 401 | succeeds | The **candidate you hold is not the live value** — Vault and env agree with each other, so do NOT "fix" the live stores to match a stray copy. Find where your copy came from (old note? previous rotation?) and discard it. |
| 200 / 401 | **no firing at all** (nothing in `cron.job_run_details`, no new run rows) | That is **not secret drift** — cron never fired. Check the Supabase dashboard (jobs `ai-automation-morning` / `ai-automation-evening` still ACTIVE, pg_cron enabled). Note the audit's open question (R4): pg_cron availability and the 7-day free-project pause on the Free plan are still unverified — a paused project or a plan limit looks exactly like this. Rule that out before touching any secret. |

## Drift symptoms (when to run this check)

- The runner returns **401** on a manual/canary invocation.
- `cron.job_run_details` shows a failed firing for
  `ai-automation-morning` / `ai-automation-evening`, with a 401 in
  `return_message`.
- **Missing morning runs**: no new rows in `ss_ai_automation_runs`
  after 09:00 IST (or no briefing draft in Approvals), with no error
  anywhere else. Treat a missed 09:00 run as drift until the check
  above proves otherwise — but check the "no firing at all" row of the
  matrix first, so a paused project is not misdiagnosed as drift.

## Rotation steps

Rotate when: a secret may have leaked, someone with the value leaves,
or on a schedule the school owner sets (e.g. every 6 months). Do it
**between** scheduled firings — never within 10 minutes before 03:30
UTC or 12:30 UTC — so a firing never lands mid-rotation. The whole
rotation takes minutes; the gap between the two updates is the only
window in which cron 401s, so do steps 2–3 back to back.

### 1. Generate the new secret

```bash
openssl rand -hex 32
```

That prints one 64-hex-character value. **Do not copy it into chat, a
file, or a ticket.** Keep it in a shell variable for the next steps
(`read -s NEW_SECRET` and paste once, blind), or paste it directly into
the two destinations below and then clear your clipboard / shell
history. The value is used in steps 2 and 3 and then discarded — there
is no step that needs it afterwards.

### 2. Update the Vault secret

Run in the Supabase Dashboard → SQL Editor (project
`bsjqeeeemwimzldrehpw`), replacing `<new-secret>` with the generated
value. This mirrors the create-if-missing pattern of SQL 68, so it is
safe whether the secret exists or was deleted — it updates in place and
only creates if missing (an update keeps the same Vault row id, so the
cron jobs need no change):

```sql
do $$
declare
  secret_id uuid;
begin
  select id into secret_id
  from vault.decrypted_secrets
  where name = 'automation_secret'
  limit 1;
  if secret_id is null then
    perform vault.create_secret(
      '<new-secret>',
      'automation_secret',
      'Shared secret for the ai-automation-runner cron trigger (pg_cron -> Edge Function). Must match the AUTOMATION_SECRET Edge Function secret.'
    );
  else
    perform vault.update_secret(secret_id, '<new-secret>');
  end if;
end $$;
```

- `vault.update_secret`'s exact signature can vary by Vault extension
  version. If it errors, confirm the current signature first with
  `\df vault.update_secret` (psql) before falling back to
  delete-and-recreate (`delete from vault.secrets where id = ...`, then
  `vault.create_secret(...)`). Prefer update-in-place: delete-and-recreate
  leaves a gap in which a firing finds no secret at all.
- Do **not** run a `select decrypted_secret ...` read-back after this
  step — it would print the new value on screen. The canary (step 4) is
  the verification.

### 3. Set the Edge Function secret

The user runs this on his laptop (Supabase CLI), replacing
`<new-secret>` with the **same** value as step 2:

```bash
npx supabase secrets set AUTOMATION_SECRET=<new-secret> --project-ref bsjqeeeemwimzldrehpw
```

Or set it in the Dashboard → Project Settings → Edge Functions →
Secrets (`AUTOMATION_SECRET` = the same value). Setting an Edge
Function secret redeploys the function with the new env value — no
separate redeploy step is needed. Note: the value appears in the shell
command line here, so run it in a shell with history disabled for that
command (prefix a space if `HISTCONTROL=ignorespace` is set, or clear
that entry afterwards), and never paste the command into chat.

Order note: steps 2 and 3 can be done in either order — during the gap
one side holds the new value and the other the old, so a firing in that
gap 401s. That is expected and harmless **if** the gap is minutes and
falls between firings. Do not leave the rotation half-done overnight.

### 4. Canary test

Run the canary from the match check above with the **new** secret as the
candidate. Expect **200** plus a fresh row in `ss_ai_automation_runs`.

If you still hold the old value, run the canary once more with it:
expect **401** — that is the proof the old value is dead. Then discard
the old value (`unset`, clear clipboard, delete any note that held it).

### 5. Verify the next cron firing

Wait for the next scheduled firing (03:30 UTC or 12:30 UTC, whichever
comes first) and run the two verification queries from check (2) above.
Expect a fresh run row and a `succeeded` entry in
`cron.job_run_details` with no 401. If the firing fails with 401, use
the diagnostic matrix — do not re-rotate blindly.

### 6. Old value retirement

**There is no separate retirement step.** The old value is dead the
moment both stores hold the new value: Vault's row was updated in
place (the old ciphertext is gone) and the Edge Function secret was
overwritten (the old env value is gone). The step-4 negative canary
(401 with the old value) is the confirmation. The only remaining copies
of the old value are any that were pasted or written down outside these
two stores — hunt those down and delete them; they are leak material,
not live credentials, but they must not survive.

### 7. What never to do

- Never paste either value into chat, logs, files, tickets, screenshots,
  or terminal history. Use `read -s` for curl, and paste into the SQL
  Editor / `supabase secrets set` only.
- Never "fix" a 401 by copying a value out of one store into the other
  via a read-back query — that prints the value. Use the canary +
  firing check to find which side is stale, then rotate that side.
- Never rotate during a firing window (10 minutes before 03:30 UTC /
  12:30 UTC) or while a run is in progress.
- Never store the secret in the repo, in `supabase/.env`, or in any file
  under `~/workspace` — the repo is not a secret store.

## Deploy-time exit test (Phase 0)

At deploy time, after migrations 66–70 and the runner deploy, run this
procedure and record the outcome:

1. Run the canary (check 1) with the operator-held secret → record
   **only** the HTTP code (`200` / `401`).
2. Wait for the next scheduled firing and run the check (2) queries →
   record **only** "firing succeeded: yes/no" and "401 in
   `job_run_details`: yes/no".
3. Record the result as **`match: yes`** (canary 200 + clean firing) or
   **`match: no`** (anything else, with which side the matrix blames).
   Record **never** a secret value, a hash, or a partial value.

Phase 0's exit test passes on `match: yes`.

## Status — honest limitation

> **This check CANNOT be executed in this phase.** There is no
> production access from this workspace: the Supabase Management API SQL
> endpoint returns **403** for our token, so no live read-back, no live
> canary, and no live cron observation was possible while writing this
> runbook. The procedure above is documented here so it runs **at deploy
> time**, by the operator with production access, per the steps above —
> and the deploy-time exit test is the first time it is actually
> executed. Do not report "both values match" until that deploy-time
> run returns `match: yes`.

Related: SQL 68 (`supabase/68_ai_automation_cron.sql`) is the source of
truth for the Vault secret name, the cron job names and times, and the
manual-run curl. If any of those change, update this runbook with them.
