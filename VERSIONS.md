## v179 — Enterprise AI School Operating System (8 Agents, Approvals & pgvector RAG)
- Added 8 tenant-isolated AI/RAG tables (`supabase/62_ai_foundation.sql`, `supabase/63_ai_rag_pgvector.sql`) with PostgreSQL RLS and `pgvector` HNSW search.
- Added 4 server-side Edge Functions (`ai-chat`, `ai-approve-action`, `ai-usage`, `ai-knowledge-search`) with unified JWT + session-token auth, PII redaction, prompt-injection defense, 8-agent EN/HI orchestrator, live authorized tools, and human-in-the-loop approval + rollback.
- Added Navy & Gold **AI Command Center UI** (`js/modules/ai-center.js`) with all 9 screens, bilingual EN/HI support, and zero fake stats.

## v178 — App-Optimized Proportionate Dashboard & Zero-Overflow Mobile Fit
- Tightened topbar, dashboard header, KPI stat cards, and quick-action tiles so the top dashboard looks balanced and proportionate instead of bulky.
- Eliminated horizontal overflow on mobile/app screens (`overflow-x: hidden`, `min-width: 0` across grid/flex children, compact single-line mobile topbar, fluid toolbar inputs, swipeable tab strips, and compact modals/kv rows).

## v177 — Fix Deleted Notices Reappearing on Sync
- Updated `deleteNotice()` in `js/modules/academics-ui.js` to immediately queue an explicit `op: 'delete', directDelete: true` outbox entry and tombstone (`sbTombAdd`) so background pulls and Realtime sync never resurrect a deleted notice.
- Exempted explicit `directDelete` entries in `sbSyncPushEntry()` from the `created_at > entry.at` clock-skew veto.

## v176 — Print-Ready Transfer Certificate (TC) & Character Certificate Generator
- Added `js/modules/certificates.js` for 100% free, offline-capable, print-ready A4 Transfer Certificates (स्थानांतरण प्रमाण-पत्र) and Character Certificates (चरित्र प्रमाण-पत्र).
- Added "📜 TC / Certificate" action button in Student Profile for School Admin & Principal with live preview, auto-filled student/school/dues details, audit logging, and zero Aadhaar exposure.

## v175 — Modular Split of app.js into Feature Modules
- Split ~278 KB (4,500+ lines) out of monolithic `app.js` into 4 dedicated, maintainable modules under `js/modules/`:
  - `js/modules/fees-ui.js` (Fees, Receipts, Structure, Print & ID Cards)
  - `js/modules/students-ops.js` (Bulk CSV Import, Promotion, Student Profile, WhatsApp & Attendance)
  - `js/modules/academics-ui.js` (Exams, Homework, Timetable, Notices, Reports & Marksheets)
  - `js/modules/people-ui.js` (Admissions, Teachers, Staff, Classes & Student Portal)
- Wired all 4 modules into `index.html`, `sw.js` precache, Capacitor `build-www.sh`, and `tests/harness.mjs`.

## v174 — Cloudflare Security Headers, Shared-Device Auto-Logout & Direct School Login Link
- Added Cloudflare Pages `_headers` enforcing HTTP CSP (`frame-ancestors 'none'`), HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`.
- Added configurable Inactivity Auto-Logout (Off / 15m / 30m / 60m) in Settings for shared school office computers.
- Added 1-click "Share Link" beside School Code in Settings and `?code=SS-XXXX&role=...` URL auto-prefill on login.

## v173 — Lightweight 60fps GPU Micro-Animations & Page Transitions
- Added silky 180ms GPU-only page-enter slide-fade (`sbPageEnterAnim`) triggered strictly on `go()` tab navigation (never during background sync).
- Added 150ms smooth modal pop-in (zero `backdrop-filter` blur so modal scrolling stays 60fps).
- Added tactile button press micro-scale, sidebar icon hover nudge, card hover lift, smooth progress bar fill transitions, and reduced-motion safety.

## v172 — Refined Dark Mode, High Contrast, Scalable Fonts & Scroll Performance
- Polished Dark Mode contrast across topbar, links, notices, school-code badges, key-value rows, chips, and dropdowns.
- Added High Contrast mode (`[data-contrast="high"]`, works in both Light & Dark themes) with crisper borders and focus outlines.
- Added Scalable Font Size (`Small A-`, `Normal A`, `Large A+`) via `html[data-font]` persisted in `localStorage`.
- Added bilingual Display & Accessibility preferences card in Settings.
- Added GPU-composited sticky topbar and CSS containment / smooth touch scrolling across tables and cards.

## v171 — Instant 60fps Modal & Form Scrolling (Fix Lag in Add Student / Add Teacher Forms)

- **Root cause fix (`styles.css`):** Full-screen `backdrop-filter: blur(6px)` on `.modal-back` and `backdrop-filter: blur(16px)` on `.topbar` caused GPU re-blurring on every scroll frame inside tall form modals (Add Student, Add Teacher, Settings). Removed `backdrop-filter` blur, removed open-delay animation on `.modal`, and added GPU-accelerated native scrolling (`-webkit-overflow-scrolling: touch`, `overscroll-behavior: contain`, `contain: layout style`, `transform: translateZ(0)`).
- **Version markers:** 170 → 171.

## v170 — EduNova-Inspired Royal Indigo Theme & Layout Upgrades (Phase 1 + Phase 2)

- **EduNova Royal Indigo Theme (`styles.css`):** Upgraded sidebar to deep Royal Indigo (`#2B2D7B`) with iconic solid-white active pill navigation, soft `#F4F6FA` canvas, bold Teal/Coral/Amber Attendance `P`/`A`/`L` toggle pills, and matching Dark Mode overrides.
- **Teachers 4-Column Card Grid (`app.js`, `styles.css`):** Upgraded Teachers directory to responsive 4-column profile cards with circular avatar badges, subject pills, class lists, and clean action buttons (preserving Principal read-only mode).
- **Color-Coded Timetable & Dashboard Widgets (`app.js`, `js/modules/turnstile.js`, `styles.css`):** Added pastel color-coded subject blocks across the Weekly Timetable (`tt-c0`..`tt-c5`) and added **Top Performers** + **Recent Admissions** Bento cards on the School Dashboard.
- **Zero core regressions:** All 432 automated tests pass; `app.js` stays under 850 KB. Version markers 169 → 170.

## v169 — Fix random auto-logout (refresh-token race, cross-tab staleness & transient 5xx guard)

- **Root cause fix (`app.js`):** Live Supabase Auth logs showed concurrent duplicate `POST /token?grant_type=refresh_token` requests firing in the same millisecond after the 1-hour JWT TTL, triggering Supabase refresh-token reuse revocation (`400 refresh_token_not_found`) and wiping the stored session.
- **Fixes:**
  1. Deduplicated concurrent token refreshes via `sbRefreshInFlight` in `sbGetValidToken()` so multiple timers/calls share a single refresh request.
  2. Updated `sbLoadSession()` to always select the freshest token (`expires_at`) between `localStorage` and `sessionStorage`, preventing multi-tab stale refresh tokens.
  3. Prevented `sbGetValidToken()` from clearing the session on transient `5xx`/`429`/network failures or when another tab has already rotated a newer refresh token.
- **Tests:** new `tests/phase8/v169-session-refresh-race.test.mjs` (3 tests); version markers 168 → 169.

## v168 — Executive Fee Receipt & Modern Bento Admission Form Redesign

- **Fee Receipt (`styles.css`):** Upgraded `.rcpt*` to a crisp print-ready executive receipt with obsidian-navy header ribbon, elevated school logo tile, tinted student meta band, rounded tabular fee table, indigo payment section band, highlighted grand-total bar, bordered QR container, clean signature block, and Dark Mode paper-white preservation.
- **Admission Form (`styles.css`):** Upgraded `.modal.wide`, `.sec-title` (indigo-accented section header pills), `.photo-row` (dashed dropzone-style container), and `.check` (interactive bordered document checkboxes) with full Dark Mode parity.
- **Version markers:** 167 → 168.

## v167 — Super Admin Permanent School Delete (Dummy/Test Account Cleanup)

- **Edge Function (`supabase/functions/admin-delete-school/index.ts`):** Deployed JWT-authenticated `admin-delete-school` function that verifies `public.ss_platform_admins`, refuses self-deletion (`cannot-delete-own-admin`), and permanently wipes a target school's Storage objects, all 26 child tables, `ss_schools` row, login attempts, and non-admin owner Auth user.
- **Super Admin UI (`app.js`, `js/modules/turnstile.js`):** Added a **Delete** button (with typed school-name confirmation modal) and visible `school_code` on each row of **Super Admin → Schools**.
- **Tests:** Updated `tests/super-admin.test.mjs` and added `tests/phase8/v167-super-admin-delete-school.test.mjs`; version markers 166 → 167.

## v166 — Private School Code Login (Student, Parent, Teacher & Staff)

- **Database (`supabase/61_school_code.sql`):** Added unique `school_code` column (format `SS-XXXX`) to `public.ss_schools` with automatic generation trigger on insert, backfilled all existing schools, and added secure `public.ss_resolve_school_code(p_code)` RPC (`SECURITY DEFINER`) that resolves a single school by exact code without ever listing other customer schools.
- **Private Login UI (`index.html`, `app.js`, `js/modules/i18n.js`):** Replaced the public school `<select>` dropdowns on Student, Parent, Teacher, and Staff login tabs with uppercase **School Code** text inputs (`#studentSchool`, `#parentSchool`, `#teacherSchool`, `#staffSchool`). Added `sbFindLocalSchoolByCode()` + `sbResolveSchoolCode()` + bilingual EN/HI labels & errors.
- **Settings (`app.js`):** Displayed each school's unique **School Code** in **Settings → School Profile** with a one-click **Copy Code** button so admins can share it privately with their students, parents, teachers, and staff.
- **Tests:** new `tests/phase8/v166-school-code-login.test.mjs`; version markers 165 → 166.

## v165 — Modern SaaS Bento UI Redesign (Light & Dark Mode)

- **Modern SaaS Bento design system (`styles.css`):** Upgraded palette (`#F8FAFC` slate canvas, `#4F46E5` indigo accent, `#0B1120` obsidian sidebar, hairline borders, soft layered shadows), tabular numerals on KPIs & tables, sleek Bento quick-action tiles with colored top accent strips & tinted icon badges, frosted translucent topbar, segmented role switcher on login, pill-styled active sidebar nav, frosted modal backdrops, and matching obsidian Dark Mode (`#090D16` / `#111827`).
- **Zero logic regression:** Pure CSS upgrade preserving all 424 automated tests, offline PWA shell, Capacitor Android build, and bilingual EN/HI UI.
- **Version markers:** 164 → 165.

## v164 — Fix screen flicker, up-down jump animation, and logo disappearing on sync

- **Root cause fix (`app.js`, `styles.css`):** Every background sync pull called `sbRefreshSignedPhotos()`, which minted a fresh `photo-url` signed token and unconditionally called `renderApp()` — causing `.page` to replay `animation: fadeUp .3s ease` (white flash + 8px vertical jump) and forcing `<img class="dash-logo">` to re-download on every sync tick. Now `sbRefreshSignedPhotos()` skips re-minting and re-rendering while cached signed URLs are still fresh (>90s left), and `.page` no longer replays `fadeUp` on re-render.
- **Version markers:** 163 → 164.

## v163 — Live QA polish: School Logo sync persistence, Dark Mode contrast, scroll reset & Report Card accessibility

- **School Logo persistence (`app.js`):** Clearing stale `logoUrl` on replacement in `saveProfile()` and updating both `db.profile.logoUrl` + `db.profile.logo` with immediate `renderApp()` + `sbSyncScheduleFlush()` in `sbUploadSchoolLogoBg()` so uploaded logos persist reliably across sync cycles.
- **Dark Mode contrast (`styles.css`):** Fixed low-contrast headings (`h1`/`h2`/`h3`, `.page-head h2`, `.card h3`, `.donut-val`, `.kpi-val`), sidebar nav labels, donut track stroke, and table headers in `[data-theme="dark"]`.
- **Navigation & UI polish (`app.js`, `styles.css`):** Reset scroll position (`window.scrollTo(0, 0)`) on sidebar navigation (`go()`), added `id` + `aria-label` to Report Card dropdowns, added empty-state copy for `Recent Activities`, and added button spacing (`.card .btn + .btn`).
- **Version markers:** 162 → 163.

## v162 — Turnstile CAPTCHA wired into Login & Password Recovery (fix `captcha_failed`)

- **Root cause fix (`index.html`, `app.js`):** With Cloudflare Turnstile enabled in Supabase Auth Attack Protection, GoTrue requires `gotrue_meta_security.captcha_token` on `/auth/v1/token?grant_type=password` and `/auth/v1/recover` in addition to `/auth/v1/signup`. Added `#loginTurnstile` and `#recoverTurnstile` explicit widgets, passed `captcha_token` in `sbSignIn()` and `sbRecover()`, reset single-use tokens after failed attempts, and prevented `captcha_failed` 400 responses from incrementing `ss_school_login_attempts` or showing a misleading "wrong password" error.
- **Version markers:** 161 → 162.

## v161 — Firebase FCM Push Notifications (Android + Web)

- **Database (`supabase/60_push_tokens.sql`):** Created `public.ss_push_tokens` with `(school_id)` and `(school_id, cls)` indexes, owner-scoped RLS policy using `(select auth.uid())`, and `authenticated`/`service_role` CRUD grants. Updated `delete-account` Edge Function (`CHILD_TABLES`) to clean up `ss_push_tokens` on school deletion.
- **Backend (`supabase/functions/send-push/index.ts`):** Deployed JWT-authenticated `send-push` Edge Function implementing Firebase Cloud Messaging HTTP v1 with zero external dependencies (native WebCrypto RS256 Google OAuth2 JWT), automatic stale-token pruning, and fail-closed `503 fcm-not-configured` until `FCM_SERVICE_ACCOUNT_JSON` is added to Supabase Secrets.
- **Frontend & Service Worker (`js/modules/push.js`, `sw.js`, `app.js`, `index.html`):** Added `sbPushRegister()` (Capacitor Android PushNotifications FCM token sync), `sbPushSend()` (best-effort push dispatch when notices are published), and `sw.js` `push` + `notificationclick` listeners.
- **Tests:** new `tests/phase8/v161-push-notifications.test.mjs` (3 tests); version markers 160 → 161.

## v160 — Bilingual English + Hindi UI restored (933/933 keys)

- **Full Hindi dictionary (`js/modules/i18n.js`):** Restored all 871 pre-v147 Hindi strings and translated all 63 newer keys (Timetable, Report Card, Super Admin, Danger Zone, Legal, v155 strong passwords) for 100% EN/HI key parity (933 keys).
- **Language toggle (`index.html`, `app.js`):** Added clean `EN / हिंदी` toggle buttons on both the login card and the app topbar (`setLang()` / `toggleLang()`), persisted in `localStorage` (`schoolSaathiLang`). Defaults to English.
- **Tests:** new `tests/phase8/v160-hindi-ui.test.mjs` (3 tests); version markers 159 → 160.

## v159 — Cloudflare Turnstile bot protection on Signup & Public Admission

- **Turnstile widget (`School Saathi`, sitekey `0x4AAAAAAGUl8mHM68xzm35Z`, mode `managed`):** Registered for `school-saathi.pages.dev`, `ashutoshkumarjpg67-ai.github.io`, `localhost`, and `127.0.0.1`.
- **Frontend (`js/modules/turnstile.js`, `index.html`, `app.js`):** Explicit-render Turnstile widgets on New School Signup (`#suTurnstile`, action `signup`, passed to Supabase Auth `gotrue_meta_security.captcha_token`) and Public Admission Apply (`#admTurnstile`, action `admission_apply`). CSP updated to allow `https://challenges.cloudflare.com`.
- **Backend (`supabase/functions/submit-admission/index.ts`):** Deployed Edge Function that calls canonical Cloudflare `siteverify` (checking `success === true`, `action === 'admission_apply'`, and production `hostname` allowlist, fail-closed `403`) before inserting into `ss_admission_requests`.
- **Tests:** new `tests/phase8/v159-turnstile.test.mjs` (3 tests); version markers 158 → 159.

## v158 — Dark Mode, Supabase Free-plan keepalive, staging sync & QA alignment

- **Dark Mode (`styles.css`, `index.html`, `app.js`):** Clean `[data-theme="dark"]` palette across surfaces, inputs, cards, modals, and topbar with a text-only `Dark`/`Light` toggle persisted in `localStorage` (`schoolSaathiTheme`).
- **Supabase Keepalive (`.github/workflows/supabase-keepalive.yml`):** Scheduled GitHub Actions ping every 3 days on `ss_platform_settings` (anon key, 1-row read) so the Supabase Free-tier project never auto-pauses from 7-day inactivity.
- **Repo & QA hygiene:** Updated `v78` F3 assertion in `school-saathi-qa-verify.js`, closed superseded Phase B PRs (`#29`, `#30`, `#33`), and fast-forwarded `staging` to `main`.
- **Tests:** new `tests/phase8/v158-dark-mode.test.mjs` (3 tests); version markers 157 → 158.

## v157 — Architecture & scale: modular storage/realtime, >5 MB IndexedDB overflow + hydration, and Supabase Realtime live sync

- **Modularization (`js/modules/storage.js`, `js/modules/realtime.js`):** Extracted storage/IndexedDB overflow and live Realtime sync into dedicated classic-script modules loaded before `app.js` (zero bundler, precached in `sw.js`, copied by `build-www.sh`).
- **>5 MB IndexedDB overflow & boot hydration (`storage.js`, `app.js`):** When a large school exceeds `localStorage` quota even after evicting `.bak`/`.quarantine`, `saveDB()` stores a tiny pointer (`ss_idb_ptr:<key>`) in `localStorage` and persists the full sealed DB in IndexedDB (`schoolSaathiIDB`). On boot, `loadDB()` detects the pointer and asynchronously hydrates `db` from IndexedDB (`sbIdbHydrateDB`).
- **Real-time multi-device sync (`realtime.js`, `supabase/59_realtime_publication.sql`):** Zero-dependency native `WebSocket` client subscribing to Supabase Realtime `postgres_changes` filtered by `school_id=eq.<id>` across the 9 core tables (with JWT auth, 30 s heartbeat, 1.5 s debounced live sync trigger, backoff reconnect, and clean teardown on logout). CSP updated to allow `wss://bsjqeeeemwimzldrehpw.supabase.co`.
- **Tests:** new `tests/phase8/v157-architecture-scale.test.mjs` (3 tests); version markers 156 → 157.

## v156 — Scale & performance: faster vault/boot, Storage URL preference, quota recovery, IndexedDB mirror & DB perf

- **Faster vault & boot (`js/modules/vault.js`, `app.js`):** `vaultUtf8Encode`/`vaultUtf8Decode` now use native `TextEncoder`/`TextDecoder` (with chunked JS fallback) and `vaultChaChaCrypt` pre-allocates `Uint8Array`. `loadDB()` skips the redundant re-seal + double `localStorage` write when the stored DB is already sealed and unchanged (~39% faster steady-state boot on 520 students).
- **Large-school storage resilience (`saveDB`):** on `QuotaExceededError`, `saveDB()` evicts `.bak` and `.quarantine` (~50% of the 5 MB quota) and retries the primary save before warning. Every save also mirrors the sealed DB asynchronously to IndexedDB (`sbIdbMirrorSet`/`sbIdbMirrorGet`), and `sbLocalStorageUsageKB()` reports current usage.
- **Phase 7 F3 fixed (`app.js`):** student photos and school logos now prefer Storage URLs (`photo_url`/`logo_url`) over heavier base64 Data URLs when both exist, keeping Data URLs as offline fallback.
- **Supabase DB & CI (`supabase/57_*.sql`, `58_*.sql`, `school-saathi-qa-verify.js`):** 22 RLS policies optimized with `(select auth.uid())`, 6 missing FK indexes added, `service_role` table grants added for `delete-account` Edge Function, and QA harness timer hang fixed.
- **Version bump:** all markers 155 → 156 (cache-busts `app.js?v=156` and `vault.js?v=156` so all PWA clients receive the improvements).

## v155 — stronger passwords on every entry point (free alternative to Supabase leaked-password protection)

- **Why:** Supabase's leaked-password check (HaveIBeenPwned) is Pro-plan only and the org is on Free. The same goal is met in the app: weak and common passwords are refused.
- **Rule (`pwProblem()` in app.js):** a new password must be at least 8 characters (was 6), must not be on a short list of common passwords (`password123`, `12345678`, `schoolsaathi`, …), and must not be one repeated character. New i18n key `tPwWeak`; `tPwShort` now says 8.
- **Where:** new school signup, password reset, teacher create/edit, staff/principal/accountant create/edit.
- **Existing users are not locked out:** the two cloud LOGIN guards (`doTeacherCloudLogin`, `doStaffCloudLogin`) keep their 6-char floor, so a 6–7 character password set earlier still logs in. The new rule applies the next time that password is created or changed.
- **Tests:** new `tests/phase8/v155-password-strength.test.mjs` (8 tests); version markers in the v148–v154 tests and the QA harness gate moved to 155.
- **Version bump:** all markers 154 → 155 (version.json, APP_VERSION, sw.js CACHE_NAME + ?v=155, index.html/landing.html ?v=155 + sidebar badge v155, package.json 155.0.0, Android versionCode 155 / versionName "1.55", privacy-policy/terms headers 155). No SQL or Supabase changes. Based on main 94f75d7 (v154 performance).

## v154 — Performance: faster boot, saves, students list and sync

- **What was slow (measured 26 Nov 2026, Node harness, synthetic 500-student school, DB JSON 6.39 MB; a low-end phone is ~2–4× slower):** `sbSyncSnapshotRefresh` 18–24 s per sync cycle (snapshot JSON ~15.7 MB sealed on every cycle AND on every pushed outbox entry); `stuSorted` by attendance 7.6 s; `studentsPage()` 1.4 s (8.7 s sorted by attendance); `loadDB` boot 11.0 s; `saveDB` 4.6 s; `sbSyncTableHashes` ~1.6 s on every online save.
- **Fixes (behaviour unchanged, no data-model change):** vault.js base64 encode/decode rewritten — array-join encode, reverse lookup table + pre-sized Uint8Array decode (byte-identical output, verified vs Node Buffer); `sbSnapSave` stores the sync snapshot as PLAIN JSON (see trade-off below); `studentAttCounts` collects holiday keys into a lookup once per call instead of a linear `.find` per attendance key; `stuSorted('att')` precomputes the % once per student (stable sort, identical order); new `feeStatusMap()` — one pass over feeRecords for studentStats, the fee filter, CSV exports and Generate Fees (same Pending-wins rule as `studentFeeStatus`); `feeChartData` dedups once and accumulates all months in one pass; `sbSyncOnSave` defers the full diff to the 600 ms-debounced cycle (`sbSyncCatchUpDiff` runs it once at cycle start — the same B22 mechanism offline saves already rely on); `sbSyncFlushNow` runs the catch-up diff first, so logout / Back Up Now still push a change saved <600 ms earlier.
- **Trade-off (deliberate, one-line revert):** the sync snapshot is now stored UNSEALED. It holds only `{ table: { key: sha256-hash } }` — content hashes plus local row keys, no names, amounts, photos or PII, and it is fully reconstructible from the sealed DB. Sealing it cost ~18 s to seal and ~14 s to unseal per cycle and was the single biggest freeze. The DB, outbox, accounts, sessions and tombstones stay sealed exactly as before. Load side unchanged: `vaultDecode` passes plaintext through, so snapshots sealed by older versions still decode. Revert: restore `vaultEncode` in `sbSnapSave`.
- **Reverted after measurement (do NOT re-apply without an A/B):** a `sha256Hex` Uint8Array + hoisted-`rotr` rewrite ran 7.8× slower and a ChaCha quarter-round hoist ran 4.7× slower (V8 inlines the old code's local closures but not module-level helpers). Both restored verbatim — crypto.js is byte-identical to live v153 and is NOT part of this push; notes left in vault.js. A/B + benchmark scripts in `~/workspace/school-saathi-perf/` (not shipped).
- **Deliberately NOT changed:** `saveDB` `.bak` second write (B17 "`.bak` always holds the last good DB" guarantee); vault tag construction (would break all existing sealed data); `loadDB` boot re-save; incremental pull (needs Supabase schema changes); targeted DOM updates for `markAtt` (the tap cost is saveDB + diff + render, all addressed); removing the idle 30 s tick's diff; exam code (separate job).
- **What it should feel like (measured Node numbers; phone ~2–4× slower):** boot ~11.0 s → ~7.3 s; every save ~4.6 s → ~2.7 s plus the ~1.6 s per-save re-hash gone; students list ~1.4 s → ~0.25 s, sort by attendance ~7.6 s → ~0.23 s; sync snapshot refresh ~18–24 s → ~1.7 s per cycle, and the ~18 s-per-pushed-entry flush cost gone.
- **Tests:** new `tests/phase8/v154-performance.test.mjs` (8 tests) — plaintext snapshot round-trip + no `vaultEncode` in `sbSnapSave`; `feeStatusMap` agrees with `studentFeeStatus` for every student; `stuSorted('att')` order matches `studentAttPct`; `sbSyncFlushNow` runs the catch-up diff before the push. Version markers moved 153 → 154 in the five existing marker describes + QA harness gate (now 154) + 3 new v154 string checks. Full suite **397/397 pass, 0 fail**. Based on main 73b9417 (v153) — no other writer moved main during this work.
- **Version bump:** all markers 153 → 154 (version.json, APP_VERSION, sw.js CACHE_NAME `school-saathi-v154` + ?v=154, index.html/landing.html ?v=154 + sidebar badge v154, package.json 154.0.0, Android versionCode 154 / versionName "1.54", privacy-policy/terms headers 154). js/modules/vault.js synced for the first time (never in the snapshot record before; verified against live 73b9417 — diff is only the two base64 functions + one comment). js/modules/crypto.js untouched (byte-identical to live). www/ + android assets/public copies are build outputs and are not part of this push.

## v153 — Attendance empty-class message + Generate Fees defaults to the current month

- **Attendance empty class (live-confirmed 24 Nov 2026, demo account, v152):** opening Attendance on a class with no enrolled students showed only the bare table headers (STUDENT / ROLL / STATUS / NOTIFY) with no message. `attendancePage()` now renders the same empty-state row pattern as Admission Requests (`<tr><td colspan="4"><div class="empty">` + new `attNoStudents` i18n key, "No students in this class yet."). The header counts ("0 Present…") and the school-wide footer are unchanged.
- **Generate Fees month default (live-confirmed 24 Nov 2026, demo account, v152):** the Generate Fees month defaulted to hardcoded `'Sep'` (`state.feeGenMonth`). It now initialises via the existing `collectMonthDefault()` helper (current month short name; the `'Sep'` fallback inside that helper only fires if the month is outside MONTHS_ACAD, which cannot happen for a real calendar month). The add-fee form already defaulted to the current month and is untouched.
- **Sync "Last cycle: failed … read-ss_timetable" (live-confirmed 24 Nov 2026, v152, every cycle):** NOT a code bug — the server table `ss_timetable` was never created: SQL 55 (`supabase/55_timetable.sql`, PR #81) was never applied in the Supabase SQL Editor. The file's own header predicts exactly this failure ("the pull fails its read check" until applied) and the pull throws `'read-' + table` (`sbFetchAllPages`) on any non-OK read. No code workaround was added — it would only hide the missing table, and the pull must keep failing loudly until the table exists. **To fix: apply `supabase/55_timetable.sql` in the Supabase dashboard SQL Editor (project bsjqeeeemwimzldrehpw), then the next sync cycle should stop failing.** SQL 56 (super-admin school stats) is a separate pending server update and is not needed for this error.
- **Tests:** new `tests/phase8/v153-attendance-fee-month.test.mjs` (9 tests) — `attNoStudents` key + empty roster renders the empty-state row (colspan 4, header counts intact) + non-empty roster does not show it; `feeGenMonth` defaults to the current month (state + feesPage selected option) + source pin (`collectMonthDefault()`, no `'Sep'` literal); timetable pull intact (no silent-skip workaround — the `'read-' + table` throw and the `ss_timetable` pull entry are pinned); version markers 153. QA harness gained 3 v153 string checks + the version gate moved to 153.
- **Version bump:** all markers 152 → 153 (version.json, APP_VERSION, sw.js CACHE_NAME `school-saathi-v153` + ?v=153, index.html/landing.html ?v=153 + sidebar badge v153, package.json 153.0.0, Android versionCode 153 / versionName "1.53", privacy-policy/terms headers 153). Based on main 94c0a67 (v152).

## v152 — Bug A: a Save tapped while a large logo/photo was still compressing no longer drops the file

- **Bug A (live-confirmed 24 Nov 2026, test account):** picking a LARGE school logo or student photo starts an async compression, but Save did not wait for it — `saveSettings` gated on `if (pendingLogo !== null)` and `saveStudent` on the photo equivalent, so a Save tapped while compression was still in flight silently skipped the file while the toast still said "✓ Settings saved". A small 256px test logo saved fine, which is why the bug only showed with large phone-gallery photos. (Bug B — a foreground re-mint wiping the picked logo — was already fixed on main by Spider's PR #87: `settingsPage` no longer resets `pendingLogo`, and `renderApp()` clears it only when leaving Settings.)
- **Fix:** `logoCompressing`/`photoCompressing` counters (incremented when compression starts, decremented when it lands) + `logoSavePending`/`photoSavePending` flags. While a compression is in flight, `saveSettings`/`saveStudent` record the deferred save, toast the new `tLogoProcessing`/`tPhotoProcessing` message ("…is still being processed — saving once it is ready."), and return false WITHOUT touching the record. When the compression lands, `retryLogoSave`/`retryPhotoSave` run the deferred save with the file attached. If the change event never fired, the save starts compression itself; if it finishes synchronously, the save proceeds normally.
- **Re-mint guard:** all 5 re-mint/prefetch `renderApp()` call sites now go through `sbReMintRender()`, which skips the rebuild while `sbHasPendingFile()` is true (a pick is pending), so a background signed-URL re-mint can no longer rebuild over a form holding a picked file. `closeModal()` clears `pendingPhoto` so the guard never sticks on a dead pick.
- **Scope (approved by the user 24 Nov ~18:37 IST):** Bug A + the re-mint guard + the two i18n keys + the version bump, on a main base (f69a12a, PRs #85–#88 intact). BAT's v151 session drop-test hunk was DROPPED — Spider's PR #87 fixed logout differently (tokens in BOTH localStorage and sessionStorage) and the drop line `if (!sbLoadSession()) return false;` is kept as-is; BAT's v151 settingsPage fix was dropped as a duplicate. No other changes: no token-storage change, no staff dedupe, no fee top-up change, no SQL, no sync-behaviour change, the 5 pre-existing sync conflicts and the read-ss_timetable error are untouched.
- **Tests:** new `tests/phase8/v152-session-logo.test.mjs` (14 tests) — counters/flags start at zero; saveSettings/saveStudent defer while compressing (return false, flag recorded, processing toast, record unchanged); retry saves the deferred logo/photo (photo attached to the new student); deferred logo round-trips through the sealed localStorage; i18n keys; `sbHasPendingFile`/`sbReMintRender` guard behaviour; `closeModal` clears the pending photo; all 5 re-mint sites use the guard; session line kept + no v151 duplicate; version markers 152. All 14 FAIL on main v151 code. QA harness gained 6 v152 string checks + the version gate moved to 152.
- **Version bump:** all markers 151 → 152 (version.json, APP_VERSION, sw.js CACHE_NAME `school-saathi-v152` + ?v=152, index.html/landing.html ?v=152 + sidebar badge v152, package.json 152.0.0, Android versionCode 152 / versionName "1.52"). Based on main f69a12a.

## v151 — security: password hash / parent PIN redacted in Sync conflicts + stale Last-flush line fixed

- **Security fix (24 Nov 2026, PR #85):** Settings > Sync conflicts rendered teacher `pw_hash` and student `parent_pin` in the open. The conflict renderer now masks secret fields (`pw_hash`, `parent_pin`, tokens) as `••••••` and labels them 'Password' / 'Parent PIN'; every other render site was audited (audit log, student profile, teacher/staff lists) and renders no credential values.
- **Stale Last-flush line:** the Settings sync-details line now reads the live recorded conflict total instead of the stored flush-time value, so it always matches the 'Sync conflicts (N)' heading.
- **Tests:** new `tests/phase8/v150-sync-conflict-redact.test.mjs` (6 tests, written at v150) — hash/PIN/token masking on both conflict sides, stale-diag case. Full suite 282 pass at v150 base; see PR #85.
- **Version bump:** all markers 150 → 151 (version.json, APP_VERSION, sw.js CACHE_NAME + ?v=151, index.html/landing.html ?v=151, package.json 151.0.0); privacy-policy/terms header 'App version 147' → 151. Based on main d99b336 (PR #84 Super Admin merged).
- **No other changes:** no sync-behaviour change, no SQL, no live-data change.

## v150 — bottom nav removed entirely (back to sidebar-only, as before v147)

- **User order (24 Nov 2026, phone screenshot of the Don Basco dashboard):** "Ye niche waale tab icon hta do pahle jaise hi thik tha. Bahut cheap lag rha hai. Ai emoji wale icons nahi professional." The v147 bottom tab bar (Dashboard, Student Management, Teachers, Staff, More — emoji icons) is removed COMPLETELY: no redesign, no SVG replacement, no text-only tabs, no placeholder.
- **Removal is complete, not just hidden:** the `<nav id="bottomNav">` element is gone from index.html; the whole `.bottom-nav` CSS block is gone from styles.css (including the phone-width `display:flex` rule); the `renderApp()` block that built it from NAV (first 4 role tabs + the More drawer button) is gone from app.js; the `moreNav: 'More'` i18n key is gone. The leftover clearance goes too: the v147 phone page bottom padding (`padding-bottom:calc(96px + safe-area-inset-bottom)`) is back to plain `padding:15px`, and the toast lift (`bottom:calc(88px + ...)`) is gone — the toast sits at its default `bottom:26px` again. The bottom of the screen is clean, exactly as before v147.
- **Sidebar is the only navigation again:** the hamburger (☰) in the top bar opens the sidebar drawer on phones (off-canvas CSS + `toggleSidebar` unchanged); `go()` still closes the drawer after navigating. The sidebar still renders the full role NAV.
- **Tests:** new `tests/phase8/v150-bottom-nav-removed.test.mjs` — version markers 150; static absence asserts (no markup/CSS/JS/i18n key, no 96px page padding, no 88px toast lift, no `safe-area-inset-bottom` anywhere); `renderApp` never creates a bottom-nav element; hamburger button + phone drawer CSS pinned; live `toggleSidebar` open/close via recording stubs; navigating from the sidebar closes the drawer and lands on the view; sidebar still renders the full role nav. The v148 test file's bug-9 describe and queueNav test now assert absence instead of rendering, and the v148/v149 version-marker describes moved to 150. QA harness v147 (2) + v148 bug-9 checks flipped to absence checks + the version gate moved to 150.
- **v149 fixes intact:** natural-key FK skip (`SB_SYNC_NATURAL_KEY_FKS`) and the recorded-total flush line are untouched. UI-only release: no Supabase/SQL changes, no business-logic changes, no dark mode, no new features.

## v149 — bug 4 follow-up: the last false sync conflict (Marks 85 vs 85) + the Last-flush line

- **One false conflict left after v148 (bug 4):** the v148 live check showed \"Sync conflicts (6)\" — five genuine, but one false: Marks \"Yours Marks: 85\" vs \"Server Marks: 85\", identical values, only the ID formats differ. Root cause: the identical-content check compared the mapped payload field for field, including the foreign-key columns `exam_id`/`student_id`. The prune maps the recorded local row with the CURRENT id maps, while the recorded server row was matched with the maps at record time — for rows referencing seed exams/students the maps never resolve (seed rows are quarantined from upload, so their server rows carry no matching `local_id`), so the mapped payload carries null/stale UUIDs against the server row's real UUIDs and the comparison fails forever. The same trap bites attendance (matched by date+class+student).
- **Fix:** rows matched by NATURAL KEY carry their identity in the lookup, not in the compared fields — `sbSyncRowSameAsServer` now takes the table and skips the foreign-key identity columns for natural-key tables (`SB_SYNC_NATURAL_KEY_FKS`: `ss_marks` → `exam_id`, `student_id`; `ss_attendance` → `student_id`), so only content decides identical-ness. All 6 call sites pass the table (prune, school push branch, generic push branch, v127 guard). Deliberately NOT global: tables found by `local_id` keep the full comparison — a fee record moved to another student IS a real difference (`saveFeeRecord` lets the admin re-pick the student on edit), so `ss_fee_records`/receipts/homework still compare their foreign keys. The v148 test file never covered a marks identical-value case (only fee amounts) — which is why the bug survived.
- **Last-flush line agrees with the heading (bug 4):** the flush completion wrote this flush's newly recorded conflict count (`r.conflicts`) into the diagnostics, so Settings showed \"Last flush: pushed 0 · conflicts 0\" under a \"Sync conflicts (6)\" heading. It now stores the recorded total (`sbSyncRecordedConflictCount()`, returns `db.syncConflicts.length`), so the two always agree. The flush's `r.conflicts` return value is unchanged.
- **\"Test Admin\" vs \"Rahul Kumar\" (investigated, NOT a regression, no fix):** the v148 live check signed in as \"Test Admin\", the v147 check as \"Rahul Kumar\" for the same test@sunrise.test account. The display name comes from the LOCAL account record on the device (`loginAs` toasts `a.name`); `git diff 2ab6acda4..0270557 -- app.js` shows NO changes to the login/account-creation path — only the bug-3 city guards and bug-5 renamed-seed email. The v147 check ran in the user's Windows Chrome (local account created from the server row: principal \"Rahul Kumar\"); the v148 check ran in the cloud browser, whose localStorage had no account, so `sbLoginNewSchool` created one from the Supabase signup metadata (`meta.name` = \"Test Admin\", the name on the test Supabase user). Environmental (different browser store), not a code change.
- **Tests:** 9 new v149 tests (`tests/phase8/v149-bugfix.test.mjs`) — version markers 149; FK-skip unit tests for `ss_marks`/`ss_attendance` + fail-closed default without the table + fee-record scoping guard; prune test dropping the live-shape marks (ex1|stu33, 85 vs 85, UUID FKs, empty maps) and attendance false alarms while keeping the real ones (91 vs 90, P vs A) and the fee-record student move; flush-line helper unit test + static pin on the diag write + heading/line agreement render test. Verified the new tests FAIL on v148 app.js (7 of 9 fail; the 2 passes pin unchanged behaviour). QA harness gained 4 v149 string checks + the version gate moved to 149. UI + sync-guard release: no Supabase/SQL changes, no business-logic changes, no dark mode, no new features.

## v148 — live-check bug fixes (nav queue, first-load state, false sync conflicts, renamed-seed email, attendance default)

- **Nav clicks no longer swallowed after login (bug 1):** the post-login load burst (pull applying server rows, per-photo signed-URL re-renders) replaced the sidebar/bottom-nav nodes between mousedown and click, so the first two Attendance taps after login did nothing on live v147. Nav buttons now record the press on `mousedown` (`queueNav`), and the next `renderApp()` applies the queued view (with the `canAccessView` permission check); the click's `go()` is then a harmless repeat, and `go()` clears the queue. Sidebar, bottom nav and the 4 dashboard action cards all carry the handler.
- **Dashboard shows loading, never 0s, on first login (bug 2):** a server-linked school with an empty local db (fresh device) now shows a Loading card — and Loading on the Collect Fee card — until the first sync cycle writes a terminal status (`sbFirstLoadPending`, armed in `loginAs`, cleared by `sbSetStatus` or a 12s backstop, so an offline login never shows Loading forever). A local-only login or a login with data never arms it.
- **No ", Bihar" before the city loads (bug 3):** the sidebar, top crumb, dashboard head and principal/teacher cards render the city line only when `prof.city` is non-empty — the sidebar no longer flashes ", Bihar" while the profile is still loading.
- **False sync conflicts fixed (bug 4):** Settings showed 21 "Sync conflicts" whose local and server amounts were byte-identical. The push ran the last-write-wins timestamp check BEFORE the identical-content check, so a server row touched after the entry was queued (re-queued with an old `at`, or written back by a pull) flagged an identical row. The identical-content check (`sbSyncRowSameAsServer`) now runs first in both push branches; when the row is not in the pass batch, a full-row fetch (`sbSyncFullRow148`) proves identity before a conflict is recorded; and the cycle settlement prunes already-recorded false alarms (`sbSyncPruneIdenticalConflicts`, fail-closed — unmappable or thin-row records stay). Real conflicts (different content, newer server copy) still record exactly as before.
- **Renamed-seed email self-heals (bug 5):** Settings showed `info@stxavierpatna.edu.in` for Test Sunrise School — a renamed demo seed. The pull now detects a renamed-seed profile (`sbIsRenamedSeedProfile`: the seed's contact triple — principal Rahul Kumar, +91 98350 12345, seed email — under a different school name) and adopts the account's own login email; the next cycle's queue-diff pushes the correction to the server too. The seed quarantine (`sbIsSeedProfileParts`) is NOT relaxed — a renamed seed that became a live school must keep syncing. One-time correction path: the email field in Settings is editable and syncs.
- **Homepage claim fixed (bug 6):** the "WHAT YOU GET" list promised WhatsApp Alerts, but the app has no such feature (only per-student wa.me reminders, absent/late notify, receipt share and profile chat). The false chip is removed. A real WhatsApp Alerts centre / bulk messaging is a NEW build needing the user's decision — not built here.
- **Receipt grammar (bug 7):** "Does not required signature" → "Does not require a signature."
- **Attendance defaults to a class with students (bug 8):** first open falls back to the first class (in `roleClasses()` order) that actually has enrolled students — 10th-A no longer opens empty when 6th-A has students. Once the admin picks a class (`onAttCls148`), the choice sticks, even an empty one.
- **Bottom nav verified (bug 9):** harness asserts it renders with the first 4 role tabs + More (phone-only ≤760px CSS unchanged); the live phone-width check happens in the user's Chrome after the push.
- **Merged from main first (PR #79, privacy-policy/terms, landed 24 Nov while v148 was being built):** the 3 policy bullets are added to the v147 entry below; the new policy/docs files already live on main and were not re-pushed (push-files only overwrites listed paths).
- **Tests:** 25 new v148 tests (`tests/phase8/v148-bugfixes.test.mjs`) + QA-harness v148 string checks and mock-server checks (identical-content push incl. the no-batch full-row fallback, prune, renamed-seed pull). UI + sync-guard release: no Supabase/SQL changes, no business-logic changes, no dark mode, no new features.

## v147 — Hindi mode removed (English-only) + UI overhaul (font, bottom nav, bigger text, action-first dashboard)

- **Hindi mode is GONE:** the whole `hi:` strings table deleted from `js/modules/i18n.js`; `t()` is English-only now; `setLang()`/`toggleLang()` deleted; the language toggle removed from the login screen and the topbar; `.lang-toggle`/`.lang-one` CSS removed. Zero Devanagari in app.js, index.html, styles.css, i18n.js, sw.js, manifest.json, qrgen.js, crypto.js. WhatsApp templates are English-only through the `t()` fallback.
- **Font bug fixed (highest impact):** `styles.css:20` had `--font-sans:var(--font-sans);` — self-referencing, so the app fell back to the phone's default font. Now a real system stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif`). Root `styles.css` is canonical; `www/` is rebuilt by `scripts/build-www.sh` and the Android copy by `npx cap sync android`.
- **Bottom navigation (phone-first):** a fixed bottom nav on phones (≤760px) with the first 4 of the role's NAV (Home, Attendance, Fees, Students for a school admin) + a More tab that opens the sidebar drawer, where every other destination still lives. Rendered in `renderApp()` from `NAV[role]`, so it is role-aware; active tab highlighted. Hidden on desktop (sidebar stays the nav there). Page bottom padding and the toast are lifted above the nav on phones.
- **Bigger text and buttons:** base text 15px → 16px (`--text-base`), tokens raised across the board (2xs 11→12, xs 12.5→13.5, sm 13.5→14.5, md 14→15, lg 17→18); labels 13→14px; inputs and buttons get `min-height:44px`; attendance P/A/L buttons 44×44px; pill/tab/auth buttons 44px; sidebar items 48px; hamburger 44px; phone table fonts +1px.
- **One consistent design:** repeated inline `style="…"` moved into shared classes in styles.css (`.mt-4/8/10/12/14/16`, `.mb-12`, `.ml-auto`, `.w-full`, `.nowrap`, `.pointer`, `.row-flex`, `.center-note`, `.muted-sm`, `.maxw-680`, `.toolbar-start`, `.minw-200`, `.lbl-dim`, `.flex-wrap`). index.html now has 0 inline styles; app.js is down from 108 to 36 — the rest are one-offs or dynamic values (JS-computed colours/widths, the audit-log date cell the v129 tests count on).
- **Dashboard actions first:** the school dashboard now opens with 4 big action cards (Mark Attendance, Collect Fee with the live pending ₹ amount, Add Student, Enter Marks) above the stats grid; the duplicating bottom Quick Links card is removed and Recent Activities is full-width. Teacher/principal/student dashboards already put their tiles first — unchanged. No design-language change: same navy/gold identity.
- **No dark mode, no Hindi-first labels** — both still pending the user's separate decision. UI-only release: no Supabase/SQL changes, no business-logic changes.
- **Merged from main first (PRs #76/#77/#78, landed 24 Nov while v147 was being built — staging was synced at v146):** Android v146 release pinning (versionCode/versionName, allowBackup off + data-extraction rules, R8 minify — bumped to 147/1.47 here per that PR's own rule); session-expiry gaps fix (`SESSION_CLOCK_SKEW_MS`, future-dated sessions rejected, toast on local 30-day expiry); account-delete gaps fix (delete-account Edge Function covers 7 newer tables + deletes the school logo and student photos from Storage, fail-closed). v147's own changes sit on top of all three — nothing from main was clobbered.
- **Policy pages (audit CR-5, PR #40 superseded):** the v67 drafts from `fix/phaseD-policy` were re-based to v146 and corrected where v146 changed the facts — parent login exists (admission no + PIN), photos now live in the private `student-photos` Storage bucket with signed URLs (base64 only as offline fallback), PINs are checked on the server (`ss_student_cloud_login`) with server lockout, DOB PIN reset is gone, and server-side Delete Account exists (Edge Function `delete-account` deletes the Auth user). Published as `privacy-policy.html` + `terms-of-service.html` at the site root (served by GitHub Pages and the Cloudflare Pages mirror) with Markdown sources in `docs/privacy-policy.md` + `docs/terms-of-service.md` (traceability table + open items kept there).
- **Linked from the app:** login-screen footer and a new Legal card in Settings, with English labels (`privacyPolicy`, `termsOfService`, `legalTitle` — the app is English-only since this v147). Both pages are in the service-worker precache list.
- **Still open (owner decisions, §17/§13 in the docs):** support mailbox monitored or not, operator legal entity, governing law, old full-Aadhaar rows on the server, legacy plaintext PIN sweep, encryption at rest, pricing. No legal review has been done — the pages say so.

## v146 — parent PIN reset by DOB removed; school-issued random PIN only

- **DOB reset is gone:** the parent login no longer offers a PIN reset with admission number + date of birth — both are known to classmates and teachers, so anyone could set a child's parent PIN. A parent who forgot the PIN is now told to ask the school.
- **Admin-issued reset:** the school admin's student-profile PIN card gains "Generate new PIN" — a fresh 6-digit random PIN, shown once to share with the parent out-of-band (in person / phone / the school's own WhatsApp). Only the salted hash is stored; the reset is audited and clears the lockout. The same PIN is set on the server through the new `ss_admin_reset_parent_pin` RPC (school-owner check, authenticated session only) when online; offline it rides the student upsert.
- **6-digit PINs:** new and changed PINs must be 6 digits (4-digit was too weak). Existing 4–5 digit PINs keep working until changed. `randomPin()` now mints 6 digits.
- **Server side (SQL 54, apply in the SQL Editor):** drops `ss_parent_pin_reset_by_dob` and the DOB proof in `ss_parent_pin_ok` (a DOB alone could clear the lockout once the reset was gone). Until SQL 54 is applied, the old RPC still exists on the server even though no app version calls it.

## v136 — public Apply picker: deliberate school choice

- **Placeholder option:** the public Apply-for-Admission picker pre-selected the first listed school, so an untouched School field silently applied there. A disabled empty-value "Select school" placeholder now leads the list; submitting without a choice shows a dedicated "Please choose a school" message (EN + HI). A school the parent already picked survives the async server-list refresh. Server side, the SQL 46 listable-school policy already rejects inserts without a valid listable school_id.

## v135 — audit fixes: JS-string escaping, server-side Super Admin check, audit/activity dedupe keys

- **Inline-handler escaping (XSS/SyntaxError):** class and subject names were interpolated raw — or `esc()`-only, which the HTML parser decodes before the JS runs — into `onclick`/`onchange` JS strings (classes page, class form, teacher form, staff form, teacher dashboard tile). An apostrophe in a class name broke the handler. New `jsAttr()` helper (JSON.stringify + HTML escape) is used for every free-text handler argument; the raw-unescaped checkbox labels and `<option>` texts in the same forms are escaped too. Receipt-number handlers switched to `jsAttr` for the same reason.
- **Super Admin link check is server-side:** the Super Admin's personal email was hard-coded in the two link guards (app bundle). The link flow now authenticates first and asks the server (`ss_is_super_admin`, SQL 31) with the new session token before saving anything. The check fails CLOSED: when it cannot be evaluated the link is held with an error, never allowed.
- **Audit log / activities dedupe keys:** the old keys (`ts|actor|action|details` at second precision, `title|sub`) collapsed distinct entries. New entries carry a stable `localId` (minted once at log time) which the keys include; legacy entries keep an empty suffix matching the pre-change server rows, so nothing re-uploads. Requires SQL 45 (`local_id` columns) to be applied BEFORE this app version syncs.

# Version kaise badhayein

- `version.json` me version badlo — ye ekmatra source of truth hai.
- Phir wahi number baaki jagah daalo: `app.js` me `APP_VERSION`, `index.html` me `?v=` (3) aur sidebar footer `vN`, `sw.js` me `CACHE_NAME` aur `APP_SHELL` ke `?v=` (3).
- Check chalao: `node scripts/check-version.mjs` — mismatch par exit code 1 aata hai; bina pass kiye push mat karo.
