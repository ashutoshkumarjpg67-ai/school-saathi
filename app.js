/* School Saathi — static build. v31: SERVER-FIRST for schools logged in
   via Supabase — the server is the source of truth, the local store is a
   cache/mirror that syncs on login, on save and on reconnect (outbox for
   offline changes). Local-only accounts (no server session) still work
   exactly as before: everything lives in localStorage on this device.
   v35: parent login is REMOVED; student login (admission no. + PIN) and
   teacher login (email + password, local device accounts) replace it.
   v36: uniqueId() everywhere (no more Date.now() record ids); salted
   SHA-256 password hashes with djb2 upgrade-on-login; new students get
   a random PIN (never a phone-derived default); only the last 4 digits
   of an Aadhaar are stored; the demo DB no longer seeds on fresh
   devices; logout no longer lets an in-flight sync write "Backup
   failed" after the session is cleared.
   v37: exam creation (school + teacher, own classes only); classes
   Nursery–12th; full-year Apr–Mar fee trend; full backup/restore
   (JSON, safety copy first); in-app version check so a stale SW
   shell flips to the new build within one or two plain loads;
   local-only accounts show a stable "Not linked to server" line.
   v38: WhatsApp via wa.me links ONLY (manual send — the app opens
   the chat with the message prefilled, the user presses Send inside
   WhatsApp). No API, no automation, no bot, no auto-send. Fee due
   reminders, absent/late alerts, fee receipt share, profile chat.
   The app logs "WhatsApp opened", never "sent" — it cannot know
   whether the user pressed Send.
   v39: the receipt view is reachable from stable places (Receipt
   column on the Fees list and on the profile Fee History tab — the
   only entry used to be the fee profile's bottom card plus the
   one-shot view right after collecting); a receipt the server lacks
   uploads even when a stale snapshot entry says it already synced
   (the live test account: RCP-2026-003 was server-minted yet never
   landed, and the guard failed every cycle with "Backup failed");
   one table's upload failure no longer kills the whole sync pass —
   the status line now names the failing table; verify/guard count
   only numbered receipts. */
'use strict';

/* ================= constants ================= */
var APP_VERSION = 201;
var DB_KEY = 'schoolSaathiDBv1';
var SESSION_KEY = 'schoolSaathiSession';
var SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // Phase 1 (CR-1/H-1): absolute max age of a local session — 30 days from the interactive login.
var SESSION_CLOCK_SKEW_MS = 5 * 60 * 1000; // Session-expiry gaps fix: `at` stamped more than this far in the future (device clock set back, or a hand-edited store) is treated as expired — otherwise Date.now() - at stays negative and the session never expires. 5 min covers ordinary clock drift; DST/timezone changes never move Date.now().
var NAVY = '#0A1E4B', BLUE = '#2563EB', GREEN = '#16A34A', ORANGE = '#EA8600', RED = '#DC2626';
var FEE_MONTHS = [ // seed-only monthly ledger (seedDB splits it into feeRecords) — sums MUST equal 8,45,000 collected / 1,20,000 pending. Never stored on a real school DB (no db.feeMonths field).
  { m: 'Apr', collected: 165000, pending: 25000 },
  { m: 'May', collected: 178000, pending: 22000 },
  { m: 'Jun', collected: 162000, pending: 28000 },
  { m: 'Jul', collected: 175000, pending: 20000 },
  { m: 'Aug', collected: 165000, pending: 25000 }
];
/* Accounts live in localStorage on this device (server auth is Phase 2).
   School accounts are created via Sign Up; each school gets its own
   workspace copy under its own DB key. v28: there is no platform-owner
   account in the app — the old built-in Super Admin login is removed,
   and a Supabase account with no school
   tied to it gets a no-school message, never an admin view. */
var ACC_KEY = 'schoolSaathiAccounts';
/* Phase 2 (v71): crypto / identity helpers (hashPw, randomHex, uniqueId, sha256Hex, hashPwNew, verifyPw, hashPin, aadhaarLast4, ...) moved to js/modules/crypto.js — loaded before app.js. */
function loadAccounts() { try { var r = vaultDecode(localStorage.getItem(ACC_KEY)); if (r) { var a = JSON.parse(r); if (Array.isArray(a)) return a; } } catch (e) {} return []; }
function saveAccounts(list) { try { localStorage.setItem(ACC_KEY, vaultEncode(JSON.stringify(list))); } catch (e) {} }
function findAccount(email) {
  email = (email || '').trim().toLowerCase();
  var list = loadAccounts();
  for (var i = 0; i < list.length; i++) if (list[i].email === email) return list[i];
  return null;
}
function dbKeyFor(a) {
  // School accounts own their DB. Student and teacher logins open the
  // SCHOOL's DB — they never have a DB of their own (a fresh key would
  // seed the demo DB under the school's name).
  // v86: a parent opens the same school DB as the student they are tied to.
  // v88: a staff member (principal/accountant/staff) opens the school's DB too.
  if ((a.role === 'teacher' || a.role === 'student' || a.role === 'parent' || a.role === 'principal' || a.role === 'accountant' || a.role === 'staff') && a.schoolUid) return 'schoolSaathiDB_' + a.schoolUid;
  return 'schoolSaathiDB_' + a.uid;
}
function applySchoolProfile(d, a) { d.profile.name = a.school; d.profile.principal = a.name; d.profile.email = a.email; return d; }

/* ================= Supabase Auth (v27; v28 removes the admin role) =================
   Server login via GoTrue REST with plain fetch — NO external JS library,
   the app stays self-contained. The anon (publishable) key below is safe to
   ship in client code; it is NOT a service_role key (there is none anywhere
   in this app — never add one). Project: School Saathi,
   https://bsjqeeeemwimzldrehpw.supabase.co (ref has FOUR e's after bsjq).
   Login order: Supabase first when online, local djb2 accounts as the
   offline fallback. v28: the app has no admin role. The old local
   Super Admin account is removed, and the platform-admin lookup is
   gone. A Supabase account with no school
   tied to it (no local school account, no server school row, no signup
   metadata naming a school) gets a no-school message — it never logs in
   as a school, never creates a bogus school, never sees an admin view.
   Never hard-code an email anywhere in the app. */
var SB_URL = 'https://bsjqeeeemwimzldrehpw.supabase.co';
var SB_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJzanFlZWVlbXdpbXpsZHJlaHB3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQxODA0ODIsImV4cCI6MjEwOTc1NjQ4Mn0.KUV5jF6he8suH_lHUrLvXixPVdzIwHVqcPJXHh1jVkM';
var SB_PUB_KEY = 'sb_publishable_Q83i4Qnt9BwlN1HiFATadQ_02lY-trN'; // v138: publishable key for the functions gateway (public-safe by design); the legacy anon key above stays for PostgREST/Auth until Supabase retires it (2027)
var SB_SESSION_KEY = 'schoolSaathiSupabaseSession';
var SB_SCHOOL_MAP_KEY = 'schoolSaathiServerSchools'; // { localAccountUid: serverSchoolUuid }
var SB_MIGRATED_KEY = 'schoolSaathiMigrated'; // per Supabase uid: { at, schoolId, counts }
var SB_STATUS_KEY = 'schoolSaathiSbStatus'; // { state, at, detail }
var sbRecoveryToken = null;
var sbMigPromise = null; // one migration run at a time

var SB_FETCH_TIMEOUT_MS = 30000; // v34 (P1-2): every server call gets a 30s timeout.
var sbFetchTimeoutMs = SB_FETCH_TIMEOUT_MS;
var sbSessionExpired = false; // v34 (P1-3): the stored refresh token was rejected (not merely offline).
var SB_LINK_RETRY_KEY = 'schoolSaathiLinkRetryAt'; // v34 (P0-1): GoTrue 429 backoff.
var CLOUD_STUDENT_KEY = 'schoolSaathiCloudStudent'; // v61: cloud student session snapshot {acct, slice}
var cloudSchoolsCache = null; // v61: public school directory [{id, name, city}] (fetched once per boot)
function sbIsOnline() {
  if (typeof fetch !== 'function') return false;
  try { if (typeof navigator !== 'undefined' && navigator.onLine === false) return false; } catch (e) {}
  // B8 (M-17): navigator.onLine lies behind captive portals and dead
  // endpoints. After 3 consecutive fetch-level failures the device
  // counts as offline for 30s — long enough to stop futile calls and
  // fall back to local login, short enough that a recovered network
  // is usable again on the next attempt (a successful probe or any
  // HTTP response clears it sooner).
  if (sbNetDownAt && Date.now() - sbNetDownAt < SB_NET_DOWN_MS) return false;
  return true;
}
// B8 (M-17/M-18): connectivity bookkeeping + bounded retry. sbRestNetFails
// counts consecutive fetch-level failures (a request that got NO HTTP
// response at all — a 429/5xx response still proves the network is up
// and resets the count). sbNetDownAt is stamped on the 3rd failure.
var sbRestNetFails = 0;
var sbNetDownAt = 0;
var SB_NET_DOWN_MS = 30000;
var SB_NET_FAIL_THRESHOLD = 3;
var SB_REST_MAX_ATTEMPTS = 3; // B8 (M-18): initial try + at most 2 retries, 429/5xx only
var SB_REST_RETRY_CAP_MS = 10000; // B8: never wait longer than this for one retry (Retry-After is capped too)
// v34 (P1-2): fetch with an AbortController timeout. A request that hangs
// (slow network, dead connection) rejects after sbFetchTimeoutMs so the
// sync lock is released instead of holding "Syncing…" forever.
function sbFetchWithTimeout(url, init) {
  if (typeof fetch !== 'function') return Promise.reject(new Error('no-fetch'));
  if (typeof AbortController !== 'function') return fetch(url, init).then(function (res) { sbRestNetOk(); return res; }, function (err) { sbRestNetFailed(); throw err; });
  var ctrl = new AbortController();
  var timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, sbFetchTimeoutMs);
  init = init || {};
  init.signal = ctrl.signal;
  // B8 (M-17): every request feeds the connectivity bookkeeping — a
  // response of ANY status proves the path is alive; only a rejection
  // (network down, DNS, timeout) counts toward "offline". On the 3rd
  // consecutive failure a background probe is kicked off (see below).
  return fetch(url, init).then(function (res) { clearTimeout(timer); sbRestNetOk(); return res; }, function (err) { clearTimeout(timer); sbRestNetFailed(); throw err; });
}
function sbRestNetOk() { sbRestNetFails = 0; sbNetDownAt = 0; }
function sbRestNetFailed() {
  sbRestNetFails++;
  if (sbRestNetFails >= SB_NET_FAIL_THRESHOLD) {
    sbNetDownAt = Date.now();
    sbProbeKick(); // background re-check; its result gates the next cycle via sbIsOnline()
  }
}
var sbProbeInFlight = false;
function sbProbeKick() {
  // B8 (M-17): one probe at a time, fire-and-forget. A success clears
  // the offline window at once; a failure extends it by another 30s
  // (the next cycle's own calls re-prove the failure and re-kick).
  if (sbProbeInFlight) return;
  sbProbeInFlight = true;
  sbProbeOnline().then(function () { sbProbeInFlight = false; }, function () { sbProbeInFlight = false; });
}
function sbProbeOnline() {
  // B8 (M-17): tiny connectivity probe — the GoTrue health endpoint, 5s
  // cap, no auth needed. ANY HTTP response proves the path to Supabase
  // is alive (even a 4xx); only a fetch failure means offline.
  if (typeof fetch !== 'function') return Promise.resolve(false);
  var ctrl = null, timer = null;
  try {
    if (typeof AbortController === 'function') { ctrl = new AbortController(); timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 5000); }
  } catch (e) {}
  var init = {};
  if (ctrl) init.signal = ctrl.signal;
  return fetch(SB_URL + '/auth/v1/health', init).then(function () {
    if (timer) clearTimeout(timer);
    sbRestNetOk();
    return true;
  }, function () {
    if (timer) clearTimeout(timer);
    sbNetDownAt = Date.now();
    return false;
  });
}
function sbAuthFetch(path, opts) {
  opts = opts || {};
  if (typeof fetch !== 'function') return Promise.reject(new Error('no-fetch'));
  var headers = { 'apikey': SB_ANON_KEY, 'Authorization': 'Bearer ' + (opts.token || SB_ANON_KEY), 'Content-Type': 'application/json' };
  var init = { method: opts.method || 'GET', headers: headers };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  return sbFetchWithTimeout(SB_URL + path, init).then(function (res) {
    if (res.status === 204) return { ok: res.ok, status: res.status, data: null };
    return res.json().catch(function () { return null; }).then(function (data) {
      return { ok: res.ok, status: res.status, data: data };
    });
  });
}
function sbRest(method, path, token, body, prefer) {
  if (typeof fetch !== 'function') return Promise.reject(new Error('no-fetch'));
  // B8 (M-18): bounded retry for 429/5xx ONLY — at most SB_REST_MAX_ATTEMPTS
  // tries in total, exponential backoff (500ms, then 1000ms), honouring
  // Retry-After (seconds, capped). Any other 4xx is never retried, and
  // a network failure (no response) is never retried here either — it
  // feeds the offline bookkeeping instead, and the outbox + next cycle
  // replay the call. (A retried POST replays exactly like the next
  // cycle's outbox replay already would; tables with business unique
  // keys turn a commit-then-500 duplicate into a 409, never a silent dup.)
  var attempts = 0;
  function attempt() {
    attempts++;
    sbSyncRestCalls++; // v53 diag: one REST round-trip per sbRest call
    var headers = { 'apikey': SB_ANON_KEY, 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' };
    if (prefer) headers['Prefer'] = prefer;
    var init = { method: method, headers: headers };
    if (body !== undefined) init.body = JSON.stringify(body);
    return sbFetchWithTimeout(SB_URL + '/rest/v1/' + path, init).then(function (res) {
      if (res.status === 204) return { ok: res.ok, status: res.status, data: null };
      return res.json().catch(function () { return null; }).then(function (data) {
        var out = { ok: res.ok, status: res.status, data: data };
        if (!res.ok && (res.status === 429 || res.status >= 500) && attempts < SB_REST_MAX_ATTEMPTS) return retryAfter(out, res);
        return out;
      });
    });
  }
  function retryAfter(out, res) {
    var wait = 500 * Math.pow(2, attempts - 1); // 500ms, then 1000ms
    try {
      var ra = res.headers && res.headers.get ? res.headers.get('Retry-After') : null;
      if (ra !== null && ra !== undefined && ra !== '') {
        var secs = parseInt(ra, 10);
        if (!isNaN(secs) && secs >= 0) wait = Math.min(secs * 1000, SB_REST_RETRY_CAP_MS);
      }
    } catch (e) {}
    sbRestNoteRetry();
    return new Promise(function (resolve) { setTimeout(function () { resolve(attempt()); }, wait); });
  }
  return attempt();
}
function sbRestNoteRetry() {
  // B8 (M-18): surface the retry in the status line — transiently, on
  // the two visible nodes only, without persisting a status state (a
  // persisted "retrying" would lie on the login screen if the app died
  // mid-retry; the cycle's own end state overwrites this right after).
  // Only while a school sync is live: a login-time call must not write
  // sync status.
  try {
    if (!sbSyncActive()) return;
    if (typeof document === 'undefined' || !document.getElementById) return;
    var txt = t('sbSyncRetrying');
    var sl = document.getElementById('sbStatusLine'); if (sl) sl.textContent = txt;
    var lg = document.getElementById('sbStatus'); if (lg) lg.textContent = txt;
  } catch (e) {}
}
// Phase 3 (v78): Supabase Storage upload for school logos / student
// photos. The server holds the buckets (SQL 28) and the URL columns
// (logo_url / photo_url); the old Data URL columns stay as fallback.
// Uploads happen at SAVE time, awaited, so the sync sends the URL
// instead of the data URL. Every helper here resolves to null on ANY
// failure (offline, no session, no server school, rejected upload) —
// a null result is NOT an error, it just keeps the data URL path.
function sbStoragePublicUrl(bucket, path) { return SB_URL + '/storage/v1/object/public/' + bucket + '/' + path; }
function dataUrlToBlob(url) {
  try {
    if (!url || typeof url !== 'string' || url.indexOf('data:') !== 0) return null;
    if (typeof atob === 'undefined' || typeof Blob === 'undefined' || typeof Uint8Array === 'undefined') return null;
    var comma = url.indexOf(',');
    if (comma < 0) return null;
    var mime = url.slice(5, comma).split(';')[0] || 'application/octet-stream';
    var bin = atob(url.slice(comma + 1));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  } catch (e) { return null; }
}
function sbUploadImage(bucket, path, dataUrl) {
  // POST /storage/v1/object/<bucket>/<path> with x-upsert: true.
  // Returns Promise<public URL | null>. Never rejects.
  return sbGetValidToken().then(function (token) {
    if (!token) return null;
    var blob = dataUrlToBlob(dataUrl);
    if (!blob) return null;
    if (typeof fetch !== 'function') return null;
    var headers = { 'apikey': SB_ANON_KEY, 'Authorization': 'Bearer ' + token, 'Content-Type': blob.type || 'application/octet-stream', 'x-upsert': 'true' };
    return sbFetchWithTimeout(SB_URL + '/storage/v1/object/' + bucket + '/' + path, { method: 'POST', headers: headers, body: blob }).then(function (res) {
      return res.ok ? sbStoragePublicUrl(bucket, path) : null;
    }).catch(function () { return null; });
  }).catch(function () { return null; });
}
function sbSchoolIdForUpload() {
  // The server school UUID for the logged-in school, from the stored
  // local->server map (sbSaveServerSchool). Null for local-only
  // accounts and schools not yet linked to the server.
  try {
    if (typeof state === 'undefined' || !state || !state.user || !state.user.uid) return null;
    var m = sbServerSchoolMap();
    return m[state.user.uid] || null;
  } catch (e) { return null; }
}
function sbUploadStudentPhoto(studentId, dataUrl) {
  if (!studentId || !dataUrl) return Promise.resolve(null);
  var schoolId = sbSchoolIdForUpload();
  if (!schoolId) return Promise.resolve(null);
  if (!sbSyncActive() || !sbIsOnline()) return Promise.resolve(null);
  return sbUploadImage('student-photos', schoolId + '/' + studentId + '.jpg', dataUrl);
}
function sbUploadSchoolLogo(dataUrl) {
  if (!dataUrl) return Promise.resolve(null);
  var schoolId = sbSchoolIdForUpload();
  if (!schoolId) return Promise.resolve(null);
  if (!sbSyncActive() || !sbIsOnline()) return Promise.resolve(null);
  return sbUploadImage('school-logos', schoolId + '/logo.png', dataUrl);
}
// v137 (photo privacy): role-verified signed photo URLs from the
// photo-url edge function (supabase/functions/photo-url). While the
// function is absent (404) every helper resolves null and the app keeps
// the public-URL fallback, so shipping the app before the function is
// safe. Signed URLs are cached by their ORIGINAL public URL, in memory
// only, and never persisted — an expired entry just falls back to the
// stored URL.
var SB_PHOTO_FN = SB_URL + '/functions/v1/photo-url';
var sbSignedPhotoCache = {};
function sbIsSbPhotoUrl(u) { return typeof u === 'string' && u.indexOf(SB_URL + '/storage/v1/object/public/') === 0; }
function sbCacheSignedPhoto(orig, signed, secs, studentId) {
  if (!orig || !signed) return;
  var ms = (typeof secs === 'number' && secs > 60 ? secs : 300) * 1000;
  sbSignedPhotoCache[orig] = { url: signed, exp: Date.now() + ms - 30000, sid: studentId || null };
}
function sbSignedPhotoFor(u) {
  var c = u ? sbSignedPhotoCache[u] : null;
  return (c && c.exp > Date.now()) ? c.url : null;
}
function sbDisplayPhoto(u) {
  if (!sbIsSbPhotoUrl(u)) return u;
  var signed = sbSignedPhotoFor(u);
  if (signed) return signed;
  // v145: student-photos is a PRIVATE bucket (scoped SQL 49 flip) - an
  // unsigned public URL can only render as a broken image there, so the
  // caller gets '' and falls back to initials. school-logos stays public
  // (dashboard / receipts / ID cards render it without a signing session),
  // so its public fallback still loads.
  return u.indexOf('/object/public/student-photos/') !== -1 ? '' : u;
}
function sbPhotoSignRequest(body, bearer) {
  if (typeof fetch !== 'function') return Promise.resolve(null);
  // v138: the functions gateway requires the publishable key (the legacy anon JWT is rejected there). Owner calls still send the user's JWT as the bearer; teacher/parent calls use the publishable key.
  var headers = { 'apikey': SB_PUB_KEY, 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (bearer || SB_PUB_KEY) };
  return sbFetchWithTimeout(SB_PHOTO_FN, { method: 'POST', headers: headers, body: JSON.stringify(body) }).then(function (res) {
    if (!res || !res.ok) return null;
    return res.json().then(function (d) { return (d && d.ok) ? d : null; }).catch(function () { return null; });
  }).catch(function () { return null; });
}
// Owner batch re-mint: one call signs the logo + every student photo of
// the caller's school; results are cached under their public URLs.
// v141: signed URLs live 5 minutes; re-mint every 4 so an idle logged-in
// page keeps a valid signed URL after the bucket flip (all roles - the
// dispatcher inside picks staff token, parent token, or owner JWT).
// v141: re-minting rides the existing 30s sync tick (one interval per
// session - the v32 invariant): a tick more than 240s after the last
// mint refreshes, so an idle logged-in page keeps a valid signed URL.
function sbPhotoReMintTick() {
  try {
    if (typeof state === 'undefined' || !state.user) return;
    if (!sbIsOnline()) return;
    if (!sbSyncActive() && !state.cloudTeacherToken && !state.cloudParentToken && !state.cloudStaffToken) return;
    var soon = Date.now() + 90000;
    for (var k in sbSignedPhotoCache) {
      if (sbSignedPhotoCache[k] && sbSignedPhotoCache[k].exp < soon) { sbRefreshSignedPhotos(); return; }
    }
  } catch (e) {}
}
// v141: a backgrounded tab suspends timers; re-mint when the page comes
// back to the foreground so a resumed page never renders an expired URL.
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('visibilitychange', function () {
    try { if (!document.hidden && typeof sbRefreshSignedPhotos === 'function') sbRefreshSignedPhotos(); } catch (e) {}
  });
}
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('focus', function () {
    try { if (typeof sbRefreshSignedPhotos === 'function') sbRefreshSignedPhotos(); } catch (e) {}
  });
}
// v152 (Bug B): a background photo re-mint must never rebuild the
// app while a photo/logo pick is pending — the rebuild destroys the
// file input (and the pending value with it), so the user's pick is
// silently lost on Save. The signed URLs are still cached; the next
// ordinary render applies them.
function sbHasPendingFile() {
  try { return pendingLogo !== null || pendingPhoto !== null; } catch (e) { return false; }
}
function sbReMintRender() {
  if (sbHasPendingFile()) return;
  if (typeof renderApp === 'function') renderApp();
}
function sbRefreshSignedPhotos() {
  try {
    sbSyncAutoStart(); // v142: the re-mint due-check rides the 30s tick, so any session that signs photos must have the tick running (login and restore, every role)
    // v142: the old owner-only gate (sbSyncActive) silently skipped every
    // cloud role - caught by the harness runtime tests, not by strings.
    var signedRole = typeof state !== 'undefined' && state && (sbSyncActive() || state.cloudTeacherToken || state.cloudParentToken || state.cloudStaffToken);
    if (!signedRole || !sbIsOnline()) return;
    // v141 (photo privacy): a parent/student session re-mints its ONE
    // student photo through the SQL 52 session token - the PIN is long
    // gone by now, and the server still enforces the single-student scope.
    if (state.cloudParentToken && state.user && state.user.cloud) {
      var pme = (db && db.students ? db.students : []).find(function (x) { return x.id === state.user.studentId; });
      if (pme && pme.srvId && sbIsSbPhotoUrl(pme.photo)) {
        sbPhotoSignRequest({ action: 'student', student_id: pme.srvId, parent_token: state.cloudParentToken }).then(function (d) {
          if (d && d.url) { sbCacheSignedPhoto(pme.photo, d.url, d.expires_in); sbReMintRender(); }
        });
      }
      return;
    }
    // v141: a cloud teacher re-signs the photos they have viewed (the
    // slice only carries photos fetched on demand, so this stays small).
    if (state.cloudTeacherToken && state.user && state.user.cloud) {
      // v144: re-mint the photos the teacher has actually viewed, straight
      // from the signed-URL cache. The v141 loop scanned db.students[].photo,
      // but the teacher slice carries NO photo URLs (SQL 24: photos are
      // fetched on demand via ss_teacher_student_photo), so the loop matched
      // nothing and teacher photos died at expiry - caught by the live idle
      // TTL proof. The cache remembers which student each URL belongs to.
      var teacherDue = Date.now() + 90000;
      Object.keys(sbSignedPhotoCache).forEach(function (orig) {
        var c = sbSignedPhotoCache[orig];
        if (!c || !c.sid || c.exp > teacherDue) return;
        sbPhotoSignRequest({ action: 'student', student_id: c.sid, teacher_token: state.cloudTeacherToken }).then(function (d) {
          if (d && d.url) { sbCacheSignedPhoto(orig, d.url, d.expires_in, c.sid); sbReMintRender(); }
        });
      });
      return;
    }
    // v140 (photo privacy): a cloud staff/principal session re-mints through
    // its staff token (action 'school'); the function scopes the batch like
    // the login payload (principal: whole school, staff: own classes,
    // accountant: refused). No JWT is involved, so no bearer is sent.
    if (state.cloudStaffToken && state.user && state.user.cloud && state.role !== 'accountant') {
      sbPhotoSignRequest({ action: 'school', staff_token: state.cloudStaffToken }).then(function (d) {
        if (!d || !d.urls) return;
        var sid = state.user.schoolServerId; if (!sid) return;
        Object.keys(d.urls).forEach(function (k) {
          var orig = (k === 'logo') ? sbStoragePublicUrl('school-logos', sid + '/logo.png') : sbStoragePublicUrl('student-photos', sid + '/' + k + '.jpg');
          sbCacheSignedPhoto(orig, d.urls[k], d.expires_in);
        });
        sbReMintRender(); // v140: re-render so staff avatars pick up the signed URLs
      });
      return;
    }
    sbGetValidToken().then(function (token) {
      if (!token) return;
      var sidCheck = sbSchoolIdForUpload();
      var soon164 = Date.now() + 90000;
      var needMint164 = false;
      if (typeof db !== 'undefined' && db) {
        if (db.profile && sbIsSbPhotoUrl(db.profile.logo)) {
          var lc = sbSignedPhotoCache[db.profile.logo];
          if (!lc || lc.exp <= soon164) needMint164 = true;
        }
        (db.students || []).forEach(function (s) {
          if (s && sbIsSbPhotoUrl(s.photo)) {
            var sc = sbSignedPhotoCache[s.photo];
            if (!sc || sc.exp <= soon164) needMint164 = true;
          }
        });
      }
      if (sidCheck && !needMint164 && Object.keys(sbSignedPhotoCache).length > 0) return;
      sbPhotoSignRequest({ action: 'school' }, token).then(function (d) {
        if (!d || !d.urls) return;
        var sid = sbSchoolIdForUpload(); if (!sid) return;
        var changed164 = false;
        Object.keys(d.urls).forEach(function (k) {
          var orig = (k === 'logo') ? sbStoragePublicUrl('school-logos', sid + '/logo.png') : sbStoragePublicUrl('student-photos', sid + '/' + k + '.jpg');
          var cur = sbSignedPhotoCache[orig];
          if (!cur || cur.exp <= soon164) { sbCacheSignedPhoto(orig, d.urls[k], d.expires_in); changed164 = true; }
        });
        if (changed164) sbReMintRender(); // v139: renderApp so the sidebar logo picks up the signed URL too
      });
    });
  } catch (e) {}
}
// Cloud student/parent login: the payload's photo_url is exchanged for a
// signed URL while the PIN is still in scope (POST body only, never a
// query string, never stored). A missing function keeps the public URL.
function sbPrefetchCloudPhoto(payload, serverId, adm, pin) {
  try {
    var stu = payload && payload.student;
    if (!stu || !stu.id || !sbIsSbPhotoUrl(stu.photo_url)) return;
    sbPhotoSignRequest({ action: 'student', student_id: stu.id, school_id: serverId, admission_no: adm, pin: pin }).then(function (d) {
      if (d && d.url) { sbCacheSignedPhoto(stu.photo_url, d.url, d.expires_in); sbReMintRender(); } // v139: renderApp so the sidebar avatar picks up the signed URL too
    });
  } catch (e) {}
}
// Fire-and-forget wrappers for the save paths. The save itself NEVER
// waits for the upload (the admission/settings forms stay synchronous,
// exactly as before). On success the Storage URL is recorded on the
// local row and persisted, so the NEXT sync cycle's hash diff queues
// an update that sends the URL instead of the data URL. If the first
// flush already sent the data URL, that same update corrects the
// server row to the URL (and nulls the data URL) on the next cycle.
function sbUploadStudentPhotoBg(studentId, dataUrl) {
  sbUploadStudentPhoto(studentId, dataUrl).then(function (url) {
    if (!url) return;
    try {
      if (typeof db === 'undefined' || !db || !db.students) return;
      var s = db.students.find(function (x) { return x.id === studentId; });
      if (!s) return;
      s.photoUrl = url;
      saveDB(db);
    } catch (e) {}
  });
}
function sbUploadSchoolLogoBg(dataUrl) {
  sbUploadSchoolLogo(dataUrl).then(function (url) {
    if (!url) return;
    try {
      if (typeof db === 'undefined' || !db || !db.profile) return;
      db.profile.logoUrl = url;
      db.profile.logo = url;
      saveDB(db);
      if (typeof renderApp === 'function') renderApp();
      if (typeof sbSyncScheduleFlush === 'function') sbSyncScheduleFlush();
    } catch (e) {}
  });
}
// v154: password strength — min 8 chars, no common/guessable passwords.
// Free alternative to Supabase's Pro-only leaked-password check. Returns an
// i18n key for the problem, or '' when the password is acceptable.
var PW_COMMON = ['password','password1','password12','password123','passw0rd','p@ssw0rd','12345678','123456789','1234567890','0123456789','11111111','00000000','12341234','123123123','1q2w3e4r','1qaz2wsx','qwertyui','qwerty123','qwertyuiop','abc12345','abcd1234','abcdefgh','iloveyou','admin123','admin1234','welcome1','welcome123','letmein1','school123','school1234','schoolsaathi','saathi123','teacher123','student123','principal1','india123','bihar123','patna123','test1234','changeme','default123'];
function pwProblem(pw) {
  pw = String(pw == null ? '' : pw);
  if (pw.length < 8) return 'tPwShort';
  var low = pw.toLowerCase();
  if (PW_COMMON.indexOf(low) !== -1) return 'tPwWeak';
  if (/^(.)\1+$/.test(pw)) return 'tPwWeak';
  if (/^(0123456789|1234567890)/.test(pw) && pw.length <= 10) return 'tPwWeak';
  return '';
}
function sbSignUp(email, pw, school, name, captchaToken) {
  var body = { email: email, password: pw, data: { school: school, name: name } };
  if (captchaToken) body.gotrue_meta_security = { captcha_token: captchaToken };
  return sbAuthFetch('/auth/v1/signup', { method: 'POST', body: body });
}
function sbSignIn(email, pw, captchaToken) {
  var body = { email: email, password: pw };
  if (captchaToken) body.gotrue_meta_security = { captcha_token: captchaToken };
  return sbAuthFetch('/auth/v1/token?grant_type=password', { method: 'POST', body: body });
}
function sbSignOut(token) {
  // v180: scope=local signs out ONLY this device/browser instead of killing
  // every active session across the admin's other phones/laptops.
  return sbAuthFetch('/auth/v1/logout?scope=local', { method: 'POST', token: token, body: {} });
}
function sbRefresh(refreshToken) {
  return sbAuthFetch('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refreshToken } });
}
function sbRecover(email, captchaToken) {
  var body = { email: email };
  if (captchaToken) body.gotrue_meta_security = { captcha_token: captchaToken };
  return sbAuthFetch('/auth/v1/recover', { method: 'POST', body: body });
}
function sbGetUser(token) {
  return sbAuthFetch('/auth/v1/user', { method: 'GET', token: token });
}
function sbSetNewPassword(recoveryToken, pw) {
  return sbAuthFetch('/auth/v1/user', { method: 'PUT', token: recoveryToken, body: { password: pw } });
}
// v75 (P1-3): session-scoped storage for tokens and cloud snapshots.
// v152 (logout-on-close fix): the Supabase bearer token and the cloud
// teacher/student/staff snapshots now ALSO live in localStorage, sealed by
// the vault (v147) — sessionStorage dies with the tab/PWA, so a token kept
// only there logged every server-linked school out on the next reopen
// (restoreSession validated the server session, found nothing to refresh
// from, and wiped the good local session too). localStorage is the durable
// copy; sessionStorage stays as the fast in-tab read. sessGet re-seeds
// sessionStorage from localStorage when the tab is fresh but KEEPS the
// localStorage copy — the old one-time adoption (copy + delete) is what
// made the logout survive exactly one reopen. Logout still clears both
// storages (sessRemove), so a logged-out token stops working.
function sessGet(key) {
  // v147: session snapshots are sealed at rest (vault.js). Legacy
  // plaintext still decodes, so old snapshots keep working.
  try { var r = sessionStorage.getItem(key); if (r) { var d = vaultDecode(r); if (d !== null) return d; } } catch (e) {}
  try {
    var old = localStorage.getItem(key);
    if (old) { var od = vaultDecode(old); if (od !== null) { try { sessionStorage.setItem(key, vaultEncode(od)); } catch (e2) {} return od; } }
  } catch (e4) {}
  return null;
}
function sessSet(key, val) {
  try { localStorage.setItem(key, vaultEncode(val)); } catch (e) {}
  try { sessionStorage.setItem(key, vaultEncode(val)); } catch (e2) {}
}
function sessRemove(key) {
  try { sessionStorage.removeItem(key); } catch (e) {}
  try { localStorage.removeItem(key); } catch (e2) {}
}
function sbStoreSession(d) {
  try {
    var s = { access_token: d.access_token, refresh_token: d.refresh_token || '', expires_at: Date.now() + ((d.expires_in || 3600) * 1000), user_id: (d.user && d.user.id) || '', email: (d.user && d.user.email) || '' };
    sessSet(SB_SESSION_KEY, JSON.stringify(s));
    sbSessionExpired = false; // v34 (P1-3): a fresh session is never expired
    return s;
  } catch (e) { return null; }
}
function sbLoadSession() {
  // v169: always pick the freshest token between localStorage and sessionStorage
  // so a refresh rotated in another tab never leaves this tab using a stale refresh_token.
  var a = null, b = null;
  try { var rl = localStorage.getItem(SB_SESSION_KEY); if (rl) a = JSON.parse(vaultDecode(rl) || 'null'); } catch (e1) {}
  try { var rs = sessionStorage.getItem(SB_SESSION_KEY); if (rs) b = JSON.parse(vaultDecode(rs) || 'null'); } catch (e2) {}
  if (a && b) {
    var best = ((a.expires_at || 0) >= (b.expires_at || 0)) ? a : b;
    if (best === a) { try { sessionStorage.setItem(SB_SESSION_KEY, vaultEncode(JSON.stringify(a))); } catch (e3) {} }
    return best;
  }
  if (a) { try { sessionStorage.setItem(SB_SESSION_KEY, vaultEncode(JSON.stringify(a))); } catch (e4) {} return a; }
  return b;
}
function sbClearSession() { sbRefreshInFlight = null; try { sessRemove(SB_SESSION_KEY); } catch (e) {} }
var sbRefreshInFlight = null;
function sbGetValidToken() {
  var s = sbLoadSession();
  if (!s || !s.access_token) return Promise.resolve(null);
  if (s.expires_at && s.expires_at - Date.now() > 300000) return Promise.resolve(s.access_token);
  if (!s.refresh_token) return Promise.resolve(null);
  if (sbRefreshInFlight) return sbRefreshInFlight;
  var usedRefresh = s.refresh_token;
  sbRefreshInFlight = sbRefresh(usedRefresh).then(function (r) {
    sbRefreshInFlight = null;
    if (r && r.ok && r.data && r.data.access_token) {
      var s2 = sbStoreSession(r.data);
      return s2 ? s2.access_token : null;
    }
    // v169: never log out on transient 5xx/429/network hiccups.
    if (!r || !r.status || r.status === 429 || r.status >= 500) return null;
    // v169: if another tab rotated the refresh token while we were in flight, adopt it.
    var latest = sbLoadSession();
    if (latest && latest.access_token && latest.refresh_token && latest.refresh_token !== usedRefresh) {
      return latest.access_token;
    }
    sbSessionExpired = true;
    sbClearSession();
    return null;
  }).catch(function () { sbRefreshInFlight = null; return null; });
  return sbRefreshInFlight;
}
// Phase 1 (CR-1/H-1): boot-time server validation for a server-linked
// school session. Returns Promise<boolean>. true = the server still
// accepts the session — OR the network failed, in which case the boot
// falls back to the local session exactly as before (offline boot is
// unchanged). false = the SERVER rejected the token (revoked/expired),
// and the stored session must be dropped. The boot never hangs on a
// dead connection: after 10s the validation gives up and treats the
// device as offline (the sync cycle retries in the background, and its
// own session-expired handling then applies).
function sbValidateSchoolSession() {
  var checked = sbGetValidToken().then(function (tok) {
    if (!tok) {
      // v104: NO stored session is not "offline" — the school is not
      // authenticated. Restoring such a school into the dashboard
      // leaves sbSyncActive() null forever: every save silently skips
      // its diff, nothing ever queues, and the UI still says "Backed up
      // to the server" (live 12 Nov: Remove Holiday failed five checks
      // in a row). Drop to the login screen. A stored session whose
      // token cannot be refreshed is genuinely offline (keep) unless
      // the server rejected it (drop).
      // v152: the session now persists in vault-sealed localStorage
      // (sessSet/sessGet), so a fresh tab CAN refresh from it — this
      // branch only fires when there genuinely is no stored session
      // (e.g. first login after this fix, or storage cleared).
      if (!sbLoadSession()) return false;
      return !sbSessionExpired;
    }
    return sbGetUser(tok).then(function (r) {
      return !!r.ok; // non-2xx = the server rejected this token
    }, function () { return true; }); // network error = offline, keep the local session
  }, function () { return true; }); // network error = offline, keep the local session
  var giveUp = new Promise(function (resolve) { setTimeout(function () { resolve(true); }, 10000); });
  return Promise.race([checked, giveUp]);
}
function sbHealSchoolSession() {
  // v104: adopt a stored Supabase session into state.sb when the
  // restore missed it (validation give-up race, or a session stored
  // after restore). Without this a tab can sit session-less forever
  // even though a valid session exists in storage — sync stays dead
  // while the UI looks logged in.
  try {
    if (typeof state === 'undefined' || !state || !state.user || state.user.role !== 'school') return false;
    if (state.sb && state.sb.uid) return true;
    var ss = sbLoadSession();
    if (ss && ss.user_id && (!ss.email || ss.email === state.user.email)) { state.sb = { uid: ss.user_id, email: ss.email || state.user.email }; return true; }
  } catch (e) {}
  return false;
}
function sbIsLocalOnlySchool() {
  // v37: a school account with NO server session — no sbUid on the
  // account AND no live server session. Either one present means the
  // account is server-linked. (Checked against both because the
  // session can be set without the account row carrying sbUid yet.)
  if (typeof state === 'undefined' || !state || !state.user || state.user.role !== 'school') return false;
  return !state.user.sbUid && !(state.sb && state.sb.uid);
}
function sbSetStatus(st, detail) {
  // v37: a local-only school account has no server to back up to — every
  // status it writes becomes the local-only line, never "Backup failed"
  // or "Offline" for a backup that cannot exist.
  if (sbIsLocalOnlySchool()) { st = 'local-only'; detail = ''; }
  // v36 (logout-backup race): a sync cycle that was in flight at logout
  // keeps running after the session is cleared — its failure (no token /
  // network) used to overwrite the status with "Backup failed" on the
  // login screen, although the data was safe in the outbox and retries
  // on the next login. Failure states are only ever written while a
  // school is logged in; after logout they are dropped and the last
  // truthful status stands. (The parameter is named `st` so it does not
  // shadow the global `state` this guard reads.)
  if ((st === 'failed' || st === 'offline' || st === 'session-expired') && (typeof state === 'undefined' || !state || !state.user || state.user.role !== 'school')) return;
  // v148 (bug 2): the first post-login cycle settling ends the dashboard loading state.
  if (sbFirstLoadPending && st !== 'syncing' && st !== 'uploading') sbFirstLoadDone();
  // v43: the stored status is stamped with the build that wrote it, so
  // a failure from an older build can be recognised as stale (see
  // sbStatusText). The stamp is part of the stored record, never shown.
  try { localStorage.setItem(SB_STATUS_KEY, vaultEncode(JSON.stringify({ state: st, at: new Date().toISOString(), detail: detail || '', v: APP_VERSION }))); } catch (e) {}
  // v43: keep the two visible status lines in step with the stored
  // state. Both lines are rendered once (Settings on navigation, login
  // screen on showLogin) and no re-render follows a background cycle,
  // so without this the Settings line kept showing the state it was
  // rendered with — live v42: "Syncing…" for ~150s after the cycle had
  // finished. Updating the two known nodes here is far cheaper than a
  // full renderApp on every cycle, and it cannot swallow a tap the way
  // a re-render can (see the pull render gate below).
  try {
    if (typeof document !== 'undefined' && document.getElementById) {
      var txt43 = sbStatusText();
      var sl43 = document.getElementById('sbStatusLine'); if (sl43) sl43.textContent = txt43;
      var lg43 = document.getElementById('sbStatus'); if (lg43) lg43.textContent = txt43;
      sbSyncDetailsRefresh(); // v53: keep the Settings sync-details section in step
      // v186: topbar sync chip removed — sync status + Sync now live
      // in Settings → Server Backup only (no always-visible chip).
    }
  } catch (e2) {}
}
// v186: topbar sync chip removed at the user's request ("Backed up"
// must not show at the top). The chip refresh + tap-target functions
// were deleted with it; sync status lives on the Settings status line
// and in Server Backup details, and "Sync now" stays in sbSyncDetailsHtml.
function sbSyncNow(btn) {
  // v185 Q-7: manual "Sync now" in Settings → Sync details. Triggers
  // ONE existing sync cycle (sbSyncCycle) and shows its result in the
  // details section + a toast. No new sync engine, no data-logic
  // change: the cycle does exactly what a background cycle does.
  try {
    if (btn) btn.disabled = true;
    var done = function (r) {
      try {
        var msg = '';
        if (!r) msg = t('sbSyncFailed');
        else if (r.done) {
          var left = 0;
          try { left = sbOutboxLoad(state.sb.uid).length; } catch (e) {}
          msg = left ? t('sbSyncStillWaiting').replace('{n}', String(left)) : t('sbSyncDone');
        } else if (r.reason === 'offline') msg = t('sbSyncOffline');
        else if (r.reason === 'no-session' || r.reason === 'no-token') msg = t('sbStatusSessionExpired');
        else msg = t('sbSyncFailed');
        var el = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('sbSyncNowResult') : null;
        if (el) el.textContent = msg;
        if (typeof toast === 'function') toast(msg);
      } catch (e2) {}
      try { if (btn) btn.disabled = false; } catch (e3) {}
      try { sbSyncDetailsRefresh(); } catch (e4) {}
    };
    var p = null;
    try { p = sbSyncCycle(state.user, state.sb && state.sb.uid, null); } catch (e5) { p = null; }
    if (p && typeof p.then === 'function') p.then(done, function () { done({ done: false, reason: 'error' }); });
    else done({ done: false, reason: 'error' });
  } catch (e6) {
    try { if (btn) btn.disabled = false; } catch (e7) {}
  }
  return false;
}
function sbLoadStatus() {
  try { var r = vaultDecode(localStorage.getItem(SB_STATUS_KEY)); return r ? JSON.parse(r) : null; } catch (e) { return null; }
}
function sbAtLabel(iso) {
  // v43: "09/11/2026 22:15" in the DEVICE's local time, from the stored
  // ISO timestamp. Built through the Date so the phone shows its own
  // local time, not the stored UTC hour.
  try {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  } catch (e) { return ''; }
}
function sbStatusText() {
  // v37: while a local-only school is logged in, the line is the
  // local-only wording whatever the persisted status says — an old
  // "Backed up" written before v37 must not survive the upgrade.
  if (sbIsLocalOnlySchool()) return t('sbStatusLocalOnly');
  // v104: a server-linked school with no Supabase session is not
  // synced — the persisted "Backed up" line (written by an earlier
  // tab's cycle) must not stand while this tab cannot sync at all.
  if (typeof state !== 'undefined' && state && state.user && state.user.role === 'school' && state.user.sbUid && !(state.sb && state.sb.uid)) return t('sbStatusSessionExpired');
  var st = sbLoadStatus();
  if (!st) {
    // v47: no status was ever recorded on this device — claiming
    // "Backup pending" on a first visit is wrong. Show pending only
    // if the logged-in school actually has queued offline changes.
    try {
      var uid47 = (typeof state !== 'undefined' && state.user && state.user.sbUid) ? state.user.sbUid : null;
      if (uid47 && sbOutboxLoad(uid47).length) return t('sbStatusPending');
    } catch (e) {}
    return '';
  }
  if (st.state === 'local-only') return t('sbStatusLocalOnly'); // v37: persisted by sbSetStatus / logout for local-only accounts
  if (st.state === 'session-expired') return t('sbStatusSessionExpired'); // v34 (P1-3)
  if (st.state === 'not-linked') return t('sbStatusNotLinked'); // v34 (P0-1)
  if (st.state === 'synced') return t('sbStatusSynced') + (st.at ? ' ' + t('sbLastAttempt') + ': ' + sbAtLabel(st.at) : '');
  if (st.state === 'uploading') return t('sbStatusUploading');
  if (st.state === 'syncing') return t('sbStatusSyncing');
  // v42: a persisted 'pending'/'offline' state is only truthful while
  // the device is actually offline. A cycle that started offline
  // writes it, the device comes back online, the user logs out — and
  // the login screen then claimed "Offline — changes will sync when
  // you are back online" while online (live v41). While online, show
  // the pending wording instead; while offline, keep the Offline
  // wording. The truthful failed line (with its detail) is untouched.
  if (st.state === 'pending') return sbIsOnline() ? t('sbStatusPending') : t('sbStatusPendingSync');
  // v39: a failed backup used to show only the generic line, so a
  // failure that repeated every cycle (the live test account's
  // "Backup failed", last attempt 09/11/2026 20:24) could never be
  // diagnosed from the screen. The detail names the failing
  // operation (table + error, e.g. "ss_receipts: insert-ss_receipts"
  // or "ss_receipts 0/1") — short, capped, never a secret.
  // v43: a failure persisted by an OLDER build is stale the moment the
  // app updates — it describes a bug that may already be fixed, and the
  // login screen showed v41's PGRST102 failure on a fresh v42 load
  // before any v42 cycle had run (live v42). Until a cycle under THIS
  // version writes a fresh state, show the pending wording instead.
  // Records written before v43 carry no version at all and are stale by
  // the same rule. A failure written by the CURRENT version still shows
  // truthfully with its detail.
  if (st.state === 'failed' && st.v !== APP_VERSION) return t('sbStatusPending');
  if (st.state === 'failed') return t('sbStatusFailed') + (st.detail ? ' (' + String(st.detail).slice(0, 80) + ')' : '');
  if (st.state === 'offline') return sbIsOnline() ? t('sbStatusPending') : t('sbStatusOffline');
  return t('sbStatusPending');
}
function sbSyncDetailsHtml() {
  // v53: the Settings "Sync details" section — display only, no
  // behaviour change. The browser agent cannot run JS or read
  // localStorage, so the next live verifier reads the outbox count,
  // last cycle duration/result and the queued entries from this HTML.
  // Everything is escaped; the queued list shows the first 10 entries
  // as "table — key" plus "and N more".
  var d = sbSyncDiagLoad();
  var uid = (typeof state !== 'undefined' && state && state.sb && state.sb.uid) || null;
  var out = uid ? sbOutboxLoad(uid) : [];
  var lc = d.lastCycle || null, lf = d.lastFlush || null;
  var h = '<div class="muted mt-8">' + esc(t('sbSyncDetailsTitle')) + '</div>';
  h += '<div class="sync-lines mt-4">';
  h += '<div>' + esc(t('sbSyncPendingUploads')) + ': <b>' + out.length + '</b></div>';
  if (lc) {
    h += '<div>' + esc(t('sbSyncLastCycle')) + ': ' + esc(lc.result || '') + ' · ' + esc(lc.ms == null ? '' : (lc.ms / 1000).toFixed(1) + 's') + (lc.at ? ' · ' + esc(sbAtLabel(lc.at)) : '') + (lc.calls != null ? ' · ' + esc(String(lc.calls)) + ' ' + esc(t('sbSyncCalls')) : '') + '</div>';
    if (lc.detail) h += '<div>' + esc(t('sbSyncLastError')) + ': ' + esc(String(lc.detail).slice(0, 120)) + '</div>';
  } else {
    h += '<div>' + esc(t('sbSyncLastCycle')) + ': —</div>';
  }
  // v150 (security): the conflicts figure is re-read LIVE here, not
  // taken from the stored lastFlush diag. That diag is a flush-time
  // snapshot, so a conflict recorded after the last flush (a pull-time
  // record, the settlement prune, a manual resolve) left the line
  // stale on load — "conflicts 0" under a "Sync conflicts (5)"
  // heading. The heading and this line now always read the same
  // recorded total.
  if (lf) {
    h += '<div>' + esc(t('sbSyncLastFlush')) + ': ' + esc(t('sbSyncPushed')) + ' ' + esc(String(lf.pushed || 0)) + ' · ' + esc(t('sbSyncConflicts')) + ' ' + esc(String(sbSyncRecordedConflictCount())) + ' · ' + esc(t('sbSyncLeftover')) + ' ' + esc(String(lf.leftover || 0)) + ' · ' + esc(lf.ms == null ? '' : (lf.ms / 1000).toFixed(1) + 's') + (lf.calls != null ? ' · ' + esc(String(lf.calls)) + ' ' + esc(t('sbSyncCalls')) : '') + '</div>';
  }
  if (out.length) {
    h += '<div class="mt-4">' + esc(t('sbSyncQueued')) + ':</div>';
    out.slice(0, 10).forEach(function (e) { h += '<div>• ' + esc(e.table) + ' — ' + esc(String(e.key)) + (e.op ? ' (' + esc(String(e.op)) + ')' : '') + (e.failReason ? ' (' + esc(String(e.failReason).slice(0, 60)) + ')' : '') + '</div>'; });
    if (out.length > 10) h += '<div>… ' + esc(t('sbSyncAndMore').replace('{n}', String(out.length - 10))) + '</div>';
  }
  // v103: live sync-state diagnostics — the snapshot keys, session and
  // school-map state the diff depends on. Display only; the verifier
  // reads them from this HTML because the browser cannot run JS. The
  // holiday delete never queued live (12 Nov), so the first question
  // is whether the snapshot even holds the holiday key.
  try {
    var snapD = {};
    if (state && state.user && state.user.uid) snapD = sbSnapLoad(state.user.uid) || {};
    var holKeysD = snapD.ss_holidays ? Object.keys(snapD.ss_holidays) : [];
    h += '<div class="mt-4">Snapshot holidays: ' + (holKeysD.length ? esc(holKeysD.join(', ')) : '—') + '</div>';
    h += '<div>Local holidays: ' + esc(((typeof db !== 'undefined' && db && db.holidays) || []).map(function (hh) { return hh.id; }).join(', ') || '—') + '</div>';
    h += '<div>Online: ' + (sbIsOnline() ? 'yes' : 'no') + ' · Session: ' + ((state && state.sb && state.sb.uid) ? 'yes' : 'no') + ' · School mapped: ' + ((state && state.user && state.user.uid && (sbServerSchoolMap()[state.user.uid])) ? 'yes' : 'no') + '</div>';
  } catch (eD) {}
  // v185 Q-7: manual "Sync now" — one existing sync cycle, result shown
  // beside the button (and as a toast). No new sync engine.
  h += '<div class="toolbar mt-8"><button type="button" class="btn ghost sm" onclick="sbSyncNow(this)">↻ ' + esc(t('sbSyncNow')) + '</button><span class="muted" id="sbSyncNowResult"></span></div>';
  h += '</div>';
  return h;
}
function sbSyncDetailsRefresh() {
  // v53: re-render the Settings details node after a diag write, so
  // the section never lags one cycle behind. No-op when Settings is
  // not the visible view (the node does not exist). Called from
  // sbSetStatus and from both diag write sites.
  try {
    if (typeof document !== 'undefined' && document.getElementById) {
      var el = document.getElementById('sbSyncDetails');
      if (el) el.innerHTML = sbSyncDetailsHtml();
    }
  } catch (e) {}
  sbSyncConflictsRefresh(); // v107: the conflicts list lives beside the details
}
var SB_CONFLICT_TABLE_LABELS = { ss_students: 'Student', ss_teachers: 'Teacher', ss_staff: 'Staff', ss_fee_records: 'Fee record', ss_fee_structure: 'Fee structure', ss_attendance: 'Attendance', ss_marks: 'Marks', ss_exams: 'Exam', ss_homework: 'Homework', ss_notices: 'Notice', ss_holidays: 'Holiday', ss_timetable: 'Timetable', ss_online_tests: 'Online test', ss_test_submissions: 'Test submission', ss_receipts: 'Receipt', ss_schools: 'School profile' };
var SB_CONFLICT_HIDE_KEYS = { id: 1, school_id: 1, local_id: 1, created_at: 1, updated_at: 1, _adoptedByNaturalKey: 1, photo_url: 1, photo_data_url: 1 };
// v150 (security): field names that carry a credential. The conflict
// view prints rows field-by-field, and a teacher/staff row carries
// pw_hash (the salted login hash rides the server row — sbMapTeacher /
// sbMapStaff) while a student row carries parent_pin (the parent-PIN
// hash — sbMapStudent). Either used to render in the open. Names are
// matched case-insensitively with separators stripped, so a server
// column (pw_hash) and a local field (parentPinHash) redact alike.
var SB_CONFLICT_SECRET_KEYS = ['pwhash', 'passwordhash', 'password', 'passwd', 'parentpin', 'parentpinhash', 'pinhash', 'accesstoken', 'refreshtoken', 'token', 'secret'];
function sbSyncConflictIsSecret(k) {
  var lk = String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SB_CONFLICT_SECRET_KEYS.indexOf(lk) !== -1) return true;
  return lk.indexOf('password') !== -1 || lk.indexOf('token') !== -1 || lk.indexOf('secret') !== -1;
}
function sbSyncConflictLabel(k) {
  var map = { name: 'Name', admission_no: 'Admission no.', cls: 'Class', section: 'Section', phone: 'Phone', dob: 'Date of birth', gender: 'Gender', status: 'Status', amount: 'Amount', month: 'Month', fee_type: 'Fee type', date: 'Date', holiday_date: 'Date', reason: 'Reason', marks: 'Marks', exam_id: 'Exam', student_id: 'Student', title: 'Title', sub: 'Details', action: 'Action', details: 'Details', actor: 'By', ts: 'When', receipt_no: 'Receipt no.', total: 'Total', counter_no: 'Counter no.', profile: 'Profile', admCounter: 'Admission counter', receiptCounter: 'Receipt counter', feeExtras: 'Fee extras', pw_hash: 'Password', parent_pin: 'Parent PIN' };
  if (map[k]) return map[k];
  return String(k).replace(/_/g, ' ');
}
function sbSyncConflictRowHtml(row) {
  // v107: one side of a conflict — a readable field list, technical
  // columns hidden. Works for any table without a per-table mapper.
  if (!row || typeof row !== 'object') return '<div class="muted">—</div>';
  var keys = Object.keys(row).filter(function (k) { return !SB_CONFLICT_HIDE_KEYS[k]; });
  if (!keys.length) return '<div class="muted">—</div>';
  var h = '<div class="sync-lines">';
  keys.slice(0, 10).forEach(function (k) {
    // v150 (security): a credential field is never printed — the label
    // stays so the admin sees the field exists on both sides, but the
    // value is masked. The hash stays in the stored record (local
    // vault-sealed db only); only the rendering is redacted.
    if (sbSyncConflictIsSecret(k)) { h += '<div><b>' + esc(sbSyncConflictLabel(k)) + ':</b> ••••••</div>'; return; }
    var v = row[k];
    var vs = (v === null || v === undefined || v === '') ? '—' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
    h += '<div><b>' + esc(sbSyncConflictLabel(k)) + ':</b> ' + esc(vs.slice(0, 80)) + '</div>';
  });
  if (keys.length > 10) h += '<div>… ' + esc(String(keys.length - 10)) + ' more</div>';
  return h + '</div>';
}
function sbSyncConflictsHtml() {
  // v107: the unresolved-conflicts list in Settings → Server Backup.
  // Empty when there is nothing to resolve, so Settings stays clean.
  var list = (typeof db !== 'undefined' && db && db.syncConflicts) || [];
  if (!list.length) return '';
  var h = '<div class="mt-12"><div class="muted">' + esc(t('sbConflictsTitle')) + ' (' + list.length + ')</div>';
  h += '<p class="card-sub">' + esc(t('sbConflictsHint')) + '</p>';
  list.slice(0, 20).forEach(function (c, i) {
    var label = SB_CONFLICT_TABLE_LABELS[c.table] || c.table;
    h += '<div style="border:1px solid #e5e7eb;border-radius:8px;padding:10px;margin-top:8px">';
    h += '<div style="font-size:13px"><b>' + esc(label) + '</b> — ' + esc(String(c.key)) + (c.at ? ' · ' + esc(sbAtLabel(c.at)) : '') + '</div>';
    h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:6px"><div><div class="muted">' + esc(t('sbConflictsYours')) + '</div>' + sbSyncConflictRowHtml(c.localRow) + '</div><div><div class="muted">' + esc(t('sbConflictsServer')) + '</div>' + sbSyncConflictRowHtml(c.serverRow) + '</div></div>';
    h += '<div class="actions toolbar-start mt-8"><button type="button" class="btn sm" onclick="sbSyncResolveConflict(' + i + ', true)">' + esc(t('sbConflictsKeepMine')) + '</button><button type="button" class="btn ghost sm" onclick="sbSyncResolveConflict(' + i + ', false)">' + esc(t('sbConflictsUseServer')) + '</button></div>';
    h += '</div>';
  });
  if (list.length > 20) h += '<div class="muted">… ' + esc(String(list.length - 20)) + ' more</div>';
  return h + '</div>';
}
function sbSyncConflictsRefresh() {
  try { if (typeof document !== 'undefined' && document.getElementById) { var el = document.getElementById('sbSyncConflicts'); if (el) el.innerHTML = sbSyncConflictsHtml(); } } catch (e) {}
}
function sbSyncResolveConflict(idx, keepMine) {
  // v107: resolve one recorded conflict. School admin only — Settings
  // is school-only, and only the school role runs the sync cycle.
  // Keep mine: re-queue the LOCAL row as a fresh upsert with a new
  // timestamp, so the next push's conflict check (server updated_at
  // vs the new entry.at) lets the local version win. Use server: drop
  // the record; the snapshot is already re-based to the local row, so
  // the next pull restores the server version. When Keep mine cannot
  // queue (no session, or the local row is gone) the record is kept and
  // the admin is told — never silently switch the choice to Use server.
  if (state.role !== 'school') { toast(t('tNotAllowed')); return; }
  if (!db || !db.syncConflicts || !db.syncConflicts[idx]) return;
  var rec = db.syncConflicts[idx];
  // Keep mine: re-queue the LOCAL row as a fresh upsert with a new
  // timestamp, so the next push's conflict check (server updated_at vs
  // the new entry.at) lets the local version win. The row re-queued
  // MUST be rec.localRow — the copy preserved in the record at
  // conflict time. v107 re-read the CURRENT local row instead, but by
  // the time the admin clicks, the pull has already overwritten the
  // local row with the server version — so Keep mine pushed the server
  // version back onto the server and nothing changed (live 12 Nov).
  // Only when the record has no local copy (it always does since v107)
  // fall back to the current local row.
  if (keepMine) {
    var act = sbSyncActive();
    var localRow = rec.localRow || sbSyncLocalRow({ table: rec.table, key: rec.key });
    if (!act || !localRow) { toast(t('sbBackupFailed')); return; }
    // v108: the local row becomes the kept version NOW, before the
    // queue. The pull already overwrote it with the server version;
    // without this the flush's end-of-pass re-diff sees local !=
    // snapshot after the push and re-queues the server version, so
    // pass 2 pushes it back over the server and Keep mine loses.
    sbSyncSetLocalRow(rec.table, rec.key, localRow);
    sbOutboxAdd(act.uid, { table: rec.table, key: rec.key, op: 'upsert', row: JSON.parse(JSON.stringify(localRow)), at: new Date().toISOString() });
    toast(t('sbConflictsKept'));
  } else {
    toast(t('sbConflictsUsedServer'));
  }
  db.syncConflicts.splice(idx, 1);
  saveDB(db);
  sbSyncConflictsRefresh();
  sbSyncDetailsRefresh();
}
function sbLoadMig(uid) {
  try { var r = vaultDecode(localStorage.getItem(SB_MIGRATED_KEY + ':' + uid)); return r ? JSON.parse(r) : null; } catch (e) { return null; }
}
function sbSaveMig(uid, v) {
  try { localStorage.setItem(SB_MIGRATED_KEY + ':' + uid, vaultEncode(JSON.stringify(v))); } catch (e) {}
}
function sbServerSchoolMap() {
  try { var r = vaultDecode(localStorage.getItem(SB_SCHOOL_MAP_KEY)); return r ? JSON.parse(r) : {}; } catch (e) { return {}; }
}
function sbSaveServerSchool(localUid, serverId) {
  var m = sbServerSchoolMap(); m[localUid] = serverId;
  try { localStorage.setItem(SB_SCHOOL_MAP_KEY, vaultEncode(JSON.stringify(m))); } catch (e) {}
}
function sbGetServerSchoolId(sbUid, token) {
  // GET-only: the server school row owned by this Supabase user, or null.
  // Used to tell a school signing in on a second device apart from an
  // account that has no school at all (e.g. the platform owner).
  // v192: also selects `approved` for the one-time Super Admin approval gate.
  return sbRest('GET', 'ss_schools?select=id,name,principal,approved&owner_id=eq.' + encodeURIComponent(sbUid), token).then(function (r) {
    if (r.ok && Array.isArray(r.data) && r.data.length) return r.data[0];
    return null;
  });
}
function sbLoginNewSchool(meta, email, pw, uid, token, serverSchool) {
  // A school signing in with no local account yet: create the local
  // workspace from the server school row (second device) or the signup
  // metadata (fresh signup, not yet migrated), then log in and migrate.
  var school = (serverSchool && serverSchool.name) || meta.school || '';
  var name = (serverSchool && serverSchool.principal) || meta.name || email;
  var pwH = pw ? hashPwNew(pw) : '';
  var a = { uid: uniqueId('u'), name: name, school: school, email: email, pwHash: pwH, hashScheme: hashSchemeOf(pwH), role: 'school', sub: 'School Admin • ' + school, created: todayIST(), sbUid: uid };
  var list = loadAccounts(); list.push(a); saveAccounts(list);
  state.sb = { uid: uid, email: email };
  $('loginErr').classList.add('hidden');
  loginAs(a);
  // v32: one serialized cycle does it all — upload-missing into the
  // existing school row, then pull (for a fresh empty workspace the pull
  // IS the download), then flush. No separate download step and no
  // parallel migration: the v31 login fired both at once, and a
  // laptop-first login left the phone's student stranded.
  sbSyncCycle(a, uid, token).catch(function () {});
  sbSyncAutoStart();
}
function sbCheckSuperAdmin(token, email, uid) {
  // v94: a super admin has no school — no local account, no server school
  // row, no signup metadata. So the school login ends at "no school" for
  // them. Check the server FIRST (ss_is_super_admin, SQL 31) and open the
  // super admin portal when it says yes. Returns a promise of true/false.
  // The check is server-side (is_ss_admin reads ss_platform_admins), so
  // a forged local account can never open this portal.
  return sbRest('POST', 'rpc/ss_is_super_admin', token, {}).then(function (res) {
    if (!(res && res.ok && res.data === true)) return false;
    // Keep a local super admin account so a page reload restores the
    // session (restoreSession looks accounts up by email). It carries no
    // password hash, so the LOCAL login can never use it — only the
    // Supabase login + this RPC can open the portal. It never appears in
    // the school picker (that filters role === 'school').
    var list = loadAccounts();
    var a = list.find(function (x) { return x.email === email; });
    if (!a) {
      a = { role: 'superadmin', name: 'Super Admin', email: email, uid: 'superadmin-' + uid, sbUid: uid };
      list.push(a); saveAccounts(list);
    } else {
      a.role = 'superadmin'; a.sbUid = uid;
      for (var i = 0; i < list.length; i++) if (list[i].email === email) list[i] = a;
      saveAccounts(list);
    }
    state.sb = { uid: uid, email: email };
    $('loginErr').classList.add('hidden');
    loginAs(a);
    sbLoadSuperData(token);
    return true;
  }).catch(function () { return false; });
}
var SUPER_CACHE_KEY = 'ss_super_cache_v1';
function sbSaveSuperCache() {
  try {
    if (typeof sessionStorage !== 'undefined' && state.superSchools) {
      sessionStorage.setItem(SUPER_CACHE_KEY, JSON.stringify({ schools: state.superSchools, stats: state.superStats, at: Date.now() }));
    }
  } catch (e) {}
}
function sbRestoreSuperCache() {
  try {
    if (typeof sessionStorage === 'undefined' || state.superSchools) return;
    var raw = sessionStorage.getItem(SUPER_CACHE_KEY);
    if (!raw) return;
    var c = JSON.parse(raw);
    if (c && Array.isArray(c.schools)) {
      state.superSchools = c.schools;
      if (Array.isArray(c.stats)) state.superStats = c.stats;
    }
  } catch (e) {}
}
function sbSuperToken(token) {
  if (token) return Promise.resolve(token);
  if (typeof sbGetValidToken === 'function') return sbGetValidToken().then(function (tk) { return tk || SB_ANON_KEY; }).catch(function () { return SB_ANON_KEY; });
  var ss = typeof sbLoadSession === 'function' ? sbLoadSession() : null;
  return Promise.resolve((ss && ss.access_token) || SB_ANON_KEY);
}
function sbLoadSuperSchools(token) {
  // v94: the super admin's schools list — every school on the server.
  // v192/v195: includes approved & approved_at, auto-refreshes expired JWT via sbGetValidToken, caches for 0ms render.
  var fetchWith = function (tk) {
    return sbRest('GET', 'ss_schools?select=id,name,city,session,owner_id,created_at,is_demo,school_code,approved,approved_at&order=approved.asc,name.asc', tk);
  };
  return sbSuperToken(token).then(function (tk) {
    return fetchWith(tk).then(function (res) {
      if (res && res.status === 401 && typeof sbGetValidToken === 'function') {
        return sbGetValidToken().then(function (fresh) { return fresh ? fetchWith(fresh) : res; });
      }
      return res;
    });
  }).then(function (res) {
    if (res && res.ok && Array.isArray(res.data)) {
      state.superSchools = res.data;
      sbSaveSuperCache();
      if (state.role === 'superadmin' && (state.view === 'schools' || state.view === 'dashboard')) renderPage();
    }
    return res;
  }).catch(function () { return null; });
}
function sbLoadSuperStats(token) {
  var fetchWith = function (tk) {
    return sbRest('POST', 'rpc/ss_super_admin_school_stats', tk, {});
  };
  return sbSuperToken(token).then(function (tk) {
    return fetchWith(tk).then(function (res) {
      if (res && res.status === 401 && typeof sbGetValidToken === 'function') {
        return sbGetValidToken().then(function (fresh) { return fresh ? fetchWith(fresh) : res; });
      }
      return res;
    });
  }).then(function (res) {
    if (res && res.ok && Array.isArray(res.data)) {
      state.superStats = res.data;
      sbSaveSuperCache();
      if (state.role === 'superadmin' && (state.view === 'schools' || state.view === 'dashboard')) renderPage();
    }
    return res;
  }).catch(function () { return null; });
}
function sbLoadSuperData(token) {
  sbRestoreSuperCache();
  if (state.superLoaded) return;
  state.superLoaded = true;
  sbLoadSuperSchools(token);
  sbLoadSuperStats(token);
}
function sbRefreshSuperData() {
  state.superLoaded = false;
  sbLoadSuperData(null);
  toast('Refreshing schools…');
}
function mergeSuperSchoolStats(schools, stats) {
  // Pure merge: one row per school, counts joined by school id. A
  // school with no stats row (SQL 56 not applied, or a school created
  // after the stats call) gets null counts — the page shows '—', never
  // a made-up 0. A stats row for an unknown school id is ignored.
  var byId = {};
  (stats || []).forEach(function (r) { if (r && r.school_id) byId[r.school_id] = r; });
  return (schools || []).map(function (s) {
    var st = byId[s.id] || null;
    return { id: s.id, name: s.name, city: s.city, session: s.session, owner_id: s.owner_id, created_at: s.created_at, is_demo: !!s.is_demo, school_code: s.school_code || '', approved: s.approved !== false, approved_at: s.approved_at || null, students: st ? st.student_count : null, teachers: st ? st.teacher_count : null, staff: st ? st.staff_count : null };
  });
}
function superAdminTotals(rows) {
  // Platform totals over the merged rows. Totals sum only rows that
  // actually have counts; statsReady is false until every row does, so
  // the dashboard never presents a partial sum as the platform total.
  var tot = { schools: (rows || []).length, students: 0, teachers: 0, staff: 0, statsReady: true };
  (rows || []).forEach(function (r) {
    if (r.students == null || r.teachers == null || r.staff == null) { tot.statsReady = false; return; }
    tot.students += r.students; tot.teachers += r.teachers; tot.staff += r.staff;
  });
  return tot;
}
function superAdminDashboard() {
  // Super Admin dashboard (read-only platform overview). Defence in
  // depth: renderPage() only calls this for the superadmin role, and
  // go() enforces PERMS first — but a direct state.view must never
  // render another role's data either, so the role is checked here too.
  if (state.role !== 'superadmin') return '<div class="card"><div class="empty">' + t('tNotAllowed') + '</div></div>';
  if (!state.superSchools) return '<div class="card"><div class="empty">' + t('loading') + '</div></div>';
  var rows = mergeSuperSchoolStats(state.superSchools, state.superStats);
  var tot = superAdminTotals(rows);
  var pendCount = rows.filter(function (r) { return r.approved === false; }).length;
  var pendBanner = pendCount
    ? '<div class="notice mt-16"><div class="head-row"><span>⏳ <b>' + pendCount + '</b> new school' + (pendCount > 1 ? 's' : '') + ' waiting for one-time Super Admin approval.</span><button type="button" class="btn green sm" onclick="go(\'schools\')">Review &amp; Approve →</button></div></div>'
    : '';
  return '<div class="page-head"><div><h2>' + t('superAdminDash') + '</h2><p>' + t('saPlatformSub') + '</p></div></div>' +
    '<div class="tile-grid">' +
    '<div class="tile blue"><div class="n">' + tot.schools + '</div><div class="l">' + t('saTotalSchools') + '</div></div>' +
    '<div class="tile green"><div class="n">' + (tot.statsReady ? tot.students : '—') + '</div><div class="l">' + t('saTotalStudents') + '</div></div>' +
    '<div class="tile yellow"><div class="n">' + (tot.statsReady ? tot.teachers : '—') + '</div><div class="l">' + t('saTotalTeachers') + '</div></div>' +
    '<div class="tile purple"><div class="n">' + (tot.statsReady ? tot.staff : '—') + '</div><div class="l">' + t('saTotalStaff') + '</div></div>' +
    '</div>' +
    pendBanner +
    '<div class="card mt-16"><p class="card-sub">' + t('saReadOnly') + (tot.statsReady ? '' : ' ' + t('saStatsPending')) + '</p>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn ghost" onclick="go(\'schools\')">' + esc(t('schools')) + '</button></div></div>';
}
function superApproveSchool(schoolId, approve) {
  if (state.role !== 'superadmin' || !schoolId) return;
  sbSuperToken(null).then(function (tok) {
    if (!tok || tok === SB_ANON_KEY) { toast('Please log in again.'); return; }
    return fetch(SB_URL + '/functions/v1/admin-approve-school', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok, 'apikey': SB_ANON_KEY },
      body: JSON.stringify({ school_id: schoolId, approved: !!approve })
    }).then(function (r) { return r.json(); }).then(function (res) {
      if (!res || !res.ok) { toast('Failed: ' + ((res && res.error) || 'error')); return; }
      (state.superSchools || []).forEach(function (s) {
        if (s.id === schoolId) { s.approved = !!approve; s.approved_at = approve ? new Date().toISOString() : null; }
      });
      sbSaveSuperCache();
      toast(approve ? '✓ School approved! They can now log in.' : 'School access paused.');
      renderPage();
    });
  }).catch(function () { toast('Network error — please try again.'); });
}
function schoolsPage() {
  if (state.role !== 'superadmin') return '<div class="card"><div class="empty">' + t('tNotAllowed') + '</div></div>';
  var rows = mergeSuperSchoolStats(state.superSchools, state.superStats);
  var num = function (v) { return v == null ? '—' : String(v); };
  var body = rows.map(function (s) {
    var isAppr = s.approved !== false;
    var statusBadge = isAppr ? '<span class="badge green">✓ Approved</span>' : '<span class="badge orange">⏳ Pending</span>';
    var apprBtn = isAppr
      ? '<button type="button" class="btn ghost sm" onclick="superApproveSchool(' + jsAttr(s.id || '') + ',false)">Revoke</button>'
      : '<button type="button" class="btn green sm" onclick="superApproveSchool(' + jsAttr(s.id || '') + ',true)">✓ Approve</button>';
    var delBtn = '<button type="button" class="btn ghost sm danger" onclick="superDeleteSchoolModal(' + jsAttr(s.id || '') + ',' + jsAttr(s.name || '') + ')">' + esc(t('deleteBtn')) + '</button>';
    var codeSub = s.school_code ? '<br><span class="muted" style="font-size:12px">' + esc(s.school_code) + '</span>' : '';
    return '<tr><td><b>' + esc(s.name || '—') + '</b>' + codeSub + '</td><td>' + statusBadge + '</td><td>' + esc(s.city || '—') + '</td><td>' + esc(s.session || '—') + '</td><td>' + num(s.students) + '</td><td>' + num(s.teachers) + '</td><td>' + num(s.staff) + '</td><td>' + esc(s.owner_id || '—') + '</td><td>' + esc(s.created_at ? String(s.created_at).slice(0, 10) : '—') + '</td><td><div class="fee-act-btns">' + apprBtn + delBtn + '</div></td></tr>';
  }).join('');
  var statsNote = (state.superSchools && !state.superStats) ? '<p class="card-sub">' + t('saStatsPending') + '</p>' : '';
  return '<div class="page-head"><div><h2>' + t('schools') + '</h2><p>' + t('schoolsSub') + '</p></div>' +
    '<div class="toolbar"><button type="button" class="btn ghost sm" onclick="sbRefreshSuperData()">↻ Refresh</button></div></div>' +
    '<div class="card">' + statsNote + '<div class="tbl-wrap"><table><thead><tr><th>' + t('thSchool') + '</th><th>' + t('thStatus') + '</th><th>' + t('thCity') + '</th><th>' + t('thSession') + '</th><th>' + t('thStudents') + '</th><th>' + t('thTeachers') + '</th><th>' + t('thStaff') + '</th><th>' + t('thOwner') + '</th><th>' + t('thCreated') + '</th><th>' + t('thAction') + '</th></tr></thead><tbody>' +
    (body || '<tr><td colspan="10"><div class="empty">' + (state.superSchools ? t('tNoSchools') : t('loading')) + '</div></td></tr>') + '</tbody></table></div></div>';
}
function sbShowPendingApproval() {
  sbClearSession();
  state.sb = null;
  var err = $('loginErr');
  if (err) {
    err.textContent = (typeof langIsHi === 'function' && langIsHi())
      ? 'आपका स्कूल रजिस्ट्रेशन सुपर एडमिन की एक बार की मंजूरी (Approval) के लिए पेंडिंग है। अप्रूवल मिलते ही आप लॉगिन कर सकेंगे।'
      : 'Your school registration is pending one-time Super Admin approval. Once approved, you can log in normally.';
    err.classList.remove('hidden');
  }
}
function sbShowNoSchool() {
  // v28: a Supabase account with no school tied to it (no local school
  // account, no server school row, no signup metadata naming a school)
  // is NOT a school. Show a clear message — never log it in as a school,
  // never create a bogus school, never show an admin view — and drop the
  // stored session so a refresh cannot revive it.
  sbClearSession();
  state.sb = null;
  var err = $('loginErr');
  err.textContent = t('sbNoSchool');
  err.classList.remove('hidden');
}
function sbFinishSupabaseLogin(data, email, pw) {
  var uid = data.user && data.user.id;
  // v59 (H-2): a token answer without a user id cannot be trusted to
  // identify anyone — never fall back to the local account on it.
  if (!uid) {
    var err59 = $('loginErr');
    err59.textContent = t('tInvalidCreds');
    err59.classList.remove('hidden');
    return;
  }
  sbStoreSession(data);
  var meta = (data.user && data.user.user_metadata) || {};
  var a = findAccount(email);
  if (a) {
    // v193: returning Super Admin login — skip school approval/sync and load Super Admin data immediately!
    if (a.role === 'superadmin') {
      a.sbUid = uid;
      var lsa = loadAccounts();
      for (var j = 0; j < lsa.length; j++) if (lsa[j].email === email) lsa[j] = a;
      saveAccounts(lsa);
      state.sb = { uid: uid, email: email };
      state.superLoaded = false;
      $('loginErr').classList.add('hidden');
      loginAs(a);
      sbLoadSuperData(data.access_token);
      return;
    }
    var finishLocalSchool = function () {
      a.sbUid = uid;
      var list = loadAccounts();
      for (var i = 0; i < list.length; i++) if (list[i].email === email) list[i] = a;
      saveAccounts(list);
      state.sb = { uid: uid, email: email };
      $('loginErr').classList.add('hidden');
      loginAs(a);
      sbSyncCycle(a, uid, data.access_token).catch(function () {});
      sbSyncAutoStart();
    };
    // v192: One-time Super Admin approval gate — once approved once (a.approved === true), never blocks again.
    if (a.approved === true) { finishLocalSchool(); return; }
    sbGetServerSchoolId(uid, data.access_token).then(function (row) {
      if (row && row.approved === false) { sbShowPendingApproval(); return; }
      if (row && row.approved === true) a.approved = true;
      finishLocalSchool();
    }).catch(function () {
      if (a.approved === false) { sbShowPendingApproval(); return; }
      finishLocalSchool();
    });
    return;
  }
  // No local account for this Supabase user. A school is recognised in
  // two ways: a server school row owned by this user (a school signing
  // in on a second device), or signup metadata carrying a school name
  // (the app's signup form always sends data.school — a fresh signup
  // whose migration has not run yet). Anything else has no school.
  sbGetServerSchoolId(uid, data.access_token).then(function (row) {
    var metaSchool = meta.school && String(meta.school).trim();
    if (!row && !metaSchool) {
      // v94: a super admin has no school row and no signup metadata —
      // check the server before giving up. If they are a super admin the
      // portal opens; otherwise the no-school message stands.
      sbCheckSuperAdmin(data.access_token, email, uid).then(function (isSuper) {
        if (!isSuper) sbShowNoSchool();
      });
      return;
    }
    // v192: One-time Super Admin approval check before first login
    if (row && row.approved === false) { sbShowPendingApproval(); return; }
    sbLoginNewSchool(meta, email, pw, uid, data.access_token, row);
  }).catch(function () {
    // Server check failed mid-flight (network dropped): fall back to the
    // signup-metadata evidence only. Without it the account cannot be
    // shown to be a school, so the no-school message is the safe answer.
    if (meta.school && String(meta.school).trim()) sbLoginNewSchool(meta, email, pw, uid, data.access_token, null);
    else sbShowNoSchool();
  });
}
function sbLocalLogin(id, pw, err, offline) {
  var a = findAccount(id);
  // v59 (H-4): local rate limit — 5 wrong guesses lock this email's LOCAL
  // login on this device for 15 minutes (same pattern as the student PIN
  // lockout). Only a real account counts; an unknown email never locks
  // anything. The lock never blocks a server login, only this local check.
  if (a && a.approved === false) {
    sbShowPendingApproval();
    return false;
  }
  if (a && loginLockUntil(id)) {
    err.textContent = t('tPinLocked'); // text is generic ("too many wrong attempts"), not PIN-specific
    err.classList.remove('hidden');
    return false;
  }
  var chk = verifyPw(pw, a);
  var ok = chk.ok;
  if (ok && chk.legacy) upgradePwHash(a, pw); // v36: old djb2 hash verifies, then upgrades to salted SHA-256 on this login
  if (!a || !ok) {
    if (a) loginFailRecord(id);
    // v99: a local wrong password counts server-side too, when online —
    // otherwise the per-device lock is the only defence and 5 guesses
    // per device are free forever. Fire-and-forget; offline login is
    // unaffected. No ok-call here: clearing the server counter needs a
    // GoTrue token (SQL 21), which a local login never has — the counter
    // self-heals when its 15-minute lock expires, and a server login
    // clears it. Unknown emails no-op inside the RPC.
    if (a && !offline && sbIsOnline()) sbSchoolLoginFailed(id);
    err.textContent = t('tInvalidCreds');
    err.classList.remove('hidden');
    return false;
  }
  if (a) loginFailClear(id);
  err.classList.add('hidden');
  loginAs(a);
  // v59 (H-2): this login ran on the local account because the server
  // could not be reached — say so out loud instead of logging in
  // silently with sync off.
  if (offline) toast(t('sbOfflineLogin'));
  // v34 (P0-1): a school account that never got its server account (the
  // v27 signup was best-effort) is linked now, in the background, with
  // the password that just unlocked the local account.
  if (a.role === 'school' && !a.sbUid && sbIsOnline()) {
    sbLinkServerAccount(a, pw).then(function (r) {
      if (r.done) { toast(t('sbLinkDone')); renderApp(); }
    });
  }
  return true;
}
// v135 (audit fix): is the freshly-authenticated link target a platform
// admin? Asked of the SERVER (ss_is_super_admin, SQL 31) with the new
// session's token — the old code hard-coded the Super Admin's personal
// email in the shipped bundle. Fails CLOSED: 'unknown' (RPC error,
// offline mid-flight) holds the link instead of allowing it, because a
// school linked to the Super Admin uid would put tenant data under the
// platform identity. Ordinary sign-in is never affected by this check.
function sbLinkTargetVerdict(token) {
  return sbRest('POST', 'rpc/ss_is_super_admin', token, {}).then(function (r) {
    if (r.ok && r.data === true) return 'admin';
    if (r.ok && r.data === false) return 'ok';
    return 'unknown';
  }).catch(function () { return 'unknown'; });
}
function sbLinkServerAccount(account, pw, linkEmail) {
  // v34 (P0-1): link a local school account to its server account. The
  // v27 signup was best-effort, so a failure (offline, GoTrue 429) left
  // the account local-only forever with re-signup blocked by the local
  // email-taken check. This retries the signup on login and from
  // Settings → Server Backup. A 429 backs off 5 minutes and is never
  // spammed. If the server says the email is already registered
  // (created on another device), sign in instead of signing up.
  // v69: the link email is editable in the modal — linkEmail (when given)
  // is the server email, the LOCAL account keeps its own email, and the
  // link email is recorded as account.sbEmail. The Super Admin email can
  // never be a link target.
  if (!account || account.role !== 'school' || account.sbUid) return Promise.resolve({ done: false, reason: 'already-linked' });
  if (!sbIsOnline()) return Promise.resolve({ done: false, reason: 'offline' });
  var retryAt = 0;
  try { retryAt = parseInt(vaultDecode(localStorage.getItem(SB_LINK_RETRY_KEY)) || '0', 10) || 0; } catch (e) {}
  if (Date.now() < retryAt) return Promise.resolve({ done: false, reason: 'backoff' });
  var localEmail = (account.email || '').trim().toLowerCase();
  var email = (linkEmail || account.email || '').trim().toLowerCase();
  if (!email || !pw) return Promise.resolve({ done: false, reason: 'no-credentials' });
  // v135: no hard-coded Super Admin email here — the server check runs
  // after auth below (sbLinkTargetVerdict), before anything is saved.
  function saveLinked(uid) {
    account.sbUid = uid;
    if (email !== localEmail) account.sbEmail = email;
    var l2 = loadAccounts();
    for (var i = 0; i < l2.length; i++) if (l2[i].email === localEmail) l2[i] = account;
    saveAccounts(l2);
    if (state.user && state.user.email === localEmail) state.user.sbUid = uid;
  }
  return sbSignUp(email, pw, account.school, account.name).then(function (res) {
    if (res.status === 429) {
      try { localStorage.setItem(SB_LINK_RETRY_KEY, vaultEncode(String(Date.now() + 5 * 60 * 1000))); } catch (e2) {}
      sbSetStatus('not-linked', 'rate-limited');
      return { done: false, reason: 'rate-limited' };
    }
    if (res.ok && res.data && res.data.user && res.data.user.id) {
      // A signup without a session (email confirmation pending) is a
      // brand-new auth user — it cannot be in ss_platform_admins.
      if (!res.data.access_token) {
        saveLinked(res.data.user.id);
        sbSetStatus('pending');
        return { done: true, reason: 'signed-up' };
      }
      return sbLinkTargetVerdict(res.data.access_token).then(function (v) {
        if (v === 'admin') return { done: false, reason: 'super-admin' };
        if (v === 'unknown') { sbSetStatus('not-linked', 'check-failed'); return { done: false, reason: 'check-failed' }; }
        saveLinked(res.data.user.id);
        sbStoreSession(res.data); state.sb = { uid: res.data.user.id, email: email };
        sbSetStatus('synced');
        return { done: true, reason: 'signed-up' };
      });
    }
    if (res.status === 422 || res.status === 400) {
      return sbSignIn(email, pw).then(function (r2) {
        if (r2.ok && r2.data && r2.data.access_token && r2.data.user && r2.data.user.id) {
          return sbLinkTargetVerdict(r2.data.access_token).then(function (v) {
            if (v === 'admin') return { done: false, reason: 'super-admin' };
            if (v === 'unknown') { sbSetStatus('not-linked', 'check-failed'); return { done: false, reason: 'check-failed' }; }
            saveLinked(r2.data.user.id);
            sbStoreSession(r2.data); state.sb = { uid: r2.data.user.id, email: email };
            sbSetStatus('synced');
            return { done: true, reason: 'signed-in' };
          });
        }
        sbSetStatus('not-linked', 'sign-in-failed');
        return { done: false, reason: 'sign-in-failed' };
      });
    }
    sbSetStatus('not-linked', 'signup-failed');
    return { done: false, reason: 'signup-failed' };
  }).catch(function () {
    sbSetStatus('not-linked', 'offline');
    return { done: false, reason: 'offline' };
  });
}
function openLinkServerModal() {
  openModal('<h3>' + t('sbLinkPwTitle') + '</h3><p class="card-sub">' + t('sbStatusNotLinked') + '</p>' +
    '<form onsubmit="return submitLinkServer(event)">' +
    '<div class="field"><label>' + t('loginEmail') + '</label><input id="linkEmailInput" type="email" autocomplete="email" value="' + esc((state.user && state.user.email) || '') + '"></div>' +
    '<p class="card-sub">' + t('sbLinkEmailHint') + '</p>' +
    '<div class="field"><label>' + t('loginPassword') + '</label><input id="linkPwInput" type="password" autocomplete="current-password"></div>' +
    '<div id="linkPwErr" class="err hidden"></div>' +
    '<div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button>' +
    '<button class="btn" type="submit">' + t('sbLinkServer') + '</button></div></form>');
  $('linkEmailInput').focus();
}
function submitLinkServer(e) {
  e.preventDefault();
  var pw = $('linkPwInput') ? $('linkPwInput').value : '';
  var linkEmail = ($('linkEmailInput') ? $('linkEmailInput').value : '').trim().toLowerCase();
  var err = $('linkPwErr');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(linkEmail)) { err.textContent = t('tInvalidEmail'); err.classList.remove('hidden'); return false; }
  // v135: the Super Admin check moved server-side (sbLinkTargetVerdict,
  // after auth). No personal email is hard-coded here any more.
  if (!pw) { err.textContent = t('tFillAll'); err.classList.remove('hidden'); return false; }
  // The server account is created with THIS password — it must be the
  // account's own password, not a typo, or the two accounts would diverge.
  if (!state.user || !verifyPw(pw, state.user).ok) {
    err.textContent = t('tInvalidCreds');
    err.classList.remove('hidden');
    return false;
  }
  err.classList.add('hidden');
  closeModal();
  sbLinkServerAccount(state.user, pw, linkEmail).then(function (r) {
    if (r.done) toast(t('sbLinkDone'));
    else if (r.reason === 'rate-limited') toast(t('sbTooMany'));
    else if (r.reason === 'super-admin') toast(t('sbLinkSuperAdmin'));
    else if (r.reason === 'check-failed') toast(t('sbLinkFailed'));
    else toast(t('sbLinkFailed'));
    renderApp();
  });
  return false;
}
function syncWelcomeHeading() {
  // v112: the login card's "Welcome back" heading stays visible above the
  // password-reset forms — on a reset card it is the wrong heading. Show
  // the reset title there instead (and hide the "Log in or sign up"
  // sub-line), and restore "Welcome back" on the login form. applyI18n
  // re-applies data-i18n on load, so this runs after it
  // in applyI18n too.
  try {
    var resetMode = ($('recoverForm') && !$('recoverForm').classList.contains('hidden')) || ($('resetForm') && !$('resetForm').classList.contains('hidden'));
    var b = $('welcomeTitle'); if (b) b.textContent = resetMode ? t('sbRecoverTitle') : t('loginWelcomeBack');
    var s = $('welcomeSub'); if (s) s.style.display = resetMode ? 'none' : '';
  } catch (e) {}
}
function showRecoverForm() {
  switchAuth('login');
  $('loginForm').classList.add('hidden');
  $('recoverForm').classList.remove('hidden');
  $('resetForm').classList.add('hidden');
  if (typeof sbTurnstileMount === 'function') sbTurnstileMount('recover', 'recoverTurnstile', 'recover');
  $('recoverEmail').focus();
  syncWelcomeHeading();
}
function doRecover(e) {
  e.preventDefault();
  var email = ($('recoverEmail').value || '').trim().toLowerCase();
  var err = $('recoverErr');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    err.textContent = t('tInvalidEmail');
    err.classList.remove('hidden');
    return false;
  }
  err.classList.add('hidden');
  if (!sbIsOnline()) {
    err.textContent = t('sbOfflineLogin');
    err.classList.remove('hidden');
    return false;
  }
  var recTs = (typeof sbTurnstileToken === 'function') ? sbTurnstileToken('recover') : '';
  sbRecover(email, recTs).then(function (r) {
    if (typeof sbTurnstileReset === 'function') sbTurnstileReset('recover');
    if (r && r.status === 400 && r.data && (r.data.error_code === 'captcha_failed' || /captcha/i.test(r.data.msg || r.data.error_description || ''))) {
      err.textContent = 'Please complete the security check and try again.';
      err.classList.remove('hidden');
      return;
    }
    err.textContent = t('sbRecoverSent');
    err.classList.remove('hidden');
  }).catch(function () {
    if (typeof sbTurnstileReset === 'function') sbTurnstileReset('recover');
    err.textContent = t('sbRecoverFailed');
    err.classList.remove('hidden');
  });
  return false;
}
// Shared form-error helper (was 4 nested `fail` copies in doResetPassword,
// doSignup, saveStudent and saveTeacher): shows msg in el (if present),
// optionally also as a toast, and returns false so submit handlers can
// `return failInto(...)`.
function failInto(el, msg, withToast) {
  if (el) { el.textContent = msg; el.classList.remove('hidden'); }
  if (withToast) toast(msg);
  return false;
}
function doResetPassword(e) {
  e.preventDefault();
  var pw = $('resetPw').value, pw2 = $('resetPw2').value;
  var err = $('resetErr');
  if (pwProblem(pw)) return failInto(err, t(pwProblem(pw)));
  if (pw !== pw2) return failInto(err, t('tPwMismatch'));
  if (!sbRecoveryToken) return failInto(err, t('sbResetFailed'));
  var tok = sbRecoveryToken;
  sbSetNewPassword(tok, pw).then(function (r) {
    if (!r.ok) { err.textContent = t('sbResetFailed'); err.classList.remove('hidden'); return; }
    // Keep the device account in sync so offline login keeps working.
    sbGetUser(tok).then(function (u) {
      var em = u && u.data && u.data.email;
      if (em) {
        var a = findAccount(em);
        if (a) {
          a.pwHash = hashPwNew(pw);
          a.hashScheme = hashSchemeOf(a.pwHash);
          var l2 = loadAccounts();
          for (var i = 0; i < l2.length; i++) if (l2[i].email === em) l2[i] = a;
          saveAccounts(l2);
        }
      }
    }).catch(function () { /* email lookup failed — server password still set */ });
    sbRecoveryToken = null;
    try { history.replaceState(null, '', location.pathname); } catch (e2) {}
    $('resetForm').classList.add('hidden');
    $('loginForm').classList.remove('hidden');
    err.classList.add('hidden');
    toast(t('sbResetDone'));
    switchAuth('login');
  }).catch(function () {
    err.textContent = t('sbResetFailed');
    err.classList.remove('hidden');
  });
  return false;
}
function sbBoot() {
  // v185 Q-8: landing.html "Create a school account" links to
  // index.html#signup — open the signup form on load. Only when no
  // session is active (a logged-in user opening the link stays in the
  // app). The hash is cleared so a later refresh does not re-open
  // signup after login. A fragment is never sent to the server and
  // never enters a cache key — the SW fetch handler (sw.js) keys
  // navigations on the fragment-less request URL, so #signup cannot
  // break the SW navigation cache or serve a different document.
  try {
    var h8 = (typeof location !== 'undefined' && location.hash) || '';
    if (h8 === '#signup' || h8.indexOf('#signup') === 0) {
      try { history.replaceState(null, '', location.pathname); } catch (e8) {}
      if (!state.user) { showView('login'); switchAuth('signup'); }
    }
  } catch (e8b) {}
  // Password-reset / email-confirm links land back here with a hash.
  try {
    var h = (typeof location !== 'undefined' && location.hash) || '';
    if (h && h.indexOf('access_token=') !== -1) {
      var params = {};
      h.slice(1).split('&').forEach(function (p) { var kv = p.split('='); params[kv[0]] = decodeURIComponent(kv[1] || ''); });
      if (params.type === 'recovery' && params.access_token) {
        sbRecoveryToken = params.access_token;
        showView('login'); switchAuth('login');
        $('loginForm').classList.add('hidden');
        $('resetForm').classList.remove('hidden');
        syncWelcomeHeading(); // v112: the recovery link opens the reset card, not the login card
        return;
      }
      if ((params.type === 'signup' || params.type === 'invite') && params.access_token) {
        try { history.replaceState(null, '', location.pathname); } catch (e2) {}
        toast(t('sbEmailConfirmed'));
        return;
      }
    }
  } catch (e) {}
  // Resume a stored server session: refresh it if needed and retry a
  // pending backup. Never blocks the local session.
  if (!state.user || !state.sb) return;
  if (state.user.role !== 'school') return;
  // v32: one serialized cycle covers both the never-migrated and the
  // already-backed-up cases (upload-missing -> pull -> flush).
  sbSyncCycle(state.user, state.sb.uid, null).catch(function () {});
  sbSyncAutoStart();
}

/* ================= One-time migration upload (v27) =================
   On first Supabase login for a school account, the account's local data
   is uploaded once into the ss_ tables. Idempotent: every table is read
   first and rows already on the server are skipped. After upload the
   counts are read back and compared with the local counts; only then is
   the account marked migrated. Local data is NEVER deleted. The app keeps
   localStorage as its working store after migration; v31 is server-first
   (login pulls the server state and saves sync through the outbox), so a
   second device signing in sees the same data after its first sync.
   Migration never runs for non-school roles (student/teacher). */
function sbNullIfEmpty(v) { return (v === '' || v === undefined || v === null) ? null : v; }
function sbMapStudent(s, schoolId) {
  return { school_id: schoolId, local_id: s.id, name: s.name || '', cls: s.cls || '', roll: s.roll || 0,
    enr: sbNullIfEmpty(s.enr), guardian: s.guardian || '', phone: s.phone || '', mobile2: s.mobile2 || '',
    parent_email: s.parentEmail || '', father_name: s.fatherName || '', mother_name: s.motherName || '',
    occupation: s.occupation || '', dob: sbNullIfEmpty(s.dob),
    gender: (s.gender === 'Boy' || s.gender === 'Girl') ? s.gender : '',
    blood_group: s.bloodGroup || '', category: s.category || '', address: s.address || '',
    state: s.state || '', district: s.district || '', pin: s.pin || '',
    previous_school: s.previousSchool || '', previous_class: s.previousClass || '',
    admission_no: sbNullIfEmpty(s.admissionNo), admission_date: sbNullIfEmpty(s.admissionDate),
    session: s.session || '', status: s.status || 'Active', result: (s.result === undefined || s.result === null) ? null : s.result,
    parent_pin: s.parentPinHash || null, photo_url: s.photoUrl || null, photo_data_url: s.photoUrl ? null : (s.photo || null), // Phase 3 (v78): a Storage URL replaces the data URL on the server; the data URL is sent only when no URL exists (offline save / upload failed)
    documents: s.documents || { birthCert: false, tc: false, tcNumber: '', other: '' },
    aadhaar: sbNullIfEmpty(aadhaarLast4(s.aadhaar)) }; // v36: only the last 4 digits ever leave the device
}
function sbMapFeeStructure(f, schoolId) {
  return { school_id: schoolId, cls: f.cls || '', fee_type: f.type || 'Tuition', amount: f.amount || 0 };
}
function sbMapFeeRecord(r, schoolId, stuMap) {
  return { school_id: schoolId, local_id: r.id, student_id: stuMap[r.studentId] || null,
    student_name: r.student || '', cls: r.cls || '', month: r.month || '', fee_type: r.type || 'Tuition',
    amount: r.amount || 0, status: r.status || 'Pending', record_date: sbNullIfEmpty(r.date) };
}
function sbMapTeacher(te, schoolId) {
  // v35: classes[] rides with the teacher row (supabase/08_teacher_classes.sql
  // adds the column — apply it before v35 ships, or the upload 400s).
  // v62: the teacher's login email + salted password hash ride with the
  // row too, so the teacher can log in from any device (SQL 18). The
  // hash-diff sync sees the new fields and PATCHes every teacher row up
  // once. Only bcrypt$ / s256$ hashes are sent — a legacy djb2 hash is
  // skipped (the teacher logs in once on the school device, which
  // upgrades it, and syncs). The hash is never pulled back down: the
  // accounts store stays the source of truth.
  var row = { school_id: schoolId, local_id: te.id, name: te.name || '', subject: te.subject || '', cls: te.cls || '', classes: Array.isArray(te.classes) ? te.classes.slice() : [], deleted: !!te.deleted };
  try {
    var acc = loadAccounts().filter(function (a) { return a.role === 'teacher' && a.teacherId === te.id; })[0];
    if (acc && acc.email) row.email = String(acc.email).toLowerCase();
    if (acc && acc.pwHash && (String(acc.pwHash).indexOf('s256$') === 0 || String(acc.pwHash).indexOf('bcrypt$') === 0)) row.pw_hash = acc.pwHash;
  } catch (e) {}
  return row;
}
function sbMapStaff(st, schoolId) {
  // v90 (Phase 4): the staff row for ss_staff. Mirrors sbMapTeacher —
  // the login email + salted password hash ride with the row, so the
  // staff member can log in from any device (SQL 30). Only bcrypt$ /
  // s256$ hashes are sent — a legacy djb2 hash is skipped (the staff
  // member logs in once on the school device, which upgrades it, and
  // syncs). The hash is never pulled back down: the accounts store
  // stays the source of truth. The role rides the row (the server
  // checks it on login); classes[] rides for the Staff role only.
  var row = { school_id: schoolId, local_id: st.id, name: st.name || '', role: st.role || 'staff', classes: Array.isArray(st.classes) ? st.classes.slice() : [], deleted: !!st.deleted };
  try {
    var acc = loadAccounts().filter(function (a) { return (a.role === 'principal' || a.role === 'accountant' || a.role === 'staff') && a.staffId === st.id; })[0];
    if (acc && acc.email) row.email = String(acc.email).toLowerCase();
    if (acc && acc.pwHash && (String(acc.pwHash).indexOf('s256$') === 0 || String(acc.pwHash).indexOf('bcrypt$') === 0)) row.pw_hash = acc.pwHash;
  } catch (e) {}
  return row;
}
function sbMapClass(c, schoolId) {
  // v119 (Phase 5, Module 5): the class row for ss_classes. local_id
  // is the class name itself — it IS the key, so a rename is a delete
  // of the old key + an upsert of the new one (the diff handles both).
  return { school_id: schoolId, local_id: c.id || c.cls || '', cls: c.cls || '', subjects: Array.isArray(c.subjects) ? c.subjects.slice() : [] };
}
function sbMapExam(e, schoolId) {
  return { school_id: schoolId, local_id: e.id, name: e.name || '', cls: e.cls || '', subject: e.subject || '',
    exam_date: sbNullIfEmpty(e.date), total: e.total || 100, deleted: !!e.deleted }; // v67 (SQL 20): the deleted flag rides the upload, so a soft delete travels
}
function sbMapHomework(h, schoolId, stuMap) {
  return { school_id: schoolId, local_id: h.id, cls: h.cls || '', subject: h.subject || '', title: h.title || '',
    due: sbNullIfEmpty(h.due), done_by: (h.doneBy || []).map(function (id) { return stuMap[id]; }).filter(function (x) { return !!x; }) };
}
function sbMapNotice(n, schoolId) {
  return { school_id: schoolId, local_id: n.id, title: n.title || '', notice_date: sbNullIfEmpty(n.date), body: n.body || '' };
}
function sbMapHoliday(h, schoolId) {
  // v100: local holiday row -> server payload (SQL 38). Mirrors
  // sbMapNotice: local_id is the local id, holiday_date is a date.
  return { school_id: schoolId, local_id: h.id, holiday_date: h.date || null, cls: h.cls || '', reason: h.reason || '' };
}
function sbMapTimetable(tt, schoolId) {
  // tt: local timetable row -> server payload (SQL 55). Mirrors
  // sbMapHoliday: local_id is the local id, day_of_week is 1 (Mon)
  // to 6 (Sat), period is 1-8.
  return { school_id: schoolId, local_id: tt.id, cls: tt.cls || '', day_of_week: tt.day || 1, period: tt.period || 1, subject: tt.subject || '', teacher: tt.teacher || '' };
}
function sbCounterNo(v) {
  // v40: ss_receipts.counter_no is an INTEGER column, but the Collect
  // Fee form stores the counter label as free text ('COUNTER-1' by
  // default). The live test account proved it: the app POSTed
  // counter_no "COUNTER-1" and PostgREST rejected the whole receipt
  // with HTTP 400 code 22P02 ("invalid input syntax for type
  // integer"), so RCP-2026-003 never landed and every sync cycle
  // failed with "Backup failed". Coerce here, at the upload mapping
  // only — the local receipt keeps its label for display/print.
  // Digits only: the hyphen in 'COUNTER-1' is a separator, not a
  // minus sign, so '-1' must never come out of this helper.
  if (typeof v === 'number' && isFinite(v)) return Math.floor(v);
  var m = String(v == null ? '' : v).match(/\d+/);
  return m ? parseInt(m[0], 10) : 0;
}
function sbMapReceipt(rc, schoolId, stuMap, byId) {
  var s = byId[rc.studentId] || {};
  return { school_id: schoolId, student_id: stuMap[rc.studentId] || null, receipt_no: rc.receiptNo || '',
    admission_no: rc.admissionNo || s.admissionNo || s.enr || '', student_name: rc.name || s.name || '',
    cls: rc.cls || s.cls || '', session: rc.session || '', receipt_date: sbNullIfEmpty(rc.date),
    month: rc.month || '', counter_no: sbCounterNo(rc.counterNo), lines: rc.lines || [], pay_mode: rc.payMode || 'Cash',
    pay_date: sbNullIfEmpty(rc.payDate), bank: rc.bank || '', number: rc.number || '',
    total: rc.total || 0, total_words: rc.totalWords || '', collector: rc.collector || '' };
}
function sbMapAudit(a, schoolId) {
  return { school_id: schoolId, ts: a.ts || new Date().toISOString(), actor: a.actor || 'system', action: a.action || '', details: a.details || '', local_id: a.localId || null };
}
function sbMapActivity(a, schoolId) {
  // v42: every row in a bulk insert must carry the SAME key set —
  // PostgREST rejects mixed keys with PGRST102 "All object keys must
  // match". The old `if (a.ts)` left seed activities (no ts) without
  // created_at while logged activities carried it, so the mixed bulk
  // POST failed every cycle and the sync never completed (live v41:
  // "Backup failed … (ss_activities: insert-ss_activities: PGRST102
  // All object keys must match)"). A missing ts gets a fixed epoch
  // fallback — deterministic, so the snapshot hash stays stable —
  // never a fresh timestamp, which would change the hash on every call.
  return { school_id: schoolId, icon: a.icon || '', bg: a.bg || '', title: a.title || '', sub: a.sub || '', created_at: a.ts || '1970-01-01T00:00:00.000Z', local_id: a.localId || null };
}
function sbFlattenAttendance(d) {
  var out = [];
  Object.keys(d.attendance || {}).forEach(function (key) {
    var parts = key.split('|');
    var recs = d.attendance[key] || {};
    Object.keys(recs).forEach(function (sid) {
      out.push({ date: parts[0], cls: parts[1] || '', studentId: sid, status: recs[sid] });
    });
  });
  return out;
}
function sbCountUnique(arr, keyFn) {
  // v52: the migration verify counts what the server can hold — one row
  // per dedupe key. A legacy local DB can hold two rows for one id
  // (the v46 double-POST), and counting both made the verify fail
  // forever ("ss_fee_records 3/6") even when every unique row had
  // uploaded. Rows without a key cannot be on the server and count 0.
  var seen = {}, n = 0;
  (arr || []).forEach(function (r) { var k = keyFn(r); if (k === undefined || k === null || k === '') return; if (!seen[k]) { seen[k] = true; n++; } });
  return n;
}
function sbLocalCounts(d) {
  return { students: sbCountUnique(d.students, function (s) { return s.id; }), feeRecords: sbCountUnique(d.feeRecords, function (r) { return r.id; }),
    feeStructure: sbCountUnique(d.feeStructure, function (f) { return (f.cls || '') + '|' + (f.type || 'Tuition'); }), attendance: sbFlattenAttendance(d).length,
    // v39: only NUMBERED receipts count — a receipt saved offline has
    // no number yet and can never be on the server, so counting it
    // made the migration verify fail forever ("ss_receipts 0/1") even
    // when every numbered receipt had uploaded.
    receipts: sbCountUnique((d.receipts || []).filter(function (rc) { return !!rc.receiptNo; }), function (rc) { return rc.receiptNo; }),
    auditLog: sbCountUnique(d.auditLog, sbAuditKey),
    activities: sbCountUnique(d.activities, sbActivityKey),
    teachers: sbCountUnique(d.teachers, function (t) { return t.id; }),
    exams: sbCountUnique(d.exams, function (e) { return e.id; }),
    marks: sbCountUnique(d.marks, function (m) { return m.examId + '|' + m.studentId; }),
    homework: sbCountUnique(d.homework, function (h) { return h.id; }),
    notices: sbCountUnique(d.notices, function (n) { return n.id; }) };
}
function sbLocalCountsReal(d) {
  // v45: the migration guard + verification count only REAL rows.
  // The demo seed inflates every count (40 students, 12 teachers, 70
  // fee records) and the seed never uploads — counting it made the
  // guard demand a migration the upload could never satisfy, so the
  // pull never ran, the seed never dropped locally, and the cycle never
  // completed (live v44: the flooded device stayed unsynced). Fee
  // structure / audit / activities have no seed rows and count as-is.
  function real(table, arr) { return sbCountUnique((arr || []).filter(function (r) { return !sbIsSeedRow(table, r, d); }), function (r) { return r.id; }); }
  return { students: real('ss_students', d.students), feeRecords: real('ss_fee_records', d.feeRecords),
    feeStructure: sbCountUnique(d.feeStructure, function (f) { return (f.cls || '') + '|' + (f.type || 'Tuition'); }),
    attendance: sbFlattenAttendance(d).filter(function (a) { return !sbIsSeedStudentId(a.studentId, d); }).length,
    // v39: only NUMBERED receipts count — a receipt saved offline has
    // no number yet and can never be on the server.
    receipts: sbCountUnique((d.receipts || []).filter(function (rc) { return !!rc.receiptNo && !sbIsSeedStudentId(rc.studentId, d); }), function (rc) { return rc.receiptNo; }),
    auditLog: sbCountUnique(d.auditLog, sbAuditKey),
    activities: sbCountUnique(d.activities, sbActivityKey),
    teachers: real('ss_teachers', d.teachers), exams: real('ss_exams', d.exams),
    marks: sbCountUnique((d.marks || []).filter(function (m) { return !sbIsSeedExamId(m.examId, d) && !sbIsSeedStudentId(m.studentId, d); }), function (m) { return m.examId + '|' + m.studentId; }),
    homework: real('ss_homework', d.homework), notices: real('ss_notices', d.notices), holidays: real('ss_holidays', d.holidays), timetable: real('ss_timetable', d.timetable), onlineTests: real('ss_online_tests', d.onlineTests), testSubmissions: real('ss_test_submissions', d.testSubmissions) };
}
// v64: paged fetch — the sync pull/download/verify/upload-dedupe used to
// fetch each table with a single `limit=5000`, so a table with more than
// 5000 rows was silently truncated: a new device downloaded a partial
// school, the pull never saw the missing rows, and the verify failed
// forever (5000/5001). Pages of 5000 follow the server's id order with
// a keyset cursor (id=gt.<last id>), so a row inserted by another device
// mid-pull can neither be skipped nor duplicated, and the loop stops
// the moment a page comes back short. If a page returns rows but the
// cursor does not advance, the server is misbehaving — throw instead of
// looping forever. Returns the sbRest shape ({ok, data}) so every
// existing caller keeps working unchanged.
var SB_PAGE_SIZE = 5000;
function sbFetchAllPages(table, selectCols, schoolId, token) {
  var parts = String(selectCols || '*').split(',').map(function (s) { return s.trim(); });
  var cols = (parts.length === 1 && parts[0] === '*') ? '*' : (parts.indexOf('id') === -1 ? parts.concat(['id']).join(',') : selectCols);
  var all = [];
  var after = null;
  function nextPage() {
    var q = table + '?select=' + cols + '&school_id=eq.' + encodeURIComponent(schoolId) + '&order=id.asc&limit=' + SB_PAGE_SIZE + (after ? '&id=gt.' + encodeURIComponent(after) : '');
    return sbRest('GET', q, token).then(function (r) {
      if (!r.ok) throw new Error('read-' + table);
      var rows = Array.isArray(r.data) ? r.data : [];
      all = all.concat(rows);
      if (rows.length < SB_PAGE_SIZE) return { ok: true, status: 200, data: all };
      var last = rows[rows.length - 1] && rows[rows.length - 1].id;
      if (!last || last === after) throw new Error('page-stuck-' + table);
      after = last;
      return nextPage();
    });
  }
  return nextPage();
}
function sbNormTs(v) { return String(v || '').slice(0, 19); }
// v135 (audit fix): the audit-log dedupe key (ts to the second + actor +
// action + details) and the activities key (title + sub) collapsed two
// DISTINCT entries that happened to share them — the second one was
// deduped away and never reached the server. New entries carry a stable
// localId (minted once in logAudit/logActivity, stored on the entry, never
// regenerated per sync) which the key now includes. Legacy entries have no
// localId: their key keeps an empty suffix, matching the server rows
// uploaded before this change (local_id NULL), so nothing re-uploads.
function sbAuditKey(r) { return sbNormTs(r.ts) + '|' + (r.actor || '') + '|' + (r.action || '') + '|' + (r.details || '') + '|' + (r.local_id || r.localId || ''); }
function sbActivityKey(r) { return (r.title || '') + '|' + (r.sub || '') + '|' + (r.local_id || r.localId || ''); }
// Live issue 3 (24 Nov 2026): the same attendance entry repeated again and
// again — identical (second, actor, action, details) rows are one event
// recorded twice (e.g. a double-tapped Save). Collapse them, keeping the
// newest; entries a second apart still show separately. The key omits
// localId on purpose: the two copies carry different ids (cf. sbAuditKey).
function dedupeAuditRows(rows) {
  var seen = {};
  return (rows || []).filter(function (a) {
    var k = sbNormTs(a.ts) + '|' + (a.actor || '') + '|' + (a.action || '') + '|' + (a.details || '');
    if (seen[k]) return false;
    seen[k] = true;
    return true;
  });
}
// Upload rows that are not on the server yet. keyFn builds the dedupe key
// from a row (local or server). onInserted receives ALL rows for the table
// (existing + inserted) so callers can build id maps. Returns a promise
// of the number of rows inserted.
function sbUploadMissing(token, schoolId, table, selectCols, rows, keyFn, onInserted) {
  if (!rows.length) {
    // v39: the id map must still be built when nothing is fresh. The
    // students/exams steps feed stuMap/examMap to every dependent row
    // below, and the early return skipped the GET that fills them — so
    // on any cycle where every student was already synced, a fee
    // record or receipt added since was silently dropped by the
    // student_id filter and could only ever land via the migration
    // fallback (or never, when that failed too). Callers without an
    // onInserted callback keep the fast path.
    if (!onInserted) return Promise.resolve(0);
    return sbFetchAllPages(table, selectCols, schoolId, token).then(function (r) {
      onInserted(Array.isArray(r.data) ? r.data : []);
      return 0;
    });
  }
  return sbFetchAllPages(table, selectCols, schoolId, token).then(function (r) {
    var existing = Array.isArray(r.data) ? r.data : [];
    var seen = {};
    existing.forEach(function (row) { seen[keyFn(row)] = true; });
    var missing = rows.filter(function (row) {
      if (seen[keyFn(row)]) return false;
      if (sbTombUidCurrent && sbTombHas(sbTombUidCurrent, table, keyFn(row))) return false; // v105: a tombstoned row was deleted — never re-POST it, even when the caller bypassed the snapshot filter (the v47 bypass uploads every local row and relies on this dedupe)
      return true;
    });
    if (onInserted) onInserted(existing);
    if (!missing.length) return 0;
    return sbRest('POST', table, token, missing, 'return=representation').then(function (r2) {
      if (!r2.ok) {
        // v40: the server's message IS the diagnosis. The live receipts
        // failure was only visible as a bare "insert-ss_receipts" until
        // the exact POST was replayed (HTTP 400, code 22P02, "invalid
        // input syntax for type integer"). Carry code + message through
        // so the status line can name it; sbStatusText caps the detail
        // at 80 chars and never prints secrets.
        var d2 = r2.data || {};
        var msg2 = (d2.code ? d2.code + ' ' : '') + (d2.message || ('HTTP ' + r2.status));
        throw new Error('insert-' + table + ': ' + msg2);
      }
      var inserted = Array.isArray(r2.data) ? r2.data : [];
      if (onInserted) onInserted(existing.concat(inserted));
      return inserted.length;
    });
  });
}
function sbEnsureServerSchool(account, sbUid, token, d) {
  return sbRest('GET', 'ss_schools?select=id&owner_id=eq.' + encodeURIComponent(sbUid), token).then(function (r) {
    if (r.ok && Array.isArray(r.data) && r.data.length) {
      sbSaveServerSchool(account.uid, r.data[0].id);
      return r.data[0].id;
    }
    var p = d.profile || {};
    var e = d.feeExtras || {};
    var row = { owner_id: sbUid, name: p.name || account.school || '', city: p.city || '', principal: p.principal || '',
      phone: p.phone || '', email: p.email || account.email || '', session: p.session || '2025–26',
      address: p.address || '', logo_data_url: p.logo || null, plan: 'Active', status: 'active', is_demo: false,
      adm_counter: d.admCounter || 1, receipt_counter: d.receiptCounter || 1,
      admission_fee: e.admissionFee || 0, caution_money: e.cautionMoney || 0,
      annual_charges: e.annualCharges || 0, transport_fee: e.transportFee || 0 };
    return sbRest('POST', 'ss_schools', token, row, 'return=representation').then(function (r2) {
      if (r2.status === 409) {
        // v34 (P1-11): another device created the school row a moment
        // ago — the unique index on ss_schools(owner_id) rejected the
        // second insert. Re-read the existing row instead of failing.
        return sbRest('GET', 'ss_schools?select=id&owner_id=eq.' + encodeURIComponent(sbUid), token).then(function (r3) {
          if (r3.ok && Array.isArray(r3.data) && r3.data.length) {
            sbSaveServerSchool(account.uid, r3.data[0].id);
            return r3.data[0].id;
          }
          throw new Error('create-school');
        });
      }
      if (!r2.ok || !Array.isArray(r2.data) || !r2.data.length) throw new Error('create-school');
      sbSaveServerSchool(account.uid, r2.data[0].id);
      return r2.data[0].id;
    });
  });
}
function sbVerifyCounts(token, schoolId, counts) {
  var checks = [
    ['ss_students', 'local_id', counts.students], ['ss_fee_records', 'local_id', counts.feeRecords],
    ['ss_fee_structure', 'cls', counts.feeStructure], ['ss_attendance', 'student_id', counts.attendance],
    ['ss_receipts', 'receipt_no', counts.receipts], ['ss_audit_log', 'ts', counts.auditLog],
    ['ss_activities', 'title', counts.activities], ['ss_teachers', 'local_id', counts.teachers],
    ['ss_exams', 'local_id', counts.exams], ['ss_marks', 'exam_id', counts.marks],
    ['ss_homework', 'local_id', counts.homework], ['ss_notices', 'local_id', counts.notices], ['ss_holidays', 'local_id', counts.holidays], ['ss_timetable', 'local_id', counts.timetable], ['ss_online_tests', 'local_id', counts.onlineTests], ['ss_test_submissions', 'local_id', counts.testSubmissions]
  ];
  // v52: the 12 count checks ran as 12 SEQUENTIAL round-trips — the
  // manual "Back Up Now" path spent most of its 90s+ stall here (and
  // in the upload pass). The checks are independent reads, so they fire
  // in one batch; the first failure is still reported in table order,
  // exactly as before.
  return Promise.all(checks.map(function (c) {
    return sbFetchAllPages(c[0], c[1], schoolId, token).then(function (r) {
      var got = Array.isArray(r.data) ? r.data.length : 0;
      // Server may hold MORE rows than this device (another device already
      // migrated) — that is fine. Fewer means this upload did not land.
      if (got < c[2]) return { ok: false, detail: c[0] + ' ' + got + '/' + c[2] };
      return { ok: true, detail: '' };
    }).catch(function () { return { ok: false, detail: 'verify-' + c[0] }; });
  })).then(function (results) {
    for (var i = 0; i < results.length; i++) if (!results[i].ok) return results[i];
    return { ok: true, detail: '' };
  });
}
/* v32: upload-missing pass — the core of the automatic sync. Every local
   row the server lacks goes up into the EXISTING server school row
   (sbEnsureServerSchool finds it, never duplicates it). Runs on EVERY
   sync cycle, never blocked by the migration flag (the flag only records
   that the first full migration completed) and never skipped because a
   server school row already exists — that skip is exactly what stranded
   the phone's student in the live VM School failure (laptop logged in
   first and created an empty server school; the phone's re-login then
   took the pull path and its upload never ran). Idempotent:
   sbUploadMissing dedupes by local_id. Rows already in the sync
   snapshot were synced before, so their absence on the server means
   they were deleted elsewhere — the pull drops them locally instead of
   resurrecting them. Never rejects: a failed pass returns {done:false}
   and the cycle's pull + needs-migration fallback still runs. */
/* ================= v45: the demo-seed quarantine =================
   Live 9 Nov 2026 (v44 verification): the test school went from 1
   student to 40 in ~5 minutes, its school row renamed to "St. Xavier
   School" with counters 41/1, and ~149 receipt numbers were minted —
   all demo-seed rows (the harness fixture set, now in
   scripts/seed-fixtures.js) uploaded from
   a client whose local DB still held the pre-v36 seed. The fixtures have no
   caller in app.js (v36 stopped seeding fresh devices), but a local DB
   written before v36 keeps its seed rows forever, and every sync egress
   treated them as the account's own data.
   A seed row is recognisable by its local_id AND its content: the seed
   mints short ids (stu1..stu40, t1..t12, fee1..fee200, ex1..ex5,
   hw1..hw4, n1..n3) while the app mints uniqueId() ids (prefix +
   base-36 timestamp + counter + random — the real V21 Test Kumar row
   is stu1794162292000, 13 digits, never 1–40). The id alone is NOT
   enough: ordinary rows can reuse a short id (the harness fixtures use
   stu1/stu2/ex1/fee1 for real rows), so the fingerprint table below is
   precomputed from the seed fixtures themselves — id plus the seed's exact content for that id
   (name + numbers for a student, name + subject + class for a teacher,
   and so on). A row is seed only when both match; an edited seed row
   escapes the quarantine, which is safe — it was user-edited, and the
   server cleanup removes the pristine rows.
   Quarantine rules, all in this version:
   (1) a seed row is never hashed (sbSyncTableHashes) — the diff never
       queues it and the snapshot never marks it synced;
   (2) the upload pass never POSTs it;
   (3) the repair pass never re-numbers it or mints for it (the live
       flood's stu1, ADM-2025-001, collides with the real V21 row — the
       repair would otherwise mint it a new number and upload it as a
       41st student);
   (4) the flush never POSTs/PATCHes it — a queued seed entry is
       dropped as skipped, so the outbox drains instead of replaying
       seed rows one by one forever (the live flood's one-at-a-time
       ~1.4s cadence was the flush, not the bulk upload pass);
   (5) the pull drops a local seed row the server no longer has
       (mergeById + the attendance/marks keep-loops) — demo data is not
       user data, so dropping it cannot lose anything the account
       created; a real local-only row is still kept exactly as before.
   The seed PROFILE is fingerprinted separately (name + city +
   principal + phone + email, all five, plus at least one seed row
   present) and is never pushed to the server school row. */
// Phase D (L-8): the demo-seed content fingerprints, PRECOMPUTED from
// scripts/seed-fixtures.js seedDB() at v67 (40 students, 12 teachers,
// 5 exams, 70 fee records, 4 homework, 3 notices). The quarantine
// (sbSeedFingerprints below) reads this table instead of calling
// seedDB() at runtime, because seedDB() no longer ships in app.js.
// If the fixtures ever change, regenerate this table from the new
// seedDB() output and update the counts in this comment — a stale
// table silently stops quarantining the changed rows.
var SB_SEED_FINGERPRINTS = {
  "students": {"stu1":"Aarav Verma|ADM-2025-001|ENR-001","stu2":"Vivaan Choudhary|ADM-2025-002|ENR-002","stu3":"Aditya Roy|ADM-2025-003|ENR-003","stu4":"Arjun Gupta|ADM-2025-004|ENR-004","stu5":"Sai Ranjan|ADM-2025-005|ENR-005","stu6":"Reyansh Kumari|ADM-2025-006|ENR-006","stu7":"Krishna Mishra|ADM-2025-007|ENR-007","stu8":"Ishaan Srivastava|ADM-2025-008|ENR-008","stu9":"Rohan Devi|ADM-2025-009|ENR-009","stu10":"Kabir Tiwari|ADM-2025-010|ENR-010","stu11":"Ananya Dubey|ADM-2025-011|ENR-011","stu12":"Diya Kumar|ADM-2025-012|ENR-012","stu13":"Aadhya Yadav|ADM-2025-013|ENR-013","stu14":"Myra Sinha|ADM-2025-014|ENR-014","stu15":"Sara Singh|ADM-2025-015|ENR-015","stu16":"Ira Jha|ADM-2025-016|ENR-016","stu17":"Priya Patel|ADM-2025-017|ENR-017","stu18":"Riya Sharma|ADM-2025-018|ENR-018","stu19":"Anika Pandey|ADM-2025-019|ENR-019","stu20":"Navya Das|ADM-2025-020|ENR-020","stu21":"Aarush Verma|ADM-2025-021|ENR-021","stu22":"Vihaan Choudhary|ADM-2025-022|ENR-022","stu23":"Aryan Roy|ADM-2025-023|ENR-023","stu24":"Dhruv Gupta|ADM-2025-024|ENR-024","stu25":"Meera Ranjan|ADM-2025-025|ENR-025","stu26":"Kavya Kumari|ADM-2025-026|ENR-026","stu27":"Sneha Mishra|ADM-2025-027|ENR-027","stu28":"Pooja Srivastava|ADM-2025-028|ENR-028","stu29":"Nikhil Devi|ADM-2025-029|ENR-029","stu30":"Varun Tiwari|ADM-2025-030|ENR-030","stu31":"Rahul Dubey|ADM-2025-031|ENR-031","stu32":"Sana Kumar|ADM-2025-032|ENR-032","stu33":"Riya Kumari|ADM-2025-033|ENR-033","stu34":"Priya Kumari|ADM-2025-034|ENR-034","stu35":"Ishita Yadav|ADM-2025-035|ENR-035","stu36":"Tanvi Sinha|ADM-2025-036|ENR-036","stu37":"Yash Singh|ADM-2025-037|ENR-037","stu38":"Om Jha|ADM-2025-038|ENR-038","stu39":"Dev Patel|ADM-2025-039|ENR-039","stu40":"Rudra Sharma|ADM-2025-040|ENR-040"},
  "teachers": {"t1":"Sunita Sharma|Mathematics|10th-A","t2":"Rajesh Kumar|Science|10th-B","t3":"Anita Verma|English|9th-A","t4":"Vikram Singh|Hindi|8th-A","t5":"Pooja Mishra|Social Science|9th-B","t6":"Amit Jha|Mathematics|8th-B","t7":"Neha Gupta|Science|7th-A","t8":"Suresh Yadav|English|6th-A","t9":"Kavita Tiwari|Hindi|7th-B","t10":"Manoj Pandey|Mathematics|9th-B","t11":"Rekha Sinha|Science|6th-B","t12":"Deepak Choudhary|English|10th-A"},
  "exams": {"ex1":"Unit Test 1|10th-A|Mathematics","ex2":"Unit Test 2|10th-A|Science","ex3":"Half Yearly Exam|10th-A|All Subjects","ex4":"Unit Test 1|9th-A|Mathematics","ex5":"Monthly Test|8th-B|English"},
  "feeRecords": {"fee1":"stu1|Apr|Tuition|16500|Collected","fee2":"stu4|Apr|Tuition|16500|Collected","fee3":"stu7|Apr|Tuition|16500|Collected","fee4":"stu10|Apr|Tuition|16500|Collected","fee5":"stu13|Apr|Tuition|16500|Collected","fee6":"stu16|Apr|Tuition|16500|Collected","fee7":"stu19|Apr|Tuition|16500|Collected","fee8":"stu22|Apr|Tuition|16500|Collected","fee9":"stu25|Apr|Tuition|16500|Collected","fee10":"stu33|Apr|Tuition|16500|Collected","fee11":"stu1|Apr|Tuition|6250|Pending","fee12":"stu2|Apr|Tuition|6250|Pending","fee13":"stu3|Apr|Tuition|6250|Pending","fee14":"stu4|Apr|Tuition|6250|Pending","fee15":"stu10|May|Tuition|17800|Collected","fee16":"stu13|May|Tuition|17800|Collected","fee17":"stu16|May|Tuition|17800|Collected","fee18":"stu19|May|Tuition|17800|Collected","fee19":"stu22|May|Tuition|17800|Collected","fee20":"stu25|May|Tuition|17800|Collected","fee21":"stu28|May|Tuition|17800|Collected","fee22":"stu31|May|Tuition|17800|Collected","fee23":"stu34|May|Tuition|17800|Collected","fee24":"stu37|May|Tuition|17800|Collected","fee25":"stu5|May|Tuition|5500|Pending","fee26":"stu6|May|Tuition|5500|Pending","fee27":"stu7|May|Tuition|5500|Pending","fee28":"stu8|May|Tuition|5500|Pending","fee29":"stu19|Jun|Tuition|16200|Collected","fee30":"stu22|Jun|Tuition|16200|Collected","fee31":"stu25|Jun|Tuition|16200|Collected","fee32":"stu28|Jun|Tuition|16200|Collected","fee33":"stu31|Jun|Tuition|16200|Collected","fee34":"stu34|Jun|Tuition|16200|Collected","fee35":"stu37|Jun|Tuition|16200|Collected","fee36":"stu40|Jun|Tuition|16200|Collected","fee37":"stu3|Jun|Tuition|16200|Collected","fee38":"stu6|Jun|Tuition|16200|Collected","fee39":"stu9|Jun|Tuition|7000|Pending","fee40":"stu10|Jun|Tuition|7000|Pending","fee41":"stu11|Jun|Tuition|7000|Pending","fee42":"stu12|Jun|Tuition|7000|Pending","fee43":"stu28|Jul|Tuition|17500|Collected","fee44":"stu31|Jul|Tuition|17500|Collected","fee45":"stu34|Jul|Tuition|17500|Collected","fee46":"stu37|Jul|Tuition|17500|Collected","fee47":"stu40|Jul|Tuition|17500|Collected","fee48":"stu3|Jul|Tuition|17500|Collected","fee49":"stu6|Jul|Tuition|17500|Collected","fee50":"stu9|Jul|Tuition|17500|Collected","fee51":"stu12|Jul|Tuition|17500|Collected","fee52":"stu15|Jul|Tuition|17500|Collected","fee53":"stu13|Jul|Tuition|5000|Pending","fee54":"stu14|Jul|Tuition|5000|Pending","fee55":"stu15|Jul|Tuition|5000|Pending","fee56":"stu16|Jul|Tuition|5000|Pending","fee57":"stu37|Aug|Tuition|16500|Collected","fee58":"stu40|Aug|Tuition|16500|Collected","fee59":"stu3|Aug|Tuition|16500|Collected","fee60":"stu6|Aug|Tuition|16500|Collected","fee61":"stu9|Aug|Tuition|16500|Collected","fee62":"stu12|Aug|Tuition|16500|Collected","fee63":"stu15|Aug|Tuition|16500|Collected","fee64":"stu18|Aug|Tuition|16500|Collected","fee65":"stu21|Aug|Tuition|16500|Collected","fee66":"stu24|Aug|Tuition|16500|Collected","fee67":"stu17|Aug|Tuition|6250|Pending","fee68":"stu18|Aug|Tuition|6250|Pending","fee69":"stu19|Aug|Tuition|6250|Pending","fee70":"stu20|Aug|Tuition|6250|Pending"},
  "homework": {"hw1":"Ex 5.2 \u2014 Q1 to Q10|10th-A|Mathematics","hw2":"Light chapter notes + diagram|10th-A|Science","hw3":"Essay \u2014 My Favourite Festival|9th-A|English","hw4":"Nibandh \u2014 Swachh Bharat|8th-B|Hindi"},
  "notices": {"n1":"Annual Sports Day|2026-11-07","n2":"Parent-Teacher Meeting|2026-11-05","n3":"Diwali Holidays|2026-10-28"}
};

var __sbSeedFp = null;
function sbSeedFingerprints() {
  // Phase D (L-8): returns the precomputed SB_SEED_FINGERPRINTS table
  // (generated from the seed fixtures at v67) — per local_id, the
  // fields that identify a row as the demo seed. seedDB() itself no
  // longer ships in app.js, so the table is the only copy the
  // quarantine has; it must be regenerated if the fixtures change.
  if (__sbSeedFp) return __sbSeedFp;
  __sbSeedFp = SB_SEED_FINGERPRINTS;
  return __sbSeedFp;
}
function sbIsSeedLocalId(table, localId) {
  var id = String(localId || '');
  if (!id) return false;
  if (table === 'ss_students') return /^stu([1-9]|[1-3][0-9]|40)$/.test(id);
  if (table === 'ss_teachers') return /^t([1-9]|1[0-2])$/.test(id);
  if (table === 'ss_exams') return /^ex[1-5]$/.test(id);
  if (table === 'ss_fee_records') return /^fee([1-9]|[1-9][0-9]|1[0-9][0-9]|200)$/.test(id);
  if (table === 'ss_homework') return /^hw[1-4]$/.test(id);
  if (table === 'ss_notices') return /^n[1-3]$/.test(id);
  return false;
}
function sbSeedRowContent(table, row) {
  if (!row) return '';
  if (table === 'ss_students') return (row.name || '') + '|' + (row.admissionNo || '') + '|' + (row.enr || '');
  if (table === 'ss_teachers') return (row.name || '') + '|' + (row.subject || '') + '|' + (row.cls || '');
  if (table === 'ss_exams') return (row.name || '') + '|' + (row.cls || '') + '|' + (row.subject || '');
  if (table === 'ss_fee_records') return (row.studentId || '') + '|' + (row.month || '') + '|' + (row.type || '') + '|' + (row.amount || 0) + '|' + (row.status || '');
  if (table === 'ss_homework') return (row.title || '') + '|' + (row.cls || '') + '|' + (row.subject || '');
  if (table === 'ss_notices') return (row.title || '') + '|' + (row.date || '');
  return '';
}
function sbIsSeedStudentId(id, d) {
  // A student id is a seed id only when the local row for it carries
  // the seed's content for that id. Without a local row to check, it
  // cannot be proven seed — so it is not quarantined (a partial DB
  // that simply omits the students array must never be treated as
  // seed evidence — v39 guard test).
  if (!sbIsSeedLocalId('ss_students', id)) return false;
  var dbx = d || (typeof db !== 'undefined' ? db : null);
  if (!dbx) return false;
  var s = (dbx.students || []).filter(function (x) { return String(x.id) === String(id); })[0];
  if (!s) return false;
  var want = sbSeedFingerprints().students[String(id)];
  return !!want && want === sbSeedRowContent('ss_students', s);
}
function sbIsSeedExamId(id, d) {
  if (!sbIsSeedLocalId('ss_exams', id)) return false;
  var dbx = d || (typeof db !== 'undefined' ? db : null);
  if (!dbx) return false;
  var e = (dbx.exams || []).filter(function (x) { return String(x.id) === String(id); })[0];
  if (!e) return false;
  var want = sbSeedFingerprints().exams[String(id)];
  return !!want && want === sbSeedRowContent('ss_exams', e);
}
function sbIsSeedRow(table, row, d) {
  if (!row) return false;
  if (table === 'ss_attendance') return sbIsSeedStudentId(row.studentId, d);
  if (table === 'ss_marks') return sbIsSeedExamId(row.examId, d) || sbIsSeedStudentId(row.studentId, d);
  if (table === 'ss_receipts') return sbIsSeedStudentId(row.studentId, d);
  if (table === 'ss_fee_structure' || table === 'ss_audit_log' || table === 'ss_activities' || table === 'ss_admission_requests') return false;
  if (!sbIsSeedLocalId(table, row.id)) return false;
  var fp = sbSeedFingerprints();
  var map = table === 'ss_students' ? fp.students : table === 'ss_teachers' ? fp.teachers : table === 'ss_exams' ? fp.exams : table === 'ss_fee_records' ? fp.feeRecords : table === 'ss_homework' ? fp.homework : table === 'ss_notices' ? fp.notices : null;
  if (!map) return false;
  var want = map[String(row.id)];
  return !!want && want === sbSeedRowContent(table, row);
}
function sbIsSeedEntry(table, entry, d) {
  if (!entry) return false;
  if (table === 'ss_schools') return !!(entry.row && entry.row.profile && sbIsSeedProfileParts(entry.row.profile));
  if (entry.key !== undefined && entry.key !== null && entry.key !== '') {
    if (table === 'ss_attendance') { var ap = String(entry.key).split('|'); return sbIsSeedStudentId(ap[2], d); }
    if (table === 'ss_marks') { var mp = String(entry.key).split('|'); return sbIsSeedExamId(mp[0], d) || sbIsSeedStudentId(mp[1], d); }
    if (sbIsSeedRow(table, entry.row, d)) return true;
  }
  return sbIsSeedRow(table, entry.row, d);
}
function sbIsSeedProfileParts(p) {
  if (!p) return false;
  return (p.name || '') === 'St. Xavier School' && (p.city || '') === 'Patna'
    && (p.principal || '') === 'Rahul Kumar' && (p.phone || '') === '+91 98350 12345'
    && (p.email || '') === 'info@stxavierpatna.edu.in';
}
// v148 (bug 5): a RENAMED demo seed — the school was renamed (Test
// Sunrise School) but still carries the seed's contact triple
// (principal Rahul Kumar, +91 98350 12345, info@stxavierpatna.edu.in).
// The seed quarantine (sbIsSeedProfileParts, above) is NOT relaxed —
// a renamed seed that became a live school must keep syncing — but its
// stale seed email is not the school's real address, so the pull
// adopts the account's own login email (below).
function sbIsRenamedSeedProfile(p) {
  if (!p) return false;
  return (p.name || '') !== 'St. Xavier School'
    && (p.principal || '') === 'Rahul Kumar' && (p.phone || '') === '+91 98350 12345'
    && (p.email || '') === 'info@stxavierpatna.edu.in';
}
function sbIsSeedProfile(d) {
  if (!d || !sbIsSeedProfileParts(d.profile)) return false;
  // A real school could share the name — the seed rows prove it is the
  // demo set, not a coincidence.
  function anySeed(table, arr) { return (arr || []).some(function (r) { return sbIsSeedRow(table, r); }); }
  return anySeed('ss_students', d.students) || anySeed('ss_teachers', d.teachers) || anySeed('ss_exams', d.exams)
    || anySeed('ss_fee_records', d.feeRecords) || anySeed('ss_homework', d.homework) || anySeed('ss_notices', d.notices);
}
// v52: the parent ids a pending outbox entry still references. The
// entry's own row carries the ids when present; otherwise the key is
// parsed (attendance 'date|cls|studentId', marks 'examId|studentId';
// a receipt resolves through the local receipt of that number). The
// students/exams upload steps use this to decide whether a
// snapshot-filtered parent must still upload — a parent the server
// lacks but a pending child references is an unconfirmed upload, not
// a delete elsewhere.
function sbOutboxReferencedParents(sbUid, d) {
  var students = {}, exams = {};
  try {
    (sbOutboxLoad(sbUid) || []).forEach(function (e) {
      if (!e || e.op !== 'upsert') return;
      var row = e.row || {};
      if (e.table === 'ss_students' && e.key) students[e.key] = true;
      if (e.table === 'ss_attendance') {
        if (row.studentId) students[row.studentId] = true;
        else if (e.key) { var p = String(e.key).split('|'); if (p[2]) students[p[2]] = true; }
      }
      if (e.table === 'ss_marks') {
        if (row.studentId) students[row.studentId] = true;
        if (row.examId) exams[row.examId] = true;
        if (e.key) { var q = String(e.key).split('|'); if (q[0]) exams[q[0]] = true; if (q[1]) students[q[1]] = true; }
      }
      if (e.table === 'ss_fee_records' && row.studentId) students[row.studentId] = true;
      if (e.table === 'ss_receipts') {
        if (row.studentId) students[row.studentId] = true;
        else if (e.key && d && d.receipts) {
          var rc = (d.receipts || []).filter(function (x) { return x.receiptNo === e.key; })[0];
          if (rc && rc.studentId) students[rc.studentId] = true;
        }
      }
    });
  } catch (err52) {}
  return { students: students, exams: exams };
}
function sbSyncUploadMissing(account, sbUid, token) {
  if (sbMigPromise) return sbMigPromise;
  if (!account || account.role !== 'school') return Promise.resolve({ done: false, reason: 'not-school' });
  if (!sbIsOnline()) return Promise.resolve({ done: false, reason: 'offline' });
  sbTombUidCurrent = sbUid; // v105: the upload pass honours this account's delete tombstones
  var d = db; // the account's DB is loaded by loginAs before this runs
  var schoolId = null, stuMap = {}, examMap = {};
  var byId = {};
  (d.students || []).forEach(function (s) { byId[s.id] = s; });
  var snap = sbSnapLoad(account.uid);
  // v52: read once per pass — the outbox does not change while the
  // upload runs (only the flush touches it, and it runs after).
  var outboxParents52 = sbOutboxReferencedParents(sbUid, d);
  function notSynced(table, key) { if (sbTombHas(sbUid, table, key)) return false; return !(snap[table] && snap[table][key] !== undefined); } // v105: a tombstoned row is never "fresh" — it was deleted, not new
  function freshRows(table, rows, keyFn) {
    return rows.filter(function (row) { return notSynced(table, keyFn(row)); });
  }
  // v39: one table's upload failure used to reject the whole chain, so
  // a single failing table (the live test account's receipts) killed
  // every cycle and the status could never say WHICH table failed.
  // Each step now records its own failure and the chain continues
  // with the remaining tables; the pass reports the first failed
  // table in its detail, and the status line shows it (see
  // sbStatusText). A failed students step leaves stuMap empty, so
  // dependent rows are skipped by their own student_id filters —
  // nothing uploads with a dangling foreign key.
  // v47: EVERY upload step uses the v39/v46 bypass — a row the server
  // lacks uploads even when a stale snapshot entry says it already
  // synced. The trap is structural, not table-specific: the snapshot
  // is only rebuilt after a pull, the pull only runs after a
  // successful verify, and the verify fails exactly when a row the
  // snapshot claims is missing from the server — so one stale entry
  // stalls the cycle forever (v39 receipts, v46 fee records, v47
  // attendance, each on the next table in the chain). sbUploadMissing
  // dedupes against the server's actual rows, so an already-uploaded
  // row is never re-POSTed. Skipped only when the school row itself
  // was recreated (a full server wipe): then the snapshot still means
  // "deleted elsewhere" and the pull drops the row instead of
  // resurrecting it. The repair pass runs before the upload in every
  // cycle, so a number collision is re-numbered before any POST can
  // 409; a POST that still fails is caught by step() and reported by
  // table, never killing the chain. Support requests and admission
  // applications are fire-and-forget queues (no snapshot filter), so
  // they carry no version of this trap.
  var uploadErrors = [];
  function step(table, fn) {
    return Promise.resolve().then(fn).catch(function (err) {
      uploadErrors.push({ table: table, error: (err && err.message) || 'error' });
      return null;
    });
  }
  // v39: the server school row this device knew BEFORE this pass.
  // If sbEnsureServerSchool returns a DIFFERENT id, the school row
  // was recreated (a full server wipe) — the receipts snapshot
  // bypass below is then skipped, so a wiped school's receipts are
  // not resurrected on this device.
  var prevServerSchoolId = (sbServerSchoolMap()[account.uid]) || null;
  var schoolRecreated = false;
  // Pre-check (one cycle, before any upload): does the server school
  // already hold real data, and what are its counters? The school-row
  // PATCH below must never clobber a populated server row's profile
  // (the v31 pull test: server adm_counter 3 + admission_fee 200 must
  // survive a fresh device's empty profile), but the counters must
  // never go backwards either (offline admissions on this device).
  var serverHasStudents = false, serverAdmCounter = 1, serverReceiptCounter = 1;
  // v52: the 12 table steps, as named functions so the orchestration
  // below can run them in two parallel phases instead of one long
  // sequential chain. Bodies are unchanged from v51 except the
  // students/exams steps, which carry the narrowed bypass (see there).
  function stepFeeStructure() {
    return step('ss_fee_structure', function () {
      var fsRows = (d.feeStructure || []).map(function (f) { return sbMapFeeStructure(f, schoolId); });
      // v47: the bypass (see the note above step()).
      var fsUpload = schoolRecreated
        ? freshRows('ss_fee_structure', fsRows, function (row) { return row.cls + '|' + row.fee_type; })
        : fsRows;
      return sbUploadMissing(token, schoolId, 'ss_fee_structure', 'cls,fee_type',
        fsUpload,
        function (row) { return row.cls + '|' + row.fee_type; });
    });
  }
  function stepStudents() {
    return step('ss_students', function () {
      // v47: students deliberately KEEP the snapshot filter — they are
      // the anchor rows, and the filter is what implements the designed
      // server-wins delete (v31: a student deleted on the server drops
      // locally instead of resurrecting). The bypass would re-upload a
      // deleted student and, through stuMap, its fee records too — the
      // v31 test proves it. No live stale-student stall exists (the V21
      // row IS on the server; the v44 failure was the stored id map,
      // already fixed), and the onInserted GET below still fills stuMap
      // when nothing is fresh, so dependent rows keep resolving.
      // v52: NARROWED bypass — a student the snapshot claims is synced
      // but the server lacks still uploads when a pending outbox entry
      // references it (itself, or a child attendance/mark/fee/receipt
      // row). Without this the child entry keeps forever: the parent
      // never uploads, the map never resolves, the flush never drains
      // and the status stays pending (live v51 — the v51 fix only
      // dropped entries whose local row is GONE; here the row exists).
      // A student deleted on the server with NO pending reference
      // still drops (v31): the bypass fires only on outbox evidence.
      var stuBase = freshRows('ss_students', (d.students || []).filter(function (s) { return !s.numPending && !sbIsSeedRow('ss_students', s, d); }).map(function (s) { return sbMapStudent(s, schoolId); }),
          function (row) { return row.local_id; });
      (d.students || []).filter(function (s) { return !s.numPending && !sbIsSeedRow('ss_students', s, d) && outboxParents52.students[s.id]; }).map(function (s) { return sbMapStudent(s, schoolId); }).forEach(function (row) {
        if (!stuBase.some(function (x) { return x.local_id === row.local_id; })) stuBase.push(row);
      });
      return sbUploadMissing(token, schoolId, 'ss_students', 'local_id,id',
        stuBase,
        function (row) { return row.local_id; },
        // v44: persist the id map too — the old code only kept it in
        // memory, so a row uploaded (or re-created) by this pass left
        // the stored map pointing at a deleted id, and every later
        // push trusted that stale id and 409'd on admission_no.
        function (rows) { rows.forEach(function (r) { if (r.local_id) { stuMap[r.local_id] = r.id; sbSrvIdSet(sbUid, 'ss_students', r.local_id, r.id); } }); });
    });
  }
  function stepTeachers() {
    return step('ss_teachers', function () {
      var teRows = (d.teachers || []).filter(function (te) { return !sbIsSeedRow('ss_teachers', te, d); }).map(function (te) { return sbMapTeacher(te, schoolId); });
      // v47: the bypass (see the note above step()).
      var teUpload = schoolRecreated
        ? freshRows('ss_teachers', teRows, function (row) { return row.local_id; })
        : teRows;
      return sbUploadMissing(token, schoolId, 'ss_teachers', 'local_id',
        teUpload,
        function (row) { return row.local_id; });
    });
  }
  function stepStaff() {
    // v90 (Phase 4): staff members upload like teachers — Phase A (no
    // id map needed). A staff row with no login account yet (created by
    // an older build) still uploads the name/role/classes; the login
    // lands when the account is created.
    return step('ss_staff', function () {
      var stRows = (d.staff || []).filter(function (st) { return !sbIsSeedRow('ss_staff', st, d); }).map(function (st) { return sbMapStaff(st, schoolId); });
      var stUpload = schoolRecreated
        ? freshRows('ss_staff', stRows, function (row) { return row.local_id; })
        : stRows;
      return sbUploadMissing(token, schoolId, 'ss_staff', 'local_id',
        stUpload,
        function (row) { return row.local_id; });
    });
  }
  function stepClasses() {
    // v119 (Phase 5, Module 5): class rows upload like teachers — Phase A (no id map needed). local_id is the class name itself.
    return step('ss_classes', function () {
      var clRows = (d.classes || []).filter(function (c) { return !sbIsSeedRow('ss_classes', c, d); }).map(function (c) { return sbMapClass(c, schoolId); });
      var clUpload = schoolRecreated
        ? freshRows('ss_classes', clRows, function (row) { return row.local_id; })
        : clRows;
      return sbUploadMissing(token, schoolId, 'ss_classes', 'local_id',
        clUpload,
        function (row) { return row.local_id; });
    });
  }
  function stepExams() {
    return step('ss_exams', function () {
      var exRows = (d.exams || []).filter(function (e) { return !sbIsSeedRow('ss_exams', e, d); }).map(function (e) { return sbMapExam(e, schoolId); });
      // v47: the bypass (see the note above step()).
      // v52: the same narrowed bypass as students — an exam the
      // snapshot claims is synced but the server lacks still uploads
      // when a pending marks entry references it, or the marks keep
      // forever with it.
      var exUpload = schoolRecreated
        ? freshRows('ss_exams', exRows, function (row) { return row.local_id; })
        : exRows;
      (d.exams || []).filter(function (e) { return !sbIsSeedRow('ss_exams', e, d) && outboxParents52.exams[e.id]; }).map(function (e) { return sbMapExam(e, schoolId); }).forEach(function (row) {
        if (!exUpload.some(function (x) { return x.local_id === row.local_id; })) exUpload.push(row);
      });
      return sbUploadMissing(token, schoolId, 'ss_exams', 'local_id,id',
        exUpload,
        function (row) { return row.local_id; },
        // v44: same map persist as students — a row uploaded by this
        // pass must not leave a stale stored id behind.
        function (rows) { rows.forEach(function (r) { if (r.local_id) { examMap[r.local_id] = r.id; sbSrvIdSet(sbUid, 'ss_exams', r.local_id, r.id); } }); });
    });
  }
  function stepFeeRecords() {
    return step('ss_fee_records', function () {
      var feeRows = (d.feeRecords || []).filter(function (r) { return !sbIsSeedRow('ss_fee_records', r, d); }).map(function (r) { return sbMapFeeRecord(r, schoolId, stuMap); }).filter(function (p) { return !!p.student_id; });
      // v46: a fee record the server lacks uploads even when a stale
      // snapshot entry says it already synced — the live test account
      // proved the trap (10 Nov 2026: "Backup failed … (ss_fee_records
      // 0/3)" every cycle, although the upload pass reported done:true).
      // This is the v39 receipts bypass, extended to fee records:
      // sbUploadMissing dedupes against the server's actual rows by
      // local_id, so an already-uploaded record is never re-POSTed.
      // Skipped only when the school row itself was recreated (a full
      // server wipe): then the snapshot still means "deleted elsewhere"
      // and the pull drops the row instead of resurrecting it.
      var feeUpload = schoolRecreated
        ? freshRows('ss_fee_records', feeRows, function (row) { return row.local_id; })
        : feeRows;
      return sbUploadMissing(token, schoolId, 'ss_fee_records', 'local_id',
        feeUpload,
        function (row) { return row.local_id; });
    });
  }
  function stepAttendance() {
    return step('ss_attendance', function () {
      var attRows = sbFlattenAttendance(d).filter(function (a) { return !!stuMap[a.studentId] && !sbIsSeedStudentId(a.studentId, d); });
      // v47: THE fix — the v39/v46 bypass, applied here at last. The
      // step used to drop rows through an inline notSynced() filter,
      // so a stale snapshot entry hid the real V21 mark forever and
      // every cycle failed at the verify ("Backup failed …
      // (ss_attendance 0/1)"). The filter now runs only when the
      // school row itself was recreated (a full server wipe). The
      // quarantine does not flag the real row: its student id is
      // uniqueId-style, never stu1..stu40.
      var attUpload = schoolRecreated
        ? attRows.filter(function (a) { return notSynced('ss_attendance', a.date + '|' + a.cls + '|' + a.studentId); })
        : attRows;
      return sbUploadMissing(token, schoolId, 'ss_attendance', 'att_date,cls,student_id', attUpload.map(function (a) {
        return { school_id: schoolId, att_date: a.date, cls: a.cls, student_id: stuMap[a.studentId], status: a.status };
      }),
        function (row) { return row.att_date + '|' + row.cls + '|' + row.student_id; });
    });
  }
  function stepReceipts() {
    return step('ss_receipts', function () {
      var rcRows = (d.receipts || []).filter(function (rc) { return !rc.numPending && !sbIsSeedStudentId(rc.studentId, d); }).map(function (rc) { return sbMapReceipt(rc, schoolId, stuMap, byId); }).filter(function (p) { return !!p.student_id; });
      // v39: a receipt the server lacks uploads even when a stale
      // snapshot entry says it already synced. The live test account
      // proved the trap: RCP-2026-003 was minted by the server RPC
      // (receipt_counter 4) yet never landed in ss_receipts (0 rows),
      // and the snapshot filter made every cycle skip it — then the
      // migration guard failed the cycle forever ("Backup failed").
      // sbUploadMissing dedupes against the server's actual rows by
      // receipt_no, so an already-uploaded receipt is never re-POSTed.
      // Skipped only when the school row itself was recreated (a full
      // server wipe): then the snapshot still means "deleted
      // elsewhere" and the pull drops the row instead of resurrecting
      // it. Numberless offline receipts are excluded here as before —
      // the repair pass mints their numbers first.
      var rcUpload = schoolRecreated
        ? freshRows('ss_receipts', rcRows, function (row) { return row.receipt_no; })
        : rcRows;
      return sbUploadMissing(token, schoolId, 'ss_receipts', 'receipt_no', rcUpload,
        function (row) { return row.receipt_no; });
    });
  }
  function stepMarks() {
    return step('ss_marks', function () {
      var markRows = (d.marks || []).filter(function (m) { return examMap[m.examId] && stuMap[m.studentId] && !sbIsSeedExamId(m.examId, d) && !sbIsSeedStudentId(m.studentId, d); });
      // v47: the bypass (see the note above step()) — the marks step
      // carried the same inline notSynced() trap as attendance.
      var markUpload = schoolRecreated
        ? markRows.filter(function (m) { return notSynced('ss_marks', m.examId + '|' + m.studentId); })
        : markRows;
      return sbUploadMissing(token, schoolId, 'ss_marks', 'exam_id,student_id', markUpload.map(function (m) {
        return { school_id: schoolId, exam_id: examMap[m.examId], student_id: stuMap[m.studentId], marks: m.marks };
      }),
        function (row) { return row.exam_id + '|' + row.student_id; });
    });
  }
  function stepHomework() {
    return step('ss_homework', function () {
      var hwRows = (d.homework || []).filter(function (h) { return !sbIsSeedRow('ss_homework', h, d); }).map(function (h) { return sbMapHomework(h, schoolId, stuMap); });
      // v47: the bypass (see the note above step()).
      var hwUpload = schoolRecreated
        ? freshRows('ss_homework', hwRows, function (row) { return row.local_id; })
        : hwRows;
      return sbUploadMissing(token, schoolId, 'ss_homework', 'local_id',
        hwUpload,
        function (row) { return row.local_id; });
    });
  }
  function stepNotices() {
    return step('ss_notices', function () {
      var nRows = (d.notices || []).filter(function (n) { return !sbIsSeedRow('ss_notices', n, d); }).map(function (n) { return sbMapNotice(n, schoolId); });
      // v47: the bypass (see the note above step()).
      var nUpload = schoolRecreated
        ? freshRows('ss_notices', nRows, function (row) { return row.local_id; })
        : nRows;
      return sbUploadMissing(token, schoolId, 'ss_notices', 'local_id',
        nUpload,
        function (row) { return row.local_id; });
    });
  }
  function stepHolidays() {
    // v100: holidays upload like notices (SQL 38) — INSERT-only, the
    // fetch-filter inside sbUploadMissing skips rows the server has.
    return step('ss_holidays', function () {
      var hRows = (d.holidays || []).filter(function (h) { return !sbIsSeedRow('ss_holidays', h, d); }).map(function (h) { return sbMapHoliday(h, schoolId); });
      var hUpload = schoolRecreated
        ? freshRows('ss_holidays', hRows, function (row) { return row.local_id; })
        : hRows;
      return sbUploadMissing(token, schoolId, 'ss_holidays', 'local_id',
        hUpload,
        function (row) { return row.local_id; });
    });
  }
  function stepTimetable() {
    // tt: timetable rows upload like holidays (SQL 55) — INSERT-only,
    // the fetch-filter inside sbUploadMissing skips rows the server
    // has. Phase A: no id map needed.
    return step('ss_timetable', function () {
      var ttRows = (d.timetable || []).filter(function (r) { return !sbIsSeedRow('ss_timetable', r, d); }).map(function (r) { return sbMapTimetable(r, schoolId); });
      var ttUpload = schoolRecreated
        ? freshRows('ss_timetable', ttRows, function (row) { return row.local_id; })
        : ttRows;
      return sbUploadMissing(token, schoolId, 'ss_timetable', 'local_id',
        ttUpload,
        function (row) { return row.local_id; });
    });
  }
  function stepOnlineTests() {
    return step('ss_online_tests', function () {
      var rows = (d.onlineTests || []).map(function (r) { return sbMapOnlineTestRow(r, schoolId); });
      var upload = schoolRecreated ? freshRows('ss_online_tests', rows, function (row) { return row.local_id; }) : rows;
      return sbUploadMissing(token, schoolId, 'ss_online_tests', 'local_id', upload, function (row) { return row.local_id; });
    });
  }
  function stepTestSubmissions() {
    return step('ss_test_submissions', function () {
      var rows = (d.testSubmissions || []).map(function (r) { return sbMapTestSubmissionRow(r, schoolId); });
      var upload = schoolRecreated ? freshRows('ss_test_submissions', rows, function (row) { return row.local_id; }) : rows;
      return sbUploadMissing(token, schoolId, 'ss_test_submissions', 'local_id', upload, function (row) { return row.local_id; });
    });
  }
  function stepAuditLog() {
    return step('ss_audit_log', function () {
      var auRows = (d.auditLog || []).map(function (a) { return sbMapAudit(a, schoolId); });
      // v47: the bypass (see the note above step()).
      var auUpload = schoolRecreated
        ? freshRows('ss_audit_log', auRows, sbAuditKey)
        : auRows;
      return sbUploadMissing(token, schoolId, 'ss_audit_log', 'ts,actor,action,details,local_id',
        auUpload,
        sbAuditKey);
    });
  }
  function stepActivities() {
    return step('ss_activities', function () {
      var acRows = (d.activities || []).map(function (a) { return sbMapActivity(a, schoolId); });
      // v47: the bypass (see the note above step()).
      var acUpload = schoolRecreated
        ? freshRows('ss_activities', acRows, sbActivityKey)
        : acRows;
      return sbUploadMissing(token, schoolId, 'ss_activities', 'title,sub,local_id',
        acUpload,
        sbActivityKey);
    });
  }
  sbMigPromise = sbEnsureServerSchool(account, sbUid, token, d).then(function (id) {
    schoolId = id;
    schoolRecreated = !!prevServerSchoolId && prevServerSchoolId !== schoolId;
    if (!schoolId) throw new Error('no-school-id');
    return Promise.all([
      sbRest('GET', 'ss_students?select=id&school_id=eq.' + encodeURIComponent(schoolId) + '&limit=1', token),
      sbRest('GET', 'ss_schools?select=adm_counter,receipt_counter&id=eq.' + encodeURIComponent(schoolId), token)
    ]);
  }).then(function (res) {
    serverHasStudents = !!(res[0].ok && Array.isArray(res[0].data) && res[0].data.length);
    var row = (res[1].ok && Array.isArray(res[1].data) && res[1].data[0]) || null;
    if (row) {
      serverAdmCounter = row.adm_counter || 1;
      serverReceiptCounter = row.receipt_counter || 1;
    }
    // v52: the 12 table steps ran SEQUENTIALLY — each step waited for
    // the previous table's GET + POST before starting, so one upload
    // pass was ~12 sequential round-trips (plus ensure + precheck) and
    // one cycle was ~17 + 2E round-trips (E = outbox entries). At real
    // browser→Supabase latency that is 60–120s: the 90s+ "Syncing…"
    // stall (live v51). The steps split into two dependency phases —
    // Phase A needs no id map (fee structure, students, teachers,
    // exams, notices, audit log, activities) and Phase B needs the
    // maps Phase A fills (fee records, attendance, receipts, marks,
    // homework) — and each phase fires in one parallel batch, so the
    // pass is ~2 round-trips of tables instead of ~12. The school-row
    // PATCH stays last, after the tables. Per-table error handling is
    // unchanged: step() still records a failure per table and the
    // chain continues with the rest.
    return Promise.all([stepFeeStructure(), stepStudents(), stepTeachers(), stepStaff(), stepClasses(), stepExams(), stepNotices(), stepHolidays(), stepTimetable(), stepOnlineTests(), stepTestSubmissions(), stepAuditLog(), stepActivities()]);
  }).then(function () {
    return Promise.all([stepFeeRecords(), stepAttendance(), stepReceipts(), stepMarks(), stepHomework()]);
  }).then(function () {
    // School profile + counters, last in the chain so a failure here
    // can never block the table uploads. Two cases:
    // - Server school is EMPTY (no students yet — e.g. created by
    //   another device logging in first): push the full local profile
    //   and counters, so the next pull does not reset them (an admission
    //   counter reset to 1 would mint a duplicate admission number).
    // - Server school already holds real data: push ONLY the counters,
    //   and only upwards (max of local/server) — never clobber the
    //   populated server row's profile with this device's stale one.
    // Runs only when this device never synced the school row (no
    // ss_schools entry in the snapshot) and the local profile has a
    // name — a fresh device with an empty profile must never blank the
    // server row's name.
    if ((!snap.ss_schools || snap.ss_schools.school === undefined) && d.profile && d.profile.name && !sbIsSeedProfile(d)) {
      var payload = serverHasStudents
        ? { adm_counter: Math.max(d.admCounter || 1, serverAdmCounter), receipt_counter: Math.max(d.receiptCounter || 1, serverReceiptCounter) }
        : sbSyncSchoolPayload(d);
      return step('ss_schools', function () {
        return sbRest('PATCH', 'ss_schools?id=eq.' + encodeURIComponent(schoolId), token, payload, 'return=minimal').then(function (r) {
          if (!r.ok) throw new Error('patch-school');
        });
      });
    }
  }).then(function () {
    sbMigPromise = null;
    // v39: the pass reports the first table that failed, by name, so
    // the cycle (and the status line) can say exactly what broke
    // instead of a bare "Backup failed".
    if (uploadErrors.length) return { done: false, reason: 'upload-failed', detail: uploadErrors[0].table + ': ' + uploadErrors[0].error, schoolId: schoolId };
    return { done: true, reason: 'ok', schoolId: schoolId };
  }).catch(function (err) {
    sbMigPromise = null;
    return { done: false, reason: 'error', detail: (err && err.message) || 'error' };
  });
  return sbMigPromise;
}
function sbMaybeMigrate(account, sbUid, token, force) {
  // One-time full migration (v27): the upload pass plus a read-back
  // count verification; only then is the account marked migrated. Used
  // by the Back Up Now button (forced) and by the cycle's
  // needs-migration fallback. The everyday path is the cycle's upload
  // pass (sbSyncUploadMissing), which runs without the flag or the
  // verification gate.
  if (sbMigPromise) return sbMigPromise;
  if (!account || account.role !== 'school') return Promise.resolve({ done: false, reason: 'not-school' });
  if (!force && sbLoadMig(sbUid)) return Promise.resolve({ done: true, reason: 'already' });
  if (!sbIsOnline()) { sbSetStatus('offline'); return Promise.resolve({ done: false, reason: 'offline' }); }
  sbSetStatus('uploading');
  var d = db; // the account's DB is loaded by loginAs before this runs
  // v45: verify against the REAL rows only — the seed never uploads,
  // so requiring it on the server would fail the migration forever.
  var counts = sbLocalCountsReal(d);
  return sbSyncUploadMissing(account, sbUid, token).then(function (up) {
    if (!up.done) {
      sbSetStatus('failed', up.detail || '');
      return { done: false, reason: up.reason || 'error', detail: up.detail || '' };
    }
    return sbVerifyCounts(token, up.schoolId, counts).then(function (v) {
      sbMigPromise = null;
      if (!v.ok) {
        sbSetStatus('failed', v.detail);
        return { done: false, reason: 'verify', detail: v.detail };
      }
      sbSaveMig(sbUid, { at: new Date().toISOString(), schoolId: up.schoolId, counts: counts });
      sbSetStatus('synced');
      return { done: true, reason: 'ok', schoolId: up.schoolId, counts: counts };
    });
  }).catch(function (err) {
    sbMigPromise = null;
    sbSetStatus('failed', (err && err.message) || 'error');
    return { done: false, reason: 'error', detail: (err && err.message) || 'error' };
  });
}
function sbRetryMigration(btn) {
  if (!state.user || state.user.role !== 'school') { toast(t('sbStatusNotSchool')); return; }
  if (!state.sb || !state.sb.uid) { toast(t('sbStatusPending')); return; }
  var restoreBtn = setBtnLoading(btn, '⏳ ' + t('sbBackupNow')); // L-18 loading state
  toast(t('sbStatusUploading'));
  sbGetValidToken().then(function (tok) {
    if (!tok) { sbSetStatus(sbSessionExpired ? 'session-expired' : 'offline'); toast(t(sbSessionExpired ? 'sbStatusSessionExpired' : 'sbStatusOffline')); renderApp(); return; }
    return sbMaybeMigrate(state.user, state.sb.uid, tok, true).then(function (r) {
      if (!r.done) { toast(t('sbBackupFailed')); renderApp(); return; }
      // v44: the migration only covers the upload pass — it never
      // flushes the outbox, so a queued entry could still be failing
      // (live: the students 409) while this toast claimed success.
      // "Backup complete." only when the outbox is actually empty
      // after a serialized flush; anything else says it did not finish.
      return sbSyncFlushNow().then(function (fl) {
        var left = sbOutboxLoad(state.sb.uid).length;
        toast(fl && fl.done && !left ? t('sbBackupDone') : t('sbBackupFailed'));
        renderApp();
      });
    });
  }).catch(function () { toast(t('sbBackupFailed')); }).then(restoreBtn, restoreBtn);
}
// v30: second-device download — the inverse of sbMaybeMigrate. A school
// signing in on a new phone has its data on the server but an empty local
// workspace; this pulls it down. SAFETY FIRST: the local store is filled
// ONLY when it is completely empty (no students AND no fee records AND no
// teachers). If ANY local data exists the download is skipped entirely —
// upload wins, local data is never overwritten and never deleted.
// Download never blocks login (fire-and-forget, like migration) and never
// sets the migration flag, so new local rows still upload later via
// "Back Up Now". Also fetches the school row itself (profile, fee extras,
// counters) and the fee structure, which the content tables do not carry.
function sbRowToStudent(row) {
  // v121: a downloaded student carries the same admission default as a
  // locally-admitted one (saveStudent mints att: 100). Without it the
  // no-record fallback reads 0% (live v120: Test Kumar showed 0% with
  // no marks, although a locally-admitted student reads 100%).
  return { id: row.local_id || ('srv-' + row.id), name: row.name || '', cls: row.cls || '', roll: row.roll || 0, att: 100,
    enr: row.enr || '', guardian: row.guardian || '', phone: row.phone || '', mobile2: row.mobile2 || '',
    parentEmail: row.parent_email || '', fatherName: row.father_name || '', motherName: row.mother_name || '',
    occupation: row.occupation || '', dob: row.dob || '',
    gender: (row.gender === 'Boy' || row.gender === 'Girl') ? row.gender : '',
    bloodGroup: row.blood_group || '', category: row.category || '', address: row.address || '',
    state: row.state || '', district: row.district || '', pin: row.pin || '',
    previousSchool: row.previous_school || '', previousClass: row.previous_class || '',
    admissionNo: row.admission_no || '', admissionDate: row.admission_date || '',
    session: row.session || '', status: row.status || 'Active', result: (row.result === undefined || row.result === null) ? null : row.result,
    parentPin: undefined, // Phase 1 (H-3): a server PIN is NEVER stored as plaintext locally. A missing PIN leaves the field unset (v55: never null — a null used to land here and migrateV12 only refilled `undefined`, the live V21/2108 loss, v54).
    parentPinHash: (!row.parent_pin ? undefined : ((String(row.parent_pin).indexOf('s256$') === 0 || String(row.parent_pin).indexOf('bcrypt$') === 0) ? String(row.parent_pin) : hashPin(row.parent_pin))), // Phase 1 (H-3): a hash arrives as-is; a legacy PLAINTEXT server PIN is hashed immediately on pull (hashPin is sync, so this is safe in the pull path). The hash uploads on the next sync and heals the server row; until then one pull may re-hash with a fresh salt, exactly like the old migrateV54 flow. Dropping the value instead would have locked those students out until an admin reset each PIN.
    photo: row.photo_url || row.photo_data_url || null, photoUrl: row.photo_url || null, // Phase 3/7 F3: Storage URL preferred over heavy data URL; data URL stays as offline fallback
    documents: row.documents || { birthCert: false, tc: false, tcNumber: '', other: '' },
    aadhaar: aadhaarLast4(row.aadhaar) }; // v36: a full number from an old server row is reduced on pull too
}
function sbRowToFeeRecord(row, stuMap) {
  return { id: row.local_id || ('srv-' + row.id), studentId: stuMap[row.student_id] || '',
    student: row.student_name || '', cls: row.cls || '', month: row.month || '', type: row.fee_type || 'Tuition',
    amount: row.amount || 0, status: row.status || 'Pending', date: row.record_date || '' };
}
// v31: apply a full set of server rows onto a local DB (server wins).
// Shared by the v30 empty-store download and the v31 server-first pull.
// Replaces every synced list wholesale — callers must have passed the
// safety guards first (empty store, or the pull guard + outbox). Returns
// the server->local id maps (students, exams) so callers can rebuild the
// local->server map. Admission requests are included here: the download
// never fetched them (its table list lacks the table), so the guard keeps
// the local list when the server sends none.
function sbRowToAdmissionRequest(row, stuMap) {
  return { id: row.local_id || ('srv-' + row.id), name: row.name || '', dob: row.dob || '',
    gender: row.gender || '', classApply: row.class_apply || '', guardianName: row.guardian_name || '',
    phone: row.phone || '', previousSchool: row.previous_school || '', status: row.status || 'Pending',
    reason: row.reason || '', submitted: row.submitted || '', studentId: stuMap[row.student_id] || '' };
}
function sbMapAdmissionRequest(r, schoolId, stuMap) {
  return { school_id: schoolId, local_id: r.id, name: r.name || '', dob: sbNullIfEmpty(r.dob),
    gender: r.gender || '', class_apply: r.classApply || '', guardian_name: r.guardianName || '',
    phone: r.phone || '', previous_school: r.previousSchool || '', status: r.status || 'Pending',
    reason: r.reason || '', submitted: r.submitted || todayIST(), student_id: stuMap[r.studentId] || null };
}
function sbApplyServerRows(d, schoolRow, byTable, account, sid) {
  // School row first: profile, fee extras, counters.
  // Phase 3 (v79) + Phase 5 (v113): keep an un-synced local profile.
  // Content tables keep un-synced rows via the v33/v46 merge below;
  // the profile had no such keep, so a pull between a settings save
  // and the flush wiped the new value — live v78: a school logo saved
  // at 12:38 UTC was wiped by the pull, the next diff re-queued the
  // school row with an empty logo (sbOutboxAdd replaces the older
  // entry for the same row), and the flush sent both logo fields as
  // null, so the logo was lost on the server although its Storage
  // object had uploaded fine. v79 kept only the logo; v113 keeps the
  // whole profile (name/city/principal/phone/email/session/address/
  // logo/logoUrl + feeExtras) under the same gate — a pending
  // ss_schools upsert proves the edit has not reached the server yet.
  // With no pending upsert the download/pull server-wins behaviour
  // (v30/v31) is unchanged, and the counters always come from the
  // server row (server-minted). When the profile is kept, the flush
  // sends it and the next pull then reflects it.
  // v113: the keep gate is a pending ss_schools upsert AND a snapshot
  // entry for the school row. The upsert alone is not proof of an
  // edit: on a first sync the catch-up diff queues the local default
  // profile (account name, fees 0) as an upsert, and keeping it would
  // wipe the server's real fees — the v30 download regression (the
  // local profile was kept, admission fee stayed 0 instead of 100).
  // The snapshot entry proves this device has synced the profile
  // before, so a pending upsert after that is a genuine edit since
  // the last sync. A name-only edit is kept too (no logo precondition,
  // unlike v79). When the gate is open the whole local profile
  // survives the pull; the counters still come from the server row.
  var keepProfile113 = false;
  try {
    var uid113 = (account && account.sbUid) || (typeof state !== 'undefined' && state.sb && state.sb.uid) || '';
    var snap113 = (account && account.uid) ? sbSnapLoad(account.uid) : {};
    var hasSnap113 = !!(snap113 && snap113.ss_schools && snap113.ss_schools.school !== undefined);
    if (uid113 && hasSnap113) {
      var ob113 = sbOutboxLoad(uid113) || [];
      for (var i113 = 0; i113 < ob113.length; i113++) {
        if (ob113[i113] && ob113[i113].table === 'ss_schools' && ob113[i113].op === 'upsert') { keepProfile113 = true; break; }
      }
    }
  } catch (e113) {}
  if (schoolRow) {
    if (!keepProfile113 || !d.profile) {
      d.profile = { name: schoolRow.name || (d.profile && d.profile.name) || '', city: schoolRow.city || '', principal: schoolRow.principal || '', phone: schoolRow.phone || '', email: schoolRow.email || '', session: schoolRow.session || '2025–26', address: schoolRow.address || '' };
      if (schoolRow.logo_url || schoolRow.logo_data_url) d.profile.logo = schoolRow.logo_url || schoolRow.logo_data_url;
      d.profile.logoUrl = schoolRow.logo_url || null; // Phase 3 (v78)
      d.feeExtras = { admissionFee: schoolRow.admission_fee || 0, cautionMoney: schoolRow.caution_money || 0, annualCharges: schoolRow.annual_charges || 0, transportFee: schoolRow.transport_fee || 0 };
    }
    if (schoolRow.school_code && d.profile) d.profile.schoolCode = schoolRow.school_code; // v166: unique private school code
    // v148 (bug 5): a renamed demo seed carries the seed's contact
    // email (info@stxavierpatna.edu.in) even though the school is now
    // a live school under its own login — the live Settings page
    // showed exactly that stale address for Test Sunrise School. The
    // account's own login email is the school's real address: adopt it
    // here, so the next queue-diff pushes the correction to the server
    // too. Runs whether or not keepProfile113 held the local profile
    // — it only fires while the seed email is still there, so a
    // deliberate email change is never overwritten.
    var seedEmailFixed148 = false;
    if (account && account.email && d.profile && sbIsRenamedSeedProfile(d.profile)) { d.profile.email = account.email; seedEmailFixed148 = true; }
    d.admCounter = schoolRow.adm_counter || 1;
    d.receiptCounter = schoolRow.receipt_counter || 1;
    if (account) sbSaveServerSchool(account.uid, sid);
  }
  // Fee structure is merged below (after the snapshot helpers) — a
  // locally-added row that has not uploaded yet must survive the pull
  // (v34, P1-1); the old wholesale replacement wiped it.
  // v33: MERGE, never replace wholesale. A local row that has NOT
  // reached the server yet — not on the server AND not in the last
  // synced snapshot — is KEPT, and the caller keeps it out of the
  // snapshot so the next cycle still uploads it. A failed upload must
  // never delete local data (9 Nov 2026, VM School: a colliding laptop
  // student was wiped by a server-wins pull and existed nowhere).
  // A row that IS in the snapshot but absent on the server was deleted
  // elsewhere and still drops. Receipts carry no local_id on the
  // server, so a receipt is "the same" only when its number AND its
  // content (student, total, date, month) match; same number with
  // different content is a collision and is kept for the repair pass.
  var snap = (account && account.uid) ? sbSnapLoad(account.uid) : {};
  function snapHas(table, key) { return !!(snap[table] && snap[table][key] !== undefined); }
  var kept = {};
  function keep(table, key) { if (!kept[table]) kept[table] = {}; kept[table][key] = true; }
  // v148 (bug 5, follow-up): the snapshot refresh hashes the CURRENT
  // local db, so a corrected email would be snapshotted as already
  // synced and the next diff would see no change — the server would
  // keep the stale seed email forever (QA run 2 caught this: the local
  // email healed but the server row never did). Keep the school row
  // out of the snapshot (the v33 mechanism): the pull's saveDB then
  // re-queues it and the cycle's flush PATCHes the correction up.
  if (seedEmailFixed148) keep('ss_schools', 'school');
  // v45: snapshot the seed student/exam ids BEFORE the merges below
  // drop the seed rows — the dependent merges (fee records, attendance,
  // marks, receipts) prove a row is seed by its student/exam, and that
  // proof vanishes once the student/exam row is gone (the live v44
  // flood: the first pull dropped the 40 students but kept their seed
  // attendance/marks, which then looked real and blocked every later
  // cycle at the migration guard). The sets are built from the full
  // local DB at merge start, so they are exact; a real student's row
  // is always present here.
  var seedStudentIds = {};
  (d.students || []).forEach(function (s) { if (sbIsSeedStudentId(s.id, d)) seedStudentIds[s.id] = true; });
  var seedExamIds = {};
  (d.exams || []).forEach(function (e) { if (sbIsSeedExamId(e.id, d)) seedExamIds[e.id] = true; });
  // v46: pending outbox upserts, keyed by the SUPABASE uid — the
  // outbox is stored per Supabase uid (see SB_OUTBOX_KEY), not per
  // local account uid, so the merge must load it with the session
  // uid (the account's sbUid, falling back to the live session).
  // A row with a pending upsert is proof its upload is still
  // unconfirmed, so the merge must not drop it on snapshot grounds
  // alone (the v39 receipts trap: a stale snapshot entry marked a row
  // synced although it never landed, and the next pull wiped the
  // local row). A row deleted elsewhere has no pending upsert, so it
  // still drops. Shared by mergeById (fee records) and the receipts
  // keep-loop below — the v39 receipts load read the local account
  // uid and so always saw an empty outbox; the keep never fired.
  // v47 extends the same keep to attendance and marks, whose merges
  // used to drop a queued row on snapshot grounds with no outbox
  // check at all.
  var outboxUpsert46 = { feeRecords: {}, receipts: {}, attendance: {}, marks: {}, students: {}, exams: {}, teachers: {}, staff: {}, classes: {}, notices: {} }; // v127: notices join the merge-keep — a locally edited notice must survive the pull like a fee record does
  try {
    var uid46 = (account && account.sbUid) || (typeof state !== 'undefined' && state.sb && state.sb.uid) || '';
    if (uid46) {
      (sbOutboxLoad(uid46) || []).forEach(function (e) {
        if (e && e.op === 'upsert' && e.key) {
          if (e.table === 'ss_fee_records') outboxUpsert46.feeRecords[e.key] = true;
          if (e.table === 'ss_receipts') outboxUpsert46.receipts[e.key] = true;
          if (e.table === 'ss_attendance') outboxUpsert46.attendance[e.key] = true;
          if (e.table === 'ss_marks') outboxUpsert46.marks[e.key] = true;
          if (e.table === 'ss_students') outboxUpsert46.students[e.key] = true;
          if (e.table === 'ss_exams') outboxUpsert46.exams[e.key] = true;
          if (e.table === 'ss_teachers') outboxUpsert46.teachers[e.key] = true;
          if (e.table === 'ss_staff') outboxUpsert46.staff[e.key] = true;
          if (e.table === 'ss_classes') outboxUpsert46.classes[e.key] = true;
          if (e.table === 'ss_notices') outboxUpsert46.notices[e.key] = true;
        }
      });
    }
  } catch (e46) {}
  // v102: pending outbox DELETEs, same uid rule as the upserts above.
  // A row the user deleted on THIS device (delete op queued, flush not
  // run yet) must NOT be pulled back by the cycle's pull — the pull runs
  // BEFORE the flush, so without this the server row is restored locally
  // and the post-flush pull then keeps it as local-only and re-uploads
  // it: a delete can never stick (the pull-before-flush resurrection,
  // reproduced in the harness as v101c). Live 12 Nov the delete op
  // never even queued (Pending uploads stayed 0) — a separate fault
  // the v103 diagnostics below are built to expose — but this skip is
  // still required: once the op IS queued, the pull must not undo it.
  // the same key the diff/flush use (local id for mergeById tables,
  // cls|type for fee structure, date|cls|studentId for attendance,
  // examId|studentId for marks).
  var outboxDelete102 = {};
  try {
    var uid102 = (account && account.sbUid) || (typeof state !== 'undefined' && state.sb && state.sb.uid) || '';
    if (uid102) {
      (sbOutboxLoad(uid102) || []).forEach(function (e) {
        if (e && e.op === 'delete' && e.table && e.key) {
          if (!outboxDelete102[e.table]) outboxDelete102[e.table] = {};
          outboxDelete102[e.table][e.key] = true;
        }
      });
    }
  } catch (e102) {}
  // v105: delete tombstones, same uid rule as outboxDelete102. A local
  // row whose delete already PUSHED (the entry left the outbox) must
  // drop here, not be kept as local-only — the other tab's stale copy
  // is exactly that row, and keeping it lets its next cycle re-upload
  // it (live 12 Nov: the holiday came back with a new server uuid).
  var tomb105 = {};
  try {
    var uid105 = (account && account.sbUid) || (typeof state !== 'undefined' && state.sb && state.sb.uid) || '';
    if (uid105) tomb105 = sbTombPrune(sbTombLoad(uid105));
  } catch (e105) {}
  function tombRequeue106(table, key) {
    // v106: a server row whose delete is tombstoned is a zombie — a stale
    // tab re-created it after the delete pushed (live 12 Nov: the v104
    // tab re-POSTed the holiday at 12:58:28 IST, minutes after the v105
    // tab's flush deleted it). Skipping it is not enough: the row would
    // sit on the server until the tombstone expires and then come back.
    // Re-queue its delete, so this cycle's flush removes it from the
    // server. Idempotent: the outbox holds one entry per (table,key).
    if (!uid105 || !table || !key) return;
    sbOutboxAdd(uid105, { table: table, key: key, op: 'delete', at: new Date().toISOString() });
  }
  function mergeIsSeedRow(table, row) {
    if (table === 'ss_fee_records' || table === 'ss_receipts') return !!seedStudentIds[row.studentId];
    if (table === 'ss_marks') return !!(seedExamIds[row.examId] || seedStudentIds[row.studentId]);
    return sbIsSeedRow(table, row, d);
  }
  function mergeById(table, localArr, serverRows, mapFn) {
    // v47: the server can hold two rows for one local id (live: the v46
    // verification POSTed each of the 3 fee records twice — 6 server
    // rows, 3 local ids). The mirror keeps ONE row per id: the first
    // server row wins, the later duplicate is dropped. Without this
    // the pull doubles the local list (and the Fee Collected total).
    var serverList = [];
    var onServer = {};
    (serverRows || []).forEach(function (row) {
      var r = mapFn(row);
      if (r.id && outboxDelete102[table] && outboxDelete102[table][r.id]) return; // v102: pending delete wins — do not pull the row back
      if (r.id && tomb105[table] && tomb105[table][r.id]) { var upMap131 = { ss_fee_records: outboxUpsert46.feeRecords, ss_receipts: outboxUpsert46.receipts, ss_students: outboxUpsert46.students, ss_exams: outboxUpsert46.exams, ss_teachers: outboxUpsert46.teachers, ss_staff: outboxUpsert46.staff, ss_classes: outboxUpsert46.classes, ss_notices: outboxUpsert46.notices }[table]; var localHas131 = (localArr || []).some(function (lr) { return lr && lr.id === r.id; }) || !!(upMap131 && upMap131[r.id]); if (localHas131) { sbTombRemove(uid105, table, r.id); if (tomb105[table]) delete tomb105[table][r.id]; } else { tombRequeue106(table, r.id); return; } } // v106: a tombstoned server row is a zombie — skip it and re-queue its delete; v131: unless THIS device still has the row locally (or a pending upsert for it) — a deliberate re-creation by this device, not a zombie — then clear the tombstone and keep the row. A timestamp alone cannot tell them apart (a stale tab's re-POST is also created after the tombstone), so local presence is the signal, not created_at.
      if (r.id && onServer[r.id]) return;
      if (r.id) onServer[r.id] = true;
      serverList.push(r);
    });
    var merged = serverList.slice();
    (localArr || []).forEach(function (r) {
      if (!r.id || onServer[r.id]) return;
      if (tomb105[table] && tomb105[table][r.id]) return; // v105: deleted (tombstoned) — drop, never keep as local-only
      if (snapHas(table, r.id)) {
        // v46: a fee record whose upload is still unconfirmed (a
        // pending outbox upsert) is KEPT, never dropped on snapshot
        // grounds — the snapshot entry is stale, not proof of a delete
        // elsewhere. v132: a Collected fee record is kept the same way
        // even with no pending upsert — a Collected record is the
        // payment's evidence and is never legitimately deleted (the UI
        // only deletes PENDING records), so a missing server row for it
        // is an unconfirmed upload or a stale delete elsewhere, never a
        // deliberate delete; a PENDING fee still drops here.
        if ((table === 'ss_fee_records' && outboxUpsert46.feeRecords[r.id]) || (table === 'ss_notices' && outboxUpsert46.notices[r.id]) || (table === 'ss_fee_records' && r.status === 'Collected')) { merged.push(r); keep(table, r.id); } // v127: a notice with a pending upsert is kept like a fee record — the pull must not overwrite the edit the flush is about to push; v132: a Collected fee record is never dropped on snapshot grounds — it is the payment's evidence, and the snapshot only proves this device pushed it once, not that the server still has it (a stale delete elsewhere leaves exactly this state); keep() excludes it from the snapshot refresh, so the next diff re-queues its upsert and the flush re-POSTs it
        return;
      }
      // v45: a local demo-seed row the server no longer has is dropped,
      // never kept — it was never the account's data, so dropping it
      // cannot lose anything the account created (the 9 Nov never-lose
      // rule protects user rows only; a real local-only row is still
      // kept exactly as before). This is what returns a flooded device
      // to 1 student after the server cleanup runs.
      if (mergeIsSeedRow(table, r)) return;
      merged.push(r);
      keep(table, r.id);
    });
    return merged;
  }
  // Fee structure merge (v34, P1-1): the server's rows win for a
  // class/type it has, but a locally-added row that has not uploaded yet
  // (not on the server AND not in the snapshot) is kept. A row that IS
  // in the snapshot but absent on the server was deleted elsewhere and
  // still drops. When the server has no structure at all, the local
  // defaults stay.
  if ((byTable.ss_fee_structure || []).length) {
    var srvFs = byTable.ss_fee_structure.map(function (row) { return { cls: row.cls || '', type: row.fee_type || 'Tuition', amount: row.amount || 0 }; }).filter(function (f) { var k = (f.cls || '') + '|' + (f.type || 'Tuition'); if (outboxDelete102.ss_fee_structure && outboxDelete102.ss_fee_structure[k]) return false; if (tomb105.ss_fee_structure && tomb105.ss_fee_structure[k]) { tombRequeue106('ss_fee_structure', k); return false; } return true; }); // v102: pending delete wins — do not pull the row back; v106: a tombstoned row is a zombie — skip it and re-queue its delete
    var srvFsKeys = {};
    srvFs.forEach(function (f) { srvFsKeys[(f.cls || '') + '|' + (f.type || 'Tuition')] = true; });
    var mergedFs = srvFs.slice();
    (d.feeStructure || []).forEach(function (f) {
      var k = (f.cls || '') + '|' + (f.type || 'Tuition');
      if (srvFsKeys[k] || snapHas('ss_fee_structure', k)) return;
      if (tomb105.ss_fee_structure && tomb105.ss_fee_structure[k]) return; // v105: deleted (tombstoned)
      mergedFs.push(f);
      keep('ss_fee_structure', k);
    });
    d.feeStructure = mergedFs;
  }
  // Students first: everything else maps through their server ids.
  var stuMap = {}, examMap = {};
  var oldStudents = d.students || [];
  d.students = mergeById('ss_students', oldStudents, byTable.ss_students || [], function (row) { var s = sbRowToStudent(row); stuMap[row.id] = s.id; return s; });
  // v56: a student with a pending outbox upsert keeps its LOCAL row through the pull —
  // the server row is the pre-change version, and letting it win wipes the unconfirmed
  // local change. Live v55: the admin re-set the PIN to 2108 (queued), the pull replaced
  // the local hash(2108) with the server's stale hash(0000), the flush pushed 2108, and
  // the pass-1 tail re-diff then re-queued the stale local row (0000) and pass 2
  // re-uploaded it — undoing the push in the same flush, so the login kept failing.
  // Same class as the v46/v47 keeps for fee records, receipts, attendance and marks;
  // students were the one table without it. A row deleted elsewhere has no pending
  // upsert, so it still drops; a seed row never carries a pending upsert (the diff
  // never queues it) and is excluded here too. The kept row stays out of the snapshot
  // (via keep()) until the flush confirms it, exactly like the other keeps.
  (function () {
    var oldById56 = {};
    oldStudents.forEach(function (s) { oldById56[s.id] = s; });
    d.students = d.students.map(function (s) {
      var old = oldById56[s.id];
      if (old && outboxUpsert46.students[s.id] && !sbIsSeedRow('ss_students', old, d)) {
        keep('ss_students', s.id);
        return old;
      }
      return s;
    });
  })();
  // v55: merge-keep for the student PIN — a server row carrying no PIN
  // must never wipe the local PIN/hash. The pull replaces the row
  // wholesale (server wins), so when the server has no parent_pin,
  // restore the local PIN fields from the pre-merge row (same class as
  // the v47 merge-keeps). A cleared PIN (parentPin === '') stays
  // cleared; a stripped record (null/undefined, no hash) is left for
  // the v55 repair — the live V21/2108 loss was exactly this: the pull
  // overwrote the local PIN with the server's null on every cycle.
  (function () {
    var srvPinById = {};
    (byTable.ss_students || []).forEach(function (row) { if (row.parent_pin) srvPinById[row.local_id || ('srv-' + row.id)] = true; });
    var oldById = {};
    oldStudents.forEach(function (s) { oldById[s.id] = s; });
    d.students.forEach(function (s) {
      if (srvPinById[s.id]) return; // the server carries a PIN — server wins
      var old = oldById[s.id];
      if (!old) return;
      if (old.parentPinHash) s.parentPinHash = old.parentPinHash;
      else if (old.parentPin === '') s.parentPin = '';
      else if (typeof old.parentPin === 'string' && old.parentPin) s.parentPinHash = hashPin(old.parentPin); // Phase 1 (H-3): a legacy plaintext PIN is hashed, never kept as plaintext (loadDB normally hashes it before the sync runs, so this is a backstop, not the main path)
    });
  })();
  // v81 (Phase 3): photo heal — a local student with NO photo takes the
  // server's photo when the server has one. A missing local photo is
  // never a deliberate delete (a delete queues an upsert that clears
  // the server fields too), so a server photo here means the local row
  // is stale — a pull that ran before the photo uploaded, or a v56 keep
  // that returned the pre-photo local row. This only FILLS a missing
  // photo; it never overwrites a local photo.
  (function () {
    var srvPhotoById = {};
    (byTable.ss_students || []).forEach(function (row) {
      var id = row.local_id || ('srv-' + row.id);
      var ph = row.photo_url || row.photo_data_url || null;
      if (ph) srvPhotoById[id] = { photo: ph, photoUrl: row.photo_url || null };
    });
    d.students.forEach(function (s) {
      if (s.photo) return;
      var p = srvPhotoById[s.id];
      if (!p) return;
      s.photo = p.photo;
      if (p.photoUrl) s.photoUrl = p.photoUrl;
    });
  })();
  sbRefreshSignedPhotos(); // v137: re-mint signed URLs for any photos this pull filled
  var oldTeachers = d.teachers || [];
  d.teachers = mergeById('ss_teachers', d.teachers || [], byTable.ss_teachers || [], function (row) { return { id: row.local_id || ('srv-' + row.id), name: row.name || '', subject: row.subject || '', cls: row.cls || '', classes: Array.isArray(row.classes) ? row.classes.slice() : [], deleted: !!row.deleted }; });
  // v117 (Module 4): merge-keep for a removed teacher — a local removal
  // with a pending upsert must survive the pull (the server still says
  // deleted=false until the flush lands), exactly like the student
  // (v56) and exam (v58) keeps. A removal made elsewhere has no
  // pending upsert, so it still applies from the server row.
  (function () {
    var oldById117 = {};
    oldTeachers.forEach(function (t) { oldById117[t.id] = t; });
    d.teachers = d.teachers.map(function (t) {
      var old = oldById117[t.id];
      if (old && outboxUpsert46.teachers[t.id] && !sbIsSeedRow('ss_teachers', old, d)) {
        keep('ss_teachers', t.id);
        return old;
      }
      return t;
    });
  })();
  // v90 (Phase 4): the staff list mirrors the server. The pull never
  // carries a password hash (the accounts store is the source of truth)
  // and never overwrites a local-only staff row that has not uploaded
  // yet — mergeById keeps un-synced rows, like it does for teachers.
  var oldStaff = d.staff || [];
  d.staff = mergeById('ss_staff', d.staff || [], byTable.ss_staff || [], function (row) { return { id: row.local_id || ('srv-' + row.id), name: row.name || '', role: row.role || 'staff', classes: Array.isArray(row.classes) ? row.classes.slice() : [], deleted: !!row.deleted }; });
  // v117 (Module 4): merge-keep for removed staff — same as teachers above.
  (function () {
    var oldById117s = {};
    oldStaff.forEach(function (st) { oldById117s[st.id] = st; });
    d.staff = d.staff.map(function (st) {
      var old = oldById117s[st.id];
      if (old && outboxUpsert46.staff[st.id] && !sbIsSeedRow('ss_staff', old, d)) {
        keep('ss_staff', st.id);
        return old;
      }
      return st;
    });
  })();
  // v119 (Phase 5, Module 5): the class list mirrors the server. The
  // pull never overwrites a local-only class that has not uploaded
  // yet — mergeById keeps un-synced rows, like it does for teachers.
  var oldClasses = d.classes || [];
  d.classes = mergeById('ss_classes', d.classes || [], byTable.ss_classes || [], function (row) { return { id: row.local_id || row.cls || '', cls: row.cls || row.local_id || '', subjects: Array.isArray(row.subjects) ? row.subjects.slice() : [] }; });
  // v119: merge-keep for a class with a pending upsert — same as teachers (v117).
  (function () {
    var oldById119 = {};
    oldClasses.forEach(function (c) { oldById119[c.cls] = c; });
    d.classes = d.classes.map(function (c) {
      var old = oldById119[c.cls];
      if (old && outboxUpsert46.classes[c.cls] && !sbIsSeedRow('ss_classes', old, d)) {
        keep('ss_classes', c.cls);
        return old;
      }
      return c;
    });
  })();
  var oldExams = d.exams || [];
  d.exams = mergeById('ss_exams', d.exams || [], byTable.ss_exams || [], function (row) { var e = { id: row.local_id || ('srv-' + row.id), name: row.name || '', cls: row.cls || '', subject: row.subject || '', date: row.exam_date || '', total: row.total || 100, deleted: !!row.deleted }; examMap[row.id] = e.id; return e; });
  // v67 (SQL 20): the server row now carries the deleted flag, so the
  // pull above reads it — a delete from another device applies, and a
  // restore from another device applies too. The old B6 unconditional
  // keep (which forced the local flag back on every cycle) is GONE:
  // it would have blocked exactly that restore. The only local
  // override left is the v58 pending-upsert keep below — a delete or
  // restore queued on THIS device but not yet flushed still holds its
  // local flag through a pull, keyed on the outbox entry.
  // v58: a pending exam upsert keeps its LOCAL row through the pull —
  // the same class as the v56 students keep. Live v57 (10 Nov 2026):
  // the admin edited an exam name, the pull replaced the local edit
  // with the server's stale row before the flush could PATCH it, the
  // flush pushed the edit, and the pass-1 tail re-diff re-queued the
  // stale local row and pass 2 re-uploaded it — undoing the push in
  // the same flush, so the edit reverted on reload. A soft-deleted
  // exam queued the same way (see sbQueueExamChange58) keeps its
  // deleted flag through the pull as well. A row deleted elsewhere
  // has no pending upsert, so it still drops; a seed row never
  // carries a pending upsert (the diff never queues it) and is
  // excluded here too. The kept row stays out of the snapshot (via
  // keep()) until the flush confirms it, exactly like the students
  // keep in v56.
  (function () {
    var oldById58 = {};
    oldExams.forEach(function (e) { oldById58[e.id] = e; });
    d.exams = d.exams.map(function (e) {
      var old = oldById58[e.id];
      if (old && outboxUpsert46.exams[e.id] && !sbIsSeedRow('ss_exams', old, d)) {
        keep('ss_exams', e.id);
        return old;
      }
      return e;
    });
  })();
  d.feeRecords = mergeById('ss_fee_records', d.feeRecords || [], byTable.ss_fee_records || [], function (row) { return sbRowToFeeRecord(row, stuMap); });
  // Attendance: server rows fold back into the 'date|cls' map, then
  // local attendance that has NOT uploaded yet is kept — for ANY
  // student, not just kept students (v34, P1-1: an offline mark for an
  // already-synced student was wiped because the old code kept only
  // marks of kept students). A mark that IS in the snapshot but absent
  // on the server was deleted elsewhere and still drops.
  var oldAtt = d.attendance || {};
  d.attendance = {};
  (byTable.ss_attendance || []).forEach(function (row) {
    var localId = stuMap[row.student_id];
    if (!localId) return;
    if (outboxDelete102.ss_attendance && outboxDelete102.ss_attendance[(row.att_date || '') + '|' + (row.cls || '') + '|' + localId]) return; // v102: pending delete wins — do not pull the mark back
    if (tomb105.ss_attendance && tomb105.ss_attendance[(row.att_date || '') + '|' + (row.cls || '') + '|' + localId]) { var attKey131 = (row.att_date || '') + '|' + (row.cls || '') + '|' + localId; var attSlot131 = (row.att_date || '') + '|' + (row.cls || ''); var attLocal131 = !!(oldAtt[attSlot131] && oldAtt[attSlot131][localId] !== undefined) || !!outboxUpsert46.attendance[attKey131]; if (attLocal131) { sbTombRemove(uid105, 'ss_attendance', attKey131); delete tomb105.ss_attendance[attKey131]; } else { tombRequeue106('ss_attendance', attKey131); return; } } // v106: tombstoned — zombie, skip + re-queue its delete; v131: unless THIS device still has the mark locally (or a pending upsert for it) — a deliberate re-mark by this device — then clear the tombstone and keep the mark
    var key = (row.att_date || '') + '|' + (row.cls || '');
    if (!d.attendance[key]) d.attendance[key] = {};
    d.attendance[key][localId] = row.status || 'Present';
  });
  Object.keys(oldAtt).forEach(function (key) {
    var recs = oldAtt[key] || {};
    Object.keys(recs).forEach(function (sid) {
      var parts = key.split('|');
      var snapKey = parts[0] + '|' + parts[1] + '|' + sid;
      // v47: a mark whose upload is still unconfirmed (a pending
      // outbox upsert) is KEPT, never dropped on snapshot grounds —
      // the v46 fee-records keep, extended to attendance.
      if (snapHas('ss_attendance', snapKey)) {
        if (outboxUpsert46.attendance[snapKey]) {
          if (!d.attendance[key]) d.attendance[key] = {};
          d.attendance[key][sid] = recs[sid];
          keep('ss_attendance', snapKey);
        }
        return;
      }
      // v45: attendance for a demo-seed student drops with the seed row
      // (seedStudentIds was snapshotted before the student merge).
      if (seedStudentIds[sid]) return;
      if (!d.attendance[key]) d.attendance[key] = {};
      d.attendance[key][sid] = recs[sid];
      keep('ss_attendance', snapKey);
    });
  });
  // Receipts: same number + same content = the same receipt (server
  // wins); same number + different content = a collision, kept for the
  // repair pass; no number yet (offline) = always kept.
  // v39: a receipt whose upload was never confirmed must not be
  // dropped on snapshot grounds alone — a stale snapshot entry (marked
  // synced although the row never landed) used to wipe the local
  // receipt on the next pull, so the receipt view vanished after its
  // first render. A pending outbox upsert for the number is proof the
  // upload is still unconfirmed: keep the row (and out of the
  // snapshot) so the next cycle re-attempts it. A receipt with no
  // pending upload still drops — it was deleted elsewhere.
  // v46: the receipts keep uses the shared outbox set built above
  // (keyed by the Supabase uid) — the v39 load read the local
  // account uid and always saw an empty outbox, so the keep never
  // fired. Same trap as the fee records above.
  var outboxRc = outboxUpsert46.receipts;
  var oldReceipts = d.receipts || [];
  d.receipts = (byTable.ss_receipts || []).map(function (row) {
    return { receiptNo: row.receipt_no || '', studentId: stuMap[row.student_id] || '', admissionNo: row.admission_no || '', name: row.student_name || '', cls: row.cls || '', session: row.session || '', date: row.receipt_date || '', month: row.month || '', counterNo: row.counter_no || 0, lines: row.lines || [], payMode: row.pay_mode || 'Cash', payDate: row.pay_date || '', bank: row.bank || '', number: row.number || '', total: row.total || 0, totalWords: row.total_words || '', collector: row.collector || '' };
  });
  // v42: the server may hold duplicate rows for one collection (a past
  // cycle minted a new number for the same fee and uploaded it — live:
  // 192 rows for 3 collections). The local mirror keeps only the
  // EARLIEST number per collection so the display shows the original
  // 001/002/003, not the latest duplicate, and the mirror never holds
  // 189 junk rows. Server rows are untouched here; the dedup SQL
  // (13_*) removes them later. A genuinely different collection keeps
  // its own row (different content key).
  (function () {
    var earliestByContent = {};
    var deduped = [];
    d.receipts.forEach(function (r) {
      if (!r.receiptNo) { deduped.push(r); return; }
      var k = sbReceiptContentKey(r);
      var cur = earliestByContent[k];
      if (!cur) { earliestByContent[k] = r; deduped.push(r); return; }
      if (r.receiptNo < cur.receiptNo) {
        var idx = deduped.indexOf(cur);
        if (idx !== -1) deduped[idx] = r;
        earliestByContent[k] = r;
      }
      // else: a later duplicate of the same collection — drop it.
    });
    d.receipts = deduped;
  })();
  var serverRcByNo = {};
  d.receipts.forEach(function (r) { if (r.receiptNo) serverRcByNo[r.receiptNo] = r; });
  oldReceipts.forEach(function (rc) {
    if (!rc.receiptNo) { d.receipts.push(rc); return; }
    // v45: a receipt for a demo-seed student is seed data, not a
    // collection — it drops with the seed row.
    if (seedStudentIds[rc.studentId]) return;
    var srv = serverRcByNo[rc.receiptNo];
    if (!srv) {
      if (snapHas('ss_receipts', rc.receiptNo)) {
        if (outboxRc[rc.receiptNo]) { d.receipts.push(rc); keep('ss_receipts', rc.receiptNo); }
        return;
      }
      d.receipts.push(rc);
      keep('ss_receipts', rc.receiptNo);
      return;
    }
    if (sbReceiptSame(srv, rc)) return;
    d.receipts.push(rc);
    keep('ss_receipts', rc.receiptNo);
  });
  var oldMarks = d.marks || [];
  d.marks = [];
  var serverMarkKeys = {};
  (byTable.ss_marks || []).forEach(function (row) {
    if (!examMap[row.exam_id] || !stuMap[row.student_id]) return;
    var m = { examId: examMap[row.exam_id], studentId: stuMap[row.student_id], marks: row.marks };
    if (outboxDelete102.ss_marks && outboxDelete102.ss_marks[m.examId + '|' + m.studentId]) return; // v102: pending delete wins — do not pull the mark back
    if (tomb105.ss_marks && tomb105.ss_marks[m.examId + '|' + m.studentId]) { tombRequeue106('ss_marks', m.examId + '|' + m.studentId); return; } // v106: tombstoned — zombie, skip + re-queue its delete
    d.marks.push(m);
    serverMarkKeys[m.examId + '|' + m.studentId] = true;
  });
  oldMarks.forEach(function (m) {
    var key = m.examId + '|' + m.studentId;
    if (serverMarkKeys[key]) return;
    // v47: a mark whose upload is still unconfirmed (a pending outbox
    // upsert) is KEPT, never dropped on snapshot grounds — same keep
    // as attendance above (v46 fee-records pattern).
    if (snapHas('ss_marks', key)) {
      if (outboxUpsert46.marks[key]) { d.marks.push(m); keep('ss_marks', key); }
      return;
    }
    // v45: marks for a demo-seed exam or student drop with the seed row.
    if (seedExamIds[m.examId] || seedStudentIds[m.studentId]) return;
    d.marks.push(m);
    keep('ss_marks', key);
  });
  d.homework = mergeById('ss_homework', d.homework || [], byTable.ss_homework || [], function (row) {
    return { id: row.local_id || ('srv-' + row.id), cls: row.cls || '', subject: row.subject || '', title: row.title || '', due: row.due || '', doneBy: (row.done_by || []).map(function (id) { return stuMap[id]; }).filter(function (x) { return !!x; }) };
  });
  d.notices = mergeById('ss_notices', d.notices || [], byTable.ss_notices || [], function (row) { return { id: row.local_id || ('srv-' + row.id), title: row.title || '', date: row.notice_date || '', body: row.body || '' }; });
  d.holidays = mergeById('ss_holidays', d.holidays || [], byTable.ss_holidays || [], function (row) { return { id: row.local_id || ('srv-' + row.id), date: row.holiday_date || '', cls: row.cls || '', reason: row.reason || '' }; });
  d.timetable = mergeById('ss_timetable', d.timetable || [], byTable.ss_timetable || [], function (row) { return { id: row.local_id || ('srv-' + row.id), cls: row.cls || '', day: row.day_of_week || 1, period: row.period || 1, subject: row.subject || '', teacher: row.teacher || '' }; });
  d.onlineTests = mergeById('ss_online_tests', d.onlineTests || [], byTable.ss_online_tests || [], function (row) {
    return { id: row.local_id || ('srv-' + row.id), title: row.title || '', cls: row.cls || '', subject: row.subject || '', durationMin: row.duration_min || 20, totalMarks: row.total_marks || 0, status: row.status || 'Draft', questions: Array.isArray(row.questions) ? row.questions : [], createdBy: row.created_by || '', dueDate: row.due_date || '', createdAt: row.created_at || '' };
  });
  d.testSubmissions = mergeById('ss_test_submissions', d.testSubmissions || [], byTable.ss_test_submissions || [], function (row) {
    var tm = Number(row.total_marks) || 0, sc = Number(row.score) || 0;
    return { id: row.local_id || ('srv-' + row.id), testId: row.test_local_id || '', studentId: row.student_local_id || '', studentName: row.student_name || '', cls: row.cls || '', answers: row.answers || {}, score: sc, totalMarks: tm, pct: tm > 0 ? Math.round((sc / tm) * 1000) / 10 : 0, submittedAt: row.submitted_at || '' };
  });
  if (byTable.ss_admission_requests) {
    d.admissionRequests = mergeById('ss_admission_requests', d.admissionRequests || [], byTable.ss_admission_requests, function (row) { return sbRowToAdmissionRequest(row, stuMap); });
  }
  return { stuMap: stuMap, examMap: examMap, kept: kept };
}
function sbRetryDownload(btn) {
  if (!state.user || state.user.role !== 'school') { toast(t('sbStatusNotSchool')); return; }
  if (!state.sb || !state.sb.uid) { toast(t('sbStatusPending')); return; }
  var restoreBtn = setBtnLoading(btn, '⏳ ' + t('sbDownloadNow')); // L-18 loading state
  // v31: the Download button is now the manual refresh — a server-wins
  // pull (same guards as login) followed by an outbox flush.
  // Phase D (L-6): the old empty-store-only download was removed —
  // it had zero callers.
  toast(t('sbDownloadStart'));
  sbSyncStart(state.user, state.sb.uid, null).then(function (r) {
    if (r.done) { toast(t('sbDownloadDone')); renderApp(); }
    else if (r.reason === 'no-server-school') toast(t('sbDownloadNoServer'));
    else if (r.reason === 'offline' || r.reason === 'no-token') toast(t('sbDownloadOffline'));
    else toast(t('sbDownloadFailed'));
  }).catch(function () { toast(t('sbDownloadFailed')); }).then(restoreBtn, restoreBtn);
}

/* ================= v31: server-first sync ("Target app ki tarah") =================
   For a school logged in via Supabase, the SERVER is the source of truth:
   login / app start pulls the server state into the local mirror (server
   wins), every local save queues its changes into an outbox and pushes
   them, and offline changes flush on reconnect. Local-only accounts (no
   server session) never call the server and behave exactly as v30.
   Safety: the pull NEVER wipes local data when the school has never
   migrated and the server is empty for a table that has local rows — it
   runs the migration upload instead. A row that disappears locally is
   only deleted on the server for fee records, fee structure, attendance,
   marks and holidays (the ones the app hard-deletes); anything else is restored
   by the next pull. Conflicts are last-write-wins by updated_at
   (04_server_first.sql adds the column + touch trigger to every synced
   table): a push first reads the server row, and when the server copy is
   newer than the local change the push is skipped and the next pull
   restores the server version. Concurrency: one sync run at a time
   (sbSyncWithLock). The diff/queue step is synchronous and lock-free;
   push and pull are serialised through the lock so they can never
   interleave. The outbox carries the full local row (not just a key), so
   a pull that replaces the mirror mid-flight cannot lose an offline edit:
   the flush pushes the queued row, then a second pull restores it.
   v32: FULLY AUTOMATIC — one serialized cycle (upload-missing -> pull
   -> flush) on login, app start, focus / visibilitychange, the online
   event, a 30s interval while open, and after every local save's push.
   The upload pass runs on every cycle (never blocked by the migration
   flag, never skipped because a server school row exists) into the
   existing school row — the v31 login fired the migration and the pull
   in parallel, so a laptop-first login left the phone's student stranded
   until the user pressed Back Up Now. That manual step is gone: the
   buttons in Settings stay as manual overrides only. At most one cycle
   runs at a time; a second trigger queues one follow-up, never two.
   v33: atomic server-side numbering + never-lose pull. Admission and
   receipt numbers for server accounts come from the ss_next_adm_no /
   ss_next_receipt_no RPCs (mint-until-free against the server's taken
   set — the live counter can sit behind the highest used number, so
   the RPC alone re-mints a taken number); the repair pass re-numbers
   colliding rows and mints numbers for offline-saved rows BEFORE the
   upload in every cycle; the pull MERGES instead of replacing, so a
   local row that has not reached the server is never wiped; the outbox
   keeps failed entries with their failure reason. Local-only accounts
   keep minting locally and make zero server calls. */
var SB_OUTBOX_KEY = 'schoolSaathiOutbox';
// v53: sync diagnostics, so the next live check can read the cycle's
// real cost from the Settings page instead of guessing from the status
// line. Written after every cycle and every flush; the browser agent
// cannot run JS or read localStorage, so the Settings "Sync details"
// section renders this record. sbSyncRestCalls counts REST round-trips
// this page session (incremented in sbRest, below).
var SB_SYNC_DIAG_KEY = 'schoolSaathiSyncDiag';
var sbSyncRestCalls = 0;
function sbSyncDiagLoad() {
  try { var d = JSON.parse(vaultDecode(localStorage.getItem(SB_SYNC_DIAG_KEY)) || 'null'); return d && typeof d === 'object' ? d : {}; } catch (e) { return {}; }
}
function sbSyncDiagSave(d) {
  try { localStorage.setItem(SB_SYNC_DIAG_KEY, vaultEncode(JSON.stringify(d))); } catch (e) {}
}
function sbSyncDiagSet(patch) {
  var d = sbSyncDiagLoad();
  Object.keys(patch).forEach(function (k) { d[k] = patch[k]; });
  sbSyncDiagSave(d);
}
// v149 (bug 4 follow-up): how many conflicts are RECORDED right now.
// The Settings heading shows db.syncConflicts.length, but the
// Last-flush line used to print this flush's newly recorded count —
// an empty outbox printed "conflicts 0" under a "Sync conflicts (6)"
// heading (live v148). The line now reports the recorded total, so
// the two always agree. Read at flush time, after this flush's new
// records; the cycle-settlement prune may drop false alarms after
// that, and the next flush's line picks the new total up.
// v150: the render re-reads the live total (sbSyncDetailsHtml), so a
// conflict recorded after the last flush no longer leaves the line
// stale on load — the stored diag value is only a fallback record.
function sbSyncRecordedConflictCount() {
  try { return (db && Array.isArray(db.syncConflicts)) ? db.syncConflicts.length : 0; } catch (e) { return 0; }
} // per Supabase uid: [{table,key,op,row,at}]
var SB_SRVID_KEY = 'schoolSaathiSrvIds'; // per Supabase uid: {table: {localKey: serverUuid}}
var SB_SNAP_KEY = 'schoolSaathiSyncSnap'; // per local account uid: {table: {key: hash}}
var sbSyncPromise = null; // one sync run at a time (the lock)
var sbSyncTimer = null; // debounced post-save flush
var sbSyncDebounceMs = 600; // tests set this to 0 for a deterministic flush
var sbSyncSnapshot = null; // in-memory snapshot for the current account
var sbSyncSnapUid = null; // local account uid the in-memory snapshot belongs to
var sbSyncApplying = false; // true while server rows are being applied locally (the saveDB hook skips the diff then)
var sbTombUidCurrent = null; // v105: the Supabase uid whose tombstones the current upload pass honours (set by sbSyncUploadMissing; sbUploadMissing is also called directly for audit logs, where no tombstone can ever exist)

function sbOutboxKey(uid) { return SB_OUTBOX_KEY + ':' + uid; }
function sbOutboxLoad(uid) {
  try { var r = vaultDecode(localStorage.getItem(sbOutboxKey(uid))); var a = r ? JSON.parse(r) : []; return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function sbOutboxSave(uid, list) { try { localStorage.setItem(sbOutboxKey(uid), vaultEncode(JSON.stringify(list))); } catch (e) {} }
function sbOutboxAdd(uid, entry) {
  // One pending entry per (table, key): a newer change to the same row
  // replaces the older one, so the outbox never replays stale payloads.
  // The `at` timestamp keeps the EARLIEST queue time — but ONLY for an
  // unchanged re-queue (the same edit re-diffed, e.g. an offline edit
  // on reconnect: its conflict judgment still uses when the edit was
  // first made). A CHANGED row is a genuinely newer edit and carries
  // its own at. Keeping the old at for a changed row made the flush's
  // last-write-wins check drop it as stale — live 13 Nov (v118): a
  // teacher created 01:36:12 and deleted 01:36:19 inherited at
  // 01:36:12, but the server row's updated_at (set by the create's own
  // INSERT, 01:36:14) is newer, so the delete was dropped as a
  // conflict and the next pull restored the teacher.
  var list = sbOutboxLoad(uid);
  var done = false;
  for (var i = 0; i < list.length; i++) {
    if (list[i].table === entry.table && list[i].key === entry.key) {
      var sameRow118 = JSON.stringify(list[i].row || null) === JSON.stringify(entry.row || null);
      if (sameRow118 && list[i].at && (!entry.at || list[i].at < entry.at)) entry.at = list[i].at;
      // v33: a failure reason survives a re-queue — the entry keeps
      // retrying, and the reason says why the last attempt failed.
      if (list[i].failReason && !entry.failReason) entry.failReason = list[i].failReason;
      list[i] = entry; done = true; break;
    }
  }
  if (!done) list.push(entry);
  sbOutboxSave(uid, list);
  return list;
}
function sbOutboxRemove(uid, entry) {
  var list = sbOutboxLoad(uid).filter(function (e) { return !(e.table === entry.table && e.key === entry.key); });
  sbOutboxSave(uid, list);
  return list;
}
function sbOutboxClear(uid) { try { localStorage.removeItem(sbOutboxKey(uid)); } catch (e) {} }
// v105: delete tombstones — a row the user deleted must stay deleted
// across TABS. The outbox is shared (localStorage) but a pushed delete
// leaves it, so a second tab holding a STALE in-memory copy of the row
// would re-upload it on its next cycle (live 12 Nov: the holiday delete
// pushed, and a stale tab re-POSTed the holiday with a NEW server uuid
// minutes later — the new row's created_at proved it). A tombstone is
// written when a delete is queued AND when it pushes; the upload pass
// refuses to POST a tombstoned row, and the pull drops a tombstoned
// local row instead of keeping it as local-only. 24h TTL: long enough
// for every open tab to cycle once and drop its stale copy; a
// re-created row gets a NEW local id, so the tombstone can never block
// a legitimate re-add.
var SB_TOMB_KEY = 'schoolSaathiTombstones';
var SB_TOMB_TTL_MS = 24 * 60 * 60 * 1000;
function sbTombLoad(uid) { try { var r = vaultDecode(localStorage.getItem(SB_TOMB_KEY + ':' + uid)); var o = r ? JSON.parse(r) : {}; return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; } }
function sbTombSave(uid, map) { try { localStorage.setItem(SB_TOMB_KEY + ':' + uid, vaultEncode(JSON.stringify(map))); } catch (e) {} }
function sbTombPrune(map) { var now = Date.now(), out = {}, t, k; for (t in map) { if (!map[t] || typeof map[t] !== 'object') continue; out[t] = {}; for (k in map[t]) { if (map[t][k] && (now - map[t][k] < SB_TOMB_TTL_MS)) out[t][k] = map[t][k]; } if (!Object.keys(out[t]).length) delete out[t]; } return out; }
function sbTombAdd(uid, table, key) { if (!uid || !table || !key) return; try { var m = sbTombPrune(sbTombLoad(uid)); if (!m[table]) m[table] = {}; m[table][key] = Date.now(); sbTombSave(uid, m); } catch (e) {} }
function sbTombRemove(uid, table, key) { if (!uid || !table || !key) return; try { var m = sbTombPrune(sbTombLoad(uid)); if (m[table] && m[table][key]) { delete m[table][key]; if (!Object.keys(m[table]).length) delete m[table]; sbTombSave(uid, m); } } catch (e) {} }
function sbTombHas(uid, table, key) { if (!uid || !table || !key) return false; try { var m = sbTombPrune(sbTombLoad(uid)); return !!(m[table] && m[table][key]); } catch (e) { return false; } }
function sbSrvIdsLoad(uid) {
  try { var r = vaultDecode(localStorage.getItem(SB_SRVID_KEY + ':' + uid)); var o = r ? JSON.parse(r) : {}; return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; }
}
function sbSrvIdsSave(uid, map) { try { localStorage.setItem(SB_SRVID_KEY + ':' + uid, vaultEncode(JSON.stringify(map))); } catch (e) {} }
function sbSrvIdsClear(uid) { try { localStorage.removeItem(SB_SRVID_KEY + ':' + uid); } catch (e) {} }
function sbSrvIdGet(uid, table, key) { var m = sbSrvIdsLoad(uid); return (m[table] && m[table][key]) || null; }
function sbSrvIdSet(uid, table, key, serverId) {
  var m = sbSrvIdsLoad(uid); if (!m[table]) m[table] = {}; m[table][key] = serverId; sbSrvIdsSave(uid, m);
}
function sbSnapLoad(uid) {
  try { var r = vaultDecode(localStorage.getItem(SB_SNAP_KEY + ':' + uid)); var o = r ? JSON.parse(r) : null; return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; }
}
function sbSnapSave(uid, snap) {
  // Perf (v154): the snapshot is stored as PLAIN JSON, not sealed.
  // The snapshot holds only { table: { key: sha256-hash } } — content
  // hashes plus local row keys. It contains no names, amounts, photos
  // or any other personal data (and it is fully reconstructible from
  // the sealed DB), so sealing it buys no privacy — but it cost ~18 s
  // to seal and ~14 s to unseal per sync cycle on a 500-student school
  // (measured 26 Nov 2026: snapshot JSON ~15.7 MB), paid on every
  // cycle AND on every pushed outbox entry (sbSyncSnapSet). The load
  // side is unchanged: vaultDecode passes plaintext through, so a
  // snapshot sealed by an older version still decodes, and the next
  // save writes plaintext. The DB, outbox, accounts and sessions stay
  // sealed exactly as before.
  try { localStorage.setItem(SB_SNAP_KEY + ':' + uid, JSON.stringify(snap)); } catch (e) {} }
function sbSnapClear(uid) { try { localStorage.removeItem(SB_SNAP_KEY + ':' + uid); } catch (e) {} }
function sbSyncResetMemory() {
  if (sbSyncTimer) { clearTimeout(sbSyncTimer); sbSyncTimer = null; }
  sbSyncSnapshot = null; sbSyncSnapUid = null;
}
/* v32: automatic pull — no button, no refresh, no logout/login. While
   the app is open and a school is logged in, the full cycle runs on a
   30s interval plus every foreground event (focus / visibilitychange /
   online) and after every local save's push. The cycle itself re-checks
   the session and connectivity, so the tick stays a one-liner. Local-
   only accounts never start the interval (sbSyncAutoStart is called
   only from the Supabase login/boot paths). */
var sbSyncIntervalMs = 30000;
var sbSyncIntervalId = null;
function sbSyncBackgroundTick() {
  // v53: background triggers (the 30s timer, online, tab visible,
  // window focus) SKIP entirely when a cycle is already in flight or a
  // follow-up is already queued — they never queue a second cycle
  // behind the first. A cycle takes 60–75s live on a legacy outbox, so
  // the 30s timer used to queue a follow-up behind every in-flight
  // cycle and the status line showed "Syncing…" almost continuously.
  // Manual Back Up Now and the post-save debounce keep the existing
  // join/queue behaviour (explicit user work).
  if (sbSyncPromise || sbSyncCyclePending) return;
  if (sbSyncActive() && sbIsOnline()) sbSyncCycle().catch(function () {});
}
function sbSyncAutoTick() {
  sbSyncBackgroundTick();
  sbPhotoReMintTick(); // v141: re-mint due signed photos on the same tick
}
function sbSyncAutoStart() {
  if (sbSyncIntervalId) return; // idempotent: one interval per session
  if (typeof setInterval !== 'function') return;
  sbSyncIntervalId = setInterval(sbSyncAutoTick, sbSyncIntervalMs);
}
function sbSyncAutoStop() {
  if (!sbSyncIntervalId) return;
  if (typeof clearInterval === 'function') clearInterval(sbSyncIntervalId);
  sbSyncIntervalId = null;
}
function sbSyncActive() {
  // Server-first sync applies only to a school with a live Supabase
  // session. Local-only accounts, parents and logged-out states get
  // exactly the v30 behaviour (no server calls at all). The typeof
  // guard covers boot: loadDB() saves before `state` is assigned.
  if (typeof state === 'undefined' || !state || !state.user || state.user.role !== 'school' || !state.sb || !state.sb.uid) return null;
  return { uid: state.sb.uid, email: state.sb.email || state.user.email || '', account: state.user };
}
function sbSyncWithLock(fn) {
  // One sync run at a time. A caller that arrives mid-run waits behind
  // the in-flight run and retries once the lock clears.
  if (sbSyncPromise) return sbSyncPromise.then(function () { return sbSyncWithLock(fn); });
  sbSyncPromise = Promise.resolve().then(fn);
  return sbSyncPromise.then(function (r) { sbSyncPromise = null; return r; }, function (e) { sbSyncPromise = null; throw e; });
}
function sbSyncBuildMaps(d, uid) {
  // Local -> server id maps, from the stored map (populated on POST
  // returns and on every pull). Rows without a server id yet map to null
  // and are resolved on the next pass.
  var m = sbSrvIdsLoad(uid);
  return { stu: m.ss_students || {}, exam: m.ss_exams || {} };
}
function sbSyncSchoolPayloadFromParts(profile, feeExtras, admCounter, receiptCounter) {
  // The school row fields the local DB owns. plan/status are server-side
  // and are never clobbered by a sync push.
  var p = profile || {};
  var e = feeExtras || {};
  return { name: p.name || '', city: p.city || '', principal: p.principal || '', phone: p.phone || '',
    email: p.email || '', session: p.session || '2025–26', address: p.address || '',
    logo_url: p.logoUrl || null, logo_data_url: p.logoUrl ? null : (p.logo || null), // Phase 3 (v78): a Storage URL replaces the data URL on the server; the data URL is sent only when no URL exists
    adm_counter: admCounter || 1, receipt_counter: receiptCounter || 1,
    admission_fee: e.admissionFee || 0, caution_money: e.cautionMoney || 0,
    annual_charges: e.annualCharges || 0, transport_fee: e.transportFee || 0 };
}
function sbSyncSchoolPayload(d) {
  return sbSyncSchoolPayloadFromParts(d.profile, d.feeExtras, d.admCounter, d.receiptCounter);
}
// v53: is the payload already on the server, field for field? A legacy
// outbox holds entries whose rows landed on the server in an earlier
// session (the flush never drained them), so every cycle re-PATCHed
// them — one GET + one PATCH per entry, per cycle, forever. When the
// server row already carries this exact content the entry resolves
// WITHOUT a write. Only used with a full server row (the batched
// select=* fetch); the partial find rows (id/updated_at only) can
// never prove identity, so they skip this check and PATCH as before.
// Normalisation: null/undefined/'' are equal; numbers equal numeric
// strings; arrays/objects compare by JSON; id/updated_at/created_at
// are skipped. Any doubt returns false (PATCH) — never skip a write
// on an uncertain comparison.
function sbSyncSameValue(a, b) {
  var na = (a === undefined || a === null || a === '') ? null : a;
  var nb = (b === undefined || b === null || b === '') ? null : b;
  if (na === null || nb === null) return na === nb;
  if (typeof na === 'number' || typeof nb === 'number') {
    var fa = Number(na), fb = Number(nb);
    if (isFinite(fa) && isFinite(fb)) return fa === fb;
    return String(na) === String(nb);
  }
  if (typeof na === 'object' || typeof nb === 'object') return JSON.stringify(na) === JSON.stringify(nb);
  return String(na) === String(nb);
}
// v149 (bug 4 follow-up): rows matched by NATURAL KEY carry their
// identity in the lookup, not in the compared fields. A marks row is
// found by (exam_id, student_id) and an attendance row by
// (att_date, cls, student_id), so those id columns are identity, not
// content — comparing them raw makes an identical row look different
// whenever the id maps are stale or missing (live v148: Marks 85 vs
// 85 stayed listed as a conflict because only the id formats
// differed; the prune maps the recorded local row with the CURRENT
// maps, while the recorded server row was matched with the maps at
// record time). Tables found by local_id keep the full comparison —
// local_id is still compared, so their foreign keys stay in it.
var SB_SYNC_NATURAL_KEY_FKS = { ss_marks: { exam_id: 1, student_id: 1 }, ss_attendance: { student_id: 1 } };
function sbSyncRowSameAsServer(payload, serverRow, table) {
  if (!payload || !serverRow || typeof serverRow !== 'object') return false;
  var skipFk = (table && SB_SYNC_NATURAL_KEY_FKS[table]) || null;
  var keys = Object.keys(payload);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k === 'id' || k === 'updated_at' || k === 'created_at' || k === 'school_id') continue;
    if (skipFk && skipFk[k]) continue; // v149: natural-key identity, already established by the lookup
    if (!sbSyncSameValue(payload[k], serverRow[k])) return false;
  }
  return true;
}
// v148 (bug 4): full-row fetch for the push conflict check. The live
// find (sbSyncFindServerRow) only selects id+updated_at, so when a row
// is NOT in the pass batch the push cannot tell identical content from
// a real conflict. Fetch the full row by id and let the caller compare
// — one extra round-trip, only on the conflict path. Returns
// Promise<full server row | null>; fail-closed (any error or missing
// row = null, so the caller still records the conflict).
function sbSyncFullRow148(table, serverId, schoolId, token) {
  try {
    if (!serverId) return Promise.resolve(null);
    var q = table + '?select=*&id=eq.' + encodeURIComponent(serverId);
    if (table !== 'ss_schools') q += '&school_id=eq.' + encodeURIComponent(schoolId);
    return sbRest('GET', q, token).then(function (r) {
      if (r && r.ok && Array.isArray(r.data) && r.data.length) return r.data[0];
      return null;
    }).catch(function () { return null; });
  } catch (e) { return Promise.resolve(null); }
}
// v53: the batched twin of sbSyncFindServerRow — look the entry up in
// the per-table rows fetched once per flush pass (select=*) instead of
// a GET per entry. Same lookup rules: stored server id first (with
// fall-through when the row is gone), then the natural key, then the
// v44 student admission_no/enr fallback (never for deletes, never for
// seed rows). Returns the FULL server row, or null. A null here does
// NOT mean "absent": the batch may be stale for rows created mid-pass,
// so callers fall back to the live sbSyncFindServerRow.
function sbSyncFindFromBatch(batch, table, entry, schoolId, maps, uid) {
  if (!batch) return null;
  var rows = batch[table] || [];
  var known = sbSrvIdGet(uid, table, entry.key);
  var found = null, i;
  if (known) {
    for (i = 0; i < rows.length; i++) { if (rows[i] && rows[i].id === known) { found = rows[i]; break; } }
    if (found) return found;
  }
  if (table === 'ss_schools') {
    for (i = 0; i < rows.length; i++) { if (rows[i] && rows[i].id === schoolId) return rows[i]; }
    return null;
  }
  if (table === 'ss_audit_log' || table === 'ss_activities') return null; // dedupe handled by the log branch
  if (table === 'ss_fee_structure') {
    var p = entry.key.split('|');
    for (i = 0; i < rows.length; i++) { if (rows[i] && rows[i].cls === p[0] && rows[i].fee_type === (p[1] || 'Tuition')) return rows[i]; }
    return null;
  }
  if (table === 'ss_attendance') {
    // v110: a delete entry carries no row — parse its key (date|cls|studentId).
    var a = entry.row;
    var aDate = a ? a.date : (entry.key || '').split('|')[0];
    var aCls = a ? a.cls : (entry.key || '').split('|')[1];
    var aStu = a ? a.studentId : (entry.key || '').split('|')[2];
    var sid = aStu && maps.stu[aStu];
    if (!sid || !aDate) return null;
    for (i = 0; i < rows.length; i++) { if (rows[i] && rows[i].att_date === aDate && rows[i].cls === aCls && rows[i].student_id === sid) return rows[i]; }
    return null;
  }
  if (table === 'ss_marks') {
    // v110: a delete entry carries no row — parse its key (examId|studentId).
    var m = entry.row;
    var mExam = m ? m.examId : (entry.key || '').split('|')[0];
    var mStu = m ? m.studentId : (entry.key || '').split('|')[1];
    var eid = mExam && maps.exam[mExam], sid2 = mStu && maps.stu[mStu];
    if (!eid || !sid2) return null;
    for (i = 0; i < rows.length; i++) { if (rows[i] && rows[i].exam_id === eid && rows[i].student_id === sid2) return rows[i]; }
    return null;
  }
  if (table === 'ss_receipts') {
    for (i = 0; i < rows.length; i++) { if (rows[i] && rows[i].receipt_no === entry.key) return rows[i]; }
    return null;
  }
  for (i = 0; i < rows.length; i++) { if (rows[i] && rows[i].local_id === entry.key) { found = rows[i]; break; } }
  if (found) return found;
  if (table === 'ss_students' && entry.op !== 'delete') {
    var row = entry.row || {};
    if (sbIsSeedRow('ss_students', row)) return null;
    var adm = row.admissionNo || row.admission_no || '';
    var enr = row.enr || '';
    if (adm) {
      for (i = 0; i < rows.length; i++) { if (rows[i] && rows[i].admission_no === adm) { var ad = Object.assign({}, rows[i]); ad._adoptedByNaturalKey = true; return ad; } }
    }
    if (enr) {
      for (i = 0; i < rows.length; i++) { if (rows[i] && rows[i].enr === enr) { var en = Object.assign({}, rows[i]); en._adoptedByNaturalKey = true; return en; } }
    }
  }
  return null;
}
function sbMapOnlineTestRow(tObj, schoolId) {
  var qs = Array.isArray(tObj.questions) ? tObj.questions : [];
  var tm = Number(tObj.totalMarks) || qs.reduce(function (s, q) { return s + (Number(q && q.marks) || 1); }, 0);
  return { school_id: schoolId, local_id: tObj.id, title: tObj.title || '', cls: tObj.cls || '', subject: tObj.subject || '', duration_min: Number(tObj.durationMin) || 20, total_marks: tm, status: tObj.status || 'Draft', questions: qs, created_by: tObj.createdBy || '', due_date: tObj.dueDate || '' };
}
function sbMapTestSubmissionRow(sub, schoolId) {
  return { school_id: schoolId, local_id: sub.id, test_local_id: sub.testId || '', student_local_id: sub.studentId || '', student_name: sub.studentName || '', cls: sub.cls || '', answers: sub.answers || {}, score: Math.round(Number(sub.score) || 0), total_marks: Math.round(Number(sub.totalMarks) || 0), submitted_at: sub.submittedAt || new Date().toISOString() };
}
function sbSyncMapRow(table, row, schoolId, maps, d) {
  // Local row -> server payload. Foreign keys resolve through the id
  // maps; a not-yet-pushed student/exam maps to null and the row is
  // re-queued (with the right id) once its parent is pushed.
  if (table === 'ss_students') return sbMapStudent(row, schoolId);
  if (table === 'ss_teachers') return sbMapTeacher(row, schoolId);
  if (table === 'ss_staff') return sbMapStaff(row, schoolId); // v90 (Phase 4): staff edits ride the outbox like teacher edits do
  if (table === 'ss_classes') return sbMapClass(row, schoolId); // v119 (Phase 5, Module 5): class rows ride the outbox like teacher rows do
  if (table === 'ss_exams') return sbMapExam(row, schoolId);
  if (table === 'ss_fee_records') return sbMapFeeRecord(row, schoolId, maps.stu);
  if (table === 'ss_homework') return sbMapHomework(row, schoolId, maps.stu);
  if (table === 'ss_notices') return sbMapNotice(row, schoolId);
  if (table === 'ss_holidays') return sbMapHoliday(row, schoolId);
  if (table === 'ss_timetable') return sbMapTimetable(row, schoolId); // tt: timetable rows ride the outbox like holiday rows do
  if (table === 'ss_online_tests') return sbMapOnlineTestRow(row, schoolId);
  if (table === 'ss_test_submissions') return sbMapTestSubmissionRow(row, schoolId);
  if (table === 'ss_admission_requests') return sbMapAdmissionRequest(row, schoolId, maps.stu);
  if (table === 'ss_receipts') {
    var byId = {};
    (d.students || []).forEach(function (s) { byId[s.id] = s; });
    return sbMapReceipt(row, schoolId, maps.stu, byId);
  }
  if (table === 'ss_fee_structure') return sbMapFeeStructure(row, schoolId);
  if (table === 'ss_attendance') return { school_id: schoolId, att_date: row.date, cls: row.cls, student_id: maps.stu[row.studentId] || null, status: row.status };
  if (table === 'ss_marks') return { school_id: schoolId, exam_id: maps.exam[row.examId] || null, student_id: maps.stu[row.studentId] || null, marks: row.marks };
  if (table === 'ss_audit_log') return sbMapAudit(row, schoolId);
  if (table === 'ss_activities') return sbMapActivity(row, schoolId);
  return null;
}
function sbSyncPayloadReady(table, payload) {
  // NOT NULL foreign keys on the server: a row whose parent has no
  // server id yet cannot be pushed (the server would reject it). It
  // stays queued and goes out on the next pass, once the parent exists.
  if (table === 'ss_marks') return !!(payload.exam_id && payload.student_id);
  if (table === 'ss_attendance') return !!payload.student_id;
  return true;
}
var SB_SYNC_TABLES = {
  ss_students: { local: 'students', key: 'id' }, ss_teachers: { local: 'teachers', key: 'id' },
  ss_staff: { local: 'staff', key: 'id' }, // v90 (Phase 4): staff members sync to ss_staff like teachers do
  ss_classes: { local: 'classes', key: 'cls' }, // v119 (Phase 5, Module 5): the school's class list syncs to ss_classes
  ss_exams: { local: 'exams', key: 'id' }, ss_fee_records: { local: 'feeRecords', key: 'id' },
  ss_homework: { local: 'homework', key: 'id' }, ss_notices: { local: 'notices', key: 'id' },
  ss_holidays: { local: 'holidays', key: 'id' },
  ss_timetable: { local: 'timetable', key: 'id' }, // tt: the weekly timetable syncs to ss_timetable (SQL 55)
  ss_online_tests: { local: 'onlineTests', key: 'id' }, // v191: online tests sync to ss_online_tests (SQL 72)
  ss_test_submissions: { local: 'testSubmissions', key: 'id' }, // v191: test submissions sync to ss_test_submissions (SQL 72)
  ss_admission_requests: { local: 'admissionRequests', key: 'id' }, ss_receipts: { local: 'receipts', key: 'receiptNo' }
};
var SB_SYNC_DELETABLE = ['ss_fee_records', 'ss_fee_structure', 'ss_attendance', 'ss_marks', 'ss_holidays', 'ss_classes', 'ss_homework', 'ss_notices', 'ss_timetable', 'ss_online_tests']; // v119: a deleted class row must leave the server too, or the pull restores it // v124: a deleted homework row must leave the server too // v126: a deleted notice must leave the server too // tt: a deleted timetable row must leave the server too // v191: deleted online test leaves server too
function sbSyncTableHashes(d, schoolId, maps) {
  // Canonical hash per row = the exact server payload it would push.
  // Local rows and server-derived rows hash identically when their
  // content matches, so a pull refresh produces no phantom changes.
  var out = {};
  Object.keys(SB_SYNC_TABLES).forEach(function (table) {
    var cfg = SB_SYNC_TABLES[table];
    var m = {};
    (d[cfg.local] || []).forEach(function (row) {
      var key = row[cfg.key];
      if (key === undefined || key === null || key === '') return;
      // v45: a demo-seed row is never hashed — the diff never queues
      // it and the snapshot never marks it synced (quarantine rule 1).
      if (sbIsSeedRow(table, row, d)) return;
      // v33: a row saved while offline has no server number yet — it
      // must not be queued or snapshotted until the repair pass mints
      // one for it. (A pending receipt has no receiptNo, so the
      // empty-key check above already covers it.)
      if (table === 'ss_students' && row.numPending) return;
      var payload = sbSyncMapRow(table, row, schoolId, maps, d);
      if (!payload) return;
      m[String(key)] = { hash: JSON.stringify(payload), row: row };
    });
    out[table] = m;
  });
  var fs = {};
  (d.feeStructure || []).forEach(function (f) {
    var key = (f.cls || '') + '|' + (f.type || 'Tuition');
    fs[key] = { hash: JSON.stringify(sbMapFeeStructure(f, schoolId)), row: f };
  });
  out.ss_fee_structure = fs;
  var att = {};
  sbFlattenAttendance(d).forEach(function (a) {
    if (sbIsSeedStudentId(a.studentId, d)) return; // v45: seed attendance never queues
    var key = a.date + '|' + a.cls + '|' + a.studentId;
    att[key] = { hash: JSON.stringify(sbSyncMapRow('ss_attendance', a, schoolId, maps, d)), row: a };
  });
  out.ss_attendance = att;
  var mk = {};
  (d.marks || []).forEach(function (mrow) {
    if (sbIsSeedRow('ss_marks', mrow, d)) return; // v45: seed marks never queue
    var key = mrow.examId + '|' + mrow.studentId;
    mk[key] = { hash: JSON.stringify(sbSyncMapRow('ss_marks', mrow, schoolId, maps, d)), row: mrow };
  });
  out.ss_marks = mk;
  var au = {};
  (d.auditLog || []).forEach(function (a) {
    var key = sbAuditKey(a);
    au[key] = { hash: JSON.stringify(sbMapAudit(a, schoolId)), row: a };
  });
  out.ss_audit_log = au;
  var ac = {};
  (d.activities || []).forEach(function (a) {
    var key = sbActivityKey(a);
    ac[key] = { hash: JSON.stringify(sbMapActivity(a, schoolId)), row: a };
  });
  out.ss_activities = ac;
  // v45: a seed profile (St. Xavier demo set) has no school-row hash —
  // the diff never queues it and the upload pass never pushes it (the
  // pull replaces it with the server's real profile on the next cycle).
  out.ss_schools = sbIsSeedProfile(d) ? {} : { school: { hash: JSON.stringify(sbSyncSchoolPayload(d)), row: { profile: d.profile, feeExtras: d.feeExtras, admCounter: d.admCounter, receiptCounter: d.receiptCounter } } };
  return out;
}
function sbSyncSnapshotRefresh(d, account, applied) {
  // Rebuild the snapshot from the current local DB (which now mirrors
  // the server) and the server->local maps from the pull/download.
  var uid = (typeof state !== 'undefined' && state.sb && state.sb.uid) || '';
  var schoolId = (sbServerSchoolMap()[account.uid]) || null;
  var maps = { stu: {}, exam: {} };
  if (applied) {
    Object.keys(applied.stuMap || {}).forEach(function (srvId) { maps.stu[applied.stuMap[srvId]] = srvId; });
    Object.keys(applied.examMap || {}).forEach(function (srvId) { maps.exam[applied.examMap[srvId]] = srvId; });
    var m = sbSrvIdsLoad(uid);
    m.ss_students = maps.stu; m.ss_exams = maps.exam;
    sbSrvIdsSave(uid, m);
  } else {
    maps = sbSyncBuildMaps(d, uid);
  }
  var hashes = sbSyncTableHashes(d, schoolId, maps);
  var snap = {};
  Object.keys(hashes).forEach(function (table) {
    snap[table] = {};
    Object.keys(hashes[table]).forEach(function (key) { snap[table][key] = hashes[table][key].hash; });
  });
  // v33: rows the merge kept (never reached the server) must NOT be
  // snapshotted as synced — otherwise the diff and the upload-missing
  // pass would both skip them forever and the row would be stranded.
  if (applied && applied.kept) {
    Object.keys(applied.kept).forEach(function (table) {
      if (!snap[table]) return;
      Object.keys(applied.kept[table]).forEach(function (key) { delete snap[table][key]; });
    });
  }
  sbSyncSnapshot = snap; sbSyncSnapUid = account.uid;
  sbSnapSave(account.uid, snap);
  return snap;
}
function sbSyncSnapSet(accountUid, table, key, hash) {
  var snap = (sbSyncSnapUid === accountUid && sbSyncSnapshot) ? sbSyncSnapshot : sbSnapLoad(accountUid);
  if (!snap[table]) snap[table] = {};
  snap[table][key] = hash;
  sbSyncSnapshot = snap; sbSyncSnapUid = accountUid;
  sbSnapSave(accountUid, snap);
}
function sbSyncSnapDelete(accountUid, table, key) {
  var snap = (sbSyncSnapUid === accountUid && sbSyncSnapshot) ? sbSyncSnapshot : sbSnapLoad(accountUid);
  if (snap[table]) delete snap[table][key];
  sbSyncSnapshot = snap; sbSyncSnapUid = accountUid;
  sbSnapSave(accountUid, snap);
}
function sbSyncSnapSetFromLocalRow(accountUid, entry, schoolId, maps) {
  // After a last-write-wins conflict, the local row still differs from
  // the snapshot — without this the next diff would re-queue the losing
  // change forever. Mark the row quiet at its current local hash: the
  // next pull restores the server version (and refreshes the snapshot
  // properly), and any NEW local edit still queues because its hash
  // will differ again.
  var row = sbSyncLocalRow(entry);
  if (!row) return;
  var payload = null;
  if (entry.table === 'ss_schools') payload = sbSyncSchoolPayloadFromParts(row.profile, row.feeExtras, row.admCounter, row.receiptCounter);
  else payload = sbSyncMapRow(entry.table, row, schoolId, maps, db);
  if (payload) sbSyncSnapSet(accountUid, entry.table, entry.key, JSON.stringify(payload));
}
function sbSyncRecordConflict(act, entry, r) {
  // v107: a sync conflict is no longer silent. Record it in
  // db.syncConflicts (per-account; saveDB persists it, so it survives
  // reloads) and the school admin resolves it in Settings — Keep mine /
  // Use server. The snapshot is still re-based to the local row right
  // after this (the "Use server" default), so recording changes nothing
  // about what the next pull does until the admin chooses.
  try {
    if (!db) return;
    if (!db.syncConflicts) db.syncConflicts = [];
    var localRow = sbSyncLocalRow(entry) || entry.row || null;
    var rec = { table: entry.table, key: entry.key, localRow: localRow, serverRow: (r && r.serverRow) || null, at: new Date().toISOString() };
    var i, found = -1;
    for (i = 0; i < db.syncConflicts.length; i++) { if (db.syncConflicts[i] && db.syncConflicts[i].table === rec.table && db.syncConflicts[i].key === rec.key) { found = i; break; } }
    if (found >= 0) db.syncConflicts[found] = rec; else db.syncConflicts.push(rec);
    saveDB(db);
  } catch (e) {}
}
// v148 (bug 4): drop already-recorded conflicts whose local and server
// rows are in fact identical — the detector fix stops NEW false alarms,
// but the 21 already sitting in Settings (live v147) would stay until
// an admin resolves each by hand. Runs in the cycle settlement, only
// after a successful cycle, so the comparison runs against fresh state.
// Fail-closed: a conflict whose rows cannot be mapped, or whose
// recorded server row is thin (live find, id+updated_at only), stays
// recorded — only a full-row identical pair is dropped. The comparison
// uses the RECORDED local copy (c.localRow), never the live row: the
// pull overwrites a conflicted live row with the server version before
// resolution (v107), so a live-row comparison would call every real
// conflict identical and drop it — the first v148 harness run proved
// exactly that. A REAL conflict (local edited differently on two
// devices) still differs here and stays listed.
function sbSyncPruneIdenticalConflicts(account, sbUid) {
  try {
    if (!db || !Array.isArray(db.syncConflicts) || !db.syncConflicts.length) return;
    var schoolId = (sbServerSchoolMap()[account.uid]) || null;
    if (!schoolId) return;
    var maps = sbSyncBuildMaps(db, account.uid);
    var kept = db.syncConflicts.filter(function (c) {
      try {
        if (!c || !c.table || !c.key || !c.serverRow) return true;
        // v148: compare the RECORDED local copy, never the live row —
        // the pull overwrites a conflicted live row with the server
        // version (v107: the pull restores the server version locally
        // before resolution), so comparing the live row would call
        // EVERY conflict identical and drop real ones. The record
        // preserves the local copy precisely for this comparison; when
        // it is missing, fall back to the live row.
        var local = c.localRow || sbSyncLocalRow({ table: c.table, key: c.key });
        if (!local) return true;
        var payload = c.table === 'ss_schools'
          ? sbSyncSchoolPayloadFromParts(local.profile, local.feeExtras, local.admCounter, local.receiptCounter)
          : sbSyncMapRow(c.table, local, schoolId, maps, db);
        if (!payload) return true;
        if (sbSyncRowSameAsServer(payload, c.serverRow, c.table)) return false; // identical — drop the false alarm
        return true;
      } catch (e2) { return true; }
    });
    if (kept.length !== db.syncConflicts.length) {
      db.syncConflicts = kept;
      saveDB(db);
    }
  } catch (e) {}
}
function sbSyncQueueDiff() {
  // Compare the local DB against the last synced snapshot and queue
  // every new/changed row into the outbox (with its full local row, so
  // a later pull cannot lose the edit). Runs synchronously on every
  // saveDB — even offline, so the outbox is complete when the device
  // reconnects. A first run after the v31 upgrade has an empty snapshot,
  // so every pre-v31 row is queued once (the push dedupes by local_id).
  var act = sbSyncActive();
  if (!act || sbSyncApplying) return 0;
  var schoolId = (sbServerSchoolMap()[act.account.uid]) || null;
  if (!schoolId) return 0; // no server school yet: migration uploads on login
  var d = db;
  var uid = act.uid;
  if (sbSyncSnapUid !== act.account.uid) { sbSyncSnapshot = sbSnapLoad(act.account.uid); sbSyncSnapUid = act.account.uid; }
  var snap = sbSyncSnapshot || {};
  var maps = sbSyncBuildMaps(d, uid);
  var hashes = sbSyncTableHashes(d, schoolId, maps);
  var queued = 0;
  Object.keys(hashes).forEach(function (table) {
    var snapTable = snap[table] || {};
    var cur = hashes[table];
    var seen = {};
    Object.keys(cur).forEach(function (key) {
      seen[key] = true;
      if (snapTable[key] !== cur[key].hash) {
        var rowCopy = table === 'ss_schools' ? cur[key].row : JSON.parse(JSON.stringify(cur[key].row));
        sbOutboxAdd(uid, { table: table, key: key, op: 'upsert', row: rowCopy, at: new Date().toISOString() });
        // v128: the diff must NOT clear a tombstone here — a stale copy of a
        // deleted row sitting in this tab's local db looks identical to a
        // deliberate re-creation, and clearing on any upsert resurrects it
        // (v105 regression, green run 14 Nov 19:5x IST: the tombstoned holiday
        // came back). Deliberate re-creations clear the tombstone at the UI
        // level instead: markAtt/markAllAtt clear it for attendance (v121),
        // and a re-added fee uses a fresh id (no tombstone for that key).
        queued++;
      }
    });
    // Rows that vanished locally: only the tables the app hard-deletes
    // propagate the delete. Anything else is restored by the next pull.
    if (SB_SYNC_DELETABLE.indexOf(table) !== -1) {
      Object.keys(snapTable).forEach(function (key) {
        if (!seen[key]) {
          sbOutboxAdd(uid, { table: table, key: key, op: 'delete', at: new Date().toISOString() });
          sbTombAdd(uid, table, key); // v105: guard from queue time, not just after the push
          queued++;
        }
      });
    }
  });
  return queued;
}
var sbSyncDiffSkipped = false; // B22 (M-16): offline saves skipped the diff — the next online cycle re-runs it. v154: online saves defer it too (sbSyncOnSave), same mechanism.
function sbSyncCatchUpDiff() {
  // B22 (M-16): run the full diff that offline saves skipped, so the
  // outbox is complete before anything uploads. The flag is cleared
  // first, so a throwing diff never wedges it on. This is also the
  // periodic self-heal: the full diff runs on every reconnect cycle
  // that follows offline saves (the idle-cycle hasWork43 check runs it
  // too when there is no other work).
  if (!sbSyncDiffSkipped) return 0;
  sbSyncDiffSkipped = false;
  try { return sbSyncQueueDiff(); } catch (e) { return 0; }
}
function sbSyncOnSave() {
  // Called from saveDB after every local write. Queues the change and
  // schedules a push when a server session is active. Local-only
  // accounts: no-op. Sync must never break a local save.
  sbHealSchoolSession(); // v104: adopt a session stored after restore
  if (!sbSyncActive()) return;
  try {
    // B22 (M-16): offline saves skip the full re-hash entirely —
    // hashing every row (with ~120KB base64 photos) on every tap while
    // offline is pure cost with no server to send to. The change is
    // NOT lost: sbSyncCatchUpDiff re-runs the full diff at the start
    // of the next online cycle (sbSyncCycleRun), before the repair and
    // upload passes, so the outbox it produces is identical to the
    // one the per-save diff would have produced.
    if (!sbIsOnline()) { sbSyncDiffSkipped = true; sbSetStatus('pending'); return; }
    // Perf (v154): the full diff (~1.6 s re-hash of every row) used to
    // run on EVERY online save — 40 attendance taps paid it 40 times.
    // It is deferred to the debounced cycle instead: the flag makes
    // sbSyncCatchUpDiff() run it once at cycle start (≤600 ms later,
    // and rapid taps coalesce into a single diff), before the repair
    // and upload passes, so the outbox it produces is identical to the
    // one the per-save diff would have produced — the same B22
    // mechanism offline saves already rely on.
    sbSyncDiffSkipped = true;
    sbSyncScheduleFlush();
  } catch (e) { /* never break a local save */ }
}
function sbSyncScheduleFlush() {
  if (sbSyncTimer) clearTimeout(sbSyncTimer);
  // v32: after a local save, run the full cycle (not just a push): the
  // cycle uploads, pulls other devices' changes, then flushes. A pull
  // after the push is how this device sees another device's edits
  // without any manual step.
  sbSyncTimer = setTimeout(function () { sbSyncTimer = null; sbSyncCycle().catch(function () {}); }, sbSyncDebounceMs);
}
function sbSyncLocalRow(entry) {
  // The current local row for an outbox entry (null when it vanished).
  if (entry.table === 'ss_schools') return db.profile ? { profile: db.profile, feeExtras: db.feeExtras, admCounter: db.admCounter, receiptCounter: db.receiptCounter } : null;
  if (entry.table === 'ss_fee_structure') {
    var p = entry.key.split('|');
    return (db.feeStructure || []).filter(function (f) { return (f.cls || '') === p[0] && (f.type || 'Tuition') === (p[1] || 'Tuition'); })[0] || null;
  }
  if (entry.table === 'ss_attendance') {
    var a = entry.key.split('|');
    var recs = (db.attendance || {})[(a[0] || '') + '|' + (a[1] || '')];
    return (recs && recs[a[2]] !== undefined) ? { date: a[0], cls: a[1], studentId: a[2], status: recs[a[2]] } : null;
  }
  if (entry.table === 'ss_marks') {
    var q = entry.key.split('|');
    return (db.marks || []).filter(function (m) { return m.examId === q[0] && m.studentId === q[1]; })[0] || null;
  }
  if (entry.table === 'ss_audit_log') {
    return (db.auditLog || []).filter(function (x) { return sbAuditKey(x) === entry.key; })[0] || null;
  }
  if (entry.table === 'ss_activities') {
    return (db.activities || []).filter(function (x) { return sbActivityKey(x) === entry.key; })[0] || null;
  }
  var cfg = SB_SYNC_TABLES[entry.table];
  if (!cfg) return null;
  var arr = db[cfg.local] || [];
  return arr.filter(function (r) { return String(r[cfg.key]) === entry.key; })[0] || null;
}
function sbSyncSetLocalRow(table, key, row) {
  // v108: the mirror of sbSyncLocalRow — write a row into the local db.
  // Keep mine uses it: the pull already overwrote the local row with
  // the server version, so after re-queueing the kept copy the local
  // row must ALSO become the kept version. Without this, the flush's
  // end-of-pass re-diff sees local != snapshot (the push just set the
  // snapshot to the kept payload) and re-queues the server version —
  // pass 2 of the same flush pushes it back over the server and Keep
  // mine silently loses (harness, 12 Nov: pass 1 PATCHed the local
  // name, pass 2 PATCHed the server name right back).
  var copy = JSON.parse(JSON.stringify(row || {}));
  if (table === 'ss_schools') {
    db.profile = copy.profile || null; db.feeExtras = copy.feeExtras || {};
    db.admCounter = copy.admCounter; db.receiptCounter = copy.receiptCounter;
    return true;
  }
  if (table === 'ss_fee_structure') {
    var p = String(key).split('|');
    db.feeStructure = db.feeStructure || [];
    var fi = -1;
    db.feeStructure.forEach(function (f, i) { if ((f.cls || '') === p[0] && (f.type || 'Tuition') === (p[1] || 'Tuition')) fi = i; });
    if (fi >= 0) db.feeStructure[fi] = copy; else db.feeStructure.push(copy);
    return true;
  }
  if (table === 'ss_attendance') {
    var a = String(key).split('|');
    db.attendance = db.attendance || {};
    var slot = (a[0] || '') + '|' + (a[1] || '');
    db.attendance[slot] = db.attendance[slot] || {};
    db.attendance[slot][a[2]] = copy.status;
    return true;
  }
  if (table === 'ss_marks') {
    var q = String(key).split('|');
    db.marks = db.marks || [];
    var mi = -1;
    db.marks.forEach(function (m, i) { if (m.examId === q[0] && m.studentId === q[1]) mi = i; });
    if (mi >= 0) db.marks[mi] = copy; else db.marks.push(copy);
    return true;
  }
  if (table === 'ss_audit_log') {
    db.auditLog = db.auditLog || [];
    var ai = -1;
    db.auditLog.forEach(function (x, i) { if (sbAuditKey(x) === key) ai = i; });
    if (ai >= 0) db.auditLog[ai] = copy; else db.auditLog.push(copy);
    return true;
  }
  if (table === 'ss_activities') {
    db.activities = db.activities || [];
    var vi = -1;
    db.activities.forEach(function (x, i) { if (sbActivityKey(x) === key) vi = i; });
    if (vi >= 0) db.activities[vi] = copy; else db.activities.push(copy);
    return true;
  }
  var cfg = SB_SYNC_TABLES[table];
  if (!cfg) return false;
  var arr = db[cfg.local] = db[cfg.local] || [];
  var ri = -1;
  arr.forEach(function (r, i) { if (String(r[cfg.key]) === key) ri = i; });
  if (ri >= 0) arr[ri] = copy; else arr.push(copy);
  return true;
}
function sbSyncFindServerRow(table, entry, token, schoolId, maps, uid) {
  // The server row for an outbox entry, for the last-write-wins check
  // and for PATCH/DELETE by id. Null when the server has no such row.
  var known = sbSrvIdGet(uid, table, entry.key);
  // v105: the find's select must only name columns the table HAS.
  // ss_holidays has NO updated_at (SQL 38 created it with created_at
  // only) — selecting it 42703s the find, so every holiday delete fell
  // through to "row not found" and was silently skipped (live 12 Nov:
  // the live find returned the 42703 error for the exact query the app
  // sends). Any future table without updated_at must be added here.
  // tt: ss_timetable (SQL 55) has no updated_at either — same branch.
  var findCols105 = table === 'ss_receipts' ? 'id,updated_at,student_id,total,receipt_date,student_name,month' : (table === 'ss_holidays' || table === 'ss_timetable' || table === 'ss_online_tests' || table === 'ss_test_submissions' ? 'id' : 'id,updated_at');
  // v44: a stored server id is only a hint — the row may have been
  // deleted and re-created under a new id (live: the V21 student row
  // was re-created 9 Nov 12:37 UTC with a new uuid but the same
  // local_id, while the stored map still pointed at the deleted row).
  // A miss there must fall through to the lookups below, never return
  // null outright — the old early return made every push POST a
  // duplicate and 409 on the unique admission_no index, every cycle.
  function byNaturalKey() {
  if (table === 'ss_schools') {
    return sbRest('GET', 'ss_schools?select=id,updated_at&id=eq.' + encodeURIComponent(schoolId), token).then(function (r) {
      if (r.ok && Array.isArray(r.data) && r.data.length) return r.data[0];
      return null;
    });
  }
  if (table === 'ss_audit_log' || table === 'ss_activities') return Promise.resolve(null); // dedupe handled by sbUploadMissing
  var filter = null;
  if (table === 'ss_fee_structure') {
    var p = entry.key.split('|');
    filter = 'school_id=eq.' + encodeURIComponent(schoolId) + '&cls=eq.' + encodeURIComponent(p[0]) + '&fee_type=eq.' + encodeURIComponent(p[1] || 'Tuition');
  } else if (table === 'ss_attendance') {
    // v110: a delete entry carries no row — parse its key (date|cls|studentId).
    var a = entry.row;
    var aDate = a ? a.date : (entry.key || '').split('|')[0];
    var aCls = a ? a.cls : (entry.key || '').split('|')[1];
    var aStu = a ? a.studentId : (entry.key || '').split('|')[2];
    var sid = aStu && maps.stu[aStu];
    if (!sid || !aDate) return Promise.resolve(null);
    filter = 'school_id=eq.' + encodeURIComponent(schoolId) + '&att_date=eq.' + encodeURIComponent(aDate) + '&cls=eq.' + encodeURIComponent(aCls) + '&student_id=eq.' + encodeURIComponent(sid);
  } else if (table === 'ss_marks') {
    // v110: a delete entry carries no row — parse its key (examId|studentId).
    var m = entry.row;
    var mExam = m ? m.examId : (entry.key || '').split('|')[0];
    var mStu = m ? m.studentId : (entry.key || '').split('|')[1];
    var eid = mExam && maps.exam[mExam], sid2 = mStu && maps.stu[mStu];
    if (!eid || !sid2) return Promise.resolve(null);
    filter = 'school_id=eq.' + encodeURIComponent(schoolId) + '&exam_id=eq.' + encodeURIComponent(eid) + '&student_id=eq.' + encodeURIComponent(sid2);
  } else if (table === 'ss_receipts') {
    filter = 'school_id=eq.' + encodeURIComponent(schoolId) + '&receipt_no=eq.' + encodeURIComponent(entry.key);
  } else {
    filter = 'school_id=eq.' + encodeURIComponent(schoolId) + '&local_id=eq.' + encodeURIComponent(entry.key);
  }
  // v33: receipts carry no local_id, so a row found by receipt_no is
  // only THIS receipt when its content matches — the push entry checks
  // that before patching, so a same-number collision can never
  // overwrite another device's receipt.
  var cols = findCols105; // v105: ss_holidays has no updated_at — see findCols105 above
  // v44: the push guard below must never rename a server row's
  // local_id, so the students lookup also selects the server local_id.
  if (table === 'ss_students') cols = 'id,updated_at,local_id';
  return sbRest('GET', table + '?select=' + cols + '&' + filter, token).then(function (r) {
    if (r.ok && Array.isArray(r.data) && r.data.length) return r.data[0];
    // v44: students have natural unique keys — a row that exists under
    // a different local_id (same admission_no/enr, same school) is THIS
    // student, not a new one. Without this fallback the push POSTs a
    // duplicate and 409s on ss_students_school_id_admission_no_key.
    // Delete entries never adopt (students are soft-deleted only).
    if (table !== 'ss_students' || entry.op === 'delete') return null;
    return sbSyncFindStudentByNumber(entry, token, schoolId);
  });
  }
  if (!known) return byNaturalKey();
  return sbRest('GET', table + '?select=' + findCols105 + '&id=eq.' + encodeURIComponent(known), token).then(function (r) {
    if (r.ok && Array.isArray(r.data) && r.data.length) return r.data[0];
    return byNaturalKey();
  });
}

// v44: the server student with the same admission_no (then enr) in this
// school. Returns the row with _adoptedByNaturalKey set, or null. The
// push adopts such a row by PATCH (never a duplicate POST) and never
// sends local_id, so the server row keeps its own identity.
function sbSyncFindStudentByNumber(entry, token, schoolId) {
  var row = entry.row || {};
  // v45: a demo-seed row is never adopted — the live flood renamed the
  // real V21 Test Kumar row to the seed name "Aarav Verma" exactly
  // here, by adopting the server row under the seed row's admission_no
  // and PATCHing the seed name onto it.
  if (sbIsSeedRow('ss_students', row)) return Promise.resolve(null);
  var adm = row.admissionNo || row.admission_no || '';
  var enr = row.enr || '';
  function byAdm() {
    if (!adm) return Promise.resolve(null);
    return sbRest('GET', 'ss_students?select=id,updated_at,local_id&school_id=eq.' + encodeURIComponent(schoolId) + '&admission_no=eq.' + encodeURIComponent(adm), token).then(function (r) {
      if (r.ok && Array.isArray(r.data) && r.data.length) { r.data[0]._adoptedByNaturalKey = true; return r.data[0]; }
      return null;
    });
  }
  return byAdm().then(function (found) {
    if (found) return found;
    if (!enr) return null;
    return sbRest('GET', 'ss_students?select=id,updated_at,local_id&school_id=eq.' + encodeURIComponent(schoolId) + '&enr=eq.' + encodeURIComponent(enr), token).then(function (r2) {
      if (r2.ok && Array.isArray(r2.data) && r2.data.length) { r2.data[0]._adoptedByNaturalKey = true; return r2.data[0]; }
      return null;
    });
  });
}
// v133: an attendance delete fires only for a deliberate clear. The sync
// diff infers a delete whenever the local row is missing while the snapshot
// still holds the key — but a mark can be locally missing for non-deliberate
// reasons (a previous pull dropped it on snapshot grounds, a stale tab's
// in-memory db, a login that loaded a db from before the mark was saved),
// and the flush then deletes the live server row (live 15 Nov 2026: both
// v131 marks vanished from the server, repeatedly, although nobody cleared
// them). The only paths that deliberately delete a local mark write a
// matching audit row synchronously before saveDB (clearAttMark /
// clearAttDay / class rename), so the flush requires one before it will
// DELETE an ss_attendance row. A blocked delete is drained as a no-op (the
// v128 shape) so the stale entry and its queue-time tombstone are cleared
// and the next pull restores the mark. Failure mode is safe: if the audit
// row was pruned (logAudit caps at 200 rows) the clear simply does not
// stick and the mark comes back — the user clears it again.
function sbSyncAttendanceDeleteAllowed(key) {
  var parts = String(key || '').split('|');
  if (parts.length !== 3) return false;
  var date133 = parts[0], cls133 = parts[1];
  var rows133 = db.auditLog || [];
  for (var i133 = 0; i133 < rows133.length; i133++) {
    var a133 = rows133[i133] || {};
    var det133 = String(a133.details || '');
    if (a133.action === 'Attendance mark removed') {
      // v134: match on action + class + date, not the exact details
      // string — the recorded name can drift from the current student
      // name (a rename, or a stale local copy), and an exact-name
      // mismatch must not veto a deliberate clear (live 15 Nov: three
      // clears were logged yet the mark kept coming back). The
      // class+date marker is the same strength as the 'Attendance
      // cleared' whole-day row below.
      if (det133.indexOf(' \u2022 Class ' + cls133 + ' \u2022 ' + date133) !== -1) return true;
    }
    if (a133.action === 'Attendance cleared' && det133.indexOf('Class ' + cls133 + ' \u2022 ' + date133) !== -1) return true;
    if (a133.action === 'Class renamed' && det133.indexOf(cls133 + ' \u2192 ') === 0) return true;
  }
  return false;
}
function sbSyncPushEntry(entry, token, schoolId, maps, uid, batch) {
  // Pushes ONE outbox entry. Returns {pushed, conflict, skipped, keep, hash}.
  // conflict: the server copy is newer — the entry is dropped and the
  // next pull restores the server version. keep: the row cannot be
  // pushed yet (a parent has no server id) — it stays queued.
  // v53: batch is the per-table server rows fetched once per flush pass
  // (select=*). When provided, the find runs in memory instead of a GET
  // per entry, and a row whose content is already on the server
  // resolves WITHOUT a write. When the batch has no row the live
  // sbSyncFindServerRow still runs (a row created mid-pass is not in
  // the batch). The 5-arg call shape is unchanged — the v51 harness
  // tests call this directly without batch.
  // v45: a queued demo-seed entry is dropped as skipped, never pushed —
  // the live flood's outbox held one entry per seed row and the flush
  // POSTed them one by one for minutes. Skipped (not kept) so the
  // outbox drains and the cycle can reach synced.
  var table = entry.table;
  if (sbIsSeedEntry(table, entry)) return Promise.resolve({ pushed: false, skipped: true });
  if (entry.op === 'delete') {
    // v128: a delete whose server row is already gone IS a success, not a skip.
    // The old `skipped` return removed the outbox entry but left the queue-time
    // tombstone in place (added when the delete was queued, v105 guard) — so any
    // row that later appeared under the same key was re-deleted via tombRequeue106
    // (live 14 Nov: the restored Dec fee record and both attendance rows were
    // deleted within ~75s of being re-created, while a fresh Nov fee record
    // survived; the harness repro proved the tombstone, not the snapshot key,
    // is the killer). Returning pushed:true runs the flush's SnapDelete cleanup
    // and, via the noOpDelete128 flag, removes the queue-time tombstone: a phantom
    // delete must not block a later legitimate re-creation under the same key.
    // Only when the find cannot even run (attendance/marks with an unmapped parent
    // id) is it still a skip — the row may still exist, so the snapshot key must stay.
    var delResolvable128 = true;
    if (table === 'ss_attendance') { var ak128 = String(entry.key || '').split('|'); if (!ak128[0] || !ak128[2] || !maps.stu[ak128[2]]) delResolvable128 = false; }
    if (table === 'ss_marks') { var mk128 = String(entry.key || '').split('|'); if (!mk128[0] || !maps.exam[mk128[0]] || !mk128[1] || !maps.stu[mk128[1]]) delResolvable128 = false; }
    // v131: a delete is stale when the local db still has the row — it was
    // re-created locally (or never actually deleted) after the entry was
    // queued. A legitimate delete has no local row, so it still runs.
    // Return the v128 no-op shape so the flush clears the snapshot key
    // AND removes the queue-time tombstone.
    if (sbSyncLocalRow(entry)) return Promise.resolve({ pushed: true, noOpDelete128: true });
    var delRow = batch ? sbSyncFindFromBatch(batch, table, entry, schoolId, maps, uid) : null;
    var delP = delRow ? Promise.resolve(delRow) : sbSyncFindServerRow(table, entry, token, schoolId, maps, uid);
    return delP.then(function (row) {
      if (!row) return delResolvable128 ? { pushed: true, noOpDelete128: true } : { pushed: false, skipped: true };
      // v132: a Collected fee record is the payment's evidence (tied to a
      // receipt) — the UI (deleteFeeRecord) only ever deletes PENDING
      // records, so a sync delete entry for a Collected fee is necessarily
      // stale/spurious (a stale tab's diff, or a pull that dropped the
      // local row). Never delete it from the server; same v128 no-op
      // shape (clears the snapshot key + removes the queue-time
      // tombstone). Only when the status is available (the batch path,
      // select=*); the non-batch find (findCols105 = id,updated_at) has
      // no status, so the guard is skipped there — same limitation as
      // the v131 created_at guard.
      if (table === 'ss_fee_records' && row.status === 'Collected') return { pushed: true, noOpDelete128: true };
      // v134: the v133 audit check runs FIRST — a delete the audit log
      // proves deliberate (a clearAttMark / clearAttDay / class-rename
      // row for this class+date) skips the v131 timestamp veto below.
      // The veto exists for STALE deletes, but a delete entry re-queued
      // over an older one inherits the EARLIEST `at` (sbOutboxAdd: a
      // row-less delete always looks "unchanged"), so a stale entry in
      // a long-lived outbox made the veto fire on a legitimate clear —
      // live 15 Nov: three logged clears never deleted the server row
      // and the mark kept coming back. A proven-deliberate delete is
      // not stale by construction. When the audit does NOT prove it,
      // the v131 veto still applies first, then the v133 block.
      var attAllowed134 = (table === 'ss_attendance') && sbSyncAttendanceDeleteAllowed(entry.key);
      // v131: a delete is stale when the server row was created AFTER the
      // delete entry was queued (row.created_at > entry.at, STRICT — no
      // tolerance: a stale tab's re-POST sits seconds before the re-queued
      // delete's `at`, so any tolerance would spare the v106 zombie) — the
      // row is a re-creation, not the deleted original. Only when
      // created_at is available (the batch path, select=*); the non-batch
      // find path (findCols105 = id,updated_at) has no created_at, so the
      // guard is skipped there. Same v128 no-op shape. Skipped for an
      // audit-proven delete (attAllowed134, v134 above).
      if (row.created_at && entry.at && !attAllowed134 && !entry.directDelete) { var created131 = Date.parse(row.created_at); var queued131 = Date.parse(entry.at); if (!isNaN(created131) && !isNaN(queued131) && created131 > queued131) return { pushed: true, noOpDelete128: true }; }
      // v133: an attendance delete fires only for a deliberate clear
      // (sbSyncAttendanceDeleteAllowed) — a mark that is locally missing
      // for any other reason must not delete the live server row. Same
      // v128 no-op shape (clears the snapshot key + removes the
      // queue-time tombstone) so the next pull restores the mark.
      if (table === 'ss_attendance' && !attAllowed134) return { pushed: true, noOpDelete128: true };
      return sbRest('DELETE', table + '?id=eq.' + encodeURIComponent(row.id), token, undefined, 'return=minimal').then(function (r) {
        if (!r.ok) throw new Error('delete-' + table + '-' + (r.status || 'fail'));
        return { pushed: true };
      });
    });
  }
  // Append-only logs dedupe by their natural key, exactly like migration.
  if (table === 'ss_audit_log' || table === 'ss_activities') {
    var logRow = sbSyncMapRow(table, entry.row, schoolId, maps, db);
    var cols = table === 'ss_audit_log' ? 'ts,actor,action,details,local_id' : 'title,sub,local_id';
    var keyFn = table === 'ss_audit_log' ? sbAuditKey : sbActivityKey;
    // v53: with a batch, dedupe against the already-fetched rows — no
    // GET per log entry — and POST only when the row is missing.
    if (batch) {
      var bRows53 = batch[table] || [];
      var logKey53 = keyFn(logRow);
      for (var li53 = 0; li53 < bRows53.length; li53++) { if (keyFn(bRows53[li53]) === logKey53) return Promise.resolve({ pushed: true, hash: JSON.stringify(logRow) }); }
      return sbRest('POST', table, token, logRow, 'return=representation').then(function (r) {
        if (!r.ok) throw new Error('post-' + table + '-' + (r.status || 'fail'));
        return { pushed: true, hash: JSON.stringify(logRow) };
      });
    }
    return sbUploadMissing(token, schoolId, table, cols, [logRow], keyFn).then(function () {
      return { pushed: true, hash: JSON.stringify(logRow) };
    });
  }
  // School row: PATCH by id (it always exists by the time we sync).
  if (table === 'ss_schools') {
    var payload = sbSyncSchoolPayloadFromParts(entry.row.profile, entry.row.feeExtras, entry.row.admCounter, entry.row.receiptCounter);
    var schRow = batch ? sbSyncFindFromBatch(batch, table, entry, schoolId, maps, uid) : null;
    var schP = schRow ? Promise.resolve(schRow) : sbSyncFindServerRow(table, entry, token, schoolId, maps, uid);
    return schP.then(function (row) {
      // v148 (bug 4): identical content is never a conflict — the live
      // Settings page showed 21 "conflicts" whose local and server
      // amounts were byte-identical. Check content BEFORE the
      // last-write-wins timestamp, so a server row touched after the
      // entry was queued (re-queued with an old `at`, or written back
      // by a pull) does not flag when nothing actually differs.
      // v53: the school row is re-queued on every profile/counter
      // change, but its content is usually already on the server —
      // skip the PATCH when the full batch row matches.
      if (schRow && sbSyncRowSameAsServer(payload, schRow, 'ss_schools')) return { pushed: true, hash: JSON.stringify(payload) };
      if (row && row.updated_at && entry.at && new Date(row.updated_at) > new Date(entry.at)) {
        // No batch row: the live find only carried id+updated_at, so
        // fetch the full row before calling it a conflict.
        if (!schRow) return sbSyncFullRow148(table, row.id, schoolId, token).then(function (full) {
          if (full && sbSyncRowSameAsServer(payload, full, 'ss_schools')) return { pushed: true, hash: JSON.stringify(payload) };
          return { pushed: false, conflict: true, serverRow: row };
        });
        return { pushed: false, conflict: true, serverRow: row }; // v107: the record needs the server row for the conflicts view
      }
      return sbRest('PATCH', 'ss_schools?id=eq.' + encodeURIComponent(schoolId), token, payload, 'return=minimal').then(function (r) {
        if (!r.ok) throw new Error('patch-ss_schools-' + (r.status || 'fail'));
        return { pushed: true, hash: JSON.stringify(payload) };
      });
    });
  }
  // Map the queued local row fresh: foreign keys resolve against the
  // current id maps, so a student pushed earlier in this same flush
  // already has its server id.
  var payload2 = sbSyncMapRow(table, entry.row, schoolId, maps, db);
  if (!payload2) return Promise.resolve({ pushed: false, skipped: true });
  // v51: a row whose parent has no server id yet waits — but ONLY
  // while its local row still exists. Once the local row is gone the
  // parent can never resolve (a fresh student/exam never reuses a
  // dead local id), so waiting keeps the entry queued forever and
  // the flush can never write 'synced' — live v50: the status stayed
  // 'Backup pending' for 6 minutes although every upload succeeded,
  // because the flush ends sbSetStatus(left ? 'pending' : 'synced')
  // and the cycle tail only writes 'synced' on an empty outbox. A
  // vanished local row drops as skipped: the row is already gone,
  // so nothing is lost by dropping its entry. The quarantine cannot
  // save such an entry either — sbIsSeedStudentId needs the local
  // row to prove seedness, and the row is gone.
  if (!sbSyncPayloadReady(table, payload2)) {
    if (!sbSyncLocalRow(entry)) return Promise.resolve({ pushed: false, skipped: true });
    return Promise.resolve({ pushed: false, skipped: true, keep: true });
  }
  // v53: the batched find runs in memory when the row is in the pass
  // batch; a batch miss falls back to the live find (a row created
  // mid-pass is not in the batch). Only a batch row is a FULL row, so
  // only it can prove the content is already on the server.
  var batchRow53 = batch ? sbSyncFindFromBatch(batch, table, entry, schoolId, maps, uid) : null;
  var findP53 = batchRow53 ? Promise.resolve(batchRow53) : sbSyncFindServerRow(table, entry, token, schoolId, maps, uid);
  return findP53.then(function (row) {
    if (row) {
      // v33: a receipt found by number is only patched when its content
      // matches this receipt — same number, different receipt is a
      // collision, and the entry stays queued for the repair pass.
      // v51: the repair pass can only re-number a receipt that still
      // exists locally. When the local receipt is gone the server row
      // wins — drop the entry instead of keeping it forever (the same
      // stuck-outbox trap as the zombie attendance above: the flush
      // never drains, so the status never reaches 'synced').
      if (table === 'ss_receipts' && !sbReceiptSameServer(row, payload2)) {
        // v51: the repair pass can only re-number a receipt that
        // still exists locally AND still carries this entry's content.
        // A queued entry for a number whose local row is gone — or
        // whose local row is a DIFFERENT receipt sharing the number
        // (the server's row, pulled down into the mirror) — is a
        // phantom the repair can never see: drop it instead of
        // keeping it forever. Only a live local receipt with matching
        // content keeps waiting for the repair pass.
        var localRc51 = sbSyncLocalRow(entry);
        if (localRc51 && sbReceiptSame(localRc51, entry.row || {})) return { pushed: false, skipped: true, keep: true };
        return { pushed: false, skipped: true };
      }
      // v148 (bug 4): identical content is never a conflict — check
      // BEFORE the last-write-wins timestamp (see the ss_schools
      // branch above). The receipt collision check above still runs
      // first, so a same-number different receipt never resolves as
      // identical.
      // v53: identical content already on the server — resolve WITHOUT
      // a PATCH. The id map is set exactly as the PATCH branch sets
      // it, so the next pull/find sees the same server id.
      if (batchRow53 && sbSyncRowSameAsServer(payload2, batchRow53, table)) {
        sbSrvIdSet(uid, table, entry.key, batchRow53.id);
        if (batchRow53._adoptedByNaturalKey && batchRow53.local_id) sbSrvIdSet(uid, table, batchRow53.local_id, batchRow53.id);
        return { pushed: true, hash: JSON.stringify(payload2), serverRow: batchRow53 }; // v127: the flush needs the server row to guard the local-row sync
      }
      // Last-write-wins: a newer server copy beats this local change.
      if (row.updated_at && entry.at && new Date(row.updated_at) > new Date(entry.at)) {
        // No batch row: the live find only carried id+updated_at, so
        // fetch the full row before calling it a conflict.
        if (!batchRow53) return sbSyncFullRow148(table, row.id, schoolId, token).then(function (full) {
          if (full && sbSyncRowSameAsServer(payload2, full, table)) { sbSrvIdSet(uid, table, entry.key, row.id); return { pushed: true, hash: JSON.stringify(payload2), serverRow: full }; }
          return { pushed: false, conflict: true, serverRow: row };
        });
        return { pushed: false, conflict: true, serverRow: row }; // v107: the record needs the server row for the conflicts view
      }
      // v44: a student found by admission_no/enr (not by local_id) is
      // THIS student under a stale local id — PATCH it, but never send
      // local_id: overwriting the server row's local_id with the stale
      // one would rename the server identity, and the next pull would
      // bring the row back as a second local student. The hash stays
      // the full payload's, so the queued local row is seen as synced
      // (its content is on the server; the server owns the identity).
      var patchPayload = payload2;
      if (row._adoptedByNaturalKey) {
        patchPayload = Object.assign({}, payload2);
        delete patchPayload.local_id;
      }
      // v127: snapshot the pre-push server row BEFORE the PATCH — the
      // row object may be a live reference to the store (the harness mock
      // mutates it in place on PATCH), so returning it directly would hand
      // the flush a post-push row and the guard below would compare the
      // stale local row against the already-edited server row and skip
      // the sync every time. A deep copy is a true pre-push snapshot.
      var preRow53 = row ? JSON.parse(JSON.stringify(row)) : null;
      return sbRest('PATCH', table + '?id=eq.' + encodeURIComponent(row.id), token, patchPayload, 'return=minimal').then(function (r) {
        if (!r.ok) throw new Error('patch-' + table + '-' + (r.status || 'fail'));
        sbSrvIdSet(uid, table, entry.key, row.id);
        if (row._adoptedByNaturalKey && row.local_id) sbSrvIdSet(uid, table, row.local_id, row.id);
        return { pushed: true, hash: JSON.stringify(payload2), serverRow: preRow53 }; // v127: the flush needs the PRE-push server row to guard the local-row sync
      });
    }
    return sbRest('POST', table, token, payload2, 'return=representation').then(function (r) {
      if (!r.ok) throw new Error('post-' + table + '-' + (r.status || 'fail'));
      var created = Array.isArray(r.data) && r.data[0];
      if (created && created.id) sbSrvIdSet(uid, table, entry.key, created.id);
      return { pushed: true, hash: JSON.stringify(payload2) };
    });
  });
}
function sbSyncFlushWithToken(act, tok) {
  // Pushes the whole outbox, in queue order, in dependency-safe passes:
  // a pass can unlock rows whose foreign keys only resolved in this same
  // flush (a fee record queued before its student got a server id).
  // A failed entry stops the pass; the rest stays queued for the next
  // login / reconnect. Nothing is ever dropped except pushed, skipped
  // (already gone / superseded) and conflict (server wins) entries.
  // v53: the pass is BATCHED — one select=* GET per table that has
  // entries, all in parallel, then the entries' writes run in parallel
  // chunks of 6. The old sequential shape cost 2 round-trips per entry
  // (find GET + POST/PATCH): a legacy outbox of ~30 entries was ~60
  // round-trips per pass, up to 3 passes — 45–75s at 250–400ms per
  // round-trip, which is exactly the live v52 "Syncing…" minute. The
  // batched pass costs ~1 round-trip for the finds + ~1 for the writes.
  var passes = 0;
  var pushedTotal = 0, conflicts = 0;
  var flushT0 = Date.now();
  var flushCalls0 = sbSyncRestCalls;
  function pass() {
    passes++;
    var outbox = sbOutboxLoad(act.uid);
    if (!outbox.length) return Promise.resolve({ done: true, pushed: pushedTotal, conflicts: conflicts });
    // B10: passes exhausted with entries still queued is NOT done — the
    // outbox still has work. Callers (and the status line) must see
    // done:false with the leftover count, never done:true.
    if (passes > 3) return Promise.resolve({ done: false, reason: 'passes-exhausted', pushed: pushedTotal, conflicts: conflicts, leftover: outbox.length });
    var schoolId = (sbServerSchoolMap()[act.account.uid]) || null;
    if (!schoolId) return Promise.resolve({ done: false, reason: 'no-server-school' });
    var maps = sbSyncBuildMaps(db, act.uid);
    // One find GET per table, in parallel — the batch for this pass.
    // Phase 3 (v64 follow-up): the batch fetch used to be a single
    // unpaged GET, so a table over the server's default row cap came
    // back truncated and every missing row fell through to a per-entry
    // live GET. sbFetchAllPages returns the same {ok, data} shape,
    // paged with a keyset cursor, so the batch is complete.
    var tables53 = [];
    outbox.forEach(function (e) { if (tables53.indexOf(e.table) === -1) tables53.push(e.table); });
    return Promise.all(tables53.map(function (tb) {
      // The .catch keeps the old failure shape: a failed batch fetch
      // yields an empty batch and the per-entry live GET fallback
      // still runs (sbFetchAllPages throws on a read error instead of
      // returning {ok:false}).
      return sbFetchAllPages(tb, '*', schoolId, tok).then(function (r) {
        return { table: tb, rows: (r.ok && Array.isArray(r.data)) ? r.data : [] };
      }).catch(function () { return { table: tb, rows: [] }; });
    })).then(function (fetched) {
      var batch = {};
      fetched.forEach(function (f) { batch[f.table] = f.rows; });
      var pushedThisPass = 0;
      var failed53 = null; // first failed entry: stops later chunks
      var chunks53 = [];
      for (var ci53 = 0; ci53 < outbox.length; ci53 += 6) chunks53.push(outbox.slice(ci53, ci53 + 6));
      var chain = Promise.resolve();
      chunks53.forEach(function (chunk) {
        chain = chain.then(function () {
          if (failed53) return; // a failure in an earlier chunk stops the pass
          return Promise.all(chunk.map(function (entry) {
            // The row vanished locally since it was queued and its table
            // never propagates deletes: drop the stale entry (the next pull
            // restores the row from the server). v34 (P1-1): the entry's own
            // queued copy is good enough — a pull that wiped the local row
            // (e.g. an upload failure) must NOT also drop the queued entry
            // that would have re-uploaded it.
            if (entry.op === 'upsert' && !sbSyncLocalRow(entry) && !entry.row) { sbOutboxRemove(act.uid, entry); return null; }
            return sbSyncPushEntry(entry, tok, schoolId, maps, act.uid, batch).then(function (r) {
              return { entry: entry, r: r };
            }).catch(function (err) {
              return { entry: entry, err: err };
            });
          })).then(function (chunkResults) {
            chunkResults.forEach(function (cr) {
              if (!cr) return;
              if (cr.err) { if (!failed53) failed53 = cr; return; }
              var r = cr.r, entry = cr.entry;
              if (r.pushed) {
                pushedThisPass++; pushedTotal++;
                if (r.hash) sbSyncSnapSet(act.account.uid, entry.table, entry.key, r.hash);
                // v127: the push just put entry.row on the server, so the
                // local mirror must become entry.row too — but ONLY when
                // the local row is still the old server version the pull
                // overwrote it with. A newer local edit (made mid-pass)
                // differs from the old server row, so the guard skips
                // the overwrite and the end-of-pass re-diff re-queues
                // it. Without this, the re-diff sees local (server
                // version) != snapshot (pushed version) and re-queues
                // the server version, so pass 2 PATCHes it right back
                // over the server (live 14 Nov: a notice edit reverted;
                // the v108 Keep-mine fix did this for conflicts only).
                if (entry.op === 'upsert' && entry.row && r.serverRow) {
                  var cur127 = sbSyncLocalRow(entry);
                  if (cur127) {
                    var curPayload127 = sbSyncMapRow(entry.table, cur127, schoolId, maps, db);
                    if (curPayload127 && sbSyncRowSameAsServer(curPayload127, r.serverRow, entry.table)) sbSyncSetLocalRow(entry.table, entry.key, entry.row);
                  }
                }
                if (entry.op === 'delete') { sbSyncSnapDelete(act.account.uid, entry.table, entry.key); if (r.noOpDelete128) sbTombRemove(act.uid, entry.table, entry.key); else sbTombAdd(act.uid, entry.table, entry.key); } // v105: the delete leaves the outbox here — the tombstone is what stops another tab re-uploading it; v128: a no-op delete (the row was already gone) clears the snapshot key and REMOVES the queue-time tombstone (added when the delete was queued) — a phantom delete must not block a later legitimate re-creation under the same key
                sbOutboxRemove(act.uid, entry);
                maps = sbSyncBuildMaps(db, act.uid); // fresh ids for the next chunk
              } else if (r.conflict) {
                conflicts++;
                sbSyncRecordConflict(act, entry, r); // v107: record it — the admin resolves it in Settings
                sbSyncSnapSetFromLocalRow(act.account.uid, entry, schoolId, maps);
                sbOutboxRemove(act.uid, entry);
              } else if (r.skipped && !r.keep) {
                sbOutboxRemove(act.uid, entry);
              }
            });
          });
        });
      });
      return chain.then(function () {
        if (failed53) {
          // v33: the failed entry stays queued WITH the reason, so a local
          // row is never silently lost and the next cycle can repair it
          // (e.g. a 409 unique-constraint failure on a colliding number).
          var list = sbOutboxLoad(act.uid);
          list.forEach(function (e2) { if (e2.table === failed53.entry.table && e2.key === failed53.entry.key) e2.failReason = (failed53.err && failed53.err.message) || 'error'; });
          sbOutboxSave(act.uid, list);
          return { done: false, reason: 'error', detail: (failed53.err && failed53.err.message) || 'error', pushed: pushedTotal };
        }
        // B10: a pass that pushed nothing and resolved no conflicts made
        // no progress — the entries left are still waiting (e.g. a parent
        // with no server id yet). done:true only when the outbox is
        // really empty; otherwise report the stall with the leftover.
        if (!pushedThisPass && !conflicts) {
          var leftStalled = sbOutboxLoad(act.uid).length;
          if (!leftStalled) return { done: true, pushed: pushedTotal, conflicts: conflicts };
          return { done: false, reason: 'stalled', pushed: pushedTotal, conflicts: conflicts, leftover: leftStalled };
        }
        // New rows may have become mappable: re-diff and loop.
        var n = sbSyncQueueDiff();
        if (n) return pass();
        // B10: same outbox-empty guard as the stalled path — the re-diff
        // should have looped while anything remained, but done:true must
        // never be returned with entries still queued.
        var leftFinal = sbOutboxLoad(act.uid).length;
        if (leftFinal) return { done: false, reason: 'stalled', pushed: pushedTotal, conflicts: conflicts, leftover: leftFinal };
        return { done: true, pushed: pushedTotal, conflicts: conflicts };
      });
    }).catch(function (err53) {
      // A batch GET (or the re-diff) failed: the outbox stays queued and
      // the cycle reports the failure, exactly like the old sequential
      // pass's catch. Nothing is dropped.
      return { done: false, reason: 'error', detail: (err53 && err53.message) || 'error', pushed: pushedTotal };
    });
  }
  return pass().then(function (r) {
    var left = sbOutboxLoad(act.uid).length;
    if (r.done) {
      sbSetStatus(left ? 'pending' : 'synced');
    } else if (r.reason === 'passes-exhausted' || r.reason === 'stalled') {
      // B10: a stalled flush is not a failure — entries are still waiting
      // (nothing errored), so the line stays "pending", never "failed".
      sbSetStatus(left ? 'pending' : 'synced');
    } else {
      sbSetStatus('failed', r.detail || '');
      sbSyncFailToastOnce(); // B6 (M-22): a background flush failure toasts once per episode (not while logging out)
    }
    // v53 diag: the flush's real cost, read by Settings "Sync details".
    // v149: conflicts is the RECORDED total (sbSyncRecordedConflictCount),
    // not this flush's newly recorded count — the heading above the
    // line shows the same total, and the two must agree.
    sbSyncDiagSet({ lastFlush: { at: new Date().toISOString(), ms: Date.now() - flushT0, pushed: r.pushed || 0, conflicts: sbSyncRecordedConflictCount(), leftover: left, calls: sbSyncRestCalls - flushCalls0 } });
    sbSyncDetailsRefresh();
    return r;
  });
}
function sbSyncFlushNow() {
  // Push-only flush (no pull): what the debounced post-save timer and
  // the tests call. Serialised through the sync lock.
  var act = sbSyncActive();
  if (!act) return Promise.resolve({ done: false, reason: 'no-session' });
  if (!sbIsOnline()) { sbSetStatus('pending'); return Promise.resolve({ done: false, reason: 'offline' }); }
  return sbSyncWithLock(function () {
    return sbGetValidToken().then(function (tok) {
      if (!tok) { sbSetStatus(sbSessionExpired ? 'session-expired' : 'offline'); return { done: false, reason: 'no-token' }; }
      // Perf (v154) guard: a save made <600 ms earlier deferred its
      // diff to the debounced cycle — run it now, so this push-only
      // flush (logout / Back Up Now) pushes the latest change instead
      // of missing it. No-op when nothing was deferred.
      sbSyncCatchUpDiff();
      return sbSyncFlushWithToken(act, tok);
    });
  });
}
function sbSyncGuardHit(d, byTable) {
  // Guard (a): the school never migrated and the server is empty for a
  // table that has local rows. Returns the first such table, or null.
  // Fee structure is excluded: local defaults always exist and are not
  // user data, so an empty server structure is normal for a fresh school.
  // v45: the counts are the REAL rows only (sbLocalCountsReal) — demo
  // seed rows must never trip the guard, or the migration it demands
  // can never complete and the pull never runs.
  var rc45 = sbLocalCountsReal(d);
  var checks = [
    ['ss_students', rc45.students], ['ss_teachers', rc45.teachers],
    ['ss_exams', rc45.exams], ['ss_fee_records', rc45.feeRecords],
    ['ss_attendance', rc45.attendance],
    // v39: only numbered receipts — a numberless offline receipt can
    // never be on the server and must not trip the migration guard.
    ['ss_receipts', rc45.receipts],
    ['ss_marks', rc45.marks], ['ss_homework', rc45.homework],
    ['ss_notices', rc45.notices], ['ss_holidays', rc45.holidays], ['ss_timetable', rc45.timetable], ['ss_online_tests', rc45.onlineTests], ['ss_test_submissions', rc45.testSubmissions], ['ss_admission_requests', (d.admissionRequests || []).length]
  ];
  for (var i = 0; i < checks.length; i++) {
    if (checks[i][1] > 0 && !(byTable[checks[i][0]] || []).length) return checks[i][0];
  }
  return null;
}
function sbSyncPullRun(account, sbUid, token, serverSchoolId) {
  // v33 merge pull: server rows come in, but a local row that has not
  // reached the server yet is KEPT (never wiped by the pull) — see
  // sbApplyServerRows. The guard refuses the pull when the school never
  // migrated and the server is empty for a table with local rows (the
  // caller then runs the migration upload instead). Audit log /
  // activities are NOT pulled (append-only; the push uploads new
  // entries, the server keeps them).
  if (!account || account.role !== 'school') return Promise.resolve({ done: false, reason: 'not-school' });
  if (!token) return Promise.resolve({ done: false, reason: 'no-token' });
  if (!sbIsOnline()) return Promise.resolve({ done: false, reason: 'offline' });
  var d = db;
  var idP = serverSchoolId ? Promise.resolve(serverSchoolId)
    : sbGetServerSchoolId(sbUid, token).then(function (row) { return row ? row.id : null; });
  return idP.then(function (sid) {
    if (!sid) return { done: false, reason: 'no-server-school' };
    var tables = ['ss_fee_structure', 'ss_students', 'ss_teachers', 'ss_staff', 'ss_classes', 'ss_exams', 'ss_fee_records', 'ss_attendance', 'ss_receipts', 'ss_marks', 'ss_homework', 'ss_notices', 'ss_holidays', 'ss_timetable', 'ss_online_tests', 'ss_test_submissions', 'ss_admission_requests']; // v90: ss_staff joins the pull (the staff list mirrors the server); v119: ss_classes joins it too // tt: ss_timetable joins it too (SQL 55) // v191: online tests & submissions join pull (SQL 72)
    var gets = [sbRest('GET', 'ss_schools?select=*&id=eq.' + encodeURIComponent(sid), token)];
    tables.forEach(function (t) { gets.push(sbFetchAllPages(t, '*', sid, token)); });
    return Promise.all(gets).then(function (res) {
      var i;
      for (i = 0; i < res.length; i++) if (!res[i].ok || !Array.isArray(res[i].data)) throw new Error('read-failed');
      var schoolRow = (res[0].data && res[0].data[0]) || null;
      var byTable = {};
      tables.forEach(function (t, j) { byTable[t] = res[j + 1].data; });
      if (!sbLoadMig(sbUid)) {
        var guardHit = sbSyncGuardHit(d, byTable);
        if (guardHit) return { done: false, reason: 'needs-migration', detail: guardHit };
      }
      var snapBefore43 = sbSnapLoad(account.uid);
      sbSyncApplying = true;
      var applied, snapAfter43;
      try {
        applied = sbApplyServerRows(d, schoolRow, byTable, account, sid);
        snapAfter43 = sbSyncSnapshotRefresh(d, account, applied);
      } finally {
        sbSyncApplying = false;
      }
      saveDB(d);
      // v43: a pull that changed nothing must not re-render the page.
      // Every 30s tick / focus event ran a pull, and every pull called
      // renderApp() unconditionally — a tap landing on a node the
      // re-render replaces between touchstart and click is swallowed
      // (live v42: the Dec receipt link's first tap did nothing, the
      // second opened it). The snapshot hashes are content-based, so
      // an unchanged snapshot means the visible data is unchanged and
      // the current DOM stays valid. A pull that DID change data still
      // re-renders, exactly as before.
      if (JSON.stringify(snapBefore43) !== JSON.stringify(snapAfter43)) renderApp();
      return { done: true, reason: 'ok', schoolId: sid, counts: sbLocalCounts(d) };
    });
  }).catch(function (err) {
    return { done: false, reason: 'error', detail: (err && err.message) || 'error' };
  });
}
/* ================= v33: atomic server-side numbering =================
   The live bug (9 Nov 2026, VM School): the phone added Ankit Kumar
   (ADM-2025-001 / ENR-001); the laptop, whose local store was empty,
   minted ADM-2025-001 / ENR-001 for a new student too. The server
   rejected the laptop's POST (unique (school_id, admission_no) and
   unique (school_id, enr)), the student never reached the server, and
   a server-wins pull then WIPED the laptop-only student — the record
   existed nowhere. Two fixes, both in this version:
   (1) NUMBERING: for a school logged in via Supabase, admission and
   receipt numbers come from the server, through the existing atomic
   RPCs ss_next_adm_no / ss_next_receipt_no (01_schema.sql; both
   SECURITY DEFINER, ownership-checked, granted to authenticated in
   02_rls.sql — no new SQL file is needed). The local counters stay
   only for local-only accounts and as a display fallback. The RPC
   alone is not enough: the live server counter (1) sat BEHIND the
   highest used number (001 taken), so the RPC re-mints a taken number
   first — every candidate is checked against the server's taken set
   and the RPC is retried until a free number comes back (mint-until-
   free). ENR has no server counter; it is derived from the ADM
   sequence (ENR-002 for ADM-2025-002), matching the live data.
   (2) REPAIR + NEVER-LOSE: every sync cycle first re-numbers local
   rows that collide with a different server row and mints numbers for
   rows saved while offline (numPending), then uploads, then pulls.
   The pull MERGES instead of replacing: a local row that has not
   reached the server is kept, and the outbox keeps failed entries
   with their reason instead of dropping them.
   Offline: a student/receipt added while offline is saved WITHOUT a
   number (numPending) and minted on the next online cycle — never a
   locally guessed number for a server account, because a guess can
   collide. Local-only accounts keep minting locally, exactly as now,
   and make zero server calls. */
function sbNumSeq(num) {
  var m = /^(?:ADM|RCP)-\d{4}-(\d+)$/.exec(String(num || ''));
  return m ? parseInt(m[1], 10) : 0;
}
function sbEnrFromAdm(admNo) { return 'ENR-' + String(sbNumSeq(admNo)).padStart(3, '0'); }
function sbReceiptSame(a, b) {
  // Same receipt? Server-mapped receipt vs local receipt: number is
  // checked by the caller; content is student name + total + date +
  // month. (Receipts carry no local_id on the server, so content is
  // the only identity available.)
  return (a.name || '') === (b.name || '') && Number(a.total || 0) === Number(b.total || 0)
    && (a.date || '') === (b.date || '') && (a.month || '') === (b.month || '');
}
function sbReceiptSameServer(row, payload) {
  // The server row found by receipt_no is THIS receipt only when its
  // content matches the push payload — same number, different receipt
  // is a collision, and patching it would overwrite another device's
  // receipt.
  if (!row || !payload) return false;
  // v41: an UNKNOWN student_id (no id-map entry yet — the repair runs
  // before the pull that would save the map) is not a DIFFERENT
  // student. Every other field matching means this is the same
  // receipt; treating null as a mismatch minted a new server number
  // for every receipt on every cycle (live: 192 duplicate receipts,
  // the counter climbing 3 per render). When both ids are known they
  // must still agree.
  var idOk = !payload.student_id || String(row.student_id || '') === String(payload.student_id || '');
  return idOk
    && Number(row.total || 0) === Number(payload.total || 0)
    && String(row.receipt_date || '') === String(payload.receipt_date || '')
    && String(row.month || '') === String(payload.month || '')
    && String(row.student_name || '') === String(payload.student_name || '');
}
function sbReceiptContentMatches(srvRow, rc, stuMap, byId) {
  // Does this server receipt hold the same collection as the local
  // receipt — same student, month, total, date and name, and (where
  // both sides carry lines) the same fee type? Used by the
  // adopt-before-mint step: a receipt whose content already exists on
  // the server under another number links to that number instead of
  // minting a duplicate. The fee-type check matters: two genuinely
  // different same-day collections (e.g. Tuition 800 and Transport
  // 800) share every other field and must never be merged.
  // B2: the fee-type check alone cannot tell two same-day same-amount
  // collections of the SAME fee type apart (Tuition 800 paid twice).
  // When both sides carry Collected fee-record ids on their lines
  // (receipts made after the fix stamp them in finishCollectFee),
  // the id sets must agree — two different collections never share
  // a fee record. When either side has no ids (a receipt made
  // before the fix), the field comparison below decides, exactly
  // as before, so old receipts still adopt and merge as they did.
  var srvIds = [];
  (srvRow.lines || []).forEach(function (ln) { if (ln.recordId) srvIds.push(String(ln.recordId)); });
  var rcIds = [];
  (rc.lines || []).forEach(function (ln) { if (ln.recordId) rcIds.push(String(ln.recordId)); });
  srvIds.sort(); rcIds.sort();
  if (srvIds.length && rcIds.length && srvIds.join(',') !== rcIds.join(',')) return false;
  var s = byId[rc.studentId] || {};
  var stuId = (stuMap && stuMap[rc.studentId]) || null;
  var idOk = !stuId || String(srvRow.student_id || '') === String(stuId);
  if (!idOk) return false;
  if (Number(srvRow.total || 0) !== Number(rc.total || 0)) return false;
  if (String(srvRow.receipt_date || '') !== String(rc.date || '')) return false;
  if (String(srvRow.month || '') !== String(rc.month || '')) return false;
  if (String(srvRow.student_name || '') !== String(rc.name || s.name || '')) return false;
  var srvLines = srvRow.lines || [];
  var rcLines = rc.lines || [];
  if (srvLines.length && rcLines.length) {
    var srvTypes = {};
    srvLines.forEach(function (ln) { if (ln.type) srvTypes[ln.type] = true; });
    if (!rcLines.some(function (ln) { return ln.type && srvTypes[ln.type]; })) return false;
  }
  return true;
}
function sbFindReceiptByContent(serverReceipts, rc, stuMap, byId) {
  // The earliest server number holding this receipt's content, or
  // null. Earliest, so a receipt re-numbered by a previous cycle
  // links back to its original number, not to a later duplicate.
  var best = null;
  (serverReceipts || []).forEach(function (r) {
    if (!r.receipt_no) return;
    if (!sbReceiptContentMatches(r, rc, stuMap, byId)) return;
    if (best === null || r.receipt_no < best) best = r.receipt_no;
  });
  return best;
}
function sbReceiptContentKey(rc) {
  // v42: canonical identity of one collection, for collapsing
  // duplicate server rows in the pull mirror: student + month +
  // total + date + name + fee types (when lines exist). Two rows
  // with the same key are the same collection minted twice — the
  // earliest number wins. A genuinely different collection
  // (different total, date or fee type) has a different key and
  // keeps its own row.
  // B2: the fields above cannot tell two genuinely different
  // same-day same-amount collections of the same fee type apart
  // (Tuition 800 paid twice in one day for the same student and
  // month) — they shared one key and collapsed into one receipt.
  // The key now also carries the Collected fee-record ids stamped
  // on the receipt's lines (finishCollectFee): two different
  // collections always paid different fee records, so they never
  // share a key. Receipts made before the fix carry no record ids
  // and fall back to the legacy key, so old receipts (including
  // the v41 duplicates) still collapse exactly as before. The
  // receipt NUMBER sequence is untouched: the key only decides
  // which rows are the same collection, never which number a
  // receipt gets.
  var types = [];
  (rc.lines || []).forEach(function (ln) { if (ln.type) types.push(ln.type); });
  types.sort();
  var ids = [];
  (rc.lines || []).forEach(function (ln) { if (ln.recordId) ids.push(String(ln.recordId)); });
  ids.sort();
  var key = [rc.studentId || '', rc.month || '', Number(rc.total || 0), rc.date || '', rc.name || '', types.join(',')].join('|');
  return ids.length ? key + '|fee:' + ids.join(',') : key;
}
function sbGetSchoolIdForSync(account, sbUid, token) {
  var cached = sbServerSchoolMap()[account.uid];
  if (cached) return Promise.resolve(cached);
  return sbEnsureServerSchool(account, sbUid, token, db);
}
function sbFetchTakenNumbers(token, schoolId) {
  // The numbers already on the server, for the mint-until-free check
  // and the repair pass. Also the server counters and the highest used
  // sequences, for the counter heal.
  return Promise.all([
    sbFetchAllPages('ss_students', 'local_id,admission_no,enr', schoolId, token),
    sbFetchAllPages('ss_receipts', 'receipt_no,student_id,total,receipt_date,student_name,month,lines', schoolId, token),
    sbRest('GET', 'ss_schools?select=adm_counter,receipt_counter&id=eq.' + encodeURIComponent(schoolId), token)
  ]).then(function (res) {
    var students = (res[0].ok && Array.isArray(res[0].data)) ? res[0].data : [];
    var receipts = (res[1].ok && Array.isArray(res[1].data)) ? res[1].data : [];
    var schoolRow = (res[2].ok && Array.isArray(res[2].data) && res[2].data[0]) || null;
    var taken = { adm: {}, enr: {}, rcp: {}, students: students, receipts: receipts,
      admCounter: (schoolRow && schoolRow.adm_counter) || 1, receiptCounter: (schoolRow && schoolRow.receipt_counter) || 1,
      maxAdm: 0, maxRcp: 0 };
    students.forEach(function (r) {
      if (r.admission_no) { taken.adm[r.admission_no] = r.local_id || ''; taken.maxAdm = Math.max(taken.maxAdm, sbNumSeq(r.admission_no)); }
      if (r.enr) taken.enr[r.enr] = r.local_id || '';
    });
    receipts.forEach(function (r) {
      if (r.receipt_no) { taken.rcp[r.receipt_no] = r; taken.maxRcp = Math.max(taken.maxRcp, sbNumSeq(r.receipt_no)); }
    });
    return taken;
  });
}
// Generic mint-with-retry (was 2 nested `tryOnce` copies in sbMintAdmNo /
// sbMintReceiptNo): rpcFn mints one fresh value; while taken(value) is true
// it retries, up to maxAttempts times, then throws exhaustedMsg.
function mintWithRetry(rpcFn, taken, maxAttempts, exhaustedMsg) {
  maxAttempts = maxAttempts || 8;
  var attempts = 0;
  function attempt() {
    attempts++;
    return rpcFn().then(function (val) {
      if (taken(val)) {
        if (attempts >= maxAttempts) throw new Error(exhaustedMsg || 'mint-exhausted');
        return attempt();
      }
      return val;
    });
  }
  return attempt();
}
function sbMintAdmNo(token, schoolId, taken) {
  return mintWithRetry(function () {
    return sbRest('POST', 'rpc/ss_next_adm_no', token, { p_school_id: schoolId }).then(function (r) {
      if (!r.ok || typeof r.data !== 'string' || !r.data) throw new Error('rpc-adm-' + (r.status || 'fail'));
      return r.data;
    });
  }, function (adm) {
    return (taken.adm && taken.adm[adm]) || (taken.enr && taken.enr[sbEnrFromAdm(adm)]);
  }, 8, 'rpc-adm-exhausted').then(function (adm) {
    var enr = sbEnrFromAdm(adm);
    if (taken.adm) taken.adm[adm] = 'minted';
    if (taken.enr) taken.enr[enr] = 'minted';
    return { admissionNo: adm, enr: enr };
  });
}
function sbMintReceiptNo(token, schoolId, takenRcp) {
  return mintWithRetry(function () {
    return sbRest('POST', 'rpc/ss_next_receipt_no', token, { p_school_id: schoolId }).then(function (r) {
      if (!r.ok || typeof r.data !== 'string' || !r.data) throw new Error('rpc-rcp-' + (r.status || 'fail'));
      return r.data;
    });
  }, function (no) {
    return !!(takenRcp && takenRcp[no]);
  }, 8, 'rpc-rcp-exhausted').then(function (no) {
    if (takenRcp) takenRcp[no] = true;
    return no;
  });
}
function sbMintNewStudentNumbers(act) {
  // One fresh (admissionNo, enr) pair from the server for a new student.
  return sbGetValidToken().then(function (tok) {
    if (!tok) throw new Error('no-token');
    return sbGetSchoolIdForSync(act.account, act.uid, tok).then(function (schoolId) {
      if (!schoolId) throw new Error('no-school-id');
      return sbFetchTakenNumbers(tok, schoolId).then(function (taken) {
        return sbMintAdmNo(tok, schoolId, taken);
      });
    });
  });
}
function sbMintNewReceiptNumber(act) {
  return sbGetValidToken().then(function (tok) {
    if (!tok) throw new Error('no-token');
    return sbGetSchoolIdForSync(act.account, act.uid, tok).then(function (schoolId) {
      if (!schoolId) throw new Error('no-school-id');
      return sbFetchTakenNumbers(tok, schoolId).then(function (taken) {
        return sbMintReceiptNo(tok, schoolId, taken.rcp);
      });
    });
  });
}
function sbMintManyAdmNos(token, schoolId, taken, count) {
  // Sequential mints for a bulk import: each mint updates the taken
  // sets, so two rows in the same import never share a number.
  var out = [];
  var chain = Promise.resolve();
  for (var i = 0; i < count; i++) {
    chain = chain.then(function () { return sbMintAdmNo(token, schoolId, taken); }).then(function (nums) { out.push(nums); });
  }
  return chain.then(function () { return out; });
}
function sbSyncRepairNumbers(account, sbUid, token) {
  // v33 repair + mint-pending pass. Runs FIRST in every sync cycle,
  // before the upload-missing pass:
  // (1) a local student whose admission_no/enr collides with a
  //     DIFFERENT server row (same number, different local_id) is
  //     re-numbered from the server and re-queued — no manual step;
  // (2) a local receipt whose receipt_no collides with a DIFFERENT
  //     server receipt (same number, different content) is re-numbered;
  // (3) rows saved while offline (numPending, no number yet) are minted.
  // Rows that already match a server row by local_id are never touched.
  // Counters are healed to past the highest used number. Never rejects:
  // a failed pass leaves the rows for the next cycle (the merge pull
  // keeps them locally and the outbox keeps retrying them).
  var act = sbSyncActive();
  if (!act) return Promise.resolve({ done: false, reason: 'no-session' });
  if (!sbIsOnline()) return Promise.resolve({ done: false, reason: 'offline' });
  var d = db;
  var schoolId = null, taken = null, serverByLocal = {}, snap = {};
  var repaired = 0, minted = 0, changed = false;
  return sbGetSchoolIdForSync(account, sbUid, token).then(function (id) {
    schoolId = id;
    if (!schoolId) throw new Error('no-school-id');
    return sbFetchTakenNumbers(token, schoolId);
  }).then(function (tk) {
    taken = tk;
    serverByLocal = {};
    taken.students.forEach(function (r) { if (r.local_id) serverByLocal[r.local_id] = r; });
    snap = sbSnapLoad(act.account.uid);
    // v34 (P1-12): heal the counters BEFORE minting, not after. When the
    // live counter sits far behind the highest used number, the old order
    // burned the 8-attempt mint cap just walking past taken numbers, so a
    // row could wait several cycles for a number. Healing first means the
    // first RPC call returns the first free number. A failed heal never
    // blocks minting (the loop still walks past taken numbers).
    var highestAdm = taken.maxAdm, highestRcp = taken.maxRcp;
    (d.students || []).forEach(function (s) {
      // v45: seed numbers are not the account's numbers — the demo
      // set's ADM-2025-001..040 must never lift the server counter.
      if (sbIsSeedRow('ss_students', s, d)) return;
      // A row the pull is about to drop (deleted elsewhere) does not
      // count as used — its number is free again.
      if (snap.ss_students && snap.ss_students[s.id] !== undefined && !serverByLocal[s.id]) return;
      highestAdm = Math.max(highestAdm, sbNumSeq(s.admissionNo));
    });
    (d.receipts || []).forEach(function (rc) {
      if (sbIsSeedStudentId(rc.studentId, d)) return; // v45: a seed receipt never lifts the counter
      if (rc.receiptNo && snap.ss_receipts && snap.ss_receipts[rc.receiptNo] !== undefined && !taken.rcp[rc.receiptNo]) return;
      highestRcp = Math.max(highestRcp, sbNumSeq(rc.receiptNo));
    });
    var patch = {};
    if (taken.admCounter <= highestAdm) patch.adm_counter = highestAdm + 1;
    if (taken.receiptCounter <= highestRcp) patch.receipt_counter = highestRcp + 1;
    var healP = Promise.resolve();
    if (Object.keys(patch).length) {
      healP = sbRest('PATCH', 'ss_schools?id=eq.' + encodeURIComponent(schoolId), token, patch, 'return=minimal').then(function (r) {
        if (r.ok) { if (patch.adm_counter) taken.admCounter = patch.adm_counter; if (patch.receipt_counter) taken.receiptCounter = patch.receipt_counter; }
      }).catch(function () {});
    }
    return healP.then(function () {
      var chain = Promise.resolve();
      (d.students || []).forEach(function (s) {
        chain = chain.then(function () {
          if (serverByLocal[s.id]) return; // already on the server: its numbers are the server's
          // v45: a demo-seed student never gets a server number. The
          // live flood's stu1 (ADM-2025-001) collides with the real V21
          // row — minting it a fresh number would upload it as a 41st
          // student instead of dropping it.
          if (sbIsSeedRow('ss_students', s, d)) return;
          // Deleted elsewhere (in the snapshot but absent on the server):
          // the pull drops this row — never spend a server number on it.
          if (snap.ss_students && snap.ss_students[s.id] !== undefined) return;
          var collides = (s.admissionNo && taken.adm[s.admissionNo] && taken.adm[s.admissionNo] !== s.id)
            || (s.enr && taken.enr[s.enr] && taken.enr[s.enr] !== s.id);
          if (!collides && !s.numPending && s.admissionNo) return;
          return sbMintAdmNo(token, schoolId, taken).then(function (nums) {
            s.admissionNo = nums.admissionNo;
            s.enr = nums.enr;
            if (s.numPending) { delete s.numPending; minted++; }
            else repaired++;
            changed = true;
            // Keep denormalised copies in step: fee records and receipts
            // carry the student's admission number.
            (d.feeRecords || []).forEach(function (r) { if (r.studentId === s.id && r.admissionNo) r.admissionNo = nums.admissionNo; });
            (d.receipts || []).forEach(function (rc) { if (rc.studentId === s.id && rc.admissionNo) rc.admissionNo = nums.admissionNo; });
            sbOutboxAdd(act.uid, { table: 'ss_students', key: s.id, op: 'upsert', row: JSON.parse(JSON.stringify(s)), at: new Date().toISOString() });
          });
        });
      });
      return chain;
    });
  }).then(function () {
    var chain2 = Promise.resolve();
    var maps = sbSyncBuildMaps(d, act.uid);
    // v41: the repair runs FIRST in the cycle — before the pull that
    // would save the id map — so the stored map is legitimately empty
    // on the first cycle after login (fresh device, cleared map). The
    // repair already fetched the server's students (taken.students,
    // with local_id), so resolve student ids from THAT fresh data;
    // the stored map only fills gaps. Without this, every receipt's
    // payload carried student_id null, the same-number comparison
    // always failed, and the repair minted a new server number for
    // every receipt on every cycle (live: 192 duplicate receipts, the
    // counter climbing 3 per render). Students were safe already —
    // their chain uses the fresh serverByLocal map, not the stored one.
    var stuFromServer = {};
    taken.students.forEach(function (r) { if (r.local_id) stuFromServer[r.local_id] = r.id; });
    Object.keys(stuFromServer).forEach(function (k) { maps.stu[k] = stuFromServer[k]; });
    var byId = {};
    (d.students || []).forEach(function (s) { byId[s.id] = s; });
    (d.receipts || []).forEach(function (rc) {
      chain2 = chain2.then(function () {
        // v45: a receipt for a demo-seed student is never minted or
        // re-linked — it is seed data, not a collection.
        if (sbIsSeedStudentId(rc.studentId, d)) return;
        // Deleted elsewhere (in the snapshot, no such number on the
        // server): the pull drops this receipt — never re-number it.
        if (rc.receiptNo && snap.ss_receipts && snap.ss_receipts[rc.receiptNo] !== undefined && !taken.rcp[rc.receiptNo]) return;
        var srv = rc.receiptNo ? (taken.rcp[rc.receiptNo] || null) : null;
        var collides = false;
        if (srv) {
          // Same number on the server: the same receipt only when the
          // content matches (student, total, date, month); otherwise
          // it is a collision with another device's receipt.
          var mapped = sbMapReceipt(rc, schoolId, maps.stu, byId);
          collides = !sbReceiptSameServer(srv, mapped);
        }
        if (!collides && !rc.numPending && rc.receiptNo) {
          // v42: the number may be on the server (srv) AND an EARLIER
          // number with the same content may also exist (a previous
          // cycle minted a duplicate for the same collection — live
          // v41: local receipts were 193/194/195 while the originals
          // 001/002/003 sat on the server, and the v41 adopt never
          // fired because it only ran when the number was NOT on the
          // server). Link to the earliest such number so the display
          // shows the original, not the latest duplicate. When srv is
          // null this is the v41 adopt; when srv exists it is the v42
          // re-link. No minting happens on this path, ever.
          var adoptNo = sbFindReceiptByContent(taken.receipts, rc, maps.stu, byId);
          if (adoptNo && adoptNo !== rc.receiptNo) {
            var oldNoA = rc.receiptNo;
            rc.receiptNo = adoptNo;
            changed = true;
            sbOutboxAdd(act.uid, { table: 'ss_receipts', key: adoptNo, op: 'upsert', row: JSON.parse(JSON.stringify(rc)), at: new Date().toISOString() });
            if (oldNoA) sbOutboxRemove(act.uid, { table: 'ss_receipts', key: oldNoA });
          }
          return;
        }
        if (!rc.numPending && rc.receiptNo) {
          // v41: same-number collision — the content may still exist
          // under another number; adopt it instead of minting a
          // duplicate.
          var adoptNo2 = sbFindReceiptByContent(taken.receipts, rc, maps.stu, byId);
          if (adoptNo2 && adoptNo2 !== rc.receiptNo) {
            var oldNoB = rc.receiptNo;
            rc.receiptNo = adoptNo2;
            changed = true;
            sbOutboxAdd(act.uid, { table: 'ss_receipts', key: adoptNo2, op: 'upsert', row: JSON.parse(JSON.stringify(rc)), at: new Date().toISOString() });
            if (oldNoB) sbOutboxRemove(act.uid, { table: 'ss_receipts', key: oldNoB });
            return;
          }
        }
        return sbMintReceiptNo(token, schoolId, taken.rcp).then(function (no) {
          var oldNo = rc.receiptNo;
          rc.receiptNo = no;
          if (rc.numPending) { delete rc.numPending; minted++; }
          else repaired++;
          changed = true;
          sbOutboxAdd(act.uid, { table: 'ss_receipts', key: no, op: 'upsert', row: JSON.parse(JSON.stringify(rc)), at: new Date().toISOString() });
          if (oldNo) sbOutboxRemove(act.uid, { table: 'ss_receipts', key: oldNo });
        });
      });
    });
    return chain2;
  }).then(function () {
    // v34 (P1-12): the counter heal moved BEFORE the mint chains above;
    // this step just reports the pass result.
    return { done: true, repaired: repaired, minted: minted };
  }).then(function (r) {
    if (changed) saveDB(d);
    return r;
  }).catch(function (err) {
    return { done: false, reason: 'error', detail: (err && err.message) || 'error', repaired: repaired, minted: minted };
  });
}
function sbSyncCycleRun(account, sbUid, token) {
  // v32: ONE serialized cycle — upload-missing first, then pull, then
  // flush. Never run the upload and the pull in parallel again: v31
  // login fired sbMaybeMigrate and sbSyncStart side by side, and a
  // laptop-first login left the phone's student stranded (the pull saw
  // the empty server school while the upload never ran). Upload first
  // guarantees local rows land on the server before the server-wins
  // pull can see them; the pull then brings them back into the mirror
  // and picks up other devices' changes; the flush pushes the outbox.
  var cycleT0 = Date.now(); // v53 diag: the cycle's wall-time + REST calls
  var cycleCalls0 = sbSyncRestCalls;
  sbHealSchoolSession(); // v104: adopt a session stored after restore
  var act = sbSyncActive();
  if (!act) return Promise.resolve({ done: false, reason: 'no-session' });
  account = account || act.account;
  sbUid = sbUid || act.uid;
  if (!sbIsOnline()) {
    var left = sbOutboxLoad(sbUid).length;
    sbSetStatus(left ? 'pending' : 'offline');
    return Promise.resolve({ done: false, reason: 'offline' });
  }
  sbSyncCatchUpDiff(); // B22 (M-16): queue the changes saved while offline, before the repair/upload passes
  var tokP = token ? Promise.resolve(token) : sbGetValidToken();
  return tokP.then(function (tok) {
    if (!tok) { sbSetStatus(sbSessionExpired ? 'session-expired' : 'offline'); return { done: false, reason: 'no-token' }; } // v34 (P1-3)
    // v33: repair FIRST — re-number colliding rows and mint numbers
    // for offline-saved rows — so the upload pass below never hits a
    // unique-constraint failure on a number another device already owns.
    return sbSyncRepairNumbers(account, sbUid, tok).then(function () {
      // v43: a cycle with nothing to upload runs QUIET — it must not
      // write 'syncing'. Live v42: the 30s tick plus focus/visibility
      // events started a new cycle (or queued a follow-up) every few
      // seconds, each writing 'syncing' at its start, so the 'synced'
      // the previous cycle had written was clobbered before any
      // observation could see it — the Settings line never showed
      // 'Backed up to the server.' in ~150s even though every cycle
      // completed (and one manual Back Up Now proved the backup
      // itself works). The decision comes AFTER the repair pass: a
      // repair can mint numbers / re-link receipts, which IS upload
      // work. The pull still runs in quiet mode — other devices'
      // changes must arrive — but the status line stays 'synced'
      // (re-confirmed at the end of the cycle) instead of flashing
      // 'Syncing…'. No mapped server school yet also counts as work:
      // the upload pass is about to create/link the school and push
      // the first rows.
      var hasWork43 = !((sbServerSchoolMap()[account.uid]) || null) || sbOutboxLoad(sbUid).length > 0;
      if (!hasWork43) { try { hasWork43 = sbSyncQueueDiff() > 0; } catch (e43) {} }
      if (hasWork43) sbSetStatus('syncing');
      return sbSyncUploadMissing(account, sbUid, tok);
    }).then(function (up) {
      if (!up.done) {
        // v34 (P1-1): the upload failed — the local rows are not on the
        // server yet. Skipping the pull keeps them safe (the v33 merge
        // keeps students, but fee structure is replaced wholesale and
        // attendance is rebuilt from server rows + kept-student cells
        // only, so an offline mark for an already-synced student would
        // still be wiped by a pull). Flush the outbox so queued work is
        // not stuck behind the failed upload.
        return sbSyncFlushWithToken(act, tok).then(function () { return { done: false, reason: 'upload-failed', detail: up.detail || up.reason || '' }; });
      }
      return sbSyncPullRun(account, sbUid, tok, null);
    }).then(function (pull) {
      if (pull.reason === 'needs-migration') {
        // The guard still hit (the upload pass could not land a row):
        // run the legacy full migration once, then pull the (now
        // populated) server state.
        return sbMaybeMigrate(account, sbUid, tok, true).then(function () {
          return sbSyncPullRun(account, sbUid, tok, null);
        });
      }
      return pull;
    }).then(function (pull) {
      if (!pull.done) {
        // A failed pull leaves the local mirror untouched; still flush
        // the outbox so offline work is not stuck behind a read error.
        if (pull.reason === 'no-server-school') return pull;
        if (pull.reason === 'upload-failed') return pull; // v34 (P1-1): already flushed above
        return sbSyncFlushWithToken(act, tok).then(function () { return pull; });
      }
      return sbSyncFlushWithToken(act, tok).then(function (fl) {
        // B10: the pull after a push does not need the flush to be fully
        // done — done now means "outbox empty", which a partial flush
        // never is. Pushes alone warrant a pull.
        if (fl.pushed) return sbSyncPullRun(account, sbUid, tok, null);
        return pull;
      });
    });
  }).catch(function (err) {
    sbSetStatus('failed', (err && err.message) || 'error');
    sbSyncFailToastOnce(); // B6 (M-22): one toast per failure episode
    return { done: false, reason: 'error', detail: (err && err.message) || 'error' };
  }).then(function (r) {
    if (!r) return r;
    if (r.done) {
      // The flush already set pending/synced; only confirm synced when
      // the outbox really is empty (a pull that succeeded while entries
      // are still queued must not claim to be synced).
      if (!sbOutboxLoad(sbUid).length) {
        sbSetStatus('synced');
        sbSyncFailToasted = false; // B6: only a TRULY synced cycle ends the failure episode — a done pull with entries still queued does not
      }
    } else if (r.reason === 'no-server-school' || r.reason === 'upload-failed') {
      // The only failure paths where the flush never ran (or the upload
      // itself failed): do not leave the status stuck on 'syncing'.
      // Other failures already had their status set by the flush
      // (failed / pending / offline).
      sbSetStatus('failed', r.detail || '');
      sbSyncFailToastOnce(); // B6 (M-22): one toast per failure episode
    }
    // v34 (P1-7/P1-8): retry queued support requests and admission
    // applications once a cycle has run (they are fire-and-forget).
    if (r.done || r.reason === 'upload-failed') {
      try { sbFlushSupportQueue().catch(function () {}); } catch (e) {}
      try { sbFlushAdmReqQueue().catch(function () {}); } catch (e) {}
    }
    // v53 diag: the cycle's real cost, read by Settings "Sync details".
    // sbLoadStatus() is read here (not sbSetStatus's node update) so
    // the record survives a logout and the next verifier can read it.
    // B5 (M-19): "synced" ONLY when the pull is done AND the flush is
    // done AND the outbox is empty — a done pull with entries still
    // queued reports pending with the leftover count (the status line
    // above already guards the same way; the diagnostic used to lie).
    var leftCycle = sbOutboxLoad(sbUid).length;
    var resCycle = r.done ? (leftCycle ? 'pending: ' + leftCycle + ' left' : 'synced') : ('failed: ' + (r.reason || r.detail || 'error'));
    sbSyncDiagSet({ lastCycle: { at: new Date().toISOString(), ms: Date.now() - cycleT0, result: resCycle, detail: r.detail || '', outbox: leftCycle, calls: sbSyncRestCalls - cycleCalls0 } });
    sbSyncDetailsRefresh();
    // v148 (bug 4): drop already-recorded false-alarm conflicts after
    // a successful cycle (see sbSyncPruneIdenticalConflicts).
    if (r.done) {
      try { sbSyncPruneIdenticalConflicts(account, sbUid); } catch (e148) {}
      try {
        var rtSid = sbLoadServerSchool(sbUid);
        if (rtSid && typeof sbRealtimeStart === 'function') {
          sbRealtimeStart(SB_URL, SB_ANON_KEY, token, rtSid, function () { sbSyncScheduleFlush(); });
        }
        if (rtSid && typeof sbPushRegister === 'function') {
          sbPushRegister(rtSid, state.role || 'school', (state.user && state.user.uid) || '', '', token);
        }
      } catch (eRt) {}
    }
    return r;
  });
}
// B6 (M-22): background sync failures toast ONCE per failure episode —
// the first failure shows "Backup failed — will retry on next login"
// (t('sbStatusFailed')); repeats stay silent until a cycle succeeds.
// Never toasts while logging out (sbLoggingOut): a logout-time flush
// failure is not the user's problem anymore.
var sbSyncFailToasted = false;
function sbSyncFailToastOnce() {
  if (sbSyncFailToasted) return;
  try { if (typeof sbLoggingOut !== 'undefined' && sbLoggingOut) return; } catch (e) {}
  sbSyncFailToasted = true;
  try { toast(t('sbStatusFailed')); } catch (e2) {}
}
var sbSyncCyclePending = null; // the single queued follow-up cycle, if any
function sbSyncCycle(account, sbUid, token) {
  // One cycle at a time, at most one queued follow-up: rapid triggers
  // (focus + interval + online at once) coalesce instead of stacking
  // overlapping runs. Callers that arrive while a run is in flight join
  // the queued follow-up instead of starting their own.
  if (sbSyncPromise) {
    if (!sbSyncCyclePending) {
      sbSyncCyclePending = sbSyncPromise.then(function () {
        sbSyncCyclePending = null;
        return sbSyncCycle(account, sbUid, token);
      }, function () {
        sbSyncCyclePending = null;
        return sbSyncCycle(account, sbUid, token);
      });
    }
    return sbSyncCyclePending;
  }
  return sbSyncWithLock(function () { return sbSyncCycleRun(account, sbUid, token); });
}
function sbSyncStart(account, sbUid, token) {
  // v31 name, kept for the Settings buttons and older call sites.
  return sbSyncCycle(account, sbUid, token);
}

// Public Apply form -> server (anon). MUST use return=minimal: anon has no
// SELECT on ss_admission_requests, so asking for the row back fails with
// 401 even though the insert itself succeeds (verified 9 Nov 2026).
// v34 (P1-8): admission applications are retried, not fire-and-forget.
// A failed or offline anon post is queued in localStorage and re-posted
// on the next cycle / when the device comes back online. An application
// leaves the queue only after the server confirms it.
var SB_ADMREQ_PENDING_KEY = 'schoolSaathiAdmReqPending';
function sbAdmReqPendingLoad() {
  try { var r = vaultDecode(localStorage.getItem(SB_ADMREQ_PENDING_KEY)); var a = r ? JSON.parse(r) : []; return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function sbAdmReqPendingSave(list) { try { localStorage.setItem(SB_ADMREQ_PENDING_KEY, vaultEncode(JSON.stringify(list))); } catch (e) {} }
function sbAdmReqQueue(schoolId, req) {
  var list = sbAdmReqPendingLoad();
  if (!list.some(function (x) { return x.req && x.req.id === req.id; })) { list.push({ schoolId: schoolId, req: req }); sbAdmReqPendingSave(list); }
}
function sbFlushAdmReqQueue() {
  var list = sbAdmReqPendingLoad();
  if (!list.length || !sbIsOnline()) return Promise.resolve(0);
  var sent = 0;
  var chain = Promise.resolve();
  list.slice().forEach(function (item) {
    chain = chain.then(function () {
      return sbPostAdmission(item.schoolId, item.req).then(function (r) {
        if (r && r.ok) {
          sent++;
          sbAdmReqPendingSave(sbAdmReqPendingLoad().filter(function (x) { return !(x.req && x.req.id === item.req.id); }));
        }
      }).catch(function () {});
    });
  });
  return chain.then(function () { return sent; });
}
function sbPostAdmission(serverSchoolId, req, turnstileToken) {
  var body = { school_id: serverSchoolId, local_id: req.id, name: req.name, dob: sbNullIfEmpty(req.dob),
    gender: req.gender || '', class_apply: req.classApply, guardian_name: req.guardianName || '',
    phone: req.phone, previous_school: req.previousSchool || '', status: 'Pending', reason: '',
    submitted: req.submitted || todayIST() };
  if (turnstileToken) {
    body['cf-turnstile-response'] = turnstileToken;
    return sbFetch(SB_URL + '/functions/v1/submit-admission', {
      method: 'POST',
      headers: { 'apikey': SB_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }
  return sbRest('POST', 'ss_admission_requests', SB_ANON_KEY, body, 'return=minimal');
}
// v30: support request -> server (authenticated, best-effort). The local
// save already happened before this is called, so a failure here (offline,
// no session, no server school yet) never blocks the confirmation and
// never shows a scary error — the request simply stays local until the
// next successful login/backup. return=minimal so a missing SELECT on the
// table can never fail the insert (same lesson as the anon Apply form).
// v34 (P1-7): support requests are retried, not fire-and-forget. A
// request that cannot reach the server is queued in localStorage and
// re-posted on the next sync cycle (or when the device comes back
// online). A request leaves the queue only after the server confirms it.
var SB_SUPPORT_PENDING_KEY = 'schoolSaathiSupportPending';
function sbSupportPendingLoad() {
  try { var r = vaultDecode(localStorage.getItem(SB_SUPPORT_PENDING_KEY)); var a = r ? JSON.parse(r) : []; return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function sbSupportPendingSave(list) { try { localStorage.setItem(SB_SUPPORT_PENDING_KEY, vaultEncode(JSON.stringify(list))); } catch (e) {} }
function sbSupportQueue(req) {
  var list = sbSupportPendingLoad();
  if (!list.some(function (x) { return x.id === req.id; })) { list.push(req); sbSupportPendingSave(list); }
}
function sbFlushSupportQueue() {
  var list = sbSupportPendingLoad();
  if (!list.length) return Promise.resolve(0);
  if (!state.user || state.user.role !== 'school' || !state.sb || !state.sb.uid || !sbIsOnline()) return Promise.resolve(0);
  var sent = 0;
  var chain = Promise.resolve();
  list.slice().forEach(function (req) {
    chain = chain.then(function () {
      return sbPostSupportRequest(req).then(function (ok) {
        if (!ok) return;
        sent++;
        sbSupportPendingSave(sbSupportPendingLoad().filter(function (x) { return x.id !== req.id; }));
      });
    });
  });
  return chain.then(function () { return sent; });
}
function sbPostSupportRequest(req) {
  // Returns a promise of true when the request reached the server.
  // A failure (offline, no session, no school row yet) resolves false —
  // the caller queues it for the next cycle instead of dropping it.
  if (!state.user || state.user.role !== 'school' || !state.sb || !state.sb.uid) return Promise.resolve(false);
  return sbGetValidToken().then(function (tok) {
    if (!tok) return false;
    var post = function (schoolId) {
      if (!schoolId) return Promise.resolve(false);
      return sbRest('POST', 'ss_support_requests', tok, { school_id: schoolId, local_id: req.id, name: req.name, message: req.message, status: 'Pending' }, 'return=minimal').then(function (r) { return !!r.ok; }).catch(function () { return false; });
    };
    var sid = sbServerSchoolMap()[state.user.uid];
    if (sid) return post(sid);
    return sbGetServerSchoolId(state.sb.uid, tok).then(function (row) {
      if (row && row.id) { sbSaveServerSchool(state.user.uid, row.id); return post(row.id); }
      return false;
    }).catch(function () { return false; });
  }).catch(function () { return false; });
}



/* ================= shared lookup data ================= */
// CLASSES / FEE_TYPES / MONTHS_ACAD / SUBJECTS and the helpers below are
// production data used by the fee/exam forms and charts — they stay.
// Phase D (L-8): the test-only seed fixtures (SCHOOL_NAMES, FIRST,
// LAST, GIRL_NAMES, SEED_CLASSES and seedDB()) moved to
// scripts/seed-fixtures.js. They never run on boot and must never
// populate a real school. The v45 demo-seed quarantine still works:
// its fingerprints are the precomputed SB_SEED_FINGERPRINTS table
// (next to sbSeedFingerprints, near the sync code), generated from
// seedDB() — regenerate it if the fixtures ever change.
var CLASSES = ['Nursery-A','Nursery-B','LKG-A','LKG-B','UKG-A','UKG-B','1st-A','1st-B','2nd-A','2nd-B','3rd-A','3rd-B','4th-A','4th-B','5th-A','5th-B','6th-A','6th-B','7th-A','7th-B','8th-A','8th-B','9th-A','9th-B','10th-A','10th-B','11th-A','11th-B','12th-A','12th-B'];
var FEE_TYPES = ['Tuition', 'Admission', 'Transport', 'Exam', 'Library', 'Activity', 'Computer Lab', 'Other'];
var MONTHS_ACAD = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
var MONTH_NUM = { Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12, Jan: 1, Feb: 2, Mar: 3 };
var FEE_TYPE_KEYS = { 'Tuition': 'feeTypeTuition', 'Admission': 'feeTypeAdmission', 'Transport': 'feeTypeTransport', 'Exam': 'feeTypeExam', 'Library': 'feeTypeLibrary', 'Activity': 'feeTypeActivity', 'Computer Lab': 'feeTypeComputer', 'Other': 'feeTypeOther' };
function classPartOf(cls) { return (cls || '').split('-')[0]; }
function collectMonthDefault() { var curM = new Date().toLocaleString('en', { month: 'short' }); return MONTHS_ACAD.indexOf(curM) === -1 ? 'Sep' : curM; }
function defaultFeeStructure() {
  // Monthly tuition by class part. 6th–10th amounts are unchanged from
  // before v37 (800/900/1000/1200/1500); the new classes get sensible
  // defaults the admin can edit in the Fee Structure editor.
  return CLASSES.map(function (c) { return { cls: c, type: 'Tuition', amount: defaultTuitionAmt(classPartOf(c)) }; });
}
function monthStartDate(m) { // B7: 1st of the month, in the profile session's academic year
  // (Apr–Dec = session start year, Jan–Mar = start year + 1). Was hardcoded
  // 2026/2027 although the profile session is 2025–26 — fee dates landed
  // in the NEXT academic year. admYear() is the existing session-year
  // helper (profile session, '2025' fallback).
  var n = MONTH_NUM[m] || 4, y0 = parseInt(admYear(), 10), y = n >= 4 ? y0 : y0 + 1;
  return y + '-' + String(n).padStart(2, '0') + '-01';
}
var SUBJECTS = ['Mathematics','Science','English','Hindi','Social Science'];
// v119 (Phase 5, Module 5): classes and subjects are SCHOOL data now,
// not globals. db.classes is the school's class list — one row per
// class-section { cls, subjects } — seeded from the old globals, so an
// existing school keeps exactly the 30 sections it already had. The
// globals stay as the seed/default only; every dropdown, filter, chart
// and sort reads schoolClasses() / schoolSubjects() instead.
function defaultClasses() { return CLASSES.map(function (c) { return { id: c, cls: c, subjects: SUBJECTS.slice() }; }); }
// live issue 12: ONE central class order — Nursery -> 12th,
// then section A -> Z. db.classes is stored in whatever order the
// pull merge / class adds left it (the live list came back jumbled),
// so every listing sorts through here instead of trusting stored
// order: dropdowns, charts, the class sort and the fee structure all
// read schoolClasses(). A part the list does not know (a custom class
// such as 'PG') sorts after the known parts, alphabetically.
var CLASS_PART_ORDER = ['Nursery', 'LKG', 'UKG', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th', '11th', '12th'];
function classPartRank(part) { var i = CLASS_PART_ORDER.indexOf(part); return i === -1 ? CLASS_PART_ORDER.length : i; }
function compareClass(a, b) {
  var pa = classPartOf(a), pb = classPartOf(b);
  var ra = classPartRank(pa), rb = classPartRank(pb);
  if (ra !== rb) return ra - rb;
  if (pa !== pb) return pa < pb ? -1 : 1;
  var sa = sectionOf(a), sb = sectionOf(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}
function schoolClasses() {
  var list = (typeof db !== 'undefined' && db && Array.isArray(db.classes) && db.classes.length) ? db.classes : null;
  if (list) return list.map(function (c) { return c.cls; }).sort(compareClass);
  return CLASSES.slice().sort(compareClass);
}
function classRow(cls) {
  if (typeof db === 'undefined' || !db || !Array.isArray(db.classes)) return null;
  return db.classes.filter(function (c) { return c.cls === cls; })[0] || null;
}
function schoolSubjects(cls) {
  var row = classRow(cls);
  if (row && Array.isArray(row.subjects) && row.subjects.length) return row.subjects.slice();
  return SUBJECTS.slice();
}
function schoolSubjectList() {
  var out = [];
  ((typeof db !== 'undefined' && db && Array.isArray(db.classes)) ? db.classes : []).forEach(function (c) {
    (c.subjects || []).forEach(function (x) { if (out.indexOf(x) === -1) out.push(x); });
  });
  return out.length ? out : SUBJECTS.slice();
}
function sectionsFor(part) {
  var out = [];
  schoolClasses().forEach(function (c) { if (classPartOf(c) === part) { var x = sectionOf(c); if (x && out.indexOf(x) === -1) out.push(x); } });
  return out.length ? out : SECTIONS.slice();
}
function defaultTuitionAmt(part) {
  var amt = { 'Nursery': 500, 'LKG': 500, 'UKG': 600, '1st': 600, '2nd': 650, '3rd': 700, '4th': 750, '5th': 800, '6th': 800, '7th': 900, '8th': 1000, '9th': 1200, '10th': 1500, '11th': 1800, '12th': 2000 };
  return amt[part] || 1000;
}


/* ================= empty school DB (v20) =================
   What a brand-new school gets, and what Reset All Data leaves
   behind: NOTHING but the school's identity and its fee-structure
   settings. No demo students, teachers, fees, attendance, exams,
   marks, homework, notices, receipts or audit entries. The seed
   function lives in scripts/seed-fixtures.js (TESTS ONLY — harness fixtures).
   In v36 no real account path may call it to populate a school, and
   the boot path no longer seeds it either — a fresh device starts
   empty (audit item 17). */
function emptyDb(profile, schools) {
  var p = profile || { name: '', city: '', principal: '', phone: '', email: '', session: '2025–26', address: '' };
  return {
    v: 2,
    schools: schools || [],
    students: [],
    teachers: [],
    staff: [], // v90 (Phase 4): staff members (Principal, Accountant, Staff) — created by the school admin, synced to ss_staff
    classes: defaultClasses(), // v119 (Phase 5, Module 5): the school's class list, seeded from the old globals
    feeRecords: [],
    feeStructure: defaultFeeStructure(),
    feeExtras: defaultFeeExtras(),
    admCounter: 1,
    receipts: [],
    receiptCounter: 1,
    auditLog: [],
    attendanceAgg: { present: 0, absent: 0, late: 0 },
    attendance: {},
    admissionRequests: [],
    exams: [],
    marks: [],
    homework: [],
    notices: [],
    holidays: [],
    timetable: [], // tt: weekly timetable rows {id, cls, day 1-6, period 1-8, subject, teacher} — synced to ss_timetable (SQL 55)
    onlineTests: [], // v189: online tests & quizzes (MCQ, Fill-in-the-blank, True/False) — synced to ss_online_tests (SQL 72)
    testSubmissions: [], // v189: student online test submissions & auto-graded scores — synced to ss_test_submissions (SQL 72)
    syncConflicts: [], // v107: unresolved sync conflicts {table, key, localRow, serverRow, at} — school admin resolves them in Settings
    activities: [],
    profile: p,
    feeClsAlignedV9: true
  };
}

/* ================= DB helpers ================= */
function migrateAttendance(d) {
  // Old shape: { date, cls, records } (single day). New: keyed by 'YYYY-MM-DD|Class'.
  if (d.attendance && d.attendance.date) {
    var key = d.attendance.date + '|' + (d.attendance.cls || '10th-A');
    var att = {}; att[key] = d.attendance.records || {};
    d.attendance = att;
  }
  if (!d.attendance || typeof d.attendance !== 'object') d.attendance = {};
  return d;
}
function migrateFeesV7(d) {
  // Fees v2 -> v7 migration for existing DBs (e.g. the user's phone): ENR numbers
  // in seed order, 'Tuition' on old fee records, default fee structure if missing.
  // Idempotent; never changes amounts or statuses.
  (d.students || []).forEach(function (s, i) {
    if (!s.enr) s.enr = 'ENR-' + String(i + 1).padStart(3, '0');
  });
  (d.feeRecords || []).forEach(function (r) { if (!r.type) r.type = 'Tuition'; });
  if (!Array.isArray(d.feeStructure) || !d.feeStructure.length) d.feeStructure = defaultFeeStructure();
  // Live issue 9 (24 Nov 2026): a stored structure that is SHORT (e.g. only
  // the pre-v37 6th–10th rows) renders only those sections — the card shows
  // exactly what is stored. One-time top-up: add a Tuition row at the
  // default amount for every school class that lacks one. Existing rows
  // (amounts and extra types) are never touched, and the flag means a row
  // the admin deliberately deleted is never resurrected by a later load.
  if (!d.feeStructToppedUp9) {
    var have9 = {};
    (d.feeStructure || []).forEach(function (f) { have9[(f.cls || '') + '|' + (f.type || 'Tuition')] = true; });
    var classes9 = CLASSES.slice();
    (d.classes || []).forEach(function (c) { if (c && c.cls && classes9.indexOf(c.cls) === -1) classes9.push(c.cls); });
    classes9.forEach(function (c) {
      if (!have9[c + '|Tuition']) d.feeStructure.push({ cls: c, type: 'Tuition', amount: defaultTuitionAmt(classPartOf(c)) });
    });
    d.feeStructToppedUp9 = true;
  }
  return d;
}
function migrateStudentsV9(d) {
  // Phase 1 (Student Management) migration for existing v2 DBs: admission numbers,
  // status, session, documents checklist, audit log. Idempotent; never changes
  // existing values, amounts or statuses. Admission dates are NOT fabricated —
  // old records keep admissionDate blank until edited.
  var maxAdm = 0;
  (d.students || []).forEach(function (s) {
    var m = /^ADM-(\d{4})-(\d+)$/.exec(s.admissionNo || '');
    if (m) maxAdm = Math.max(maxAdm, parseInt(m[2], 10));
  });
  var next = Math.max(maxAdm + 1, d.admCounter || 1);
  var year = ((d.profile && d.profile.session ? String(d.profile.session).match(/\d{4}/) : null) || ['2025'])[0];
  (d.students || []).forEach(function (s) {
    if (!s.admissionNo) { s.admissionNo = 'ADM-' + year + '-' + String(next).padStart(3, '0'); next++; }
    if (!s.status) s.status = 'Active';
    if (!s.session) s.session = (d.profile && d.profile.session) || '2025–26';
    if (!s.documents) s.documents = { birthCert: false, tc: false, tcNumber: '', other: '' };
    if (s.documents.birthCert == null) s.documents.birthCert = false;
    if (s.documents.tc == null) s.documents.tc = false;
  });
  // One-time repair (v9): align feeRecord.cls to the owning student's cls. All
  // current records are seed records, so this fixes the Riya 9th-A/10th-A
  // mismatch on existing DBs (incl. the user's phone). Guarded by a flag so
  // later class transfers keep OLD fee records under their historical cls —
  // the migration runs on every load, so an unconditional align would undo that.
  if (!d.feeClsAlignedV9) {
    (d.feeRecords || []).forEach(function (r) {
      var own = (d.students || []).find(function (s) { return s.id === r.studentId; });
      if (own && r.cls !== own.cls) r.cls = own.cls;
    });
    d.feeClsAlignedV9 = true;
  }
  d.admCounter = next;
  if (!Array.isArray(d.auditLog)) d.auditLog = [];
  return d;
}

/* ================= Phase 4: parent portal + admission requests =================
   Static scope: no server. A parent logs in with Admission No. + PIN on the
   device where the school's data lives. (v35: the parent portal is gone —
   student login replaced it. The PIN now belongs to the STUDENT login.)
   Phase 1 (H-3): a PIN is NEVER derived from the phone number anymore.
   The phone number sits in the same record (and in CSV exports), so a
   phone-last-4 PIN was guessable. Records with no PIN at all get a fresh
   RANDOM PIN, stored only as a salted hash (same as new students in
   saveStudent / import) — the value is never shown anywhere; the admin
   sets a known PIN via the profile when the student needs to log in. */
function migrateV12(d) {
  // Phase 4 migration for existing v2 DBs: parent PINs + admission requests.
  // Idempotent; never changes existing values, amounts or statuses.
  // Phase 1 (H-3): a PIN-less record (no hash, parentPin undefined/null)
  // gets a fresh RANDOM PIN hash — never the phone's last 4 digits, never
  // plaintext. '' stays cleared: the admin deliberately removed the PIN.
  (d.students || []).forEach(function (s) {
    if ((s.parentPin === undefined || s.parentPin === null) && !s.parentPinHash) s.parentPinHash = hashPin(randomPin());
  });
  if (!Array.isArray(d.admissionRequests)) d.admissionRequests = [];
  if (!Array.isArray(d.staff)) d.staff = []; // v90 (Phase 4): staff members — old DBs have no staff list yet
  return d;
}
function migrateV100(d) {
  // v100: holidays list — older DBs predate it. Idempotent: only adds
  // the list when missing, and dedupes by date|cls (a double-mark from
  // two devices collapses to one row on load).
  if (!Array.isArray(d.holidays)) d.holidays = [];
  var seen = {};
  d.holidays = d.holidays.filter(function (h) {
    if (!h || !h.date || !h.cls) return false;
    var k = h.date + '|' + h.cls;
    if (seen[k]) return false;
    seen[k] = true;
    return true;
  });
  return d;
}
function migrateTimetable(d) {
  // tt: timetable list — older DBs predate it. Idempotent: only adds
  // the list when missing, drops rows without a class/day/period, and
  // dedupes by cls|day|period (one subject per slot — a double-entry
  // from two devices collapses to the first row on load).
  if (!Array.isArray(d.timetable)) d.timetable = [];
  var seen = {};
  d.timetable = d.timetable.filter(function (r) {
    if (!r || !r.cls || !r.day || !r.period) return false;
    var k = r.cls + '|' + r.day + '|' + r.period;
    if (seen[k]) return false;
    seen[k] = true;
    return true;
  });
  return d;
}
function migrateV54(d) {
  // v54 (A1): hash every plaintext student PIN once, then drop the
  // plaintext field. Idempotent — a second run finds no plaintext left
  // (a stored hash is never re-hashed). A student with no PIN at all
  // already got a random one from migrateV12/migrateV55 earlier in the
  // chain; only the '' cleared-PIN sentinel keeps none. Only a NON-EMPTY
  // plaintext PIN is deleted: an empty '' is the v36 cleared-PIN
  // sentinel, and deleting it would let a later migration re-assign a
  // PIN on the next load (a cleared PIN would come back).
  (d.students || []).forEach(function (s) {
    if (typeof s.parentPin === 'string' && s.parentPin && !s.parentPinHash) s.parentPinHash = hashPin(s.parentPin);
    if (s.parentPin) delete s.parentPin;
  });
  return d;
}
function migrateV55(d) {
  // v55: one-time repair for the records v54 (and earlier pulls) stripped —
  // no hash, parentPin null/undefined. Phase 1 (H-3): the repair gives a
  // fresh RANDOM PIN hash, never the phone-derived PIN (the old repair
  // re-derived the PIN from the phone, which made it guessable). Idempotent:
  // once a hash exists the record is untouched. '' is NOT repaired — it is
  // the cleared-PIN sentinel and must stay cleared. (migrateV12 above now
  // refills nulls too, so the repair also holds as a permanent guard; the
  // two steps overlap deliberately — the repair names the incident, the
  // guard keeps it from recurring.)
  (d.students || []).forEach(function (s) {
    if (!s.parentPinHash && (s.parentPin === undefined || s.parentPin === null)) s.parentPinHash = hashPin(randomPin());
  });
  return d;
}
function migrateV16(d) {
  // v36: strip any stored full Aadhaar down to its last 4 digits.
  // Idempotent — a second run finds nothing over 4 digits. The audit
  // entry records the COUNT, never the numbers.
  var n = 0;
  (d.students || []).forEach(function (s) {
    var dd = digitsOnly(s.aadhaar);
    if (dd.length > 4) { s.aadhaar = dd.slice(-4); n++; }
  });
  if (n) {
    if (!Array.isArray(d.auditLog)) d.auditLog = [];
    d.auditLog.unshift({ ts: new Date().toISOString(), actor: 'system', action: 'Aadhaar cleanup', details: n + ' student Aadhaar numbers reduced to last 4 digits (v36)' });
  }
  return d;
}
function migrateV119(d) {
  // v119 (Phase 5, Module 5): the school's class list. Older DBs have
  // no db.classes — seed it from the old hardcoded globals, so the
  // school keeps exactly the 30 sections it already had. Idempotent;
  // never changes an existing list, and never invents a section.
  if (!Array.isArray(d.classes) || !d.classes.length) d.classes = defaultClasses();
  d.classes.forEach(function (c) { if (!c.id) c.id = c.cls; if (!Array.isArray(c.subjects) || !c.subjects.length) c.subjects = SUBJECTS.slice(); });
  return d;
}
function migrateV15(d) {
  // v35: teacher class assignments. Older teacher rows carry a single
  // cls — the assignment list starts from it. Idempotent; never changes
  // existing values.
  (d.teachers || []).forEach(function (te) {
    if (!Array.isArray(te.classes)) te.classes = te.cls ? [te.cls] : [];
    if (!te.cls && te.classes.length) te.cls = te.classes[0];
  });
  return d;
}
function defaultFeeExtras() { return { admissionFee: 0, cautionMoney: 0, annualCharges: 0, transportFee: 0 }; }
function migrateV13(d) {
  // Phase 5 (fee collection receipt) migration for existing v2 DBs: one-time /
  // annual fee amounts, saved receipts, receipt counter. Idempotent; never
  // changes existing values, amounts or statuses. All extra amounts default
  // to 0 — the school sets its own amounts, nothing is invented.
  if (!d.feeExtras || typeof d.feeExtras !== 'object') d.feeExtras = defaultFeeExtras();
  ['admissionFee', 'cautionMoney', 'annualCharges', 'transportFee'].forEach(function (k) {
    if (typeof d.feeExtras[k] !== 'number' || isNaN(d.feeExtras[k]) || d.feeExtras[k] < 0) d.feeExtras[k] = 0;
  });
  if (!Array.isArray(d.receipts)) d.receipts = [];
  if (!d.receiptCounter) {
    var max = 0;
    d.receipts.forEach(function (r) { var m = /^RCP-\d{4}-(\d+)$/.exec(r.receiptNo || ''); if (m) max = Math.max(max, parseInt(m[1], 10)); });
    d.receiptCounter = max + 1;
  }
  return d;
}
function readDbByKey(key) {
  try { var raw = vaultDecode(localStorage.getItem(key)); if (!raw) return null; var d = JSON.parse(raw); return (d && d.v === 2) ? d : null; }
  catch (e) { return null; }
}
function writeDbByKey(key, d) { try { localStorage.setItem(key, vaultEncode(JSON.stringify(d))); } catch (e) {} }
function loadDB(override) {
  // B17 (H-8): a corrupt stored DB used to be silently replaced by an
  // empty one (and the failed save overwrote DB_KEY). Now: try the
  // .bak first; if that fails too, quarantine the corrupt payload and
  // say so out loud instead of silently starting empty.
  var pendingBak = null; // unknown-version payload, preserved as .bak AFTER the fresh save below
  try {
    // v147: the stored DB is sealed at rest (vault.js). rawStored is the
    // envelope as stored (.bak / .quarantine keep it verbatim); raw is
    // the decoded plaintext. A sealed value that fails its tag decodes
    // to null and takes the corrupt path below, like corrupt JSON.
    var rawStored = localStorage.getItem(DB_KEY);
    if (rawStored && typeof sbIsIdbPointer === 'function' && sbIsIdbPointer(rawStored)) {
      // v157: >5 MB school DB lives in IndexedDB; hydrate asynchronously on boot.
      var idbKey = DB_KEY;
      var bootDb = MEM_FALLBACK && MEM_FALLBACK.v === 2 ? MEM_FALLBACK : emptyDb();
      if (override) applySchoolProfile(bootDb, override);
      if (typeof sbIdbHydrateDB === 'function') {
        sbIdbHydrateDB(idbKey, function (hydrated) {
          if (DB_KEY !== idbKey) return;
          db = migrateV119(migrateTimetable(migrateV100(migrateV54(migrateV55(migrateV16(migrateV15(migrateV13(migrateV12(migrateStudentsV9(migrateFeesV7(migrateAttendance(hydrated))))))))))));
          MEM_FALLBACK = db;
          try { if (state && state.role) renderApp(); } catch (eR) {}
        });
      }
      return bootDb;
    }
    if (rawStored) {
      var raw = vaultDecode(rawStored);
      var d = null;
      try { d = raw ? JSON.parse(raw) : null; } catch (eParse) { d = null; }
      if (d && d.v === 2) {
        var m = migrateV119(migrateTimetable(migrateV100(migrateV54(migrateV55(migrateV16(migrateV15(migrateV13(migrateV12(migrateStudentsV9(migrateFeesV7(migrateAttendance(d))))))))))));
        // Scale perf: skip redundant re-seal + double localStorage write on clean boot
        // when the stored DB is already sealed and migrations changed nothing.
        var wasSealed = (typeof VAULT_PREFIX === 'string') && rawStored.indexOf(VAULT_PREFIX) === 0;
        if (!wasSealed || JSON.stringify(m) !== raw) saveDB(m);
        else MEM_FALLBACK = m;
        return m;
      }
      if (d) {
        // Parsed but unknown version: keep a backup, never wipe silently.
        pendingBak = rawStored;
      } else {
        // Corrupt JSON: the .bak holds the last successfully saved DB.
        var recovered = sbLoadBak();
        if (recovered) {
          try { toast(t('sbRecoveredBak')); } catch (eT) {}
          return recovered;
        }
        // .bak is corrupt/missing too: quarantine the torn payload so
        // it can still be recovered by hand, and warn persistently.
        try { localStorage.setItem(DB_KEY + '.quarantine', rawStored); } catch (eQ) {}
        sbStorageWarnSet('corrupt');
        try { toast(t('sbDataCorrupt')); } catch (eT2) {}
      }
    }
  } catch (e) { /* storage unavailable — fall back to memory */ }
  // v36: a fresh device starts EMPTY — the demo DB no longer seeds on
  // boot (audit item 17). The seed function stays in the code for TESTS
  // ONLY (harness fixtures); no account path may call it to populate a
  // school, and no UI reaches the boot DB anymore (every account opens
  // its own DB key). Existing stored DBs are untouched — only devices
  // that never stored anything get the empty start.
  var fresh = emptyDb();
  if (override) applySchoolProfile(fresh, override);
  saveDB(fresh);
  // The fresh save rewrote .bak with the empty DB — restore the
  // unknown-version backup on top of it (it is the only copy left).
  if (pendingBak) { try { localStorage.setItem(DB_KEY + '.bak', pendingBak); } catch (eB) {} }
  return fresh;
}
function sbLoadBak() {
  // B17 (H-8): read DB_KEY + '.bak' (rewritten by saveDB on every
  // successful save). Returns the migrated DB, or null when the .bak
  // is missing, corrupt, or the wrong version.
  try {
    var raw = vaultDecode(localStorage.getItem(DB_KEY + '.bak'));
    if (!raw) return null;
    var d = JSON.parse(raw);
    if (!d || d.v !== 2) return null;
    var m = migrateV119(migrateTimetable(migrateV100(migrateV54(migrateV55(migrateV16(migrateV15(migrateV13(migrateV12(migrateStudentsV9(migrateFeesV7(migrateAttendance(d))))))))))));
    saveDB(m);
    return m;
  } catch (e) { return null; }
}
var MEM_FALLBACK = null;
function sbIsQuotaError(e) {
  // B18 (H-9): localStorage throws a DOMException named
  // QuotaExceededError (code 22 in older browsers) when the device
  // storage is full.
  if (!e) return false;
  return e.name === 'QuotaExceededError' || e.code === 22 || /quota/i.test(String(e.message || ''));
}
function saveDB(db) {
  // B17 (H-8): the .bak is rewritten on every successful save (not
  // only on version change), so it always holds the last good DB.
  // A failing .bak write never breaks the primary save.
  // Scale (v157): if localStorage is full because .bak/.quarantine hold an older
  // full copy (~50% of the 5 MB quota), free them and retry the primary save.
  // If the sealed DB still exceeds localStorage (>5 MB), store a tiny pointer
  // ('ss_idb_ptr:<key>') in localStorage and persist the full DB in IndexedDB.
  var ok = false;
  var s = '';
  try {
    // v147: the DB (and its .bak twin) are sealed at rest. vaultEncode
    // falls back to plaintext if sealing ever fails, so a save can
    // never fail because of the vault.
    s = vaultEncode(JSON.stringify(db));
    try {
      localStorage.setItem(DB_KEY, s);
      ok = true;
    } catch (eFirst) {
      if (sbIsQuotaError(eFirst)) {
        try { localStorage.removeItem(DB_KEY + '.bak'); } catch (eRm1) {}
        try { localStorage.removeItem(DB_KEY + '.quarantine'); } catch (eRm2) {}
        try {
          localStorage.setItem(DB_KEY, s);
          ok = true;
        } catch (eSecond) {
          if (sbIsQuotaError(eSecond) && typeof sbIdbSupported === 'function' && sbIdbSupported()) {
            try { localStorage.setItem(DB_KEY, SB_IDB_PTR_PREFIX + DB_KEY); } catch (ePtr) {}
            ok = true;
          } else {
            throw eSecond;
          }
        }
      } else {
        throw eFirst;
      }
    }
    if (ok && !(typeof sbIsIdbPointer === 'function' && sbIsIdbPointer(localStorage.getItem(DB_KEY)))) {
      try { localStorage.setItem(DB_KEY + '.bak', s); } catch (eBak) {}
    }
  } catch (e) {
    MEM_FALLBACK = db;
    // B18 (H-9): a full device must never fall back to memory-only
    // silently — raise a sticky warning with a way out.
    if (sbIsQuotaError(e)) sbStorageWarnSet('quota');
  }
  if (s && typeof sbIdbMirrorSet === 'function') sbIdbMirrorSet(DB_KEY, s);
  MEM_FALLBACK = db;
  // A successful save means the device is no longer full (photos were
  // removed or space was freed elsewhere) — clear the quota warning.
  // A 'corrupt' warning is NOT cleared here: it is only resolved by a
  // backup restore (restoreFullBackup) or a session dismiss.
  if (ok) sbStorageWarnClear('quota');
  sbSyncOnSave(); // v31: server-first — queue + push local changes (no-op for local-only accounts)
  return ok;
}

/* ================= storage warnings (B17/B18) ================= */
// A sticky (non-toast) warning bar: it survives reloads until the
// condition is resolved, because a 2.6 s toast is not enough for
// "your data did not save" or "your data was corrupt". The marker
// lives in localStorage; the bar is rendered by renderApp().
var SB_STORAGE_WARN_KEY = 'schoolSaathiStorageWarn';
var sbStorageWarnCur = null; // in-memory current warning — the source of truth for this session (on a quota-full device even the marker write can fail, so the bar must not depend on it)
var sbStorageWarnDismissed = false; // session-only: a dismiss hides the bar until the next reload
function sbStorageWarnLoad() {
  if (sbStorageWarnCur) return sbStorageWarnCur;
  try { var r = vaultDecode(localStorage.getItem(SB_STORAGE_WARN_KEY)); return r ? JSON.parse(r) : null; }
  catch (e) { return null; }
}
function sbStorageWarnSet(kind, detail) {
  sbStorageWarnCur = { kind: kind, at: new Date().toISOString(), detail: detail || '' };
  try { localStorage.setItem(SB_STORAGE_WARN_KEY, vaultEncode(JSON.stringify(sbStorageWarnCur))); } catch (e) {}
  sbStorageWarnDismissed = false;
  sbStorageWarnRender();
}
function sbStorageWarnClear(kind) {
  var cur = sbStorageWarnLoad();
  if (kind && cur && cur.kind !== kind) return;
  sbStorageWarnCur = null;
  try { localStorage.removeItem(SB_STORAGE_WARN_KEY); } catch (e) {}
  sbStorageWarnRender();
}
function sbStorageWarnDismiss() { sbStorageWarnDismissed = true; sbStorageWarnRender(); }
function sbStorageWarnRender() {
  try {
    if (typeof document === 'undefined' || !document.getElementById) return;
    var warn = sbStorageWarnDismissed ? null : sbStorageWarnLoad();
    var bar = document.getElementById('storageWarn');
    if (!warn) { if (bar && bar.classList) bar.classList.add('hidden'); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'storageWarn';
      bar.style.cssText = 'margin:8px 12px 0;padding:10px 12px;border:1px solid #f59e0b;background:#fffbeb;border-radius:8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:14px;';
      var main = (document.querySelector && document.querySelector('.main')) || null;
      var page = document.getElementById('page');
      if (main && page && main.insertBefore) main.insertBefore(bar, page);
      else if (main && main.appendChild) main.appendChild(bar);
      else if (document.body && document.body.appendChild) document.body.appendChild(bar);
      else return;
    }
    var msg = warn.kind === 'quota' ? t('sbStorageQuota') : t('sbDataCorrupt');
    var act = warn.kind === 'quota'
      ? '<button type="button" class="btn sm" onclick="sbStorageFreePhotos()">' + esc(t('sbStorageRemovePhotos')) + '</button>'
      : '<button type="button" class="btn sm" onclick="sbStorageOpenRestore()">' + esc(t('sbStorageRestoreBackup')) + '</button>';
    bar.innerHTML = '<span>' + esc(msg) + '</span> ' + act + ' <button type="button" class="btn ghost sm" onclick="sbStorageWarnDismiss()">' + esc(t('closeW')) + '</button>';
    if (bar.classList) bar.classList.remove('hidden');
  } catch (e) {}
}
function sbStorageOpenRestore() {
  // B17: the corrupt-data bar sends the user to Settings, where the
  // backup-restore file picker lives (restoring also clears the
  // warning — see restoreFullBackup).
  try { if (state && state.user) go('settings'); } catch (e) {}
}
function sbStorageFreePhotos() {
  // B18 (H-9): remove student photos oldest-first until a save
  // succeeds, or until no photos are left. Only runs on an explicit
  // tap of the warning bar's button; every removal is logged.
  var students = (db.students || []).filter(function (s) { return s.photo; });
  students.sort(function (a, b) {
    var da = String(a.admissionDate || ''), dbb = String(b.admissionDate || '');
    return da < dbb ? -1 : (da > dbb ? 1 : 0);
  });
  var removed = 0;
  while (students.length) {
    var s = students.shift();
    s.photo = '';
    removed++;
    if (saveDB(db)) {
      try { logAudit('Photos removed to free storage', removed + ' oldest photos removed'); } catch (eL) {}
      toast(t('sbPhotosRemoved').replace('{n}', String(removed)));
      try { renderApp(); } catch (eR) {}
      return removed;
    }
  }
  // No photos left (or none at all) — the sticky warning stays up.
  return 0;
}
var db = loadDB();

/* ================= state ================= */
var state = { role: null, user: null, view: 'dashboard', lang: (typeof curLang !== 'undefined' ? curLang : 'en'), admReqFilter: 'All', feeFilter: 'All', feeType: 'All', feeSearch: '', feeLimit: 120, feeStudent: null, feeGenMonth: collectMonthDefault(), feeFormOpen: false, feePreselect: null, feeEditId: null, stuSearch: '', stuClass: 'All', stuSection: 'All', stuSession: 'All', stuGender: 'All', stuFee: 'All', stuStatus: 'All', stuPage: 1, stuSort: 'name', stuSortDir: 1, profileStudent: null, profileTab: 'overview', attCls: '10th-A', attDate: '', ttCls: '', examId: 'ex1', stuSel: {}, collectStudent: null, collectRecordId: null, savedReceiptId: null, actSearch: '', actAction: 'All', actActor: 'All', actFrom: '', actTo: '', actLimit: 50, sb: null, rcCls: '', rcExam: '', rcStudent: '', superSchools: null, superStats: null, superLoaded: false };
// v148 (bug 1): a nav press queued on mousedown — see queueNav below.
var pendingNav = null;
// v148 (bug 8): has the admin picked an attendance class yet? The
// first-open fallback (first class WITH students) runs only until then.
var attClsPicked148 = false;
// v148 (bug 2): the first post-login sync is still running for a
// server-linked school whose local db is empty — the dashboard shows a
// loading state instead of 0s until the first cycle settles.
var sbFirstLoadPending = false;
var sbFirstLoadTimer = null;
function sbFirstLoadBegin() {
  // Called from loginAs, before the first render: only a server-linked
  // school with an empty local db can flash 0s (a fresh device pulls
  // the real numbers seconds later). The flag clears when the first
  // cycle writes a terminal status (sbSetStatus) or after 12s,
  // whichever comes first — an offline login must never show
  // "Loading…" forever.
  try {
    if (state.role !== 'school' || !state.user || !state.user.sbUid) return;
    var empty = !(db.students && db.students.length) && !(db.teachers && db.teachers.length) && !(db.feeRecords && db.feeRecords.length);
    if (!empty) return;
    sbFirstLoadPending = true;
    if (typeof setTimeout === 'function') {
      if (sbFirstLoadTimer) clearTimeout(sbFirstLoadTimer);
      sbFirstLoadTimer = setTimeout(function () { sbFirstLoadDone(); }, 12000);
    }
  } catch (e) {}
}
function sbFirstLoadDone() {
  if (!sbFirstLoadPending) return;
  sbFirstLoadPending = false;
  if (sbFirstLoadTimer) { try { clearTimeout(sbFirstLoadTimer); } catch (e) {} sbFirstLoadTimer = null; }
  try { if (state.view === 'dashboard' && state.role === 'school') renderApp(); } catch (e2) {}
}
/* Phase 2: bulk import + promotion state (in-memory only, never persisted). */
var importState = { rows: null, fileName: '', result: null };
var promoState = null;
var pendingIdPrint = []; // student ids queued for the ID-card print flow (in-memory only).
var collectDraft = null; // in-memory draft of the receipt being collected (never persisted until saved).

/* ================= utils ================= */
function $(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
// v135 (audit fix): jsAttr — a value for use as a JS string argument INSIDE an
// HTML handler attribute, e.g. onclick="fn(" + jsAttr(x) + ")". esc() alone is
// wrong there: the HTML parser decodes &#39; back to a quote BEFORE the JS
// runs, so an apostrophe in a user-entered class/subject name still broke the
// handler with a SyntaxError (and was an injection vector). JSON.stringify
// emits a valid double-quoted JS string; esc() then makes it attribute-safe,
// and the HTML decode restores exactly that JS literal.
function jsAttr(s) { return esc(JSON.stringify(String(s == null ? '' : s))); }

/* ================= photos + school logo (v8) ================= */
function initialsOf(name) { return String(name || '').split(' ').filter(function (w) { return w; }).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase(); }
function avatarHTML(photo, name, cls) {
  var c = cls || 'avatar';
  var u = photo ? sbDisplayPhoto(photo) : ''; // v145: '' when the photo is an unsigned private-bucket URL
  if (u) return '<span class="' + c + ' has-photo"><img src="' + esc(u) + '" alt=""></span>';
  return '<span class="' + c + '">' + esc(initialsOf(name)) + '</span>';
}
function photoPrevHTML(photo, name) {
  var u = photo ? sbDisplayPhoto(photo) : ''; // v145
  if (u) return '<img class="photo-prev" src="' + esc(u) + '" alt="">';
  return '<span class="photo-prev">' + esc(initialsOf(name)) + '</span>';
}
function fitWithin(w, h, max) {
  w = +w || 0; h = +h || 0; max = +max || 0;
  if (!w || !h || !max) return { w: 0, h: 0 };
  var s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}
function dataUrlBytes(url) { var p = String(url || '').split(',')[1] || ''; return Math.floor(p.length * 0.75); }
function compressAttempts(w, h, opts) {
  var list = [];
  if (opts.format === 'png') {
    [opts.max, Math.round(opts.max / 2)].forEach(function (m) { var d = fitWithin(w, h, m); list.push({ w: d.w, h: d.h, q: 1, format: 'png' }); });
  } else {
    [0.8, 0.7, 0.6, 0.5].forEach(function (q) { var d = fitWithin(w, h, opts.max); list.push({ w: d.w, h: d.h, q: q, format: 'jpeg' }); });
    [384, 256].forEach(function (m) { var d = fitWithin(w, h, m); list.push({ w: d.w, h: d.h, q: 0.6, format: 'jpeg' }); });
  }
  return list;
}
var PHOTO_MAX = 512, PHOTO_CAP = 120 * 1024, LOGO_MAX = 256, LOGO_CAP = 250 * 1024;
var pendingPhoto = null, pendingLogo = null;
// v152 (Bug A): compression is async — a Save tapped while a file is
// still compressing must WAIT for it, never silently drop the pick.
// logoCompressing/photoCompressing count the in-flight compressions
// (a second pick while one is running starts another); logoSavePending
// is a settings save deferred until the logo lands, photoSavePending
// holds the {id, mode} of a student save deferred until the photo lands.
var logoCompressing = 0, photoCompressing = 0;
var logoSavePending = false, photoSavePending = null;
function compressImageFile(file, opts, cb) {
  // v82: the guard must NOT require Image — the small-file fast path
  // (FileReader only) is the whole point of v82, and it must work even
  // where Image/canvas is unavailable. Image is required only by the
  // large-file down-size branch below.
  if (typeof FileReader === 'undefined' || typeof document === 'undefined' || !document.createElement) { cb(null, 'not-supported'); return; }
  if (!file) { cb(null, 'no-file'); return; }
  var reader = new FileReader();
  reader.onerror = function () { cb(null, 'read-failed'); };
  reader.onload = function () {
    // v82 (Phase 3): a file already under the cap needs no canvas work —
    // use its data URL directly. The Image/canvas path is only for
    // down-sizing large files, and it can stall (a hung Image load
    // leaves the preview blank and the save with no photo). A small
    // file is already a compressed JPEG/PNG, so its data URL is safe
    // to store and display as-is.
    var raw = reader.result;
    if (typeof raw === 'string' && file.size && file.size <= opts.cap && dataUrlBytes(raw) <= opts.cap) { cb(raw, null); return; }
    if (typeof Image === 'undefined') { cb(null, 'not-supported'); return; }
    var img = new Image();
    img.onerror = function () { cb(null, 'bad-image'); };
    img.onload = function () {
      try {
        var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
        if (!iw || !ih) { cb(null, 'bad-image'); return; }
        var attempts = compressAttempts(iw, ih, opts);
        for (var i = 0; i < attempts.length; i++) {
          var a = attempts[i];
          var c = document.createElement('canvas');
          c.width = a.w; c.height = a.h;
          var cx = c.getContext('2d');
          if (!cx) { cb(null, 'no-canvas'); return; }
          if (a.format === 'jpeg') { cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, a.w, a.h); }
          cx.drawImage(img, 0, 0, a.w, a.h);
          var url = a.format === 'png' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', a.q);
          if (dataUrlBytes(url) <= opts.cap) { cb(url, null); return; }
        }
        cb(null, 'too-big');
      } catch (e) { cb(null, 'compress-failed'); }
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}
function onStudentPhoto(input) {
  var file = input && input.files && input.files[0];
  if (!file) return;
  // v82 (Phase 3): the preview must update as soon as a file is chosen,
  // even before compression finishes — show the raw file immediately via
  // an object URL, then replace it with the compressed data URL when
  // compression completes. This also makes a stalled compression visible
  // (the raw preview shows) instead of leaving a bare placeholder.
  var prev = $('fStPhotoPrev');
  var rawUrl = null;
  try { if (typeof URL !== 'undefined' && URL.createObjectURL) rawUrl = URL.createObjectURL(file); } catch (e) {}
  if (rawUrl && prev) prev.innerHTML = '<img class="photo-prev" src="' + esc(rawUrl) + '" alt="">';
  photoCompressing++;
  compressImageFile(file, { max: PHOTO_MAX, cap: PHOTO_CAP, format: 'jpeg' }, function (url, err) {
    if (!url) { toast(err === 'too-big' ? t('tPhotoTooBig') : t('tPhotoError')); input.value = ''; if (prev) prev.innerHTML = photoPrevHTML(null, $('fStName') ? $('fStName').value : ''); }
    else {
      pendingPhoto = url;
      if (prev) prev.innerHTML = photoPrevHTML(url, $('fStName') ? $('fStName').value : '');
    }
    // v152 (Bug A): the compression landed — run a save that was
    // deferred while it was in flight (it saves WITH the photo now).
    photoCompressing = Math.max(0, photoCompressing - 1);
    if (photoSavePending) { var ps152 = photoSavePending; photoSavePending = null; retryPhotoSave(ps152); }
  });
}
function clearStudentPhoto() {
  pendingPhoto = '';
  var inp = $('fStPhoto'); if (inp) inp.value = '';
  var prev = $('fStPhotoPrev');
  if (prev) prev.innerHTML = photoPrevHTML(null, $('fStName') ? $('fStName').value : '');
}
function onSchoolLogo(input) {
  var file = input && input.files && input.files[0];
  if (!file) return;
  // v82: same immediate-preview rule as the student photo — show the raw
  // file at once via an object URL, then the compressed data URL.
  var prev = $('fPfLogoPrev');
  var rawUrl = null;
  try { if (typeof URL !== 'undefined' && URL.createObjectURL) rawUrl = URL.createObjectURL(file); } catch (e) {}
  if (rawUrl && prev) prev.innerHTML = '<img class="photo-prev" src="' + esc(rawUrl) + '" alt="">';
  logoCompressing++;
  compressImageFile(file, { max: LOGO_MAX, cap: LOGO_CAP, format: 'png' }, function (url, err) {
    if (!url) { toast(err === 'too-big' ? t('tLogoTooBig') : t('tPhotoError')); input.value = ''; if (prev) prev.innerHTML = '<span class="photo-prev">🎓</span>'; }
    else {
      pendingLogo = url;
      if (prev) prev.innerHTML = '<img class="photo-prev" src="' + esc(url) + '" alt="">';
    }
    // v152 (Bug A): the compression landed — run a save that was
    // deferred while it was in flight (it saves WITH the logo now).
    logoCompressing = Math.max(0, logoCompressing - 1);
    if (logoSavePending) { logoSavePending = false; retryLogoSave(); }
  });
}
/* v83 (Phase 3): the file input's `change` event is the ONLY trigger for
   onStudentPhoto — and in the cloud browser it does not always fire when
   a file is set (v81/v82: the file name showed but the preview never
   updated, so the photo was never read). A short poll watches the input
   while the Edit Student form is open and processes a newly-selected
   file even when no change event arrives. It is a no-op when the event
   fires normally (pendingPhoto is already set for that file). */
var photoWatchId = null, photoWatchFile = null;
function startPhotoWatch() {
  stopPhotoWatch();
  photoWatchFile = null;
  if (typeof setInterval === 'undefined') return;
  photoWatchId = setInterval(function () {
    try {
      var input = $('fStPhoto');
      if (!input) { stopPhotoWatch(); return; }
      var file = input.files && input.files[0];
      if (!file) { photoWatchFile = null; return; }
      if (file === photoWatchFile) return;
      if (pendingPhoto) { photoWatchFile = file; return; }
      photoWatchFile = file;
      onStudentPhoto(input);
    } catch (e) { /* the watch must never break the form */ }
  }, 400);
}
function stopPhotoWatch() {
  if (photoWatchId !== null) { try { clearInterval(photoWatchId); } catch (e) {} photoWatchId = null; }
  photoWatchFile = null;
}
function clearSchoolLogo() {
  pendingLogo = '';
  var inp = $('fPfLogo'); if (inp) inp.value = '';
  var prev = $('fPfLogoPrev');
  if (prev) prev.innerHTML = '<span class="photo-prev">🎓</span>';
}
function retryLogoSave() {
  // v152 (Bug A): re-run the settings save deferred while the logo
  // was still compressing. If the user has already left Settings
  // there is no form to save — drop the retry.
  try { if (!$('fPfName')) return; } catch (e) { return; }
  saveSettings({ preventDefault: function () {} });
}
function retryPhotoSave(ps) {
  // v152 (Bug A): re-run the student save deferred while the photo
  // was still compressing. If the form is already closed, drop it.
  try { if (!$('fStName')) return; } catch (e) { return; }
  saveStudent({ preventDefault: function () {} }, ps.id, ps.mode);
}
function inr(n) { return '₹' + Number(n).toLocaleString('en-IN'); }
function num(n) { return Number(n).toLocaleString('en-IN'); }
function todayIST() { // IST calendar date, in ANY runtime timezone.
  // IST is always UTC+5:30, so the IST date is just the UTC date of
  // (now + 5.5h). The old formula added getTimezoneOffset() too, which
  // cancelled the shift in IST itself: on an IST phone it returned the
  // UTC date, i.e. yesterday before 05:30 IST — and it shifted the other
  // way on a UTC runner (v115: CI failed two v100 tests on exactly this).
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}
var toastTimer = null;
function toast(msg, type) {
  // v201 PR#128 B3: optional variant (success | error | info). Backward compatible: no type = default look.
  var t = $('toast'); t.textContent = msg;
  t.classList.remove('toast-success', 'toast-error', 'toast-info');
  if (type === 'success' || type === 'error' || type === 'info') t.classList.add('toast-' + type);
  t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(function () {
    // v44: re-query the node (a re-render may have replaced it) and
    // clear the text when hiding, so stale text can never be read as
    // a toast still pinned on screen.
    var el = $('toast'); if (el) { el.classList.remove('show'); el.textContent = ''; }
  }, 2600);
}
// Minimal loading state for async flows (L-18): disables a button and
// swaps its label to a busy text while the work runs; call the returned
// restore() when done. Safe when the button is gone (re-rendered) or
// null — restore() then does nothing.
function setBtnLoading(btn, busyText) {
  if (!btn) return function () {};
  var prev = { disabled: btn.disabled, text: btn.textContent };
  try { btn.disabled = true; if (busyText) btn.textContent = busyText; } catch (e) {}
  return function () {
    try { btn.disabled = prev.disabled; btn.textContent = prev.text; } catch (e2) {}
  };
}
/* [v175] Extracted to js/modules/fees-ui.js */
/* [v175] Extracted to js/modules/students-ops.js */
/* ================= charts (hand-rolled SVG, animated) ================= */
function donutSVG(segments, size, centerTop, centerBottom) {
  size = size || 190;
  var r = 72, c = 2 * Math.PI * r, total = 0;
  segments.forEach(function (s) { total += s.value; });
  var off = 0, arcs = '';
  segments.forEach(function (s, i) {
    var frac = total ? s.value / total : 0, len = frac * c;
    arcs += '<circle class="donut-arc" cx="100" cy="100" r="' + r + '" fill="none" stroke="' + s.color + '" stroke-width="24" ' +
      'stroke-dasharray="0 ' + c.toFixed(1) + '" data-len="' + len.toFixed(1) + '" data-off="' + (-off).toFixed(1) + '" ' +
      'transform="rotate(-90 100 100)" data-tip="' + esc(s.label) + ': ' + num(s.value) + (s.pct != null ? ' (' + s.pct + '%)' : '') + '" />';
    off += len;
  });
  return '<svg viewBox="0 0 200 200" width="' + size + '" height="' + size + '" role="img" aria-label="Donut chart">' + arcs +
    '<text x="100" y="96" text-anchor="middle" font-size="30" font-weight="800" class="donut-val" fill="#0A1E4B">' + esc(centerTop) + '</text>' +
    '<text x="100" y="120" text-anchor="middle" font-size="12.5" class="donut-sub" fill="#64748B">' + esc(centerBottom) + '</text></svg>';
}
function animateDonuts(root) {
  (root || document).querySelectorAll('.donut-arc').forEach(function (arc, i) {
    var c = 2 * Math.PI * 72;
    setTimeout(function () {
      arc.setAttribute('stroke-dasharray', arc.getAttribute('data-len') + ' ' + c.toFixed(1));
      arc.setAttribute('stroke-dashoffset', arc.getAttribute('data-off'));
    }, 60 + i * 90);
  });
}
// Live issue 4 (24 Nov 2026): the y-axis max was rounded up to the next
// multiple of ₹50,000, so a ₹800 month rendered as a ~3px dash. Scale to a
// nice number just above the data instead, and label the axis in K/L.
function chartNiceMax(v) {
  if (!v || v <= 0) return 1000;
  var pow = Math.pow(10, Math.floor(Math.log10(v)));
  var n = v / pow;
  var nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return nice * pow;
}
function chartAxisLabel(v) {
  if (v >= 100000) return (v / 100000).toFixed(1).replace('.0', '') + 'L';
  if (v >= 1000) return (v / 1000).toFixed(1).replace('.0', '') + 'K';
  return String(Math.round(v));
}
function barChartSVG(data) {
  // data: [{label, collected, pending}]
  if (!data || !data.length) return '<div class="empty">' + t('tNoFeeData') + '</div>';
  var W = 560, H = 260, padL = 46, padB = 30, padT = 14, maxV = 0;
  data.forEach(function (d) { maxV = Math.max(maxV, d.collected || 0, d.pending || 0); });
  maxV = chartNiceMax(maxV);
  var iw = W - padL - 14, ih = H - padT - padB, n = data.length, gw = iw / n, bw = Math.min(26, gw / 3.4);
  var y = function (v) { return padT + ih - (v / maxV) * ih; };
  var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Fee collection trend">';
  [0, 0.5, 1].forEach(function (f) {
    var yy = padT + ih * (1 - f);
    s += '<line class="grid-ln" x1="' + padL + '" y1="' + yy + '" x2="' + (W - 10) + '" y2="' + yy + '"/>' +
      '<text class="axis-lbl" x="' + (padL - 6) + '" y="' + (yy + 4) + '" text-anchor="end">' + (f === 0 ? '0' : chartAxisLabel(f * maxV)) + '</text>';
  });
  data.forEach(function (d, i) {
    var cx = padL + gw * i + gw / 2, base = padT + ih;
    s += '<rect class="bar" x="' + (cx - bw - 3) + '" y="' + y(d.collected) + '" width="' + bw + '" height="' + (base - y(d.collected)) + '" fill="' + BLUE + '" rx="3" data-tip="' + (d.label || d.m) + ' Collected: ' + inr(d.collected) + '"/>';
    s += '<rect class="bar" x="' + (cx + 3) + '" y="' + y(d.pending) + '" width="' + bw + '" height="' + (base - y(d.pending)) + '" fill="' + ORANGE + '" rx="3" data-tip="' + (d.label || d.m) + ' Pending: ' + inr(d.pending) + '"/>';
    s += '<text class="axis-lbl" x="' + cx + '" y="' + (H - 8) + '" text-anchor="middle">' + (d.label || d.m) + '</text>';
  });
  s += '</svg>';
  return s;
}
function animateBars(root) {
  // Bars render at final height now (August bars looked empty mid-animation).
  // Only animate legacy bars that still carry data-y/data-h.
  (root || document).querySelectorAll('.bar').forEach(function (b) {
    if (!b.getAttribute('data-y')) return;
    b.setAttribute('y', b.getAttribute('data-y')); b.setAttribute('height', b.getAttribute('data-h'));
  });
}
/* v26: the line chart + its animation removed with the fake growth
   chart — schools carry no created-date, so no time series can be
   computed honestly. Fee trend still uses barChartSVG. */

/* ================= i18n ================= */
/* Phase 2 (v77): I18N strings table + t() moved to js/modules/i18n.js — loaded before app.js. */
function applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach(function (el) {
    var v = t(el.getAttribute('data-i18n'));
    if (v) el.textContent = v;
  });
  document.querySelectorAll('[data-i18n-html]').forEach(function (el) {
    var v = t(el.getAttribute('data-i18n-html'));
    if (v) el.innerHTML = v;
  });
  document.querySelectorAll('[data-i18n-ph]').forEach(function (el) {
    el.setAttribute('placeholder', t(el.getAttribute('data-i18n-ph')));
  });
  try {
    var nextLbl = (typeof curLang !== 'undefined' && curLang === 'hi') ? 'EN' : 'हिंदी';
    var lb = $('langBtn'); if (lb) lb.textContent = nextLbl;
    var llb = $('loginLangBtn'); if (llb) llb.textContent = nextLbl;
    if (document && document.documentElement) document.documentElement.lang = (typeof curLang !== 'undefined' ? curLang : 'en');
  } catch (eL) {}
}
function setLang(lang) {
  curLang = (lang === 'hi') ? 'hi' : 'en';
  try { localStorage.setItem(LANG_KEY, curLang); } catch (e) {}
  // v186 Batch 2: state.lang is the value the AI Center, certificates
  // and display prefs read — it was never assigned, so those screens
  // always rendered English. Keep it in sync with the toggle; langIsHi()
  // falls back to curLang when state.lang is absent (fresh boot).
  try { if (typeof state !== 'undefined' && state) state.lang = curLang; } catch (eS) {}
  try { if (typeof aiState !== 'undefined' && aiState) aiState.voiceLangSet = false; } catch (eV) {}
  try { applyI18n(); } catch (e2) {}
  try { if (typeof state !== 'undefined' && state && state.role) renderApp(); } catch (e3) {}
  return curLang;
}
function toggleLang() {
  return setLang((typeof curLang !== 'undefined' && curLang === 'hi') ? 'en' : 'hi');
}
/* ================= auth & shell ================= */
function showView(which) {
  hideTip();
  if (typeof closeUserMenu === 'function') closeUserMenu();
  var splash = $('bootSplash');
  if (splash) splash.classList.add('hidden');
  ['login', 'app'].forEach(function (id) { $(id).classList.toggle('hidden', id !== which); });
  window.scrollTo(0, 0);
}
function toggleUserMenu(ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  var drop = $('userMenuDrop'), btn = $('userMenuBtn');
  if (!drop) return false;
  var willOpen = drop.classList.contains('hidden');
  drop.classList.toggle('hidden', !willOpen);
  if (btn && btn.setAttribute) btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  return willOpen;
}
function closeUserMenu() {
  var drop = $('userMenuDrop'), btn = $('userMenuBtn');
  if (drop && drop.classList) drop.classList.add('hidden');
  if (btn && btn.setAttribute) btn.setAttribute('aria-expanded', 'false');
}
try {
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('click', function (ev) {
      var wrap = $('userMenuWrap');
      if (wrap && ev && ev.target && wrap.contains && !wrap.contains(ev.target)) closeUserMenu();
    });
    document.addEventListener('keydown', function (ev) {
      if (ev && ev.key === 'Escape') closeUserMenu();
    });
  }
} catch (e) {}
function showLogin() { showView('login'); try { $('sbStatus').textContent = sbStatusText(); } catch (e) {} if (typeof sbTurnstileMount === 'function') sbTurnstileMount('login', 'loginTurnstile', 'login'); $('loginId').focus(); }
function persistSession() {
  // The session lives in localStorage so it survives closing and reopening
  // the app (sessionStorage died with the tab/PWA, forcing a fresh login).
  // Phase 1 (CR-1/H-1): the stored session carries `at` — the time of
  // the interactive login. The 30-day max age is ABSOLUTE: re-persisting
  // (view changes, restores) keeps the original `at` when the account
  // is unchanged, so using the app never extends the lifetime. A fresh
  // `at` is stamped only when there is no stored session for this
  // account (fresh login, or a different account).
  try {
    if (state.role && state.user) {
      var at = Date.now();
      try {
        var prev = JSON.parse(vaultDecode(localStorage.getItem(SESSION_KEY)) || 'null');
        if (prev && prev.role === state.role && prev.email === state.user.email && typeof prev.at === 'number' && !isNaN(prev.at)) at = prev.at;
      } catch (e) {}
      localStorage.setItem(SESSION_KEY, vaultEncode(JSON.stringify({ role: state.role, email: state.user.email, view: state.view, at: at })));
    } else localStorage.removeItem(SESSION_KEY);
  } catch (e) { /* private mode — session just won't survive */ }
}
function clearStoredSession() {
  // Phase 1 (CR-1/H-1): drop every trace of the stored session — the
  // local session key (both storages) and the Supabase tokens.
  try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
  try { sessRemove(CLOUD_STUDENT_KEY); } catch (e2) {} // v61: an expired cloud session drops its snapshot too
  try { sessRemove(CLOUD_TEACHER_KEY); } catch (e3) {} // v62: same for a cloud teacher session
  sbClearSession();
}
function loginAs(a, opts) {
  state.role = a.role; state.user = a; state.view = 'dashboard';
  attClsPicked148 = false; // v148 (bug 8): a fresh login gets the smart attendance default again
  DB_KEY = dbKeyFor(a);
  db = loadDB(a.role === 'school' ? a : null);
  sbFirstLoadBegin(); // v148 (bug 2): arm the dashboard loading state before the first paint
  showView('app'); renderApp();
  persistSession();
  lastBackAt = 0; histExiting = false;
  histArmGuard(); // fresh history for this account: [dashboard, guard] — back from the dashboard warns first, it never re-enters another account
  if (!opts || !opts.silent) toast(t('tLoggedIn') + ' ' + a.name);
}
// Phase 1 (CR-1/H-1): restoreSession is ASYNC now — it returns
// Promise<boolean>. A server-linked school session is validated against
// the server before loginAs when the device is online; offline boot is
// unchanged (no validation attempt, no forced logout).
function restoreSession() {
  try {
    var raw = null;
    try { raw = vaultDecode(localStorage.getItem(SESSION_KEY)); } catch (e) {}
    if (!raw) {
      // One-time migration: an older build kept the session in
      // sessionStorage. Adopt it once so nobody is logged out by the update.
      try {
        var old = sessionStorage.getItem(SESSION_KEY);
        if (old) {
          // v147: the adopted value may be plaintext (old builds) or
          // sealed; decode it, then store it back sealed.
          var oldDec = vaultDecode(old);
          if (oldDec) {
            raw = oldDec;
            try { localStorage.setItem(SESSION_KEY, vaultEncode(oldDec)); } catch (e2) {}
            try { sessionStorage.removeItem(SESSION_KEY); } catch (e3) {}
          }
        }
      } catch (e4) {}
    }
    if (!raw) return Promise.resolve(false);
    var sv = JSON.parse(raw);
    // Phase 1 (CR-1/H-1): absolute 30-day max age, counted from the
    // interactive login (persistSession never refreshes `at`). A session
    // stored before this change has no timestamp and is treated as
    // expired, so every pre-fix session needs one fresh login after the
    // update. `at` is not a signature — anyone who can edit localStorage
    // can forge it; the server check below is the real boundary for
    // online school accounts. A future-dated `at` (beyond clock-skew
    // tolerance) is expired too, so a clock set back cannot keep a
    // session alive forever. The user is told to log in again — the
    // same message the server-side rejection shows — instead of being
    // dropped silently onto the login screen.
    if (typeof sv.at !== 'number' || isNaN(sv.at) || Date.now() - sv.at > SESSION_MAX_AGE_MS || sv.at > Date.now() + SESSION_CLOCK_SKEW_MS) {
      clearStoredSession();
      try { toast(t('sbStatusSessionExpired')); } catch (e) {}
      return Promise.resolve(false);
    }
    if (sv.role === 'teacher' && typeof sv.email === 'string' && sv.email.indexOf('cloud-teacher:') === 0) {
      // v62: a cloud teacher session restores from its stored snapshot
      // (the school's data was never on this device). No password is
      // stored; the token rides with the snapshot and is re-checked by
      // the server on every write, so a missing snapshot means a fresh login.
      try {
        var rawCloudT = sessGet(CLOUD_TEACHER_KEY);
        var cloudT = rawCloudT ? JSON.parse(rawCloudT) : null;
        if (cloudT && cloudT.acct && cloudT.slice && cloudT.token && cloudT.slice.teachers && cloudT.slice.teachers[0] && cloudT.slice.teachers[0].id === cloudT.acct.teacherId) {
          state.role = 'teacher'; state.user = cloudT.acct; state.cloudDb = cloudT.slice; state.cloudTeacherToken = cloudT.token; state.view = 'dashboard'; state.profileStudent = null;
          db = cloudT.slice; DB_KEY = 'schoolSaathiCloudDB';
          showView('app'); renderApp();
          persistSession();
          return Promise.resolve(true);
        }
      } catch (e3) {}
      return Promise.resolve(false);
    }
    if (sv.role === 'student' && typeof sv.email === 'string' && sv.email.indexOf('cloud-student:') === 0) {
      // v61: a cloud student session restores from its stored snapshot
      // (the school's data was never on this device). No PIN is stored,
      // so a missing snapshot means a fresh login.
      try {
        var rawCloud = sessGet(CLOUD_STUDENT_KEY);
        var cloud = rawCloud ? JSON.parse(rawCloud) : null;
        if (cloud && cloud.acct && cloud.slice && cloud.slice.students && cloud.slice.students[0] && cloud.slice.students[0].id === cloud.acct.studentId) {
          state.role = 'student'; state.user = cloud.acct; state.cloudDb = cloud.slice; state.view = 'dashboard'; state.profileStudent = null;
          state.cloudParentToken = cloud.token || null; // v141
          db = cloud.slice; DB_KEY = 'schoolSaathiCloudDB';
          showView('app'); renderApp();
          persistSession();
          sbRefreshSignedPhotos(); // v141: re-mint the signed photo on restore
          return Promise.resolve(true);
        }
      } catch (e3) {}
      return Promise.resolve(false);
    }
    if (sv.role === 'parent' && typeof sv.email === 'string' && sv.email.indexOf('cloud-parent:') === 0) {
      // v141: a cloud parent session restores from its snapshot like the
      // student one. The SQL 52 token rides with the snapshot (no PIN is
      // ever stored); without a token the photo could never re-mint, so a
      // tokenless pre-v141 snapshot means a fresh login.
      try {
        var rawCloudP = sessGet(CLOUD_STUDENT_KEY);
        var cloudP = rawCloudP ? JSON.parse(rawCloudP) : null;
        if (cloudP && cloudP.acct && cloudP.slice && cloudP.token && cloudP.acct.email === sv.email && cloudP.slice.students && cloudP.slice.students[0] && cloudP.slice.students[0].id === cloudP.acct.studentId) {
          state.role = 'parent'; state.user = cloudP.acct; state.cloudDb = cloudP.slice; state.view = 'dashboard'; state.profileStudent = null;
          state.cloudParentToken = cloudP.token;
          db = cloudP.slice; DB_KEY = 'schoolSaathiCloudDB';
          showView('app'); renderApp();
          persistSession();
          sbRefreshSignedPhotos();
          return Promise.resolve(true);
        }
      } catch (e3) {}
      return Promise.resolve(false);
    }
    if ((sv.role === 'principal' || sv.role === 'accountant' || sv.role === 'staff') && typeof sv.email === 'string' && sv.email.indexOf('cloud-staff:') === 0) {
      // v130: a cloud staff session restores from its stored snapshot
      // (the school's data was never on this device). Before v130 there
      // was NO cloud-staff branch — a reload signed the staff member out
      // (the v129 live check reproduced this for the principal, 15 Nov).
      // No password is stored; the token rides with the snapshot and is
      // re-checked by the server on every write, so a missing snapshot
      // means a fresh login.
      try {
        var rawCloudS = sessGet(CLOUD_STAFF_KEY);
        var cloudS = rawCloudS ? JSON.parse(rawCloudS) : null;
        if (cloudS && cloudS.acct && cloudS.slice && cloudS.token && cloudS.slice.staff && cloudS.slice.staff[0] && cloudS.slice.staff[0].id === cloudS.acct.staffId) {
          state.role = cloudS.acct.role; state.user = cloudS.acct; state.cloudDb = cloudS.slice; state.cloudStaffToken = cloudS.token; state.view = 'dashboard'; state.profileStudent = null;
          db = cloudS.slice; DB_KEY = 'schoolSaathiCloudDB';
          showView('app'); renderApp();
          persistSession();
          sbRefreshSignedPhotos(); // v140: staff photos sign through the staff token
          return Promise.resolve(true);
        }
      } catch (e3) {}
      return Promise.resolve(false);
    }
    if (sv.role === 'student' && typeof sv.email === 'string' && sv.email.indexOf('student:') === 0) {
      // Student sessions are not in schoolSaathiAccounts: the session
      // email carries schoolUid + studentId (student:<uid>:<id>).
      // Restore by looking the student up in that school's DB. A cleared
      // PIN invalidates the session.
      var parts = sv.email.split(':');
      var stuKey = 'schoolSaathiDB_' + (parts[1] || '');
      var stuDb = readDbByKey(stuKey);
      if (!stuDb) return Promise.resolve(false);
      migrateV54(migrateV55(migrateV12(stuDb)));
      var stu = (stuDb.students || []).find(function (x) { return x.id === parts[2]; });
      if (stu && (stu.parentPinHash || stu.parentPin)) {
        DB_KEY = stuKey;
        loginAs({ role: 'student', name: stu.name, sub: t('stuSub') + ' • ' + stu.name, email: sv.email, uid: 'student-' + stu.id, studentId: stu.id, schoolUid: parts[1] }, { silent: true });
        state.view = 'dashboard';
        renderApp();
        return Promise.resolve(true);
      }
      return Promise.resolve(false);
    }
    var a = findAccount(sv.email);
    if (!a || a.role !== sv.role) return Promise.resolve(false);
    if (a.role === 'teacher' && !readDbByKey(dbKeyFor(a))) return Promise.resolve(false); // the school's data left this device — no DB to open
    // Shared tail for school + teacher restores (loginAs + view).
    function finishRestore() {
      loginAs(a, { silent: true });
      var ss = sbLoadSession();
      if (ss && ss.user_id && (!ss.email || ss.email === sv.email)) state.sb = { uid: ss.user_id, email: ss.email || sv.email };
      // A restored super admin session reloads the platform lists: v94
      // never did, so a page reload left the dashboard and schools list
      // empty until the next fresh login. The stored access token is
      // passed explicitly — the anon key cannot read ss_schools.
      if (a.role === 'superadmin' && sbIsOnline()) sbLoadSuperData(ss && ss.access_token);
      state.view = (NAV[a.role] || []).some(function (n) { return n[0] === sv.view; }) ? sv.view : 'dashboard';
      if (state.view !== 'dashboard') histReplaceTop({ view: state.view }); // drop the guard: the restored view sits on top
      renderApp();
      persistSession(); // re-persist AFTER applying the view — the stored view must match what the user sees (`at` is preserved, see persistSession)
      return true;
    }
    // Phase 1 (CR-1/H-1): a server-linked school session is validated
    // before loginAs — but ONLY when online. Offline boot never attempts
    // validation and never forces a logout. Local-only schools and
    // teachers keep the old local-only restore path.
    if (a.role === 'school' && sbIsOnline() && (a.sbUid || sbLoadSession())) {
      return sbValidateSchoolSession().then(function (valid) {
        if (!valid) {
          clearStoredSession();
          try { toast(t('sbStatusSessionExpired')); } catch (e) {}
          return false;
        }
        // BAT review fix: finishRestore runs outside restoreSession's
        // try/catch (it is inside this .then), so a render/load error
        // here used to reject the boot promise with no handler — blank
        // app, no login screen, no sbBoot. Fail safe instead: false
        // shows the login screen, exactly like the sync path below.
        try { return finishRestore(); } catch (e2) { return false; }
      });
    }
    return Promise.resolve(finishRestore());
  } catch (e) { return Promise.resolve(false); }
}
function switchAuth(tab) {
  var tabs = { login: ['tabLogin', 'loginForm', 'loginErr', 'loginId'], signup: ['tabSignup', 'signupForm', 'signupErr', 'suSchool'], student: ['tabStudent', 'studentForm', 'studentErr', 'studentAdmNo'], teacher: ['tabTeacher', 'teacherForm', 'teacherErr', 'teacherEmail'], parent: ['tabParent', 'parentForm', 'parentErr', 'parentAdmNo'], staff: ['tabStaff', 'staffForm', 'staffErr', 'staffEmail'] };
  Object.keys(tabs).forEach(function (k) {
    var ids = tabs[k];
    var tb = $(ids[0]);
    if (tb) tb.classList.toggle('on', tab === k);
    $(ids[1]).classList.toggle('hidden', tab !== k);
    $(ids[2]).classList.add('hidden');
  });
  $('recoverForm').classList.add('hidden');
  $('resetForm').classList.add('hidden');
  // v47: "Forgot password?" only on the Log In tab (signup/student/teacher have their own flows).
  var fr47 = $('forgotRow');
  if (fr47) fr47.classList.toggle('hidden', tab !== 'login');
  // v35: the student form picks the school first — every school's first
  // student is ADM-2025-001, so a bare admission number matches the
  // wrong school (the same trap the v34 parent picker fixed).
  if (tab === 'login' && typeof sbTurnstileMount === 'function') sbTurnstileMount('login', 'loginTurnstile', 'login');
  if (tab === 'signup' && typeof sbTurnstileMount === 'function') sbTurnstileMount('signup', 'suTurnstile', 'signup');
  if (tab === 'student') fillSchoolPicker('studentSchool');
  if (tab === 'teacher') fillSchoolPicker('teacherSchool', { neutral: true }); // v62: optional for teachers (the old flow had no school field)
  if (tab === 'parent') fillSchoolPicker('parentSchool'); // v86: same school picker as the student form
  if (tab === 'staff') fillSchoolPicker('staffSchool', { neutral: true }); // v88: optional for staff (the role comes from the account)
  setTimeout(function () { $(tabs[tab][3]).focus(); }, 50);
  syncWelcomeHeading(); // v112: switchAuth hides the reset forms, so the heading is Welcome back again
}
function togglePw(id, btn) {
  var el = $(id);
  if (!el) return;
  var show = el.type === 'password';
  el.type = show ? 'text' : 'password';
  if (btn) { btn.textContent = show ? '🙈' : '👁'; btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); }
  el.focus();
}
function fillSchoolPicker(selId, opts) {
  var sel = $(selId);
  if (!sel) return;
  // v166: Student/Parent/Teacher/Staff login uses a private School Code <input>,
  // never a public dropdown exposing all customer schools.
  if (sel.tagName && sel.tagName.toUpperCase() === 'INPUT') return;
  var schools = loadAccounts().filter(function (a) { return a.role === 'school'; }).filter(function (a) { return !!readDbByKey(dbKeyFor(a)); });
  var cur = sel.value;
  // v62: the teacher picker is optional (the old flow had no school
  // field at all), so it starts with a neutral option.
  var neutral = opts && opts.neutral ? '<option value="">' + esc(t('tchrNoSchoolPick')) + '</option>' : '';
  sel.innerHTML = neutral + schools.map(function (a) { return '<option value="' + esc(a.uid) + '">' + esc(a.school) + '</option>'; }).join('');
  if (cur && schools.some(function (a) { return a.uid === cur; })) sel.value = cur;
  // v61: cloud schools — on the server but not on this device. A school
  // already local is listed once (local wins: it works offline too).
  if (typeof fetch !== 'function') return;
  var localServerIds = {};
  try {
    var m = sbServerSchoolMap();
    Object.keys(m).forEach(function (k) { localServerIds[m[k]] = true; });
  } catch (e2) {}
  var appendCloud = function (list) {
    if (!list || !list.length) return;
    if ($(selId) !== sel) return; // the login view re-rendered meanwhile
    var cur2 = sel.value;
    var opts = list.filter(function (s) { return s && s.id && !localServerIds[s.id]; }).map(function (s) {
      return '<option value="cloud:' + esc(s.id) + '">' + esc(s.name) + (s.city ? ' • ' + esc(s.city) : '') + esc(t('cloudSuffix')) + '</option>';
    }).join('');
    if (!opts) return;
    sel.innerHTML = sel.innerHTML + opts;
    if (cur2) sel.value = cur2;
    if (selId === 'teacherSchool') onTeacherSchoolChange(); else onStudentSchoolChange();
  };
  if (cloudSchoolsCache) { appendCloud(cloudSchoolsCache); return; }
  sbPublicSchools().then(appendCloud);
}
function onStudentSchoolChange() {
  var sel = $('studentSchool');
  var hint = $('studentCloudHint');
  if (!sel || !hint) return;
  hint.classList.toggle('hidden', !(sel.value && sel.value.indexOf('cloud:') === 0));
}
function onParentSchoolChange() { // v86: the parent form's cloud hint, same as the student one
  var sel = $('parentSchool');
  var hint = $('parentCloudHint');
  if (!sel || !hint) return;
  hint.classList.toggle('hidden', !(sel.value && sel.value.indexOf('cloud:') === 0));
}
function onStaffSchoolChange() { // v88: the staff form's cloud hint, same as the teacher one
  var sel = $('staffSchool');
  var hint = $('staffCloudHint');
  if (!sel || !hint) return;
  hint.classList.toggle('hidden', !(sel.value && sel.value.indexOf('cloud:') === 0));
}
function onTeacherSchoolChange() {
  var sel = $('teacherSchool');
  var hint = $('teacherCloudHint');
  if (!sel || !hint) return;
  hint.classList.toggle('hidden', !(sel.value && sel.value.indexOf('cloud:') === 0));
}
function findStudentByAdmNoInSchool(admNo, accountUid) {
  // v34 (P1-6) / v35: search ONE school's DB only. A device-wide scan
  // returns the first ADM-2025-001 on the device, which is a different
  // school's child.
  var want = String(admNo || '').trim().toLowerCase();
  if (!want) return null;
  var a = loadAccounts().filter(function (x) { return x.uid === accountUid; })[0];
  if (!a) return null;
  var key = dbKeyFor(a);
  var d = readDbByKey(key);
  if (!d) return null;
  migrateV54(migrateV55(migrateV12(d)));
  var found = null;
  (d.students || []).some(function (s) {
    if (String(s.admissionNo || '').trim().toLowerCase() === want) { found = { student: s, dbKey: key, db: d }; return true; }
    return false;
  });
  return found;
}
/* v54 (A1): local rate limit on student PIN guesses. 5 wrong attempts
   lock that student's login on this device for 15 minutes. The record
   lives in localStorage, so it survives reloads — but clearing
   localStorage resets it. This stops casual guessing, not a determined
   local attacker with device access (stated honestly, per the triage). */
var PIN_FAIL_KEY = 'schoolSaathiPinFails';
var PIN_MAX_FAILS = 5;
var PIN_LOCK_MS = 15 * 60 * 1000;
function pinFailKey(schoolUid, studentId) { return (schoolUid || '') + ':' + (studentId || ''); }
function pinFailsLoad() { try { var r = vaultDecode(localStorage.getItem(PIN_FAIL_KEY)); if (r) { var m = JSON.parse(r); if (m && typeof m === 'object') return m; } } catch (e) {} return {}; }
function pinFailsSave(m) { try { localStorage.setItem(PIN_FAIL_KEY, vaultEncode(JSON.stringify(m))); } catch (e) {} }
function pinLockUntil(schoolUid, studentId) { var r = pinFailsLoad()[pinFailKey(schoolUid, studentId)]; if (r && r.lockedUntil && Date.now() < r.lockedUntil) return r.lockedUntil; return 0; }
function pinFailRecord(schoolUid, studentId) {
  var m = pinFailsLoad(); var k = pinFailKey(schoolUid, studentId); var r = m[k] || { n: 0, lockedUntil: 0 };
  r.n++;
  if (r.n >= PIN_MAX_FAILS) { r.lockedUntil = Date.now() + PIN_LOCK_MS; r.n = 0; }
  m[k] = r; pinFailsSave(m); return r.lockedUntil;
}
function pinFailClear(schoolUid, studentId) { var m = pinFailsLoad(); var k = pinFailKey(schoolUid, studentId); if (m[k]) { delete m[k]; pinFailsSave(m); } }
/* v59 (H-4): local rate limit on school/teacher password guesses — the
   same pattern as the student PIN lockout above. 5 wrong attempts lock
   that email's LOCAL login on this device for 15 minutes. The record
   lives in localStorage, so it survives reloads — but clearing
   localStorage resets it. This stops casual guessing, not a determined
   local attacker with device access (stated honestly, per the triage).
   It never blocks a server login: the lock only gates the local
   password check in sbLocalLogin / doTeacherLogin. */
var LOGIN_FAIL_KEY = 'schoolSaathiLoginFails';
var LOGIN_MAX_FAILS = 5;
var LOGIN_LOCK_MS = 15 * 60 * 1000;
function loginFailKey(email) { return String(email || '').trim().toLowerCase(); }
function loginFailsLoad() { try { var r = vaultDecode(localStorage.getItem(LOGIN_FAIL_KEY)); if (r) { var m = JSON.parse(r); if (m && typeof m === 'object') return m; } } catch (e) {} return {}; }
function loginFailsSave(m) { try { localStorage.setItem(LOGIN_FAIL_KEY, vaultEncode(JSON.stringify(m))); } catch (e) {} }
function loginLockUntil(email) { var r = loginFailsLoad()[loginFailKey(email)]; if (r && r.lockedUntil && Date.now() < r.lockedUntil) return r.lockedUntil; return 0; }
function loginFailRecord(email) {
  var m = loginFailsLoad(); var k = loginFailKey(email); var r = m[k] || { n: 0, lockedUntil: 0 };
  r.n++;
  if (r.n >= LOGIN_MAX_FAILS) { r.lockedUntil = Date.now() + LOGIN_LOCK_MS; r.n = 0; }
  m[k] = r; loginFailsSave(m); return r.lockedUntil;
}
function loginFailClear(email) { var m = loginFailsLoad(); var k = loginFailKey(email); if (m[k]) { delete m[k]; loginFailsSave(m); } }
function doStudentLogin(e) {
  e.preventDefault();
  var adm = $('studentAdmNo').value.trim();
  var pin = $('studentPin').value.trim();
  var err = $('studentErr');
  var schoolUid = sbResolveLoginSchool($('studentSchool') ? $('studentSchool').value : '', err, true, function (sid) { doStudentCloudLogin(sid, adm, pin, err); });
  if (schoolUid === null) return false;
  var found = schoolUid ? findStudentByAdmNoInSchool(adm, schoolUid) : null;
  // One generic error: never reveal whether the number or the PIN was wrong.
  var stu = found ? found.student : null;
  // v54 (A1): 5 wrong guesses lock this student's login on this device
  // for 15 minutes. The lock is checked before the PIN is compared.
  if (stu && pinLockUntil(schoolUid, stu.id)) {
    err.textContent = t('tPinLocked');
    err.classList.remove('hidden');
    return false;
  }
  var ok = false;
  if (stu && digitsOnly(pin).length >= 4) {
    if (stu.parentPinHash) ok = verifyPin(pin, stu);
    // Fallback for a record that still carries a plaintext parentPin
    // (findStudentByAdmNoInSchool normally upgrades it via migrateV54
    // before this compare, so this branch rarely fires). It verifies
    // once here, and the hash upgrade is persisted by loginAs, which
    // reloads the DB through loadDB -> migrateV54 -> saveDB — so after
    // a successful legacy login no plaintext PIN is left in localStorage.
    else if (stu.parentPin) ok = digitsOnly(pin) === digitsOnly(stu.parentPin);
  }
  // v95 (hash sweep): a successful login upgrades a legacy PIN hash
  // (s256$ or djb2) to bcrypt — the same upgrade-on-login the password
  // paths already do. The upgraded hash syncs to the server on the next
  // cycle, healing the server row too. writeDbByKey targets the
  // SCHOOL's key (saveDB would write to the pre-login DB_KEY, which is
  // the wrong key here).
  if (ok && stu && stu.parentPinHash && stu.parentPinHash.indexOf('bcrypt$') !== 0) {
    stu.parentPinHash = hashPin(pin);
    try { writeDbByKey(found.dbKey, found.db); } catch (e) {}
  }
  if (!found || !ok) {
    // Only a real student WITH a PIN counts toward the lockout — an
    // unknown admission number never locks anything.
    if (stu && pinHasPin(stu)) pinFailRecord(schoolUid, stu.id);
    err.textContent = t('tInvalidStudent');
    err.classList.remove('hidden');
    return false;
  }
  pinFailClear(schoolUid, stu.id);
  DB_KEY = found.dbKey;
  var acct = { role: 'student', name: found.student.name, sub: t('stuSub') + ' • ' + found.student.name, email: 'student:' + schoolUid + ':' + found.student.id, uid: 'student-' + found.student.id, studentId: found.student.id, schoolUid: schoolUid };
  err.classList.add('hidden');
  loginAs(acct);
  return false;
}
// v61: Student cloud login — the school's data is NOT on this device.
// The PIN is verified on the server (SQL 17: ss_student_cloud_login,
// with server-side rate limiting) and the student's dashboard data comes
// back in one payload. The payload is mapped through the SAME row
// mappers the sync pull uses, so the student views render unchanged.
// The student session is read-only: nothing in the cloud slice is ever
// uploaded, and the slice never enters any school's local DB.
function sbStudentCloudLogin(serverId, adm, pin) {
  // v141: the login RPC is ss_parent_session_open (SQL 52) - it delegates
  // PIN verification to ss_student_cloud_login (same payload, lockout and
  // all) and adds a 7-day revocable photo-session token for re-mints.
  return sbRest('POST', 'rpc/ss_parent_session_open', SB_ANON_KEY, { p_school_id: serverId, p_admission_no: adm, p_pin: pin }).then(function (r) {
    if (!r || !r.ok || !r.data || typeof r.data !== 'object') return null;
    return r.data;
  }).catch(function () { return null; });
}
// v145: the envelope-preserving variant, so an online caller can tell a
// network-level failure (fall back to the local login, offline-honest)
// from a server-side auth refusal (show it; never retry the PIN locally,
// never double-count the server lockout).
function sbParentSessionOpenRaw(serverId, adm, pin) {
  return sbRest('POST', 'rpc/ss_parent_session_open', SB_ANON_KEY, { p_school_id: serverId, p_admission_no: adm, p_pin: pin }).then(function (r) {
    // sbRest wraps the HTTP layer; the RPC payload (ok/token/student/
    // locked) is r.data. An HTTP-level failure reaches the caller as
    // env null, NOT as netfail - only a fetch failure is a network
    // failure, and only a network failure may fall back to the local
    // login.
    return { netfail: false, env: (r && r.data && typeof r.data === 'object') ? r.data : null };
  }).catch(function () { return { netfail: true, env: null }; });
}
// v63: server-side rate limit for the SCHOOL login (SQL 19). The school
// password is verified by GoTrue, which only rate-limits per IP — it has
// no per-account attempt counter. These RPCs hold the per-account lock:
// 5 wrong passwords lock the email for 15 minutes, on the server, on
// every device. The RPCs only ever lock emails that HAVE a Supabase Auth
// account — a local-only school (no server account) is never locked out
// of its local login, and an unknown email never creates a row.
function sbSchoolLoginPrecheck(email) {
  return sbRest('POST', 'rpc/ss_school_login_precheck', SB_ANON_KEY, { p_email: email }).then(function (r) {
    if (!r || !r.ok || !r.data || typeof r.data !== 'object') return null;
    return r.data;
  }).catch(function () { return null; });
}
function sbSchoolLoginFailed(email) {
  return sbRest('POST', 'rpc/ss_school_login_failed', SB_ANON_KEY, { p_email: email }).then(function (r) {
    return (r && r.data) || null;
  }).catch(function () { return null; });
}
function sbSchoolLoginOk(email, token) {
  // v68 (audit P0-1): the reset RPC is auth-bound (SQL 21) — it only
  // clears the counter for the caller's own email, and anon is revoked
  // on it. Call it with the fresh GoTrue access token from the
  // just-completed sign-in, never with the anon key. No token means no
  // reset (the counter simply is not cleared that once — login itself
  // is unaffected, and the old call already swallowed its errors).
  if (!token) return Promise.resolve(null);
  return sbRest('POST', 'rpc/ss_school_login_ok', token, { p_email: email }).catch(function () {});
}
// v99 (cons fix): server-side rate limit for the LOCAL parent-PIN login
// (SQL 36). Mirrors the school-login RPCs above: precheck before the
// PIN is tried, failed on a wrong PIN, ok on a success — all
// best-effort and fail-open, so offline login keeps working. The cloud
// parent login already gets server lockout through ss_student_cloud_login.
function sbParentPinPrecheck(serverId, admNo) {
  var _preBody = {};
  _preBody.p_school_id = serverId;
  _preBody.p_admission_no = admNo;
  return sbRest('POST', 'rpc/ss_parent_pin_precheck', SB_ANON_KEY, _preBody).then(function (r) {
    if (!r || !r.ok || !r.data || typeof r.data !== 'object') return null;
    return r.data;
  }).catch(function () { return null; });
}
function sbParentPinFailed(serverId, admNo) {
  var _failBody = {};
  _failBody.p_school_id = serverId;
  _failBody.p_admission_no = admNo;
  return sbRest('POST', 'rpc/ss_parent_pin_failed', SB_ANON_KEY, _failBody).then(function (r) {
    return (r && r.data) || null;
  }).catch(function () { return null; });
}
// v146: the lockout-clear RPC needs proof — the PIN just verified after
// a login. The DOB proof (v114, for the DOB reset) is gone with the
// reset itself (SQL 54): a DOB must never clear a lock.
function sbParentPinOk(serverId, admNo, pin) {
  var _okBody = {};
  _okBody.p_school_id = serverId;
  _okBody.p_admission_no = admNo;
  if (pin != null) _okBody.p_pin = pin;
  return sbRest('POST', 'rpc/ss_parent_pin_ok', SB_ANON_KEY, _okBody).then(function (r) {
    return (r && r.data) || null;
  }).catch(function () { return null; });
}
// v146: admin-issued parent PIN reset (SQL 54). The school generates a
// 6-digit random PIN and shares it with the parent out-of-band; this
// RPC sets the SAME PIN on the server (hashed server-side), clears the
// lockout and audits. Authenticated ONLY: it runs on the school's
// GoTrue session token, never the anon key, and the RPC itself checks
// the caller owns the school. Best-effort after the local hash is set
// — if it fails or the device is offline, the student upsert carries
// the same hash on the next sync.
function sbAdminResetParentPin(serverId, admNo, pin) {
  return sbGetValidToken().then(function (tok) {
    if (!tok) return null;
    var _adminBody = {};
    _adminBody.p_school_id = serverId;
    _adminBody.p_admission_no = admNo;
    _adminBody.p_new_pin = pin;
    return sbRest('POST', 'rpc/ss_admin_reset_parent_pin', tok, _adminBody).then(function (r) {
      if (!r || !r.ok || !r.data || typeof r.data !== 'object') return null;
      return r.data;
    }).catch(function () { return null; });
  }).catch(function () { return null; });
}
function sbPublicSchools() {
  if (cloudSchoolsCache) return Promise.resolve(cloudSchoolsCache);
  return sbRest('POST', 'rpc/ss_public_schools', SB_ANON_KEY, {}).then(function (r) {
    var list = (r && r.ok && Array.isArray(r.data)) ? r.data : [];
    cloudSchoolsCache = list;
    return list;
  }).catch(function () { cloudSchoolsCache = []; return []; });
}
function mapCloudStudentPayload(p) {
  // Build a db-shaped slice from the server payload. The student views
  // (dashboard, profile, homework, notices) read `db`, so the slice
  // mirrors the local db shape exactly — only the student's own rows.
  var d = emptyDb({ name: (p.school && p.school.name) || '', city: (p.school && p.school.city) || '', principal: '', phone: '', email: '', session: '2025–26', address: '' }, []);
  if (p.school && p.school.id) d.cloudSchoolId = p.school.id; // v191: cross-device online test sync
  var stuMap = {};
  var stu = sbRowToStudent(p.student || {});
  if (p.student && p.student.id) { stuMap[p.student.id] = stu.id; stu.srvId = p.student.id; } // v142: photo re-mint needs the server id
  d.students = [stu];
  var examMap = {};
  d.exams = (p.exams || []).map(function (row) { var e = { id: row.local_id || ('srv-' + row.id), name: row.name || '', cls: row.cls || '', subject: row.subject || '', date: row.exam_date || '', total: row.total || 100, deleted: !!row.deleted }; examMap[row.id] = e.id; return e; });
  d.feeRecords = (p.fees || []).map(function (row) { return sbRowToFeeRecord(row, stuMap); });
  d.attendance = {};
  (p.attendance || []).forEach(function (row) {
    var localId = stuMap[row.student_id];
    if (!localId) return;
    var key = (row.att_date || '') + '|' + (row.cls || '');
    if (!d.attendance[key]) d.attendance[key] = {};
    d.attendance[key][localId] = row.status || 'Present';
  });
  d.marks = (p.marks || []).map(function (row) {
    if (!examMap[row.exam_id] || !stuMap[row.student_id]) return null;
    return { examId: examMap[row.exam_id], studentId: stuMap[row.student_id], marks: row.marks };
  }).filter(function (x) { return !!x; });
  d.homework = (p.homework || []).map(function (row) {
    return { id: row.local_id || ('srv-' + row.id), cls: row.cls || '', subject: row.subject || '', title: row.title || '', due: row.due || '', doneBy: (row.done_by || []).map(function (id) { return stuMap[id]; }).filter(function (x) { return !!x; }) };
  });
  d.notices = (p.notices || []).map(function (row) { return { id: row.local_id || ('srv-' + row.id), title: row.title || '', date: row.notice_date || '', body: row.body || '' }; });
  d.feeStructure = (p.fee_structure || []).map(function (row) { return { cls: row.cls || '', type: row.fee_type || 'Tuition', amount: row.amount || 0 }; });
  return d;
}
function loginCloudStudent(acct, slice, opts) {
  // Like loginAs, but the db IS the cloud slice — no local school DB is
  // loaded, and DB_KEY points at a dedicated cloud key so an accidental
  // saveDB could never land in a school's data.
  // v86: opts.role lets a parent log in through the same cloud slice —
  // the role comes from the account, never from the payload.
  state.role = (opts && opts.role) || acct.role || 'student'; state.user = acct; state.cloudDb = slice; state.view = 'dashboard'; state.profileStudent = null;
  state.cloudParentToken = (opts && opts.token) || null; // v141: photo re-mint token (SQL 52), sessionStorage only
  db = slice; DB_KEY = 'schoolSaathiCloudDB';
  try { sessSet(CLOUD_STUDENT_KEY, JSON.stringify({ acct: acct, slice: slice, token: state.cloudParentToken })); } catch (e) {}
  showView('app'); renderApp();
  persistSession();
  sbSyncAutoStart(); // v142: the photo re-mint due-check rides this tick - a fresh cloud login must start it too
  lastBackAt = 0; histExiting = false;
  histArmGuard();
  if (!opts || !opts.silent) toast(t('tLoggedIn') + ' ' + acct.name);
}
function doStudentCloudLogin(serverId, adm, pin, err) {
  if (digitsOnly(pin).length < 4) {
    err.textContent = t('tInvalidStudent');
    err.classList.remove('hidden');
    return;
  }
  err.classList.add('hidden');
  sbStudentCloudLogin(serverId, adm, pin).then(function (res) {
    if (!res || !res.ok) {
      // One generic error, same as the local login: never reveal whether
      // the number or the PIN was wrong. A locked reply gets the lock text.
      err.textContent = t(res && res.locked ? 'tPinLocked' : 'tInvalidStudent');
      err.classList.remove('hidden');
      return;
    }
    var slice = mapCloudStudentPayload(res);
    var me = slice.students[0];
    sbPrefetchCloudPhoto(res, serverId, adm, pin);
    var acct = { role: 'student', name: me.name, sub: t('stuSub') + ' • ' + me.name, email: 'cloud-student:' + serverId + ':' + me.id, uid: 'cloud-student-' + me.id, studentId: me.id, schoolUid: serverId, cloud: true, schoolServerId: serverId };
    err.classList.add('hidden');
    loginCloudStudent(acct, slice, { token: res.token });
  });
}
// v86 (Phase 4): the Parent role returns as its OWN role. A parent logs
// in with the child's admission number + PIN — the same credentials and
// the same server check as the student login (ss_student_cloud_login) —
// but the session role is 'parent', so the portal is view-only: the
// child's attendance, fees, results, homework and notices, and nothing
// else. The parent never edits, never sees other students, and never
// sees the school's totals.
function doParentLogin(e) {
  e.preventDefault();
  var adm = $('parentAdmNo').value.trim();
  var pin = $('parentPin').value.trim();
  var err = $('parentErr');
  var schoolUid = sbResolveLoginSchool($('parentSchool') ? $('parentSchool').value : '', err, true, function (sid) { doParentCloudLogin(sid, adm, pin, err); });
  if (schoolUid === null) return false;
  // v99: when online and the school is server-linked, consult the
  // server lock before the PIN is tried. Fail-open: a failed precheck
  // still runs the local login.
  var srvId = null;
  try { srvId = schoolUid ? (sbServerSchoolMap()[schoolUid] || null) : null; } catch (e2) { srvId = null; }
  if (srvId && sbIsOnline()) {
    sbParentPinPrecheck(srvId, adm).then(function (pre) {
      if (pre && pre.locked) {
        err.textContent = t('tPinLocked');
        err.classList.remove('hidden');
        return;
      }
      // v145: an online, server-linked parent login becomes the
      // server-verified cloud parent session (SQL 52 token -> signed
      // photos that re-mint), so the on-school-device parent view keeps
      // photos after the student-photos bucket flip. A server-side
      // refusal (wrong PIN / locked) is shown as-is and never retried
      // locally; only a NETWORK failure falls back to the local login
      // (offline-honest: cached photo bytes if the device holds them,
      // initials otherwise).
      sbParentSessionOpenRaw(srvId, adm, pin).then(function (r2) {
        if (r2 && !r2.netfail && r2.env && r2.env.ok && r2.env.student) { finishParentCloudLogin(srvId, adm, pin, r2.env, err); return; }
        if (r2 && !r2.netfail) {
          // A server answer - a refusal, a lock, or an HTTP-level error
          // after sbRest's bounded retries - is shown as-is and is never
          // retried against the local PIN check (no double lockout).
          err.textContent = t(r2.env && r2.env.locked ? 'tPinLocked' : 'tInvalidStudent');
          err.classList.remove('hidden');
          return;
        }
        doParentLocalLogin(schoolUid, srvId, adm, pin, err);
      }).catch(function () { doParentLocalLogin(schoolUid, srvId, adm, pin, err); });
    }).catch(function () { doParentLocalLogin(schoolUid, srvId, adm, pin, err); });
    return false;
  }
  doParentLocalLogin(schoolUid, srvId, adm, pin, err);
  return false;
}
function doParentLocalLogin(schoolUid, srvId, adm, pin, err) {
  var found = schoolUid ? findStudentByAdmNoInSchool(adm, schoolUid) : null;
  // One generic error: never reveal whether the number or the PIN was wrong.
  var stu = found ? found.student : null;
  if (stu && pinLockUntil(schoolUid, stu.id)) {
    err.textContent = t('tPinLocked');
    err.classList.remove('hidden');
    return false;
  }
  var ok = false;
  if (stu && digitsOnly(pin).length >= 4) {
    if (stu.parentPinHash) ok = verifyPin(pin, stu);
    else if (stu.parentPin) ok = digitsOnly(pin) === digitsOnly(stu.parentPin);
  }
  // v95 (hash sweep): same PIN-hash upgrade on login as the student path.
  if (ok && stu && stu.parentPinHash && stu.parentPinHash.indexOf('bcrypt$') !== 0) {
    stu.parentPinHash = hashPin(pin);
    try { writeDbByKey(found.dbKey, found.db); } catch (e) {}
  }
  if (!found || !ok) {
    if (stu && pinHasPin(stu)) {
      pinFailRecord(schoolUid, stu.id);
      // v99: a local wrong PIN counts server-side too, when the school
      // is server-linked. Fire-and-forget; offline login is unaffected.
      if (srvId) sbParentPinFailed(srvId, adm);
    }
    err.textContent = t('tInvalidStudent');
    err.classList.remove('hidden');
    return false;
  }
  pinFailClear(schoolUid, stu.id);
  // v99: a local success clears the server counter too (v114: with the
  // PIN just verified as proof).
  if (srvId) sbParentPinOk(srvId, adm, pin);
  DB_KEY = found.dbKey;
  var acct = { role: 'parent', name: found.student.name, sub: t('parentSub') + ' • ' + found.student.name, email: 'parent:' + schoolUid + ':' + found.student.id, uid: 'parent-' + found.student.id, studentId: found.student.id, schoolUid: schoolUid };
  err.classList.add('hidden');
  loginAs(acct);
  return false;
}
function doParentCloudLogin(serverId, adm, pin, err) {
  if (digitsOnly(pin).length < 4) {
    err.textContent = t('tInvalidStudent');
    err.classList.remove('hidden');
    return;
  }
  err.classList.add('hidden');
  sbStudentCloudLogin(serverId, adm, pin).then(function (res) {
    if (!res || !res.ok) {
      err.textContent = t(res && res.locked ? 'tPinLocked' : 'tInvalidStudent');
      err.classList.remove('hidden');
      return;
    }
    finishParentCloudLogin(serverId, adm, pin, res, err);
  });
}
// v145: shared tail of the cloud parent login (the cloud: school picker
// and the online local-school path both end here). The PIN exists only
// inside this call chain and is never persisted anywhere.
function finishParentCloudLogin(serverId, adm, pin, res, err) {
  var slice = mapCloudStudentPayload(res);
  var me = slice.students[0];
  sbPrefetchCloudPhoto(res, serverId, adm, pin);
  var acct = { role: 'parent', name: me.name, sub: t('parentSub') + ' • ' + me.name, email: 'cloud-parent:' + serverId + ':' + me.id, uid: 'cloud-parent-' + me.id, studentId: me.id, schoolUid: serverId, cloud: true, schoolServerId: serverId };
  err.classList.add('hidden');
  // v114: a cloud success clears the server counter too (with the PIN
  // just verified as proof) - the cloud path never did this before.
  sbParentPinOk(serverId, adm, pin);
  loginCloudStudent(acct, slice, { role: 'parent', token: res.token });
}
// v62: teacher cloud login (SQL 18). Unlike students, teachers WRITE —
// attendance, homework and marks go through token-authenticated RPCs,
// so their work lands on the server directly. The login returns a
// 30-day session token; every write RPC re-checks the token and that
// the class is one of the teacher's assigned classes.
var CLOUD_TEACHER_KEY = 'schoolSaathiCloudTeacher'; // v62: cloud teacher session snapshot {acct, slice, token}
function sbTeacherCloudLogin(serverId, email, pw) {
  return sbRest('POST', 'rpc/ss_teacher_cloud_login', SB_ANON_KEY, { p_school_id: serverId, p_email: email, p_password: pw }).then(function (r) {
    if (!r || !r.ok || !r.data || typeof r.data !== 'object') return null;
    return r.data;
  }).catch(function () { return null; });
}
function sbTeacherMarkAttendance(token, date, cls, studentServerId, status) {
  return sbRest('POST', 'rpc/ss_teacher_mark_attendance', SB_ANON_KEY, { p_token: token, p_date: date, p_cls: cls, p_student_id: studentServerId, p_status: status }).then(function (r) {
    return (r && r.ok && r.data && typeof r.data === 'object') ? r.data : null;
  }).catch(function () { return null; });
}
function sbTeacherPostHomework(token, cls, subject, title, due, localId) {
  return sbRest('POST', 'rpc/ss_teacher_post_homework', SB_ANON_KEY, { p_token: token, p_cls: cls, p_subject: subject, p_title: title, p_due: due, p_local_id: localId }).then(function (r) {
    return (r && r.ok && r.data && typeof r.data === 'object') ? r.data : null;
  }).catch(function () { return null; });
}
function sbTeacherSetMarks(token, examServerId, marks) {
  return sbRest('POST', 'rpc/ss_teacher_set_marks', SB_ANON_KEY, { p_token: token, p_exam_id: examServerId, p_marks: marks }).then(function (r) {
    return (r && r.ok && r.data && typeof r.data === 'object') ? r.data : null;
  }).catch(function () { return null; });
}
function sbTeacherRevokeSession(token) {
  return sbRest('POST', 'rpc/ss_teacher_revoke_session', SB_ANON_KEY, { p_token: token }).then(function (r) {
    return (r && r.ok) ? true : false;
  }).catch(function () { return false; });
}
function sbTeacherStudentPhoto(token, studentServerId) {
  // v74 (P1-2): on-demand student photo for a cloud teacher — the login
  // payload no longer ships photos (SQL 24). Returns the photo data URL
  // string, or null when there is none / the call fails.
  // Phase 3 (v80): SQL 29 also returns photo_url — after the v78 Storage
  // migration a synced photo lives in photo_url and photo_data_url is
  // null, so the data URL alone returned nothing. Prefer the data URL
  // (offline-safe) and fall back to the Storage URL.
  var _photoBody = {};
  _photoBody.p_token = token;
  _photoBody.p_student_id = studentServerId;
  return sbRest('POST', 'rpc/ss_teacher_student_photo', SB_ANON_KEY, _photoBody).then(function (r) {
    var got = (r && r.ok && r.data && typeof r.data === 'object' && r.data.ok) ? (r.data.photo_url || r.data.photo_data_url || null) : null;
    // v137: a Storage URL is exchanged for a role-verified signed URL
    // (the edge function re-checks the teacher token and class scope).
    if (!got || !sbIsSbPhotoUrl(got)) return got;
    return sbPhotoSignRequest({ action: 'student', student_id: studentServerId, teacher_token: token }).then(function (d) {
      if (d && d.url) { sbCacheSignedPhoto(got, d.url, d.expires_in, studentServerId); return d.url; }
      return got;
    });
  }).catch(function () { return null; });
}
// v97 (cons fix): audit rows for cloud writes. A cloud teacher's
// attendance, homework and marks go through RPCs, so no local audit row
// ever existed for them — the school admin's Activity Log never saw
// their work. This posts the row to the server directly (SQL 34
// ss_log_audit); the actor name + role and the school come from the
// session token ON THE SERVER, never from the caller. Fire-and-forget:
// a failed audit insert must never break the save it describes.
function sbLogAuditCloud(token, action, details, title, sub, icon, bg) {
  if (!token) return Promise.resolve(null);
  var _auditBody = {};
  _auditBody.p_token = token;
  _auditBody.p_action = action;
  _auditBody.p_details = details || '';
  _auditBody.p_title = title || '';
  _auditBody.p_sub = sub || '';
  _auditBody.p_icon = icon || '';
  _auditBody.p_bg = bg || '';
  return sbRest('POST', 'rpc/ss_log_audit', SB_ANON_KEY, _auditBody).then(function (r) {
    return (r && r.ok && r.data && typeof r.data === 'object') ? r.data : null;
  }).catch(function () { return null; });
}
// v98 (cons fix): staff cloud writes (SQL 35). Mirror the teacher RPCs
// (SQL 18); the staff token resolves via ss_staff_token_owner, role +
// classes enforced server-side. The revoke RPC is SQL 30's — it already
// existed, the app just never called it (wired up in logoutClear below).
function sbStaffMarkAttendance(token, date, cls, studentServerId, status) {
  var _markBody = {};
  _markBody.p_token = token;
  _markBody.p_date = date;
  _markBody.p_cls = cls;
  _markBody.p_student_id = studentServerId;
  _markBody.p_status = status;
  return sbRest('POST', 'rpc/ss_staff_mark_attendance', SB_ANON_KEY, _markBody).then(function (r) {
    return (r && r.ok && r.data && typeof r.data === 'object') ? r.data : null;
  }).catch(function () { return null; });
}
function sbStaffPostHomework(token, cls, subject, title, due, localId) {
  var _hwBody = {};
  _hwBody.p_token = token;
  _hwBody.p_cls = cls;
  _hwBody.p_subject = subject;
  _hwBody.p_title = title;
  _hwBody.p_due = due;
  _hwBody.p_local_id = localId;
  return sbRest('POST', 'rpc/ss_staff_post_homework', SB_ANON_KEY, _hwBody).then(function (r) {
    return (r && r.ok && r.data && typeof r.data === 'object') ? r.data : null;
  }).catch(function () { return null; });
}
function sbStaffSetMarks(token, examServerId, marks) {
  var _marksBody = {};
  _marksBody.p_token = token;
  _marksBody.p_exam_id = examServerId;
  _marksBody.p_marks = marks;
  return sbRest('POST', 'rpc/ss_staff_set_marks', SB_ANON_KEY, _marksBody).then(function (r) {
    return (r && r.ok && r.data && typeof r.data === 'object') ? r.data : null;
  }).catch(function () { return null; });
}
function sbStaffRevokeSession(token) {
  var _revokeBody = {};
  _revokeBody.p_token = token;
  return sbRest('POST', 'rpc/ss_staff_revoke_session', SB_ANON_KEY, _revokeBody).then(function (r) {
    return (r && r.ok) ? true : false;
  }).catch(function () { return false; });
}
function sbParentRevokeSession(token) {
  // v141: revoke a parent photo session on logout (SQL 52), best-effort.
  var _revokeBody = {};
  _revokeBody.p_token = token;
  return sbRest('POST', 'rpc/ss_parent_revoke_session', SB_ANON_KEY, _revokeBody).then(function (r) {
    return (r && r.ok) ? true : false;
  }).catch(function () { return false; });
}
function mapCloudTeacherPayload(p) {
  // Build a db-shaped slice from the server payload. The teacher views
  // (dashboard, attendance, homework, exams) read `db`, so the slice
  // mirrors the local db shape exactly — only the teacher's own classes.
  // Mapped students and exams carry srvId (the server uuid) so the
  // write RPCs can address them; local-only rows have no srvId.
  var d = emptyDb({ name: (p.school && p.school.name) || '', city: (p.school && p.school.city) || '', principal: '', phone: '', email: '', session: '2025–26', address: '' }, []);
  if (p.school && p.school.id) d.cloudSchoolId = p.school.id; // v191: cross-device online test sync
  // The server already filters by the teacher's classes; the mapper
  // re-checks it, so a stray row in the payload can never leak a student
  // from another class into the teacher's slice.
  var tClasses = (p.teacher && Array.isArray(p.teacher.classes)) ? p.teacher.classes : [];
  var stuMap = {};
  d.students = (p.students || []).filter(function (row) { return tClasses.indexOf(row.cls) !== -1; }).map(function (row) { var s = sbRowToStudent(row); if (row.id) { stuMap[row.id] = s.id; s.srvId = row.id; } return s; });
  d.teachers = [{ id: (p.teacher && p.teacher.local_id) || ('srv-' + (p.teacher && p.teacher.id)), name: (p.teacher && p.teacher.name) || '', subject: (p.teacher && p.teacher.subject) || '', cls: (p.teacher && p.teacher.cls) || '', classes: Array.isArray(p.teacher && p.teacher.classes) ? p.teacher.classes.slice() : [] }];
  var examMap = {};
  // v74 (P1-2): exams are class-filtered server-side (SQL 24); the mapper
  // re-checks, like it already does for students/attendance/homework, so
  // a stray row in the payload can never leak another class's exam.
  d.exams = (p.exams || []).filter(function (row) { return tClasses.indexOf(row.cls) !== -1; }).map(function (row) { var e = { id: row.local_id || ('srv-' + row.id), name: row.name || '', cls: row.cls || '', subject: row.subject || '', date: row.exam_date || '', total: row.total || 100, deleted: !!row.deleted }; if (row.id) { examMap[row.id] = e.id; e.srvId = row.id; } return e; });
  d.attendance = {};
  (p.attendance || []).forEach(function (row) {
    if (tClasses.indexOf(row.cls) === -1) return;
    var localId = stuMap[row.student_id];
    if (!localId) return;
    var key = (row.att_date || '') + '|' + (row.cls || '');
    if (!d.attendance[key]) d.attendance[key] = {};
    d.attendance[key][localId] = row.status || 'Present';
  });
  d.marks = (p.marks || []).map(function (row) {
    if (!examMap[row.exam_id] || !stuMap[row.student_id]) return null;
    return { examId: examMap[row.exam_id], studentId: stuMap[row.student_id], marks: row.marks };
  }).filter(function (x) { return !!x; });
  d.homework = (p.homework || []).filter(function (row) { return tClasses.indexOf(row.cls) !== -1; }).map(function (row) {
    return { id: row.local_id || ('srv-' + row.id), cls: row.cls || '', subject: row.subject || '', title: row.title || '', due: row.due || '', doneBy: (row.done_by || []).map(function (id) { return stuMap[id]; }).filter(function (x) { return !!x; }) };
  });
  d.notices = (p.notices || []).map(function (row) { return { id: row.local_id || ('srv-' + row.id), title: row.title || '', date: row.notice_date || '', body: row.body || '' }; });
  return d;
}
function loginCloudTeacher(acct, slice, token, opts) {
  // Like loginCloudStudent, plus the session token the write RPCs need.
  state.role = 'teacher'; state.user = acct; state.cloudDb = slice; state.cloudTeacherToken = token; state.view = 'dashboard'; state.profileStudent = null;
  db = slice; DB_KEY = 'schoolSaathiCloudDB';
  try { sessSet(CLOUD_TEACHER_KEY, JSON.stringify({ acct: acct, slice: slice, token: token })); } catch (e) {}
  showView('app'); renderApp();
  persistSession();
  sbSyncAutoStart(); // v142: same tick start for a fresh teacher login
  lastBackAt = 0; histExiting = false;
  histArmGuard();
  if (!opts || !opts.silent) toast(t('tLoggedIn') + ' ' + acct.name);
}
function doTeacherCloudLogin(serverId, email, pw, err) {
  if (!email || pw.length < 6) {
    err.textContent = t('tInvalidCreds');
    err.classList.remove('hidden');
    return;
  }
  err.classList.add('hidden');
  sbTeacherCloudLogin(serverId, email, pw).then(function (res) {
    if (!res || !res.ok) {
      // One generic error, same as the local login: never reveal whether
      // the email or the password was wrong. A locked reply gets the lock text.
      err.textContent = t(res && res.locked ? 'tPinLocked' : 'tInvalidCreds');
      err.classList.remove('hidden');
      return;
    }
    var slice = mapCloudTeacherPayload(res);
    var me = slice.teachers[0];
    var acct = { role: 'teacher', name: me.name, sub: t('tchrSub') + ' • ' + me.name, email: 'cloud-teacher:' + serverId + ':' + me.id, uid: 'cloud-teacher-' + me.id, teacherId: me.id, schoolUid: serverId, cloud: true, schoolServerId: serverId };
    err.classList.add('hidden');
    loginCloudTeacher(acct, slice, res.token);
  });
}
function doTeacherLogin(e) {
  e.preventDefault();
  var id = $('teacherEmail').value.trim().toLowerCase(), pw = $('teacherPw').value;
  var err = $('teacherErr');
  var schoolSel = sbResolveLoginSchool($('teacherSchool') ? $('teacherSchool').value : '', err, false, function (sid) { doTeacherCloudLogin(sid, id, pw, err); });
  if (schoolSel === null) return false;
  // Local-only login (v35): teacher accounts live in schoolSaathiAccounts
  // on this device, with no server account — no Supabase attempt.
  var a = findAccount(id);
  // v73: cloud fallback — a teacher whose school is on this device but
  // who has no login account here (e.g. the account was created on
  // another device) used to hit "Invalid email or password" without the
  // server ever being asked, because the local school hides the cloud
  // option ("local wins"). If there is no local account for this email
  // and the picked school is linked to the server, verify on the server
  // instead. A wrong password for an EXISTING local account never falls
  // back (it must fail locally, without recording a server attempt).
  if (!a && schoolSel) {
    var srvId = null;
    try { srvId = sbServerSchoolMap()[schoolSel] || null; } catch (e2) { srvId = null; }
    if (srvId) { doTeacherCloudLogin(srvId, id, pw, err); return false; }
  }
  // v59 (H-4): same device-local rate limit as the school login — 5 wrong
  // guesses lock this email's local login on this device for 15 minutes.
  // Only a real account counts; an unknown email never locks anything.
  if (a && a.approved === false) {
    sbShowPendingApproval();
    return false;
  }
  if (a && loginLockUntil(id)) {
    err.textContent = t('tPinLocked'); // text is generic ("too many wrong attempts"), not PIN-specific
    err.classList.remove('hidden');
    return false;
  }
  var chk = verifyPw(pw, a);
  var ok = a && a.role === 'teacher' && !!a.pwHash && chk.ok;
  if (ok && chk.legacy) upgradePwHash(a, pw); // v36: old djb2 hash verifies, then upgrades to salted SHA-256 on this login
  if (!ok) {
    if (a) loginFailRecord(id);
    err.textContent = t('tInvalidCreds');
    err.classList.remove('hidden');
    return false;
  }
  if (a) loginFailClear(id);
  // v62: if a local school was picked, the account must belong to it —
  // otherwise the picker would silently open another school's data.
  if (schoolSel && a && a.schoolUid !== schoolSel) {
    err.textContent = t('tInvalidCreds');
    err.classList.remove('hidden');
    return false;
  }
  // The teacher opens the SCHOOL's DB — if it is not on this device
  // there is nothing to open (loginAs would seed a demo DB instead).
  if (!readDbByKey(dbKeyFor(a))) {
    err.textContent = t('tchrNoDb');
    err.classList.remove('hidden');
    return false;
  }
  err.classList.add('hidden');
  loginAs(a);
  try {
    var srvTid = (a && a.schoolUid && sbIsOnline()) ? (sbServerSchoolMap()[a.schoolUid] || null) : null;
    if (srvTid && typeof sbTeacherCloudLogin === 'function') {
      sbTeacherCloudLogin(srvTid, id, pw).then(function (tr) {
        if (tr && tr.ok && tr.token && state.role === 'teacher') state.cloudTeacherToken = tr.token;
      }).catch(function () {});
    }
  } catch (eTk) {}
  return false;
}
// v88 (Phase 4): staff cloud login (SQL 30). A staff member (Principal,
// Accountant, Staff) logs in from ANY device with school + email +
// password, without the school's data being on that device. The role
// comes from the server row — the login never trusts a role the caller
// claims. The payload is scoped by role (SQL 30): a principal sees the
// whole school, an accountant sees fees only, a staff member sees only
// their own classes.
var CLOUD_STAFF_KEY = 'schoolSaathiCloudStaff'; // v88: cloud staff session snapshot {acct, slice, token}
function sbStaffCloudLogin(serverId, email, pw) {
  return sbRest('POST', 'rpc/ss_staff_cloud_login', SB_ANON_KEY, { p_school_id: serverId, p_email: email, p_password: pw }).then(function (r) {
    if (!r || !r.ok || !r.data || typeof r.data !== 'object') return null;
    return r.data;
  }).catch(function () { return null; });
}
function mapCloudStaffPayload(p) {
  // Build a db-shaped slice from the server payload. The staff views
  // read `db`, so the slice mirrors the local db shape — scoped by the
  // staff member's role (the server already filtered it; the mapper
  // re-checks class scoping for staff, like mapCloudTeacherPayload).
  var data = (p.data && typeof p.data === 'object') ? p.data : {};
  var role = (p.staff && p.staff.role) || 'staff';
  var d = emptyDb({ name: (p.school && p.school.name) || '', city: (p.school && p.school.city) || '', principal: '', phone: '', email: '', session: '2025–26', address: '' }, []);
  if (p.school && p.school.id) d.cloudSchoolId = p.school.id; // v191: cross-device online test sync
  var stuMap = {};
  d.students = (data.students || []).map(function (row) { var s = sbRowToStudent(row); if (row.id) { stuMap[row.id] = s.id; s.srvId = row.id; } return s; });
  d.teachers = (data.teachers || []).map(function (row) { return { id: row.local_id || ('srv-' + row.id), name: row.name || '', subject: row.subject || '', cls: row.cls || '', classes: Array.isArray(row.classes) ? row.classes.slice() : [], deleted: !!row.deleted }; });
  // v130: the cloud slice carries the school's audit log (SQL 44 adds the
  // 'audit_log' key to the principal payload) — before v130 a cloud principal
  // saw an empty Activity Log ("Showing 0 of 0 records") even though the
  // school has audit rows. Rows are already {ts, actor, action, details}.
  d.auditLog = (data.audit_log || []).map(function (row) { return { ts: row.ts || '', actor: row.actor || 'system', action: row.action || '', details: row.details || '' }; });
  // v98: the slice carries the signed-in staff member's OWN record, so
  // staffRecord()/staffClasses()/roleClasses() resolve — before v98 the
  // slice had no db.staff row, roleClasses() returned [] and every cloud
  // staff write was refused at the gate before it could reach any RPC.
  // (Mirrors the teacher slice, which carries the logged-in teacher.)
  d.staff = [{ id: (p.staff && p.staff.id) || '', name: (p.staff && p.staff.name) || '', role: role, classes: Array.isArray(p.staff && p.staff.classes) ? p.staff.classes.slice() : [], email: (p.staff && p.staff.email) || '' }];
  var staffClasses = role === 'principal' ? null : ((p.staff && Array.isArray(p.staff.classes)) ? p.staff.classes : []);
  var examMap = {};
  d.exams = (data.exams || []).filter(function (row) { return !staffClasses || staffClasses.indexOf(row.cls) !== -1; }).map(function (row) { var e = { id: row.local_id || ('srv-' + row.id), name: row.name || '', cls: row.cls || '', subject: row.subject || '', date: row.exam_date || '', total: row.total || 100, deleted: !!row.deleted }; if (row.id) { examMap[row.id] = e.id; e.srvId = row.id; } return e; });
  d.attendance = {};
  (data.attendance || []).forEach(function (row) {
    if (staffClasses && staffClasses.indexOf(row.cls) === -1) return;
    var localId = stuMap[row.student_id];
    if (!localId) return;
    var key = (row.att_date || '') + '|' + (row.cls || '');
    if (!d.attendance[key]) d.attendance[key] = {};
    d.attendance[key][localId] = row.status || 'Present';
  });
  d.marks = (data.marks || []).map(function (row) {
    if (!examMap[row.exam_id] || !stuMap[row.student_id]) return null;
    return { examId: examMap[row.exam_id], studentId: stuMap[row.student_id], marks: row.marks };
  }).filter(function (x) { return !!x; });
  d.homework = (data.homework || []).filter(function (row) { return !staffClasses || staffClasses.indexOf(row.cls) !== -1; }).map(function (row) {
    return { id: row.local_id || ('srv-' + row.id), cls: row.cls || '', subject: row.subject || '', title: row.title || '', due: row.due || '', doneBy: (row.done_by || []).map(function (id) { return stuMap[id]; }).filter(function (x) { return !!x; }) };
  });
  d.notices = (data.notices || []).map(function (row) { return { id: row.local_id || ('srv-' + row.id), title: row.title || '', date: row.notice_date || '', body: row.body || '' }; });
  d.feeRecords = (data.fee_records || []).map(function (row) { return sbRowToFeeRecord(row, stuMap); });
  d.feeStructure = (data.fee_structure || []).map(function (row) { return { cls: row.cls || '', type: row.fee_type || 'Tuition', amount: row.amount || 0 }; });
  d.receipts = (data.receipts || []).map(function (row) {
    return { receiptNo: row.receipt_no || '', studentId: stuMap[row.student_id] || '', admissionNo: row.admission_no || '', name: row.student_name || '', cls: row.cls || '', session: row.session || '', date: row.receipt_date || '', month: row.month || '', counterNo: row.counter_no || 0, lines: row.lines || [], payMode: row.pay_mode || 'Cash', payDate: row.pay_date || '', bank: row.bank || '', number: row.number || '', total: row.total || 0, totalWords: row.total_words || '', collector: row.collector || '' };
  });
  return d;
}
function loginCloudStaff(acct, slice, token) {
  // Like loginCloudTeacher, plus the session token. The role comes from
  // the account (which came from the server row), never from the payload.
  state.role = acct.role; state.user = acct; state.cloudDb = slice; state.cloudStaffToken = token; state.view = 'dashboard'; state.profileStudent = null;
  db = slice; DB_KEY = 'schoolSaathiCloudDB';
  try { sessSet(CLOUD_STAFF_KEY, JSON.stringify({ acct: acct, slice: slice, token: token })); } catch (e) {}
  showView('app'); renderApp();
  persistSession();
  sbRefreshSignedPhotos(); // v140: staff photos sign through the staff token
  lastBackAt = 0; histExiting = false;
  histArmGuard();
  toast(t('tLoggedIn') + ' ' + acct.name);
}
function doStaffCloudLogin(serverId, email, pw, err) {
  if (!email || pw.length < 6) {
    err.textContent = t('tInvalidCreds');
    err.classList.remove('hidden');
    return;
  }
  err.classList.add('hidden');
  sbStaffCloudLogin(serverId, email, pw).then(function (res) {
    if (!res || !res.ok) {
      err.textContent = t(res && res.locked ? 'tPinLocked' : 'tInvalidCreds');
      err.classList.remove('hidden');
      return;
    }
    var slice = mapCloudStaffPayload(res);
    var me = res.staff;
    var roleSub = { principal: 'Principal', accountant: 'Accountant', staff: 'Staff' }[me.role] || 'Staff';
    var acct = { role: me.role, name: me.name, sub: roleSub + ' • ' + me.name, email: 'cloud-staff:' + serverId + ':' + me.id, uid: 'cloud-staff-' + me.id, staffId: me.id, schoolUid: serverId, cloud: true, schoolServerId: serverId };
    err.classList.add('hidden');
    loginCloudStaff(acct, slice, res.token);
  });
}
function doStaffLogin(e) {
  e.preventDefault();
  var id = $('staffEmail').value.trim().toLowerCase(), pw = $('staffPw').value;
  var err = $('staffErr');
  var schoolSel = sbResolveLoginSchool($('staffSchool') ? $('staffSchool').value : '', err, false, function (sid) { doStaffCloudLogin(sid, id, pw, err); });
  if (schoolSel === null) return false;
  // Local-only login: staff accounts live in schoolSaathiAccounts on
  // this device, with no server account — no Supabase attempt.
  var a = findAccount(id);
  // v73-style cloud fallback (mirrors the teacher login): a staff member
  // whose school is on this device but who has no login account here
  // (created on another device) is verified on the server instead. A
  // wrong password for an EXISTING local account never falls back.
  if (!a && schoolSel) {
    var srvId = null;
    try { srvId = sbServerSchoolMap()[schoolSel] || null; } catch (e2) { srvId = null; }
    if (srvId) { doStaffCloudLogin(srvId, id, pw, err); return false; }
  }
  if (a && a.approved === false) {
    sbShowPendingApproval();
    return false;
  }
  if (a && loginLockUntil(id)) {
    err.textContent = t('tPinLocked');
    err.classList.remove('hidden');
    return false;
  }
  var chk = verifyPw(pw, a);
  var ok = a && (a.role === 'principal' || a.role === 'accountant' || a.role === 'staff') && !!a.pwHash && chk.ok;
  if (ok && chk.legacy) upgradePwHash(a, pw);
  if (!ok) {
    if (a) loginFailRecord(id);
    err.textContent = t('tInvalidCreds');
    err.classList.remove('hidden');
    return false;
  }
  if (a) loginFailClear(id);
  if (schoolSel && a && a.schoolUid !== schoolSel) {
    err.textContent = t('tInvalidCreds');
    err.classList.remove('hidden');
    return false;
  }
  if (!readDbByKey(dbKeyFor(a))) {
    err.textContent = t('tchrNoDb');
    err.classList.remove('hidden');
    return false;
  }
  err.classList.add('hidden');
  loginAs(a);
  try {
    var srvSid = (a && a.schoolUid && sbIsOnline()) ? (sbServerSchoolMap()[a.schoolUid] || null) : null;
    if (srvSid && typeof sbStaffCloudLogin === 'function') {
      sbStaffCloudLogin(srvSid, id, pw).then(function (sr) {
        if (sr && sr.ok && sr.token && (state.role === 'principal' || state.role === 'accountant' || state.role === 'staff')) state.cloudStaffToken = sr.token;
      }).catch(function () {});
    }
  } catch (eSk) {}
  return false;
}
function teacherRecord() {
  if (state.role !== 'teacher' || !state.user) return null;
  return db.teachers.find(function (x) { return x.id === state.user.teacherId && !x.deleted; }) || null;
}
function teacherClasses() {
  var te = teacherRecord();
  if (!te) return [];
  var list = Array.isArray(te.classes) ? te.classes.slice() : (te.cls ? [te.cls] : []);
  return list.sort(compareClass); // live issue 12: same central class order as schoolClasses()
}
function staffRecord() {
  // v93: the staff record for the signed-in staff member (mirrors
  // teacherRecord). The login sets state.user.staffId.
  if (state.role !== 'staff' || !state.user) return null;
  return (db.staff || []).find(function (x) { return x.id === state.user.staffId && !x.deleted; }) || null;
}
function staffClasses() {
  // v93: the classes a staff member is assigned to (mirrors
  // teacherClasses). A staff member with no classes sees nothing.
  var st = staffRecord();
  if (!st) return [];
  return Array.isArray(st.classes) ? st.classes.slice() : [];
}
function roleClasses() {
  // v93: the classes the signed-in role may work with. A teacher and a
  // staff member see only their assigned classes; everyone else sees
  // the whole school.
  if (state.role === 'teacher') return teacherClasses();
  if (state.role === 'staff') return staffClasses();
  return schoolClasses();
}
function openTeacherClass(cls) {
  // v84: a dashboard tile opens the Students list — a class tile filters
  // to that class, the "My Students" tile shows all of the teacher's
  // classes. Only the teacher's own classes are ever offered (the class
  // filter itself is restricted), so a crafted cls cannot leak another
  // class's students.
  if (state.role !== 'teacher') return;
  var tc = teacherClasses();
  state.stuClass = (cls && tc.indexOf(cls) !== -1) ? cls : 'All';
  state.stuPage = 1;
  state.profileStudent = null;
  go('students');
}
function canViewStudent(id) {
  // School: everything. Student: ONLY their own profile. Teacher: only
  // students in the classes they teach. Parent: only their own child
  // (v88 — the v86 parent dashboard's View button hit "own profile only"
  // until this). Principal: everything, read-only. Accountant: everything
  // (v92 — they collect fees, so the collect screen must open). Anyone
  // else: nothing.
  if (state.role === 'school') return true;
  if (state.role === 'principal') return true;
  if (state.role === 'accountant') return true;
  if (state.role === 'student') return !!state.user && id === state.user.studentId;
  if (state.role === 'parent') return !!state.user && id === state.user.studentId;
  if (state.role === 'teacher') {
    var s = db.students.find(function (x) { return x.id === id; });
    if (!s) return false;
    return teacherClasses().indexOf(s.cls) !== -1;
  }
  return false;
}
function visibleStudents() {
  // v84: the student set a role may see at all. School: everything.
  // Teacher: only the classes they teach (a teacher must never see
  // another class's students, their fees, or the school totals).
  // Student: only themself (the list view is never opened by a student,
  // but the helper keeps the rule in one place).
  // Parent: only their own child (v111 — Phase 7 review C2: without this
  // branch a parent fell through to the whole school).
  if (state.role === 'teacher') {
    var tc = teacherClasses();
    return db.students.filter(function (s) { return tc.indexOf(s.cls) !== -1; });
  }
  if (state.role === 'student') {
    return db.students.filter(function (s) { return !!state.user && s.id === state.user.studentId; });
  }
  if (state.role === 'parent') {
    return db.students.filter(function (s) { return !!state.user && s.id === state.user.studentId; });
  }
  return db.students;
}
function principalDashboard() {
  // v88 (Phase 4): the Principal's dashboard — a read-only school
  // overview. It shows totals only (students, teachers, fee collected /
  // pending, today's attendance, latest notices) and never offers an
  // edit: no Add, no Collect, no marks entry. The tiles link to the
  // read-only pages the principal may open.
  var u = state.user || {};
  var ft = feeTotals(), ta = todayAtt();
  var loadingPr = sbFirstLoadPending; // v186 Batch 2 (M-3): no counts before the first sync — "—" until loaded
  var st = studentStats();
  var notices = (db.notices || []).slice(0, 2).map(function (n) {
    return '<div class="notice"><b>' + esc(n.title) + '</b><span>' + esc(n.date) + '</span><p>' + esc(n.body) + '</p></div>';
  }).join('');
  return '<div class="card"><h3>' + esc(u.name || '') + '</h3><p>Principal • ' + esc(db.profile.name || '') + (db.profile.city ? ', ' + esc(db.profile.city) : '') + '</p>' + // v148 (bug 3): no city, no ", "
    '<p class="card-sub">Read-only overview — you can view the whole school, but nothing can be changed from this login.</p></div>' +
    '<div class="tile-grid">' +
    '<div class="tile blue pointer" onclick="go(\'students\')"><div class="n">' + (loadingPr ? '—' : db.students.length) + '</div><div class="l">' + t('totalStudents') + '</div></div>' +
    '<div class="tile green pointer" onclick="go(\'teachers\')"><div class="n">' + (loadingPr ? '—' : db.teachers.filter(function (t) { return !t.deleted; }).length) + '</div><div class="l">' + t('totalTeachers') + '</div></div>' +
    '<div class="tile orange"><div class="n">₹' + (loadingPr ? '—' : ft.collected) + '</div><div class="l">' + t('feeCollected') + '</div></div>' +
    '<div class="tile red"><div class="n">₹' + (loadingPr ? '—' : ft.pending) + '</div><div class="l">' + t('pendingFee') + '</div></div>' +
    '</div>' +
    '<div class="card mt-16"><h3>' + t('todayAtt') + '</h3><p class="card-sub">' + (ta.total ? donutPct(ta.present, ta.total) + '% ' + t('presBtn') : t('attNotMarked')) + ' • ' + (loadingPr ? '—' : db.students.length) + ' ' + t('studentsW') + '</p>' + // v139: subtitle matches the donut (today), not the all-time average — the old avgAtt subtitle contradicted the donut centre whenever today differed from the average
    donutSVG([{ value: ta.present, color: GREEN, label: t('presBtn'), pct: donutPct(ta.present, ta.total) }, { value: ta.absent, color: RED, label: t('absBtn'), pct: donutPct(ta.absent, ta.total) }, { value: ta.late, color: ORANGE, label: t('lateBtn'), pct: donutPct(ta.late, ta.total) }], 190, donutPct(ta.present, ta.total) + '%', t('todayAtt')) + '</div>' +
    '<div class="card mt-16"><h3>' + t('noticesH') + '</h3><p class="card-sub">' + t('latestNotices') + '</p>' + notices + '</div>';
}
function roleDashboard() {
  // v85 (Phase 4): the dashboard for the five new roles (principal,
  // accountant, staff, parent, superadmin). Each role's own modules
  // land in its step; until then this shows who they are, which school
  // they belong to, and the views they may open. It never shows another
  // role's data and never offers an action the role may not take.
  var u = state.user || {};
  var roleLabel = { principal: 'Principal', accountant: 'Accountant', staff: 'Staff', parent: 'Parent', superadmin: 'Super Admin' }[state.role] || state.role;
  var allowed = PERMS[state.role] || [];
  var links = allowed.map(function (v) {
    return '<button class="btn ghost" onclick="go(\'' + v + '\')">' + esc(t(v)) + '</button>';
  }).join('');
  // v94: a super admin has no school of their own — the local DB profile
  // name would be the demo school, so show the platform name instead.
  var schoolName = state.role === 'superadmin' ? 'School Saathi Platform' : (db.profile.name || '');
  return '<div class="card"><h3>' + esc(u.name || '') + '</h3><p>' + esc(roleLabel) + ' • ' + esc(schoolName) + '</p>' +
    '<p class="card-sub">Your modules arrive in the next steps of Phase 4. For now you can open:</p>' +
    '<div class="row-flex">' + links + '</div></div>';
}
function teacherDashboard() {
  var te = teacherRecord();
  var loadingTe = sbFirstLoadPending; // v186 Batch 2 (M-3): no counts before the first sync — "—" until loaded
  if (!te) return loadingTe ? '<div class="card"><div class="skeleton sk-block sk-h-120">&nbsp;</div></div>' : '<div class="card"><div class="empty">' + t('tNoStudentData') + '</div></div>';
  var myClasses = teacherClasses();
  var myStudents = db.students.filter(function (s) { return myClasses.indexOf(s.cls) !== -1 && isEnrolledStudent(s); });
  var today = todayIST();
  var attToday = 0;
  myClasses.forEach(function (c) {
    var recs = db.attendance[today + '|' + c] || {};
    Object.keys(recs).forEach(function (sid) { if (recs[sid] === 'Present') attToday++; });
  });
  var hwDue = db.homework.filter(function (h) { return myClasses.indexOf(h.cls) !== -1; }).length;
  var notices = db.notices.slice(0, 2).map(function (n) {
    return '<div class="notice"><b>' + esc(n.title) + '</b><span>' + esc(n.date) + '</span><p>' + esc(n.body) + '</p></div>';
  }).join('');
  var classTiles = myClasses.map(function (c) {
    var n = myStudents.filter(function (s) { return s.cls === c; }).length;
    return '<div class="tile blue pointer" onclick="openTeacherClass(' + jsAttr(c) + ')"><div class="n">' + (loadingTe ? '—' : n) + '</div><div class="l">' + esc(c) + '</div></div>';
  }).join('');
  return '<div class="phone"><div class="card"><div class="stu-hero">' + avatarHTML(null, te.name, 'avatar') + '</div>' +
    '<h3>' + esc(te.name) + '</h3><p>' + esc(te.subject || '') + ' • ' + esc(db.profile.name) + (db.profile.city ? ', ' + esc(db.profile.city) : '') + '</p></div>' + // v148 (bug 3): no city, no ", "
    '<div class="tile-grid">' +
    '<div class="tile green"><div class="n">' + (loadingTe ? '—' : myClasses.length) + '</div><div class="l">' + t('tchrMyClasses') + '</div></div>' +
    '<div class="tile yellow pointer" onclick="openTeacherClass(\'\')"><div class="n">' + (loadingTe ? '—' : myStudents.length) + '</div><div class="l">' + t('tchrStudents') + '</div></div>' +
    '<div class="tile purple"><div class="n">' + (loadingTe ? '—' : attToday) + '</div><div class="l">' + t('presBtn') + ' ' + t('todayW') + '</div></div>' +
    '<div class="tile blue"><div class="n">' + (loadingTe ? '—' : hwDue) + '</div><div class="l">' + t('tileHw') + '</div></div>' +
    '</div></div>' +
    '<div class="card mt-16"><h3>' + t('tchrMyClasses') + '</h3><p class="card-sub">' + (myClasses.length ? esc(myClasses.join(', ')) : t('tchrNoClassesYet')) + '</p>' + (classTiles || '') + '</div>' +
    '<div class="card mt-16"><h3>' + t('noticesH') + '</h3><p class="card-sub">' + t('latestNotices') + '</p>' + notices + '</div></div>';
}
function doLogin(e) {
  e.preventDefault();
  var id = $('loginId').value.trim().toLowerCase(), pw = $('loginPw').value;
  var err = $('loginErr');
  if (!id || !pw) {
    err.textContent = t('tInvalidCreds');
    err.classList.remove('hidden');
    return false;
  }
  if (sbIsOnline()) {
    // Loading state (L-18): disable the Log In button with a busy label
    // while the server round-trip runs; restored on every exit path.
    var loginBtn = null;
    try { loginBtn = e.target && e.target.querySelector ? e.target.querySelector('button[type="submit"]') : null; } catch (e2) {}
    var restoreLoginBtn = setBtnLoading(loginBtn, '⏳ ' + t('loginBtn'));
    // Server first when we can reach it. The device account is the
    // fallback ONLY when the server cannot be reached at all (a network
    // failure, .catch below) — or when this device account has NO server
    // account at all (local-only school, no sbUid): the server has
    // nothing to reject, so a 400 there means "no such server user",
    // not "wrong password", and the local login still runs. The
    // no-fallback rule (v59 H-2) applies ONLY to accounts that actually
    // have a server identity (sbUid): for those, a password changed or
    // revoked on the server must not still log in locally with sync
    // silently off. A local-only login says so out loud (sbLocalOnlyLogin
    // toast), and the v34 background link inside sbLocalLogin tries to
    // create the server account.
    // NOTE: this returns false synchronously — the promise chain runs in the
    // background. Never return the promise: onsubmit treats a truthy
    // return as "submit the form" and the page would reload.
    // v63: server-side rate limit (SQL 19) — check the per-account lock
    // BEFORE GoTrue sees the password. A locked email never reaches
    // sbSignIn. A failed precheck (network/RPC error) fails OPEN: GoTrue
    // still checks the password, only the lock is not enforced that once.
    sbSchoolLoginPrecheck(id).then(function (pre) {
      if (pre && pre.locked) {
        err.textContent = t('tPinLocked');
        err.classList.remove('hidden');
        restoreLoginBtn();
        return;
      }
      var loginTs = (typeof sbTurnstileToken === 'function') ? sbTurnstileToken('login') : '';
      sbSignIn(id, pw, loginTs).then(function (res) {
      if (res.ok && res.data && res.data.access_token) { sbSchoolLoginOk(id, res.data.access_token); sbFinishSupabaseLogin(res.data, id, pw); return; }
      if (typeof sbTurnstileReset === 'function') sbTurnstileReset('login');
      var isCaptchaErr = res.status === 400 && res.data && (res.data.error_code === 'captcha_failed' || /captcha/i.test(res.data.msg || res.data.error_description || ''));
      if (isCaptchaErr) {
        err.textContent = 'Please complete the security check and try again.';
        err.classList.remove('hidden');
        return;
      }
      // v63: record a wrong-password failure BEFORE any branch — even
      // when this device has no local account for the email (a fresh
      // device must still count attempts, or the lock would never engage
      // for an attacker who never logged in here). The RPC itself no-ops
      // for emails with no server account, so unknown emails never
      // create a row. Only a 400 counts — never a 429 (GoTrue already
      // throttled) or a network failure.
      if (res.status === 400) sbSchoolLoginFailed(id);
      var acct = findAccount(id);
      // Local-only school (no server account): fall back to the local
      // login even while online. sbLocalLogin shows the generic error
      // when the LOCAL password is wrong — never "Wrong password for
      // the server account", because there is no server account.
      if (acct && !acct.sbUid) {
        // v99: the server lock binds the local login too — check it
        // before the local password is tried. Fail-open: a failed
        // precheck (network/RPC error) returns null and the local login
        // still runs. The promise is returned so the login button
        // restores only after the login finishes.
        return sbSchoolLoginPrecheck(id).then(function (pre) {
          if (pre && pre.locked) {
            err.textContent = t('tPinLocked');
            err.classList.remove('hidden');
            return;
          }
          if (sbLocalLogin(id, pw, err, false)) toast(t('sbLocalOnlyLogin'));
        });
      }
      // No local account at all: nothing to fall back to. Generic
      // error — do not claim a server password is wrong.
      if (!acct) {
        err.textContent = t('tInvalidCreds');
        err.classList.remove('hidden');
        return;
      }
      // Server-linked account: the server is reachable and did NOT
      // accept these credentials — never fall back to the local
      // account (v59 H-2).
      if (res.status === 429) {
        err.textContent = t('sbTooMany');
        err.classList.remove('hidden');
        return;
      }
      if (res.status === 400) {
        err.textContent = t('tWrongPasswordServer');
        err.classList.remove('hidden');
        return;
      }
      err.textContent = t('tInvalidCreds');
      err.classList.remove('hidden');
      return;
    }).catch(function () { sbLocalLogin(id, pw, err, true); }).then(restoreLoginBtn, restoreLoginBtn);
    });
  } else {
    sbLocalLogin(id, pw, err, true);
  }
  return false;
}
function doSignup(e) {
  e.preventDefault();
  var err = $('signupErr');
  var school = $('suSchool').value.trim(), name = $('suName').value.trim(),
      email = $('suEmail').value.trim().toLowerCase(), pw = $('suPw').value, pw2 = $('suPw2').value;
  if (!school || !name || !email || !pw || !pw2) return failInto(err, t('tFillAll'));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return failInto(err, t('tInvalidEmail'));
  if (pwProblem(pw)) return failInto(err, t(pwProblem(pw)));
  if (pw !== pw2) return failInto(err, t('tPwMismatch'));
  if (findAccount(email)) return failInto(err, t('tEmailTaken'));
  var pwH = hashPwNew(pw);
  var a = { uid: uniqueId('u'), name: name, school: school, email: email, pwHash: pwH, hashScheme: hashSchemeOf(pwH), role: 'school', sub: 'School Admin • ' + school, created: todayIST(), sbUid: null };
  var list = loadAccounts(); list.push(a); saveAccounts(list);
  err.classList.add('hidden');
  toast(t('tAccountCreated') + name);
  // Create the server account too, best-effort and in the background.
  // The local account above already works offline, so a server failure
  // (offline, rate-limited) never blocks signup.
  if (sbIsOnline()) {
    a.approved = false; // v192: awaits one-time Super Admin approval
    var lInit = loadAccounts();
    for (var k0 = 0; k0 < lInit.length; k0++) if (lInit[k0].email === email) lInit[k0] = a;
    saveAccounts(lInit);
    var tsTok = (typeof sbTurnstileToken === 'function') ? sbTurnstileToken('signup') : '';
    sbSignUp(email, pw, school, name, tsTok).then(function (res) {
      if (typeof sbTurnstileReset === 'function') sbTurnstileReset('signup');
      if (res.status === 429) { toast(t('sbTooMany')); sbSetStatus('not-linked', 'rate-limited'); return; }
      if (!res.ok || !res.data || !res.data.user || !res.data.user.id) { sbSetStatus('not-linked', 'signup-failed'); return; }
      a.sbUid = res.data.user.id;
      var l2 = loadAccounts();
      for (var i = 0; i < l2.length; i++) if (l2[i].email === email) l2[i] = a;
      saveAccounts(l2);
      if (res.data.access_token) {
        // Create pending school row (approved: false) so Super Admin sees it immediately
        sbRest('POST', 'ss_schools', res.data.access_token, {
          owner_id: res.data.user.id, name: school, principal: name, email: email, session: '2026–27', approved: false
        }, 'return=minimal').catch(function () {}).then(function () {
          sbClearSession();
          state.sb = null;
          if (typeof switchAuth === 'function') switchAuth('login');
          sbShowPendingApproval();
        });
      } else {
        toast(t('sbEmailConfirm'));
        if (typeof switchAuth === 'function') switchAuth('login');
        sbShowPendingApproval();
      }
    }).catch(function () { if (typeof sbTurnstileReset === 'function') sbTurnstileReset('signup'); sbSetStatus('not-linked', 'offline'); });
    return false;
  }
  loginAs(a, { silent: true });
  return false;
}
var SB_LOGOUT_FLUSH_TIMEOUT_MS = 5000; // B3 (M-4): longest a logout ever waits for the outbox flush
var THEME_KEY = 'schoolSaathiTheme';
function applyTheme(mode) {
  var dark = mode === 'dark';
  try {
    if (document && document.documentElement && document.documentElement.setAttribute) {
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    }
    var btn = $('themeBtn');
    // v185 Q-6: icon-only theme button — 🌙 in light mode, ☀️ in dark
    // mode (the text "Dark"/"Light" cost topbar width on phones).
    if (btn) { btn.textContent = dark ? '☀️' : '🌙'; btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode'); }
  } catch (e) {}
  return dark ? 'dark' : 'light';
}
function toggleTheme() {
  var cur = 'light';
  try { cur = localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch (e) {}
  var next = cur === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(THEME_KEY, next); } catch (e2) {}
  return applyTheme(next);
}
function initTheme() {
  var saved = 'light';
  try { saved = localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch (e) {}
  return applyTheme(saved);
}
try { initTheme(); } catch (eTh) {}

var sbLoggingOut = false; // B3: a second logout tap while one is in flight is ignored
function logout(opts) {
  // B3 (M-4): best-effort outbox flush BEFORE any state is cleared — a
  // logout is a "backed up" point. The flush needs the live session
  // (sbSyncActive + the stored token), so the clear waits for it — but
  // NEVER longer than the short timeout above, and never on failure:
  // the clear always runs. The delete-account flow passes
  // { skipFlush: true } — its data + outbox are already gone, so
  // there is nothing to flush.
  if (sbLoggingOut) return;
  sbLoggingOut = true;
  if (opts && opts.skipFlush) { logoutClear(); return; }
  var finished = false;
  function finishLogout() {
    if (finished) return;
    finished = true;
    try { clearTimeout(logoutTimer); } catch (e) {}
    logoutClear();
  }
  var logoutTimer = null;
  try {
    logoutTimer = setTimeout(finishLogout, SB_LOGOUT_FLUSH_TIMEOUT_MS);
    sbSyncFlushNow().then(finishLogout, finishLogout);
  } catch (e) { finishLogout(); }
}
function logoutClear() {
  sbLoggingOut = false; // the clear below is synchronous from here on
  if (typeof sbRealtimeStop === 'function') { try { sbRealtimeStop(); } catch (eRtStop) {} }
  var sbUidBefore = state.sb && state.sb.uid; // v36: needed for the outbox check below, before the session is cleared
  var wasLocalOnlySchool = sbIsLocalOnlySchool(); // v37: captured before state is cleared — a local-only school logs out to the local-only line, never "Backed up"
  state.role = null; state.user = null; state.view = 'dashboard';
  state.cloudDb = null; // v61: drop the cloud student slice with the session
  // v62: revoke a cloud teacher session on the server (best-effort) and
  // drop its token with the session — a logged-out token stops working.
  if (state.cloudTeacherToken) { try { sbTeacherRevokeSession(state.cloudTeacherToken); } catch (e9) {} }
  state.cloudTeacherToken = null;
  // v98: revoke a cloud staff session too (SQL 30 already had the RPC;
  // the app never called it) and drop its token — before v98 a staff
  // logout left a live 30-day token on the server.
  if (state.cloudStaffToken) { try { sbStaffRevokeSession(state.cloudStaffToken); } catch (e9) {} }
  state.cloudStaffToken = null;
  // v141: revoke a parent photo session too (SQL 52) and drop its token.
  if (state.cloudParentToken) { try { sbParentRevokeSession(state.cloudParentToken); } catch (e9) {} }
  state.cloudParentToken = null;
  state.feeStudent = null; state.feeSearch = ''; state.feeType = 'All'; state.feeFilter = 'All'; state.feeFormOpen = false; state.feePreselect = null;
  state.profileStudent = null; state.profileTab = 'overview'; state.stuPage = 1;
  state.admReqFilter = 'All';
  promoState = null; importState.rows = null; importState.result = null;
  try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
  try { sessRemove(CLOUD_STUDENT_KEY); } catch (e2) {} // v61
  try { sessRemove(CLOUD_TEACHER_KEY); } catch (e3) {} // v62
  try { sessRemove(CLOUD_STAFF_KEY); } catch (e3) {} // v98: drop the staff session snapshot too
  // Sign out of the server too (best-effort) and drop the server session.
  try {
    var sbSess = sbLoadSession();
    if (sbSess && sbSess.access_token) sbSignOut(sbSess.access_token).catch(function () {});
  } catch (e2) {}
  sbClearSession();
  state.sb = null;
  state.superSchools = null; state.superStats = null; state.superLoaded = false; // Super Admin data never survives a logout
  sbSyncResetMemory(); // v31: drop the in-memory snapshot + pending flush timer (the persisted outbox/snapshot stay for the next login)
  sbSyncFailToasted = false; // B6: a fresh login starts a fresh failure episode — the next failure toasts again
  sbSyncAutoStop(); // v32: stop the auto-pull interval (restarts on the next login)
  // v36 (logout-backup race): a cycle killed mid-flight by this logout
  // must not leave a transient "Syncing…" status on the login screen.
  // Pending outbox rows mean the backup will run on the next login; an
  // empty outbox means the cycle died after flushing, so "Backed up" is
  // the truthful state.
  // v70: the logout's own flush can also write 'pending' (offline / no
  // fetch) or 'offline' (no token) before the clear runs — with an
  // empty outbox those are the same lie as a killed 'syncing', so they
  // settle to 'synced' too. With rows still queued, 'syncing' /
  // 'uploading' / 'pending' settle to 'pending' as before; a persisted
  // 'offline' with rows left is left alone (sbStatusText already shows
  // the pending wording for it while online). A settled 'synced' /
  // 'failed' / 'not-linked' / 'session-expired' status is left exactly
  // as it was.
  try {
    // v37: a local-only school logs out to the local-only line — the
    // "Backed up" / "Pending" settle below is for server-linked schools
    // only. Forced unconditionally (not just from syncing/uploading):
    // a stale pre-v37 "Backed up" must not survive the logout.
    if (wasLocalOnlySchool) { sbSetStatus('local-only'); }
    else {
      var st0 = sbLoadStatus();
      if (st0 && (st0.state === 'syncing' || st0.state === 'uploading' || st0.state === 'pending' || st0.state === 'offline')) {
        var left = sbUidBefore ? sbOutboxLoad(sbUidBefore).length : 0;
        if (!left) sbSetStatus('synced');
        else if (st0.state !== 'offline') sbSetStatus('pending');
      }
    }
  } catch (e3) {}
  lastBackAt = 0; histExiting = false;
  histReset('login'); // back after logout cannot re-enter the app
  $('loginId').value = ''; $('loginPw').value = '';
  $('studentAdmNo').value = ''; $('studentPin').value = '';
  $('teacherEmail').value = ''; $('teacherPw').value = '';
  $('page').innerHTML = '';
  showLogin();
  toast(t('tLoggedOut'));
}

var NAV = {
  school: [
    ['dashboard', '🏠', 'dashboard'], ['ai', '✨', 'ai'], ['students', '🎒', 'students'], ['teachers', '👩‍🏫', 'teachers'], ['staff', '👔', 'staff'], ['classes', '🏫', 'classes'], ['admissions', '📋', 'admissions'], ['attendance', '✅', 'attendance'],
    ['fees', '💰', 'fees'], ['exams', '📝', 'exams'], ['onlineTests', '💻', 'onlineTests'], ['homework', '📚', 'homework'], ['timetable', '🗓️', 'timetable'],
    ['notices', '📢', 'notices'], ['reports', '📄', 'reports'], ['activityLog', '📜', 'activityLog'], ['settings', '⚙️', 'settings']
  ],
  student: [
    ['dashboard', '🏠', 'dashboard'], ['onlineTests', '💻', 'onlineTests'], ['attendance', '✅', 'attendance'], ['fees', '💰', 'fees'], ['results', '📊', 'results'], ['homework', '📚', 'homework'], ['timetable', '🗓️', 'timetable'], ['notices', '📢', 'notices']
  ],
  teacher: [
    ['dashboard', '🏠', 'dashboard'], ['ai', '✨', 'ai'], ['students', '🎒', 'students'], ['attendance', '✅', 'attendance'], ['exams', '📝', 'exams'], ['onlineTests', '💻', 'onlineTests'], ['homework', '📚', 'homework'], ['timetable', '🗓️', 'timetable'], ['notices', '📢', 'notices']
  ],
  // v85 (Phase 4): the five new roles. Each starts with dashboard +
  // notices only; their own views land in their step (parent v86,
  // principal v87, accountant v88, staff v89, superadmin v90). The
  // NAV is the visible menu; PERMS below is the enforcement.
  principal: [
    ['dashboard', '🏠', 'dashboard'], ['ai', '✨', 'ai'], ['students', '🎒', 'students'], ['teachers', '👩‍🏫', 'teachers'], ['attendance', '✅', 'attendance'],
    ['fees', '💰', 'fees'], ['exams', '📝', 'exams'], ['onlineTests', '💻', 'onlineTests'], ['homework', '📚', 'homework'], ['timetable', '🗓️', 'timetable'], ['notices', '📢', 'notices'], ['reports', '📄', 'reports'], ['activityLog', '📜', 'activityLog']
  ],
  accountant: [
    ['dashboard', '🏠', 'dashboard'], ['ai', '✨', 'ai'], ['fees', '💰', 'fees'], ['reports', '📄', 'reports'], ['notices', '📢', 'notices'] // v92: fees-focused nav — no students, no settings
  ],
  staff: [
    ['dashboard', '🏠', 'dashboard'], ['ai', '✨', 'ai'], ['attendance', '✅', 'attendance'], ['homework', '📚', 'homework'], ['notices', '📢', 'notices'] // v93: attendance + homework for their own classes only
  ],
  parent: [
    ['dashboard', '🏠', 'dashboard'], ['ai', '✨', 'ai'], ['onlineTests', '💻', 'onlineTests'], ['attendance', '✅', 'attendance'], ['fees', '💰', 'fees'], ['results', '📊', 'results'], ['homework', '📚', 'homework'], ['timetable', '🗓️', 'timetable'], ['notices', '📢', 'notices']
  ],
  superadmin: [
    ['dashboard', '🏠', 'dashboard'], ['schools', '🏫', 'schools'], ['notices', '📢', 'notices'] // v94: the schools list is the super admin's first real module
  ]
};
// v85 (Phase 4): the permission matrix — the single source of truth
// for which views a role may open. go() enforces it; renderPage() has
// the PAGE-map check as a second layer. The three existing roles keep
// exactly their current views; the five new roles start with dashboard
// + notices and grow in their own step.
var PERMS = {
  school: ['dashboard', 'ai', 'students', 'teachers', 'staff', 'classes', 'admissions', 'attendance', 'fees', 'exams', 'onlineTests', 'homework', 'timetable', 'notices', 'reports', 'activityLog', 'settings'], // v90: the school admin manages staff accounts here
  teacher: ['dashboard', 'ai', 'students', 'attendance', 'exams', 'onlineTests', 'homework', 'timetable', 'notices'],
  student: ['dashboard', 'onlineTests', 'attendance', 'fees', 'results', 'homework', 'timetable', 'notices'],
  principal: ['dashboard', 'ai', 'students', 'teachers', 'attendance', 'fees', 'exams', 'onlineTests', 'homework', 'timetable', 'notices', 'reports', 'activityLog'], // v88: the principal oversees the whole school, read-only; v129: the Activity Log is read-only, so the principal may open it too
  accountant: ['dashboard', 'ai', 'fees', 'reports', 'notices'], // v92: the accountant works fees + reports (receipts ride the fees page)
  staff: ['dashboard', 'ai', 'attendance', 'homework', 'notices'], // v93: a staff member works attendance + homework for their own classes
  parent: ['dashboard', 'ai', 'onlineTests', 'attendance', 'fees', 'results', 'homework', 'timetable', 'notices'], // v86: the parent portal reuses the student views, view-only
  superadmin: ['dashboard', 'schools', 'notices'], // v94: the super admin's first UI — the schools list
};
function canAccessView(role, view) {
  var allowed = PERMS[role];
  return !!allowed && allowed.indexOf(view) !== -1;
}
function isPrincipal() { return state.role === 'principal'; } // v88: the Principal is read-only — they view the whole school but change nothing
var VIEW_TITLES = {
  dashboard: ['Dashboard', ''],
  ai: ['AI Command Center', 'Enterprise AI Assistant'],
  settings: ['Settings', 'School settings'], reports: ['Reports', 'Download CSV reports'],
  activityLog: ['Activity Log', 'Full audit history'], teachers: ['Teachers', 'Teacher accounts & classes'],
  staff: ['Staff', 'Principal, Accountant & Staff accounts'], // v90 (Phase 4): the school admin creates staff logins here
  classes: ['Classes', 'Class sections & subjects'], // v119 (Phase 5, Module 5): the school admin manages the class list here
  students: ['Student Management', 'Manage students & admissions'], admissions: ['Admission Requests', 'New applications & approvals'], attendance: ['Attendance', 'Mark & view attendance'],
  fees: ['Fees', 'Fee collection & pending dues'], exams: ['Examinations', 'Exams & marks entry'],
  onlineTests: ['Online Tests', 'Create, publish & take online quizzes'],
  homework: ['Homework', 'Assign & track homework'], timetable: ['Timetable', 'Weekly class timetable'], notices: ['Notices', 'Notice board']
};
/* ================= in-app history (Android back button) =================
   Views are swapped in place, so without history entries the Android back
   button exits the PWA at once. Every screen — top-level views AND sub-views
   (student profile, fee profile, collect page, saved receipt, promotion) —
   gets its own entry, so Back walks back through the screens actually seen.
   Entries are full states {view, sub?, guard?}; dedupe compares the whole
   state, never the view alone.
   Dashboard guard: after login the stack is [dashboard, guard]. Popping the
   guard only warns ("Press back again to exit") and re-pushes the guard; a
   second Back within 2s lets the press through, so the app exits. */
var lastBackAt = 0;
var histCur = null; // last known top history entry (full state), or null
var histExiting = false; // set while a programmatic exit-back is in flight
function histSupported() {
  try {
    return (typeof window !== 'undefined' && !!window.history && typeof window.history.pushState === 'function' && typeof window.history.replaceState === 'function');
  } catch (e) { return false; }
}
function histTopState() {
  try { if (window.history && window.history.state) return window.history.state; } catch (e) {}
  return histCur;
}
function histSameState(a, b) {
  if (!a || !b) return a === b;
  return a.view === b.view && (a.sub || null) === (b.sub || null) && !!a.guard === !!b.guard;
}
function histPush(st) {
  try {
    if (!histSupported()) return;
    var cur = histTopState();
    if (cur && cur.guard) { // navigation consumes the dashboard guard: replace it
      window.history.replaceState(st, '');
      histCur = st;
      return;
    }
    if (histSameState(cur, st)) return; // never push duplicate consecutive entries
    if (cur && cur.sub && cur.view === st.view && !st.sub) { // a list replaces its own sub-view
      window.history.replaceState(st, '');
      histCur = st;
      return;
    }
    window.history.pushState(st, '');
    histCur = st;
  } catch (e) {}
}
function histReplaceTop(st) {
  try {
    if (!histSupported()) return;
    window.history.replaceState(st, '');
    histCur = st;
  } catch (e) {}
}
function histReset(view) {
  try {
    if (!histSupported()) return;
    var st = { view: view || 'dashboard' };
    window.history.replaceState(st, '');
    histCur = st;
  } catch (e) {}
}
function histArmGuard() {
  // Stack becomes [dashboard, guard]: Back from the dashboard warns first.
  try {
    if (!histSupported()) return;
    window.history.replaceState({ view: 'dashboard' }, '');
    window.history.pushState({ view: 'dashboard', guard: 1 }, '');
    histCur = { view: 'dashboard', guard: 1 };
  } catch (e) {}
}
function histPushGuard() {
  try {
    if (!histSupported()) return;
    var st = { view: 'dashboard', guard: 1 };
    window.history.pushState(st, '');
    histCur = st;
  } catch (e) {}
}
function histExitBack() {
  // Second Back within 2s: let the press exit the app for real.
  histExiting = true;
  try { window.history.back(); } catch (e) {}
  setTimeout(function () { histExiting = false; }, 1000);
}
function clearHistSubState() {
  state.feeStudent = null; state.collectStudent = null; state.collectRecordId = null; state.savedReceiptId = null; collectDraft = null;
  state.profileStudent = null; promoState = null;
  state.feeFormOpen = false; state.feePreselect = null;
}
function applyHistState(v, sub) {
  // Restore a view (and optional sub-view) reached via Back/Forward.
  state.view = v;
  clearHistSubState();
  toggleSidebar(false);
  if (sub) {
    var parts = String(sub).split(':');
    if (parts[0] === 'profile') {
      if (v === 'fees') state.feeStudent = parts[1];
      else if (v === 'students') { state.profileStudent = parts[1]; state.profileTab = 'overview'; }
    } else if (parts[0] === 'collect' && v === 'fees') {
      var cs = db.students.find(function (x) { return x.id === parts[1]; });
      if (cs) { state.collectStudent = parts[1]; state.collectRecordId = parts[2] || null; state.feeStudent = parts[1]; collectDraft = newCollectDraft(parts[1], state.collectRecordId); }
    } else if (parts[0] === 'receipt' && v === 'fees') {
      var rc = (db.receipts || []).find(function (r) { return r.receiptNo === parts[1]; });
      if (rc) { state.collectStudent = rc.studentId; state.savedReceiptId = rc.receiptNo; state.feeStudent = rc.studentId; }
    } else if (parts[0] === 'promo' && v === 'students') {
      openPromotion(parts[1] || null, { noHist: true });
      persistSession();
      return;
    }
  }
  persistSession();
  renderApp();
}
function onPopState(ev) {
  if (!state.role || !state.user) return; // logged out: back cannot re-enter
  if (histExiting) return; // programmatic exit-back already in flight
  var prev = histCur;
  var st = ev && ev.state;
  histCur = st || null;
  var v = st && st.view;
  var sub = st && st.sub;
  if (prev && prev.guard) {
    // The guard entry was popped: a Back press while on the dashboard.
    if (state.view !== 'dashboard') { state.view = 'dashboard'; clearHistSubState(); persistSession(); toggleSidebar(false); renderApp(); }
    var now = Date.now();
    if (now - lastBackAt < 2000) { lastBackAt = 0; histExitBack(); return; } // second press: exit
    lastBackAt = now;
    toast(t('tBackExit'));
    histPushGuard(); // guard back on top, so the next press can exit
    return;
  }
  if (st && st.guard) {
    // Landed ON the guard entry (popped a view above it): we are on the dashboard.
    applyHistState('dashboard', null);
    return;
  }
  if (!v) {
    // Popped past the root entry.
    if (state.view !== 'dashboard') { applyHistState('dashboard', null); histArmGuard(); return; }
    var now2 = Date.now();
    if (now2 - lastBackAt < 2000) { lastBackAt = 0; histExitBack(); return; }
    lastBackAt = now2;
    toast(t('tBackExit'));
    histArmGuard();
    return;
  }
  var nav = NAV[state.role] || [];
  if (!nav.some(function (n) { return n[0] === v; })) { v = 'dashboard'; sub = null; }
  applyHistState(v, sub);
}
function histBack() {
  // In-page "← back" button: follow the history entry if this screen has
  // one, so Android Back and the on-screen back never disagree afterwards.
  // Returns true when a history back was triggered.
  if (histSupported() && histCur && histCur.sub) {
    try { window.history.back(); return true; } catch (e) {}
  }
  return false;
}
function backFromProfile() { if (histBack()) return; state.profileStudent = null; renderPage(); }
function backFromFeeProfile() { if (histBack()) return; state.feeStudent = null; renderPage(); }
function backFromReceipt() { if (histBack()) return; state.savedReceiptId = null; state.collectStudent = null; renderPage(); }
function queueNav(view) {
  // v148 (bug 1): the post-login load burst re-renders the sidebar and
  // bottom nav repeatedly (pull applying server rows, per-photo signing
  // re-renders) — a press whose button node is replaced between
  // mousedown and click loses the click entirely (live v147: the first
  // two Attendance taps after login did nothing). The nav buttons fire
  // this on mousedown, before any re-render can remove the node; the
  // next renderApp() applies the queued view (below), and the click's
  // go() is then a harmless repeat (histPush dedupes). Recording intent
  // only — no render here, so a queued press can never itself swallow
  // another press.
  if (!state.user || !view) return;
  if (!canAccessView(state.role, view)) return;
  pendingNav = view;
}
function go(view) {
  // v85 (Phase 4): PERMS is the enforcement — a view a role may not
  // open refuses here, before any render. NAV is only the visible menu.
  var ok = canAccessView(state.role, view);
  if (!ok) { toast(t('tNotAllowed')); state.view = 'dashboard'; }
  else state.view = view;
  pendingNav = null; // v148: a completed navigation clears any queued press
  if (state.view !== 'fees') { state.feeStudent = null; state.collectStudent = null; state.collectRecordId = null; state.savedReceiptId = null; collectDraft = null; }
  state.profileStudent = null;
  promoState = null; importState.rows = null; importState.result = null;
  persistSession();
  toggleSidebar(false);
  renderApp();
  if (typeof sbPageEnterAnim === 'function') sbPageEnterAnim();
  try { window.scrollTo(0, 0); } catch (eS) {}
  histPush({ view: state.view });
}
function toggleSidebar(open) {
  var sb = $('sidebar'), sc = $('scrim');
  if (open === undefined) open = !sb.classList.contains('open');
  sb.classList.toggle('open', open);
  sc.classList.toggle('hidden', !open);
}
function renderApp() {
  // v70 (logout race): a save's async mint can resolve after a logout
  // clears the session — rendering with no user crashes on u.name
  // below. A render with no logged-in user is always stale (the login
  // screen already stands), so there is nothing to draw.
  if (!state.user) return;
  // v152 (logo-save fix): a picked-but-unsaved logo lives only while the
  // Settings page is open — leaving Settings drops it, exactly like the
  // other transient form state go() clears. This is the single choke
  // point (it covers go() and Back navigation); settingsPage itself must
  // NOT reset it, or the 30 s re-mint tick drops the logo mid-visit.
  if (state.view !== 'settings') pendingLogo = null;
  // v148 (bug 1): apply a nav press queued on mousedown (see queueNav)
  // BEFORE building the nav, so the active tab and the rendered page
  // already reflect it — a press swallowed mid-click by a re-render
  // still lands.
  if (pendingNav) { var pv148 = pendingNav; pendingNav = null; if (canAccessView(state.role, pv148)) { state.view = pv148; histPush({ view: state.view }); } }
  var nav = NAV[state.role] || [];
  // v201 PR#128 B3: sidebar grouping — additive section headers, same buttons/ids.
  var NAV_GROUP = { dashboard: 'main', ai: 'main', students: 'people', teachers: 'people', staff: 'people', classes: 'people', admissions: 'people', attendance: 'academics', exams: 'academics', onlineTests: 'academics', homework: 'academics', timetable: 'academics', results: 'academics', fees: 'finance', reports: 'insights', activityLog: 'insights', notices: 'communication', settings: 'system' };
  var _lastG = '';
  $('sideNav').innerHTML = nav.map(function (n) {
    var g = NAV_GROUP[n[0]] || '';
    var head = (g && g !== _lastG) ? '<div class="nav-group">' + esc(t('navGroup_' + g)) + '</div>' : '';
    _lastG = g || _lastG;
    return head + '<button class="' + (state.view === n[0] ? 'active' : '') + '" onmousedown="queueNav(\'' + n[0] + '\')" onclick="go(\'' + n[0] + '\')"><span class="ic">' + n[1] + '</span>' + esc(t(n[2])) + '</button>';
  }).join('');
  // v150: bottom nav removed entirely (user order 24 Nov 2026 — the emoji
  // tabs looked cheap/unprofessional). Navigation is sidebar-only again,
  // as before v147; on phones the sidebar opens from the hamburger.
  var u = state.user;
  var me = (state.role === 'student' || state.role === 'parent') ? meStudent() : null; // v86: a parent's sidebar avatar is the child's photo too
  var whoPhoto = me ? sbDisplayPhoto(me.photo) : null; // v139: sidebar avatar goes through the signed-URL cache like every other avatar
  var schoolLogo = (db.profile && db.profile.logo) || null;
  var wa = $('whoAvatar');
  var waHtml196 = schoolLogo ? ('<img src="' + esc(sbDisplayPhoto(schoolLogo)) + '" alt="" onerror="this.remove()">') : (whoPhoto ? ('<img src="' + esc(whoPhoto) + '" alt="">') : '');
  if (schoolLogo) { if (wa.innerHTML !== waHtml196) wa.innerHTML = waHtml196; wa.classList.add('has-logo'); wa.classList.remove('has-photo'); }
  else if (whoPhoto) { if (wa.innerHTML !== waHtml196) wa.innerHTML = waHtml196; wa.classList.add('has-photo'); wa.classList.remove('has-logo'); }
  else { wa.textContent = initialsOf(u.name); wa.classList.remove('has-photo'); wa.classList.remove('has-logo'); }
  $('whoName').textContent = u.name;
  $('whoRole').textContent = u.sub;
  var umn = $('userMenuName'); if (umn) umn.textContent = u.name;
  var umr = $('userMenuRole'); if (umr) umr.textContent = u.sub;
  var prof = db.profile;
  var bc = $('sideBrandCap');
  if (bc) bc.innerHTML = prof.logo ? '<img class="side-logo" src="' + esc(sbDisplayPhoto(prof.logo)) + '" alt="" onerror="this.outerHTML=\'🎓\'">' : '🎓'; // v139: signed-URL cache
  $('sideSchoolInfo').innerHTML = '<b style="color:#fff">' + esc(prof.name) + '</b>' + (prof.city ? '<br>' + esc(prof.city) + ', Bihar' : ''); // v148 (bug 3): no city loaded yet, no ", Bihar" — the sidebar flashed ", Bihar" while the profile was still loading
  var sess = $('sessionSel');
  if (!sess.options.length) {
    SESSIONS.forEach(function (s) {
      var o = document.createElement('option'); o.value = s; o.textContent = s; sess.appendChild(o);
    });
  }
  sess.value = prof.session;
  sess.disabled = (state.role !== 'school');
  var vt = VIEW_TITLES[state.view] || ['Dashboard', ''];
  $('topTitle').textContent = t(state.view) === state.view ? vt[0] : t(state.view);
  if (state.view === 'dashboard') $('topTitle').textContent = t('dashboard');
  var crumbName148 = prof.city ? prof.name + ', ' + prof.city : prof.name; // v148 (bug 3): same no-city guard as the sidebar
  $('topCrumb').textContent = state.role === 'school' ? crumbName148 : (state.role === 'student' ? t('stuDashboard') : state.role === 'parent' ? t('parentDash') : state.role === 'principal' ? t('principalDash') : state.role === 'staff' ? t('staffDash') : state.role === 'accountant' ? t('accountantDash') : state.role === 'superadmin' ? t('superAdminDash') : t('tchrDashboard')); // v86: a parent's top crumb says Parent Dashboard, never Teacher Dashboard; v88b: a principal's says Principal Dashboard; v91: a staff member's says Staff Dashboard, an accountant's says Accountant Dashboard; v94: a super admin's says Super Admin Dashboard
  sbStorageWarnRender(); // B17/B18: re-show the sticky storage warning (if any) on every render
  renderPage();
}
function changeSession(v) {
  if (state.role !== 'school') return;
  db.profile.session = v; saveDB(db);
  toast(t('tSessionChanged') + ' ' + v);
}
// v182 Phase 4: the AI Command Center module is LAZY-LOADED — it is NOT in
// index.html, so it adds zero boot delay. The first open of the AI view
// fetches js/modules/ai-center.js once (cached afterwards, and precached by
// sw.js for offline), shows a skeleton meanwhile, and re-renders on arrival.
// A failed load shows a retry instead of a blank page.
var _aiModuleState = 'idle'; // idle | loading | loaded | failed
function aiLoadModule() {
  var p = $('page');
  if (typeof aiCenterPage !== 'undefined') { _aiModuleState = 'loaded'; renderPage(); return; }
  if (_aiModuleState === 'loading') return; // already fetching — keep the skeleton
  _aiModuleState = 'loading';
  if (p) p.innerHTML = '<div class="card"><div class="empty">✨ ' + t('loading') + ' — AI Command Center</div></div>';
  var s = document.createElement('script');
  s.src = 'js/modules/ai-center.js?v=' + APP_VERSION;
  s.onload = function () { _aiModuleState = 'loaded'; renderPage(); };
  s.onerror = function () {
    _aiModuleState = 'failed';
    if (p) p.innerHTML = '<div class="card"><div class="empty">AI Command Center load nahi ho paya — network check karke retry karein.<br><br><button class="btn ai-gold-btn" onclick="aiRetryModule()">↻ Retry</button></div></div>';
  };
  document.head.appendChild(s);
}
function aiRetryModule() { _aiModuleState = 'idle'; aiLoadModule(); }

function renderPage() {
  var p = $('page');
  hideTip();
  // v182 Phase 4: AI view with the module not yet loaded → fetch it (once)
  // and render the skeleton; the onload re-renders the real page.
  if (state.view === 'ai' && typeof aiCenterPage === 'undefined') {
    aiLoadModule();
    return;
  }
  var pages = state.role === 'school' ? PAGE_SCHOOL : state.role === 'teacher' ? PAGE_TEACHER : state.role === 'student' ? PAGE_STUDENT : state.role === 'principal' ? PAGE_PRINCIPAL : state.role === 'accountant' ? PAGE_ACCOUNTANT : state.role === 'staff' ? PAGE_STAFF : state.role === 'parent' ? PAGE_PARENT : state.role === 'superadmin' ? PAGE_SUPERADMIN : PAGE_STUDENT;
  var fn = pages[state.view];
  if (!fn) {
    // A view this role may not open refuses with a clear message instead
    // of rendering another role's data (go() normally prevents this —
    // this is the direct state.view path).
    p.innerHTML = '<div class="card"><div class="empty">' + t('tNotAllowed') + '</div></div>';
    return;
  }
  p.innerHTML = fn();
  if (state.view === 'fees' && !state.feeStudent && state.feeSearch) filterFees(state.feeSearch);
  animateDonuts(p); animateBars(p);
}

function ssTriggerPrint(html) {
  var pa = $('printArea');
  if (pa) pa.innerHTML = html || '';
  if (typeof window === 'undefined' || typeof window.print !== 'function') return;
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        try { window.print(); } catch (e) {}
      });
    });
  } else {
    try { window.print(); } catch (e2) {}
  }
}
function hideTip() { var tip = $('chartTip'); if (tip) { tip.style.opacity = '0'; tip.textContent = ''; } }
/* ================= chart tooltip (mouse + touch) ================= */
document.addEventListener('pointerover', function (e) {
  var el = e.target.closest ? e.target.closest('[data-tip]') : null;
  var tip = $('chartTip');
  if (!el) { tip.style.opacity = '0'; return; }
  tip.textContent = el.getAttribute('data-tip');
  tip.style.opacity = '1';
});
document.addEventListener('pointermove', function (e) {
  var tip = $('chartTip');
  if (tip.style.opacity === '1') {
    tip.style.left = Math.min(window.innerWidth - 190, e.clientX + 12) + 'px';
    tip.style.top = (e.clientY + 14) + 'px';
  }
});
document.addEventListener('pointerout', function (e) {
  if (e.target.closest && e.target.closest('[data-tip]')) $('chartTip').style.opacity = '0';
});

/* ================= shared cards (used by the school dashboard too) ================= */
function statCard(ic, cls, label, value, chg, chgCls, countOpts) {
  var co = countOpts || {};
  // v26: every stat card renders its final value as plain text — no
  // count-up animation anywhere. A count-up card shows intermediate
  // values while it animates, so a read taken mid-animation disagrees
  // with the same figure elsewhere (the Student Management Average
  // Attendance card read 74% on its way to 100%; the profile Overview
  // tile had the same fault and went static in v25). A settled value
  // is shown from the first paint, so every read agrees.
  var v = (typeof value === 'number') ? value.toLocaleString('en-IN') : value;
  var valHtml = '<div class="val">' + (co.prefix || '') + v + (co.suffix || '') + '</div>';
  return '<div class="stat"><div class="ic ' + cls + '">' + ic + '</div><div><div class="lbl">' + esc(label) + '</div>' + valHtml +
    (chg ? '<div class="chg ' + chgCls + '">' + chg + '</div>' : '') + '</div></div>';
}
function resetPwCheck(pw) {
  // Password gate for Reset All Data: the signed-in school account's own password.
  if (!state.role || !state.user) return false;
  if (state.role === 'school') {
    var a = findAccount(state.user.email);
    return !!a && verifyPw(pw, a).ok;
  }
  return false; // student / teacher roles never reset
}
function resetAllData() {
  if (!state.role || !state.user || state.role !== 'school') return;
  // v34 (P1-5): on a server account the old wording lied — the data
  // returns on the next sync. Say so, and offer the server wipe after
  // the double gate.
  var onServer = !!(state.sb && state.sb.uid);
  openModal('<h3>' + t('resetPwTitle') + '</h3><p class="muted-sm">' + t(onServer ? 'resetPwHintServer' : 'resetPwHint') + '</p>' +
    '<form onsubmit="return submitResetPw(event)"><div class="form-grid"><div class="full"><label>' + t('resetPwLabel') + '</label>' +
    '<input id="resetPwInput" type="password" autocomplete="current-password" placeholder="••••••••"></div></div>' +
    '<div id="resetPwErr" class="err hidden"></div>' +
    '<div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button>' +
    '<button class="btn danger" type="submit">' + t('resetPwGo') + '</button></div></form>');
  setTimeout(function () { var el = $('resetPwInput'); if (el) el.focus(); }, 50);
}
function submitResetPw(e) {
  if (e) e.preventDefault();
  var pw = $('resetPwInput') ? $('resetPwInput').value : '';
  if (!resetPwCheck(pw)) {
    var err = $('resetPwErr');
    if (err) { err.textContent = t('resetPwWrong'); err.classList.remove('hidden'); }
    return false;
  }
  closeModal();
  openResetNamePrompt();
  return false;
}
// v30: second gate for Reset All Data. The password alone is too easy to
// tap through — after it passes, the school must type its EXACT name.
// A mismatch aborts with a clear message and deletes nothing. The name
// is never shown in the prompt (typing it from memory is the point).
function openResetNamePrompt() {
  openModal('<h3>' + t('resetNameTitle') + '</h3><p class="muted-sm">' + t('resetNameHint') + '</p>' +
    '<form onsubmit="return submitResetName(event)"><div class="form-grid"><div class="full"><label>' + t('resetNameLabel') + '</label>' +
    '<input id="resetNameInput" autocomplete="off" placeholder="' + t('resetNameLabel') + '"></div></div>' +
    '<div id="resetNameErr" class="err hidden"></div>' +
    '<div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button>' +
    '<button class="btn danger" type="submit">' + t('resetNameGo') + '</button></div></form>');
  setTimeout(function () { var el = $('resetNameInput'); if (el) el.focus(); }, 50);
}
function submitResetName(e) {
  if (e) e.preventDefault();
  var typed = ($('resetNameInput') ? $('resetNameInput').value : '').trim();
  if (typed !== (db.profile.name || '').trim()) {
    var err = $('resetNameErr');
    if (err) { err.textContent = t('resetNameWrong'); err.classList.remove('hidden'); }
    return false;
  }
  closeModal();
  // v34 (P1-5): a server account gets a choice — wipe this device only
  // (the server copy returns on the next sync) or wipe the server too.
  if (state.sb && state.sb.uid) { openResetServerChoice(); return false; }
  confirmModal(t('resetConfirmMsg'), resetAllConfirmed);
  return false;
}
function openResetServerChoice() {
  openModal('<h3>' + t('resetConfirmTitle') + '</h3><p class="muted-sm">' + t('resetConfirmMsgServer') + '</p>' +
    '<div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button>' +
    '<button type="button" class="btn" onclick="closeModal();confirmModal(t(\'resetConfirmMsg\'), resetAllConfirmed)">' + t('resetDeviceOnly') + '</button>' +
    '<button type="button" class="btn danger" onclick="closeModal();resetAllServerWipe()">' + t('resetWipeServerBtn') + '</button></div>');
}
function sbClearServerSchool(localUid) {
  var m = sbServerSchoolMap();
  delete m[localUid];
  try { localStorage.setItem(SB_SCHOOL_MAP_KEY, vaultEncode(JSON.stringify(m))); } catch (e) {}
}
function sbWipeServerSchool(token) {
  // v34 (P1-5): the server-side wipe for Reset All Data. Calls the
  // SECURITY DEFINER ss_wipe_school RPC (the owner cannot DELETE the
  // ss_schools row directly — that policy is admin-only). Resolves
  // { done: true } when there is nothing on the server to wipe either.
  var act = sbSyncActive();
  if (!act) return Promise.resolve({ done: false, reason: 'no-session' });
  var schoolId = sbServerSchoolMap()[act.account.uid];
  var idP = schoolId ? Promise.resolve(schoolId) : sbGetServerSchoolId(act.uid, token).then(function (row) { return row ? row.id : null; });
  return idP.then(function (sid) {
    if (!sid) return { done: true, reason: 'no-server-school' };
    return sbRest('POST', 'rpc/ss_wipe_school', token, { p_school_id: sid }).then(function (r) {
      if (!r.ok) throw new Error('wipe-' + (r.status || 'fail'));
      return { done: true, reason: 'ok' };
    });
  });
}
function resetAllServerWipe() {
  // Behind the same double gate (password + exact school name) as the
  // device-only reset. The server wipe runs FIRST: if it fails, nothing
  // is reset locally either, so the two copies never disagree.
  if (!state.sb || !state.sb.uid) { resetAllConfirmed(); return; }
  sbSyncAutoStop();
  sbSyncWithLock(function () {
    return sbGetValidToken().then(function (tok) {
      if (!tok) throw new Error('no-token');
      return sbWipeServerSchool(tok);
    });
  }).then(function (r) {
    if (r && r.done) {
      try { localStorage.removeItem(SB_MIGRATED_KEY + ':' + state.sb.uid); } catch (e) {}
      sbClearServerSchool(state.user.uid);
      resetAllConfirmed();
      toast(t('resetWipeServerDone'));
    } else {
      toast(t('resetWipeServerFailed'));
      sbSyncAutoStart();
      renderApp();
    }
  }).catch(function () {
    toast(t('resetWipeServerFailed'));
    sbSyncAutoStart();
    renderApp();
  });
}
function resetAllConfirmed() {
  // v20: reset means a REAL reset — wipe EVERYTHING to zero. What survives:
  // the school profile (name/city/principal/phone/email/address/session/
  // logo — the school's identity and login are untouched) and the
  // fee-structure defaults (6th ₹800 … 10th ₹1500, which Generate needs).
  // One-time fee amounts (Admission/Caution/Annual/Bus) go back to 0 and
  // must be re-entered in Fee Structure.
  var keepProfile = db.profile;
  db = emptyDb(keepProfile, []); // v28: no platform network list to preserve anymore
  // v31: a reset wipes THIS DEVICE only. Clear the pending outbox, the
  // server-id map and the sync snapshot for this account, so stale queued
  // changes cannot re-upload the deleted data. The server copy is NOT
  // wiped by this path: the next sync (server wins) restores it. A
  // server-side wipe is offered separately (resetAllServerWipe) behind
  // the same double gate — it runs first and only then calls this.
  if (state.sb && state.sb.uid) { sbOutboxClear(state.sb.uid); sbSrvIdsClear(state.sb.uid); }
  if (state.user) sbSnapClear(state.user.uid);
  sbSyncResetMemory();
  saveDB(db);
  state.view = 'dashboard';
  state.feeStudent = null; state.feeSearch = ''; state.feeType = 'All'; state.feeFilter = 'All'; state.feeFormOpen = false; state.feePreselect = null;
  state.profileStudent = null; state.profileTab = 'overview'; state.stuPage = 1;
  state.collectStudent = null; state.collectRecordId = null; state.savedReceiptId = null; collectDraft = null;
  state.admReqFilter = 'All';
  promoState = null; importState.rows = null; importState.result = null;
  renderApp();
  persistSession();
  toast(t('tAllReset'));
  // v34 (P1-5): the server-wipe path stops the auto interval before
  // wiping — restart it here so the 30s auto-pull keeps running.
  if (state.sb && state.sb.uid) sbSyncAutoStart();
}
// v75 (P1-3): remove this school's data from THIS device only. The account
// itself stays — it can log in again and re-download from the server (if it
// was linked). Used by the Settings action and by Delete Account (which
// also removes the account row). Only this account's keys are touched —
// the DB, its .bak/.quarantine copies, the outbox, the server-id map, the
// sync snapshot, the server-school map entry and the cloud snapshots.
function removeSchoolDataFromDevice(a) {
  if (!a) return;
  var uid = a.uid;
  var sbUid = (state.sb && state.sb.uid) || a.sbUid || null;
  sbSyncAutoStop();
  sbSyncResetMemory();
  try { localStorage.removeItem(dbKeyFor(a)); } catch (e) {}
  try { localStorage.removeItem(dbKeyFor(a) + '.bak'); } catch (e2) {}
  try { localStorage.removeItem(dbKeyFor(a) + '.quarantine'); } catch (e3) {}
  if (sbUid) { sbOutboxClear(sbUid); sbSrvIdsClear(sbUid); try { localStorage.removeItem(SB_MIGRATED_KEY + ':' + sbUid); } catch (e4) {} }
  sbOutboxClear(uid); sbSrvIdsClear(uid); sbSnapClear(uid);
  sbClearServerSchool(uid);
  sessRemove(CLOUD_TEACHER_KEY);
  sessRemove(CLOUD_STUDENT_KEY);
}
// v75 (P1-3): Settings action — remove this school's data from this device.
// The account stays; the user is logged out (the in-memory data is gone).
function removeSchoolData() {
  if (!state.role || !state.user || state.role !== 'school') return;
  confirmModal(t('removeDeviceDataMsg'), function () {
    var a = state.user;
    removeSchoolDataFromDevice(a);
    logout({ skipFlush: true });
    try { localStorage.removeItem(SB_STATUS_KEY); } catch (e) {}
    toast(t('removeDeviceDataDone'));
  });
}
// v60: Delete Account — removes THIS school account from THIS device only.
// The server copy (if any) is NOT deleted: a server-linked school comes
// back on the next login with the same email; a local-only school is gone
// for good. Same double gate as Reset All Data (password + exact school
// name). Only this account's keys are removed — every other account on
// the device, and every other app on this origin, is untouched.
function deleteAccount() {
  if (!state.role || !state.user || state.role !== 'school') return;
  openModal('<h3>' + t('delPwTitle') + '</h3><p class="muted-sm">' + t('delPwHint') + '</p>' +
    '<form onsubmit="return submitDeletePw(event)"><div class="form-grid"><div class="full"><label>' + t('resetPwLabel') + '</label>' +
    '<input id="delPwInput" type="password" autocomplete="current-password" placeholder="••••••••"></div></div>' +
    '<div id="delPwErr" class="err hidden"></div>' +
    '<div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button>' +
    '<button class="btn danger" type="submit">' + t('resetPwGo') + '</button></div></form>');
  setTimeout(function () { var el = $('delPwInput'); if (el) el.focus(); }, 50);
}
function submitDeletePw(e) {
  if (e) e.preventDefault();
  var pw = $('delPwInput') ? $('delPwInput').value : '';
  if (!resetPwCheck(pw)) {
    var err = $('delPwErr');
    if (err) { err.textContent = t('resetPwWrong'); err.classList.remove('hidden'); }
    return false;
  }
  closeModal();
  openDeleteNamePrompt();
  return false;
}
function openDeleteNamePrompt() {
  openModal('<h3>' + t('delNameTitle') + '</h3><p class="muted-sm">' + t('delNameHint') + '</p>' +
    '<form onsubmit="return submitDeleteName(event)"><div class="form-grid"><div class="full"><label>' + t('resetNameLabel') + '</label>' +
    '<input id="delNameInput" autocomplete="off" placeholder="' + t('resetNameLabel') + '"></div></div>' +
    '<div id="delNameErr" class="err hidden"></div>' +
    '<div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button>' +
    '<button class="btn danger" type="submit">' + t('resetNameGo') + '</button></div></form>');
  setTimeout(function () { var el = $('delNameInput'); if (el) el.focus(); }, 50);
}
function submitDeleteName(e) {
  if (e) e.preventDefault();
  var typed = ($('delNameInput') ? $('delNameInput').value : '').trim();
  if (typed !== (db.profile.name || '').trim()) {
    var err = $('delNameErr');
    if (err) { err.textContent = t('resetNameWrong'); err.classList.remove('hidden'); }
    return false;
  }
  closeModal();
  // Phase D (CR-6): a server-linked school that is online gets a real
  // choice — delete from this device only (the v60 behaviour, unchanged)
  // or delete from the server too. Offline or local-only schools keep
  // exactly the old device-only confirm.
  if (state.sb && state.sb.uid && sbIsOnline()) { openDeleteServerChoice(); return false; }
  confirmModal(t('delConfirmMsg'), deleteAccountConfirmed);
  return false;
}
function openDeleteServerChoice() {
  // The server choice is explained BEFORE confirming: server deletion is
  // permanent and removes the account from all devices, not just this one.
  openModal('<h3>' + t('delServerTitle') + '</h3><p class="muted-sm">' + t('delServerMsg') + '</p>' +
    '<div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button>' +
    '<button type="button" class="btn" onclick="closeModal();confirmModal(t(\'delConfirmMsg\'), deleteAccountConfirmed)">' + t('resetDeviceOnly') + '</button>' +
    '<button type="button" class="btn danger" onclick="closeModal();deleteAccountOnServer()">' + t('delServerBtn') + '</button></div>');
}
function sbCallDeleteAccountFunction(token) {
  // Calls the delete-account Edge Function (supabase/functions/
  // delete-account). sbAuthFetch sends the anon apikey + the caller's
  // JWT, which the function verifies before deleting anything.
  return sbAuthFetch('/functions/v1/delete-account', { method: 'POST', token: token, body: {} });
}
function deleteAccountOnServer() {
  // Phase D (CR-6): server-side Delete Account. The server delete runs
  // FIRST: if it fails (other than "not deployed" / "no school"), nothing
  // is deleted locally either, so the two copies never disagree — the
  // same fail-closed rule as resetAllServerWipe. The two honest
  // exceptions: the function is not deployed yet (404 with no function
  // body) or the server has no school for this account — then the
  // device-only deletion still runs, but the toast says exactly that and
  // never claims the server delete happened.
  if (!state.sb || !state.sb.uid) { deleteAccountConfirmed(); return; }
  sbSyncAutoStop();
  sbSyncWithLock(function () {
    return sbGetValidToken().then(function (tok) {
      if (!tok) throw new Error('no-token');
      return sbCallDeleteAccountFunction(tok);
    });
  }).then(function (r) {
    if (r && r.ok && r.data && r.data.deleted) {
      deleteAccountConfirmed(true);
    } else if (r && r.data && r.data.error === 'no-school') {
      deleteAccountConfirmed(false);
      toast(t('delServerNoSchool'));
    } else if (r && r.status === 404) {
      deleteAccountConfirmed(false);
      toast(t('delServerNotSetup'));
    } else {
      toast(t('delServerFailed'));
      sbSyncAutoStart();
      renderApp();
    }
  }).catch(function () {
    toast(t('delServerFailed'));
    sbSyncAutoStart();
    renderApp();
  });
}
function deleteAccountConfirmed(serverDeleted) {
  var a = state.user;
  if (!a || a.role !== 'school') return;
  var email = (a.email || '').toLowerCase();
  sbSyncAutoStop();
  sbSyncResetMemory();
  // Best-effort server sign-out (clears the server session, deletes nothing).
  try { var s = sbLoadSession(); if (s && s.access_token) sbSignOut(s.access_token).catch(function () {}); } catch (e2) {}
  sbClearSession();
  // Remove the account from the device list — other accounts untouched.
  var list = loadAccounts().filter(function (x) { return (x.email || '').toLowerCase() !== email; });
  saveAccounts(list);
  // Remove this account's data + sync state — keyed by its own uids only.
  removeSchoolDataFromDevice(a);
  // Log out to the login screen (clears session keys + form fields).
  // B3: skipFlush — this account's data + outbox are already deleted
  // above, so there is nothing to flush; the logout clears at once.
  logout({ skipFlush: true });
  // logout() settles a status line for the deleted account — drop it:
  // there is no account left for it to describe.
  try { localStorage.removeItem(SB_STATUS_KEY); } catch (e6) {}
  toast(t(serverDeleted ? 'delServerDone' : 'delDone'));
}
function openSupportForm() {
  openModal('<h3>' + t('raiseSupport') + '</h3><p class="muted-sm">' + t('contactSub') + '</p>' +
    '<form onsubmit="return submitSupportRequest(event)"><div class="form-grid">' +
    '<div><label>' + t('supYourName') + '</label><input id="fSupName" value="' + esc(state.user ? state.user.name : '') + '"></div>' +
    '<div class="full"><label>' + t('fMessage') + '</label><input id="fSupMsg"></div></div>' +
    '<div id="supErr" class="err hidden"></div>' +
    '<div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button>' +
    '<button class="btn" type="submit">' + t('raiseSupport') + '</button></div></form>');
}
function submitSupportRequest(e) {
  if (e) e.preventDefault();
  var name = ($('fSupName') ? $('fSupName').value : '').trim();
  var msg = ($('fSupMsg') ? $('fSupMsg').value : '').trim();
  if (!name || !msg) { var err = $('supErr'); if (err) { err.textContent = t('tFillAll'); err.classList.remove('hidden'); } return false; }
  // v30: the request is stored on this device first, always. When the
  // school has a server session it is ALSO posted to ss_support_requests.
  // v34 (P1-7): a failed or offline post is QUEUED and retried on the
  // next cycle — the user is told it will send when online, not that it
  // was "noted". There is still no Super Admin list or dashboard card in
  // the app; the owner reads the requests on the server until the Play
  // Store admin UI.
  var req = { id: uniqueId('sr'), ts: new Date().toISOString(), name: name, message: msg, status: 'Open', by: state.user ? state.user.name : '' };
  var list = [];
  try { list = JSON.parse(vaultDecode(localStorage.getItem('schoolSaathiSupportRequests')) || '[]'); } catch (e2) { list = []; }
  if (!Array.isArray(list)) list = [];
  list.unshift(req);
  if (list.length > 50) list.length = 50;
  localStorage.setItem('schoolSaathiSupportRequests', vaultEncode(JSON.stringify(list)));
  if (!sbIsOnline() || !state.sb || !state.sb.uid) {
    sbSupportQueue(req);
    closeModal();
    toast(t('supportQueued'));
    renderApp();
    return false;
  }
  sbPostSupportRequest(req).then(function (ok) { if (!ok) sbSupportQueue(req); });
  closeModal();
  toast(t('supportNoted'));
  renderApp();
  return false;
}
/* ================= SCHOOL ADMIN pages ================= */
function schoolDashboard() {
  var ft = feeTotals(), ta = todayAtt();
  var loading148 = sbFirstLoadPending; // v148 (bug 2): first post-login sync still running — show loading, never 0s
  // v129 (Module 16): Recent Activities reads the real audit trail (db.auditLog,
  // top 6 newest) instead of db.activities — the old feed only held actions
  // that also called addActivity, so fee deletions, PIN changes and class
  // changes never appeared here (the v120 cosmetic gap). Teacher/staff cloud
  // rows reach db.auditLog through the pull, so they show up too.
  var acts = dedupeAuditRows((db.auditLog || []).slice().sort(function (a, b) { return a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0; })).slice(0, 6).map(function (a) {
    var ic = auditIconFor(a.action || '');
    var when = relTime(a.ts);
    return '<div class="act"><div class="ic" style="background:var(--' + ic.bg + '-soft)">' + ic.icon + '</div><div><b>' + esc(a.action) + '</b><span>' + esc(a.details || '') + ' • ' + esc(a.actor || '') + (when ? ' • ' + esc(when) : '') + '</span></div></div>';
  }).join('');
  // v187: if auditLog is empty, derive up to 5 real recent events from collected fees & notices (zero fake data)
  if (!acts) {
    var liveFeed = [];
    (db.feeRecords || []).forEach(function (r) {
      if (r && r.status === 'Collected' && r.date) {
        liveFeed.push({ ts: String(r.date), bg: 'green', icon: '💰', title: 'Fee Collected', detail: (r.student || 'Student') + ' • ' + inr(r.amount || 0) + (r.cls ? ' (' + r.cls + ')' : '') });
      }
    });
    (db.notices || []).forEach(function (n) {
      if (n && !n.deleted && n.title) {
        liveFeed.push({ ts: String(n.date || n.createdAt || '').slice(0, 10), bg: 'blue', icon: '📢', title: 'Notice Published', detail: n.title });
      }
    });
    liveFeed.sort(function (a, b) { return a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0; });
    acts = liveFeed.slice(0, 5).map(function (item) {
      return '<div class="act"><div class="ic act-ic-' + item.bg + '">' + item.icon + '</div><div><b>' + esc(item.title) + '</b><span>' + esc(item.detail) + (item.ts ? ' • ' + esc(item.ts) : '') + '</span></div></div>';
    }).join('');
  }
  var logoHtml = db.profile.logo ? '<img class="dash-logo" src="' + esc(sbDisplayPhoto(db.profile.logo)) + '" alt="" onerror="this.remove()">' : '';
  // v201: 'today at a glance' hero strip — only already-loaded data, never invented; unmarked -> '—'
  var _attToday = (typeof ta !== 'undefined') ? ta : todayAtt();
  var _attPct = (_attToday && _attToday.total) ? Math.round((_attToday.present || 0) / _attToday.total * 100) + '%' : '—';
  var _pending = (typeof ft !== 'undefined' && ft) ? ft.pending : 0;
  var heroStrip = '<div class="hero-strip stagger-in">' +
    '<div class="hs-item"><span class="hs-lbl">Students</span><span class="hs-val kpi-count">' + (loading148 ? '—' : (db.students || []).length) + '</span><span class="hs-sub">enrolled</span></div>' +
    '<div class="hs-item"><span class="hs-lbl">Teachers</span><span class="hs-val kpi-count">' + (loading148 ? '—' : (db.teachers || []).filter(function (x) { return !x.deleted; }).length) + '</span><span class="hs-sub">active</span></div>' +
    '<div class="hs-item"><span class="hs-lbl">Attendance today</span><span class="hs-val kpi-count">' + (loading148 ? '—' : _attPct) + '</span><span class="hs-sub">' + (loading148 ? 'loading' : ((_attToday && _attToday.total) ? (_attToday.present + '/' + _attToday.total) : 'no data')) + '</span></div>' +
    '<div class="hs-item"><span class="hs-lbl">Pending fees</span><span class="hs-val kpi-count">' + (loading148 ? '—' : ('₹' + Number(_pending || 0).toLocaleString('en-IN'))) + '</span><span class="hs-sub">outstanding</span></div>' +
  '</div>';
  return '<div class="page-head"><div class="prof-head">' + logoHtml + '<div><h2>' + t('schoolDashboard') + '</h2><p>' + esc(db.profile.name) + (db.profile.city ? ', ' + esc(db.profile.city) : '') + '</p></div></div>' + // v148 (bug 3): no city, no ", " — same guard as the sidebar
    '<div class="toolbar"><button class="btn sm" onclick="downloadReportCSV(\'fees\')">⬇ ' + t('downloadReport') + '</button></div></div>' +
  heroStrip +
  '<div class="action-grid">' +
    '<button class="action-card stagger-in" onmousedown="queueNav(\'attendance\')" onclick="go(\'attendance\')"><div class="ic">✅</div><b>' + t('qaMarkAtt') + '</b><span>' + t('qaMarkAttD') + '</span></button>' +
    '<button class="action-card gold stagger-in" onmousedown="queueNav(\'fees\')" onclick="go(\'fees\')"><div class="ic">💰</div><b>' + t('collectFeeBtn') + '</b><span>' + (loading148 ? t('loading') : '₹' + ft.pending.toLocaleString('en-IN') + ' ' + t('pendingW')) + '</span></button>' +
    '<button class="action-card blue stagger-in" onmousedown="queueNav(\'students\')" onclick="go(\'students\')"><div class="ic">🎒</div><b>' + t('qaAddStudent') + '</b><span>' + t('qaAddStudentD') + '</span></button>' +
    '<button class="action-card green stagger-in" onmousedown="queueNav(\'exams\')" onclick="go(\'exams\')"><div class="ic">📝</div><b>' + t('qaEnterMarks') + '</b><span>' + t('qaEnterMarksD') + '</span></button>' +
  '</div>' +
  (loading148
    ? '<div class="stats">' + // v186 Batch 2 (M-3): skeleton stat tiles while the first sync runs — never a false 0
    statCard('🎒', 'blue', t('totalStudents'), '<span class="skeleton sk-line">&nbsp;</span>', '', 'up') +
    statCard('👩‍🏫', 'green', t('totalTeachers'), '<span class="skeleton sk-line">&nbsp;</span>', '', 'up') +
    statCard('💰', 'orange', t('feeCollected'), '<span class="skeleton sk-line">&nbsp;</span>', '', 'up', { prefix: '₹' }) +
    statCard('⏰', 'red', t('pendingFee'), '<span class="skeleton sk-line">&nbsp;</span>', '', 'down', { prefix: '₹' }) +
  '</div>' +
  '<div class="card"><div class="skeleton sk-block sk-h-180">&nbsp;</div></div>'
    : '<div class="stats">' +
    statCard('🎒', 'blue', t('totalStudents'), db.students.length, '', 'up') +
    statCard('👩‍🏫', 'green', t('totalTeachers'), db.teachers.filter(function (t) { return !t.deleted; }).length, '', 'up') +
    statCard('💰', 'orange', t('feeCollected'), ft.collected, '', 'up', { prefix: '₹' }) +
    statCard('⏰', 'red', t('pendingFee'), ft.pending, '', 'down', { prefix: '₹' }) +
  '</div>' +
  '<div class="grid2"><div class="card"><h3>' + t('attOverview') + '</h3><p class="card-sub">' + t('todayAtt') + '</p><div class="donut-wrap">' +
    donutSVG([{ value: ta.present, color: GREEN, label: t('presBtn'), pct: donutPct(ta.present, ta.total) }, { value: ta.absent, color: RED, label: t('absBtn'), pct: donutPct(ta.absent, ta.total) }, { value: ta.late, color: ORANGE, label: t('lateBtn'), pct: donutPct(ta.late, ta.total) }], 190, donutPct(ta.present, ta.total) + '%', t('todayAtt')) +
    '<div class="legend"><div class="row"><span class="dot" style="background:' + GREEN + '"></span>' + t('presBtn') + '<b>' + num(ta.present) + '</b></div>' +
    '<div class="row"><span class="dot" style="background:' + RED + '"></span>' + t('absBtn') + '<b>' + num(ta.absent) + '</b></div>' +
    '<div class="row"><span class="dot" style="background:' + ORANGE + '"></span>' + t('lateBtn') + '<b>' + num(ta.late) + '</b></div></div>' +
  '</div></div>' +
  '<div class="card"><h3>' + t('feeTrend') + '</h3><p class="card-sub">' + feeRangeLabel() + ' (' + t('collectedW') + ' / ' + t('pendingW') + ')</p><div class="chart-box">' + barChartSVG(feeChartData()) + '</div><p class="muted mt-8"><span style="color:' + BLUE + '">■</span> ' + t('collectedW') + ' &nbsp; <span style="color:' + ORANGE + '">■</span> ' + t('pendingW') + '</p></div></div>' +
  (typeof sbEduNovaDashWidgets === 'function' ? sbEduNovaDashWidgets() : '') +
  '<div class="card"><div class="head-row"><div><h3>' + t('recentAct') + '</h3></div><a href="#" onclick="go(\'activityLog\');return false">' + t('viewAll') + '</a></div><div class="act-list">' + (acts || '<p class="muted">No recent activity yet.</p>') + '</div></div>');
}
/* ================= Activity / Audit Log (v24, v129) =================
   The dashboard "Recent Activities" card reads the real audit trail
   (db.auditLog, top 6 newest) since v129 — before that it showed the
   smaller db.activities feed, so fee deletions and PIN changes never
   appeared there. This page lists every audit entry (newest first) so
   nothing — including a fee deletion — is invisible, with text /
   action / actor / date filters, a CSV export and Load more (v129). */
function auditFiltered() {
  // v129 (Module 16): the Activity Log filters — text + action + actor + date range.
  // Returns the rows newest-first. Pure (no DOM), so the harness can call it directly.
  var rows = dedupeAuditRows((db.auditLog || []).slice().sort(function (a, b) { return a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0; }));
  var q = (state.actSearch || '').trim().toLowerCase();
  var act = state.actAction || 'All';
  var who = state.actActor || 'All';
  var from = state.actFrom || '';
  var to = state.actTo || '';
  return rows.filter(function (a) {
    if (act !== 'All' && a.action !== act) return false;
    if (who !== 'All' && a.actor !== who) return false;
    if (from && (a.ts || '').slice(0, 10) < from) return false;
    if (to && (a.ts || '').slice(0, 10) > to) return false;
    if (q) {
      var hay = ((a.action || '') + ' ' + (a.details || '') + ' ' + (a.actor || '')).toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });
}
function auditCSVRows() {
  // v129: the CSV rows for the (filtered) audit log — header + one row per entry.
  var head = ['Date', 'Action', 'Details', 'By'];
  return [head].concat(auditFiltered().map(function (a) {
    return [(a.ts || '').replace('T', ' ').slice(0, 19), a.action || '', a.details || '', a.actor || ''];
  }));
}
function exportAuditCSV() {
  downloadCSV('school-saathi-audit-log-' + todayIST() + '.csv', auditCSVRows());
  toast('✓ ' + t('tAuditCsv'));
}
function onActSearch(el) {
  state.actSearch = el.value;
  state.actLimit = 50;
  renderPage();
  var inp = $('actSearchInput');
  if (inp && inp.focus) { inp.focus(); if (inp.setSelectionRange) { try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} } }
}
function auditIconFor(action) {
  // v129 (Module 16): the dashboard Recent Activities reads db.auditLog now,
  // so each audit row needs an icon. Derived from the action text.
  var a = String(action || '');
  if (a.indexOf('Fee') !== -1) return { icon: '\uD83D\uDCB0', bg: 'green' };
  if (a.indexOf('Attendance') !== -1) return { icon: '\u2705', bg: 'blue' };
  if (a.indexOf('Student') !== -1 || a.indexOf('Admission') !== -1) return { icon: '\uD83C\uDF92', bg: 'blue' };
  if (a.indexOf('Marks') !== -1 || a.indexOf('Exam') !== -1) return { icon: '\uD83D\uDCDD', bg: 'orange' };
  if (a.indexOf('Homework') !== -1) return { icon: '\uD83D\uDCDA', bg: 'orange' };
  if (a.indexOf('Notice') !== -1) return { icon: '\uD83D\uDCE2', bg: 'blue' };
  if (a.indexOf('Teacher') !== -1 || a.indexOf('Staff') !== -1) return { icon: '\uD83D\uDC69\u200D\uD83C\uDFEB', bg: 'blue' };
  if (a.indexOf('Class') !== -1) return { icon: '\uD83C\uDFEB', bg: 'blue' };
  if (a.indexOf('Settings') !== -1) return { icon: '\u2699\uFE0F', bg: 'blue' };
  if (a.indexOf('deleted') !== -1 || a.indexOf('removed') !== -1) return { icon: '\uD83D\uDDD1\uFE0F', bg: 'orange' };
  return { icon: '\uD83D\uDCD3', bg: 'blue' };
}
function activityLogPage() {
  var rows = auditFiltered();
  var actions = [];
  (db.auditLog || []).forEach(function (a) { if (a.action && actions.indexOf(a.action) === -1) actions.push(a.action); });
  var actors = [];
  (db.auditLog || []).forEach(function (a) { if (a.actor && actors.indexOf(a.actor) === -1) actors.push(a.actor); });
  var opt = function (vals, cur, allLabel) {
    return ['All'].concat(vals).map(function (v) {
      return '<option value="' + esc(v) + '" ' + (cur === v ? 'selected' : '') + '>' + (v === 'All' ? allLabel : esc(v)) + '</option>';
    }).join('');
  };
  var limit = state.actLimit || 50;
  var shown = rows.slice(0, limit);
  var trs = shown.map(function (a) {
    var when = (a.ts || '').replace('T', ' ').slice(0, 19);
    return '<tr><td class="nowrap">' + esc(when) + '</td><td><b>' + esc(a.action) + '</b></td><td>' + esc(a.details || '') + '</td><td>' + esc(a.actor || '') + '</td></tr>';
  }).join('');
  return '<div class="page-head"><div><h2>' + t('activityLog') + '</h2><p>' + t('actLogSub') + '</p></div>' +
    '<div class="toolbar"><button class="btn ghost" onclick="go(\'dashboard\')">\u2190 ' + t('dashboard') + '</button></div></div>' +
    '<div class="card"><div class="toolbar">' +
    '<input id="actSearchInput" placeholder="' + t('actSearchPh') + '" value="' + esc(state.actSearch || '') + '" oninput="onActSearch(this)" class="minw-200">' +
    '<select onchange="state.actAction=this.value;state.actLimit=50;renderPage()">' + opt(actions, state.actAction || 'All', t('allActions')) + '</select>' +
    '<select onchange="state.actActor=this.value;state.actLimit=50;renderPage()">' + opt(actors, state.actActor || 'All', t('allActors')) + '</select>' +
    '<label class="muted">' + t('actFrom') + ' <input type="date" value="' + esc(state.actFrom || '') + '" onchange="state.actFrom=this.value;state.actLimit=50;renderPage()"></label>' +
    '<label class="muted">' + t('actTo') + ' <input type="date" value="' + esc(state.actTo || '') + '" onchange="state.actTo=this.value;state.actLimit=50;renderPage()"></label>' +
    '<button class="btn ghost" onclick="state.actSearch=\'\';state.actAction=\'All\';state.actActor=\'All\';state.actFrom=\'\';state.actTo=\'\';state.actLimit=50;renderPage()">' + t('actClear') + '</button>' +
    '<button class="btn ghost" onclick="exportAuditCSV()">\u2B07 ' + t('exportCsv') + '</button>' +
    '</div>' +
    '<p class="muted">' + t('showingRec') + ' ' + shown.length + ' ' + t('ofRec') + ' ' + rows.length + ' ' + t('recordsWord') + '</p>' +
    '<div class="tbl-wrap"><table><thead><tr><th>' + t('thDate') + '</th><th>' + t('thAction') + '</th><th>' + t('thDetails') + '</th><th>' + t('actBy') + '</th></tr></thead><tbody>' +
    (trs || '<tr><td colspan="4"><div class="empty">' + t('noActivity') + '</div></td></tr>') + '</tbody></table></div>' +
    (rows.length > limit ? '<div class="mt-12"><button class="btn ghost" onclick="state.actLimit=(state.actLimit||50)+50;renderPage()">' + t('loadMore') + '</button></div>' : '') +
    '</div>';
}
function studentsPage() {
  if (state.profileStudent) return studentProfilePage(state.profileStudent);
  if (promoState) return promotionPage();
  // v84: a teacher sees this page read-only — only their own classes,
  // no fees, no checkboxes, no actions, no Add/Import/Promote.
  // v88: a principal sees the whole school read-only — the fee column
  // stays (oversight), but no checkboxes, no Actions, no Add/Import/Promote.
  var isTeacher = state.role === 'teacher';
  var isPrincipal = state.role === 'principal';
  var st = studentStats();
  var loadingStu = sbFirstLoadPending; // v186 Batch 2 (M-3): no counts before the first sync — skeleton values, "—" header
  var skVal = '<span class="skeleton sk-line">&nbsp;</span>';
  var list = stuSorted(stuFiltered());
  var pages = stuPageCount(list);
  var rows = stuPageRows(list);
  var sortArrow = function (col) { return state.stuSort === col ? (state.stuSortDir === 1 ? ' ▲' : ' ▼') : ''; };
  var fsmPage196 = isTeacher ? null : feeStatusMap();
  var attPage196 = typeof attCountsMap === 'function' ? attCountsMap() : null;
  var trs = rows.map(function (s) {
    var fs = isTeacher ? '—' : (fsmPage196[s.id] || '—');
    var stt = s.status || 'Active';
    var badgeCls = stt === 'Active' ? 'green' : stt === 'Inactive' ? 'grey' : stt === 'Draft' ? 'blue' : 'red';
    return '<tr>' + ((isTeacher || isPrincipal) ? '' : '<td class="sel-col" data-label="Select"><input type="checkbox" ' + ((state.stuSel || {})[s.id] ? 'checked' : '') + ' onchange="toggleStuSel(\'' + s.id + '\', this.checked)" aria-label="' + esc(s.name) + '"></td>') + '<td data-label="' + esc(t('thName')) + '">' + avatarHTML(s.photo, s.name, 'mini-avatar') + '<button class="linklike" onclick="openStudentProfile(\'' + s.id + '\')">' + esc(s.name) + '</button></td>' +
      '<td data-label="' + esc(t('thAdmNo')) + '">' + esc(s.numPending ? t('sbNumAssigning') : (s.admissionNo || '—')) + '</td><td data-label="' + esc(t('thClass')) + '">' + esc(s.cls) + '</td><td data-label="' + esc(t('thRoll')) + '">' + s.roll + '</td><td data-label="' + esc(t('thFather')) + '">' + esc(s.fatherName || s.guardian || '—') + '</td><td data-label="' + esc(t('thPhone')) + '">' + esc(s.phone || '—') + '</td><td data-label="' + esc(t('thAtt')) + '">' + studentAttPct(s, attPage196) + '%</td>' +
      (isTeacher ? '' : '<td data-label="' + esc(t('thFee')) + '"><span class="badge ' + (fs === 'Paid' ? 'green' : fs === 'Pending' ? 'orange' : 'grey') + '">' + fs + '</span></td>') +
      '<td data-label="' + esc(t('thStatus')) + '"><span class="badge ' + badgeCls + '">' + stt + '</span></td>' +
      ((isTeacher || isPrincipal) ? '' : '<td data-label="' + esc(t('actionsW')) + '"><button class="btn ghost sm" onclick="stuActions(\'' + s.id + '\')">⋮ ' + t('actionsW') + '</button></td>') + '</tr>';
  }).join('');
  var opt = function (vals, cur, allLabel) {
    return ['All'].concat(vals).map(function (v) {
      return '<option value="' + v + '" ' + (cur === v ? 'selected' : '') + '>' + (v === 'All' ? allLabel : v) + '</option>';
    }).join('');
  };
  var from = list.length ? (state.stuPage - 1) * STU_PAGE_SIZE + 1 : 0;
  var selCount = stuSelCount();
  var allPageSel = rows.length > 0 && rows.every(function (s) { return !!(state.stuSel || {})[s.id]; });
  var to = Math.min(list.length, state.stuPage * STU_PAGE_SIZE);
  return '<div class="page-head"><div><h2>' + t('students') + '</h2><p>' + (loadingStu ? '— ' + t('studentsW') : list.length + ' ' + t('ofWord') + ' ' + visibleStudents().length + ' ' + t('studentsW')) + '</p></div>' +
    '<div class="toolbar"><input id="stuSearchInput" placeholder="' + t('stuSearchPh') + '" value="' + esc(state.stuSearch) + '" oninput="onStuSearch(this)" class="minw-200">' +
    '<select onchange="state.stuClass=this.value;state.stuPage=1;renderPage()">' + opt(isTeacher ? teacherClasses() : schoolClasses(), state.stuClass, t('allClasses')) + '</select>' +
    '<select onchange="state.stuSection=this.value;state.stuPage=1;renderPage()">' + opt(SECTIONS, state.stuSection, t('allSections')) + '</select>' +
    '<select onchange="state.stuSession=this.value;state.stuPage=1;renderPage()">' + opt(sessionOptions(), state.stuSession, t('allSessions')) + '</select>' +
    '<select onchange="state.stuGender=this.value;state.stuPage=1;renderPage()">' + opt(GENDERS, state.stuGender, t('allGenders')) + '</select>' +
    (isTeacher ? '' : '<select onchange="state.stuFee=this.value;state.stuPage=1;renderPage()">' + opt(['Paid', 'Pending', '—'], state.stuFee, t('allFeeSt')) + '</select>') +
    '<select onchange="state.stuStatus=this.value;state.stuPage=1;renderPage()">' + opt(STU_STATUSES, state.stuStatus, t('allStatus')) + '</select>' +
    '<button class="btn ghost" onclick="exportStudentsCSV()">⬇ ' + t('exportCsv') + '</button>' +
    ((isTeacher || isPrincipal) ? '' : '<button class="btn ghost" onclick="openImportModal()">📥 ' + t('impImportBtn') + '</button>' +
    '<button class="btn ghost" onclick="openPromotion()">⬆️ ' + t('promoBtn') + '</button>' +
    '<button class="btn" onclick="studentForm()">+ ' + t('addStudent') + '</button>') + '</div></div>' +
    '<div class="stats">' +
    statCard('👥', 'blue', t('stTotal'), loadingStu ? skVal : st.total, '', 'up') +
    statCard('✅', 'green', t('stActive'), loadingStu ? skVal : st.active, '', 'up') +
    statCard('⏸️', 'blue', t('stInactive'), loadingStu ? skVal : st.inactive, '', 'up') +
    statCard('🆕', 'orange', t('stNewAdm'), loadingStu ? skVal : st.newAdm, '', 'up') +
    (isTeacher ? '' : statCard('⏰', 'red', t('stPendFee'), loadingStu ? skVal : st.pendFee, '', 'down')) +
    statCard('📊', 'blue', t('stAvgAtt'), loadingStu ? skVal : (st.avgAtt === null ? '—' : st.avgAtt), '', 'up', loadingStu ? {} : (st.avgAtt === null ? {} : { suffix: '%' })) +
    '</div>' +
    '<p class="muted mt-8">' + t('stAvgAttSub') + '</p>' +
    (loadingStu ? '<div class="grid2 mt-16"><div class="card"><div class="skeleton sk-block sk-h-140">&nbsp;</div></div><div class="card"><div class="skeleton sk-block sk-h-140">&nbsp;</div></div></div>' : '<div class="grid2 mt-16"><div class="card"><h3>' + t('stByClass') + '</h3><p class="muted">' + t('stByClassSub') + '</p><div class="mt-10">' + classBarsHTML(st.byClass) + '</div></div>' +
    '<div class="card"><h3>' + t('stGenderDist') + '</h3><p class="muted">' + t('stGenderSub') + '</p><div style="display:flex;align-items:center;gap:16px;margin-top:10px">' +
    donutSVG([{ value: st.boys, color: BLUE, label: t('stBoys'), pct: donutPct(st.boys, st.total) }, { value: st.girls, color: '#EC4899', label: t('stGirls'), pct: donutPct(st.girls, st.total) }, { value: st.unspec, color: '#94A3B8', label: t('stNotSpec'), pct: donutPct(st.unspec, st.total) }], 150, String(st.total), t('studentsW')) +
    '<div><div class="type-row"><b>' + t('stBoys') + '</b><span>' + st.boys + '</span></div>' +
    '<div class="type-row"><b>' + t('stGirls') + '</b><span>' + st.girls + '</span></div>' +
    '<div class="type-row"><b>' + t('stNotSpec') + '</b><span>' + st.unspec + '</span></div></div></div></div></div>') +
    ((selCount && !isTeacher) ? '<div class="card id-bulk-bar"><span><b>' + selCount + '</b> ' + t('promoSelected') + '</span><span class="row-flex"><button class="btn" onclick="printIdCardsBulk()">🪪 ' + t('idcPrintCards') + ' (' + selCount + ')</button><button class="btn ghost sm" onclick="clearStuSel()">' + t('idcClearSel') + '</button></span></div>' : '') +
    '<div class="card mt-16"><div class="tbl-wrap stu-list-tbl"><table><thead><tr>' +
    (isTeacher || isPrincipal ? '' : '<th class="sel-col"><input type="checkbox" ' + (allPageSel ? 'checked' : '') + ' onchange="toggleStuSelAll(this.checked)" aria-label="' + t('idcSelectAll') + '"></th>') + // v88: the select-all checkbox hides for a principal too
    '<th onclick="sortStu(\'name\')" class="pointer">' + t('thName') + sortArrow('name') + '</th>' +
    '<th>' + t('thAdmNo') + '</th>' +
    '<th onclick="sortStu(\'class\')" class="pointer">' + t('thClass') + sortArrow('class') + '</th>' +
    '<th>' + t('thRoll') + '</th><th>' + t('thFather') + '</th><th>' + t('thPhone') + '</th>' +
    '<th onclick="sortStu(\'att\')" class="pointer">' + t('thAtt') + sortArrow('att') + '</th>' +
    (isTeacher ? '' : '<th>' + t('thFee') + '</th>') + '<th>' + t('thStatus') + '</th>' + ((isTeacher || isPrincipal) ? '' : '<th>' + t('actionsW') + '</th>') + '</tr></thead><tbody>' + // v88b: the ACTIONS header hides for a principal too (the cells were already empty)
    (loadingStu ? '<tr><td colspan="' + (isTeacher ? 8 : isPrincipal ? 9 : 11) + '"><div class="skeleton sk-block sk-h-96">&nbsp;</div></td></tr>' : (trs || '<tr><td colspan="' + (isTeacher ? 8 : isPrincipal ? 9 : 11) + '"><div class="empty">' + t('tNoMatch') + '</div></td></tr>')) + '</tbody></table></div>' + // v88b: the principal has 9 columns (no select-all, no actions)
    '<div class="toolbar" style="margin-top:12px;justify-content:space-between"><span class="muted">' + (loadingStu ? '— ' + t('studentsW') : t('showingRec') + ' ' + from + '–' + to + ' ' + t('ofRec') + ' ' + list.length + ' ' + t('studentsW')) + '</span>' +
    '<span><button class="btn ghost sm" ' + (state.stuPage <= 1 ? 'disabled' : '') + ' onclick="state.stuPage--;renderPage()">← ' + t('prevW') + '</button> ' +
    '<span class="muted">' + t('pgPage') + ' ' + state.stuPage + ' ' + t('pgOf') + ' ' + pages + '</span> ' +
    '<button class="btn ghost sm" ' + (state.stuPage >= pages ? 'disabled' : '') + ' onclick="state.stuPage++;renderPage()">' + t('nextW') + ' →</button></span></div></div>';
}
var admEditingId = null;
function suggestRoll() {
  if (admEditingId) return;
  // v119: the section list follows the chosen class part — a part with
  // only A/B must not leave C selected (that would admit the student
  // to a class the school does not have).
  var secSel = $('fStSec');
  if (secSel) {
    var secs = sectionsFor($('fStCls') ? $('fStCls').value : '');
    if (secs.indexOf(secSel.value) === -1) {
      secSel.innerHTML = secs.map(function (x) { return '<option>' + x + '</option>'; }).join('');
      secSel.value = secs[0] || 'A';
    }
  }
  var cls = ($('fStCls') ? $('fStCls').value : '') + '-' + ($('fStSec') ? $('fStSec').value : 'A');
  if ($('fStRoll')) $('fStRoll').value = nextRoll(cls);
}
var admPrefill = null; // admission request being converted into an admission
function studentForm(id) {
  if (state.role !== 'school') { toast(t('tNotAllowed')); return; }
  pendingPhoto = null;
  admEditingId = id || null;
  var s = id ? db.students.find(function (x) { return x.id === id; }) : null;
  var pf = (!s && admPrefill) ? admPrefill : null;
  var reqId = pf ? pf.id : '';
  var d = s ? (s.documents || {}) : {};
  var clsPart = s ? classPartOf(s.cls) : '6th';
  var secPart = s ? sectionOf(s.cls) : 'A';
  var clsOpts = classParts().map(function (c) { return '<option ' + (c === clsPart ? 'selected' : '') + '>' + c + '</option>'; }).join('');
  var secOpts = sectionsFor(clsPart).map(function (x) { return '<option ' + (x === secPart ? 'selected' : '') + '>' + x + '</option>'; }).join('');
  var sessOpts = SESSIONS.map(function (x) { return '<option ' + ((s ? s.session : db.profile.session) === x ? 'selected' : '') + '>' + x + '</option>'; }).join('');
  var genOpts = [''].concat(GENDERS).map(function (g) { return '<option value="' + g + '" ' + (((s && s.gender === g) || (pf && pf.gender === g)) ? 'selected' : '') + '>' + (g || '—') + '</option>'; }).join('');
  var bloodOpts = [''].concat(BLOOD_GROUPS).map(function (b) { return '<option value="' + b + '" ' + ((s && s.bloodGroup === b) ? 'selected' : '') + '>' + (b || '—') + '</option>'; }).join('');
  var catOpts = [''].concat(CATEGORIES).map(function (c) { return '<option value="' + c + '" ' + ((s && s.category === c) ? 'selected' : '') + '>' + (c || '—') + '</option>'; }).join('');
  if (pf) {
    clsPart = pf.classApply || clsPart;
    admPrefill = null; // consumed into the form; the link now lives in fStAdmReq
  }
  // v33: for a server account the number is minted from the server on
  // save — the local peek could show a number another device already
  // owns, so the form shows Auto-generated instead.
  var admNo = s ? (s.numPending ? t('sbNumAssigning') : (s.admissionNo || '')) : (sbSyncActive() ? t('admNoAuto') : nextAdmNo(true));
  var admDate = s ? (s.admissionDate || '') : todayIST();
  var rollVal = s ? s.roll : nextRoll(clsPart + '-' + secPart);
  openModal('<h3>' + (s ? t('editStudent') : t('addStudent')) + '</h3>' +
    '<div id="fStErr" class="err hidden"></div>' +
    '<form onsubmit="return saveStudent(event,\'' + (id || '') + '\')"><div class="form-grid">' +
    '<div class="full sec-title">' + t('secPersonal') + '</div>' +
    '<input type="hidden" id="fStAdmReq" value="' + esc(reqId) + '">' +
    (pf ? '<div class="full"><p class="muted">' + t('admReqPrefilled') + '</p></div>' : '') +
    '<div><label>' + t('fStudentName') + ' *</label><input id="fStName" required value="' + esc(s ? s.name : (pf ? pf.name : '')) + '" placeholder="e.g. Aarav Kumar"></div>' +
    '<div><label>' + t('fDob') + '</label><input id="fStDob" type="date" value="' + esc(s ? (s.dob || '') : (pf ? (pf.dob || '') : '')) + '"></div>' +
    '<div><label>' + t('fGender') + '</label><select id="fStGender">' + genOpts + '</select></div>' +
    '<div><label>' + t('fBlood') + '</label><select id="fStBlood">' + bloodOpts + '</select></div>' +
    '<div><label>' + t('fCategory') + '</label><select id="fStCategory">' + catOpts + '</select></div>' +
    '<div><label>' + t('fPin') + '</label><input id="fStPin" inputmode="numeric" value="' + esc(s ? (s.pin || '') : '') + '" placeholder="800001"></div>' +
    '<div class="full"><label>' + t('fAddress') + '</label><input id="fStAddress" value="' + esc(s ? (s.address || '') : '') + '" placeholder="House no., street, area"></div>' +
    '<div><label>' + t('fState') + '</label><input id="fStState" value="' + esc(s ? (s.state || '') : '') + '" placeholder="Bihar"></div>' +
    '<div><label>' + t('fDistrict') + '</label><input id="fStDistrict" value="' + esc(s ? (s.district || '') : '') + '" placeholder="Gopalganj"></div>' +
    '<div class="full"><label>' + t('photoLabel') + '</label><div class="photo-row"><span id="fStPhotoPrev">' + photoPrevHTML(s ? s.photo : null, s ? s.name : '') + '</span>' +
    '<input type="file" id="fStPhoto" accept="image/*" onchange="onStudentPhoto(this)">' +
    '<button type="button" class="btn ghost sm" onclick="clearStudentPhoto()">' + t('removePhoto') + '</button></div>' +
    '<p class="muted">' + t('photoHint') + '</p></div>' +
    '<div class="full sec-title">' + t('secAcademic') + '</div>' +
    '<div><label>' + t('fAdmNo') + '</label><input value="' + esc(admNo) + '" disabled><p class="muted">' + t('admNoAuto') + '</p></div>' +
    '<div><label>' + t('fAdmDate') + '</label><input id="fStAdmDate" type="date" value="' + esc(admDate) + '"></div>' +
    '<div><label>' + t('fSession') + '</label><select id="fStSession">' + sessOpts + '</select></div>' +
    '<div><label>' + t('fClass') + ' *</label><select id="fStCls" onchange="suggestRoll()">' + clsOpts + '</select></div>' +
    '<div><label>' + t('fSection') + ' *</label><select id="fStSec" onchange="suggestRoll()">' + secOpts + '</select></div>' +
    '<div><label>' + t('fRoll') + '</label><input id="fStRoll" type="number" min="1" value="' + rollVal + '" required></div>' +
    '<div><label>' + t('fPrevSchool') + '</label><input id="fStPrevSchool" value="' + esc(s ? (s.previousSchool || '') : (pf ? (pf.previousSchool || '') : '')) + '"></div>' +
    '<div><label>' + t('fPrevClass') + '</label><input id="fStPrevClass" value="' + esc(s ? (s.previousClass || '') : '') + '"></div>' +
    '<div class="full sec-title">' + t('secParent') + '</div>' +
    '<div><label>' + t('fFather') + '</label><input id="fStFather" value="' + esc(s ? (s.fatherName || '') : '') + '" placeholder="Mr. Sharma"></div>' +
    '<div><label>' + t('fMother') + '</label><input id="fStMother" value="' + esc(s ? (s.motherName || '') : '') + '" placeholder="Mrs. Sharma"></div>' +
    '<div><label>' + t('fGuardian') + '</label><input id="fStG" value="' + esc(s ? s.guardian : (pf ? pf.guardianName : '')) + '" placeholder="Mr. Sharma"></div>' +
    '<div><label>' + t('fPhone') + ' *</label><input id="fStPh" value="' + esc(s ? s.phone : (pf ? pf.phone : '')) + '" placeholder="98XXXXXXXX"></div>' +
    '<div><label>' + t('fPhone2') + '</label><input id="fStPh2" value="' + esc(s ? (s.mobile2 || '') : '') + '" placeholder="98XXXXXXXX"></div>' +
    '<div><label>' + t('fParentEmail') + '</label><input id="fStParentEmail" type="email" value="' + esc(s ? (s.parentEmail || '') : '') + '" placeholder="parent@email.com"></div>' +
    '<div><label>' + t('stuPinField') + '</label><input id="fStPinLogin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" value="" placeholder="' + t('stuPinPh') + '"></div>' +
    '<div><label>' + t('fOccupation') + '</label><input id="fStOccupation" value="' + esc(s ? (s.occupation || '') : '') + '" placeholder="e.g. Farmer"></div>' +
    '<div class="full sec-title">' + t('secDocs') + '</div>' +
    '<div><label class="check"><input type="checkbox" id="fStBirthCert" ' + (d.birthCert ? 'checked' : '') + '> ' + t('fBirthCert') + '</label></div>' +
    '<div><label class="check"><input type="checkbox" id="fStTc" ' + (d.tc ? 'checked' : '') + '> ' + t('fTc') + '</label></div>' +
    '<div><label>' + t('fTcNo') + '</label><input id="fStTcNo" value="' + esc(d.tcNumber || '') + '"></div>' +
    '<div><label>' + t('fAadhaar') + '</label><input id="fStAadhaar" inputmode="numeric" value="' + esc(s ? (s.aadhaar || '') : '') + '" placeholder="12-digit (optional)"><p class="muted">' + t('aadhaarHint') + '</p></div>' +
    '<div class="full"><label>' + t('fDocsOther') + '</label><input id="fStDocsOther" value="' + esc(d.other || '') + '"></div>' +
    '<div class="full"><p class="muted">' + t('docsNote') + '</p></div>' +
    '</div><div class="actions flex-wrap">' +
    (s ? '<button type="button" class="btn danger" onclick="cancelAdmission(\'' + s.id + '\')">' + t('cancelAdm') + '</button>' : '') +
    '<button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button>' +
    '<button type="button" class="btn ghost" onclick="return saveStudent(event,\'' + (id || '') + '\',\'draft\')">' + t('saveDraft') + '</button>' +
    '<button type="button" class="btn ghost" onclick="return saveStudent(event,\'' + (id || '') + '\',\'another\')">' + t('saveAddAnother') + '</button>' +
    '<button class="btn" type="submit">' + t('saveStudentBtn') + '</button></div></form>', true);
  startPhotoWatch(); // v83: catch a file chosen without a change event
}
function saveStudent(e, id, mode) {
  if (state.role !== 'school') { toast(t('tNotAllowed')); return false; }
  e.preventDefault();
  mode = mode || 'active';
  var errEl = $('fStErr');
  var fval = function (fid) { var el = $(fid); return el ? (el.value || '') : ''; };
  var name = fval('fStName').trim();
  var clsRaw = fval('fStCls');
  var secRaw = fval('fStSec');
  var cls = clsRaw.indexOf('-') !== -1 ? clsRaw : (clsRaw + '-' + (secRaw || 'A'));
  var phone = fval('fStPh').trim();
  if (!name || !phone || !clsRaw) return failInto(errEl, t('tReqFields'), true);
  if (digitsOnly(phone).length !== 10) return failInto(errEl, t('tInvalidMobile'), true);
  var pin = fval('fStPin').trim();
  if (pin && !/^\d{6}$/.test(pin)) return failInto(errEl, t('tInvalidPin'), true);
  var pinLogin = digitsOnly(fval('fStPinLogin'));
  if (pinLogin && (pinLogin.length < 4 || pinLogin.length > 6)) return failInto(errEl, t('tPinLen'), true);
  var aadhaar = digitsOnly(fval('fStAadhaar'));
  // v36: a fresh 12-digit number is accepted but only its last 4 are
  // stored; a 4-digit value (the stored last 4, shown on edit) saves
  // as-is. The full number is never persisted anywhere.
  if (aadhaar && aadhaar.length !== 12 && aadhaar.length !== 4) return failInto(errEl, t('tInvalidAadhaar'), true);
  var admDateVal = fval('fStAdmDate');
  var dob = fval('fStDob');
  var data = { name: name, cls: cls, roll: parseInt(fval('fStRoll'), 10) || 1,
    guardian: fval('fStG').trim() || '—', phone: phone,
    dob: dob, gender: fval('fStGender'), bloodGroup: fval('fStBlood'),
    category: fval('fStCategory'), address: fval('fStAddress').trim(),
    state: fval('fStState').trim(), district: fval('fStDistrict').trim(), pin: pin,
    session: fval('fStSession') || db.profile.session,
    admissionDate: admDateVal || todayIST(),
    previousSchool: fval('fStPrevSchool').trim(),
    previousClass: fval('fStPrevClass').trim(),
    fatherName: fval('fStFather').trim(),
    motherName: fval('fStMother').trim(),
    mobile2: fval('fStPh2').trim(),
    parentEmail: fval('fStParentEmail').trim(),
    occupation: fval('fStOccupation').trim(),
    aadhaar: aadhaarLast4(aadhaar),
    documents: { birthCert: $('fStBirthCert') ? !!$('fStBirthCert').checked : false,
      tc: $('fStTc') ? !!$('fStTc').checked : false,
      tcNumber: fval('fStTcNo').trim(),
      other: fval('fStDocsOther').trim() } };
  // Edit with a blank date field keeps the stored date (never fabricate one on edit).
  if (id && !admDateVal) { var ex0 = db.students.find(function (x) { return x.id === id; }); if (ex0) data.admissionDate = ex0.admissionDate || ''; }
  var dup = findDupStudent(data, id || null);
  if (dup) return failInto(errEl, t('tDupFound') + dup.name + ' (' + (dup.admissionNo || dup.enr || '') + ' • ' + dup.cls + ')', true);
  // v152 (Bug A): never save while a picked photo is still
  // compressing — the save would silently drop it. If the change
  // event never fired, start compression now; if it finishes
  // synchronously (already resolved), fall through and save
  // normally — only an in-flight compression defers the save.
  var photoIn152 = $('fStPhoto');
  if (photoIn152 && photoIn152.files && photoIn152.files[0]) {
    if (!photoCompressing && pendingPhoto === null) onStudentPhoto(photoIn152);
    if (photoCompressing > 0) {
      photoSavePending = { id: id, mode: mode };
      toast(t('tPhotoProcessing'));
      return false;
    }
  }
  function finishSave() {
    pendingPhoto = null;
    stopPhotoWatch();
    saveDB(db); closeModal();
    if (mode === 'another') { renderApp(); studentForm(''); }
    else renderApp();
  }
  if (id) {
    var s = db.students.find(function (x) { return x.id === id; });
    if (!s) return false;
    Object.assign(s, data);
    // v54 (A1/A2): the form never shows the current PIN; a BLANK field
    // keeps the existing PIN hash (it used to reset it to the phone's
    // last 4 digits). To remove a PIN, use the profile's Clear PIN
    // button. A custom PIN is never silently overwritten by a phone
    // change.
    if (pinLogin) { s.parentPinHash = hashPin(pinLogin); delete s.parentPin; }
    s.status = mode === 'draft' ? 'Draft' : 'Active';
    if (pendingPhoto !== null) {
      if (pendingPhoto) { s.photo = pendingPhoto; sbUploadStudentPhotoBg(s.id, pendingPhoto); }
      else { delete s.photo; delete s.photoUrl; }
    }
    logAudit('Student updated', s.name + ' • ' + (s.admissionNo || '') + ' • ' + s.cls);
    toast(t('tStudentUpdated'));
    finishSave();
    return false;
  }
  var nid = uniqueId('stu');
  // v54 (A1/A2): a blank PIN field no longer defaults to the phone's
  // last 4 digits (guessable). The admin types a PIN, or a random
  // 4-digit PIN is generated — its value is NEVER shown (not in the
  // toast, not on the profile), so if the PIN must be shared with the
  // student, the admin types it explicitly instead.
  var newPin = pinLogin || randomPin();
  function createWith(admNo, enr, numPending) {
    var newStu = Object.assign({ id: nid, att: 100, result: 0, fee: 'Pending', enr: enr, admissionNo: admNo, status: mode === 'draft' ? 'Draft' : 'Active', parentPinHash: hashPin(newPin) }, data);
    if (numPending) newStu.numPending = true;
    if (pendingPhoto) { newStu.photo = pendingPhoto; sbUploadStudentPhotoBg(nid, pendingPhoto); }
    db.students.push(newStu);
    var reqId = fval('fStAdmReq');
    if (reqId) {
      var rq = (db.admissionRequests || []).find(function (x) { return x.id === reqId; });
      if (rq && rq.status === 'Pending') {
        rq.status = 'Approved'; rq.studentId = nid;
        logAudit('Admission request approved', rq.name + ' • ' + (admNo || 'pending') + ' • ' + cls);
      }
    }
    logAudit(mode === 'draft' ? 'Admission saved as draft' : 'Admission created', name + ' • ' + (admNo || 'pending') + ' • ' + cls);
    if (numPending) toast(t('sbNumPending'));
    else toast(mode === 'draft' ? t('tDraftSaved') : t('tAdmCreated') + admNo);
    finishSave();
  }
  // v33: for a server account the number comes from the server, never
  // from the local counter — a locally guessed number is exactly what
  // collided on 9 Nov 2026. Offline the student is saved WITHOUT a
  // number (numPending) and minted on the next sync. Local-only
  // accounts mint locally, exactly as before.
  var act33 = sbSyncActive();
  if (act33 && sbIsOnline()) {
    sbMintNewStudentNumbers(act33).then(function (nums) { createWith(nums.admissionNo, nums.enr, false); })
      .catch(function () { createWith('', '', true); });
    return false;
  }
  if (act33) { createWith('', '', true); return false; }
  createWith(nextAdmNo(), nextEnr(), false);
  return false;
}
function stuActions(id) {
  if (state.role !== 'school') { toast(t('tNotAllowed')); return; } // v84: teachers are read-only — the Actions button is hidden for them; this is the backstop
  var s = db.students.find(function (x) { return x.id === id; });
  if (!s) return;
  var stt = s.status || 'Active';
  var toggleBtn = stt === 'Active'
    ? '<button class="btn ghost" onclick="closeModal();deactivateStudent(\'' + s.id + '\')">' + t('actDeactivate') + '</button>'
    : (stt === 'Inactive'
      ? '<button class="btn ghost" onclick="closeModal();deactivateStudent(\'' + s.id + '\')">' + t('actActivate') + '</button>' : '');
  openModal('<h3>' + esc(s.name) + ' • ' + esc(s.cls) + '</h3><div class="menu-list">' +
    '<button class="btn ghost" onclick="closeModal();openStudentProfile(\'' + s.id + '\')">' + t('actView') + '</button>' +
    '<button class="btn ghost" onclick="closeModal();studentForm(\'' + s.id + '\')">' + t('actEdit') + '</button>' +
    '<button class="btn ghost" onclick="closeModal();viewStudentAttendance(\'' + s.id + '\')">' + t('actAtt') + '</button>' +
    '<button class="btn ghost" onclick="closeModal();viewStudentFees(\'' + s.id + '\')">' + t('actFees') + '</button>' +
    '<button class="btn ghost" onclick="closeModal();viewStudentResults(\'' + s.id + '\')">' + t('actResults') + '</button>' +
    '<button class="btn ghost" onclick="closeModal();printIdCard(\'' + s.id + '\')">🪪 ' + t('actIdCard') + '</button>' +
    '<button class="btn ghost" onclick="closeModal();downloadStudentCSV(\'' + s.id + '\')">' + t('actDownload') + '</button>' +
    '<button class="btn ghost" onclick="closeModal();transferStudent(\'' + s.id + '\')">' + t('actTransfer') + '</button>' +
    ((stt === 'Active' || stt === 'Inactive') ? '<button class="btn ghost" onclick="closeModal();promoteSingle(\'' + s.id + '\')">⬆️ ' + t('promoSingle') + '</button>' : '') +
    toggleBtn +
    '<button class="btn danger" onclick="closeModal();deleteStudent(\'' + s.id + '\')">' + t('deleteBtn') + '</button>' +
    '</div>');
}
function viewStudentAttendance(id) {
  if (state.role === 'student' || !canViewStudent(id)) { toast(t('tNotAllowed')); return; }
  var s = db.students.find(function (x) { return x.id === id; });
  if (!s) return;
  state.attCls = s.cls;
  go('attendance');
}
function viewStudentFees(id) {
  if (state.role !== 'school' || !canViewStudent(id)) { toast(t('tNotAllowed')); return; }
  state.view = 'fees'; state.feeStudent = id;
  persistSession();
  histPush({ view: 'fees', sub: 'profile:' + id });
  renderApp();
}
function viewStudentResults(id) {
  if (state.role === 'student' || !canViewStudent(id)) { toast(t('tNotAllowed')); return; }
  var s = db.students.find(function (x) { return x.id === id; });
  if (!s) return;
  var ex = db.exams.find(function (e) { return e.cls === s.cls && isActiveExam(e); });
  if (ex) state.examId = ex.id;
  go('exams');
}
function transferStudent(id) {
  if (state.role !== 'school') { toast(t('tNotAllowed')); return; }
  var s = db.students.find(function (x) { return x.id === id; });
  if (!s) return;
  var clsOpts = schoolClasses().map(function (c) { return '<option ' + (c === s.cls ? 'selected' : '') + '>' + c + '</option>'; }).join('');
  openModal('<h3>' + t('transferTitle') + ' — ' + esc(s.name) + '</h3><form onsubmit="return doTransfer(event,\'' + s.id + '\')"><div class="form-grid">' +
    '<div class="full"><label>' + t('transferTo') + '</label><select id="fTrCls" onchange="suggestTransferRoll()">' + clsOpts + '</select></div>' +
    '<div><label>' + t('fRoll') + '</label><input id="fTrRoll" type="number" min="1" value="' + nextRoll(s.cls) + '"></div>' +
    '</div><div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + t('cancel') + '</button><button class="btn" type="submit">' + t('transferTitle') + '</button></div></form>');
}
function suggestTransferRoll() {
  var cls = $('fTrCls') ? $('fTrCls').value : '';
  if (cls && $('fTrRoll')) $('fTrRoll').value = nextRoll(cls);
}
function doTransfer(e, id) {
  e.preventDefault();
  var s = db.students.find(function (x) { return x.id === id; });
  if (!s) return false;
  var toCls = $('fTrCls') ? $('fTrCls').value : '';
  if (!toCls) { toast(t('tPickClass')); return false; }
  var fromCls = s.cls;
  s.cls = toCls;
  s.roll = parseInt($('fTrRoll') ? $('fTrRoll').value : '', 10) || nextRoll(toCls);
  // NOTE: fee records keep their historical cls (the fee belonged to the old
  // class); only the student's cls changes. The v9 migration's one-time
  // fee-cls alignment is flag-guarded so it never rewrites these either.
  logAudit('Student transferred', s.name + ' • ' + (s.admissionNo || '') + ' • ' + fromCls + ' → ' + toCls);
  saveDB(db); closeModal(); renderApp();
  toast(t('tTransferred'));
  return false;
}

/* [v175] Extracted to js/modules/students-ops.js */
/* [v175] Extracted to js/modules/fees-ui.js */
/* [v175] Extracted to js/modules/people-ui.js */
/* [v175] Extracted to js/modules/academics-ui.js */
/* ================= Full backup & restore (v37, audit item 13) =================
   Export: the whole school DB as one JSON file. Restore: replaces the
   LOCAL db with the backup's contents — never merges, never duplicates.
   Behaviour, stated exactly:
   - Export is school-admin only and downloads
     school-saathi-backup-<date>.json with {app, kind, version,
     exportedAt, school, db}.
   - Restore validates first; a bad file is refused with an error and
     the current data is untouched.
   - Before the confirm, a safety backup of the CURRENT data is
     downloaded automatically, so a mistaken restore can be undone by
     restoring that file.
   - On confirm, the local db is replaced wholesale (deep copy), the
     outbox + sync snapshot are cleared for server-linked schools, and
     saveDB triggers the normal sync path: the next cycle's
     upload-missing pass uploads restored rows the server lacks, and
     the merge pull may bring back server rows the backup did not
     contain. A restore is a LOCAL operation — it never wipes the
     server (there is no server restore). */
var lastFullBackup = null; // last exported backup object (in-memory only; the harness reads it to prove the export happened)
function buildFullBackup() {
  return { app: 'school-saathi', kind: 'full-backup', version: APP_VERSION, exportedAt: new Date().toISOString(), school: (db.profile && db.profile.name) || '', db: JSON.parse(JSON.stringify(db)) };
}
function downloadJSON(filename, obj) {
  var blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function exportFullBackup() {
  if (state.role !== 'school') { toast(t('tNotAllowed')); return false; }
  var b = buildFullBackup();
  lastFullBackup = b;
  downloadJSON('school-saathi-backup-' + todayIST() + '.json', b);
  toast('✓ ' + t('tBackupExported'));
  return true;
}
function validateFullBackup(obj) {
  // Pure check — returns '' when valid, else the error key to toast.
  if (!obj || typeof obj !== 'object') return 'tBackupBadFile';
  if (obj.app !== 'school-saathi' || obj.kind !== 'full-backup') return 'tBackupBadFile';
  var d = obj.db;
  if (!d || typeof d !== 'object' || d.v !== 2) return 'tBackupBadFile';
  var arrs = ['students', 'teachers', 'feeRecords', 'exams', 'marks', 'homework', 'notices', 'receipts', 'auditLog', 'activities'];
  for (var i = 0; i < arrs.length; i++) if (!Array.isArray(d[arrs[i]])) return 'tBackupBadFile';
  if (!d.attendance || typeof d.attendance !== 'object' || Array.isArray(d.attendance)) return 'tBackupBadFile';
  if (!d.profile || typeof d.profile !== 'object') return 'tBackupBadFile';
  if (!Array.isArray(d.feeStructure)) return 'tBackupBadFile';
  return '';
}
function restoreFullBackup(obj) {
  // UI-free core: validates, then replaces the local db wholesale.
  // Returns {ok:true, counts} or {ok:false, error}. Never throws.
  var err = validateFullBackup(obj);
  if (err) return { ok: false, error: err };
  var d = JSON.parse(JSON.stringify(obj.db));
  // Run the same migrations loadDB runs, so a backup from an older
  // build still lands in the current shape (a v37 backup is a no-op).
  d = migrateV119(migrateTimetable(migrateV100(migrateV54(migrateV55(migrateV16(migrateV15(migrateV13(migrateV12(migrateStudentsV9(migrateFeesV7(migrateAttendance(d))))))))))));
  var counts = { students: d.students.length, teachers: d.teachers.length, feeRecords: d.feeRecords.length, exams: d.exams.length, marks: d.marks.length, homework: d.homework.length, notices: d.notices.length, receipts: d.receipts.length };
  db = d;
  // Server-linked schools: drop the stale outbox + snapshot so the next
  // cycle re-syncs the restored db from scratch (upload-missing uploads
  // restored rows the server lacks; the merge pull may bring back server
  // rows the backup did not contain — see the header comment).
  if (state.user && state.user.sbUid) {
    try { sbOutboxClear(state.user.sbUid); } catch (e) {}
    try { sbSnapClear(state.user.sbUid); } catch (e) {}
  }
  sbSyncResetMemory();
  logAudit('Backup restored', counts.students + ' students • ' + counts.teachers + ' teachers • ' + counts.exams + ' exams • ' + counts.feeRecords + ' fee records');
  saveDB(db);
  sbStorageWarnClear('corrupt'); // B17: a successful restore resolves the corrupt-data warning
  return { ok: true, counts: counts };
}
function requestRestore(parsed) {
  // File → validate → safety backup of current data → confirm → restore.
  if (state.role !== 'school') { toast(t('tNotAllowed')); return false; }
  var err = validateFullBackup(parsed);
  if (err) { toast(t(err)); return false; }
  exportFullBackup(); // safety copy of the CURRENT data first
  confirmModal(t('backupRestoreConfirm'), function () {
    var r = restoreFullBackup(parsed);
    if (!r.ok) { toast(t(r.error)); return; }
    renderApp();
    toast('✓ ' + t('tBackupRestored'));
  });
  return true;
}
function onBackupFileChosen(input) {
  // Browser-only file reading (FileReader) — the parse/validate/restore
  // core above is UI-free and harness-covered.
  var f = input && input.files && input.files[0];
  if (!f) return;
  try { input.disabled = true; } catch (e0) {} // L-18: no double-pick while the file reads
  var reader = new FileReader();
  reader.onload = function () {
    var parsed = null;
    try { parsed = JSON.parse(reader.result); } catch (e) { parsed = null; }
    if (!parsed) { toast(t('tBackupBadFile')); }
    else requestRestore(parsed);
    try { input.value = ''; input.disabled = false; } catch (e2) {}
  };
  reader.onerror = function () { toast(t('tBackupBadFile')); try { input.value = ''; input.disabled = false; } catch (e3) {} };
  reader.readAsText(f);
}
function settingsPage() {
  // v152 (logo-save fix): do NOT reset pendingLogo here — this page is
  // re-rendered by the 30 s photo re-mint tick (sbSyncAutoTick ->
  // sbPhotoReMintTick -> renderApp), and the reset silently dropped a logo
  // picked but not yet saved (Save still toasted "Settings saved"). The
  // pending logo is cleared by saveSettings after it is applied, by
  // clearSchoolLogo, and by renderApp when leaving Settings.
  var p = db.profile;
  // v152: a picked-but-unsaved logo survives re-renders — show it in the
  // preview (pendingLogo '' = remove intent, show the placeholder).
  var logoPrev = pendingLogo !== null
    ? (pendingLogo ? '<img class="photo-prev" src="' + esc(pendingLogo) + '" alt="">' : '<span class="photo-prev">🎓</span>')
    : (p.logo ? '<img class="photo-prev" src="' + esc(p.logo) + '" alt="">' : '<span class="photo-prev">🎓</span>');
  var schoolCodeBox = p.schoolCode
    ? '<div class="notice mb-12"><div class="head-row"><div><b>' + t('schoolCodeLbl') + ': <code style="font-size:16px;letter-spacing:1px">' + esc(p.schoolCode) + '</code></b><span>' + t('schoolCodeHint') + '</span></div><div class="toolbar"><button type="button" class="btn ghost sm" onclick="copySchoolCode()">' + t('copyCodeBtn') + '</button><button type="button" class="btn ghost sm" onclick="copySchoolLoginLink()">' + t('copyLinkBtn') + '</button></div></div></div>'
    : '';
  return '<div class="page-head"><div><h2>' + t('settings') + '</h2><p>' + t('subSettingsS') + '</p></div></div>' +
  '<div class="card maxw-680"><h3>' + esc(p.name) + '</h3><p class="card-sub">' + t('settingsSub') + '</p>' + schoolCodeBox +
  '<form onsubmit="return saveSettings(event)"><div class="form-grid">' +
  '<div><label>' + t('fSchoolName') + '</label><input id="fPfName" value="' + esc(p.name) + '"></div>' +
  '<div><label>' + t('fCity') + '</label><input id="fPfCity" value="' + esc(p.city) + '"></div>' +
  '<div><label>' + t('fPrincipal') + '</label><input id="fPfPr" value="' + esc(p.principal) + '"></div>' +
  '<div><label>' + t('fPhone') + '</label><input id="fPfPh" value="' + esc(p.phone) + '"></div>' +
  '<div><label>' + t('fEmail') + '</label><input id="fPfEm" value="' + esc(p.email) + '"></div>' +
  '<div><label>' + t('fSession') + '</label><select id="fPfSe">' + sessionSelectOpts(p.session) + '</select></div>' +
  '<div class="full"><label>' + t('fAddress') + '</label><input id="fPfAd" value="' + esc(p.address) + '"></div>' +
  '<div class="full"><label for="fPfLogo">' + t('logoLabel') + '</label><div class="photo-row"><span id="fPfLogoPrev">' + logoPrev + '</span>' +
  '<input type="file" id="fPfLogo" aria-label="' + esc(t('logoLabel')) + '" accept="image/*" onchange="onSchoolLogo(this)">' +
  '<button type="button" class="btn ghost sm" onclick="clearSchoolLogo()">' + t('removeLogo') + '</button></div>' +
  '<p class="muted">' + t('logoHint') + '</p></div>' +
  '</div><div class="actions toolbar-start"><button class="btn" type="submit">' + t('saveSettingsBtn') + '</button></div></form></div>' +
  '<div class="card maxw-680 mt-16"><h3>' + t('sbTitle') + '</h3><p class="card-sub" id="sbStatusLine">' + sbStatusText() + '</p><div id="sbSyncDetails">' + sbSyncDetailsHtml() + '</div><div id="sbSyncConflicts">' + sbSyncConflictsHtml() + '</div><div class="actions toolbar-start"><button type="button" class="btn" onclick="sbRetryMigration(this)">' + t('sbBackupNow') + '</button><button type="button" class="btn ghost" onclick="sbRetryDownload(this)">' + t('sbDownloadNow') + '</button>' + (state.user && state.user.role === 'school' && !state.user.sbUid ? '<button type="button" class="btn ghost" onclick="openLinkServerModal()">' + t('sbLinkServer') + '</button>' : '') + (sbSessionExpired ? '<button type="button" class="btn ghost" onclick="logout()">' + t('authLogin') + '</button>' : '') + '</div></div>' +
  '<div class="card maxw-680 mt-16"><h3>' + t('fullBackup') + '</h3><p class="card-sub">' + t('fullBackupSub') + '</p><div class="actions toolbar-start"><button type="button" class="btn" onclick="exportFullBackup()">' + t('backupExport') + '</button><label class="btn ghost pointer">' + t('backupImport') + '<input type="file" accept="application/json,.json" class="hidden" onchange="onBackupFileChosen(this)"></label></div></div>' +
  (typeof sbDisplayPrefsCard === 'function' ? sbDisplayPrefsCard() : '') +
  '<div class="card maxw-680 mt-16"><h3>' + t('raiseSupport') + '</h3><p class="card-sub">' + t('contactSub') + '</p><div class="actions toolbar-start"><button type="button" class="btn" onclick="openSupportForm()">' + t('raiseSupport') + '</button></div></div>' +
  '<div class="card maxw-680 mt-16"><h3>' + t('legalTitle') + '</h3><p class="card-sub"><a href="privacy-policy.html" target="_blank" rel="noopener">' + t('privacyPolicy') + '</a> · <a href="terms-of-service.html" target="_blank" rel="noopener">' + t('termsOfService') + '</a></p></div>' +
  // live issue 14: destructive actions live in their own Danger Zone card
  // at the bottom of Settings — never near Save Profile.
  '<div class="card maxw-680 mt-16 danger-zone"><h3>' + t('dangerZone') + '</h3><p class="card-sub">' + t('dangerZoneSub') + '</p><div class="actions toolbar-start">' +
  '<button type="button" class="btn danger" onclick="resetAllData()">' + t('resetAllData') + '</button>' +
  '<button type="button" class="btn danger" onclick="removeSchoolData()">' + t('removeDeviceData') + '</button>' +
  '<button type="button" class="btn danger" onclick="deleteAccount()">' + t('delAccount') + '</button></div></div>';
}
function saveSettings(e) {
  e.preventDefault();
  if (state.role !== 'school') { toast(t('tNotAllowed')); return false; }
  // v152 (Bug A): never save while a picked logo is still
  // compressing — the save would silently drop it. If the change
  // event never fired, start compression now; if it finishes
  // synchronously (already resolved), fall through and save
  // normally — only an in-flight compression defers the save.
  var logoIn152 = $('fPfLogo');
  if (logoIn152 && logoIn152.files && logoIn152.files[0]) {
    if (!logoCompressing && pendingLogo === null) onSchoolLogo(logoIn152);
    if (logoCompressing > 0) {
      logoSavePending = true;
      toast(t('tLogoProcessing'));
      return false;
    }
  }
  var p = db.profile;
  // v129 (Module 16): settings changes are significant admin actions — audit
  // them with the old → new values, so a renamed school or a changed session
  // is visible in the Activity Log. A save with no changes logs nothing.
  var oldName = p.name, oldCity = p.city, oldPr = p.principal, oldSession = p.session, oldLogo = !!p.logo;
  p.name = $('fPfName').value.trim(); p.city = $('fPfCity').value.trim();
  p.principal = $('fPfPr').value.trim(); p.phone = $('fPfPh').value.trim(); p.email = $('fPfEm').value.trim();
  p.session = $('fPfSe').value; p.address = $('fPfAd').value.trim();
  if (pendingLogo !== null) {
    if (pendingLogo) { p.logo = pendingLogo; delete p.logoUrl; sbUploadSchoolLogoBg(pendingLogo); }
    else { delete p.logo; delete p.logoUrl; }
    pendingLogo = null;
  }
  var changes = [];
  if (p.name !== oldName) changes.push('Name: ' + (oldName || '—') + ' → ' + (p.name || '—'));
  if (p.city !== oldCity) changes.push('City: ' + (oldCity || '—') + ' → ' + (p.city || '—'));
  if (p.principal !== oldPr) changes.push('Principal: ' + (oldPr || '—') + ' → ' + (p.principal || '—'));
  if (p.session !== oldSession) changes.push('Session: ' + (oldSession || '—') + ' → ' + (p.session || '—'));
  if (!!p.logo !== oldLogo) changes.push(oldLogo ? 'Logo removed' : 'Logo updated');
  if (changes.length) logAudit('Settings updated', changes.join(' • '));
  saveDB(db); renderApp();
  toast('✓ ' + t('tSettingsSaved'));
  return false;
}
/* [v175] Extracted to js/modules/people-ui.js */
/* ================= init ================= */
/* ================= App-update check (v61) =================
   Why: a stale service worker can keep serving the OLD app shell on
   the plain URL even after a new build is live (v36 was reached only
   via a brand-new query URL after ?v=36, reloads, fresh tabs and
   closing all tabs). The SW is network-first for navigations, but the
   OLD worker is the one answering until the browser installs the new
   one — so the app checks for a newer build itself.
   Mechanism:
   - version.json ({"version": 61}) is fetched with a cache-busting
     query and cache:'no-store', so even a cache-first old worker
     misses its cache and the request reaches the network.
   - If the live version is newer: ask the SW registration to update,
     then reload once the new worker takes control (controllerchange)
     or after a 2.5s fallback so a stalled update never leaves the user
     on the old build. A localStorage guard (one reload per target
     version) prevents any reload loop.
   - Offline: the fetch fails and nothing happens — the device keeps
     opening the last cached version, which is the point of the SW.
   Limits: the reload can still land on the old shell once if the new
   worker has not activated by the fallback (the browser's own SW
   update check on that navigation installs it, so the NEXT plain load
   is the new build). The check runs on boot and when the device comes
   back online; it never runs more than once per boot. */
var SW_UPDATE_KEY = 'schoolSaathiUpdateReload';
function checkAppUpdate() {
  // Returns a Promise<{checked, newer, reloaded, version?, reason?}>.
  // Never throws, never blocks the boot — a failed check is silent.
  if (typeof fetch !== 'function') return Promise.resolve({ checked: false, newer: false, reloaded: false, reason: 'no-fetch' });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve({ checked: false, newer: false, reloaded: false, reason: 'offline' });
  var url = 'version.json?__v=' + Date.now();
  var timeout = new Promise(function (_, rej) { setTimeout(function () { rej(new Error('timeout')); }, 5000); });
  return Promise.race([fetch(url, { cache: 'no-store' }), timeout]).then(function (res) {
    if (!res || !res.ok) return { checked: false, newer: false, reloaded: false, reason: 'http' };
    return res.json().catch(function () { return null; }).then(function (data) {
      if (!data || typeof data.version !== 'number') return { checked: true, newer: false, reloaded: false, reason: 'bad-marker' };
      if (data.version <= APP_VERSION) return { checked: true, newer: false, reloaded: false, version: data.version };
      var reloadedFor = null;
      try { reloadedFor = localStorage.getItem(SW_UPDATE_KEY); } catch (e) {}
      if (reloadedFor === String(data.version)) return { checked: true, newer: true, reloaded: false, version: data.version, reason: 'already-reloaded' };
      try { localStorage.setItem(SW_UPDATE_KEY, String(data.version)); } catch (e) {}
      var did = triggerSwUpdateReload();
      return { checked: true, newer: true, reloaded: did, version: data.version };
    });
  }).catch(function () { return { checked: false, newer: false, reloaded: false, reason: 'offline' }; });
}
function triggerSwUpdateReload() {
  // Ask the SW to update, then reload once the new worker takes
  // control (or after a short fallback). Returns true when a reload
  // was actually attempted (location.reload exists), false otherwise
  // (e.g. the harness vm, where location has no reload).
  var canReload = (typeof location !== 'undefined' && typeof location.reload === 'function');
  var reloaded = false;
  function doReload() {
    if (reloaded) return; reloaded = true;
    try { if (canReload) location.reload(); } catch (e) {}
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration().then(function (reg) {
        if (reg && reg.update) reg.update().catch(function () {});
      }).catch(function () {});
      if (navigator.serviceWorker.addEventListener) navigator.serviceWorker.addEventListener('controllerchange', doReload);
      setTimeout(doReload, 2500); // fallback: reload even if the new worker never signals
      return canReload;
    }
  } catch (e) {}
  doReload();
  return canReload;
}

/* ================= Global error handler (M-31) =================
   Before this, an uncaught error left a silent blank/broken screen.
   Now the user sees a plain-language message with a Reload button;
   the error still reaches the console (nothing is swallowed). The
   overlay is shown once per page load; the handler itself never
   throws. Resource-load failures (no message/error on the event) do
   NOT trigger the overlay — only real JS errors do. Unhandled promise
   rejections get a toast instead of the full overlay, so a failed
   background task never blanks the screen. */
var fatalErrorShown = false;
function showFatalError(msg) {
  try {
    if (fatalErrorShown || !document.body) return;
    fatalErrorShown = true;
    var box = document.getElementById('fatalError');
    if (!box) {
      box = document.createElement('div');
      box.id = 'fatalError';
      box.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#0A1E4B;color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;';
      box.innerHTML = '<div><h2 style="margin:0 0 8px">' + esc(typeof t === 'function' ? t('fatalTitle') : 'Something went wrong') + '</h2><p style="opacity:.85;margin:0 0 16px">' + esc(typeof t === 'function' ? t('fatalMsg') : 'School Saathi hit an unexpected error. Your data is saved on this device — please reload to continue.') + '</p><button style="background:#F5B731;color:#0A1E4B;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer" onclick="location.reload()">' + esc(typeof t === 'function' ? t('fatalReload') : 'Reload') + '</button></div>';
      document.body.appendChild(box);
    }
    if (msg) { try { console.error('[School Saathi] ' + msg); } catch (e2) {} }
  } catch (e) { /* never let the error screen itself throw */ }
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('error', function (e) {
    if (e && (e.message || e.error)) showFatalError(e.message || (e.error && e.error.message) || 'Unknown error');
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    var msg = (r && (r.message || String(r))) || 'Unhandled promise rejection';
    try { console.error('[School Saathi] ' + msg); } catch (e2) {}
    try { toast(msg); } catch (e3) { /* toast needs the DOM — skip if unavailable */ }
  });
}

document.addEventListener('DOMContentLoaded', function () {
  applyI18n();
  // Phase 1 (CR-1/H-1): restoreSession is async now — the online server
  // validation runs before the app view is shown. sbBoot waits for it
  // so the first sync cycle never starts on a rejected session.
  restoreSession().then(function (ok) {
    if (!ok) showLogin();
    sbBoot(); // password-reset links + stored server session / pending backup
  });
  // v37: check for a newer build (stale-SW flip) — fire-and-forget.
  try { checkAppUpdate().catch(function () {}); } catch (e) {}
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('popstate', onPopState); // Android back button
    // v32: reconnect + foreground — pull other devices' changes the
    // moment the app comes back (online, tab visible, window focused).
    // Fire-and-forget; a failed cycle retries on the next trigger.
    window.addEventListener('online', function () {
      if (state.user && state.user.role === 'school' && state.sb) sbSyncBackgroundTick(); // v53: skip when a cycle is in flight
      // v34 (P1-7/P1-8): queued support requests and admission
      // applications retry the moment the device is back online.
      try { sbFlushSupportQueue().catch(function () {}); } catch (e) {}
      try { sbFlushAdmReqQueue().catch(function () {}); } catch (e) {}
      // v37: re-check for a newer build when the device comes online.
      try { checkAppUpdate().catch(function () {}); } catch (e2) {}
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && state.user && state.user.role === 'school' && state.sb) sbSyncBackgroundTick(); // v53: skip when a cycle is in flight
    });
    window.addEventListener('focus', function () {
      if (state.user && state.user.role === 'school' && state.sb) sbSyncBackgroundTick(); // v53: skip when a cycle is in flight
    });
  }
  if ('serviceWorker' in navigator && window.location.protocol.indexOf('http') === 0) {
    try {
      navigator.serviceWorker.register('sw.js').then(function () { /* PWA ready */ }).catch(function () { /* offline mode still works without SW */ });
    } catch (e) { /* ignore — app works without SW */ }
  }
});


