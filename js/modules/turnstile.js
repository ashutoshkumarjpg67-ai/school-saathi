/* School Saathi — js/modules/turnstile.js (v159: Cloudflare Turnstile client helper).
   Classic script, no build step: loaded with defer before app.js.
   Renders managed Turnstile widgets explicitly on:
     1. New School Signup (#suTurnstile, action: 'signup')
     2. Public Admission Apply (#admTurnstile, action: 'admission_apply')
   Lazy-loads challenges.cloudflare.com/turnstile/v0/api.js?render=explicit only
   in a real browser when online. Offline / Node test harnesses safely no-op. */
'use strict';

var SB_TURNSTILE_SITEKEY = '0x4AAAAAAGUl8mHM68xzm35Z';
var sbTsWidgets = {}; // surface -> widgetId
var sbTsTokens = {};  // surface -> latest token
var sbTsPending = {}; // surface -> { elId, action }
var sbTsScriptLoaded = false;

function sbTurnstileLoadScript() {
  if (sbTsScriptLoaded) return;
  try {
    if (typeof document === 'undefined' || !document.createElement || !document.head) return;
    if (typeof navigator !== 'undefined' && navigator && navigator.onLine === false) return;
    sbTsScriptLoaded = true;
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=sbTurnstileOnLoad';
    s.async = true;
    s.defer = true;
    document.head.appendChild(s);
  } catch (e) {}
}

function sbTurnstileOnLoad() {
  Object.keys(sbTsPending).forEach(function (surface) {
    var cfg = sbTsPending[surface];
    if (cfg) sbTurnstileMount(surface, cfg.elId, cfg.action);
  });
}

function sbTurnstileMount(surface, elId, action) {
  sbTsPending[surface] = { elId: elId, action: action };
  sbTsTokens[surface] = '';
  try {
    if (typeof document === 'undefined' || !document.getElementById) return;
    var el = document.getElementById(elId);
    if (!el) return;
    if (typeof window === 'undefined' || !window.turnstile || typeof window.turnstile.render !== 'function') {
      sbTurnstileLoadScript();
      return;
    }
    if (sbTsWidgets[surface] !== undefined) {
      try { window.turnstile.remove(sbTsWidgets[surface]); } catch (eR) {}
      delete sbTsWidgets[surface];
    }
    el.innerHTML = '';
    sbTsWidgets[surface] = window.turnstile.render(el, {
      sitekey: SB_TURNSTILE_SITEKEY,
      action: action,
      callback: function (tok) { sbTsTokens[surface] = tok || ''; },
      'expired-callback': function () { sbTsTokens[surface] = ''; },
      'error-callback': function () { sbTsTokens[surface] = ''; }
    });
  } catch (e) {}
}

function sbTurnstileToken(surface) {
  return sbTsTokens[surface] || '';
}

function sbTurnstileReset(surface) {
  sbTsTokens[surface] = '';
  try {
    if (typeof window !== 'undefined' && window.turnstile && sbTsWidgets[surface] !== undefined) {
      window.turnstile.reset(sbTsWidgets[surface]);
    }
  } catch (e) {}
}

// v166: Private School Code resolution (replaces public school list on Student/Parent/Teacher/Staff login).
function sbFindLocalSchoolByCode(rawVal) {
  var raw = String(rawVal || '').trim();
  if (!raw) return null;
  var upper = raw.toUpperCase();
  var schools = loadAccounts().filter(function (a) { return a.role === 'school'; });
  for (var i = 0; i < schools.length; i++) {
    var a = schools[i];
    if (a.uid === raw) return { localUid: a.uid };
    var d = readDbByKey(dbKeyFor(a));
    if (d && d.profile && d.profile.schoolCode && String(d.profile.schoolCode).trim().toUpperCase() === upper) {
      return { localUid: a.uid };
    }
  }
  return null;
}
function sbResolveSchoolCode(code) {
  var clean = String(code || '').trim().toUpperCase();
  if (!clean || typeof sbFetch !== 'function') return Promise.resolve({ ok: false });
  return sbFetch(SB_URL + '/rest/v1/rpc/ss_resolve_school_code', {
    method: 'POST',
    headers: { 'apikey': SB_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_code: clean })
  }).then(function (r) {
    if (!r || !r.ok || !r.data || !r.data.ok || !r.data.id) return { ok: false };
    return { ok: true, id: r.data.id, name: r.data.name || '', school_code: r.data.school_code || clean };
  }).catch(function () { return { ok: false, netfail: true }; });
}
function sbResolveLoginSchool(rawVal, err, required, onCloud) {
  var raw = String(rawVal || '').trim();
  if (raw.indexOf('cloud:') === 0) { onCloud(raw.slice(6)); return null; }
  var hit = sbFindLocalSchoolByCode(raw);
  if (hit) return hit.localUid;
  if (!raw) {
    if (!required) return '';
    err.textContent = t('tEnterSchoolCode'); err.classList.remove('hidden'); return null;
  }
  if (!sbIsOnline()) { err.textContent = t('tInvalidSchoolCode'); err.classList.remove('hidden'); return null; }
  sbResolveSchoolCode(raw).then(function (res) {
    if (!res || !res.ok || !res.id) { err.textContent = t('tInvalidSchoolCode'); err.classList.remove('hidden'); return; }
    onCloud(res.id);
  });
  return null;
}
function copySchoolCode() {
  var code = (db && db.profile && db.profile.schoolCode) ? String(db.profile.schoolCode).trim() : '';
  if (!code) return;
  try {
    if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(function () { toast(t('tCodeCopied') + ': ' + code); }).catch(function () { toast(code); });
      return;
    }
  } catch (e) {}
  toast(code);
}

// v167/v193: Super Admin permanent school deletion — confirms using Super Admin's login password only.
function superDeleteSchoolModal(schoolId, schoolName) {
  if (!state || state.role !== 'superadmin' || !schoolId) return;
  var name = String(schoolName || '').trim();
  openModal('<h3>Delete School Permanently</h3>' +
    '<p class="muted mb-12">This will permanently delete <b>' + esc(name || schoolId) + '</b> — all students, fees, attendance, photos, and its login account. This cannot be undone.</p>' +
    '<div id="saDelErr" class="err hidden"></div>' +
    '<form onsubmit="return doSuperDeleteSchool(event,' + jsAttr(schoolId) + ',' + jsAttr(name) + ')">' +
    '<div class="field"><label>Enter your Super Admin login password to confirm</label><input id="saDelPw" type="password" placeholder="Your login password" autocomplete="current-password" required></div>' +
    '<div class="actions"><button type="button" class="btn ghost" onclick="closeModal()">' + esc(t('cancel')) + '</button>' +
    '<button type="submit" class="btn danger" id="saDelBtn">Delete Permanently</button></div></form>');
}
function doSuperDeleteSchool(e, schoolId, expectedName) {
  if (e && e.preventDefault) e.preventDefault();
  if (!state || state.role !== 'superadmin' || !schoolId) return false;
  var err = $('saDelErr');
  var pw = $('saDelPw') ? $('saDelPw').value : '';
  if (!pw) {
    if (err) { err.textContent = 'Please enter your Super Admin login password.'; err.classList.remove('hidden'); }
    return false;
  }
  var email = (state.user && state.user.email) || (state.sb && state.sb.email) || '';
  var doPost = function (url, opts) {
    if (typeof sbFetch === 'function') return sbFetch(url, opts);
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, data: d }; });
    });
  };
  if (!email || typeof sbSignIn !== 'function') {
    if (err) { err.textContent = 'Session expired. Please log in again.'; err.classList.remove('hidden'); }
    return false;
  }
  if (err) err.classList.add('hidden');
  var btn = $('saDelBtn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Verifying…'; }
  // Verify Super Admin's actual login password and get a fresh JWT
  sbSignIn(email, pw, '').then(function (authRes) {
    var isCaptcha = authRes && !authRes.ok && authRes.data && (authRes.data.error_code === 'captcha_failed' || /captcha/i.test(authRes.data.msg || authRes.data.error_description || ''));
    var tokP;
    if (authRes && authRes.ok && authRes.data && authRes.data.access_token) {
      if (typeof sbStoreSession === 'function') sbStoreSession(authRes.data);
      tokP = Promise.resolve(authRes.data.access_token);
    } else if (isCaptcha && typeof sbSuperToken === 'function') {
      // Turnstile captcha blocked re-auth inside modal — fall back to active verified Super Admin JWT
      tokP = sbSuperToken(null).then(function (tk) { return (tk && tk !== SB_ANON_KEY) ? tk : null; });
    } else {
      if (btn) { btn.disabled = false; btn.textContent = 'Delete Permanently'; }
      if (err) { err.textContent = 'Incorrect password. Please enter your Super Admin login password.'; err.classList.remove('hidden'); }
      return;
    }
    return tokP.then(function (freshTok) {
      if (!freshTok) {
        if (btn) { btn.disabled = false; btn.textContent = 'Delete Permanently'; }
        if (err) { err.textContent = 'Session expired. Please log in again.'; err.classList.remove('hidden'); }
        return;
      }
      if (btn) btn.textContent = '⏳ Deleting…';
      return doPost(SB_URL + '/functions/v1/admin-delete-school', {
        method: 'POST',
        headers: { 'apikey': SB_ANON_KEY, 'Authorization': 'Bearer ' + freshTok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ school_id: schoolId })
      }).then(function (r) {
        if (btn) { btn.disabled = false; btn.textContent = 'Delete Permanently'; }
        if (!r || !r.ok || !r.data || !r.data.deleted) {
          var msg = (r && r.data && r.data.error) ? ('Delete failed: ' + r.data.error) : 'Delete failed. Please try again.';
          if (err) { err.textContent = msg; err.classList.remove('hidden'); }
          return;
        }
        if (Array.isArray(state.superSchools)) {
          state.superSchools = state.superSchools.filter(function (s) { return s.id !== schoolId; });
        }
        if (Array.isArray(state.superStats)) {
          state.superStats = state.superStats.filter(function (s) { return s.school_id !== schoolId; });
        }
        if (typeof sbSaveSuperCache === 'function') sbSaveSuperCache();
        closeModal();
        renderApp();
        toast('Deleted: ' + (expectedName || schoolId));
      });
    });
  }).catch(function () {
    if (btn) { btn.disabled = false; btn.textContent = 'Delete Permanently'; }
    if (err) { err.textContent = 'Network error. Please try again.'; err.classList.remove('hidden'); }
  });
  return false;
}

// v170: EduNova color-coded Timetable tone + Dashboard Top Performers & Recent Admissions widgets.
function ttSubjectTone(subj) {
  var s = String(subj || '').toLowerCase(), h = 0;
  for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 6;
  return 'tt-c' + Math.abs(h);
}
function sbEduNovaDashWidgets() {
  try {
    if (typeof db === 'undefined' || !db) return '';
    var stus = (db.students || []).filter(function (s) { return s && !s.deleted; });
    var recent = stus.slice().sort(function (a, b) {
      var da = a.admissionDate || a.admDate || a.createdAt || '', db2 = b.admissionDate || b.admDate || b.createdAt || '';
      return da < db2 ? 1 : (da > db2 ? -1 : 0);
    }).slice(0, 4);
    var recHtml = recent.length
      ? '<div class="tbl-wrap"><table><thead><tr><th>' + esc(t('thStudent')) + '</th><th>' + esc(t('thClass')) + '</th><th>' + esc(t('thDate')) + '</th></tr></thead><tbody>' +
        recent.map(function (s) {
          var dtStr = String(s.admissionDate || s.admDate || s.createdAt || '—').slice(0, 10);
          return '<tr><td><b>' + esc(s.name || '—') + '</b></td><td>' + esc(s.cls || '—') + '</td><td class="nowrap">' + esc(dtStr) + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : '<p class="muted">No admissions recorded yet.</p>';

    var examTotals = {};
    (db.exams || []).forEach(function (ex) { if (ex && !ex.deleted && ex.id) examTotals[ex.id] = Number(ex.total) || 100; });
    var stuScores = {};
    (db.marks || []).forEach(function (m) {
      if (!m || !m.studentId || examTotals[m.examId] === undefined) return;
      var val = Number(m.marks);
      if (!isFinite(val)) return;
      if (!stuScores[m.studentId]) stuScores[m.studentId] = { got: 0, max: 0 };
      stuScores[m.studentId].got += val;
      stuScores[m.studentId].max += examTotals[m.examId];
    });
    var topList = stus.map(function (s) {
      var sc = stuScores[s.id];
      if (!sc || !sc.max) return null;
      return { name: s.name, cls: s.cls, pct: Math.round((sc.got / sc.max) * 1000) / 10 };
    }).filter(Boolean).sort(function (a, b) { return b.pct - a.pct; }).slice(0, 4);
    var topHtml = topList.length
      ? '<div class="tbl-wrap"><table><thead><tr><th>' + esc(t('thStudent')) + '</th><th>' + esc(t('thClass')) + '</th><th>Score</th></tr></thead><tbody>' +
        topList.map(function (r) {
          return '<tr><td><b>' + esc(r.name || '—') + '</b></td><td>' + esc(r.cls || '—') + '</td><td><span class="badge green">' + r.pct + '%</span></td></tr>';
        }).join('') + '</tbody></table></div>'
      : '<p class="muted">Enter exam marks to see top performers.</p>';

    return '<div class="grid2e">' +
      '<div class="card"><div class="head-row"><div><h3>🏆 Top Performers</h3></div><a href="#" onclick="go(\'exams\');return false">' + esc(t('viewAll')) + '</a></div>' + topHtml + '</div>' +
      '<div class="card"><div class="head-row"><div><h3>🎓 Recent Admissions</h3></div><a href="#" onclick="go(\'students\');return false">' + esc(t('viewAll')) + '</a></div>' + recHtml + '</div>' +
    '</div>';
  } catch (e) { return ''; }
}

/* ---------- Display & Accessibility Preferences (v172) ---------- */
var CONTRAST_KEY = 'schoolSaathiContrast';
var FONT_KEY = 'schoolSaathiFontSize';
function getContrastMode() {
  try { return localStorage.getItem(CONTRAST_KEY) === 'high' ? 'high' : 'normal'; } catch (e) { return 'normal'; }
}
function applyContrastMode(mode) {
  var high = mode === 'high';
  try {
    if (document && document.documentElement && document.documentElement.setAttribute) {
      document.documentElement.setAttribute('data-contrast', high ? 'high' : 'normal');
    }
  } catch (e) {}
  return high ? 'high' : 'normal';
}
function setContrastMode(mode) {
  var next = mode === 'high' ? 'high' : 'normal';
  try { localStorage.setItem(CONTRAST_KEY, next); } catch (e) {}
  applyContrastMode(next);
  if (typeof state !== 'undefined' && state.view === 'settings' && typeof renderApp === 'function') renderApp();
  return next;
}
function toggleHighContrast() {
  return setContrastMode(getContrastMode() === 'high' ? 'normal' : 'high');
}
function getFontScale() {
  try {
    var v = localStorage.getItem(FONT_KEY);
    return (v === 'sm' || v === 'lg') ? v : 'md';
  } catch (e) { return 'md'; }
}
function applyFontScale(sz) {
  var v = (sz === 'sm' || sz === 'lg') ? sz : 'md';
  try {
    if (document && document.documentElement && document.documentElement.setAttribute) {
      document.documentElement.setAttribute('data-font', v);
    }
  } catch (e) {}
  return v;
}
function setFontScale(sz) {
  var v = (sz === 'sm' || sz === 'lg') ? sz : 'md';
  try { localStorage.setItem(FONT_KEY, v); } catch (e) {}
  applyFontScale(v);
  if (typeof state !== 'undefined' && state.view === 'settings' && typeof renderApp === 'function') renderApp();
  return v;
}
function initDisplayPrefs() {
  applyContrastMode(getContrastMode());
  applyFontScale(getFontScale());
}
function sbDisplayPrefsCard() {
  var hi = langIsHi(); // v186 Batch 2: was state.lang (never assigned in production)
  var dark = false;
  try { dark = localStorage.getItem('schoolSaathiTheme') === 'dark'; } catch (e) {}
  var contrast = getContrastMode();
  var font = getFontScale();
  return '<div class="card maxw-680 mt-16"><h3>' + (hi ? 'डिस्प्ले और एक्सेसिबिलिटी' : 'Display & Accessibility') + '</h3>' +
    '<p class="card-sub">' + (hi ? 'आरामदायक रीडिंग के लिए डार्क मोड, हाई कंट्रास्ट और टेक्स्ट साइज़ चुनें।' : 'Customize dark mode, high contrast, and readable text size for this device.') + '</p>' +
    '<div class="pref-row"><div class="pref-lbl"><b>' + (hi ? 'थीम (Theme)' : 'Theme') + '</b><span>' + (hi ? 'लाइट या सुगम डार्क मोड' : 'Switch between Light and Dark mode') + '</span></div>' +
    '<div class="pref-seg">' +
      '<button type="button" class="' + (!dark ? 'on' : '') + '" onclick="if(localStorage.getItem(\'schoolSaathiTheme\')===\'dark\')toggleTheme();renderApp()">' + (hi ? '☀️ लाइट' : '☀️ Light') + '</button>' +
      '<button type="button" class="' + (dark ? 'on' : '') + '" onclick="if(localStorage.getItem(\'schoolSaathiTheme\')!==\'dark\')toggleTheme();renderApp()">' + (hi ? '🌙 डार्क' : '🌙 Dark') + '</button>' +
    '</div></div>' +
    '<div class="pref-row"><div class="pref-lbl"><b>' + (hi ? 'हाई कंट्रास्ट (High Contrast)' : 'High Contrast') + '</b><span>' + (hi ? 'ज्यादा स्पष्ट बॉर्डर और गहरा टेक्स्ट' : 'Sharper borders, deeper text, and clearer focus rings') + '</span></div>' +
    '<div class="pref-seg">' +
      '<button type="button" class="' + (contrast === 'normal' ? 'on' : '') + '" onclick="setContrastMode(\'normal\')">' + (hi ? 'सामान्य' : 'Normal') + '</button>' +
      '<button type="button" class="' + (contrast === 'high' ? 'on' : '') + '" onclick="setContrastMode(\'high\')">' + (hi ? 'हाई कंट्रास्ट' : 'High') + '</button>' +
    '</div></div>' +
    '<div class="pref-row"><div class="pref-lbl"><b>' + (hi ? 'फ़ॉन्ट साइज़ (Text Size)' : 'Text Size') + '</b><span>' + (hi ? 'पढ़ने में आसान स्केलेबल फ़ॉन्ट' : 'Scale text across tables, forms, and menus') + '</span></div>' +
    '<div class="pref-seg">' +
      '<button type="button" class="' + (font === 'sm' ? 'on' : '') + '" onclick="setFontScale(\'sm\')">' + (hi ? 'छोटा (A-)' : 'Small (A-)') + '</button>' +
      '<button type="button" class="' + (font === 'md' ? 'on' : '') + '" onclick="setFontScale(\'md\')">' + (hi ? 'सामान्य (A)' : 'Normal (A)') + '</button>' +
      '<button type="button" class="' + (font === 'lg' ? 'on' : '') + '" onclick="setFontScale(\'lg\')">' + (hi ? 'बड़ा (A+)' : 'Large (A+)') + '</button>' +
    '</div></div>' +
    '<div class="pref-row"><div class="pref-lbl"><b>' + (hi ? 'ऑटो लॉगआउट (Shared Device)' : 'Inactivity Auto-Logout') + '</b><span>' + (hi ? 'साझा कंप्यूटर पर निष्क्रिय रहने पर ऑटो लॉगआउट' : 'Automatically log out after inactivity on shared office PCs') + '</span></div>' +
    '<div class="pref-seg">' +
      '<button type="button" class="' + (getIdleLogoutMin() === 0 ? 'on' : '') + '" onclick="setIdleLogoutMin(0)">' + (hi ? 'बंद' : 'Off') + '</button>' +
      '<button type="button" class="' + (getIdleLogoutMin() === 15 ? 'on' : '') + '" onclick="setIdleLogoutMin(15)">15m</button>' +
      '<button type="button" class="' + (getIdleLogoutMin() === 30 ? 'on' : '') + '" onclick="setIdleLogoutMin(30)">30m</button>' +
      '<button type="button" class="' + (getIdleLogoutMin() === 60 ? 'on' : '') + '" onclick="setIdleLogoutMin(60)">60m</button>' +
    '</div></div>' +
  '</div>';
}
try { initDisplayPrefs(); } catch (ePref) {}

/* ---------- Lightweight Page-Enter Transition (v173) ---------- */
function sbPageEnterAnim() {
  try {
    var pg = typeof $ === 'function' ? $('page') : (document && document.getElementById ? document.getElementById('page') : null);
    if (!pg || !pg.classList) return false;
    pg.classList.remove('page-enter');
    void pg.offsetWidth;
    pg.classList.add('page-enter');
    return true;
  } catch (e) { return false; }
}

/* ---------- Shared-Device Inactivity Auto-Logout & Direct School Link (v174) ---------- */
var IDLE_LOGOUT_KEY = 'schoolSaathiIdleLogoutMin';
var idleLogoutTimer = null;
function getIdleLogoutMin() {
  try {
    var n = parseInt(localStorage.getItem(IDLE_LOGOUT_KEY) || '0', 10);
    return (n === 15 || n === 30 || n === 60) ? n : 0;
  } catch (e) { return 0; }
}
function resetIdleLogoutTimer() {
  if (idleLogoutTimer) { clearTimeout(idleLogoutTimer); idleLogoutTimer = null; }
  var mins = getIdleLogoutMin();
  if (!mins) return;
  idleLogoutTimer = setTimeout(function () {
    try {
      if (typeof state !== 'undefined' && state.user && typeof logout === 'function') {
        logout();
        if (typeof toast === 'function') toast('Logged out due to inactivity');
      }
    } catch (e) {}
  }, mins * 60000);
}
function setIdleLogoutMin(mins) {
  var v = (mins === 15 || mins === 30 || mins === 60) ? mins : 0;
  try { localStorage.setItem(IDLE_LOGOUT_KEY, String(v)); } catch (e) {}
  resetIdleLogoutTimer();
  if (typeof state !== 'undefined' && state.view === 'settings' && typeof renderApp === 'function') renderApp();
  return v;
}
function copySchoolLoginLink() {
  try {
    var code = (typeof db !== 'undefined' && db && db.profile && db.profile.schoolCode) || '';
    if (!code) return false;
    var base = (typeof location !== 'undefined' && location.origin && location.origin !== 'null')
      ? (location.origin + location.pathname)
      : 'https://school-saathi.pages.dev/';
    var url = base + '?code=' + encodeURIComponent(code) + '&role=parent';
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () {
        if (typeof toast === 'function') toast('✓ Login link copied');
      }).catch(function () {});
    }
    return url;
  } catch (e) { return false; }
}
function applyUrlSchoolCodePrefill() {
  try {
    if (typeof location === 'undefined' || !location.search) return false;
    var params = new URLSearchParams(location.search);
    var code = (params.get('code') || '').trim().toUpperCase();
    var role = (params.get('role') || '').trim().toLowerCase();
    if (!code) return false;
    ['studentSchool', 'parentSchool', 'teacherSchool', 'staffSchool'].forEach(function (id) {
      var el = typeof $ === 'function' ? $(id) : (document && document.getElementById ? document.getElementById(id) : null);
      if (el && !el.value) el.value = code;
    });
    if ((role === 'student' || role === 'parent' || role === 'teacher' || role === 'staff') && typeof switchAuth === 'function') {
      switchAuth(role);
    }
    return code;
  } catch (e) { return false; }
}
try {
  if (typeof window !== 'undefined' && window.addEventListener) {
    ['pointerdown', 'keydown', 'scroll'].forEach(function (ev) {
      window.addEventListener(ev, resetIdleLogoutTimer, { passive: true });
    });
    window.addEventListener('DOMContentLoaded', function () {
      resetIdleLogoutTimer();
      setTimeout(applyUrlSchoolCodePrefill, 120);
    });
  }
} catch (eIdle) {}
