/* ═══════════════════════════════════════════════
   SV CAPITAL — Shared API Layer
   Backend: Express + PostgreSQL on Railway
   ═══════════════════════════════════════════════ */

'use strict';

/* One refresh at a time, and one sign-out. Declared up here rather than
   beside the code that uses it: Auth.setToken reads _svcSessionEnded and is
   defined hundreds of lines earlier, so leaving the binding below it put a
   temporal dead zone between the two for no reason. */
let _svcRefreshInFlight = null;
let _svcSessionEnded    = false;

/* ─── Platform tag for analytics/audit (ios | android | web) ───
   Sent as the X-Platform header so the server records which platform each
   request came from (powers admin "Mobile App Activity"). */
function _svcPlatform() {
  try {
    if (window.Capacitor && typeof window.Capacitor.getPlatform === 'function') {
      return window.Capacitor.getPlatform();   // 'ios' | 'android' | 'web'
    }
  } catch (_) {}
  return 'web';
}

/* ─── Session-expired overlay (native app only) ───
   The web portal answers an expired session by navigating to the login page.
   A native app cannot: the redirect lands mid-load and the user is left
   looking at a white screen with no explanation. Show a modal instead.
   Defined unconditionally but only ever called under __SVC_NATIVE__, so it
   costs the web bundle a few lines and nothing at runtime. */
function _showSessionExpiredOverlay() {
  // Hide the loading cover first, or it sits on top of this.
  if (window.__SVC_HIDE_COVER) window.__SVC_HIDE_COVER();
  if (document.getElementById('_svcSessionExpired')) return;
  const el = document.createElement('div');
  el.id = '_svcSessionExpired';
  el.style.cssText = 'position:fixed;inset:0;z-index:999999;background:rgba(0,0,0,0.88);display:flex;align-items:center;justify-content:center;padding:32px;box-sizing:border-box';
  el.innerHTML = `
    <div style="background:#303030;border-radius:20px;padding:32px 24px;text-align:center;max-width:320px;width:100%">
      <div style="font-size:2.5rem;margin-bottom:16px">🔒</div>
      <div style="color:#fff;font-weight:800;font-size:1.1rem;margin-bottom:8px">Session Expired</div>
      <div style="color:#9ca3af;font-size:0.85rem;line-height:1.6;margin-bottom:24px">Your session has expired. Please log in again to continue.</div>
      <button id="_svcSessionExpiredBtn" style="background:linear-gradient(135deg,#fec24f,#ff5229);color:#fff;border:none;border-radius:12px;padding:14px 32px;font-weight:800;font-size:0.95rem;cursor:pointer;width:100%;box-shadow:0 6px 18px rgba(255,82,41,0.28)">Log In Again</button>
    </div>`;
  document.body.appendChild(el);
  document.getElementById('_svcSessionExpiredBtn').addEventListener('click', function () {
    try { Auth.logout('/login.html'); } catch (_) { window.location.href = '/login.html'; }
  });
}

/* ─── API Base URL ─── */
// In Capacitor native context, window.__SVC_API_BASE__ is injected by mobile/scripts/build.js
// Otherwise fall back to the relative /api/ path (web / PWA)
const _API_BASE = (typeof window !== 'undefined' && window.__SVC_API_BASE__) || '/api/';

/* ─── Auth token management ─── */
const Auth = {
  /**
   * Get stored JWT token (from localStorage or sessionStorage).
   * Returns null if expired.
   */
  getToken() {
    const token = localStorage.getItem('svc_token') || sessionStorage.getItem('svc_token') || null;
    if (!token) return null;
    // Validate expiry without a library
    try {
      const payload = JSON.parse(atob(token.split('.')[1]));
      if (payload.exp && payload.exp * 1000 < Date.now()) {
        /* The TOKEN goes; svc_user stays. An access token ageing out is the
           ordinary case that the silent refresh exists for, and svc_user is
           how this browser knows it is signed in and as whom — it is an
           identity, not a credential. Dropping it made a signed-in person
           indistinguishable from somebody who had never been here, which
           after the refresh was gated would have signed them out for good
           every time their token aged out. Auth.clear() still takes both. */
        localStorage.removeItem('svc_token'); sessionStorage.removeItem('svc_token');
        return null;
      }
    } catch (_) {
      localStorage.removeItem('svc_token'); sessionStorage.removeItem('svc_token');
      localStorage.removeItem('svc_user');  sessionStorage.removeItem('svc_user');
      return null;
    }
    return token;
  },

  /**
   * Store token and user info
   */
  setToken(token, user, remember = true) {
    /* A session exists again, so the one-shot teardown re-arms. Without
       this, somebody who was signed out by an expiry and then signed back
       in would hit the NEXT expiry with the flag still set — no logout, no
       redirect, just failing requests and a screen that never says why.
       Resetting here covers both doors: a silent refresh and a real
       sign-in. */
    _svcSessionEnded = false;
    /* BOTH STORES ARE CLEARED FIRST. getToken() reads localStorage before
       sessionStorage, so a token left in localStorage by an earlier sign-in
       outranks the one just issued: somebody signing in WITHOUT "remember
       me" was handed back the previous account on that browser. Writing one
       store while the other still holds a live token is how two sessions
       came to exist at once, and the stale one always won. */
    /* Read WHERE the session lives before clearing, not after: clearing
       first and asking afterwards always answers "nowhere", which sent every
       refresh to localStorage — the exact promotion this is here to stop. */
    const held = Auth._sessionStore();
    /* And the identity, for the same reason. A refresh supplies no user, so
       clearing svc_user would leave the session with a token and nobody
       attached to it — and the guard that refuses a refresh belonging to a
       DIFFERENT account reads svc_user to know whose browser this is. One
       refresh would have blinded it. */
    let keepUser = null;
    if (!user) {
      try { keepUser = (held && held.getItem('svc_user')) || null; } catch (_) {}
    }
    ['svc_token', 'svc_user'].forEach(k => {
      try { localStorage.removeItem(k); } catch (_) {}
      try { sessionStorage.removeItem(k); } catch (_) {}
    });
    /* A refresh calls this with no user, and must not MOVE the session.
       Defaulting to localStorage promoted a deliberately session-only login
       into one that outlives the tab, which is what left a live token on a
       shared phone for the next person to pick up. */
    const store = user ? (remember ? localStorage : sessionStorage)
                       : (held || (remember ? localStorage : sessionStorage));
    store.setItem('svc_token', token);
    if (user) store.setItem('svc_user', JSON.stringify(user));
    else if (keepUser) store.setItem('svc_user', keepUser);
  },

  /* Which store the current session lives in, before anything is written. */
  _sessionStore() {
    try { if (localStorage.getItem('svc_token')) return localStorage; } catch (_) {}
    try { if (sessionStorage.getItem('svc_token')) return sessionStorage; } catch (_) {}
    return null;
  },

  /* The account a token is for, without a library. Null when unreadable. */
  subjectOf(token) {
    try {
      const p = JSON.parse(atob(String(token).split('.')[1]));
      return p && (p.id != null ? String(p.id) : null);
    } catch (_) { return null; }
  },

  /**
   * Get stored user info.
   * Falls back to the staffSession SSO bridge written by StaffAuth.setSession()
   * so that pages using Auth.getUser() work after a team/PIN login.
   */
  getUser() {
    try {
      // Prefer explicit svc_user (set by JWT login or by StaffAuth SSO bridge)
      const raw = localStorage.getItem('svc_user') || sessionStorage.getItem('svc_user');
      if (raw) return JSON.parse(raw);
    } catch (_) {}

    // Last resort: read staffSession directly
    try {
      const ss = localStorage.getItem('staffSession');
      if (ss) {
        const s = JSON.parse(ss);
        if (s && s.empId && s.expiresAt > Date.now()) {
          return {
            id:        s.empId,
            email:     s.email,
            role:      s.jwtRole || 'staff',
            firstName: s.firstName,
            lastName:  s.lastName,
            _staffSso: true,
          };
        }
      }
    } catch (_) {}
    return null;
  },

  /**
   * Clear auth data (both JWT and StaffAuth SSO bridge).
   * Calling Auth.clear() logs out from both auth systems.
   */
  clear() {
    /* svc_bio_token: a second copy of the token older app builds kept and
       signing out never removed. Nothing writes it now. */
    try { localStorage.removeItem('svc_bio_token'); } catch (_) {}
    ['svc_token', 'svc_user'].forEach(k => {
      localStorage.removeItem(k);
      sessionStorage.removeItem(k);
    });
    // Also clear staffSession so StaffAuth pages redirect to login
    localStorage.removeItem('staffSession');
  },

  /**
   * Sign out of all devices by revoking all server sessions.
   */
  async signOutAll() {
    try { await API._fetch('POST', 'auth/signout-all'); } catch (_) {}
    this.clear();
    window.location.href = '/login.html';
  },

  /**
   * Check if user is authenticated via JWT or staffSession
   */
  isLoggedIn() {
    if (this.getToken()) return true;
    // Fall back to staffSession
    try {
      const ss = localStorage.getItem('staffSession');
      if (ss) {
        const s = JSON.parse(ss);
        return !!(s && s.empId && s.expiresAt > Date.now());
      }
    } catch (_) {}
    return false;
  },

  /**
   * Get role of current user
   */
  getRole() {
    const user = this.getUser();
    return user ? user.role : null;
  },

  /**
   * Redirect to login if not authenticated
   * @param {string} loginPage - relative path to login
   */
  requireLogin(loginPage = '/login.html') {
    if (!this.isLoggedIn()) {
      window.location.href = loginPage;
      return false;
    }
    return true;
  },

  /**
   * Login via API
   */
  async login(email, password, remember = true) {
    const res = await fetch(`${_API_BASE}auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Platform': _svcPlatform() },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Login failed');
    Auth.setToken(data.token, data.user, remember);
    if (typeof window !== 'undefined' && window.SVC) SVC.track('login', { method: 'password' });
    return data;
  },

  /**
   * Register via API
   */
  async register(payload) {
    const res = await fetch(`${_API_BASE}auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Platform': _svcPlatform() },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Registration failed');
    Auth.setToken(data.token, data.user, true);
    if (typeof window !== 'undefined' && window.SVC) SVC.track('sign_up', { method: 'password', has_referral: !!(payload && payload.referredBy) });
    return data;
  },

  /**
   * Logout — clears JWT session, StaffAuth session, and SSO bridge.
   * Works regardless of which login path was used.
   */
  async logout(redirectTo = '/login.html') {
    if (typeof window !== 'undefined' && window.SVC) SVC.track('svc_logout', {});
    try {
      await fetch(`${_API_BASE}auth/logout`, { method: 'POST', credentials: 'include' });
    } catch (_) {}
    Auth.clear(); // clears svc_token, svc_user, staffSession
    // Native app polls in the background; stop it so no request fires post-logout.
    if (typeof window !== 'undefined' && window._stopPolling) window._stopPolling();
    // Also call StaffAuth.clearSession() if the library is loaded on this page
    if (typeof StaffAuth !== 'undefined' && typeof StaffAuth.clearSession === 'function') {
      StaffAuth.clearSession();
    }
    window.location.href = redirectTo;
  },

  /**
   * Get current user from API (/me)
   */
  async me() {
    const res = await API._fetch('GET', 'auth/me');
    return res;
  },

  /**
   * Change password
   */
  async changePassword(currentPassword, newPassword) {
    return API._fetch('PUT', 'auth/change-password', { currentPassword, newPassword });
  },
};

/* ─── Core fetch helper ─── */
const API = {
  async _fetch(method, path, body = null, params = {}) {
    const qs = Object.keys(params).length
      ? '?' + new URLSearchParams(params).toString()
      : '';
    const url = `${_API_BASE}${path}${qs}`;
    const token = Auth.getToken();

    const opts = {
      method,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Platform': _svcPlatform(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    };
    if (body && method !== 'GET') opts.body = JSON.stringify(body);

    // Abort after 35 s so Railway cold-starts don't leave the UI hanging indefinitely
    const _ctrl = new AbortController();
    const _tid  = setTimeout(() => _ctrl.abort(), 35000);
    let r;
    try {
      r = await fetch(url, { ...opts, signal: _ctrl.signal });
    } catch (fetchErr) {
      clearTimeout(_tid);
      if (fetchErr.name === 'AbortError') throw new Error('Request timed out — server may be waking up, please try again');
      throw fetchErr;
    }
    clearTimeout(_tid);

    /* Handle 401 — extend THIS browser's session, never create one.
     *
     * Reported: a stokvel invitation's "Sign in to SV Capital" link landed
     * the recipient in somebody else's profile. The link carries no token;
     * this did.
     *
     * svc_refresh is an httpOnly cookie that lives THIRTY DAYS, and this
     * block fired on every 401 — including the 401 of somebody who had
     * never signed in on that browser at all. The invitation link opens
     * /portal/, the portal fetches, the fetch 401s with no token, and this
     * posted the leftover cookie to /auth/refresh, which did exactly what
     * it is meant to do: it returned a valid access token for whoever that
     * cookie belongs to. The new recipient was then signed in as the last
     * person to use that browser — no password, no prompt. On a shared
     * phone, which is the normal case for a savings group, that is every
     * invitation.
     *
     * Two conditions now. A refresh needs a session already in this browser
     * context to extend, and the identity that comes back must be the one
     * that was already here. Anything else is a sign-in, and a sign-in
     * happens on the login screen.
     */
/* ─── One refresh at a time, and one sign-out ──────────────────────────
 *
 * Observed in production: a single expired session on one phone produced
 * three 401s on data endpoints and then SIX POSTs to /auth/refresh inside
 * seventeen milliseconds, every one of them 401. The portal fires several
 * requests in parallel at boot, each got a 401, and each independently
 * started its own refresh — then each independently posted a logout and
 * raised its own session-expired overlay.
 *
 * Nothing is unsafe about it: the session really had ended and nothing
 * leaked. But it hammers the auth endpoint, spends a client's battery and
 * data on work already in progress, and buries the 4xx line in monitoring
 * so that nothing else can be seen in it.
 *
 * So the REFRESH is shared — N callers await one request and all retry
 * with its result — and the TEARDOWN happens once.
 */
function _svcRefreshOnce(apiBase) {
  if (_svcRefreshInFlight) return _svcRefreshInFlight;
  _svcRefreshInFlight = (async () => {
    try {
      const res = await fetch(`${apiBase}auth/refresh`, { method: 'POST', credentials: 'include' });
      if (!res.ok) return null;
      const body = await res.json();
      return (body && body.token) || null;
    } catch (_) {
      return null;
    }
  })();
  /* Cleared when it settles, so the NEXT 401 after this one starts a fresh
     attempt rather than replaying a stale answer for ever. */
  _svcRefreshInFlight = _svcRefreshInFlight.finally(() => { _svcRefreshInFlight = null; });
  return _svcRefreshInFlight;
}

/* The give-up. Idempotent, because every parallel request reaches it. */
async function _svcEndSession(apiBase, onNative, onWeb) {
  if (_svcSessionEnded) return;
  _svcSessionEnded = true;
  /* Kill the refresh cookie on the way out. Having decided this browser is
     not carrying a session we will extend, leaving a grant that stays valid
     for thirty days leaves the thing that caused the problem lying about. */
  try { await fetch(`${apiBase}auth/logout`, { method: 'POST', credentials: 'include' }); } catch (_) {}
  Auth.clear();
  if (onNative) onNative(); else onWeb();
}

    if (r.status === 401) {
      const here = Auth.getUser();
      /* "Is this browser signed in?", not "is its token still valid?" — an
         aged-out token is precisely what a refresh is for, and getToken()
         returns null for one. Reading only the token would have refused to
         refresh the very sessions that need it. */
      const hadSession = !!token || !!here;
      try {
        if (hadSession) {
          /* SHARED. Ten parallel requests meeting the same dead token ask
             once between them and all ten retry with the answer. */
          const fresh = await _svcRefreshOnce(_API_BASE);
          const sub  = fresh ? Auth.subjectOf(fresh) : null;
          const mine = here && here.id != null ? String(here.id) : null;
          /* A refresh that comes back as a DIFFERENT account is the bug
             above arriving by another door — an expired token belonging
             to one person and a cookie belonging to another. Take it as a
             session that has ended, not as the other person. */
          if (fresh && (!mine || !sub || sub === mine)) {
            Auth.setToken(fresh);
            /* The session is alive again, so a later 401 gets a fresh
               attempt at ending it rather than being swallowed by the
               teardown this one never needed. */
            _svcSessionEnded = false;
            const retryOpts = { ...opts, headers: { ...opts.headers, Authorization: `Bearer ${fresh}` } };
            const retry = await fetch(url, retryOpts);
            if (retry.ok) { if (retry.status === 204) return true; return retry.json(); }
          }
        }
      } catch (_) {}
      await _svcEndSession(_API_BASE,
        window.__SVC_NATIVE__
          /* Native: a redirect here lands mid-load and shows a white screen. */
          ? () => _showSessionExpiredOverlay()
          : null,
        () => { if (!window.location.pathname.includes('login')) window.location.href = '/login.html'; });
      throw new Error('Session expired — please log in again.');
    }

    if (!r.ok) {
      let errMsg = `${method} ${path} failed: ${r.status}`;
      try {
        const err = await r.json();
        errMsg = err.error || errMsg;
      } catch (_) {}
      /* THE STATUS RIDES WITH THE ERROR. Every caller had only the
         message, so telling a rate limit from a missing record from a
         refusal meant matching on English text — and a screen that cannot
         tell them apart tells the client the wrong thing about all three.
         The message is unchanged; this is beside it. */
      const e = new Error(errMsg);
      e.status = r.status;
      throw e;
    }

    // 204 No Content
    if (r.status === 204) return true;
    return r.json();
  },

  /* ─── Table CRUD ─── */
  async get(table, params = {}) {
    return this._fetch('GET', `tables/${table}`, null, params);
  },

  async getById(table, id) {
    return this._fetch('GET', `tables/${table}/${id}`);
  },

  async post(table, data) {
    return this._fetch('POST', `tables/${table}`, data);
  },

  async put(table, id, data) {
    return this._fetch('PUT', `tables/${table}/${id}`, data);
  },

  async patch(table, id, data) {
    return this._fetch('PATCH', `tables/${table}/${id}`, data);
  },

  async delete(table, id) {
    return this._fetch('DELETE', `tables/${table}/${id}`);
  },

  /* ─── Paginated list ─── */
  async list(table, { page = 1, limit = 100, search = '', sort = '', ...extra } = {}) {
    const params = { page, limit };
    if (search) params.search = search;
    if (sort)   params.sort   = sort;
    Object.assign(params, extra);
    return this.get(table, params);
  },

  /* ─── Domain helpers ─── */
  investors: {
    list:   (opts)     => API.list('investors', opts || {}),
    get:    (id)       => API.getById('investors', id),
    create: (data)     => API.post('investors', data),
    update: (id, data) => API.patch('investors', id, data),
    delete: (id)       => API.delete('investors', id),
  },
  pools: {
    list:   (opts)     => API.list('investment_pools', opts || {}),
    get:    (id)       => API.getById('investment_pools', id),
    create: (data)     => API.post('investment_pools', data),
    update: (id, data) => API.patch('investment_pools', id, data),
    delete: (id)       => API.delete('investment_pools', id),
  },
  investments: {
    list:   (opts)     => API.list('investments', opts || {}),
    get:    (id)       => API.getById('investments', id),
    create: (data)     => API.post('investments', data),
    update: (id, data) => API.patch('investments', id, data),
  },
  products: {
    list:   (opts)     => API.list('products', opts || {}),
    get:    (id)       => API.getById('products', id),
    create: (data)     => API.post('products', data),
    update: (id, data) => API.patch('products', id, data),
    delete: (id)       => API.delete('products', id),
  },
  transactions: {
    list:   (opts)     => API.list('transactions', opts || {}),
    get:    (id)       => API.getById('transactions', id),
    create: (data)     => API.post('transactions', data),
    update: (id, data) => API.patch('transactions', id, data),
  },
  kyc: {
    list:   (opts)     => API.list('kyc_documents', opts || {}),
    get:    (id)       => API.getById('kyc_documents', id),
    update: (id, data) => API.patch('kyc_documents', id, data),
    create: (data)     => API.post('kyc_documents', data),
  },
  tickets: {
    list:   (opts)     => API.list('support_tickets', opts || {}),
    get:    (id)       => API.getById('support_tickets', id),
    create: (data)     => API.post('support_tickets', data),
    update: (id, data) => API.patch('support_tickets', id, data),
  },
  maturityInstructions: {
    list:   (opts)     => API.list('maturity_instructions', opts || {}),
    get:    (id)       => API.getById('maturity_instructions', id),
    create: (data)     => API.post('maturity_instructions', data),
    update: (id, data) => API.patch('maturity_instructions', id, data),
  },
  settings: {
    list:   ()         => API.list('platform_settings'),
    update: (id, data) => API.patch('platform_settings', id, data),
  },
  ifas: {
    list:   (opts)     => API.list('ifas', opts || {}),
    get:    (id)       => API.getById('ifas', id),
    create: (data)     => API.post('ifas', data),
    update: (id, data) => API.patch('ifas', id, data),
    delete: (id)       => API.delete('ifas', id),
  },
  fundRuns: {
    list:   (opts)     => API.list('fund_runs', opts || {}),
    get:    (id)       => API.getById('fund_runs', id),
    create: (data)     => API.post('fund_runs', data),
    update: (id, data) => API.patch('fund_runs', id, data),
    delete: (id)       => API.delete('fund_runs', id),
  },
  returnSchedules: {
    list:   (opts)     => API.list('return_schedules', opts || {}),
    get:    (id)       => API.getById('return_schedules', id),
    create: (data)     => API.post('return_schedules', data),
    update: (id, data) => API.patch('return_schedules', id, data),
  },
  employees: {
    list:   (opts)     => API.list('employees', opts || {}),
    get:    (id)       => API.getById('employees', id),
    create: (data)     => API.post('employees', data),
    update: (id, data) => API.patch('employees', id, data),
    delete: (id)       => API.delete('employees', id),
  },
  users: {
    list:        (opts)           => API._fetch('GET', 'users', null, opts || {}),
    get:         (id)             => API._fetch('GET', `users/${id}`),
    create:      (data)           => API._fetch('POST', 'users', data),
    update:      (id, data)       => API._fetch('PUT', `users/${id}`, data),
    delete:      (id)             => API._fetch('DELETE', `users/${id}`),
    toggleActive:(id)             => API._fetch('PATCH', `users/${id}/toggle-active`),
    resetPassword:(id, newPassword) => API._fetch('PATCH', `users/${id}/reset-password`, { newPassword }),
  },
};

/* ═══════════════════════════════════════════════
   UTILITY FUNCTIONS (shared across all pages)
   ═══════════════════════════════════════════════ */

const Utils = {
  /* Escape a string for interpolation into an HTML template literal.
   * The canonical escaper. admin.js, portal.js and fund.js each carried
   * their own copy, and director.js's variant had forgotten the apostrophe —
   * six hundred call sites resting on four near-identical definitions was
   * one forgotten escape away from a cross-site-scripting incident. These
   * now delegate here; scripts/check-esc-delegation.cjs holds that. */
  esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),

  /* A swallowed error that is at least SEEN. For the catch blocks where the
     failure genuinely does not matter — browser storage in a privacy mode,
     an optional push subscription — but where "genuinely does not matter"
     is a decision that should leave a trace, not an empty catch a reader
     has to judge. See scripts/check-swallowed-errors.cjs for the rule. */
  quiet: (err, context) => {
    try { console.warn('[svc:quiet]', context || 'unlabelled', err && (err.message || err)); } catch (_) {}
  },
  /* ───────────────────────────────────────────────────────────────────
     MONEY, WRITTEN THE WAY THE PEOPLE READING IT WRITE IT.

     This formatted in en-US — R170,000.00 — while every statement, tax
     certificate and generated document on the platform used en-ZA:
     R 170 000,00. The same balance, two notations, depending on whether
     the client was looking at the screen or at the PDF of the screen.

     That is not a matter of taste. IN SOUTH AFRICA THE COMMA IS THE
     DECIMAL SEPARATOR, so "R170,000.00" is genuinely ambiguous to the
     person it is for — read locally it says a hundred and seventy rand.
     On a platform whose whole job is telling somebody how much money they
     have, that is the one thing that must never be ambiguous.

     en-ZA groups thousands with a NON-BREAKING space, which is also why
     "R 170 000,00" never breaks across two lines in a printed statement.
     The space after the R matches what the documents have always done, so
     the documents are unchanged and the screens come to meet them.

     Every surface goes through here: 516 call sites, one definition. */
  rand(amount, decimals = 2) {
    if (amount == null || isNaN(amount)) return Utils.rand(0, decimals);
    return 'R ' + Number(amount).toLocaleString('en-ZA', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  },

  /* ───────────────────────────────────────────────────────────────────
     A CHART THAT CANNOT TAKE THE PAGE DOWN WITH IT.

     The portal loads five scripts from a CDN — Chart.js, FontAwesome,
     QRCode, jsPDF and its autotable plugin — and twenty-four of the
     twenty-six `new Chart(` call sites assumed the first of them had
     arrived. Run with the CDN unreachable, which is a normal morning on a
     South African mobile connection, this is what happened:

       loadPortalData error (attempt 1): ReferenceError: Chart is not defined
           at renderPortfolioTrendChart

     The throw was inside loadPortalData, so it aborted THE ENTIRE
     DASHBOARD — balances, investments, activity, all of it — retried,
     failed again, and showed the client "Server is waking up, this can
     take up to 30 seconds". The server was up the whole time. A decorative
     chart library took down the portfolio and then blamed the backend.

     So every chart goes through here. No Chart, no exception: the canvas
     is replaced with a line saying the chart could not load, which is both
     true and better than the blank white rectangle the allocation panel
     rendered as. A chart failing is now a chart failing. */
  chart(canvas, config) {
    const el = typeof canvas === 'string' ? document.getElementById(canvas) : canvas;
    if (!el) return null;

    if (typeof Chart === 'undefined') {
      Utils._chartUnavailable(el);
      return null;
    }
    try {
      return new Chart(el, config);
    } catch (err) {
      /* A bad dataset must not be fatal either. The figures this chart was
         drawing are on the page already as numbers; the picture of them is
         the part that can be missing. */
      console.warn('[chart] could not render:', err && err.message);
      Utils._chartUnavailable(el);
      return null;
    }
  },

  /* Said in place of the chart, rather than leaving the hole. */
  _chartUnavailable(el) {
    try {
      if (!el.parentElement || el.dataset.chartFallback) return;
      el.dataset.chartFallback = '1';
      const note = document.createElement('div');
      note.className = 'chart-unavailable';
      note.setAttribute('role', 'status');
      note.style.cssText = 'display:flex;align-items:center;justify-content:center;'
        + 'min-height:120px;padding:18px;text-align:center;font-size:0.8rem;'
        + 'color:var(--text-muted,#6b7280);line-height:1.5';
      note.textContent = 'This chart could not load. The figures it draws are '
        + 'on this page as numbers.';
      el.style.display = 'none';
      el.parentElement.insertBefore(note, el);
    } catch (_) { /* a fallback that throws is worse than no fallback */ }
  },

  /* Abbreviated Rand for compact tiles — R61,1M, R1,2B, R950K.
     The decimal separator is a comma here too: a tile reading R61.1M beside
     a figure reading R61 100 000,00 is the same inconsistency in miniature. */
  randShort(amount) {
    const n = Number(amount) || 0;
    const one = v => v.toFixed(1).replace('.', ',');
    if (n >= 1e9)  return 'R' + one(n / 1e9) + 'B';
    if (n >= 1e6)  return 'R' + one(n / 1e6) + 'M';
    if (n >= 1e3)  return 'R' + one(n / 1e3) + 'K';
    return 'R' + n.toFixed(0);
  },


  /* ─────────────────────────────────────────────────────────────────────
     RETURNS EARNED — the single definition.

     This figure was previously derived independently on every surface, so
     the app, the statement and the admin console each showed a different
     number for the same money. They disagreed on both the formula and the
     field names, and drifted further apart with every edit.

     Precedence, most authoritative first:
       1. cancelled            → 0, nothing was earned
       2. recorded actual      → actual_return, the realised figure written
                                 back when the investment closed
       3. posted pool rate     → amount × pool_actual_rate. Returns are posted
                                 by setting the pool's actual_rate, which the
                                 server joins onto each investment; the
                                 per-investment annual_rate is commonly 0.
       4. recorded expectation → expected_return
       5. per-investment rate  → amount × annual_rate

     Accepts both the raw DB names (actual_return, expected_return) and the
     portal's normalised aliases (…_amount), because admin reads the former
     and the portal rewrites to the latter in loadPortalData.
     ───────────────────────────────────────────────────────────────────── */
  investmentReturn(inv) {
    if (!inv || inv.status === 'cancelled') return 0;
    const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    const pick = (a, b) => (inv[a] != null ? inv[a] : inv[b]);

    const amount = num(inv.amount);
    const actual = num(pick('actual_return', 'actual_return_amount'));
    if (actual > 0) return actual;

    const rate = num(inv.pool_actual_rate);
    if (rate > 0) return amount * rate;

    const expected = num(pick('expected_return', 'expected_return_amount'));
    if (expected > 0) return expected;

    return amount * num(pick('annual_rate', 'expected_return_rate'));
  },

  /* The declared return, or null when nothing has been declared yet.

     investmentReturn above always answers with a number, falling back to the
     target rate quoted when the investment was taken out. That is right for
     totals, but wrong for telling a client what they have actually earned: a
     projection shown as an earned figure is a promise nobody made.

     Only the first two steps of that precedence count as posted — an explicit
     actual_return, or the pool's actual_rate joined on as pool_actual_rate.
     Returns are posted while the pool is still active, not at maturity, so
     this is what makes them visible on an investment that has not closed.

     Returning null rather than zero lets callers tell "nothing posted yet"
     from "posted, and it was zero". */
  postedReturn(inv) {
    if (!inv || inv.status === 'cancelled') return null;
    const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };

    const amount = num(inv.amount);
    const actual = num(inv.actual_return != null ? inv.actual_return : inv.actual_return_amount);
    if (actual > 0) return { amount: actual, rate: amount > 0 ? actual / amount : 0 };

    const rate = num(inv.pool_actual_rate);
    if (rate > 0) return { amount: amount * rate, rate };

    return null;
  },

  /* The rate to show for an investment, and whether it is a real return or
     still a target.

     Three fields, three different meanings, and it matters which wins:

       investments.annual_rate      the CONTRACTED rate — a target
       investments.actual_return    the realised rand amount, written at payout
       investment_pools.actual_rate the posted achieved rate, set at pool level

     payoutInvestment writes actual_return and never touches annual_rate, so
     annual_rate is a target for the whole life of the investment. A posted
     return therefore has to outrank it: a pool that has declared 2.13% is
     showing what was earned, while the investment's 13.00% is still only what
     was promised. The pool card has always said "Achieved" in that case; this
     list said 13.00%, and the two disagreed about the same investment.

     Returns are posted while a pool is still running, not at maturity, so this
     applies to active investments too.

     Postgres returns NUMERIC as a string, so a zero rate arrives as "0.0000",
     which is truthy — `rate ? pct(rate) : '—'` renders a confident 0.00%.
     Every comparison here is numeric for that reason.

     Returns null when there is no figure at all, so a caller can show a dash
     and mean it. */
  rateBasis(inv) {
    if (!inv) return null;
    const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };

    // 1. What this investment actually earned, if it has been paid out.
    const amount = num(inv.amount);
    const actual = num(inv.actual_return != null ? inv.actual_return : inv.actual_return_amount);
    if (actual > 0 && amount > 0) return { rate: actual / amount, posted: true };

    // 2. What the pool posted. Supersedes the contracted target.
    const poolActual = num(inv.pool_actual_rate);
    if (poolActual > 0) return { rate: poolActual, posted: true };

    // 3. What was promised.
    const target = num(inv.annual_rate != null ? inv.annual_rate : inv.expected_return_rate);
    if (target > 0) return { rate: target, posted: false };

    return null;
  },

  /* The rate alone, for callers that only render a number. */
  effectiveRate(inv) {
    const b = Utils.rateBasis(inv);
    return b ? b.rate : null;
  },

  /* One cell, rendered the same way everywhere: the figure, tinted purple and
     labelled when it is a posted return rather than a target. */
  /* How a rate should be suffixed.

     investment_pools.actual_rate is the return achieved FOR THE POOL'S PERIOD
     — for every product, not per annum and not prorated over term_months. The
     contracted annual_rate is the opposite: an annual figure. Appending
     "p.a." to both was telling an investor that a 2.13% five-month return was
     an annual one, which understates it by well over half.

     Returns '' for a posted rate rather than inventing an annualised number:
     annualising needs an exact day count and a convention nobody has chosen,
     and a wrong precise figure is worse than an honest unqualified one. */
  rateSuffix(inv) {
    const b = Utils.rateBasis(inv);
    if (!b) return '';
    return b.posted ? '' : ' p.a.';
  },

  /* The rate with the right qualifier attached. One definition, so the tile,
     the modal and the statement cannot label the same number differently. */
  rateLabel(inv) {
    const b = Utils.rateBasis(inv);
    if (!b) return '—';
    return Utils.pct(b.rate) + Utils.rateSuffix(inv) + (b.posted ? ' for the period' : '');
  },

  rateCell(inv) {
    const b = Utils.rateBasis(inv);
    if (!b) return '<span title="No rate on the investment and none posted on the pool">—</span>';
    const title = b.posted
      ? 'Return achieved — posted on the pool, supersedes the contracted rate'
      : 'Target return — contracted rate, nothing posted yet';
    return `<span style="color:${b.posted ? '#eda5ff' : '#22c55e'}" title="${title}">${Utils.pct(b.rate)}</span>`;
  },

  /* What a maturity instruction actually means, in words and figures.

     The admin detail view rendered the raw enum — "PAYOUT_CUSTOM" — which says
     the client wants a custom amount but not what the amount is, nor what
     happens to the rest. For a switch it named no product. Those are the two
     instructions where the enum alone is useless.

     Returns { label, detail, payout, remainder } where payout/remainder are
     numbers or null when not yet knowable (no posted return means the total is
     still an estimate). */
  maturityPlan(inv, productLabel) {
    if (!inv) return null;
    const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    /* What the engine will DO, not what the column says. On a payout-only
       product they can differ — an Ethical & Interest-Free holding carrying
       'reinvest' from before the rule still settles in cash — and this panel
       is the one staff read to know what is about to happen to the money. */
    const instr = Utils.isPayoutOnlyProduct(inv.product_type)
      ? 'payout_all'
      : (inv.maturity_instruction || 'pending');

    const capital = num(inv.amount);
    const rate    = Utils.effectiveRate(inv);
    // Only a posted rate gives a real total; otherwise the value at maturity
    // is a target, and saying "remainder R X" against a target would be a
    // figure nobody has committed to.
    const total   = rate != null ? capital * (1 + rate) : null;
    const custom  = num(inv.custom_payout_amount);
    const target  = productLabel || inv.switch_product_type || null;

    const LABELS = {
      pending:        'Awaiting instruction',
      reinvest:       'Reinvest',
      payout_all:     'Pay out all',
      payout_return:  'Pay out returns only',
      payout_custom:  'Custom payout',
      switch_product: 'Switch product',
      custom_switch:  'Custom payout & switch',
      switch_amount:  'Switch an amount, reinvest the rest',
    };
    const label = LABELS[instr] || String(instr).replace(/_/g, ' ');

    const plan = { label, detail: '', payout: null, remainder: null };

    switch (instr) {
      case 'payout_all':
        plan.payout = total;
        plan.detail = total != null ? `Capital and returns paid out — ${Utils.rand(total)}` : 'Capital and returns paid out';
        break;
      case 'payout_return':
        plan.payout    = total != null ? total - capital : null;
        plan.remainder = capital;
        plan.detail    = total != null
          ? `${Utils.rand(total - capital)} paid out, ${Utils.rand(capital)} capital reinvested`
          : 'Returns paid out, capital reinvested';
        break;
      case 'reinvest':
        plan.remainder = total;
        plan.detail    = total != null ? `${Utils.rand(total)} rolled into the next pool` : 'Rolled into the next pool';
        break;
      case 'switch_product':
        plan.remainder = total;
        plan.detail    = target
          ? `${total != null ? Utils.rand(total) + ' ' : ''}switched into ${target}`
          : 'Switched into another product — none chosen yet';
        break;
      case 'payout_custom':
        plan.payout    = custom || null;
        plan.remainder = total != null && custom ? Math.max(0, total - custom) : null;
        plan.detail    = custom
          ? `${Utils.rand(custom)} paid out` + (plan.remainder != null ? `, ${Utils.rand(plan.remainder)} reinvested` : ', remainder reinvested')
          : 'Custom payout — no amount set yet';
        break;
      case 'custom_switch':
        plan.payout    = custom || null;
        plan.remainder = total != null && custom ? Math.max(0, total - custom) : null;
        plan.detail    = custom
          ? `${Utils.rand(custom)} paid out` +
            (plan.remainder != null ? `, ${Utils.rand(plan.remainder)}` : ', remainder') +
            (target ? ` switched into ${target}` : ' switched — no product chosen yet')
          : 'Custom payout & switch — no amount set yet';
        break;
      case 'switch_amount':
        /* The one instruction whose named amount goes into a PRODUCT rather
           than the wallet, so neither half is a payout — both stay invested.
           Describing it with plan.payout would put it in the "Paid to wallet"
           row and tell the client money is coming that is not. */
        plan.remainder = total;
        plan.detail    = custom
          ? (target ? `${Utils.rand(custom)} switched into ${target}` : `${Utils.rand(custom)} switched — no product chosen yet`) +
            (total != null ? `, ${Utils.rand(Math.max(0, total - custom))} reinvested where it is` : ', remainder reinvested where it is')
          : 'Switch an amount, reinvest the rest — no amount set yet';
        break;
      default:
        plan.detail = 'The client has not chosen what happens at maturity.';
    }
    return plan;
  },

  /* Same, aggregated over a set of investments — a client can hold several in
     one pool. The rate is the total posted return over the capital that
     actually earned it, so an investment still awaiting its posting does not
     drag the percentage down. */
  postedReturnTotal(list) {
    const posted = (list || []).map(i => ({ inv: i, p: Utils.postedReturn(i) })).filter(x => x.p);
    if (!posted.length) return null;
    const amount  = posted.reduce((s, x) => s + x.p.amount, 0);
    const capital = posted.reduce((s, x) => s + (parseFloat(x.inv.amount) || 0), 0);
    return { amount, rate: capital > 0 ? amount / capital : 0, count: posted.length };
  },

  /* Returns earned across a set of investments. Use this rather than a local
     reduce so every surface reports the same total.

     NOTE: this falls back to the contracted rate, so on an investment with
     nothing posted it answers with a PROJECTION. That is right for "what is
     this worth at maturity" and wrong for anything labelled earned or for
     portfolio value — use earnedReturns for those. */
  totalReturns(list) {
    return (Array.isArray(list) ? list : []).reduce((s, i) => s + Utils.investmentReturn(i), 0);
  },

  /* ─────────────────────────────────────────────────────────────────────
     EARNED vs TARGET — the two are not interchangeable.

     A target return is the benchmark the pool is aiming at. It belongs on the
     POOL, where a client sees it before investing. It is never shown against
     money already held — there is deliberately no helper here that sums
     targets across investments, because every caller of one would be wrong.

     An earned return is money actually declared: an investment's realised
     actual_return, or the rate posted on its pool. Only this moves portfolio
     value.

     Before these existed, one helper served both and the fallback chain
     reached the contracted rate, so a client who invested yesterday was told
     he had earned a full year's return and his portfolio value included it.
     ───────────────────────────────────────────────────────────────────── */

  /* Money actually declared. Always a number — 0 means nothing posted yet,
     which is a true statement about earnings. */
  earnedReturns(list) {
    return (Array.isArray(list) ? list : []).reduce((s, i) => {
      const p = Utils.postedReturn(i);
      return s + (p ? p.amount : 0);
    }, 0);
  },

  /* Every maturity instruction the server accepts, in words. The portal had
     its own map covering four of the six, so a client who chose a custom
     payout was shown the raw enum with the underscores swapped for spaces. */
  /* What kind of client this is: individual, business, trust or group.

     The SERVER owns turning the Firebase export's investorType into one of
     these — services/investorType.js, with the aliases and the reasoning.
     The browser only ever receives a canonical value, so it mirrors the four
     and their labels and nothing else; there is no second copy of the alias
     table to drift. A check asserts these four agree with the server's.

     'Not set' is a real state and reads as one. It is not the same as
     individual, and showing a dash would let somebody assume it was. */
  INVESTOR_TYPES: ['individual', 'business', 'trust', 'group'],

  INVESTOR_TYPE_LABELS: {
    individual: 'Individual', business: 'Business',
    trust: 'Trust', group: 'Group',
  },

  investorTypeLabel(value) {
    const v = String(value == null ? '' : value).toLowerCase().trim();
    return Utils.INVESTOR_TYPE_LABELS[v] || 'Not set';
  },

  INSTRUCTION_LABELS: {
    reinvest:       'Reinvest',
    payout_all:     'Pay out all',
    payout_return:  'Pay out returns only',
    payout_custom:  'Custom payout',
    switch_product: 'Switch product',
    custom_switch:  'Custom payout & switch',
  },

  /* ─── Opening a stored document ───────────────────────────────────────
     Factsheets, KYC documents and agreements are stored as base64 `data:`
     URLs. A browser will not open one of those the obvious ways, and both
     failures are silent:

       <a href="data:…">        Chrome has refused top-level navigation to
                                data: URLs since v60. The click does nothing
                                at all — no error, no tab.
       <iframe src="data:…">    refused by this platform's CSP, whose
                                frame-src is 'self' and Paystack. The frame
                                renders blank.

     Both were in the console at once, which is why factsheets were reported
     as "not opening OR opening blank" depending on which screen you were on.

     A blob: URL fixes the first — it is same-origin and navigable — and the
     CSP now admits blob: in frame-src for the second. data: is deliberately
     NOT admitted there: a data: frame can carry arbitrary HTML, which is a
     cross-site-scripting vector, while a blob this code created is not.

     Returns null for anything that is not http(s), data: or blob:, so a
     javascript: URL that reached the database cannot be turned into a link. */
  documentUrl(stored) {
    const raw = String(stored == null ? '' : stored).trim();
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw) || /^blob:/i.test(raw)) return raw;
    if (!/^data:/i.test(raw)) return null;
    try {
      const comma = raw.indexOf(',');
      if (comma < 0) return null;
      const header = raw.slice(0, comma);
      if (!/;base64$/i.test(header)) return null;
      /* The blob is built with a SAFE type, not the type the data URL claims.

         A blob URL inherits the origin that created it, so opening a blob of
         type text/html runs its script as this site. data:text/html;base64
         reaches here as readily as a PDF does, and the upload route only
         validates the mime when one is present — a row with no mime_type and
         a non-data file_url skips the check entirely, and nothing validates
         the KYC documents or anything already in the table.

         image/svg+xml is excluded for the same reason: an SVG is a document
         and can carry script. Anything not on the list still opens, as an
         octet-stream, which browsers download rather than render. */
      const claimed = ((header.match(/^data:([^;,]*)/i) || [])[1] || '').toLowerCase();
      const RENDERABLE = ['application/pdf', 'application/x-pdf', 'text/plain',
                          'image/png', 'image/jpeg', 'image/gif', 'image/webp'];
      const mime  = RENDERABLE.includes(claimed) ? claimed : 'application/octet-stream';
      const b64   = raw.slice(comma + 1);
      const bin   = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: mime }));
    } catch (_) { return null; }
  },

  /* Opens it in a new tab and returns whether it could. Revoked on a timer
     rather than immediately: the new tab has not finished reading the blob
     when this returns, and revoking early gives it an empty document — the
     same blank screen by another route. */
  openDocument(stored) {
    const url = Utils.documentUrl(stored);
    if (!url) return false;
    const w = window.open(url, '_blank', 'noopener');
    if (url.startsWith('blob:')) setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 60000);
    return !!w || url.startsWith('blob:');
  },

  instructionLabel(key) {
    if (!key || key === 'pending') return null;
    return Utils.INSTRUCTION_LABELS[key] || String(key).replace(/_/g, ' ');
  },

  /* Products that can only be settled in cash at maturity.

     Ethical & Interest-Free pools (product_type `eif_*`) are each a discrete
     contract — a murabaha sale, an ijara lease, a mudarabah venture — and are
     concluded when the underlying transaction concludes. There is nothing to
     roll into. Offering "reinvest" would enter a client into a NEW contract
     they never agreed, which is precisely what someone who will not take riba
     came here to avoid. So the only instruction is Payout All, and that is
     also what happens when they set none.

     Matched on the prefix, not on the three products that exist today, so a
     fourth EIF structure inherits the rule rather than quietly defaulting to
     reinvest.

     Mirrors server/services/maturityPolicy.js. A check asserts the two agree:
     a form offering an option the server refuses is a dead end. */
  isPayoutOnlyProduct(productType) {
    return /^eif(_|$)/i.test(String(productType == null ? '' : productType).trim());
  },

  /* Whether a maturity instruction is set, across the investments a client
     holds in one pool.

     'pending' counts as unset — it is the column's default, not a choice.

     The portal decided this with `new Set(...).size === 1`, which reports a
     pool as fully set when only one of three investments has an instruction:
     the other two contribute nothing to the set, so it still has one member.
     A client would be told their instruction was in place when most of the
     money had none. setCount vs total is what distinguishes those. */
  maturityInstructionState(group) {
    const list = (Array.isArray(group) ? group : [group]).filter(Boolean);
    const total = list.length;
    const set = list.filter(i => Utils.instructionLabel(i.maturity_instruction));
    const unique = [...new Set(set.map(i => i.maturity_instruction))];

    if (!total || !set.length)
      return { state: 'none', total, setCount: 0, instruction: null, label: 'No instruction set' };

    if (unique.length > 1)
      return { state: 'mixed', total, setCount: set.length, instruction: null,
               label: `Mixed — ${set.length} of ${total} set` };

    const instruction = unique[0];
    if (set.length < total)
      return { state: 'partial', total, setCount: set.length, instruction,
               label: `${Utils.instructionLabel(instruction)} — ${set.length} of ${total} set` };

    return { state: 'all', total, setCount: total, instruction,
             label: Utils.instructionLabel(instruction) };
  },

  /* ─────────────────────────────────────────────────────────────────────
     ORDERING HOLDINGS — soonest maturity first.

     The cards came out in whatever order the API returned, which is neither
     chronological nor stable, so the thing a client most needs to act on
     could sit anywhere on the page.

     Three buckets, because a plain ascending sort puts everything already
     matured at the top, ahead of what is actually coming up:

       0  still to mature  → ascending, soonest first
       1  already matured  → descending, most recent first
       2  no usable date   → last

     A missing or unparseable date yields NaN from Date, and NaN comparisons
     are all false, which makes a sort order arbitrary and unstable rather
     than merely wrong. Bucket 2 keeps those rows in one predictable place.
     ───────────────────────────────────────────────────────────────────── */
  maturitySortKey(inv, now) {
    const raw = inv && (inv.maturity_date || inv.end_date);
    const t = raw ? new Date(raw).getTime() : NaN;
    if (!Number.isFinite(t)) return { bucket: 2, time: 0 };

    // Maturity dates are date-only, so compare against the start of today —
    // something maturing today is still upcoming, not already past.
    const ref = Number.isFinite(now) ? now : Date.now();
    const startOfToday = Math.floor(ref / 86400000) * 86400000;

    return t >= startOfToday ? { bucket: 0, time: t } : { bucket: 1, time: -t };
  },

  /* Comparator for investments. Stable within a bucket. */
  byMaturity(a, b, now) {
    const ka = Utils.maturitySortKey(a, now);
    const kb = Utils.maturitySortKey(b, now);
    return ka.bucket !== kb.bucket ? ka.bucket - kb.bucket : ka.time - kb.time;
  },

  /* The same ordering over groups of investments — a client can hold several
     in one pool, and the group is placed by whichever matures first. */
  byGroupMaturity(ga, gb, now) {
    const earliest = g => (Array.isArray(g) ? g : [g])
      .map(i => Utils.maturitySortKey(i, now))
      .sort((x, y) => (x.bucket !== y.bucket ? x.bucket - y.bucket : x.time - y.time))[0]
      || { bucket: 2, time: 0 };
    const ka = earliest(ga), kb = earliest(gb);
    return ka.bucket !== kb.bucket ? ka.bucket - kb.bucket : ka.time - kb.time;
  },

  /* Portfolio value: capital at work, plus the wallet, plus what has actually
     been earned. One definition — it was computed five different ways across
     the portal, and two of them wrote the same element with different
     formulas, so the hero figure depended on which rendered last. */
  portfolioValue(investments, walletBalance) {
    const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    const list = Array.isArray(investments) ? investments : [];

    /* Active only.

       Capital leaves an investment on maturity by one of two routes: paid out
       to the wallet, or rolled into a new pool as a reinvestment. Either way it
       is already counted somewhere else — in wallet_balance, or as the active
       investment it became. The matured row is a record of what happened, not a
       second pile of money.

       This counted matured rows as held too, on the reasoning that a matured
       investment awaiting payout is still owed. That is true in isolation and
       wrong in aggregate: rollover is the normal path here, so every rolled-over
       investment was counted twice. One real portfolio showed R392,320.45
       against R35,593.23 of active capital, R9.46 in the wallet and R17,475.49
       earned — R339,242.27 of double-counted capital. */
    const held = list.filter(i => i && i.status === 'active');

    const capital = held.reduce((s, i) => s + num(i.amount), 0);
    return capital + num(walletBalance) + Utils.earnedReturns(held);
  },


  /* ─────────────────────────────────────────────────────────────────────
     MATURITY OUTCOME — what happens to this investment on its maturity date.

     Missing or 'pending' means no instruction was given, and the default is
     automatic reinvestment for another full term. That is the highest-stakes
     default in the product, so it is stated explicitly rather than left blank.
     Instructions close at 5pm on the maturity date.
     ───────────────────────────────────────────────────────────────────── */
  maturityOutcome(inv) {
    const raw = (inv && inv.maturity_instruction) || 'pending';
    const map = {
      payout_all:    { label: 'Pays out in full',       decided: true  },
      payout_return: { label: 'Returns paid out',       decided: true  },
      payout_custom: { label: 'Custom payout',          decided: true  },
      reinvest:      { label: 'Reinvests',              decided: true  },
      switch_product:{ label: 'Switches product',       decided: true  },
      custom_switch: { label: 'Custom switch',          decided: true  },
      pending:       { label: 'Will auto-reinvest',     decided: false },
    };
    return map[raw] || map.pending;
  },

  /* Urgency of a maturity date, for colour and emphasis.
     'due' 0 days · 'urgent' 1-2 · 'soon' 3-7 · 'later' beyond · null undated */
  maturityUrgency(days) {
    if (days == null) return null;
    if (days <= 0) return 'due';
    if (days <= 2) return 'urgent';
    if (days <= 7) return 'soon';
    return 'later';
  },

  /* True when the viewer has asked for reduced motion. Consulted before any
     animated count-up or chart transition; also stops a screen reader being fed
     every intermediate frame of an animating balance. */
  reducedMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch (_) { return false; }
  },

  /* Format percentage */
  pct(rate, decimals = 2) {
    return (Number(rate) * 100).toFixed(decimals) + '%';
  },

  /* Format date.
     - Pure date strings (YYYY-MM-DD) are parsed as LOCAL midnight so a date
       like 2026-07-31 isn't shifted to 30 Jul by the UTC-midnight/SAST bug.
     - Full timestamps (contain T or Z) are passed to new Date() normally so
       the UTC value is converted to local time correctly
       (e.g. 2026-07-30T22:00:00Z → 31 Jul SAST). */
  date(str) {
    if (!str) return '—';
    const s = String(str);
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s);
    return d.toLocaleDateString('en-ZA', {
      day: '2-digit', month: 'short', year: 'numeric'
    });
  },

  /* ── When a transaction happened, and when an investment started ──────────
   *
   * `created_at` is when the ROW was written. `transaction_date` is when the
   * money moved. They are usually within a second of each other and are wildly
   * different on a migrated ledger: a batch import stamps every row it writes
   * with the same created_at, so a deposit made in 2023 reads as having
   * happened on the day of the migration.
   *
   * Both orderings were in use across the platform — `transaction_date ||
   * created_at` in some places, `created_at || transaction_date` in others —
   * so one ledger row showed two different dates depending on the screen, and
   * the CSV export showed a third. This is the answer, in one place, and the
   * server's statement queries already agree with it:
   *   COALESCE(transaction_date, created_at) AS txn_date
   */
  txnDate(t) {
    if (!t) return null;
    return t.txn_date || t.transaction_date || t.created_at || null;
  },

  /* The same question for an investment. start_date is the day the money went
     to work; investment_date is what some imports carry instead. */
  invDate(i) {
    if (!i) return null;
    return i.start_date || i.investment_date || i.created_at || null;
  },

  /* ── Dates for a CSV ──────────────────────────────────────────────────────
   *
   * ISO, and empty when there is nothing — not the em-dash Utils.date() draws
   * for a screen, which a spreadsheet reads as text and a filter as a value.
   *
   * ISO also because a CSV date is parsed by whatever opens it. 04/09/2026 is
   * the 4th of September here and the 9th of April in a US locale, and Excel
   * decides which without asking: a ledger exported for a reconciliation can
   * come back with a third of its rows silently moved. 2026-09-04 cannot be
   * read two ways, and it sorts correctly as text.
   *
   * en-CA is the shortest route to YYYY-MM-DD that still formats in the
   * viewer's own timezone — toISOString() would render a 01:30 SAST
   * transaction as the previous day. */
  csvDate(v) {
    if (!v) return '';
    const d = new Date(v);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA');
  },

  /* The time beside it. A day's movements exported as an unordered block
     cannot be reconciled against a bank statement line by line. */
  csvTime(v) {
    if (!v) return '';
    const d = new Date(v);
    return isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  },

  /* Format datetime */
  datetime(str) {
    if (!str) return '—';
    return new Date(str).toLocaleString('en-ZA', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  },

  /* Relative time */
  timeAgo(str) {
    if (!str) return '—';
    const diff = Date.now() - new Date(str).getTime();
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    return Utils.date(str);
  },

  /* Initials from name */
  initials(name) {
    if (!name) return '?';
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
  },

  /* Product color/icon cache — populated from GET /api/products so admin changes flow everywhere */
  _productCache: {},
  setProductCache(products) {
    if (!Array.isArray(products)) return;
    products.forEach(p => { if (p.product_type) this._productCache[p.product_type] = p; });
  },

  /* Product display info — checks API cache first, falls back to static map */
  productInfo(type) {
    const map = {
      cattle:         { label: 'Cattle Investment',       icon: 'fa-cow',        color: '#fec24f', badgeClass: 'badge--gold' },
      solar:          { label: 'Solar Investment',        icon: 'fa-solar-panel', color: '#65ed00', badgeClass: 'badge--green' },
      solar_7yr:      { label: 'Solar Investment (7yr)',  icon: 'fa-solar-panel', color: '#65ed00', badgeClass: 'badge--green' },
      solar_6yr:      { label: 'Solar Investment (6yr)',  icon: 'fa-solar-panel', color: '#65ed00', badgeClass: 'badge--green' },
      solar_5yr:      { label: 'Solar Investment (5yr)',  icon: 'fa-solar-panel', color: '#65ed00', badgeClass: 'badge--green' },
      short_term:     { label: 'Short Term Investment',   icon: 'fa-bolt',        color: '#ff5229', badgeClass: 'badge--orange' },
      smme:           { label: 'Short Term Investment',   icon: 'fa-bolt',        color: '#ff5229', badgeClass: 'badge--orange' },
      delivery_bikes: { label: 'Delivery Bikes',          icon: 'fa-motorcycle',  color: '#fec24f', badgeClass: 'badge--orange' },
      delivery_bike:  { label: 'Delivery Bikes',          icon: 'fa-motorcycle',  color: '#fec24f', badgeClass: 'badge--orange' },
      cattle_12j:     { label: '12J Cattle Investment',   icon: 'fa-cow',         color: '#fec24f', badgeClass: 'badge--gold'   },
      ilobola:        { label: 'iLobola',                 icon: 'fa-heart',       color: '#eda5ff', badgeClass: 'badge--purple' },
      gridfarmer:     { label: 'GridFarmer',              icon: 'fa-seedling',    color: '#65ed00', badgeClass: 'badge--green'  },
      other:          { label: 'Other',                   icon: 'fa-circle',      color: '#656565', badgeClass: 'badge--gray' },
    };
    const KNOWN_CI = new Set(['cattle','solar','solar_5yr','solar_6yr','solar_7yr','short_term','smme','delivery_bike','delivery_bikes','cattle_12j','ilobola','gridfarmer']);
    /* `delivery_bikes` has no entry in the map above, so a pool carrying the
       plural fell to the Other fallback and was labelled with its own raw
       product_type and a grey circle. Resolved to the singular before lookup;
       the KNOWN_CI set still lists both because it is asked about the stored
       value, not this one. */
    const _t = (typeof svcCanonProductType === 'function') ? svcCanonProductType(type) : type;
    const base = map[_t] || { label: type || 'Other', icon: 'fa-circle', color: '#656565', badgeClass: 'badge--gray' };
    /* The cache is keyed by whatever the products table calls it — the
       singular — so it is looked up by the canonical name too. */
    const cached = this._productCache[_t] || this._productCache[type];
    if (!cached) return base;
    return {
      ...base,
      label:      cached.label      || base.label,
      icon:       cached.icon       || base.icon,
      color:      KNOWN_CI.has(type) ? base.color : (cached.color || base.color),
      badgeClass: cached.badge_class || base.badgeClass,
    };
  },

  ciProductPalette: ['#fec24f', '#ff5229', '#ffe86a', '#ffb782', '#fec24f', '#eda5ff', '#65ed00', '#0096ff', '#656565', '#303030'],

  productColor(product) {
    const type = (product && product.product_type) || product;
    const KNOWN = ['cattle', 'solar', 'solar_5yr', 'solar_6yr', 'solar_7yr', 'short_term', 'smme', 'delivery_bike', 'delivery_bikes', 'cattle_12j', 'ilobola'];
    if (KNOWN.includes(type)) return this.productInfo(type).color;
    if (product && product.color) return product.color;
    return this.productInfo(type).color;
  },

  /* Status badge HTML */
  statusBadge(status) {
    const map = {
      active:           ['badge--green',  'Active'],
      open:             ['badge--green',  'Open'],
      filling:          ['badge--blue',   'Filling'],
      approved:         ['badge--green',  'Approved'],
      completed:        ['badge--green',  'Completed'],
      paid_out:         ['badge--purple', 'Matured'],   // merged into Matured
      matured:          ['badge--purple', 'Matured'],
      pending:          ['badge--orange', 'Pending'],
      pending_fica:     ['badge--orange', 'Pending FICA'],
      fica_submitted:   ['badge--blue',   'FICA Submitted'],
      submitted:        ['badge--blue',   'Submitted'],
      under_review:     ['badge--blue',   'Under Review'],
      processing:       ['badge--blue',   'Processing'],
      in_progress:      ['badge--blue',   'In Progress'],
      waiting_investor: ['badge--orange', 'Waiting'],
      suspended:        ['badge--red',    'Suspended'],
      rejected:         ['badge--red',    'Rejected'],
      failed:           ['badge--red',    'Failed'],
      closed:           ['badge--gray',   'Closed'],
      reinvested:       ['badge--purple', 'Reinvested'],
      fica_approved:    ['badge--green',  'FICA Approved'],
      resolved:         ['badge--gray',   'Resolved'],
      draft:            ['badge--gray',   'Draft'],
      cancelled:        ['badge--red',    'Cancelled'],
      verified:         ['badge--green',  'Verified'],
      expired:          ['badge--orange', 'Expired'],
      onboarding:       ['badge--blue',   'Onboarding'],
      inactive:         ['badge--gray',   'Inactive'],
      paid:             ['badge--green',  'Paid'],
      overdue:          ['badge--red',    'Overdue'],
      accrued:          ['badge--blue',   'Accrued'],
      collected:        ['badge--green',  'Collected'],
      waived:           ['badge--gray',   'Waived'],
    };
    const [cls, label] = map[status] || ['badge--gray', status];
    return `<span class="badge ${cls}" style="text-transform:uppercase;letter-spacing:0.04em">${label}</span>`;
  },

  /* FICA/KYC status badge — handles both internal values and external provider values */
  ficaBadge(status) {
    const FICA_LABEL = {
      // Internal canonical values
      approved:    ['badge--green',  '<i class="fa-solid fa-shield-check" style="margin-right:4px"></i>KYC Verified'],
      verified:    ['badge--green',  '<i class="fa-solid fa-shield-check" style="margin-right:4px"></i>KYC Verified'],
      rejected:    ['badge--red',    'Rejected'],
      submitted:   ['badge--blue',   'Pending Review'],
      in_progress: ['badge--blue',   'Pending Review'],
      pending:     ['badge--orange', 'Pending Review'],
      not_started: ['badge--gray',   'No FICA Uploaded'],
      // External / Firebase-imported capitalised values
      Approved:    ['badge--green',  '<i class="fa-solid fa-shield-check" style="margin-right:4px"></i>KYC Verified'],
      Verified:    ['badge--green',  '<i class="fa-solid fa-shield-check" style="margin-right:4px"></i>KYC Verified'],
      Unverified:  ['badge--gray',   'No FICA Uploaded'],
      Outstanding: ['badge--orange', 'Pending Review'],
      Pending:     ['badge--orange', 'Pending Review'],
      Declined:    ['badge--red',    'Rejected'],
    };
    const [cls, label] = FICA_LABEL[String(status || '').trim()] || ['badge--gray', 'No FICA Uploaded'];
    return `<span class="badge ${cls}" style="text-transform:uppercase;letter-spacing:0.04em">${label}</span>`;
  },

  /* Priority badge */
  priorityBadge(priority) {
    const map = {
      low:    'badge--gray',
      medium: 'badge--blue',
      high:   'badge--orange',
      urgent: 'badge--red',
    };
    return `<span class="badge ${map[priority] || 'badge--gray'}">${priority}</span>`;
  },

  /* Generate ID */
  genId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  },

  /* Debounce */
  debounce(fn, ms = 300) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  },

  /* Pool fill percentage — prefer live_raised from server aggregation */
  poolFillPct(pool) {
    if (!pool.target_amount) return 0;
    const raised = pool.live_raised ?? pool.raised_amount ?? 0;
    return Math.min(100, Math.round((raised / pool.target_amount) * 100));
  },

  /* Days remaining — treats a date-only string (YYYY-MM-DD) as expiring at
     23:58 local time on that day so pools stay open all day until close. */
  daysRemaining(dateStr) {
    if (!dateStr) return null;
    let d;
    if (typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      // If end_date is today's local date return 0 so callers show "Closing today".
      // Math.ceil on a sub-day fraction would otherwise return 1 all day.
      const now = new Date();
      const todayStr = now.getFullYear() + '-' +
        String(now.getMonth() + 1).padStart(2, '0') + '-' +
        String(now.getDate()).padStart(2, '0');
      if (dateStr === todayStr) return 0;
      // Use local-date constructor — new Date('YYYY-MM-DD') parses as UTC midnight
      // which shifts the calendar day backward in UTC+ zones like SAST.
      const [y, mo, dy] = dateStr.split('-').map(Number);
      d = new Date(y, mo - 1, dy, 23, 58, 0, 0);
    } else {
      d = new Date(dateStr);
    }
    const diff = d - Date.now();
    return Math.max(0, Math.ceil(diff / 86400000));
  },

  /* Is this pool targeting a closing DATE rather than a goal AMOUNT? */
  poolIsDateTarget(pool) {
    return (pool && pool.target_type) === 'date';
  },

  /* Date-target fill — fraction of the open→close window that has elapsed (0–100).
     Used to show a countdown progress bar for date-targeted pools. */
  poolDateProgressPct(pool) {
    const end   = pool && pool.end_date ? new Date(pool.end_date).getTime() : null;
    if (!end) return 0;
    const now   = Date.now();
    const start = pool.start_date ? new Date(pool.start_date).getTime() : null;
    if (!start || start >= end) return now >= end ? 100 : 0;
    if (now <= start) return 0;
    if (now >= end)   return 100;
    return Math.min(100, Math.max(0, Math.round((now - start) / (end - start) * 100)));
  }
};

/* ═══════════════════════════════════════════════
   TOAST SYSTEM
   ═══════════════════════════════════════════════ */
const Toast = {
  container: null,
  init() {
    this.container = document.createElement('div');
    this.container.className = 'toast-container';
    /* Toasts are the primary feedback channel — every confirmation and every
       failure arrives here — and until now they announced nothing to a screen
       reader. polite so routine confirmations wait for a pause; individual
       error toasts carry role="alert" below, which interrupts. */
    this.container.setAttribute('aria-live', 'polite');
    this.container.setAttribute('aria-atomic', 'false');
    document.body.appendChild(this.container);
  },
  show(message, type = 'info', duration, opts = {}) {
    const defaults = { success: 6500, error: 12000, warning: 8000, info: 4000 };
    const ms = duration ?? defaults[type] ?? 4000;
    if (!this.container) this.init();
    const existing = this.container.querySelectorAll('.toast');
    if (existing.length >= 4) existing[0].remove();
    const icons = { success: 'fa-check-circle', error: 'fa-circle-xmark', info: 'fa-circle-info', warning: 'fa-triangle-exclamation' };
    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    // Failures should not wait for a pause in speech.
    if (type === 'error' || type === 'warning') toast.setAttribute('role', 'alert');
    const icon = document.createElement('i');
    icon.className = `fa-solid ${icons[type] || icons.info}`;
    const msg = document.createElement('span');
    msg.className = 'toast__msg';
    msg.textContent = message;
    toast.append(icon, msg);
    let timer;
    const startTimer = () => {
      timer = setTimeout(() => {
        toast.style.animation = 'none';
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(100%)';
        toast.style.transition = '0.3s ease';
        setTimeout(() => toast.remove(), 300);
      }, ms);
    };
    if (opts.action) {
      const actionBtn = document.createElement('button');
      actionBtn.style.cssText = 'background:none;border:1px solid currentColor;cursor:pointer;color:inherit;opacity:0.9;margin-left:10px;padding:2px 10px;font-size:0.76rem;border-radius:4px;line-height:1.5;font-weight:700;white-space:nowrap;flex-shrink:0';
      actionBtn.textContent = opts.action.label;
      actionBtn.addEventListener('click', () => { clearTimeout(timer); toast.remove(); opts.action.callback(); });
      toast.appendChild(actionBtn);
    }
    const dismiss = document.createElement('button');
    dismiss.setAttribute('style', 'background:none;border:none;cursor:pointer;color:inherit;opacity:0.5;margin-left:6px;padding:0 2px;font-size:0.9rem;line-height:1;flex-shrink:0');
    dismiss.title = 'Dismiss';
    dismiss.textContent = '×';
    dismiss.addEventListener('click', () => { clearTimeout(timer); toast.remove(); });
    toast.appendChild(dismiss);
    toast.addEventListener('mouseenter', () => clearTimeout(timer));
    toast.addEventListener('mouseleave', () => startTimer());
    this.container.appendChild(toast);
    startTimer();
  },
  success: (msg, ms, opts) => Toast.show(msg, 'success', ms, opts),
  error:   (msg, ms, opts) => Toast.show(msg, 'error',   ms, opts),
  info:    (msg, ms, opts) => Toast.show(msg, 'info',     ms, opts),
  warning: (msg, ms, opts) => Toast.show(msg, 'warning',  ms, opts),
  warn:    (msg, ms, opts) => Toast.show(msg, 'warning',  ms, opts),
  action:  (msg, label, callback, type = 'success') => Toast.show(msg, type, 8000, { action: { label, callback } }),
};

/* ═══════════════════════════════════════════════
   MODAL SYSTEM
   ═══════════════════════════════════════════════ */
const Modal = {
  _prevFocus: null,
  _trapHandler: null,
  open(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add('open');
    document.body.style.overflow = 'hidden';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    Modal._prevFocus = document.activeElement;
    const focusable = el.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (focusable[0]) focusable[0].focus();
    // Focus trap
    Modal._trapHandler = (e) => {
      if (e.key !== 'Tab') return;
      const items = [...el.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    el.addEventListener('keydown', Modal._trapHandler);
  },
  close(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('open');
    document.body.style.overflow = '';
    el.removeAttribute('role');
    el.removeAttribute('aria-modal');
    if (Modal._trapHandler) { el.removeEventListener('keydown', Modal._trapHandler); Modal._trapHandler = null; }
    if (Modal._prevFocus) { Modal._prevFocus.focus(); Modal._prevFocus = null; }
  },
  closeAll() {
    document.querySelectorAll('.modal-overlay.open').forEach(m => {
      m.classList.remove('open');
    });
    document.body.style.overflow = '';
  },
  openInline(html) {
    let el = document.getElementById('_inlineModal');
    if (!el) {
      el = document.createElement('div');
      el.id = '_inlineModal';
      el.className = 'modal-overlay';
      el.addEventListener('click', function(e) { if (e.target === el) Modal.close('_inlineModal'); });
      document.body.appendChild(el);
    }
    el.innerHTML = `<div class="modal" style="max-width:460px">${html}</div>`;
    Modal.open('_inlineModal');
  }
};

/* ─── Global ESC to close modals ─── */
document.addEventListener('keydown', e => { if (e.key === 'Escape') Modal.closeAll(); });
