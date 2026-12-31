/* ═══════════════════════════════════════════════
   SV CAPITAL — Portal core
   Shared by the web portal (portal/js/portal.js) and the native app
   (mobile/src/js/portal.js). Both used to carry their own copy of every
   function in here; the copies drifted, and the drift shipped bugs.

   Only function declarations live here — nothing runs at load. Top-level
   state (PORTAL, constants, IIFEs) stays in the platform files, which run
   after this one, so a function defined here sees that state by the time it
   is called.

   Loaded before portal.js on both surfaces. Do not add executable statements.
   ═══════════════════════════════════════════════ */

'use strict';

function _relativeAge(ts) {
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1)  return 'a moment ago';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24)  return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return `on ${new Date(ts).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

function _staleBannerEl() {
  let el = document.getElementById('staleDataBanner');
  if (el) return el;
  const host = document.querySelector('main.page-content');
  if (!host) return null;
  el = document.createElement('div');
  el.id = 'staleDataBanner';
  el.className = 'stale-banner';
  // role=status so the notice is announced without stealing focus mid-task.
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.hidden = true;
  host.insertBefore(el, host.firstChild);
  return el;
}

function showStaleDataNotice() {
  // Nothing cached means the tables already show their own "could not reach
  // server" row — a second warning about stale figures would be untrue.
  if (!_cacheStampedAt) return;
  const el = _staleBannerEl();
  if (!el) return;
  el.innerHTML = `
    <i class="fa-solid fa-triangle-exclamation stale-banner__icon" aria-hidden="true"></i>
    <span class="stale-banner__text">These figures were last updated <strong>${_esc(_relativeAge(_cacheStampedAt))}</strong> — we couldn't reach the server, so they may be out of date.</span>
    <button type="button" class="stale-banner__retry" onclick="retryPortalRefresh(this)">Try again</button>`;
  el.hidden = false;
}

function clearStaleDataNotice() {
  const el = document.getElementById('staleDataBanner');
  if (el) el.hidden = true;
}

async function retryPortalRefresh(btn) {
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i> Checking…';
  }
  try {
    await loadPortalData();
  } finally {
    // loadPortalData clears the notice itself on success. If it failed it has
    // already re-shown it, which rebuilds this button — so only restore the
    // label when the node is somehow still ours.
    if (btn && btn.isConnected) {
      btn.disabled = false;
      btn.textContent = 'Try again';
    }
  }
}

function _showPartnerModal(name) {
  const p = PARTNER_PROFILES[name];
  if (!p) return;
  document.getElementById('pip-modal')?.remove();
  const vid = p.youtubeId ? `<a href="https://www.youtube.com/watch?v=${p.youtubeId}" target="_blank" rel="noopener" style="display:block;position:relative;border-radius:10px;overflow:hidden;margin-bottom:14px;text-decoration:none"><img src="https://img.youtube.com/vi/${p.youtubeId}/mqdefault.jpg" style="width:100%;display:block" loading="lazy"><span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.4)"><i class="fa-solid fa-play" style="font-size:2rem;color:#fff"></i></span></a>` : '';
  const el = document.createElement('div');
  el.id = 'pip-modal';
  el.innerHTML = `<div id="pip-modal-bd" style="position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:99998;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(6px)"><div style="background:#1c1c1e;border:1px solid rgba(255,255,255,.15);border-radius:18px;padding:24px 22px;max-width:360px;width:100%;position:relative;max-height:88vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,.8)"><button onclick="document.getElementById('pip-modal').remove()" style="position:absolute;top:14px;right:14px;background:rgba(255,255,255,.1);border:none;border-radius:50%;width:30px;height:30px;cursor:pointer;color:rgba(255,255,255,.8);display:flex;align-items:center;justify-content:center;font-size:.9rem;line-height:1"><i class="fa-solid fa-xmark"></i></button><div style="font-weight:700;font-size:1.05rem;color:#fff;margin-bottom:3px;padding-right:36px">${_esc(name)}</div><div style="font-size:.75rem;color:#eda5ff;margin-bottom:14px;line-height:1.45">${_esc(p.tagline)}</div>${vid}<p style="font-size:.8rem;color:rgba(255,255,255,.8);line-height:1.65;margin:0 0 16px">${_esc(p.profile)}</p><a href="${_safeUrl(p.website)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:7px;font-size:.8rem;color:#eda5ff;text-decoration:none;border:1px solid rgba(237,165,255,.3);border-radius:20px;padding:7px 16px"><i class="fa-solid fa-arrow-up-right-from-square"></i> Visit website</a></div></div>`;
  document.body.appendChild(el);
  document.getElementById('pip-modal-bd').addEventListener('click', e => { if (e.target === e.currentTarget) el.remove(); });
  const _onKey = e => { if (e.key === 'Escape') { el.remove(); document.removeEventListener('keydown', _onKey); } };
  document.addEventListener('keydown', _onKey);
}

function _partnerInfoBtn(name) {
  if (!PARTNER_PROFILES[name]) return '';
  return `<button type="button" onclick="_showPartnerModal('${_esc(name)}')" aria-label="About ${_esc(name)}" style="background:none;border:none;cursor:pointer;padding:0 4px;color:inherit;opacity:.55;font-size:.85em;vertical-align:middle;line-height:1;transition:color .15s,opacity .15s" onmouseenter="this.style.color='#eda5ff';this.style.opacity='1'" onmouseleave="this.style.color='';this.style.opacity='.55'"><i class="fa-solid fa-circle-info"></i></button>`;
}

function _partnerNameLink(name, display) {
  if (!PARTNER_PROFILES[name]) return _esc(display || name);
  return `<span onclick="_showPartnerModal('${_esc(name)}')" style="cursor:pointer;text-decoration:underline;text-decoration-style:dotted;text-underline-offset:2px" onmouseenter="this.style.color='#eda5ff'" onmouseleave="this.style.color=''">${_esc(display || name)}</span>`;
}

function _portalScopedKey(base) {
  return `${base}:${PORTAL.investor?.id || DEMO_INVESTOR_ID || 'guest'}`;
}

function _localGet(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}

function _localSet(key, value) {
  try { localStorage.setItem(key, value); } catch (_) {}
}

function _localRemove(key) {
  try { localStorage.removeItem(key); } catch (_) {}
}

function _setInlineMessage(id, msg, color = 'var(--text-muted)') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.style.color = color;
}

function _ensureTaskCompletionPanel() {
  let wrap = document.getElementById('taskCompletionPanel');
  if (wrap) return wrap;
  /* Sits under the welcome banner. It used to prefer #onboardingWizard, the
     Getting Started panel it duplicated — which has gone. */
  const anchor = document.getElementById('welcomeBanner');
  if (!anchor || !anchor.parentNode) return null;
  wrap = document.createElement('div');
  wrap.id = 'taskCompletionPanel';
  wrap.style.cssText = 'display:none;margin-bottom:20px';
  wrap.innerHTML = `
    <div class="panel" style="border:1px solid rgba(47,140,155,0.18);background:linear-gradient(135deg,rgba(47,140,155,0.05),rgba(254,194,79,0.04))">
      <div class="panel__header" style="align-items:flex-start;gap:12px;flex-wrap:wrap">
        <div>
          <span class="panel__title"><i class="fa-solid fa-list-check" style="color:#656565;margin-right:8px"></i>Action Centre</span>
          <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px">See the next best action to unlock deposits, investing, withdrawals and statements.</div>
        </div>
        <div id="taskCompletionMeta" style="margin-left:auto;font-size:0.74rem;font-weight:700;color:#656565"></div>
      </div>
      <div class="panel__body" id="taskCompletionBody"></div>
    </div>`;
  anchor.insertAdjacentElement('afterend', wrap);
  return wrap;
}

function _ensureProfileAssistUI() {
  const header = document.querySelector('#view-profile .panel .panel__header');
  const saveBtn = document.querySelector('button[onclick="saveProfile()"]');
  if (header && !document.getElementById('profileSaveMeta')) {
    const meta = document.createElement('div');
    meta.id = 'profileSaveMeta';
    meta.style.cssText = 'margin-left:auto;margin-right:10px;font-size:0.74rem;font-weight:700;color:var(--text-muted)';
    meta.textContent = 'Changes auto-save to this device until you submit.';
    if (saveBtn) header.insertBefore(meta, saveBtn);
    else header.appendChild(meta);
  }
  const email = document.getElementById('profEmail');
  if (email) {
    email.readOnly = true;
    email.setAttribute('aria-readonly', 'true');
    email.style.background = 'rgba(0,0,0,0.035)';
    email.style.cursor = 'not-allowed';
    email.title = 'Email changes are protected. Please contact support to update your login email.';
    if (!document.getElementById('profEmailHint')) {
      const hint = document.createElement('div');
      hint.id = 'profEmailHint';
      hint.style.cssText = 'margin-top:6px;font-size:0.72rem;color:var(--text-muted);line-height:1.45';
      hint.textContent = 'Email changes are protected for security. Contact support if you need to update your login address.';
      email.closest('.form-group')?.appendChild(hint);
    }
  }
}

function _ensureSupportAssistUI() {
  const subject = document.getElementById('tktSubject');
  const message = document.getElementById('tktMessage');
  if (!subject || !message) return;
  const panelBody = subject.closest('.panel__body');
  if (panelBody && !document.getElementById('supportDraftMeta')) {
    const meta = document.createElement('div');
    meta.id = 'supportDraftMeta';
    meta.style.cssText = 'margin-bottom:12px;padding:10px 12px;border-radius:10px;background:rgba(47,140,155,0.08);border:1px solid rgba(47,140,155,0.16);font-size:0.76rem;font-weight:700;color:#656565';
    meta.textContent = 'Drafts auto-save on this device so you can come back later.';
    panelBody.insertBefore(meta, panelBody.firstChild);
  }
  if (panelBody && !document.getElementById('supportTemplateRow')) {
    const row = document.createElement('div');
    row.id = 'supportTemplateRow';
    row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin:0 0 14px';
    row.innerHTML = `
      <button type="button" class="btn btn--ghost btn--sm" onclick="applyTicketTemplate('withdrawal')"><i class="fa-solid fa-arrow-up-from-bracket"></i> Withdrawal delay</button>
      <button type="button" class="btn btn--ghost btn--sm" onclick="applyTicketTemplate('fica')"><i class="fa-solid fa-id-card"></i> FICA status</button>
      <button type="button" class="btn btn--ghost btn--sm" onclick="applyTicketTemplate('statement')"><i class="fa-solid fa-file-invoice"></i> Statement request</button>
      <button type="button" class="btn btn--ghost btn--sm" onclick="applyTicketTemplate('technical')"><i class="fa-solid fa-wrench"></i> Technical issue</button>`;
    const firstGroup = panelBody.querySelector('.form-group');
    if (firstGroup) panelBody.insertBefore(row, firstGroup);
  }
  if (!document.getElementById('tktMessageMeta')) {
    const meta = document.createElement('div');
    meta.id = 'tktMessageMeta';
    meta.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;font-size:0.72rem;color:var(--text-muted)';
    meta.innerHTML = '<span>Include dates, amounts and references to speed up the response.</span><span id="tktMessageCount">0 / 1200</span>';
    message.insertAdjacentElement('afterend', meta);
  }
}

function initPortalFormUX() {
  _ensureTaskCompletionPanel();
  _ensureProfileAssistUI();
  _ensureSupportAssistUI();
  bindProfileDraft();
  bindSupportDraft();
}

function _profileDraftHasValue(data) {
  return !!Object.values(data || {}).find(Boolean);
}

/* ─── Address search ───
   Shared by the web portal and the app. It used to live in the web portal's
   own portal.js, so the app — which carries its own copy of that file —
   never had it, and a client using the app could not give a street address,
   suburb or postal code at all.

   Two things differ from the copy it replaces, both for the app's sake:
   the lookup goes through the API base (a page-relative /api/ inside the
   app is an address on the phone), and a result is chosen on `click` as
   well as `mousedown` — a finger does not reliably produce the second. */
function _initAddressSearch(searchId, dropId, fields) {
  const searchEl = document.getElementById(searchId);
  const dropEl   = document.getElementById(dropId);
  if (!searchEl || !dropEl) return;

  let _timer = null;
  let _results = [];
  const esc = s => (typeof Utils !== 'undefined' && Utils.esc) ? Utils.esc(s)
    : String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');

  const _hide = () => { dropEl.style.display = 'none'; };

  const _show = items => {
    _results = items;
    if (!items.length) { _hide(); return; }
    dropEl.innerHTML = items.map((r, i) => {
      const line1 = [r.housenumber, r.street].filter(Boolean).join(' ') || r.city || r.formatted || '';
      const line2 = [r.suburb || r.quarter, r.city || r.town, r.postcode].filter(Boolean).join(', ');
      return `<div data-idx="${i}" style="padding:11px 14px;cursor:pointer;font-size:0.82rem;border-bottom:1px solid rgba(255,255,255,0.06);transition:background 0.12s" onmouseover="this.style.background='rgba(237,165,255,0.12)'" onmouseout="this.style.background=''">
        <div style="font-weight:600;color:#e8edf2">${esc(line1)}</div>
        ${line2 ? `<div style="font-size:0.74rem;color:#8aa0b8;margin-top:2px">${esc(line2)}</div>` : ''}
      </div>`;
    }).join('');
    dropEl.style.display = 'block';
  };

  const _fill = r => {
    if (!r) return;
    const _s = (id, val) => { const el = document.getElementById(id); if (el && val != null) el.value = val; };
    if (fields.street)   _s(fields.street,  [r.housenumber, r.street].filter(Boolean).join(' '));
    if (fields.suburb)   _s(fields.suburb,   r.suburb || r.quarter || r.neighbourhood || '');
    if (fields.city)     _s(fields.city,     r.city || r.town || r.municipality || '');
    if (fields.postal)   _s(fields.postal,   r.postcode || '');
    if (fields.province) {
      const sel = document.getElementById(fields.province);
      if (sel && r.state) {
        const opt = [...sel.options].find(o => o.value.toLowerCase() === r.state.toLowerCase() || o.text.toLowerCase() === r.state.toLowerCase());
        if (opt) opt.selected = true;
      }
    }
    _hide();
    searchEl.value = '';
    if (typeof _profileHydrating === 'undefined' || !_profileHydrating) _persistProfileDraft();
  };

  searchEl.addEventListener('input', () => {
    clearTimeout(_timer);
    const q = searchEl.value.trim();
    if (q.length < 3) { _hide(); return; }
    _timer = setTimeout(async () => {
      try {
        const token = localStorage.getItem('svc_token');
        const r = await fetch((window.__SVC_API_BASE__ || '/api/') + `address/autocomplete?q=${encodeURIComponent(q)}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!r.ok) return;
        const d = await r.json();
        _show(d.results || []);
      } catch (_) {}
    }, 300);
  });

  /* mousedown fires before the field loses focus, which is what keeps the
     list open long enough to be chosen from with a mouse; click is what a
     touch screen sends. Whichever arrives first fills the form, and the
     list is hidden by then so the other finds nothing to choose. */
  const _choose = e => {
    const row = e.target.closest('[data-idx]');
    if (!row || dropEl.style.display === 'none') return;
    e.preventDefault();
    _fill(_results[+row.dataset.idx]);
  };
  dropEl.addEventListener('mousedown', _choose);
  dropEl.addEventListener('click', _choose);

  document.addEventListener('click', e => {
    if (!searchEl.contains(e.target) && !dropEl.contains(e.target)) _hide();
  });
}

function _persistProfileDraft() {
  const data = _profileFields();
  if (!_profileDraftHasValue(data)) {
    _localRemove(_portalScopedKey(PROFILE_DRAFT_KEY));
    _profileDirty = false;
    _setInlineMessage('profileSaveMeta', 'Changes auto-save to this device until you submit.');
    return;
  }
  _localSet(_portalScopedKey(PROFILE_DRAFT_KEY), JSON.stringify({ ...data, saved_at: Date.now() }));
  _profileDirty = true;
  _setInlineMessage('profileSaveMeta', 'Draft saved locally — click Save to update your account.', '#fec24f');
}

function restoreProfileDraft() {
  const raw = _localGet(_portalScopedKey(PROFILE_DRAFT_KEY));
  if (!raw) {
    _profileDirty = false;
    _setInlineMessage('profileSaveMeta', 'Changes auto-save to this device until you submit.');
    return;
  }
  try {
    const draft = JSON.parse(raw);
    const live = _profileFields();
    const same = ['first_name','last_name','phone','city','province','risk_profile'].every(key => String(draft[key] || '') === String(live[key] || ''));
    if (!same) {
      _applyProfileDraft(draft);
      _profileDirty = true;
      _setInlineMessage('profileSaveMeta', 'Draft restored — review your changes and click Save.', '#fec24f');
    }
  } catch (_) {}
}

function clearProfileDraft() {
  _localRemove(_portalScopedKey(PROFILE_DRAFT_KEY));
  _profileDirty = false;
  _setInlineMessage('profileSaveMeta', 'Profile saved.');
}

function _supportFields() {
  return {
    subject: document.getElementById('tktSubject')?.value?.trim() || '',
    category: document.getElementById('tktCategory')?.value || 'investment_query',
    priority: document.getElementById('tktPriority')?.value || 'medium',
    message: document.getElementById('tktMessage')?.value || '',
  };
}

function _supportDraftHasValue(data) {
  return !!(data.subject || data.message);
}

function _updateSupportCounter() {
  const msg = document.getElementById('tktMessage')?.value || '';
  const count = document.getElementById('tktMessageCount');
  if (!count) return;
  count.textContent = `${msg.length} / 1200`;
  count.style.color = msg.length > 1200 ? '#ef4444' : 'var(--text-muted)';
}

function _persistSupportDraft() {
  const data = _supportFields();
  _updateSupportCounter();
  if (!_supportDraftHasValue(data)) {
    _localRemove(_portalScopedKey(SUPPORT_DRAFT_KEY));
    _setInlineMessage('supportDraftMeta', 'Drafts auto-save on this device so you can come back later.', '#656565');
    return;
  }
  _localSet(_portalScopedKey(SUPPORT_DRAFT_KEY), JSON.stringify({ ...data, saved_at: Date.now() }));
  _setInlineMessage('supportDraftMeta', 'Draft saved locally — you can safely leave and come back.', '#656565');
}

function restoreSupportDraft() {
  _ensureSupportAssistUI();
  _updateSupportCounter();
  const raw = _localGet(_portalScopedKey(SUPPORT_DRAFT_KEY));
  if (!raw) return;
  try {
    const draft = JSON.parse(raw);
    const subject = document.getElementById('tktSubject');
    const category = document.getElementById('tktCategory');
    const priority = document.getElementById('tktPriority');
    const message = document.getElementById('tktMessage');
    if (!subject || !category || !priority || !message) return;
    _supportHydrating = true;
    subject.value = draft.subject || subject.value;
    category.value = draft.category || category.value;
    priority.value = draft.priority || priority.value;
    message.value = draft.message || message.value;
    _supportHydrating = false;
    _updateSupportCounter();
    _setInlineMessage('supportDraftMeta', 'Draft restored — review and submit when ready.', '#fec24f');
  } catch (_) {}
}

function clearSupportDraft() {
  _localRemove(_portalScopedKey(SUPPORT_DRAFT_KEY));
  _setInlineMessage('supportDraftMeta', 'Ticket sent. Your draft has been cleared.', '#22c55e');
  _updateSupportCounter();
}

function bindSupportDraft() {
  if (document.body.dataset.supportDraftBound === '1') return;
  document.body.dataset.supportDraftBound = '1';
  ['tktSubject','tktMessage','tktCategory','tktPriority'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const evt = el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(evt, () => { if (!_supportHydrating) _persistSupportDraft(); });
    if (evt !== 'change') el.addEventListener('change', () => { if (!_supportHydrating) _persistSupportDraft(); });
  });
  _updateSupportCounter();
}

function applyTicketTemplate(key) {
  _ensureSupportAssistUI();
  const tmpl = SUPPORT_TEMPLATES[key];
  if (!tmpl) return;
  const subject = document.getElementById('tktSubject');
  const category = document.getElementById('tktCategory');
  const priority = document.getElementById('tktPriority');
  const message = document.getElementById('tktMessage');
  if (!subject || !category || !priority || !message) return;
  _supportHydrating = true;
  subject.value = tmpl.subject;
  category.value = tmpl.category;
  priority.value = tmpl.priority;
  message.value = tmpl.message;
  _supportHydrating = false;
  _persistSupportDraft();
  message.focus();
  message.setSelectionRange(message.value.length, message.value.length);
}

function renderTaskCompletionPanel() {
  const wrap = _ensureTaskCompletionPanel();
  const body = document.getElementById('taskCompletionBody');
  const meta = document.getElementById('taskCompletionMeta');
  if (!wrap || !body || !meta || !PORTAL.investor) return;
  const inv = PORTAL.investor;
  const hasInvestments = (PORTAL.investments || []).length > 0;
  /* "Add funds to your wallet" was measured on the balance RIGHT NOW, so a
     client who funded their wallet and then invested all of it went back to
     incomplete — permanently. That is the screenshot: 4/5 complete, two live
     investments, and a panel still asking for the one thing already done.
     A wallet that has been funded stays funded for the purpose of a
     checklist; having invested is proof the money arrived. */
  const walletFunded = (parseFloat(inv.wallet_balance) || 0) > 0 || hasInvestments
    || (PORTAL.transactions || []).some(t => t.type === 'deposit' && t.status !== 'rejected');
  const bankReady = !!(inv.bank_account_number || (inv.bank_account_status && inv.bank_account_status !== 'none' && inv.bank_account_status !== 'pending'));
  const riskReady = !!inv.risk_profile;
  const ficaReady = _isInvestorFicaApproved(inv);
  const tasks = [
    { label: 'Complete identity verification', done: ficaReady, tone: '#fec24f', action: 'openKycUploadModal()', cta: 'Upload documents' },
    { label: 'Add a withdrawal bank account', done: bankReady, tone: '#656565', action: 'openBankDetailsModal()', cta: 'Add bank account' },
    { label: 'Add funds to your wallet', done: walletFunded, tone: '#22c55e', action: 'openTopUpModal()', cta: 'Add funds' },
    { label: 'Confirm your risk profile', done: riskReady, tone: '#eda5ff', action: 'navigate(\'profile\', document.querySelector(\'[data-view=profile]\'))', cta: 'Review profile' },
    { label: 'Make your first investment', done: hasInvestments, tone: '#fec24f', action: 'navigate(\'marketplace\', document.querySelector(\'[data-view=marketplace]\'))', cta: 'Browse products' },
  ];
  const doneCount = tasks.filter(t => t.done).length;
  const pending = tasks.filter(t => !t.done);
  meta.textContent = `${doneCount}/${tasks.length} complete`;
  if (!pending.length) { wrap.style.display = 'none'; return; }
  wrap.style.display = 'block';
  /* The next step is MARKED, not repeated. It used to be listed again
     underneath with its own button, so "Add funds to your wallet" appeared
     twice inside one panel — and a third time in the Getting Started panel
     that has since gone. */
  const next = pending[0];
  body.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px">
      ${tasks.map(task => {
        const isNext = task === next;
        return `
        <div class="ac-task${task.done ? ' ac-task--done' : ''}${isNext ? ' ac-task--next' : ''}" ${task.done ? '' : `role="button" tabindex="0" onclick="${task.action}"`} style="padding:12px 14px;border-radius:12px;border:1px solid ${isNext ? task.tone + '66' : 'rgba(0,0,0,0.06)'};background:${task.done ? 'rgba(34,197,94,0.06)' : isNext ? task.tone + '14' : 'rgba(255,255,255,0.82)'};display:flex;gap:10px;align-items:center;${task.done ? '' : 'cursor:pointer'}">
          <div style="width:24px;height:24px;border-radius:999px;display:flex;align-items:center;justify-content:center;background:${task.done ? '#22c55e' : task.tone + '22'};color:${task.done ? '#fff' : task.tone};flex-shrink:0">
            <i class="fa-solid ${task.done ? 'fa-check' : isNext ? 'fa-bolt' : 'fa-circle'}" style="font-size:0.7rem"></i>
          </div>
          <div style="min-width:0;flex:1">
            <div style="font-size:0.8rem;font-weight:700;color:#1a1a1a;line-height:1.35">${task.label}</div>
            <div style="font-size:0.72rem;color:${isNext ? task.tone : 'var(--text-muted)'};font-weight:${isNext ? '700' : '400'};margin-top:4px">${task.done ? 'Completed' : isNext ? 'Next up &mdash; tap to continue' : task.cta}</div>
          </div>
          ${task.done ? '' : `<i class="fa-solid fa-chevron-right" style="color:${task.tone};font-size:0.8rem;flex-shrink:0"></i>`}
        </div>`;
      }).join('')}
    </div>`;
}

/* Normalise a raw fica/kyc status value (handles capitalised external provider values) */
function _normFicaStatus(s) {
  const MAP = { Approved:'approved', Verified:'approved', Declined:'rejected', Unverified:'not_started', Outstanding:'pending', Pending:'pending' };
  return MAP[String(s || '').trim()] || String(s || '').trim().toLowerCase();
}

function _isInvestorFicaApproved(inv = PORTAL.investor) {
  const ficaN = _normFicaStatus(inv?.fica_status);
  const kycN  = _normFicaStatus(inv?.kyc_status);
  const OK    = ['approved', 'verified', 'active'];
  return OK.includes(ficaN) || OK.includes(kycN) || OK.includes(String(inv?.status || '').toLowerCase());
}

/* A close date is a DAY: the pool is open through it, to 23:58 on the clock
   of whoever is looking.

   A day reaches this in two spellings. "2026-12-31", and
   "2026-12-31T00:00:00.000Z" — a DATE column as JSON writes it. The second
   used to be read as an instant: midnight UTC, 02:00 in South Africa, so a
   pool left the marketplace 22 hours early, on its closing day. Both are the
   same day and are read as one. Anything else is a real moment and is left
   as it is. */
function _poolEndMs(dateStr) {
  if (!dateStr) return null;
  const m = typeof dateStr === 'string'
    && dateStr.match(/^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.0+)?Z)?$/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], 23, 58, 0, 0).getTime();
  return new Date(dateStr).getTime();
}

/* Has this pool stopped taking money?
 *
 * Status alone does not answer that. The cycler deploys a pool on its
 * INVESTMENT START DATE, which an admin can set days or weeks after the close
 * date, and for all of those days the pool still reads 'open' — so the
 * marketplace kept offering a pool whose raising window had shut. The close
 * date is the honest answer, and _poolEndMs already carries the convention
 * that a date-only end_date means the end of that day.
 *
 * A pool with no close date is left alone: it has not demonstrably closed,
 * and guessing that it has would take a live pool off the marketplace. */
/* One product can be spelled two ways, and the marketplace matches on the
   string.

   The products table seeds `delivery_bike`; pools carry `delivery_bikes` —
   that is what server/scripts/migrate-from-firebase.js assigns to every
   "Delivery Bike Investment" it brings over, and the POOL-MIGR-* rows in
   production came through it. The marketplace is product-first: it lists
   products, then filters pools with `p.product_type !== type`. A plural pool
   can never match a singular product, so Delivery Bikes shows as a product with
   no pools behind it — a dead end one click into the marketplace.

   Both spellings already appear side by side in the KNOWN lists in js/api.js
   and in an exclusion at the mobile-activity roll-up, which is what working
   around this looks like when it is done a site at a time. Normalised here
   instead, at the point of comparison. The stored values are untouched: nothing
   re-labels a pool, and history keeps whatever it was written with. */
/* ═══════════════════════════════════════════════════════════
   Handing a document to the person who asked for it.

   REPORTED: "it says the document has been downloaded but when I check in
   Files I do not see it."

   It had not been. Every document in the app went out through jsPDF's
   doc.save() or an <a download> click — a blob URL and a synthetic click,
   which is how a BROWSER downloads a file. A native WebView has no download
   manager: on iOS WKWebView the click does nothing at all, on Android it
   needs a DownloadListener that Capacitor does not wire up for blob URLs.
   Nothing is written, nothing throws, and the success toast fired anyway.
   Eleven places did this — certificates, the IT3b, receipts, statements,
   the CSV exports, the POPIA data export.

   THE APP ALREADY HAD THE ANSWER IN ONE PLACE. The statement PDF in
   mobile/src/js/portal.js reaches the share sheet with navigator.share(),
   which WKWebView does support for files, and falls back to the download
   for the web. That is why statements worked and certificates did not. The
   rule is lifted out here so every document uses it rather than one.

   AND IT REPORTS WHAT HAPPENED. The toast used to say "downloaded"
   whatever the outcome. The caller is told 'shared', 'downloaded' or
   'cancelled' and says the true thing — a person who dismisses the share
   sheet has not saved anything and should not be told they have.
   ═══════════════════════════════════════════════════════════ */
async function svcDeliverFile(blob, fileName, title) {
  const name = String(fileName || 'document');

  /* THE PACKAGED APP FIRST, because neither web route below exists there.
   *
   * Android's System WebView does not implement the Web Share API AT ALL —
   * navigator.share is simply absent, so canShare is never true — and an
   * <a download> click has no download manager to reach. Both routes are
   * dead ends inside the app. That is why every document came back
   * "could not be saved on this device": the message was honest, and the
   * app still had no way to hand a file over.
   *
   * The native bridge is that way. Write the file, then give it to the
   * system share sheet, which is where "Save to Files" lives. Tested by the
   * PLUGINS BEING THERE rather than by a platform guess — the same lesson
   * as canShare: ask whether the thing you are about to use works, not
   * whether you think you are somewhere it should. */
  const _plug = (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins) || null;
  if (_plug && _plug.Filesystem && _plug.Share) {
    try {
      const written = await _plug.Filesystem.writeFile({
        path: name,
        data: await _svcBlobToBase64(blob),
        /* CACHE, not Documents. The share sheet copies the file wherever
           the person chooses, so it does not need to survive here, and the
           cache directory is the one Capacitor's FileProvider serves. */
        directory: 'CACHE',
        recursive: true,
      });
      await _plug.Share.share({ title: title || name, url: (written && written.uri) || '' });
      return 'shared';
    } catch (err) {
      if (_svcIsAbort(err)) return 'cancelled';
      /* Anything else: fall through. iOS's WKWebView DOES implement Web
         Share, so the route below is a real second chance there. */
    }
  }

  /* The share sheet, where there is one. canShare({files}) is the only
     honest test: Safari exposes navigator.share without file support, so
     checking for share alone hands it a file it will refuse. */
  try {
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: title || name });
      return 'shared';
    }
  } catch (err) {
    /* Dismissing the sheet rejects with AbortError. That is a decision, not
       a failure, and it must not fall through to a download the person did
       not ask for — on a phone that writes a file they just declined. */
    if (_svcIsAbort(err)) return 'cancelled';
    /* Anything else: fall through and try the download. */
  }

  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 15000);
  }
  /* In a native WebView this click does nothing. Saying so is better than
     claiming a file that is not there, and the share path above is what
     the app actually takes. */
  return (typeof window !== 'undefined' && window.__SVC_NATIVE__) ? 'unavailable' : 'downloaded';
}

/* One answer to "did they close it?", because the native bridge and the web
   share sheet word a cancellation differently: WKWebView rejects with
   AbortError, Capacitor's Share rejects with a message naming the cancel. */
function _svcIsAbort(err) {
  if (!err) return false;
  return err.name === 'AbortError' || /abort|cancel/i.test(String(err.message || ''));
}

/* Filesystem.writeFile takes base64 with no data: prefix. */
function _svcBlobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onloadend = () => {
      const s = String(r.result || '');
      const comma = s.indexOf(',');
      resolve(comma < 0 ? s : s.slice(comma + 1));
    };
    r.onerror = () => reject(r.error || new Error('could not read the document'));
    r.readAsDataURL(blob);
  });
}

/* The sentence to show for each outcome, so eleven call sites cannot
   disagree about what just happened. */
function svcDeliverToast(outcome, noun) {
  const what = noun || 'Document';
  if (outcome === 'shared')    { Toast.success(`${what} ready — choose where to save it.`); return; }
  if (outcome === 'downloaded'){ Toast.success(`${what} downloaded!`); return; }
  if (outcome === 'cancelled') return;            // they closed the sheet; say nothing
  Toast.error(`${what} could not be saved on this device. Open the portal in a browser to download it.`);
}

function svcCanonProductType(t) {
  const ALIASES = { delivery_bikes: 'delivery_bike' };
  const k = String(t == null ? '' : t).trim().toLowerCase();
  return ALIASES[k] || k;
}

function _poolPastClose(p) {
  const endMs = _poolEndMs(p && p.end_date);
  return endMs !== null && !isNaN(endMs) && Date.now() > endMs;
}

function _getOpenMarketplacePools() {
  return (PORTAL.pools || []).filter(p => {
    if (!p) return false;
    if (_poolPastClose(p)) return false;
    // Status otherwise comes from the database — the cron manages transitions.
    return p.status === 'open' || p.status === 'waitlist';
  });
}

function _rankMarketPools(pools, walletBalance = parseFloat(PORTAL.investor?.wallet_balance || 0)) {
  return [...(pools || [])].sort((a, b) => {
    const aOpen = a.status === 'open' ? 1 : 0;
    const bOpen = b.status === 'open' ? 1 : 0;
    if (aOpen !== bOpen) return bOpen - aOpen;
    const aMin = parseFloat(a.min_investment) || 0;
    const bMin = parseFloat(b.min_investment) || 0;
    const aAffordable = walletBalance >= aMin ? 1 : 0;
    const bAffordable = walletBalance >= bMin ? 1 : 0;
    if (aAffordable !== bAffordable) return bAffordable - aAffordable;
    const aGap = Math.max(0, aMin - walletBalance);
    const bGap = Math.max(0, bMin - walletBalance);
    if (aGap !== bGap) return aGap - bGap;
    const aDays = Utils.daysRemaining(a.end_date);
    const bDays = Utils.daysRemaining(b.end_date);
    const aUrgency = aDays === null ? 9999 : aDays;
    const bUrgency = bDays === null ? 9999 : bDays;
    if (aUrgency !== bUrgency) return aUrgency - bUrgency;
    const aRate = parseFloat(a.annual_rate) || 0;
    const bRate = parseFloat(b.annual_rate) || 0;
    return bRate - aRate;
  });
}

function _ensureWalletReadinessPanel() {
  let panel = document.getElementById('walletReadinessPanel');
  if (panel) return panel;
  const activityPanel = document.getElementById('walletActivity')?.closest('.panel');
  if (!activityPanel || !activityPanel.parentNode) return null;
  panel = document.createElement('div');
  panel.id = 'walletReadinessPanel';
  panel.className = 'panel mb-16';
  activityPanel.parentNode.insertBefore(panel, activityPanel);
  return panel;
}

function _ensureMarketConversionPanel() {
  let panel = document.getElementById('marketConversionPanel');
  if (panel) return panel;
  const grid = document.getElementById('marketplaceGrid');
  if (!grid || !grid.parentNode) return null;
  panel = document.createElement('div');
  panel.id = 'marketConversionPanel';
  panel.className = 'panel mb-16';
  grid.parentNode.insertBefore(panel, grid);
  return panel;
}

function renderMarketConversionPanel(pools) {
  const panel = _ensureMarketConversionPanel();
  if (!panel) return;
  const inv = PORTAL.investor || {};
  const wallet = parseFloat(inv.wallet_balance) || 0;
  const ranked = _rankMarketPools((pools || []).filter(Boolean), wallet);
  const openPools = ranked.filter(p => p.status === 'open' && !_poolPastClose(p));
  const affordable = openPools.filter(p => wallet >= svcMinWalletFor(p));
  const cheapest = openPools.slice().sort((a, b) => (parseFloat(a.min_investment) || 0) - (parseFloat(b.min_investment) || 0))[0] || null;
  const ficaApproved = _isInvestorFicaApproved(inv);
  const featured = ranked.slice(0, 3);

  let title = 'Use this view to move from browsing to a funded decision.';
  let sub = 'We surface the next-best pools first so you can complete the journey with fewer dead-ends.';
  let action = "navigate('wallet', document.querySelector('[data-view=wallet]'))";
  let actionLabel = 'Review wallet';
  let accent = '#656565';

  if (affordable.length) {
    title = `You can invest right now in ${affordable.length} open pool${affordable.length === 1 ? '' : 's'}.`;
    sub = 'Recommended pools below are ranked by affordability, urgency, and target return so you can act quickly.';
    action = "openInvestModal('" + affordable[0].id + "')";
    actionLabel = 'Open best-fit pool';
    accent = '#22c55e';
  } else if (cheapest) {
    const gap = Math.max(0, svcMinWalletFor(cheapest) - wallet);
    title = `Top up ${Utils.rand(gap)} to afford your next eligible pool.`;
    sub = `${cheapest.name} has the lowest reachable minimum. The figure includes the 1% platform fee, which is charged on top of what you invest.`;
    action = "openTopUpModal()";
    actionLabel = 'Top up wallet';
    accent = '#fec24f';
  } else if (!openPools.length) {
    title = 'There are no open pools in this filter right now.';
    sub = 'Use the waitlist options below or switch category to keep your momentum.';
    action = "filterMarket('all', document.querySelector('#view-marketplace .tab-bar .tab-btn'))";
    actionLabel = 'Show all pools';
    accent = '#eda5ff';
  }

  panel.innerHTML = `
    <div class="panel__body" style="display:flex;flex-direction:column;gap:14px">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap">
        <div style="max-width:680px">
          <div style="font-size:0.98rem;font-weight:900;color:#1a1a1a;line-height:1.35">${title}</div>
          <div style="font-size:0.78rem;color:var(--text-muted);margin-top:5px;line-height:1.6">${sub}</div>
        </div>
        <button class="btn btn--primary btn--sm" onclick="${action}" style="white-space:nowrap"><i class="fa-solid fa-arrow-right"></i> ${actionLabel}</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
        ${featured.length ? featured.map((pool, idx) => {
          const min = parseFloat(pool.min_investment) || 0;
          const days = Utils.daysRemaining(pool.end_date);
          const affordableNow = wallet >= min;
          return `<div style="padding:12px 14px;border-radius:12px;border:1px solid ${idx === 0 ? accent + '44' : 'rgba(0,0,0,0.07)'};background:${idx === 0 ? accent + '0d' : '#fff'}">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
              <span style="font-size:0.68rem;font-weight:800;color:${idx === 0 ? accent : '#6b7280'};background:${idx === 0 ? accent + '14' : 'rgba(107,114,128,0.1)'};padding:3px 8px;border-radius:999px;border:1px solid ${idx === 0 ? accent + '33' : 'rgba(107,114,128,0.15)'}">${idx === 0 ? 'Best next step' : pool.status === 'waitlist' ? 'Waitlist' : 'Worth comparing'}</span>
            </div>
            <div style="font-size:0.83rem;font-weight:800;color:#1a1a1a;line-height:1.35">${_esc(pool.name || 'Pool')}</div>
            <div style="display:flex;justify-content:space-between;gap:8px;margin-top:10px;font-size:0.73rem;color:var(--text-muted)"><span>${Utils.pct(pool.annual_rate)} target return</span><span>${pool.term_months || '—'} months</span></div>
            <div style="display:flex;justify-content:space-between;gap:8px;margin-top:4px;font-size:0.73rem;color:var(--text-muted)"><span>Minimum</span><span style="font-weight:800;color:${affordableNow ? '#22c55e' : '#1a1a1a'}">${Utils.rand(min)}</span></div>
            <div style="display:flex;justify-content:space-between;gap:8px;margin-top:4px;font-size:0.73rem;color:var(--text-muted)"><span>Closes in</span><span>${days === null ? '—' : days + 'd'}</span></div>
          </div>`;
        }).join('') : `<div style="grid-column:1/-1;font-size:0.78rem;color:var(--text-muted);padding:12px 0">No pools available in this view right now.</div>`}
      </div>
    </div>`;
}

/* The full transaction history, for the statement only.
 *
 * The portal loads one 200-row page of transactions for everyday use, which is
 * fine for a dashboard and is NOT fine for a statement: the balances here are
 * derived by working backwards from today's wallet, so a missing row does not
 * merely omit a line, it throws the opening balance out by that amount. A
 * client with a long history would have been handed a document that looked
 * precise and was not.
 *
 * Paged on demand rather than on every load, so nobody waits for four hundred
 * rows to see their dashboard. If it cannot finish, it says so and the document
 * prints the caveat rather than a balance it cannot stand behind.
 */
async function loadFullTransactionHistory() {
  const PAGE = 100;
  let page = 1, all = [];
  try {
    for (;;) {
      const res = await API.transactions.list({ limit: PAGE, page });
      const rows = (res && res.data) || [];
      all = all.concat(rows);
      if (rows.length < PAGE) break;
      if (res.total > 0 && all.length >= res.total) break;
      if (++page > 200) break;
    }
  } catch (_) {
    return { transactions: all, complete: false };
  }
  return { transactions: all, complete: true };
}

/* ═══════════════════════════════════════════════════════════════════════
   STATEMENT ARITHMETIC

   One source of truth for what a statement says, because there were two and
   they disagreed: the web and mobile builders carried their own copies of the
   credit/debit classification and mobile's knew about 'reinvestment' while the
   web's did not — so the same client's statement showed different totals
   depending on where they opened it.

   Everything here is a pure function of the rows it is given. The document
   builders render; they do not compute.
   ═══════════════════════════════════════════════════════════════════════ */

/* How each transaction type moves the wallet.
 *
 * The old classification was two allow-lists and nothing else, so a type in
 * NEITHER list — 'adjustment', and 'reinvestment' on the web — rendered a dash
 * in both the debit and credit columns and counted toward no total at all.
 * That is real money moving in a client's wallet, absent from the statement of
 * that wallet.
 *
 * So there is a fallback now, and it reads the SIGN of the amount. An
 * adjustment is stored signed precisely because it can go either way, and a
 * type nobody has classified yet is far better placed by its sign than
 * silently dropped. */
/* WHAT COUNTS AS INCOME.
 *
 * `return` and `interest`. NOT `payout`: a payout's amount is the client's
 * CAPITAL COMING BACK plus the return on it — maturityCron credits the whole
 * sum in one row and books only the return portion to total_returns. Anything
 * that sums payouts and calls the result "returns" reports a client's own
 * money back to them as earnings, and the figure spikes in exactly the months
 * a holding matured.
 *
 * This is the same definition as server/services/ledger.js INCOME_TYPES and
 * the one both tax documents use. It is deliberately NOT the same as the
 * credit/debit direction below — a payout very much is a cash credit; it just
 * is not income.
 *
 * A function rather than a const because portal-core carries no top-level
 * state: the file is shared by two bundles and a second declaration of the
 * same name is a redeclaration error. */
function _isIncomeTxn(t) {
  /* Generated from server/services/ledger.js into js/ledger-constants.js
     (server/scripts/generate-client-constants.cjs) — the server is the single
     definition of what counts as income. The literal below is the fallback
     for a bundle that does not load the generated file. */
  const INCOME = (typeof window !== 'undefined' && window.SVC_LEDGER && window.SVC_LEDGER.INCOME_TYPES)
    || ['return', 'interest'];
  return INCOME.includes(String(t && t.type || ''));
}

/* WHICH WAY THE MONEY WENT — the one answer, for every list on every
   screen. These two lists are server/services/ledger.js CASH_CREDIT_TYPES
   and CASH_DEBIT_TYPES, plus the few types only the client ever renders
   (reward, refund); keep them in step.
 *
 * THERE WERE FOUR OF THESE. The statement had this one, and the
 * transactions table, the overview list and the mobile card each carried
 * their own `!['withdrawal','fee','investment','reinvestment','gift_sent']`
 * — a list of what goes OUT, written as a list of exceptions, so every type
 * added since was a credit by default. A client who paid R60 000 into their
 * stokvel saw it on their own transactions as +R 60 000,00 in green.
 *
 * A list of exceptions is the wrong shape for this: money leaving is the
 * thing that must never be got wrong, and it should have to be named. */
function _stmtDirection(t) {
  /* transfer_in/out move between a client's main wallet and one of their
     sub-accounts. Absent from both lists they fell through to the amount
     sign below, and amounts are stored positive — so a transfer OUT drew
     itself as a credit. The stokvel pair is the same story: a contribution
     INTO a group is this wallet's money leaving it. */
  /* The server's ledger lists, generated into js/ledger-constants.js, unioned
     with the few types only the client ever renders. The literals below are
     the standalone fallback — the same union, spelled out — so a bundle that
     does not load the generated file renders exactly as it always did. When
     ledger.js adds a type, the generated file carries it here with no
     hand-editing, which is the whole point. */
  const L = (typeof window !== 'undefined' && window.SVC_LEDGER) ? window.SVC_LEDGER : null;
  const CLIENT_ONLY_CREDIT = ['return', 'reward', 'refund'];
  const CREDIT = L
    ? [...new Set([...L.CASH_CREDIT_TYPES, ...CLIENT_ONLY_CREDIT])]
    : ['deposit', 'return', 'payout', 'referral_bonus', 'gift_received', 'reward',
       'interest', 'refund', 'transfer_in', 'matured_funds',
       'stokvel_contribution_received', 'fee_reversal'];
  const DEBIT  = L
    ? [...L.CASH_DEBIT_TYPES]
    : ['withdrawal', 'investment', 'reinvestment', 'platform_fee', 'fee', 'gift_sent',
       'transfer_out', 'stokvel_contribution', 'reversal'];
  const type = String(t && t.type || '');
  if (CREDIT.includes(type)) return 'credit';
  if (DEBIT.includes(type))  return 'debit';
  const amt = Number(t && t.amount) || 0;
  if (amt < 0) return 'debit';
  if (amt > 0) return 'credit';
  return 'none';
}

/* The sign and the colour a row is drawn with. Anything not known to be
   money leaving is drawn as money arriving, which is the old behaviour and
   the safe way round for an unrecognised type — but every type that DOES
   leave is now named in the list above rather than left to a list of
   exceptions. */
function _txnIsCredit(t) {
  return _stmtDirection(t) !== 'debit';
}

/* WHOSE ROW IT IS. A sub-account's transactions carry the holder's
   investor_id as well as the account's, because that is who placed them —
   so every personal list has to say so or it shows the group's money as
   the member's. The group's own screens show the group. */
function _isOwnTxn(t) {
  return !(t && t.sub_account_id);
}

function _stmtLabel(t) {
  const LABELS = {
    deposit: 'Deposit', withdrawal: 'Withdrawal', investment: 'Investment',
    reinvestment: 'Reinvestment', return: 'Return', payout: 'Payout',
    fee: 'Fee', platform_fee: 'Platform Fee', referral_bonus: 'Referral Bonus',
    gift_sent: 'Gift Sent', gift_received: 'Gift Received', reward: 'XP Reward',
    adjustment: 'Adjustment', interest: 'Interest', refund: 'Refund',
    transfer_in: 'Transfer In', transfer_out: 'Transfer Out',
  };
  const type = String(t && t.type || '');
  return LABELS[type] || type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) || '—';
}

/* Only a completed transaction moved money.
 *
 * Every total on the statement used to include pending AND rejected rows —
 * every status except 'cancelled' counted. A client whose R50 000 deposit was
 * rejected saw "Total Deposits R50 000" on a document headed with their name.
 * Pending and rejected rows are still LISTED, because leaving them out would
 * be its own kind of lie, but they are excluded from every figure and marked
 * as excluded. */
function _stmtCounts(t) {
  return String(t && t.status || 'completed') === 'completed';
}

/* The signed effect of one transaction on the wallet, in rands. */
function _stmtNet(t) {
  if (!_stmtCounts(t)) return 0;
  const dir = _stmtDirection(t);
  const amt = Math.abs(Number(t && t.amount) || 0);
  return dir === 'credit' ? amt : dir === 'debit' ? -amt : 0;
}

function _stmtDate(t) {
  const raw = t && (t.transaction_date || t.created_at);
  if (!raw) return null;
  const d = (typeof raw === 'number') ? new Date(raw)
          : new Date(String(raw).length === 10 ? raw + 'T00:00:00' : raw);
  return isNaN(d.getTime()) ? null : d;
}

/* Everything the statement document needs, computed once.
 *
 * THE BALANCES ARE DERIVED BACKWARDS FROM TODAY. The only balance the platform
 * stores is the wallet as it stands right now, so the closing balance on a
 * statement to some past date is today's wallet minus everything that has
 * happened since, and the opening balance is that closing figure minus the
 * period's own movements. That makes the statement reconcile — opening plus
 * credits minus debits equals closing — which is the thing that turns a list of
 * transactions into a statement.
 *
 * It also makes the statement DEPENDENT ON HAVING EVERY TRANSACTION. A missing
 * row does not just omit a line, it throws the opening balance out by that
 * amount. `complete` says whether the caller supplied the full history, and the
 * document says so on its face when it did not, rather than presenting a
 * balance it cannot stand behind. */
function computeStatementFigures(opts) {
  const investor     = (opts && opts.investor) || {};
  const allTxns      = (opts && opts.transactions) || [];
  const allInvest    = (opts && opts.investments) || [];
  const from         = opts && opts.from;
  const to           = opts && opts.to;
  const complete     = !(opts && opts.complete === false);

  const inPeriod = t => { const d = _stmtDate(t); return d && d >= from && d <= to; };
  const afterTo  = t => { const d = _stmtDate(t); return d && d > to; };

  const transactions = allTxns.filter(inPeriod)
    .sort((a, b) => (_stmtDate(a) || 0) - (_stmtDate(b) || 0));

  const counted   = transactions.filter(_stmtCounts);
  const excluded  = transactions.filter(t => !_stmtCounts(t));

  const credits = counted.filter(t => _stmtDirection(t) === 'credit')
                         .reduce((s, t) => s + Math.abs(Number(t.amount) || 0), 0);
  const debits  = counted.filter(t => _stmtDirection(t) === 'debit')
                         .reduce((s, t) => s + Math.abs(Number(t.amount) || 0), 0);

  const walletNow = Number(investor.wallet_balance) || 0;
  const since     = allTxns.filter(afterTo).reduce((s, t) => s + _stmtNet(t), 0);
  const closing   = _stmtRound(walletNow - since);
  const opening   = _stmtRound(closing - (credits - debits));

  /* Compared in cents: 0.1 + 0.2 is not 0.3 in binary floating point, and a
     statement that cried "does not balance" over that would be worse than one
     that never checked. */
  const ties = Math.round(opening * 100) + Math.round(credits * 100)
             - Math.round(debits * 100) === Math.round(closing * 100);

  const byType = {};
  for (const t of counted) {
    const k = String(t.type || 'other');
    byType[k] = _stmtRound((byType[k] || 0) + Math.abs(Number(t.amount) || 0));
  }

  /* Investments that were live at any point in the period. */
  const investments = allInvest.filter(inv => {
    const start = new Date(inv.start_date || inv.investment_date || inv.created_at || 0);
    const end   = inv.end_date ? new Date(inv.end_date)
                : (inv.maturity_date ? new Date(inv.maturity_date) : null);
    if (isNaN(start.getTime())) return false;
    if (inv.status === 'active') return start <= to;
    if (end && !isNaN(end.getTime())) return start <= to && end >= from;
    return start >= from && start <= to;
  });

  /* Capital placed DURING the period. The old figure summed every investment
     the client had ever made and printed it beside "Investments in Period" on a
     statement covering three months. */
  const capitalInPeriod = _stmtRound(allInvest.filter(inv => {
    const start = new Date(inv.start_date || inv.investment_date || inv.created_at || 0);
    return !isNaN(start.getTime()) && start >= from && start <= to;
  }).reduce((s, i) => s + (Number(i.amount) || 0), 0));

  const activeInvestments = allInvest.filter(i => i.status === 'active');
  const activeInvAmt = _stmtRound(activeInvestments.reduce((s, i) => s + (Number(i.amount) || 0), 0));

  return {
    from, to, complete,
    transactions, counted, excluded,
    investments,
    credits:  _stmtRound(credits),
    debits:   _stmtRound(debits),
    opening, closing, ties,
    net:      _stmtRound(credits - debits),
    byType,
    deposits:    byType.deposit || 0,
    withdrawals: byType.withdrawal || 0,
    /* INCOME, not cash returned.
     *
     * This summed `payout` as well, and a payout's amount is the client's
     * CAPITAL COMING BACK plus the return on it — maturityCron credits the
     * whole sum and books only the return portion to total_returns. So a
     * client whose R19 000 holding matured inside the window was shown that
     * R19 000 as money they had earned.
     *
     * Income is `return` and `interest`, which is what services/ledger.js
     * says and what both tax documents now count. The cash that actually
     * moved at maturity is visible in the ledger and in the closing balance;
     * it does not belong in a figure labelled "Returns". */
    returns:     _stmtRound((byType.return || 0) + (byType.interest || 0)),
    fees:        _stmtRound((byType.platform_fee || 0) + (byType.fee || 0)),
    capitalInPeriod,
    activeInvCount: activeInvestments.length,
    activeInvAmt,
    walletNow: _stmtRound(walletNow),
    /* Portfolio value is a TODAY figure — active investments plus the wallet as
       it stands. It is returned under a name that says so, because it was
       printed on historical statements labelled as though it belonged to the
       period. */
    portfolioValueToday: _stmtRound(activeInvAmt + walletNow),
  };
}

function _stmtRound(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/* A statement number that means something.
 *
 * It was `SVC-<year>-<five random digits>`: regenerating the same statement
 * gave a different reference every time, and two different statements could
 * collide. A reference nobody can look anything up by is decoration. This is
 * derived from the investor and the period, so the same statement always
 * carries the same number and two different ones cannot share it. */
function statementNumber_sa(subAccountId) {
  let h = 5381;
  const seed = String(subAccountId || '');
  for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) >>> 0;
  return `SVC-SA-${h.toString(36).toUpperCase().slice(0, 6)}`;
}

function statementNumber(investorId, from, to) {
  const iso = d => { try { return new Date(d).toISOString().slice(0, 10).replace(/-/g, ''); } catch (_) { return '00000000'; } };
  let h = 5381;
  const seed = `${investorId || ''}|${iso(from)}|${iso(to)}`;
  for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) >>> 0;
  return `SVC-${iso(from).slice(0, 4)}-${iso(from).slice(4)}${iso(to).slice(4)}-${h.toString(36).toUpperCase().slice(0, 4)}`;
}

/* The South African tax year: 1 March to the end of February.
 *
 * The end date was hardcoded to the 28th, which silently drops 29 February in a
 * leap year — a whole day of transactions missing from a tax statement, in the
 * years nobody thinks to check. Computed as the day before 1 March instead, so
 * a leap year needs no special case. UTC throughout, and matched to
 * taxYearRange in server/routes/statements.js, because a preset and an endpoint
 * that disagree about the period are worse than either being wrong alone. */
function _statementTaxYearRange(year) {
  const y = parseInt(year, 10) || new Date().getFullYear();
  const from = new Date(Date.UTC(y - 1, 2, 1));
  const to   = new Date(Date.UTC(y, 2, 1) - 86400000);
  return {
    from: from.toISOString().split('T')[0],
    to: to.toISOString().split('T')[0]
  };
}

function applyStatementPreset(kind) {
  const fromEl = document.getElementById('stmtFrom');
  const toEl = document.getElementById('stmtTo');
  if (!fromEl || !toEl) return;
  const today = new Date();
  let from = new Date(today);
  let to = new Date(today);
  if (kind === '30d') {
    from.setDate(today.getDate() - 30);
  } else if (kind === '90d') {
    from.setDate(today.getDate() - 90);
  } else if (kind === 'tax') {
    const range = _statementTaxYearRange(document.getElementById('taxYearSelect')?.value || today.getFullYear());
    fromEl.value = range.from;
    toEl.value = range.to;
    renderStatementAssistCard({ preset: kind });
    return;
  } else {
    from = new Date('2020-01-01T00:00:00');
  }
  fromEl.value = from.toISOString().split('T')[0];
  toEl.value = to.toISOString().split('T')[0];
  renderStatementAssistCard({ preset: kind });
}

function _ensureStatementAssistCard() {
  let card = document.getElementById('statementAssistCard');
  if (card) return card;
  const quick = document.getElementById('stmtQuickStats');
  const sidebar = quick?.parentElement?.parentElement?.parentElement;
  if (!sidebar) return null;
  card = document.createElement('div');
  card.id = 'statementAssistCard';
  card.style.cssText = 'background:#fff;border:1px solid rgba(0,0,0,0.08);border-radius:14px;box-shadow:0 2px 12px rgba(0,0,0,0.06);overflow:hidden';
  sidebar.insertBefore(card, sidebar.children[1] || null);
  return card;
}

function bindStatementAssist() {
  if (document.body.dataset.statementAssistBound === '1') return;
  document.body.dataset.statementAssistBound = '1';
  ['stmtFrom','stmtTo','stmtIncPortfolio','stmtIncInvestments','stmtIncTransactions','stmtIncPerformance','taxYearSelect'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', () => renderStatementAssistCard({ trigger: id }));
    if (el.tagName === 'INPUT' && el.type === 'date') el.addEventListener('input', () => renderStatementAssistCard({ trigger: id }));
  });
}

/* ─── Skeleton loading helpers ─── */
function _skeletonRows(count, cols) {
  return Array(count).fill(0).map(() =>
    `<tr>${Array(cols).fill('<td><span class="skeleton" style="display:inline-block;width:80%;height:14px;border-radius:4px"></span></td>').join('')}</tr>`
  ).join('');
}

function _skeletonCards(count) {
  return Array(count).fill(0).map(() =>
    `<div class="my-inv-card" style="opacity:0.5"><div class="skeleton" style="height:120px;border-radius:12px"></div></div>`
  ).join('');
}

/* ─── Button loading state helper ─── */
async function _withBtn(btn, asyncFn) {
  if (!btn || btn.disabled) return;
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
  try { await asyncFn(); } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
}

/* ─── Copy to clipboard ─── */
async function _copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(String(text));
    if (btn) {
      const orig = btn.innerHTML;
      btn.innerHTML = '<i class="fa-solid fa-check" style="color:#22c55e"></i>';
      setTimeout(() => { btn.innerHTML = orig; }, 1500);
    }
    Toast.success('Copied!');
  } catch (_) { Toast.info('Press Ctrl+C to copy'); }
}

/* ── Pull-to-refresh ─────────────────────────────────────── */
function _initPullToRefresh() {
  if (!window.__SVC_NATIVE__) return; // native app only
  let startY = 0, currentY = 0, isPulling = false;
  const MIN_PULL = 72;

  const el = document.createElement('div');
  el.id = '_ptrIndicator';
  el.style.cssText = 'position:fixed;top:0;left:50%;transform:translate(-50%,-56px);z-index:9999;width:40px;height:40px;border-radius:50%;background:var(--gold);display:flex;align-items:center;justify-content:center;box-shadow:0 2px 12px rgba(254,194,79,0.4);transition:transform 0.2s,opacity 0.2s;opacity:0;pointer-events:none';
  el.innerHTML = '<i class="fa-solid fa-arrow-rotate-right" style="color:#000;font-size:1rem"></i>';
  document.body.appendChild(el);

  document.addEventListener('touchstart', e => {
    if (window.scrollY === 0) { startY = e.touches[0].clientY; isPulling = true; }
  }, { passive: true });

  document.addEventListener('touchmove', e => {
    if (!isPulling || startY === 0) return;
    currentY = e.touches[0].clientY;
    const delta = Math.max(0, currentY - startY);
    if (delta > 0) {
      const progress = Math.min(delta / MIN_PULL, 1);
      const travel = Math.min(delta * 0.45, 52);
      el.style.opacity = progress;
      el.style.transform = `translate(-50%, ${travel - 56}px) rotate(${progress * 270}deg)`;
    }
  }, { passive: true });

  document.addEventListener('touchend', async () => {
    if (!isPulling) return;
    isPulling = false;
    const delta = Math.max(0, currentY - startY);
    startY = 0; currentY = 0;
    if (delta >= MIN_PULL) {
      el.style.transition = 'transform 0.3s,opacity 0.3s';
      el.style.transform = 'translate(-50%, -4px) rotate(360deg)';
      el.querySelector('i').classList.add('fa-spin');
      try {
        await loadPortalData();
        if (typeof loadWallet === 'function') await loadWallet();
        Toast.success('Refreshed');
      } catch (_) {}
      el.querySelector('i').classList.remove('fa-spin');
    }
    el.style.opacity = '0';
    el.style.transform = 'translate(-50%,-56px)';
    setTimeout(() => { el.style.transition = ''; }, 300);
  }, { passive: true });
}

/* ── Full-screen success overlay ─────────────────────────── */
function showSuccessOverlay({ title = 'Success!', subtitle = '', duration = 2200 } = {}) {
  const existing = document.getElementById('_successOverlay');
  if (existing) existing.remove();
  const el = document.createElement('div');
  el.id = '_successOverlay';
  el.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(6,10,15,0.92);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:16px;opacity:0;transition:opacity 0.3s;pointer-events:none';
  el.innerHTML = `
    <div style="width:80px;height:80px;border-radius:50%;background:linear-gradient(135deg,#22c55e,#16a34a);display:flex;align-items:center;justify-content:center;box-shadow:0 0 40px rgba(34,197,94,0.4);animation:_so-pop 0.4s cubic-bezier(0.34,1.56,0.64,1) both">
      <i class="fa-solid fa-check" style="font-size:2rem;color:#fff"></i>
    </div>
    <div style="font-size:1.35rem;font-weight:800;color:#fff;text-align:center">${title}</div>
    ${subtitle ? `<div style="font-size:0.88rem;color:rgba(255,255,255,0.6);text-align:center;max-width:280px">${subtitle}</div>` : ''}
  `;
  // Add keyframe if not present
  if (!document.getElementById('_soStyle')) {
    const s = document.createElement('style');
    s.id = '_soStyle';
    s.textContent = '@keyframes _so-pop{0%{transform:scale(0.5);opacity:0}100%{transform:scale(1);opacity:1}}';
    document.head.appendChild(s);
  }
  document.body.appendChild(el);
  requestAnimationFrame(() => { el.style.opacity = '1'; });
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 300);
  }, duration);
}

/* ─── Notifications ─── */
function toggleNotifPanel() {
  const panel = document.getElementById('notifPanel');
  const btn   = document.getElementById('notifBtn');
  if (!panel) return;

  const isOpen = panel.classList.contains('notif-panel--open');
  if (isOpen) {
    panel.classList.remove('notif-panel--open');
    panel.style.display = 'none';
  } else {
    panel.style.display = 'block';
    // Force reflow so transition plays
    panel.offsetHeight; // eslint-disable-line no-unused-expressions
    panel.classList.add('notif-panel--open');
    SVC.track('svc_notifications_opened', { unread_count: document.querySelectorAll('.notif-item.unread').length });
    // Close when clicking outside
    setTimeout(() => {
      document.addEventListener('click', function closePanel(e) {
        if (!panel.contains(e.target) && !btn?.contains(e.target)) {
          panel.classList.remove('notif-panel--open');
          panel.style.display = 'none';
          document.removeEventListener('click', closePanel);
        }
      });
    }, 10);
  }
}

/* Initialise the unread dot based on actual unread items */
function _syncNotifDot() {
  const dot     = document.getElementById('notifDot');
  const unread  = document.querySelectorAll('#notifPanel .notif-item.unread').length;
  if (dot) dot.classList.toggle('has-unread', unread > 0);
}

function _getReadNotifs() {
  try { return new Set(JSON.parse(localStorage.getItem(_NOTIF_READ_KEY) || '[]')); } catch(_) { return new Set(); }
}

function _saveReadNotifs(s) {
  try { localStorage.setItem(_NOTIF_READ_KEY, JSON.stringify([...s])); } catch(_) {}
}

function markAllRead() {
  const dismissed = _getReadNotifs();
  document.querySelectorAll('#notifList .notif-item[data-nid]').forEach(el => { if (el.dataset.nid) dismissed.add(el.dataset.nid); });
  _saveReadNotifs(dismissed);
  const list = document.getElementById('notifList');
  if (list) list.innerHTML = '<div style="padding:24px 18px;text-align:center;color:#999;font-size:0.82rem">You\'re all caught up!</div>';
  const dot = document.getElementById('notifDot');
  if (dot) { dot.classList.remove('has-unread'); dot.textContent = ''; }
}

/* ─── Time-based greeting ─── */
function _timeGreeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

/* ─── Animated number ─── */
function _animateNum(el, target, prefix = '', suffix = '', duration = 900) {
  if (!el) return;
  const safeTarget = (target == null || isNaN(Number(target))) ? 0 : Number(target);
  /* Reduced motion: land on the value immediately. Besides the motion itself,
     the count-up rewrites textContent every frame — inside a live region that
     is a screen reader reading a balance sixty times a second. */
  /* en-ZA, like everything else. This counter draws the biggest number on
     the platform — the one in the hero — and it was the last place still
     writing it in American. */
  const money = v => Number(v).toLocaleString('en-ZA',
    { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  if (Utils.reducedMotion && Utils.reducedMotion()) {
    el.textContent = prefix + money(safeTarget) + suffix;
    el.dataset.animated = safeTarget;
    return;
  }
  const start = parseFloat(el.dataset.animated || 0);
  const startTime = performance.now();
  const step = (now) => {
    const elapsed = now - startTime;
    const progress = Math.min(elapsed / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = start + (safeTarget - start) * eased;
    el.textContent = prefix + money(current) + suffix;
    if (progress < 1) requestAnimationFrame(step);
    else { el.textContent = prefix + money(safeTarget) + suffix; el.dataset.animated = safeTarget; }
  };
  requestAnimationFrame(step);
}

function loadNotifications() {
  const list = document.getElementById('notifList');
  if (!list) return;

  const notifs = [];
  const inv         = PORTAL.investor;
  const investments = PORTAL.investments  || [];
  const tickets     = PORTAL.tickets      || [];
  const transactions= PORTAL.transactions || [];
  const pools       = PORTAL.pools        || [];

  const _dismissed = _getReadNotifs();
  const _notif = (obj) => { if (obj.nid && _dismissed.has(obj.nid)) obj.unread = false; return obj; };

  // 1. Low wallet balance
  if (inv && parseFloat(inv.wallet_balance) < 500) {
    notifs.push(_notif({
      nid: 'low-bal',
      icon: 'fa-wallet', iconBg: 'rgba(254,194,79,0.12)', iconColor: '#fec24f',
      title: 'Low wallet balance',
      sub: `Your balance is ${Utils.rand(parseFloat(inv.wallet_balance) || 0)}. Top up to keep investing.`,
      time: 'Now',
      action: "openTopUpModal()",
      unread: true,
    }));
  }

  // 2. Investments maturing within 60 days
  const now = new Date();
  const soon = investments.filter(i => {
    if (i.status !== 'active') return false;
    const end = new Date(i.end_date || i.maturity_date);
    if (!end || isNaN(end)) return false;
    const days = Math.round((end - now) / 86400000);
    return days >= 0 && days <= 60;
  });
  if (soon.length) {
    const s = soon[0];
    const daysLeft = Math.round((new Date(s.end_date || s.maturity_date) - now) / 86400000);
    notifs.push(_notif({
      nid: `mat-soon-${s.id}`,
      icon: 'fa-coins', iconBg: 'rgba(34,197,94,0.1)', iconColor: '#22c55e',
      title: 'Investment maturing soon',
      sub: `${s.pool_name || 'An investment'} matures in ${daysLeft} day${daysLeft === 1 ? '' : 's'}. Submit your maturity instruction.`,
      time: `${daysLeft}d away`,
      action: "navigate('investments',document.querySelector('[data-view=investments]'))",
      unread: true,
    }));
  }

  // 3. FICA / KYC status notifications
  if (inv) {
    const _fN = _normFicaStatus(inv.fica_status);
    const _kN = _normFicaStatus(inv.kyc_status);
    if (_fN === 'rejected' || _kN === 'rejected') {
      notifs.push(_notif({
        nid: 'fica-rej',
        icon: 'fa-triangle-exclamation', iconBg: 'rgba(239,68,68,0.12)', iconColor: '#ef4444',
        title: 'FICA/KYC verification unsuccessful',
        sub: 'Your documents could not be verified. Please re-upload and resubmit.',
        time: 'Action required',
        action: "navigate('fica',document.querySelector('[data-view=fica]'))",
        unread: true,
      }));
    } else if (_fN === 'approved' || _kN === 'approved' || _kN === 'verified') {
      notifs.push({
        icon: 'fa-shield-halved', iconBg: 'rgba(237,165,255,0.1)', iconColor: '#eda5ff',
        title: 'Identity verified',
        sub: 'Your FICA/KYC verification is complete. You can invest in all available pools.',
        time: inv.fica_verified_at ? Utils.timeAgo(inv.fica_verified_at) : 'KYC Verified',
        action: null,
        unread: false,
      });
    } else if (_fN === 'in_progress' || _kN === 'in_progress' || _fN === 'submitted' || _kN === 'submitted') {
      notifs.push(_notif({
        nid: 'fica-submitted',
        icon: 'fa-file-circle-check', iconBg: 'rgba(254,194,79,0.12)', iconColor: '#fec24f',
        title: 'FICA documents submitted',
        sub: 'Your documents have been received and will be reviewed within 1–2 business days. We\'ll notify you once verified.',
        time: 'Pending Review',
        action: "navigate('fica',document.querySelector('[data-view=fica]'))",
        unread: true,
      }));
    } else if (_fN === 'not_started' || (!inv.fica_status && !inv.kyc_status)) {
      // No FICA uploaded — prompt to get started
    } else if (_fN === 'pending' || _kN === 'pending' || inv.status === 'fica_submitted') {
      notifs.push({
        icon: 'fa-clock', iconBg: 'rgba(254,194,79,0.12)', iconColor: '#fec24f',
        title: 'FICA/KYC verification in progress',
        sub: 'Your documents are under review — typically 1–2 business days.',
        time: 'Pending Review',
        action: null,
        unread: false,
      });
    }
  }

  // 4. Bank account status
  if (inv && inv.bank_account_number) {
    if (inv.bank_account_status === 'pending') {
      notifs.push({
        icon: 'fa-building-columns', iconBg: 'rgba(254,194,79,0.12)', iconColor: '#fec24f',
        title: 'Bank account pending verification',
        sub: `${inv.bank_name || 'Your bank account'} is being reviewed by our team. Withdrawals will be enabled once approved.`,
        time: 'Under review',
        action: null,
        unread: false,
      });
    } else if (inv.bank_account_status === 'approved') {
      notifs.push(_notif({
        nid: 'bank-app',
        icon: 'fa-building-columns', iconBg: 'rgba(34,197,94,0.1)', iconColor: '#22c55e',
        title: 'Bank account verified',
        sub: `Your ${inv.bank_name || 'bank'} account has been verified. You can now request withdrawals.`,
        time: 'Approved',
        action: "navigate('wallet',document.querySelector('[data-view=wallet]'))",
        unread: true,
      }));
    } else if (inv.bank_account_status === 'rejected') {
      notifs.push(_notif({
        nid: 'bank-rej',
        icon: 'fa-building-columns', iconBg: 'rgba(239,68,68,0.12)', iconColor: '#ef4444',
        title: 'Bank account not verified',
        sub: inv.bank_account_notes || 'Your bank details could not be verified. Please update and resubmit.',
        time: 'Action required',
        action: "navigate('profile',document.querySelector('[data-view=profile]'))",
        unread: true,
      }));
    }
  }

  // 5. Maturity overdue — investment has matured but no instruction yet
  const overdue = investments.filter(i => {
    if (i.status !== 'matured') return false;
    /* Not overdue on a product that pays out by its own terms — there is no
       instruction to submit, so an "Urgent" notice would never clear. */
    if (Utils.isPayoutOnlyProduct(i.product_type)) return false;
    return !i.maturity_instruction;
  });
  if (overdue.length) {
    notifs.push(_notif({
      nid: `mat-due-${overdue.map(i=>i.id).sort().join('-')}`,
      icon: 'fa-exclamation-circle', iconBg: 'rgba(239,68,68,0.12)', iconColor: '#ef4444',
      title: `${overdue.length} investment${overdue.length === 1 ? '' : 's'} awaiting instruction`,
      sub: `${overdue.map(i => i.pool_name || 'Investment').slice(0,2).join(', ')} ha${overdue.length === 1 ? 's' : 've'} matured — submit your payout instruction now.`,
      time: 'Urgent',
      action: "navigate('maturity',document.querySelector('[data-view=maturity]'))",
      unread: true,
    }));
  }

  // 6. Support ticket responses — one notification per answered ticket
  const answered = tickets.filter(t => t.admin_response && t.admin_response.trim());
  answered.forEach(t => {
    notifs.push(_notif({
      nid: `tkt-${t.id}-${t.responded_at || 'x'}`,
      icon: 'fa-reply', iconBg: 'rgba(47,140,155,0.1)', iconColor: '#656565',
      title: 'Support reply received',
      sub: `"${t.subject}" — our team has responded.`,
      time: t.responded_at ? Utils.timeAgo(t.responded_at) : 'Recently',
      action: "navigate('support',document.querySelector('[data-view=support]'))",
      unread: true,
    }));
  });

  // 7. Pending withdrawal submitted
  const pendingWithdrawal = transactions.find(t => t.type === 'withdrawal' && t.status === 'pending');
  if (pendingWithdrawal) {
    notifs.push({
      icon: 'fa-money-bill-transfer', iconBg: 'rgba(99,102,241,0.1)', iconColor: '#656565',
      title: 'Withdrawal in progress',
      sub: `${Utils.rand(Math.abs(pendingWithdrawal.amount))} withdrawal is being processed — 1–2 business days.`,
      time: Utils.timeAgo(Utils.txnDate(pendingWithdrawal)),
      action: "navigate('wallet',document.querySelector('[data-view=wallet]'))",
      unread: false,
    });
  }

  // 8. New pools opened in last 14 days
  const newPools = pools.filter(p => {
    if (p.status !== 'open') return false;
    return (now - new Date(p.created_at)) < 14 * 86400000;
  });
  if (newPools.length) {
    const np = newPools[0];
    notifs.push({
      icon: 'fa-chart-line', iconBg: 'rgba(47,140,155,0.1)', iconColor: '#656565',
      title: 'New investment pool available',
      sub: `${np.name || np.pool_name} — ${Utils.pct(np.annual_rate || np.benchmark_rate)} target return over ${np.term_months} months.`,
      time: Utils.timeAgo(np.created_at),
      action: "navigate('marketplace',document.querySelector('[data-view=marketplace]'))",
      unread: false,
    });
  }

  // 9. Recently confirmed investments (placed within the last 14 days)
  const recentInvests = investments.filter(i => {
    const created = i.created_at || i.investment_date;
    if (!created) return false;
    return (now - new Date(created)) < 14 * 86400000 && (i.status === 'active' || i.status === 'pending_funds' || i.status === 'pending');
  });
  recentInvests.forEach(ri => {
    notifs.push(_notif({
      nid: `inv-conf-${ri.id}`,
      icon: 'fa-circle-check', iconBg: 'rgba(34,197,94,0.1)', iconColor: '#22c55e',
      title: 'Investment confirmed',
      sub: `${ri.pool_name || 'Your investment'} of ${Utils.rand(Math.abs(parseFloat(ri.amount) || 0))} has been placed and is now active.`,
      time: Utils.timeAgo(ri.created_at || ri.investment_date),
      action: "navigate('investments',document.querySelector('[data-view=investments]'))",
      unread: true,
    }));
  });

  if (!notifs.length) {
    list.innerHTML = '<div style="padding:24px 18px;text-align:center;color:#999;font-size:0.82rem">You\'re all caught up!</div>';
    _syncNotifDot();
    return;
  }

  list.innerHTML = notifs.map((n, i) => `
    <div class="notif-item${n.unread ? ' unread' : ''}" data-id="n${i}" data-nid="${_esc(n.nid || '')}" ${n.action ? `onclick="${n.action};toggleNotifPanel()" style="cursor:pointer"` : ''}>
      <div class="notif-icon" style="background:${n.iconBg}"><i class="fa-solid ${n.icon}" style="color:${n.iconColor}"></i></div>
      <div class="notif-body">
        <div class="notif-title">${_esc(n.title)}</div>
        <div class="notif-sub">${_esc(n.sub)}</div>
        <div class="notif-time">${_esc(n.time)}</div>
      </div>
    </div>
  `).join('');

  _syncNotifDot();
}

/* ─── Navigation ─── */
function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (!sidebar) return;
  const open = sidebar.classList.toggle('open');
  if (backdrop) backdrop.classList.toggle('sidebar-backdrop--visible', open);
}

function closeSidebar() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (sidebar) sidebar.classList.remove('open');
  if (backdrop) backdrop.classList.remove('sidebar-backdrop--visible');
}

function navigate(view, btnEl) {
  const el = document.getElementById(`view-${view}`);
  // Guard: unknown view → bail out entirely rather than stripping .active from
  // every view and leaving a fully blank screen.
  if (!el) { console.warn('[navigate] unknown view:', view); return; }
  // Add .active FIRST so there is always at least one visible view — removes
  // the white-frame moment where all views are simultaneously display:none.
  el.classList.add('active');
  // On Android WebView, force inline styles so the CSS animation never wins
  // over a blank opacity:0 frame — the GPU compositing layer created by any
  // position:fixed overlay (e.g. tour) can prevent CSS-driven repaints.
  if (window.__SVC_NATIVE__) {
    el.style.setProperty('display',             'block', 'important');
    el.style.setProperty('opacity',             '1',     'important');
    el.style.setProperty('visibility',          'visible','important');
    el.style.setProperty('animation',           'none',  'important');
    el.style.setProperty('-webkit-animation',   'none',  'important');
    el.style.setProperty('transform',           'none',  'important');
  }
  document.querySelectorAll('.view').forEach(v => {
    if (v !== el) {
      v.classList.remove('active');
      // Clear any inline styles set by the startup watchdog so CSS display:none applies
      v.style.removeProperty('display');
      v.style.removeProperty('opacity');
      v.style.removeProperty('visibility');
      v.style.removeProperty('animation');
      v.style.removeProperty('-webkit-animation');
      v.style.removeProperty('transform');
    }
  });
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (btnEl) btnEl.classList.add('active');

  // Reset viewport scroll to top on every view change.
  // window.scrollTo is the correct API regardless of which element is the
  // scroll container (body.scrollTop is a no-op when body is not the scroller).
  window.scrollTo(0, 0);

  // Auto-close sidebar on mobile when navigating
  if (window.innerWidth <= 768) closeSidebar();

  const titles = {
    overview: 'Portfolio Overview', investments: 'My Investments',
    analytics: 'Portfolio Analytics',
    transactions: 'Transactions', wallet: 'Wallet', marketplace: 'Browse Pools',
    maturity: 'When Your Investment Ends', profile: 'My Profile',
    support: 'Support', referral: 'Refer & Earn', statement: 'Account Statement',
    quests: 'Earn Rewards', learn: 'Learning Hub', subaccounts: 'My Accounts',
    groups: 'My Groups',
    documents: 'Document Vault', policies: 'Platform Policies',
    gifts: 'Send a Gift',
  };
  document.getElementById('topbarTitle').textContent = titles[view] || view;

  const loaders = {
    investments: loadMyInvestments,
    analytics: loadAnalytics,
    transactions: loadMyTransactions,
    wallet: loadWallet,
    marketplace: loadMarketplace,
    maturity: loadMaturity,
    support: loadSupport,
    statement: initStatementView,
    quests: renderQuestView,
    learn: renderLearnView,
    /* Both, because the grid is the union of the two: sub-accounts the
       caller opened, and stokvels they are merely a member of. */
    subaccounts: async () => {
      /* Invitations too, and NOT only when there is something else here: a
         person invited to a stokvel before they have opened anything of
         their own has an empty screen, and the invitation is the one thing
         on it. */
      await Promise.all([loadSubAccounts(), loadStokvels(), loadStokvelInvites()]);
      renderSubAccountsView();
    },
    /* The same three loads as Sub-accounts: a group is either one the
       caller opened or one they joined, and an invitation is the first
       thing a new member needs to see. renderSubAccountsView draws My
       Groups too, so every action that refreshes one refreshes both. */
    groups: async () => {
      await Promise.all([loadSubAccounts(), loadStokvels(), loadStokvelInvites()]);
      renderSubAccountsView();
    },
    referral: loadReferralDashboard,
    documents: loadDocuments,
    policies: renderPoliciesView,
    gifts: loadGiftsView,
    profile: () => { renderRiskProfile(); _initPushNotifToggle(); _refreshInvestorThenKyc(); },
  };
  if (loaders[view]) loaders[view]();

  // End timer for the previous view, start one for this view
  if (navigate._current) SVC.timeEnd('view_' + navigate._current, 'svc_section_time', { section: navigate._current });
  navigate._current = view;
  SVC.time('view_' + view);

  SVC.track('page_view', { page_title: view, page_location: window.location.href + '#' + view, portal_view: view });

  // Sync mobile bottom nav active state
  document.querySelectorAll('.mbn-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));

  // Auto-expand "More" section when navigating to a secondary view
  const _secondaryViews = ['transactions','analytics','maturity','documents','statement','subaccounts','learn','quests','gifts','policies'];
  if (_secondaryViews.includes(view)) {
    const sec = document.getElementById('navMoreSection');
    const chev = document.getElementById('navMoreChevron');
    if (sec && sec.style.display === 'none') {
      sec.style.display = 'block';
      if (chev) chev.style.transform = 'rotate(180deg)';
    }
  }

}

function toggleNavMore() {
  const sec = document.getElementById('navMoreSection');
  const chev = document.getElementById('navMoreChevron');
  if (!sec) return;
  const open = sec.style.display !== 'none';
  sec.style.display = open ? 'none' : 'block';
  if (chev) chev.style.transform = open ? '' : 'rotate(180deg)';
}

function _mbnSetActive(btn) {
  document.querySelectorAll('.mbn-item').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
}

function _startPolling() {
  if (_pollTimer) return;
  _pollTimer = setInterval(async () => {
    if (document.hidden) return; // skip when tab is backgrounded
    try {
      const investorId = PORTAL.investor?.id || DEMO_INVESTOR_ID;
      const fresh = await API.investors.get(investorId).catch(() => null);
      if (fresh && PORTAL.investor && fresh.id === PORTAL.investor.id) {
        const balChanged = parseFloat(fresh.wallet_balance) !== parseFloat(PORTAL.investor.wallet_balance);
        Object.assign(PORTAL.investor, fresh);
        if (balChanged) {
          _refreshWalletUI(parseFloat(PORTAL.investor.wallet_balance) || 0);
          const povWal = document.getElementById('pov-wallet');
          if (povWal) _animateNum(povWal, parseFloat(PORTAL.investor.wallet_balance) || 0, 'R ', '', 600);
        }
      }
    } catch(_) {}
    loadNotifications();
  }, 30000);
}

function renderOverview(skipCharts) {
  _svBootGroups();
  const inv = PORTAL.investor;
  if (!inv) return;

  const totalInvested = PORTAL.investments.filter(i => i.status === 'active').reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
  // Returns are posted by setting the pool's actual_rate, which the server joins onto
  // each investment as pool_actual_rate — and that happens while the pool is still
  // active. Gating this on status === 'matured' meant a posted return stayed invisible
  // here until the pool matured, even though My Investments and the statement already
  // counted it off the same field. Count anything matured OR carrying a posted rate.
  // Returns earned, via the shared definition in js/api.js so this tile, My
  // Investments, the statement and the admin console cannot drift apart again.
  const earningInvs   = (PORTAL.investments || []).filter(i => i.status !== 'cancelled');
  // Earned, not projected: only a declared return moves this figure or the
  // portfolio value beside it. The target is illustrative and shown separately.
  const totalRet      = Utils.earnedReturns(earningInvs);
  const earnedBase    = earningInvs
    .filter(i => Utils.postedReturn(i))
    .reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
  const totalValue    = Utils.portfolioValue(PORTAL.investments, inv.wallet_balance);
  const returnPct     = earnedBase > 0 ? (totalRet / earnedBase * 100).toFixed(1) : '0';
  const activeCount = PORTAL.investments.filter(i => i.status === 'active').length;
  const firstName   = inv.first_name || 'Investor';

  // ── Topbar greeting ──────────────────────────────────────────
  const greetEl = document.getElementById('topbarGreeting');
  if (greetEl) greetEl.textContent = `${_timeGreeting()}, ${firstName} 👋`;

  // ── Portfolio hero values ────────────────────────────────────
  // Animate portfolio hero
  const totEl = document.getElementById('pov-total');
  if (totEl) _animateNum(totEl, totalValue, 'R ', '', 1100);

  const retEl2 = document.getElementById('pov-return');
  if (retEl2) {
    // Only posted returns appear against a holding. A benchmark belongs on the
    // pool, before investing — quoting it here reads as money in hand.
    retEl2.innerHTML = totalRet > 0
      ? `<i class="fa-solid fa-arrow-trend-up"></i> <span>+${returnPct}% return posted · ${Utils.rand(totalRet)} earned</span>`
      : `<i class="fa-solid fa-hourglass-half"></i> <span>No returns posted yet</span>`;
  }

  const invEl = document.getElementById('pov-invested');
  if (invEl) _animateNum(invEl, totalInvested, 'R ', '', 900);
  const walEl = document.getElementById('pov-wallet');
  if (walEl) _animateNum(walEl, inv.wallet_balance || 0, 'R ', '', 800);
  const retEl = document.getElementById('pov-returns');
  if (retEl) _animateNum(retEl, totalRet, 'R ', '', 900);
  const actEl = document.getElementById('pov-active');
  if (actEl) actEl.textContent = activeCount;

  // ── Rewards & XP stat ──────────────────────────────────────
  const referralTotal = PORTAL.transactions
    .filter(t => t.type === 'referral_bonus' && t.status !== 'rejected')
    .reduce((s, t) => s + Math.abs(parseFloat(t.amount) || 0), 0);
  const rewEl = document.getElementById('pov-rewards');
  if (rewEl) {
    const xp = PORTAL.quests?.xp || 0;
    const lvl = _getLevelForXP(xp);
    if (referralTotal > 0) {
      _animateNum(rewEl, referralTotal, 'R ', '', 900);
    } else {
      rewEl.textContent = `${lvl.label} · ${xp} XP`;
    }
  }

  // ── Welcome banner ───────────────────────────────────────────
  const initials = `${(inv.first_name || '')[0] || '?'}${(inv.last_name || '')[0] || ''}`.toUpperCase();
  const avatarEl = document.getElementById('welcomeAvatar');
  if (avatarEl) avatarEl.textContent = initials;
  const nameEl = document.getElementById('welcomeName');
  if (nameEl) nameEl.textContent = `${inv.first_name || ''} ${inv.last_name || ''}`.trim() || 'Investor';
  const greetEl2 = document.getElementById('welcomeGreeting');
  if (greetEl2) greetEl2.textContent = _timeGreeting();
  const chipId = document.getElementById('wchipIdText');
  if (chipId) chipId.textContent = inv.id || '—';

  // Member since
  if (inv.date_joined || inv.created_at || inv.registration_date) {
    const since = new Date(inv.date_joined || inv.created_at || inv.registration_date);
    const sinceEl = document.getElementById('wchipSinceText');
    if (sinceEl) sinceEl.textContent = `Since ${since.toLocaleString('en-ZA', { month: 'short', year: 'numeric' })}`;
  }

  // FICA chip
  const ficaEl = document.getElementById('wchipFica');
  if (ficaEl && inv.fica_status === 'approved') ficaEl.style.display = 'inline-flex';

  // Next maturity chip
  const upcoming = PORTAL.investments
    .filter(i => i.status === 'active' && i.maturity_date)
    .sort((a, b) => new Date(a.maturity_date) - new Date(b.maturity_date));
  if (upcoming.length) {
    const days = Utils.daysRemaining(upcoming[0].maturity_date);
    const nextEl = document.getElementById('wchipNext');
    const nextTxt = document.getElementById('wchipNextText');
    if (nextEl && nextTxt && days !== null) {
      // Was hardcoded to "Payout", which is wrong whenever the instruction is to
      // reinvest — and wrong by default, since no instruction means auto-reinvest.
      nextTxt.textContent = `${Utils.maturityOutcome(upcoming[0]).label} in ${days}d`;
      nextEl.style.display = 'inline-flex';
    }
  }

  // ── Sidebar user card ────────────────────────────────────────
  const sAvatar = document.querySelector('.sidebar-user__avatar');
  const sName   = document.querySelector('.user-name');
  const sRole   = document.querySelector('.user-role');
  if (sAvatar) sAvatar.textContent = initials;
  if (sName)   sName.textContent   = `${inv.first_name || ''} ${inv.last_name || ''}`.trim();
  if (sRole)   sRole.textContent   = `${inv.id || 'INV'} · ${inv.status === 'active' ? 'Active' : (inv.status || 'Investor')}`;

  // ── FICA pending alert ───────────────────────────────────────
  const _ficaNP = _normFicaStatus(inv.fica_status);
  const ficaPending = _ficaNP === 'pending' || _ficaNP === 'not_started' || _ficaNP === 'submitted' || _ficaNP === 'in_progress' || inv.status === 'pending_fica';
  let ficaBanner = document.getElementById('ficaAlertBanner');
  if (ficaPending && !ficaBanner) {
    ficaBanner = document.createElement('div');
    ficaBanner.id = 'ficaAlertBanner';
    ficaBanner.className = 'fica-alert-banner';
    ficaBanner.innerHTML = `
      <div class="fica-alert-banner__icon"><i class="fa-solid fa-id-card"></i></div>
      <div class="fica-alert-banner__body">
        <div class="fica-alert-banner__title">Identity Verification Pending</div>
        <div class="fica-alert-banner__sub">Your documents are being reviewed — usually 1–2 business days. You can still browse products and invest in the meantime. Withdrawals unlock once your identity is verified.</div>
      </div>
      <div class="fica-alert-banner__action">
        <button class="btn btn--primary btn--sm" onclick="navigate('support', document.querySelector('[data-view=support]'))">
          <i class="fa-solid fa-headset"></i> Contact Us
        </button>
      </div>`;
    const welcomeBanner = document.getElementById('welcomeBanner');
    if (welcomeBanner) welcomeBanner.after(ficaBanner);
  }

  // ── Email address not yet confirmed ──────────────────────────
  svcEmailConfirmBanner();

  // ── Performance panel ────────────────────────────────────────
  const perfInvested = document.getElementById('perf-invested');
  const perfReturns  = document.getElementById('perf-returns');
  const perfRate     = document.getElementById('perf-rate');
  const perfPools    = document.getElementById('perf-pools');
  if (perfInvested) perfInvested.textContent = Utils.rand(totalInvested);
  if (perfReturns)  perfReturns.textContent  = '+' + Utils.rand(totalRet);
  if (perfRate)     perfRate.textContent     = returnPct + '% per year';
  if (perfPools)    perfPools.textContent    = activeCount + ' active';

  renderOverviewInvestments();
  renderOverviewTxns();
  if (!skipCharts) {
    renderPortfolioTrendChart();
    renderAllocationChart();
  }
  renderXPWidget();
  renderTaskCompletionPanel();

  // "How SV Capital works" panel — shown only to users who have never invested
  const _neverInvested = !(PORTAL.investments && PORTAL.investments.length);
  let _howPanel = document.getElementById('howItWorksPanel');
  if (_neverInvested && !_howPanel) {
    _howPanel = document.createElement('div');
    _howPanel.id = 'howItWorksPanel';
    _howPanel.style.cssText = 'margin-bottom:20px';
    _howPanel.innerHTML = `
      <div class="panel" style="border:1.5px solid rgba(0,150,255,0.2);background:linear-gradient(135deg,rgba(0,150,255,0.04),rgba(0,150,255,0.01))">
        <div class="panel__header" style="align-items:flex-start;gap:12px;flex-wrap:wrap">
          <div>
            <span class="panel__title"><i class="fa-solid fa-seedling" style="color:#0096ff;margin-right:8px"></i>How SV Capital works</span>
            <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px">From sign-up to earning a return — here is the full picture.</div>
          </div>
          <button class="btn btn--ghost btn--sm" style="margin-left:auto" onclick="navigate('learn', document.querySelector('[data-view=learn]'))">
            <i class="fa-solid fa-graduation-cap"></i> Learning Hub
          </button>
        </div>
        <div class="panel__body">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:12px">
            <div style="padding:14px;border-radius:12px;background:rgba(0,0,0,0.03)">
              <div style="width:30px;height:30px;border-radius:50%;background:rgba(0,150,255,0.12);color:#0096ff;display:flex;align-items:center;justify-content:center;margin-bottom:10px"><i class="fa-solid fa-id-card" style="font-size:0.85rem"></i></div>
              <div style="font-weight:700;font-size:0.86rem;margin-bottom:5px">1. Verify your identity</div>
              <div style="font-size:0.77rem;color:var(--text-muted);line-height:1.55">Upload your ID documents once. Required by law — usually approved within 1–2 business days.</div>
            </div>
            <div style="padding:14px;border-radius:12px;background:rgba(0,0,0,0.03)">
              <div style="width:30px;height:30px;border-radius:50%;background:rgba(0,150,255,0.12);color:#0096ff;display:flex;align-items:center;justify-content:center;margin-bottom:10px"><i class="fa-solid fa-wallet" style="font-size:0.85rem"></i></div>
              <div style="font-weight:700;font-size:0.86rem;margin-bottom:5px">2. Add funds</div>
              <div style="font-size:0.77rem;color:var(--text-muted);line-height:1.55">Transfer money into your wallet via EFT or card. Your funds sit in your wallet until you choose to invest.</div>
            </div>
            <div style="padding:14px;border-radius:12px;background:rgba(0,0,0,0.03)">
              <div style="width:30px;height:30px;border-radius:50%;background:rgba(0,150,255,0.12);color:#0096ff;display:flex;align-items:center;justify-content:center;margin-bottom:10px"><i class="fa-solid fa-chart-line" style="font-size:0.85rem"></i></div>
              <div style="font-weight:700;font-size:0.86rem;margin-bottom:5px">3. Choose an investment</div>
              <div style="font-size:0.77rem;color:var(--text-muted);line-height:1.55">Browse products and invest. Your capital is locked for a set term and earns a return. At the end of the term, everything is returned to your wallet.</div>
            </div>
          </div>
        </div>
      </div>`;
    const _heroEl = document.querySelector('#view-overview .portfolio-hero');
    if (_heroEl) _heroEl.before(_howPanel);
  } else if (!_neverInvested && _howPanel) {
    _howPanel.remove();
  }
}

/* ─── Onboarding Wizard ──────────────────────────────────────────── */
/* renderOnboardingWizard and dismissOnboarding stood here.

   They drew a "Getting Started" checklist above the Action Centre with the
   same four steps in different words, its own completion rules, and its own
   buttons — so a client was asked to add funds twice on one screen, and the
   two panels could disagree: this one tested fica_status === 'approved'
   exactly, while the Action Centre normalises what an external provider
   sends, so a client verified as "Approved" was complete in one panel and
   outstanding in the other.

   One list, in the Action Centre. */

function renderPortfolioTrendChart() {
  const canvas = document.getElementById('portfolioTrendChart');
  if (!canvas) return;
  // Skip if canvas is inside a hidden parent (mobile hides portfolio-hero__right).
  // Rendering Chart.js onto a zero-size hidden canvas creates orphan GPU
  // compositor layers on Android WebView that cause content to go blank.
  if (canvas.offsetParent === null) return;

  // ── Build last-12-months buckets ────────────────────────────
  const now = new Date();
  const buckets = [];
  for (let i = 11; i >= 0; i--) {
    const d    = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const next = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
    buckets.push({ label: d.toLocaleString('en-ZA', { month: 'short', year: '2-digit' }), from: d, to: next, net: 0 });
  }

  // ── Compute net value change per month from real transactions ─
  // Deposits/returns add value; withdrawals/fees reduce value.
  // 'investment' moves wallet→investment: no net portfolio change.
  const valueImpact = t => {
    const amt = parseFloat(t.amount) || 0;
    if (['deposit', 'return', 'payout', 'referral_bonus'].includes(t.type)) return amt;
    if (['withdrawal', 'fee'].includes(t.type)) return -amt;
    return 0;
  };

  /* THE HOLDER'S OWN VALUE. A group's payout and returns carry the
     member's investor_id too, so the group's money was drawn as a rise in
     theirs. (What a contribution INTO a group does to a member's portfolio
     value is a separate question this chart does not answer: it scores
     zero, as it did before.) */
  for (const t of (PORTAL.transactions || []).filter(_isOwnTxn)) {
    const d = new Date(Utils.txnDate(t) || 0);
    if (isNaN(d.getTime())) continue;
    for (const b of buckets) {
      if (d >= b.from && d < b.to) { b.net += valueImpact(t); break; }
    }
  }

  // ── Backward-reconstruct: start from today's actual value ───
  // Anchor matches the hero KPI: active investments + wallet balance.
  const currentValue = Math.max(0,
    (parseFloat(PORTAL.investor?.wallet_balance) || 0) +
    (PORTAL.investments || []).filter(i => i.status === 'active').reduce((s, i) => s + (parseFloat(i.amount) || 0), 0)
  );
  const dataRev = []; let val = currentValue;
  // Buckets are ordered oldest→newest; iterate newest→oldest
  for (let i = buckets.length - 1; i >= 0; i--) {
    dataRev.push(Math.max(0, Math.round(val)));
    val -= buckets[i].net;
  }
  const data   = dataRev.reverse();
  const months = buckets.map(b => b.label);

  // ── Y-axis nice min/max ──────────────────────────────────────
  const yMin = Math.max(0, Math.floor(Math.min(...data) * 0.92 / 1000) * 1000);
  const yMax = Math.ceil(Math.max(...data) * 1.08 / 1000) * 1000;

  if (PORTAL.charts.trend) { PORTAL.charts.trend.destroy(); PORTAL.charts.trend = null; }
  PORTAL.charts.trend = Utils.chart(canvas, {
    type: 'line',
    data: {
      labels: months,
      datasets: [{
        label: 'Portfolio Value',
        data,
        borderColor:          '#fec24f',
        borderWidth:          2.5,
        fill:                 true,
        backgroundColor: c => {
          const g = c.chart.ctx.createLinearGradient(0, 0, 0, c.chart.height);
          g.addColorStop(0, 'rgba(254,194,79,0.28)');
          g.addColorStop(1, 'rgba(254,194,79,0.01)');
          return g;
        },
        tension:              0.42,
        pointRadius:          3,
        pointBackgroundColor: '#fec24f',
        pointBorderColor:     'rgba(255,255,255,0.9)',
        pointBorderWidth:     2,
        pointHoverRadius:     6,
        pointHoverBorderWidth:2,
        clip:                 false,
      }]
    },
    options: {
      responsive:          true,
      maintainAspectRatio: false,
      animation:           window.__SVC_NATIVE__ ? false : { duration: 600, easing: 'easeInOutQuart' },
      layout: { padding: { top: 10, right: 12, bottom: 4, left: 4 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor:  'rgba(13,17,23,0.96)',
          titleColor:       '#fec24f',
          bodyColor:        '#e5e7eb',
          borderColor:      'rgba(254,194,79,0.3)',
          borderWidth:      1,
          padding:          12,
          cornerRadius:     10,
          callbacks: {
            label: ctx => `  Portfolio: ${Utils.rand(ctx.parsed.y)}`,
          },
        },
      },
      scales: {
        x: {
          grid:   { display: false },
          border: { display: false },
          ticks:  { color: '#6b7280', font: { size: 10 } },
        },
        y: {
          min:    yMin,
          max:    yMax,
          grid:   { color: 'rgba(0,0,0,0.06)' },
          border: { display: false },
          ticks:  {
            color: '#6b7280', font: { size: 10 },
            callback: v => v >= 1000 ? `R${(v/1000).toFixed(0)}k` : `R${v}`,
          },
        },
      },
    },
  });
}

function renderAllocationChart() {
  const ctx = document.getElementById('allocationChart');
  if (!ctx) return;
  // Skip if canvas is inside a hidden parent — rendering onto a zero-size hidden canvas
  // creates orphan GPU compositor layers on Android WebView that cause content to blank.
  if (ctx.offsetParent === null) return;

  const activeInvests = PORTAL.investments.filter(i => i.status === 'active');
  const byType = {};
  activeInvests.forEach(i => {
    const type = i.product_type || 'other';
    if (!byType[type]) byType[type] = { label: Utils.productInfo(type).label, color: Utils.productInfo(type).color, amount: 0 };
    byType[type].amount += parseFloat(i.amount) || 0;
  });

  const isEmpty = !Object.keys(byType).length;
  if (isEmpty) byType['none'] = { label: 'No Investments', color: '#656565', amount: 1 };

  const labels = Object.values(byType).map(v => v.label);
  const values = Object.values(byType).map(v => v.amount);
  const colors = Object.values(byType).map(v => v.color);
  const total  = values.reduce((s, v) => s + v, 0);

  if (PORTAL.charts.alloc) PORTAL.charts.alloc.destroy();
  PORTAL.charts.alloc = Utils.chart(ctx, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{ data: values, backgroundColor: colors, borderColor: '#ffffff', borderWidth: 2, hoverOffset: 4 }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      animation: window.__SVC_NATIVE__ ? false : undefined,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: c => ` ${c.label}: ${Utils.rand(c.parsed)}` } }
      }
    }
  });

  // Render breakdown list beneath chart
  const list = document.getElementById('allocationList');
  if (!list) return;
  if (isEmpty) {
    list.innerHTML = '<div style="font-size:0.8rem;color:#9ca3af;text-align:center;padding:8px 0">No active investments</div>';
    return;
  }
  list.innerHTML = labels.map((label, idx) => {
    const amt = values[idx];
    const pct = total > 0 ? ((amt / total) * 100).toFixed(1) : '0';
    const color = colors[idx] || '#656565';
    return `<div style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid rgba(0,0,0,0.06)">
      <span style="width:10px;height:10px;border-radius:50%;background:${color};flex-shrink:0"></span>
      <span style="flex:1;font-size:0.8rem;color:var(--text-primary,#1a1a1a)">${label}</span>
      <span style="font-size:0.8rem;font-weight:600;color:var(--text-primary,#1a1a1a)">${Utils.rand(amt)}</span>
      <span style="font-size:0.72rem;color:var(--text-muted,#6b7280);min-width:38px;text-align:right">${pct}%</span>
    </div>`;
  }).join('');
}

async function loadMyInvestments() {
  const grid = document.getElementById('myInvestmentsGrid');
  if (grid && !PORTAL.investments.length) grid.innerHTML = _skeletonCards(3);
  if (!PORTAL.investments.length) await loadPortalData();
  renderMyInvestmentStats();
  renderMyInvestmentCards();
}

function renderMyInvestmentStats() {
  const d = PORTAL.investments;

  /* Capital Deployed is present tense: money at work right now.

     It was `!is_reinvestment` across every status, which answers neither
     question cleanly and errs in both directions at once — it counted capital
     from investments that matured or paid out years ago, while excluding
     reinvestments, which are deployed capital. A rolled-over investment is
     working money whatever funded it.

     Active only, so nothing is double-counted: when an investment matures and
     rolls over, the original leaves this figure as the reinvestment enters. */
  document.getElementById('mi-capital').textContent = Utils.rand(
    d.filter(i => i.status === 'active')
     .reduce((s, i) => s + (parseFloat(i.amount) || 0), 0));

  // Earned means declared. 0 here is a true statement, not a missing figure.
  // Cumulative across the portfolio, which is what "earned" implies.
  document.getElementById('mi-earned').textContent   = Utils.rand(Utils.earnedReturns(d));
  document.getElementById('mi-count').textContent    = d.length;
}

function filterMyInvestments(filter, btn) {
  PORTAL.myInvFilter = filter;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderMyInvestmentCards();
  SVC.track('svc_filter_changed', { filter_type: 'my_investments', filter_value: filter });
}

function populateMyInvProductFilter() {
  const container = document.getElementById('myInvProductFilter');
  if (!container) return;
  const types = [...new Set((PORTAL.investments || []).map(i => i.product_type).filter(Boolean))];
  const cur = container.dataset.activeType || '';
  const items = [
    { value: '', icon: 'fa-layer-group', label: 'All' },
    ...types.map(t => {
      const pi = Utils.productInfo(t);
      return { value: t, icon: pi.icon, label: (pi.label || t).replace(/\s*\(\d+yr\)/gi, '').replace(/\s+Investments?\b/gi, '').trim(), color: pi.color };
    })
  ];
  container.innerHTML = items.map(item => `
    <button class="prod-type-tile${item.value === cur ? ' active' : ''}"
            data-type="${_esc(item.value)}"
            onclick="filterMyInvProduct('${_esc(item.value)}')"
            ${item.color ? `style="--tile-color:${item.color}"` : ''}>
      <i class="fa-solid ${item.icon}"></i>
      <span>${_esc(item.label)}</span>
    </button>`).join('');
}

function filterMyInvProduct(type) {
  const container = document.getElementById('myInvProductFilter');
  if (!container) return;
  container.dataset.activeType = type;
  container.querySelectorAll('.prod-type-tile').forEach(b =>
    b.classList.toggle('active', b.dataset.type === type)
  );
  renderMyInvestmentCards();
}

function _groupInvsByPool(investments) {
  const map = new Map();
  for (const inv of investments) {
    const key = inv.pool_id || ('_solo_' + inv.id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(inv);
  }
  for (const group of map.values()) {
    group.sort((a, b) => new Date(a.investment_date || a.start_date || a.created_at) - new Date(b.investment_date || b.start_date || b.created_at));
  }
  return [...map.values()];
}

function toggleInvBreakdown(uid) {
  const el = document.getElementById('breakdown-' + uid);
  const icon = document.getElementById('icon-' + uid);
  if (!el) return;
  const open = el.style.display !== 'none';
  el.style.display = open ? 'none' : 'block';
  if (icon) icon.className = open ? 'fa-solid fa-list' : 'fa-solid fa-list-ul';
}

function renderMyInvestmentCards() {
  populateMyInvProductFilter();
  const grid = document.getElementById('myInvestmentsGrid');
  const _pf = document.getElementById('myInvProductFilter');
  const productFilter = _pf?.dataset?.activeType || _pf?.value || '';
  let items = PORTAL.myInvFilter === 'all' ? PORTAL.investments : PORTAL.investments.filter(i => i.status === PORTAL.myInvFilter);
  if (productFilter) items = items.filter(i => i.product_type === productFilter);

  if (!items.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">
  <i class="fa-solid fa-seedling" style="font-size:3rem;color:var(--gold);opacity:0.7;margin-bottom:16px;display:block"></i>
  <div class="empty-state__title">No investments yet</div>
  <div class="empty-state__sub">Start growing your wealth today.</div>
  <button onclick="navigate('marketplace',null)" class="btn--primary" style="margin-top:16px;padding:10px 24px;border-radius:8px;font-size:0.85rem;font-weight:700;border:none;cursor:pointer;background:linear-gradient(135deg,#fec24f,#fec24f);color:#000">Browse Investment Pools →</button>
</div>`;
    return;
  }

  // Soonest maturity first — what a client needs to act on comes first, not
  // whatever order the API happened to return.
  const groups = _groupInvsByPool(items).sort((a, b) => Utils.byGroupMaturity(a, b));

  grid.innerHTML = groups.map(group => {
    const inv = group[0];
    const pi = Utils.productInfo(inv.product_type);
    const days = Utils.daysRemaining(inv.maturity_date);
    const progress = days !== null ? Math.min(100, Math.max(0, 100 - (days / (365 * 1.5) * 100))) : 100;
    const isPaidOut = inv.status === 'matured' || inv.status === 'paid_out';
    const multiple = group.length > 1;
    const totalAmount = group.reduce((s, i) => s + (i.amount || 0), 0);
    // Posted only — the benchmark fallback here showed an unearned figure.
    const totalReturn = Utils.earnedReturns(group);
    /* Returns are posted by setting the pool's actual rate, and that happens
       while the pool is still active. The stats below only showed return
       figures once the investment had matured, so a client whose returns had
       already been declared saw nothing here — sometimes for months. null when
       nothing has been posted, which is what keeps a projection off the card. */
    const posted = Utils.postedReturnTotal(group);
    const uid = 'pool_' + (inv.pool_id || inv.id);
    const _poolRec = inv.pool_id ? (PORTAL.pools || []).find(p => p.id === inv.pool_id) : null;
    /* The investment's own start, not the pool's. This preferred the pool —
       and fell back to its CLOSE date plus a day when the pool had no
       investment start — so every investment in a pool showed the same date
       regardless of when it was actually made. */
    const _invStartDate = svcInvestmentStart(inv, _poolRec);

    const breakdownRows = multiple ? group.map(i => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-top:1px solid var(--border);font-size:0.78rem">
        <span style="color:var(--text-muted)">${Utils.date(i.investment_date || i.start_date || i.created_at)}</span>
        <span style="color:var(--gold);font-weight:700">${Utils.rand(i.amount)}</span>
      </div>`).join('') : '';

    return `
      <div class="my-inv-card ${isPaidOut ? 'my-inv-card--paidout' : ''}">
        <div class="my-inv-card__header">
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
              <i class="fa-solid ${pi.icon}" style="color:${pi.color}"></i>
              <span class="my-inv-card__name">${_esc(inv.pool_name)}</span>
            </div>
            <div class="my-inv-card__partner">${inv.investor_id}${multiple ? ` · <span style="color:var(--gold)">${group.length} investments</span>` : ''}</div>
          </div>
          ${Utils.statusBadge(inv.status)}
        </div>

        ${!isPaidOut ? `
          <div class="my-inv-progress">
            <div class="my-inv-progress__label">
              <span>Term Progress</span>
              <span>${days !== null ? days + ' days remaining' : Utils.date(inv.maturity_date)}</span>
            </div>
            <div class="progress-bar"><div class="progress-fill" style="width:${progress}%"></div></div>
          </div>
        ` : ''}

        <div class="my-inv-card__stats">
          <div class="mic-stat"><span class="mic-stat__label">${multiple ? 'Total Invested' : 'Amount Invested'}</span><span class="mic-stat__value mic-stat__value--gold">${Utils.rand(totalAmount)}</span></div>
          <div class="mic-stat"><span class="mic-stat__label">Start Date</span><span class="mic-stat__value">${Utils.date(_invStartDate)}</span></div>
          <div class="mic-stat"><span class="mic-stat__label">Maturity Date</span><span class="mic-stat__value">${Utils.date(inv.maturity_date)}</span></div>
          ${isPaidOut ? `
          <div class="mic-stat"><span class="mic-stat__label">Return Rate</span><span class="mic-stat__value">${(() => { const _r = Utils.effectiveRate(inv); return _r != null ? Utils.pct(_r) : '—'; })()}</span></div>
          <div class="mic-stat"><span class="mic-stat__label">Capital + Return</span><span class="mic-stat__value" style="color:var(--green)">${Utils.rand(totalAmount + totalReturn)}</span></div>
          ` : posted ? `
          <div class="mic-stat"><span class="mic-stat__label">Actual Rate</span><span class="mic-stat__value" style="color:var(--green)">${Utils.pct(posted.rate)}</span></div>
          <div class="mic-stat"><span class="mic-stat__label">Returns Earned</span><span class="mic-stat__value" style="color:var(--green)">${Utils.rand(posted.amount)}</span></div>
          ` : ''}
        </div>

        ${multiple ? `
          <button class="btn btn--ghost btn--full btn--sm" onclick="toggleInvBreakdown('${uid}')" style="margin-top:4px;font-size:0.73rem">
            <i class="fa-solid fa-list" id="icon-${uid}"></i> View ${group.length} investments
          </button>
          <div id="breakdown-${uid}" style="display:none;padding:0 2px">
            ${breakdownRows}
          </div>
        ` : ''}

        ${inv.status === 'active' ? (() => {
          /* The button read "Set Maturity Instruction" whether or not one was
             already set, so the only way to find out was to open the modal —
             one investment at a time. State first, then an action that says
             what it will do. */
          const st = Utils.maturityInstructionState(group);
          const call = multiple
            ? `openPoolMaturityModal(${JSON.stringify(inv.pool_id)})`
            : `openMaturityModal(${JSON.stringify(inv.id)})`;

          /* A payout-only product has nothing to decide. Left to the cue
             below it would carry the amber "No instruction set" warning and a
             "Set Maturity Instruction" button leading to a form with one
             disabled option — chasing a client for a choice that does not
             exist, on the product whose whole point is that it concludes. */
          if (Utils.isPayoutOnlyProduct(inv.product_type)) {
            return `
          <div style="display:flex;align-items:center;gap:7px;margin-top:8px;padding:7px 10px;border-radius:8px;
                      background:${EIF_ACCENT()}14;border:1px solid ${EIF_ACCENT()}33;font-size:0.74rem">
            <i class="fa-solid fa-circle-check" style="color:${EIF_ACCENT()}"></i>
            <span style="color:var(--text-muted)">At maturity</span>
            <span style="margin-left:auto;color:${EIF_ACCENT()};font-weight:700;text-align:right">Paid out in full</span>
          </div>`;
          }

          const CUE = {
            all:     { icon: 'fa-circle-check',           color: '#22c55e', lead: 'Instruction set' },
            partial: { icon: 'fa-circle-half-stroke',     color: '#fec24f', lead: 'Partly set' },
            mixed:   { icon: 'fa-circle-half-stroke',     color: '#fec24f', lead: 'Instructions differ' },
            none:    { icon: 'fa-triangle-exclamation',   color: '#fec24f', lead: 'No instruction set' },
          }[st.state];

          // Only chase the client when the decision is actually close.
          const urgent = st.state !== 'all' && days !== null && days <= 30;
          const colour = st.state === 'all' ? CUE.color : (urgent ? '#ff5229' : CUE.color);

          return `
          <div style="display:flex;align-items:center;gap:7px;margin-top:8px;padding:7px 10px;border-radius:8px;
                      background:${colour}14;border:1px solid ${colour}33;font-size:0.74rem">
            <i class="fa-solid ${urgent && st.state !== 'all' ? 'fa-triangle-exclamation' : CUE.icon}" style="color:${colour}"></i>
            <span style="color:var(--text-muted)">${CUE.lead}</span>
            ${st.state === 'all' || st.state === 'partial' || st.state === 'mixed'
              ? `<span style="margin-left:auto;color:${colour};font-weight:700;text-align:right">${_esc(st.label)}</span>`
              : `<span style="margin-left:auto;color:${colour};font-weight:700">${urgent ? `${days} day${days === 1 ? '' : 's'} left` : 'Optional for now'}</span>`}
          </div>
          <button class="btn btn--secondary btn--full btn--sm" onclick='${call}' style="margin-top:6px;font-size:0.76rem">
            <i class="fa-solid ${st.state === 'none' ? 'fa-hourglass-half' : 'fa-pen-to-square'}"></i>
            ${st.state === 'none' ? 'Set Maturity Instruction' : 'Change Maturity Instruction'}
          </button>`;
        })() : ''}
      </div>
    `;
  }).join('');
}

function _switchTxnTab(tab, btn) {
  document.querySelectorAll('#txnTabBar .tab-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  const allTab = document.getElementById('txnAllTab');
  const retTab = document.getElementById('txnReturnsTab');
  if (allTab) allTab.style.display = tab === 'all' ? '' : 'none';
  if (retTab) retTab.style.display = tab === 'returns' ? '' : 'none';
  if (tab === 'returns') _renderReturnHistory();
  SVC.track('svc_tab_changed', { section: 'transactions', tab });
}

function _renderReturnHistory() {
  const el = document.getElementById('txnReturnsTab');
  if (!el) return;
  const returns = PORTAL.transactions
    .filter(t => _isOwnTxn(t)
                 && ['return','payout','referral_bonus'].includes(t.type) && t.status !== 'rejected')
    .sort((a,b) => new Date(b.transaction_date||b.created_at) - new Date(a.transaction_date||a.created_at));

  if (!returns.length) {
    el.innerHTML = '<div class="empty-state"><i class="fa-solid fa-chart-line"></i><p>No return payments yet. Returns are paid when your investments mature.</p></div>';
    return;
  }

  let running = 0;
  const typeLabel = { return: 'Return Payment', payout: 'Payout', referral_bonus: 'Referral Bonus' };
  const typeColor = { return: '#22c55e', payout: '#fec24f', referral_bonus: '#eda5ff' };

  el.innerHTML = `
    <div class="panel mb-16">
      <div class="panel__header"><span class="panel__title">Returns Received</span>
        <span style="font-weight:800;color:#22c55e">${Utils.rand(returns.reduce((s,t)=>s+Math.abs(parseFloat(t.amount)||0),0))}</span>
      </div>
      <div class="panel__body" style="padding:0">
        ${returns.map((t, i) => {
          running += Math.abs(parseFloat(t.amount) || 0);
          const color = typeColor[t.type] || '#22c55e';
          return `<div style="display:flex;align-items:center;gap:14px;padding:14px 16px;border-bottom:1px solid rgba(0,0,0,0.06)${i===returns.length-1?';border-bottom:none':''}">
            <div style="width:36px;height:36px;border-radius:50%;background:${color}22;display:flex;align-items:center;justify-content:center;flex-shrink:0">
              <i class="fa-solid fa-arrow-trend-up" style="color:${color};font-size:0.85rem"></i>
            </div>
            <div style="flex:1;min-width:0">
              <div style="font-size:0.82rem;font-weight:700;color:#1a1a1a">${typeLabel[t.type]||t.type}</div>
              <div style="font-size:0.72rem;color:#6b7280">${t.description||t.pool_id||'—'} · ${Utils.date(t.transaction_date||t.created_at)}</div>
            </div>
            <div style="text-align:right;flex-shrink:0">
              <div style="font-weight:800;color:${color}">${Utils.rand(Math.abs(parseFloat(t.amount)||0))}</div>
              <div style="font-size:0.68rem;color:#9ca3af">Running: ${Utils.rand(running)}</div>
            </div>
          </div>`;
        }).join('')}
      </div>
    </div>`;
}

/* ─── Refresh every wallet balance element on the page ─── */
function _refreshWalletUI(balance) {
  const fmt = Utils.rand(balance);
  // Overview KPI
  const povWallet = document.getElementById('pov-wallet');
  if (povWallet) povWallet.textContent = fmt;
  // Wallet view balance
  const wbEl = document.getElementById('walletBalance');
  if (wbEl) wbEl.textContent = fmt;
  // Overview total portfolio value (invested + wallet + returns)
  const inv = PORTAL.investor;
  if (inv) {
    // Through the shared definition. This element is also written by
    // renderPortfolioHero; the two used different formulas, so which figure a
    // client saw depended on which rendered last.
    const totalValue   = Utils.portfolioValue(PORTAL.investments, balance);
    const povTotal = document.getElementById('pov-total');
    if (povTotal) povTotal.textContent = Utils.rand(totalValue);
  }
}

/* ── Paying in from outside South Africa ──────────────────────────────
 *
 * Source: the Foreign Investor Funds Process. These figures are the SERVER'S
 * — server/services/foreignInvestor.js holds them, and
 * check-foreign-investor-funds asserts this copy still agrees with it,
 * because a bank account number that is right in one of two places is the
 * failure this duplication invites. portal-core cannot require() the service,
 * so the copy is held honest rather than avoided.
 *
 * Shown only to a non-resident. A South African client paying from a South
 * African bank does not need a SWIFT code, and the four rules below are about
 * money crossing a border.
 */
/* The figures, inside a function: portal-core may declare no top-level
   state and no load-time statements, because it is loaded alongside scripts
   that would redeclare a shared const. check-portal-split holds that, and it
   caught these as consts on the first attempt. */
function _svcForeignFunding() {
  return {
    bank: {
      bank:          'First National Bank (FNB)',
      accountName:   'SmartVest Financial Services',
      accountNumber: '63058190794',
      branchCode:    '250655',
      swift:         'FIRNZAJJ',
    },
    rules: [
      'Send rands (ZAR) only. Convert on your side — we cannot accept foreign currency, crypto or stablecoins.',
      'You pay all foreign exchange costs, both in and out. Returns are calculated in rands, so the exchange rate risk is yours.',
      'Pay from your own account or card. We cannot accept a payment from anybody else, and a third-party payment has to be sent back.',
      'Use your account number as the payment reference, every time.',
    ],
    noIban: 'South Africa does not use IBAN. Give your bank the account number and the '
          + 'SWIFT code, and the branch code if it asks for a sort code.',
  };
}

/* residency_status is what staff set; country_of_residence is what the client
   answered at signup. Neither being set reads as resident, because the
   platform was South-African-only and guessing the other way would show every
   existing client a panel about sending money from abroad. */
function svcIsNonResident(inv) {
  if (!inv) return false;
  const st = String(inv.residency_status || '').trim().toLowerCase();
  if (st === 'non_resident') return true;
  if (st === 'resident')     return false;
  const c = String(inv.country_of_residence || '').trim().toLowerCase();
  if (!c) return false;
  return !['south africa', 'south african', 'za', 'rsa'].includes(c);
}

/* ── The non-resident declaration ─────────────────────────────────────
 *
 * Staff marking a client as a non-resident is what puts this in front of
 * them: the server decides whether one is owed, and the portal asks on the
 * next load after that. The WORDING COMES FROM THE SERVER rather than being
 * written here — it is a signed declaration, and a client must not be shown
 * one version while another is recorded against their name.
 *
 * It is modal and has no close button, because it is a condition of holding
 * the account rather than a notice. Everything behind it still renders, so
 * nothing is hidden from them; they simply cannot carry on past it without
 * answering. Declining leaves it outstanding and says who to talk to — a
 * client who can no longer declare these things has something to tell us,
 * and the right next step is a conversation, not a locked screen.
 */
async function svcCheckNonResidentDeclaration() {
  let d;
  try {
    d = await API._fetch('GET', 'foreign-funds/my-declaration');
  } catch (_) { return; }               // offline, or not an investor — ask again next load
  if (!d || !d.required) return;
  svcShowNonResidentDeclaration(d);
}

function svcShowNonResidentDeclaration(d) {
  const prev = document.getElementById('svc-nrd');
  if (prev) prev.remove();

  const ov = document.createElement('div');
  ov.id = 'svc-nrd';
  /* NEAR THE TOP, not pinned to the bottom. As a bottom sheet it opened
     below the fold on a desktop — the heading and the first clauses were
     off screen, and what a person saw first was the button. A declaration
     is read before it is agreed to, so it starts where reading starts. */
  ov.style.cssText = 'position:fixed;inset:0;z-index:99997;background:rgba(6,10,15,0.82);'
                   + 'display:flex;align-items:flex-start;justify-content:center;'
                   + 'padding:max(4vh, 16px) 16px 16px;overflow:auto;'
                   + 'backdrop-filter:blur(3px)';
  ov.innerHTML =
    '<div style="background:#fff;border-radius:16px;width:100%;max-width:520px;'
         + 'max-height:92vh;overflow:auto;padding:22px 20px '
         + 'calc(20px + env(safe-area-inset-bottom, 0px));'
         + 'box-shadow:0 24px 60px rgba(0,0,0,0.45)">'
      + '<div style="font-weight:800;font-size:1.05rem;margin-bottom:4px">'
        + _esc(d.title || 'Declaration') + '</div>'
      + `<div style="font-size:0.82rem;color:#4b5563;line-height:1.55;margin-bottom:14px">`
        + _esc(d.intro || '') + '</div>'
      + '<ol style="margin:0 0 16px;padding-left:20px;font-size:0.82rem;line-height:1.6;color:#111">'
        + (d.clauses || []).map(c => `<li style="margin-bottom:9px">${_esc(c)}</li>`).join('')
      + '</ol>'
      + `<div style="font-size:0.7rem;color:#6b7280;margin-bottom:14px">`
        + 'Version ' + _esc(d.version || '') + ' · the date and wording you agree to are '
        + 'recorded on your profile.</div>'
      + '<button id="svc-nrd-agree" class="btn btn--primary" style="width:100%;margin-bottom:8px">'
        + 'I confirm all of the above</button>'
      + '<button id="svc-nrd-later" style="width:100%;background:none;border:none;'
        + 'color:#6b7280;font-size:0.8rem;padding:9px;cursor:pointer">'
        + 'I cannot confirm this</button>'
    + '</div>';
  document.body.appendChild(ov);

  ov.querySelector('#svc-nrd-agree').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Saving…';
    try {
      await API._fetch('POST', 'foreign-funds/my-declaration', { agreed: true });
      ov.remove();
      Toast.success('Thank you — your declaration is on file.');
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'I confirm all of the above';
      Toast.error((err && err.message) || 'Could not save that. Please try again.');
    }
  };
  ov.querySelector('#svc-nrd-later').onclick = () => {
    ov.remove();
    Toast.error('We will ask again next time you sign in. If any of this has '
              + 'changed for you, please contact us so we can help.');
  };
}

function renderForeignFundingPanel() {
  const host = document.getElementById('walletForeignPanel');
  if (!host) return;
  if (!svcIsNonResident(PORTAL.investor)) { host.style.display = 'none'; host.innerHTML = ''; return; }

  const F   = _svcForeignFunding();
  const B   = F.bank;
  const ref = _esc(PORTAL.investor?.id || '');
  const row = (label, value, mono) =>
    `<div class="info-row"><span class="info-row__label">${_esc(label)}</span>`
    + `<span class="info-row__value"${mono ? ' style="font-family:monospace"' : ''}>${_esc(value)}</span></div>`;

  host.style.display = '';
  host.innerHTML =
    '<div class="panel__header"><span class="panel__title">'
      + '<i class="fa-solid fa-globe" style="margin-right:7px;color:#eda5ff"></i>'
      + 'Paying from outside South Africa</span></div>'
    + '<div class="panel__body">'
      + '<div class="info-list">'
        + row('Bank', B.bank)
        + row('Account Name', B.accountName)
        + row('Account No.', B.accountNumber, true)
        + row('Branch Code', B.branchCode, true)
        + row('SWIFT / BIC', B.swift, true)
        + `<div class="info-row"><span class="info-row__label">Reference</span>`
          + `<span class="info-row__value text-gold">${ref}</span></div>`
      + '</div>'
      + `<div style="font-size:0.74rem;color:#6b7280;margin-top:10px;padding:9px 11px;`
        + `background:#F0F2F5;border-radius:6px;line-height:1.5">`
        + `<i class="fa-solid fa-circle-info" style="color:var(--blue)"></i> `
        + _esc(F.noIban) + '</div>'
      + '<ul style="margin:12px 0 0;padding-left:18px;font-size:0.76rem;line-height:1.6;color:#4b5563">'
        + F.rules.map(r => `<li style="margin-bottom:5px">${_esc(r)}</li>`).join('')
      + '</ul>'
    + '</div>';
}

async function loadWallet() {
  if (!PORTAL.investor) await loadPortalData();
  document.getElementById('walletBalance').textContent = Utils.rand(PORTAL.investor?.wallet_balance || 0);
  // Update recurring badge
  const badge = document.getElementById('recurringActiveBadge');
  if (badge) badge.style.display = PORTAL.investor?.recurring_enabled ? 'inline-flex' : 'none';
  // Set EFT reference to actual investor ID
  const eftRef = document.getElementById('walletEftRef');
  if (eftRef) eftRef.textContent = PORTAL.investor?.id || DEMO_INVESTOR_ID;
  renderForeignFundingPanel();

  _loadAutoTopUpCard().catch(() => {});
  renderWalletReadinessPanel();
  // Pre-render recurring tab if it's already visible (or will be on re-render)
  if (document.getElementById('walletRecurringTab')?.style.display !== 'none') _renderRecurringTab();

  const activity = document.getElementById('walletActivity');
  /* THIS WALLET'S OWN ACTIVITY.
   *
   * A sub-account's rows carry the holder's investor_id as well, so this
   * listed the group's deposits, payouts and contributions beside the
   * person's own money — and at the same time left OUT the one row that
   * belongs here, the transfer out of this wallet that funded the group,
   * because transfer_out was not in the list of types.
   *
   * So it showed what other people did with the group's money and hid what
   * this person did with theirs. Both halves fixed: rows belonging to a
   * sub-account are its own screen's business, and a transfer either way is
   * this wallet's. */
  const walletTxns = [...PORTAL.transactions]
    .filter(_isOwnTxn)
    .filter(t => ['deposit', 'return', 'payout', 'referral_bonus', 'withdrawal',
                  'gift_sent', 'gift_received', 'transfer_out', 'transfer_in'].includes(t.type))
    .sort((a, b) => new Date(b.transaction_date || b.created_at || 0) - new Date(a.transaction_date || a.created_at || 0))
    .slice(0, 8);

  if (!walletTxns.length) {
    activity.innerHTML = `<div class="empty-state">
      <i class="fa-solid fa-wallet" style="font-size:3rem;color:var(--gold);opacity:0.7;margin-bottom:16px;display:block"></i>
      <div class="empty-state__title">No wallet activity yet</div>
      <div class="empty-state__sub">Top up once and this feed will start showing deposits, returns, payouts, and withdrawals in one place.</div>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px">
        <button class="btn btn--primary btn--sm" onclick="openTopUpModal()"><i class="fa-solid fa-plus"></i> Top up wallet</button>
        <button class="btn btn--secondary btn--sm" onclick="navigate('marketplace',document.querySelector('[data-view=marketplace]'))"><i class="fa-solid fa-layer-group"></i> Browse pools</button>
      </div>
    </div>`;
    return;
  }

  activity.innerHTML = walletTxns.map(t => {
    const isOut = ['withdrawal', 'gift_sent'].includes(t.type);
    const colour = isOut ? '#ef4444' : '#22c55e';
    const sign   = isOut ? '−' : '+';
    /* pending_aml is a deposit that has arrived and is being checked before
       it reaches the wallet. It must not read as "Pending" beside a pending
       withdrawal — one is money the client is waiting for and the other is
       money they asked to send — and it must not read as nothing at all,
       which is what an unknown status did: the payment would appear with no
       mark on it while the balance above did not move. */
    const statusTag = t.status === 'pending' ? ' <span style="font-size:0.7rem;background:rgba(254,194,79,0.15);color:#fec24f;padding:1px 6px;border-radius:4px;font-weight:600">Pending</span>' :
                      t.status === 'pending_aml' ? ' <span style="font-size:0.7rem;background:rgba(237,165,255,0.18);color:#eda5ff;padding:1px 6px;border-radius:4px;font-weight:600">Being checked</span>' :
                      t.status === 'rejected' ? ' <span style="font-size:0.7rem;background:rgba(239,68,68,0.12);color:#ef4444;padding:1px 6px;border-radius:4px;font-weight:600">Rejected</span>' : '';
    return `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid rgba(0,0,0,0.06)">
      <div>
        <div style="font-size:0.82rem;font-weight:600;color:#1a1a1a">${t.description || t.type?.replace(/_/g, ' ')}${statusTag}</div>
        <div style="font-size:0.7rem;color:#9ca3af">${Utils.date(Utils.txnDate(t))}</div>
      </div>
      <span style="font-weight:700;color:${colour}">${sign}${Utils.rand(Math.abs(t.amount))}</span>
    </div>
  `}).join('');
}

function _switchWalletTab(tab, btn) {
  document.querySelectorAll('#view-wallet .tab-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  const ov = document.getElementById('walletOverviewTab');
  const rc = document.getElementById('walletRecurringTab');
  if (ov) ov.style.display = tab === 'overview' ? '' : 'none';
  if (rc) rc.style.display = tab === 'recurring' ? '' : 'none';
  if (tab === 'recurring') _renderRecurringTab();
  SVC.track('svc_tab_changed', { section: 'wallet', tab });
}

function _renderRecurringTab() {
  const inv = PORTAL.investor;
  const statusCard = document.getElementById('recurringStatusCard');
  const listEl     = document.getElementById('recurringInvestmentsList');
  if (!statusCard || !listEl) return;

  const PRODUCT_LABELS = { cattle:'Cattle Finance', solar_7yr:'Solar Energy 7yr', solar_6yr:'Solar Energy 6yr', solar_5yr:'Solar Energy 5yr', short_term:'Short Term', smme:'Short Term', delivery_bike:'Delivery Bike', other:'Other' };
  const productType = inv?.recurring_product_type;
  const isActive    = !!(inv?.recurring_enabled && inv?.recurring_amount && productType);
  const day         = inv?.recurring_day || 1;

  const badge = document.getElementById('recurringActiveBadge');
  if (badge) badge.style.display = isActive ? 'inline-flex' : 'none';

  if (isActive) {
    const today     = new Date();
    const thisMonth = new Date(today.getFullYear(), today.getMonth(), day);
    const nextRun   = thisMonth > today
      ? thisMonth
      : new Date(today.getFullYear(), today.getMonth() + 1, day);
    const daysUntil = Math.ceil((nextRun - today) / 86400000);
    const suffix    = day === 1 ? 'st' : day === 2 ? 'nd' : day === 3 ? 'rd' : 'th';
    statusCard.innerHTML = `
      <div class="wallet-card__label">Recurring Investment
        <span style="background:rgba(34,197,94,0.15);color:#22c55e;font-size:0.65rem;font-weight:700;padding:2px 8px;border-radius:20px;margin-left:8px;vertical-align:middle">Active</span>
      </div>
      <div class="wallet-card__value" style="color:#fec24f">${Utils.rand(inv.recurring_amount)}<span style="font-size:0.85rem;font-weight:500;color:#6b7280;margin-left:4px">/ month</span></div>
      <div class="wallet-card__sub"><i class="fa-solid fa-layer-group" style="margin-right:4px"></i>${PRODUCT_LABELS[productType] || productType} &nbsp;·&nbsp; Every ${day}${suffix} of the month &nbsp;·&nbsp; Next in <strong>${daysUntil} day${daysUntil !== 1 ? 's' : ''}</strong></div>
      <div class="wallet-card__actions">
        <button class="btn btn--secondary" onclick="openRecurringModal()"><i class="fa-solid fa-pen"></i> Edit</button>
        <button class="btn btn--secondary" style="color:#ef4444;border-color:rgba(239,68,68,0.3)" onclick="_cancelRecurring()"><i class="fa-solid fa-xmark"></i> Cancel</button>
      </div>`;
  } else {
    statusCard.innerHTML = `
      <div class="wallet-card__label">Recurring Investment</div>
      <div class="wallet-card__value" style="font-size:1.1rem;color:#9ca3af">Not active</div>
      <div class="wallet-card__sub">Automate monthly investments into any open pool each month</div>
      <div class="wallet-card__actions">
        <button class="btn btn--primary" onclick="openRecurringModal()"><i class="fa-solid fa-plus"></i> Set Up Recurring</button>
      </div>`;
  }

  // Show all active investments placed by the recurring cron (INV-RC- prefix),
  // plus any active investments matching the currently configured product type
  const recurringInvs = (PORTAL.investments || []).filter(i =>
    i.status === 'active' && (
      (i.id && i.id.startsWith('INV-RC-')) ||
      (productType && i.product_type === productType)
    )
  );

  if (!recurringInvs.length) {
    listEl.innerHTML = `<div class="empty-state" style="padding:20px"><i class="fa-solid fa-rotate"></i><p>${isActive ? 'Your first recurring investment will be processed at the start of next month.' : 'Set up a recurring investment to automate your monthly savings.'}</p></div>`;
  } else {
    listEl.innerHTML = recurringInvs.map(ri => {
      const pi       = Utils.productInfo(ri.product_type);
      const daysLeft = Utils.daysRemaining(ri.end_date);
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px;border-bottom:1px solid rgba(0,0,0,0.06)">
          <div style="display:flex;align-items:center;gap:10px">
            <div style="width:36px;height:36px;border-radius:8px;background:${pi.color}18;color:${pi.color};display:flex;align-items:center;justify-content:center;flex-shrink:0">
              <i class="fa-solid ${pi.icon}"></i>
            </div>
            <div>
              <div style="font-size:0.82rem;font-weight:600;color:#1a1a1a">${ri.pool_name || pool?.name || 'Investment'}</div>
              <div style="font-size:0.7rem;color:#9ca3af">Started ${Utils.date(ri.start_date)}${daysLeft !== null ? ' · ' + daysLeft + 'd remaining' : ''}</div>
            </div>
          </div>
          <div style="text-align:right;flex-shrink:0">
            <div style="font-weight:700;color:#1a1a1a">${Utils.rand(ri.amount)}</div>
          </div>
        </div>`;
    }).join('');
  }
}

async function _cancelRecurring() {
  const ok = await Confirm.ask('Cancel your recurring investment? You can set it up again at any time.', { confirmLabel: 'Yes, Cancel', confirmClass: 'btn--danger' });
  if (!ok) return;
  const investorId = PORTAL.investor?.id || DEMO_INVESTOR_ID;
  try {
    await API._fetch('PATCH', `tables/investors/${investorId}`, {
      recurring_enabled: false, recurring_amount: null,
      recurring_product_type: null, recurring_day: null,
    });
    if (PORTAL.investor) {
      PORTAL.investor.recurring_enabled      = false;
      PORTAL.investor.recurring_amount       = null;
      PORTAL.investor.recurring_product_type = null;
      PORTAL.investor.recurring_day          = null;
    }
    Toast.success('Recurring investment cancelled');
    _renderRecurringTab();
    _renderRecurringStatusSummary();
  } catch (e) { Toast.error('Failed to cancel recurring investment'); }
}

async function _loadAutoTopUpCard() {
  const container = document.getElementById('autoTopUpCard');
  if (!container) return;

  try {
    const [cardRes, settingsRes] = await Promise.all([
      API._fetch('GET', 'payments/topup-card'),
      API._fetch('GET', 'payments/auto-topup'),
    ]);
    _autoTopUpCard     = cardRes.card || null;
    _autoTopUpSettings = settingsRes;
  } catch (e) {
    _autoTopUpCard = null;
    _autoTopUpSettings = null;
  }

  _renderAutoTopUpCard(container);
}

function _cardIcon(type) {
  const t = (type || '').toLowerCase();
  if (t.includes('visa'))       return '<i class="fa-brands fa-cc-visa"   style="color:#1a1f71;font-size:1.4rem"></i>';
  if (t.includes('mastercard')) return '<i class="fa-brands fa-cc-mastercard" style="font-size:1.4rem"></i>';
  if (t.includes('amex'))       return '<i class="fa-brands fa-cc-amex"   style="color:#016fcb;font-size:1.4rem"></i>';
  return '<i class="fa-solid fa-credit-card" style="font-size:1.2rem;color:#6b7280"></i>';
}

function _renderAutoTopUpCard(container) {
  const card     = _autoTopUpCard;
  const settings = _autoTopUpSettings;
  const enabled  = settings?.auto_topup_enabled;
  const amount   = settings?.auto_topup_amount;
  const day      = settings?.auto_topup_day || 1;

  const suffix = day === 1 ? 'st' : day === 2 ? 'nd' : day === 3 ? 'rd' : 'th';

  if (!card) {
    container.innerHTML = `
      <div style="display:flex;align-items:center;gap:14px;padding:16px">
        <div style="width:42px;height:42px;border-radius:10px;background:rgba(254,194,79,0.1);display:flex;align-items:center;justify-content:center;flex-shrink:0">
          <i class="fa-solid fa-rotate" style="color:#fec24f;font-size:1.1rem"></i>
        </div>
        <div style="flex:1">
          <div style="font-weight:700;font-size:0.88rem;color:#1a1a1a">Auto Wallet Top-Up</div>
          <div style="font-size:0.75rem;color:#6b7280;margin-top:2px">Complete a Paystack payment to save your card, then enable auto top-up.</div>
        </div>
        <button class="btn btn--secondary btn--sm" onclick="openTopUpModal('paystack')">
          <i class="fa-solid fa-plus"></i> Add Card
        </button>
      </div>`;
    return;
  }

  container.innerHTML = `
    <div style="padding:16px">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px">
        <div style="width:42px;height:42px;border-radius:10px;background:rgba(254,194,79,0.1);display:flex;align-items:center;justify-content:center;flex-shrink:0">
          <i class="fa-solid fa-rotate" style="color:#fec24f;font-size:1.1rem"></i>
        </div>
        <div style="flex:1">
          <div style="font-weight:700;font-size:0.88rem;color:#1a1a1a">Auto Wallet Top-Up</div>
          <div style="font-size:0.75rem;color:#6b7280;margin-top:1px">Automatically charge your saved card on a set day each month</div>
        </div>
        ${enabled
          ? `<span style="background:rgba(34,197,94,0.12);color:#22c55e;font-size:0.68rem;font-weight:700;padding:3px 9px;border-radius:20px;border:1px solid rgba(34,197,94,0.3);white-space:nowrap">ACTIVE</span>`
          : `<span style="background:rgba(107,114,128,0.1);color:#6b7280;font-size:0.68rem;font-weight:700;padding:3px 9px;border-radius:20px;border:1px solid rgba(107,114,128,0.2);white-space:nowrap">INACTIVE</span>`
        }
      </div>

      <div style="background:#F9FAFB;border-radius:10px;padding:12px 14px;margin-bottom:12px;display:flex;align-items:center;gap:10px">
        ${_cardIcon(card.card_type)}
        <div>
          <div style="font-size:0.82rem;font-weight:700;color:#1a1a1a">
            ${card.card_type ? card.card_type.replace(/^\w/, c => c.toUpperCase()) : 'Card'} •••• ${card.last4 || '????'}
          </div>
          <div style="font-size:0.7rem;color:#6b7280">${card.bank || ''} · Expires ${card.exp_month || '??'}/${card.exp_year || '??'}</div>
        </div>
        <button onclick="_removeTopUpCard()" style="margin-left:auto;background:none;border:none;color:#ef4444;font-size:0.72rem;font-weight:600;cursor:pointer;padding:4px 8px;border-radius:4px;transition:background 0.15s" onmouseover="this.style.background='rgba(239,68,68,0.08)'" onmouseout="this.style.background='none'">
          <i class="fa-solid fa-trash"></i> Remove
        </button>
      </div>

      ${enabled ? `
        <div style="font-size:0.8rem;color:#374151;margin-bottom:10px">
          <i class="fa-solid fa-calendar-check" style="color:#22c55e;margin-right:5px"></i>
          <strong>${Utils.rand(amount)}</strong> charged on the <strong>${day}${suffix}</strong> of each month
        </div>` : ''}

      <div style="display:flex;gap:8px">
        <button class="btn btn--primary btn--sm" onclick="openAutoTopUpModal()" style="flex:1">
          <i class="fa-solid fa-pen"></i> ${enabled ? 'Edit Schedule' : 'Set Up Auto Top-Up'}
        </button>
        ${enabled ? `<button class="btn btn--secondary btn--sm" onclick="_cancelAutoTopUp()" style="color:#ef4444;border-color:rgba(239,68,68,0.3)">
          <i class="fa-solid fa-xmark"></i> Cancel
        </button>` : ''}
      </div>
    </div>`;
}

function openAutoTopUpModal() {
  const settings = _autoTopUpSettings || {};
  const el = id => document.getElementById(id);
  if (!el('autoTopUpModal')) return;
  const isEnabled = !!settings.auto_topup_enabled;
  /* The switch paints itself from :checked. It used to be painted from here
     with #fec24f and from an inline onchange with #ff9b0c, so an already-
     enabled schedule opened one orange and toggled to a different one. */
  if (el('atuEnabled'))  el('atuEnabled').checked = isEnabled;
  if (el('atuAmount'))   el('atuAmount').value    = settings.auto_topup_amount || '';
  if (el('atuDay'))      el('atuDay').value       = settings.auto_topup_day || 1;
  updateAutoTopUpFee();
  Modal.open('autoTopUpModal');
}

function updateAutoTopUpFee() {
  const net = parseFloat(document.getElementById('atuAmount')?.value) || 0;
  const bd  = document.getElementById('atuFeeBreakdown');
  if (!bd) return;
  if (net < 50) { bd.style.display = 'none'; return; }
  const rawFee = _pmFee(net);
  const fee    = Math.min(rawFee, 800);
  const gross  = Math.round((net + fee) * 100) / 100;
    const fmt    = v => Utils.rand(v);   // was a hand-rolled 'R 1 234.56' — one formatter now
  bd.style.display = 'block';
  document.getElementById('atuFeeNet').textContent   = fmt(net);
  document.getElementById('atuFeeAmt').textContent   = '+ ' + fmt(Math.round(fee * 100) / 100);
  document.getElementById('atuFeeGross').textContent = fmt(gross);
}

async function saveAutoTopUp() {
  const el = id => document.getElementById(id);
  const enabled = el('atuEnabled')?.checked;
  const amount  = parseFloat(el('atuAmount')?.value);
  const day     = parseInt(el('atuDay')?.value, 10);

  if (enabled) {
    if (!amount || amount < 50) return Toast.error('Minimum auto top-up is R50');
    if (!day || day < 1 || day > 31) return Toast.error('Day must be between 1 and 31');
  }

  const btn = el('atuSaveBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }

  try {
    await API._fetch('POST', 'payments/auto-topup', { enabled, amount, day });
    Modal.close('autoTopUpModal');
    Toast.success(enabled ? `Auto top-up of ${Utils.rand(amount)} set for the ${day}${day===1?'st':day===2?'nd':day===3?'rd':'th'} of each month` : 'Auto top-up disabled');
    SVC.track('svc_auto_topup_set', { enabled: !!enabled, amount: amount, day: day });
    await _loadAutoTopUpCard();
  } catch (e) {
    Toast.error(e.message || 'Failed to save auto top-up settings');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
  }
}

async function _cancelAutoTopUp() {
  const ok = await Confirm.ask('Cancel auto top-up? Your saved card will remain on file.', { confirmLabel: 'Yes, Cancel', confirmClass: 'btn--danger' });
  if (!ok) return;
  try {
    await API._fetch('POST', 'payments/auto-topup', { enabled: false });
    Toast.success('Auto top-up cancelled');
    await _loadAutoTopUpCard();
  } catch (e) { Toast.error('Failed to cancel auto top-up'); }
}

async function _removeTopUpCard() {
  const ok = await Confirm.ask('Remove your saved card? This will also cancel auto top-up.', { confirmLabel: 'Yes, Remove', confirmClass: 'btn--danger' });
  if (!ok) return;
  try {
    await API._fetch('DELETE', 'payments/topup-card');
    _autoTopUpCard = null;
    _autoTopUpSettings = null;
    Toast.success('Card removed');
    await _loadAutoTopUpCard();
  } catch (e) { Toast.error('Failed to remove card'); }
}

async function loadPaymentConfig() {
  try {
    const cfg = await API._fetch('GET', 'payments/config');
    if (cfg.paystackPublicKey) PAYSTACK_PUBLIC_KEY = cfg.paystackPublicKey;
  } catch (e) {
    console.warn('[portal] Could not load payment config — using fallback key');
  }
}

function _trackFunnel(event_type, params = {}) {
  const token = localStorage.getItem('svc_token') || sessionStorage.getItem('svc_token');
  if (!token) return;
  fetch((window.__SVC_API_BASE__ || '/api/') + 'analytics/invest-funnel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    credentials: 'include',
    body: JSON.stringify({ event_type, ...params }),
  }).catch(() => {});
}

/* ── helpers ─────────────────────────────────── */
function _pmEl(id) { return document.getElementById(id); }

function _pmShowOnly(...ids) {
  ['pmStep1','pmStep2','pmStep3Eft','pmStep3Processing','pmStep3Success'].forEach(id => {
    const el = _pmEl(id);
    if (!el) return;
    // Must use explicit 'block' — setting '' falls back to the inline display:none
    // that is baked into the HTML for Steps 2/3, so they'd never show
    el.style.display = ids.includes(id) ? 'block' : 'none';
  });
}

function _pmSetProgress(pct) {
  const bar = _pmEl('pmProgressBar');
  if (bar) bar.style.width = pct + '%';
}

function _pmSetStepLabel(txt) {
  const lbl = _pmEl('pmStepLabel');
  if (lbl) lbl.textContent = txt;
}

function _pmInvestorName() {
  return PORTAL.investor
    ? `${PORTAL.investor.first_name} ${PORTAL.investor.last_name}`
    : 'Investor';
}

function _pmInvestorEmail() {
  return PORTAL.investor?.email || 'investor@svcapital.co.za';
}

function _pmInvestorId() {
  return PORTAL.investor?.id || DEMO_INVESTOR_ID;
}

/* ── public entry point ─────────────────────── */
/**
 * openTopUpModal(gateway?)
 * Call with no arg (generic) or 'paystack' / 'ozow' to pre-select.
 */
function openTopUpModal(gateway, saId, prefillAmount) {
  _pmAmount  = 0;
  _pmGateway = null;
  _pmSaId    = saId || null;

  SVC.track('svc_topup_modal_opened', { gateway: gateway || 'default' });

  // Reset to step 1
  /* Pre-filled when the client got here from a shortfall on the invest modal.
     They already told us what they were trying to invest; asking them to work
     out the difference and type it again is the step where they leave. */
  const _pre = Math.max(100, Math.ceil((Number(prefillAmount) || 0) / 100) * 100);
  _pmEl('pmAmount').value = prefillAmount ? String(_pre) : '';
  _pmEl('pmAmountHint').textContent = prefillAmount
    ? `Enough to cover the ${Utils.rand(Number(prefillAmount))} you are short, rounded up to the nearest R100.`
    : 'Minimum deposit: R100';
  _pmEl('pmAmountHint').style.color = 'var(--text-muted)';
  document.querySelectorAll('.pm-chip').forEach(c => c.classList.remove('active'));
  document.querySelectorAll('.pm-gateway-card').forEach(c => c.classList.remove('selected'));

  _pmShowOnly('pmStep1');
  _pmSetProgress(33);
  _pmSetStepLabel('Step 1 of 3 — Enter amount');

  Modal.open('topUpModal');

  // If a gateway was passed, pre-fill and jump to step 2 after amount chip
  if (gateway === 'paystack') {
    _pmGateway = gateway;
  }
}

/* ── Step 1: amount helpers ─────────────────── */
function setAmount(val) {
  _pmEl('pmAmount').value = val;
  document.querySelectorAll('.pm-chip').forEach(c => {
    c.classList.toggle('active', parseInt(c.textContent.replace(/[^0-9]/g,'')) === val);
  });
  updateAmountPreview();
}

/* Return the 2.9% + R1 fee amount for gateways that charge it */
function _pmFee(baseAmount) { return Math.round((baseAmount * TX_FEE_RATE + 1) * 100) / 100; }

function _pmTotal(baseAmount) { return Math.round((baseAmount + _pmFee(baseAmount)) * 100) / 100; }

function updateAmountPreview() {
  const raw = parseFloat(_pmEl('pmAmount').value);
  const hint = _pmEl('pmAmountHint');
  if (!raw || raw < 100) {
    hint.textContent = raw > 0 && raw < 100 ? 'Amount too low — minimum is R100' : 'Minimum deposit: R100';
    hint.style.color = raw > 0 && raw < 100 ? '#ef4444' : 'var(--text-muted)';
  } else {
    hint.textContent = `${Utils.rand(raw)} will be credited to your SV Capital wallet`;
    hint.style.color = '#22c55e';
  }
}

/* Update the fee summary strip in Step 2 whenever gateway or amount changes */
function _pmUpdateFeeSummary() {
  const strip = _pmEl('pmFeeSummary');
  if (!strip) return;
  if (!_pmGateway || _pmGateway === 'eft') {
    strip.style.display = 'none';
    return;
  }
  const fee   = _pmFee(_pmAmount);
  const total = _pmTotal(_pmAmount);
  strip.style.display = 'block';
  strip.innerHTML = `
    <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.07)">
      <span style="color:#9ca3af;font-size:0.78rem">Deposit amount</span>
      <span style="color:#f0f4ff;font-weight:600;font-size:0.78rem">${Utils.rand(_pmAmount)}</span>
    </div>
    <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.07)">
      <span style="color:#9ca3af;font-size:0.78rem">Gateway fee (2.9% + R1)</span>
      <span style="color:#fec24f;font-weight:600;font-size:0.78rem">+ ${Utils.rand(fee)}</span>
    </div>
    <div style="display:flex;justify-content:space-between;padding:8px 0">
      <span style="color:#f0f4ff;font-size:0.82rem;font-weight:700">Total charged to you</span>
      <span style="color:#fec24f;font-size:0.88rem;font-weight:900">${Utils.rand(total)}</span>
    </div>
    <div style="font-size:0.69rem;color:#6b7280;margin-top:2px">
      <i class="fa-solid fa-circle-info" style="color:#6b7280"></i>
      The 2.9% + R1 fee is charged by the payment gateway provider and does not form part of your wallet credit.
    </div>
  `;
}

function goToStep2() {
  const raw = parseFloat(_pmEl('pmAmount').value);
  if (!raw || raw < 100) {
    Toast.error('Please enter at least R100 to continue');
    _pmEl('pmAmount').focus();
    return;
  }
  _pmAmount = raw;
  _pmEl('pmAmountDisplay').textContent = `${Utils.rand(raw)}`;

  // If a gateway was pre-selected from the wallet card, highlight it
  if (_pmGateway) {
    document.querySelectorAll('.pm-gateway-card').forEach(c => c.classList.remove('selected'));
    const card = _pmEl(_pmGateway === 'paystack' ? 'gwPaystack' : 'gwEft');
    if (card) card.classList.add('selected');
  }

  _pmUpdateFeeSummary();
  _pmShowOnly('pmStep2');
  _pmSetProgress(66);
  _pmSetStepLabel('Step 2 of 3 — Choose payment method');
}

function goToStep1() {
  _pmShowOnly('pmStep1');
  _pmSetProgress(33);
  _pmSetStepLabel('Step 1 of 3 — Enter amount');
}

/* ── Step 2: gateway selection ──────────────── */
function selectGateway(gw) {
  _pmGateway = gw;
  document.querySelectorAll('.pm-gateway-card').forEach(c => c.classList.remove('selected'));
  const map = { paystack: 'gwPaystack', eft: 'gwEft' };
  const card = _pmEl(map[gw]);
  if (card) card.classList.add('selected');
  // Refresh fee strip whenever gateway changes
  _pmUpdateFeeSummary();
}

function proceedPayment() {
  if (!_pmGateway) {
    Toast.error('Please select a payment method');
    return;
  }
  if (_pmGateway === 'paystack') launchPaystack();
  else if (_pmGateway === 'eft') showEftDetails();
}

/* ── Paystack inline popup (v2 API) ─────────────── */
function launchPaystack() {
  _pmShowOnly('pmStep3Processing');
  _pmSetProgress(100);
  _pmSetStepLabel('Step 3 of 3 — Paystack');

  // Total charged to card = base amount + 2.9% + R1 gateway fee
  const totalCharged = _pmTotal(_pmAmount);

  setTimeout(() => {
    try {
      if (typeof PaystackPop === 'undefined') {
        throw new Error('Paystack JS library did not load. Check your internet connection and try again.');
      }

      // Paystack v2 API — replaces deprecated PaystackPop.setup() + openIframe()
      const popup = new PaystackPop();
      SVC.track('svc_paystack_initiated', { amount: _pmAmount, currency: 'ZAR' });
      popup.newTransaction({
        key:      PAYSTACK_PUBLIC_KEY,
        email:    _pmInvestorEmail(),
        amount:   Math.round(totalCharged * 100),   // Paystack expects kobo/cents
        currency: 'ZAR',
        channels: ['card'],  // card-only so we always get a reusable auth for auto top-up
        ref:      `SVC-PS-${Date.now()}`,
        metadata: {
          investor_id:    _pmInvestorId(),
          investor_name:  _pmInvestorName(),
          wallet_credit:  _pmAmount,
          gateway_fee:    _pmFee(_pmAmount),
          sub_account_id: _pmSaId || undefined,
          custom_fields: [
            { display_name: 'Investor ID',      variable_name: 'investor_id',    value: _pmInvestorId() },
            { display_name: 'Investor Name',    variable_name: 'investor_name',  value: _pmInvestorName() },
            { display_name: 'Wallet Credit',    variable_name: 'wallet_credit',  value: `R${_pmAmount}` },
            { display_name: 'Gateway Fee',      variable_name: 'gateway_fee',    value: `R${_pmFee(_pmAmount)}` },
            { display_name: 'Sub Account ID',   variable_name: 'sub_account_id', value: _pmSaId || '' },
          ]
        },
        onSuccess: async function(transaction) {
          SVC.track('svc_topup_completed', { amount: _pmAmount, currency: 'ZAR', reference: transaction.reference });
          // Payment authorised by Paystack — ask the server to verify the reference
          // and atomically credit the wallet. This is more reliable than direct DB patching.
          _pmShowOnly('pmStep3Processing');
          _pmEl('pmProcessingTitle').textContent    = 'Confirming payment…';
          _pmEl('pmProcessingSubtitle').textContent = 'Verifying with Paystack — please wait';
          try {
            const result = await API._fetch('POST', 'payments/paystack/verify', {
              reference:    transaction.reference,
              investorId:   _pmInvestorId(),
              walletCredit: _pmAmount,
              subAccountId: _pmSaId || undefined,
            });
            if (result.error) throw new Error(result.error);

            // Update local cache so UI reflects the new balance immediately
            if (!result.alreadyProcessed) {
              if (_pmSaId) {
                // Credit sub-account wallet locally
                const saIdx = PORTAL.subAccounts.findIndex(s => s.id === _pmSaId);
                if (saIdx !== -1) {
                  PORTAL.subAccounts[saIdx].wallet_balance =
                    Math.round(((parseFloat(PORTAL.subAccounts[saIdx].wallet_balance) || 0) + _pmAmount) * 100) / 100;
                }
              } else if (PORTAL.investor) {
                PORTAL.investor.wallet_balance = (parseFloat(PORTAL.investor.wallet_balance) || 0) + _pmAmount;
                _refreshWalletUI(PORTAL.investor.wallet_balance);
              }
            }

            // If Paystack returned a reusable authorization, refresh the auto top-up card
            if (result.authSaved) _loadAutoTopUpCard().catch(() => {});

            /* Remembered rather than acted on here. The offer is made once the
               client closes the success screen, so two modals are never
               stacked on one another. */
            _atoRemember({
              amount:     _pmAmount,
              subAccount: !!_pmSaId,
              cardSaved:  !!result.authSaved,
            });

            await _showDepositSuccess('paystack', transaction.reference);
          } catch (verifyErr) {
            console.error('Paystack verify error:', verifyErr);
            Toast.error('Payment was received by Paystack but we could not confirm it on our end. ' +
              'Your wallet will be updated within a few minutes via webhook, or contact support with ref: ' +
              transaction.reference);
            _pmShowOnly('pmStep2');
            _pmSetProgress(66);
          }
        },
        onCancel: function() {
          SVC.track('svc_topup_cancelled', { amount: _pmAmount, currency: 'ZAR', gateway: 'paystack' });
          _trackFunnel('topup_cancelled', { gateway: 'paystack', amount_bucket: _amtBucket(_pmAmount) });
          _pmShowOnly('pmStep2');
          _pmSetProgress(66);
          _pmSetStepLabel('Step 2 of 3 — Choose payment method');
          Toast.info('Payment cancelled — you can try again anytime.');
        }
      });
    } catch (err) {
      console.error('Paystack error:', err);
      Toast.error(err.message || 'Could not launch Paystack. Please try another method.');
      _pmShowOnly('pmStep2');
      _pmSetProgress(66);
      _pmSetStepLabel('Step 2 of 3 — Choose payment method');
    }
  }, 300);
}

/* ── EFT (manual) ───────────────────────────── */
function showEftDetails() {
  const investorId = _pmInvestorId();
  _pmEl('eftAmountDisplay').textContent = `${Utils.rand(_pmAmount)}`;

  let eftRef = investorId;
  let hintHtml = 'Always use your <strong style="color:#f0f4ff">Investor ID as the payment reference</strong> so we can match your deposit. Funds reflect within 1–2 business days.';
  if (_pmSaId) {
    const sa = (PORTAL.subAccounts || []).find(s => s.id === _pmSaId);
    if (sa?.sa_reference) {
      eftRef = sa.sa_reference;
      hintHtml = `Always use the <strong style="color:#f0f4ff">Sub-Account Reference (${sa.sa_reference})</strong> as your payment reference so we can credit the correct sub-account. Funds reflect within 1–2 business days.`;
    }
  }
  _pmEl('eftReference').textContent = eftRef;
  const hint = document.getElementById('eftRefHint');
  if (hint) hint.innerHTML = hintHtml;

  _pmShowOnly('pmStep3Eft');
  _pmSetProgress(100);
  _pmSetStepLabel('Step 3 of 3 — Bank Transfer');
}

function handleEftProofFile(input) {
  const file = input.files[0];
  if (!file) return;

  // Validate size (max 5MB)
  if (file.size > 5 * 1024 * 1024) {
    Toast.error('File too large — maximum size is 5MB');
    input.value = '';
    return;
  }

  _eftProofFile = file;

  // Show file name
  const status = document.getElementById('eftProofStatus');
  const name   = document.getElementById('eftProofFileName');
  if (status && name) {
    name.textContent = file.name;
    status.style.display = 'block';
  }

  // Read as base64 so we can reference it in the support ticket
  const reader = new FileReader();
  reader.onload = e => { _eftProofBase64 = e.target.result; };
  reader.readAsDataURL(file);

  Toast.success(`Proof attached: ${file.name}`);
}

function copyEftRef() {
  const ref = _pmEl('eftReference').textContent;
  navigator.clipboard.writeText(ref).then(() => {
    Toast.success(`Reference "${ref}" copied to clipboard`);
  }).catch(() => {
    Toast.error('Could not copy — please copy the reference manually');
  });
}

async function confirmEftDeposit() {
  const ref = `EFT-${Date.now()}`;
  await _recordDeposit('eft', ref, 'pending', true);

  // Submit proof-of-payment as a support ticket to the admin
  try {
    const investorId   = _pmInvestorId();
    const investorName = _pmInvestorName();
    const amount       = _pmAmount;
    let description = `EFT wallet top-up of ${Utils.rand(amount)} submitted by ${investorName} (${investorId}). Reference: ${ref}.`;

    if (_eftProofFile && _eftProofBase64) {
      description += `\n\nProof of payment attached: ${_eftProofFile.name} (${(_eftProofFile.size/1024).toFixed(1)} KB).`;
    } else {
      description += '\n\nNo proof of payment was uploaded. Investor was advised to email admin@svcapital.co.za.';
    }

    await API.tickets.create({
      id:            Utils.genId('TKT'),
      investor_id:   investorId,
      investor_name: investorName,
      subject:       `EFT Proof of Payment — ${investorName} — ${Utils.rand(amount)} — ${ref}`,
      category:      'payment_proof',
      priority:      'high',
      status:        'open',
      message:       description,
      proof_filename: _eftProofFile ? _eftProofFile.name : '',
      proof_attached: !!_eftProofFile,
      file_url:       _eftProofBase64 || null,
      created_at:    new Date().toISOString(),
    });
  } catch (ticketErr) {
    console.warn('Could not create EFT proof ticket:', ticketErr);
    // Non-fatal — the deposit was still recorded
  } finally {
    // Reset proof state
    _eftProofFile   = null;
    _eftProofBase64 = null;
    const input = document.getElementById('eftProofFile');
    if (input) input.value = '';
    const status = document.getElementById('eftProofStatus');
    if (status) status.style.display = 'none';
  }
}

/* ── Show deposit success screen (shared by paystack verify path + EFT) ─── */
async function _showDepositSuccess(gateway, reference) {
  _pmShowOnly('pmStep3Success');
  _pmSetProgress(100);
  _pmSetStepLabel('Complete');
  const isGateway = gateway === 'paystack';
  const fee = isGateway ? _pmFee(_pmAmount) : 0;
  const fmtBase = `${Utils.rand(_pmAmount)}`;
  _pmEl('pmSuccessAmount').innerHTML =
    `<strong style="color:#22c55e">${fmtBase}</strong> successfully credited to your wallet` +
    (fee > 0 ? `<br><span style="font-size:0.75rem;color:#6b7280">${Utils.rand(fee)} gateway fee charged by Paystack</span>` : '');
  _pmEl('pmSuccessRef').textContent = `Reference: ${reference}`;
  showSuccessOverlay({ title: 'Payment Received!', subtitle: `${fmtBase} added to your wallet` });
  await loadPortalData();
  if (_pmSaId) await loadSubAccounts();
  loadWallet();
}

/* ── core: record deposit transaction + update wallet balance ─── */
/**
 * _recordDeposit(gateway, reference, status, showSuccess)
 * 1. Creates a deposit transaction record.
 * 2. For completed payments, updates the investor's wallet_balance directly
 *    so the balance shown in the portal reflects the new funds immediately.
 * 3. For gateway payments (Paystack/Ozow) the fee is recorded separately
 *    as a 'fee' transaction so the ledger is transparent.
 * Only the BASE amount (_pmAmount) is credited to the wallet — the gateway
 * fee is charged on top of that by the provider and never touches the wallet.
 */
async function _recordDeposit(gateway, reference, status, showSuccess = true) {
  const gatewayLabel = { paystack: 'Paystack', ozow: 'Ozow', eft: 'EFT' }[gateway] || gateway;
  const isGateway    = gateway === 'paystack' || gateway === 'ozow';
  const fee          = isGateway ? _pmFee(_pmAmount) : 0;

  const depositDesc = status === 'pending'
    ? `Wallet top-up via ${gatewayLabel} — pending confirmation`
    : `Wallet top-up via ${gatewayLabel} — ${Utils.rand(_pmAmount)} credited to wallet`;

  try {
    // 1. Record the deposit transaction (base wallet-credit amount)
    await API.transactions.create({
      id:               Utils.genId('TXN'),
      investor_id:      _pmInvestorId(),
      investor_name:    _pmInvestorName(),
      type:             'deposit',
      amount:           _pmAmount,
      status:           status,
      reference:        reference,
      description:      depositDesc,
      sub_account_id:   _pmSaId || undefined,
      transaction_date: new Date().toISOString(),
    });

    // 2. Record the gateway fee as a separate fee transaction (transparency)
    if (isGateway && fee > 0) {
      await API.transactions.create({
        id:          Utils.genId('TXN'),
        investor_id: _pmInvestorId(),
        type:        'fee',
        amount:      -fee,
        status:      status,
        reference:   `FEE-${reference}`,
        description: `Gateway fee (2.9% + R1) — ${gatewayLabel} · charged by payment provider`,
      });
    }

    // 3. If completed, update the correct wallet in the DB.
    //    Paystack deposits are handled server-side via /api/payments/paystack/verify.
    //    For EFT/other gateways, patch the appropriate wallet client-side.
    if (status === 'completed' && gateway !== 'paystack') {
      if (_pmSaId) {
        // Sub-account deposit: credit sub-account wallet ONLY (not main investor wallet)
        const saIdx = PORTAL.subAccounts.findIndex(s => s.id === _pmSaId);
        if (saIdx !== -1) {
          const newSaBal = Math.round(((parseFloat(PORTAL.subAccounts[saIdx].wallet_balance) || 0) + _pmAmount) * 100) / 100;
          try {
            await API._fetch('PATCH', `tables/sub_accounts/${_pmSaId}`, { wallet_balance: newSaBal });
            PORTAL.subAccounts[saIdx].wallet_balance = newSaBal;
            renderSubAccountsView();
          } catch (saErr) { console.warn('Sub-account wallet update failed:', saErr); }
        }
      } else if (PORTAL.investor) {
        const newBalance = Math.round(((parseFloat(PORTAL.investor.wallet_balance) || 0) + _pmAmount) * 100) / 100;
        try {
          await API.investors.update(PORTAL.investor.id, { wallet_balance: newBalance });
        } catch (dbErr) {
          console.warn('wallet_balance PATCH failed:', dbErr.message);
        }
        PORTAL.investor.wallet_balance = newBalance;
        _refreshWalletUI(newBalance);
      }
    }

    if (showSuccess) {
      if (status === 'pending') {
        _pmShowOnly('pmStep3Success');
        _pmSetProgress(100);
        _pmSetStepLabel('Complete');
        const fmtBase = `${Utils.rand(_pmAmount)}`;
        _pmEl('pmSuccessAmount').textContent = `${fmtBase} deposit registered — awaiting bank confirmation`;
        _pmEl('pmSuccessRef').textContent = `Reference: ${reference}`;
        await loadPortalData();
        if (_pmSaId) await loadSubAccounts();
        loadWallet();
      } else {
        await _showDepositSuccess(gateway, reference);
      }
    }

  } catch (err) {
    console.error('recordDeposit error:', err);
    Toast.error('Failed to record deposit — please contact support if funds were deducted');
  }
  _pmSaId = null;
}

/* Where the client was when their wallet came up short.

   Both shortfall prompts in the invest modal used to do the same thing:
       Modal.close('investModal'); navigate('wallet', …)
   which drops the pool they had chosen and the amount they had typed, and
   leaves them on the wallet page to work out the difference, top up, find the
   marketplace again, find the pool again and start over. Every one of those
   steps is a place to give up, and the funnel records the give-up as
   'insufficient_funds' with no idea that we caused most of it.

   Held in a lazily-created holder rather than a top-level `let`, because
   check-portal-split forbids load-time state in this file. */
function _resumeBag() {
  if (!window.__svcInvestResume) window.__svcInvestResume = { poolId: null, amount: 0 };
  return window.__svcInvestResume;
}

/* Called from the shortfall prompts. Remembers the pool and the amount, then
   opens the top-up modal with the difference already in it. */
function topUpForShortfall(poolId, shortfall, intendedAmount) {
  const bag = _resumeBag();
  bag.poolId = poolId || null;
  bag.amount = Number(intendedAmount) || 0;
  SVC.track('svc_topup_from_shortfall', { pool_id: poolId, shortfall_bucket: _amtBucket(shortfall) });
  _trackFunnel('topup_started', { pool_id: poolId, stage: 'shortfall', shortfall_bucket: _amtBucket(shortfall) });
  Modal.close('investModal');
  openTopUpModal(undefined, undefined, shortfall);
}

/* ── modal close ────────────────────────────── */
function closePaymentModal() {
  const succeeded = _pmEl('pmStep3Success') && _pmEl('pmStep3Success').style.display !== 'none';
  Modal.close('topUpModal');
  const bag = _resumeBag();
  const resumePool = bag.poolId, resumeAmt = bag.amount;
  bag.poolId = null; bag.amount = 0;

  if (!succeeded) return;

  loadPortalData().then(() => {
    loadWallet();
    /* Straight back to the pool they were buying, with the amount they typed.
       Only on success, and only once — the bag is cleared above whichever way
       this goes, so an abandoned top-up does not reopen an invest modal the
       next time somebody tops up for an unrelated reason. */
      /* Not while they are mid-purchase. Someone who topped up in order to buy
       a specific pool is about to be handed back the invest modal, and an
       offer about next month on top of that is an interruption, not a
       suggestion. The remembered offer is dropped rather than deferred —
       they will top up again, and it will be asked then. */
    if (resumePool) _atoBag().pending = null;
    else _maybeOfferAutoTopUp().catch(() => {});

    if (!resumePool || typeof openInvestModal !== 'function') return;
    const pool = (PORTAL.pools || []).find(p => p.id === resumePool);
    if (!pool) return;
    SVC.track('svc_invest_resumed_after_topup', { pool_id: resumePool });
    openInvestModal(pool);
    if (resumeAmt > 0) {
      setTimeout(() => {
        const el = document.getElementById('investAmount');
        if (!el) return;
        el.value = resumeAmt;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, 60);
    }
  });
}

function filterMarket(type, btn) {
  PORTAL.marketFilter = type;
  const bar = document.getElementById('marketRiskTabBar');
  if (bar) bar.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderMarketplace();
  if (bar) bar.style.display = '';   // renderMarketplace hides .tab-bar; keep risk filter visible
  SVC.track('svc_filter_changed', { filter_type: 'marketplace_risk', filter_value: type });
}

function _productRisk(productType) {
  const p = (_mktProducts || []).find(pr => pr.product_type === productType);
  const risk = (p && p.risk_profile) ? p.risk_profile : 'Medium';
  const color = (p && p.risk_color) ? p.risk_color : (_RISK_COLORS[risk] || '#fec24f');
  return { risk, color };
}

/* ═══════════════════════════════════════════════════════════════════════
   Ethical and Interest-Free (EIF)
   ═══════════════════════════════════════════════════════════════════════

   A sub-category of the same marketplace, not a second one. EIF products are
   ordinary rows in `products` carrying category = 'eif'; they are pooled,
   filled, invested in and matured by the machinery every other product uses.
   What changes here is presentation and vocabulary.

   The vocabulary is the point. A client who will not take riba is not served
   by a screen that offers them a "target return p.a." on a Murabaha — the
   number may be right and the word still wrong. So the same fields are read
   and different labels are drawn over them.

   The offering appears only while an active EIF product exists. Deactivating
   all three in the admin console takes the tab, the banner and the FAQ off the
   portal — the is_active switch the platform already has, rather than a second
   flag somebody has to remember. */

/* #078e07, a dark green. Third accent this section has worn, and the reason
   for this one is not a design preference: green is the colour the Islamic
   tradition the offering serves reads as its own, and a client who will not
   take riba meets the section before they read a word of it.

   It replaced the CI blue, which replaced the CI lime. The lime measured
   1.5:1 on white and had to be darkened by hand anywhere it carried text;
   the blue was 3.1:1. The green is 4.3:1 — better, still under the 4.5:1
   body text needs, so --eif-ink (#056b05, 6.8:1) carries the dark version
   for anything that has to be read rather than merely seen.

   Both older colours are still the platform's elsewhere and are deliberately
   left there: the lime on quests, solar and GridFarmer, the blue on the
   Learning Hub, the XP bars, the statement tiles and the short-term product.
   Neither belonged to EIF, and a blanket replace of either repaints half the
   platform. */
function EIF_ACCENT()   { return '#078e07'; }
function EIF_CATEGORY() { return 'eif'; }
function EIF_LABEL()    { return 'Ethical &amp; Interest-Free'; }
/* The mark for the offering, used in three places that must agree: the
   category tab, the section banner, and the badge an EIF product carries when
   it appears in the all-products grid. Change it here and all three follow. */
function EIF_ICON()     { return 'fa-mosque'; }

/* ─── The minimum a client can actually put in ─────────────────────────
   The card used to print products.min_investment. Nobody invests in a
   product: they invest in a POOL, and the pool carries its own minimum. The
   two are set in different places in the admin console and they drift — the
   Invest page offered a Murabaha at R500 while the open pool would not take
   less than R1 000, and the client found out at the point of paying.

   So the figure is the cheapest OPEN pool, which is the cheapest thing that
   can be bought today. With nothing open there is nothing to buy and the
   product's own figure is the only one there is; it is returned marked
   indicative so the label can say so rather than state it as fact.

   CLAUDE.md is explicit that the pool minimum is a rule about the pool. This
   is the same rule, said on the page where somebody decides. */
function eifCardMinimum(product, openPools) {
  const mins = (openPools || [])
    .map(o => parseFloat(o.min_investment))
    .filter(v => Number.isFinite(v) && v > 0);
  if (mins.length) return { amount: Math.min(...mins), indicative: false };
  const fallback = parseFloat(product && product.min_investment);
  return { amount: Number.isFinite(fallback) && fallback > 0 ? fallback : 0, indicative: true };
}

function _isEifProduct(p) { return ((p && p.category) || 'standard') === EIF_CATEGORY(); }

/* Does this product belong ONLY to its own category's tab?

   The EIF tab has always excluded standard products. This is the other
   direction: an EIF product the admin does not want listed in the general
   grid beside the interest-bearing ones — a client browsing "All products"
   never sees it, and it is reached through the Ethical & Interest-Free tab.

   Never honoured on a standard product. 'standard' has no tab of its own —
   the general grid IS its listing — so an exclusive standard product would
   appear nowhere while still reading as active in the console. The console
   refuses to save that combination and setup clears any that exists; this is
   the third place it cannot happen, because the one that matters is the one
   the client actually looks at. */
function _isCategoryExclusive(p) {
  if (!p || !(p.category_exclusive === true || p.category_exclusive === 't' || p.category_exclusive === 'true')) return false;
  return ((p.category) || 'standard') !== 'standard';
}

/* ── How each structure actually earns ─────────────────────────────────────
 *
 * The substance of this offering, and the part a paragraph of copy cannot
 * carry. A client who will not take riba is not reassured by being told there
 * is none; they want to see where the money comes from — who buys what, who
 * holds title, when it passes, and what happens if the thing behind it fails.
 * That mechanism IS the compliance argument, so it is drawn rather than
 * asserted.
 *
 * Keyed by product_type. A new EIF product with no entry here simply shows no
 * diagram — better nothing than a flow that describes a different contract. */
function EIF_STRUCTURES() {
  return {
    eif_murabaha: {
      term: 'Murabaha',
      gloss: 'cost-plus sale',
      steps: [
        ['fa-wallet',    'You invest',                   'Your capital joins the pool.'],
        ['fa-box',       'SV Capital buys the goods',    'Bought and owned outright before anything is sold on.'],
        ['fa-file-signature', 'Sold on at a known mark-up', 'Price and mark-up agreed in writing before the sale.'],
        ['fa-calendar',  'The business pays in instalments', 'The amount owed never changes, however long it takes.'],
      ],
      earns: 'Your share of the mark-up',
      /* The sentence that does the work: what makes it not interest. */
      why: 'The return is a trading profit on goods that were actually bought and actually sold. It is fixed at the moment of sale and cannot grow with time — which is precisely what separates it from interest.',
    },
    eif_ijara: {
      term: 'Ijara',
      gloss: 'lease',
      steps: [
        ['fa-wallet',        'You invest',              'Your capital joins the pool.'],
        ['fa-key',           'The pool buys the asset', 'Title is held by the pool for the life of the lease.'],
        ['fa-handshake',     'Leased to an operator',   'An agreed rental over an agreed term.'],
        ['fa-arrow-rotate-right', 'Rent is paid over the term', 'Maintenance and insurance stay with the owner.'],
      ],
      earns: 'Rent on an asset the pool owns',
      why: 'Because the pool owns the asset it carries the ownership risk: if the asset cannot be used, the rent stops. That risk is what makes this income rent rather than interest.',
    },
    eif_mudarabah: {
      term: 'Mudarabah',
      gloss: 'profit-sharing partnership',
      steps: [
        ['fa-wallet',         'You provide the capital', 'The investors are rabb al-mal.'],
        ['fa-user-tie',       'A vetted partner provides the work', 'The operator is the mudarib.'],
        ['fa-store',          'The venture trades',      'Quarterly reporting on what it actually does.'],
        ['fa-scale-balanced', 'Profit is divided 80 / 20', 'On a ratio fixed before a rand is deployed.'],
      ],
      earns: 'Your share of profit actually made',
      why: 'A loss falls on the capital, and the partner forfeits their share of the profit rather than sharing the loss. Nothing is promised in advance, because a promised return on a partnership would be the thing this structure exists to avoid.',
    },
  };
}

/* The flow, drawn. Numbered because the order is the argument: the goods are
   owned before they are sold, the asset is owned before it is leased. */
function _eifStructureHtml(productType) {
  const st = EIF_STRUCTURES()[productType];
  if (!st) return '';
  return `
    <div class="eif-structure" style="--eif:${EIF_ACCENT()}">
      <div class="eif-structure__head">
        <div>
          <div class="eif-structure__term">${_esc(st.term)}</div>
          <div class="eif-structure__gloss">${_esc(st.gloss)}</div>
        </div>
        <div class="eif-structure__earns">
          <span>You earn</span>
          <strong>${_esc(st.earns)}</strong>
        </div>
      </div>
      <ol class="eif-flow">
        ${st.steps.map(([icon, title, sub], i) => `
          <li class="eif-flow__step">
            <div class="eif-flow__mark"><i class="fa-solid ${icon}"></i><span>${i + 1}</span></div>
            <div class="eif-flow__body">
              <strong>${_esc(title)}</strong>
              <span>${_esc(sub)}</span>
            </div>
          </li>`).join('')}
      </ol>
      <p class="eif-structure__why"><i class="fa-solid fa-circle-check"></i><span>${_esc(st.why)}</span></p>
    </div>`;
}

/* The three side by side, on the axes that actually separate them. A client
   choosing between these is choosing how much certainty they want and who
   carries the loss — not between three numbers. */
function _eifCompareHtml() {
  const rows = [
    ['What earns the return',
     'A disclosed mark-up on goods', 'Rent on an owned asset', 'A share of profit made'],
    ['What stands behind it',
     'The goods, and the buyer\'s receivables', 'The asset itself', 'The venture\'s own trade'],
    ['Who carries a loss',
     'The pool, if the buyer defaults', 'The pool, as the owner', 'The capital; the partner forfeits profit'],
    ['Is the return known in advance',
     'Yes — fixed at the sale', 'Yes — contracted rent', 'No — a target only'],
  ];
  const cols = ['eif_murabaha', 'eif_ijara', 'eif_mudarabah'];
  const prods = cols.map(t => (_mktProducts || []).find(p => p.product_type === t)).filter(Boolean);
  if (prods.length < 2) return '';          /* nothing to compare */
  const S2 = EIF_STRUCTURES();
  const on = t => cols.indexOf(t);

  return `
    <div class="eif-compare" style="--eif:${EIF_ACCENT()}">
      <div class="eif-compare__title">Which one, and why</div>
      <div class="eif-compare__scroll">
        <table class="eif-compare__table">
          <thead>
            <tr>
              <th></th>
              ${prods.map(p => `<th>
                <span class="eif-compare__term">${_esc((S2[p.product_type] || {}).term || p.label)}</span>
                <span class="eif-compare__gloss">${_esc((S2[p.product_type] || {}).gloss || '')}</span>
              </th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${rows.map(([label, ...vals]) => `
              <tr>
                <th scope="row">${_esc(label)}</th>
                ${prods.map(p => `<td>${_esc(vals[on(p.product_type)] || '—')}</td>`).join('')}
              </tr>`).join('')}
            <tr class="eif-compare__nums">
              <th scope="row">Target profit share</th>
              ${prods.map(p => `<td><strong>${p.benchmark_rate ? (parseFloat(p.benchmark_rate) * 100).toFixed(1) + '%' : '—'}</strong> p.a.</td>`).join('')}
            </tr>
            <tr class="eif-compare__nums">
              <th scope="row">Term &middot; minimum</th>
              ${prods.map(p => {
                /* Same rule as the cards: the cheapest open pool is the
                   cheapest thing that can actually be bought. A comparison
                   table quoting a different minimum from the card above it is
                   worse than either number on its own. */
                const m = eifCardMinimum(p, _openPoolsForProduct(p.product_type));
                return `<td>${p.term_months || '—'} mo &middot; ${Utils.rand(m.amount)}${m.indicative ? '*' : ''}</td>`;
              }).join('')}
            </tr>
          </tbody>
        </table>
      </div>
      <p class="eif-compare__foot">A minimum marked * is the product's own figure, shown because no pool of that kind is open; what a pool will take is set by the pool. Targets are drawn from the underlying trade, lease or venture. Murabaha and Ijara returns come from contracted amounts and are the more predictable of the three; a Mudarabah target is a projection and nothing more.</p>
    </div>`;
}


function _eifProducts() {
  return (_mktProducts || []).filter(p => p && p.is_active && _isEifProduct(p));
}

/* Whether the offering exists at all on this environment. */
function _eifIsLive() { return _eifProducts().length > 0; }

function _mktCategory() { return PORTAL.marketCategory || 'all'; }

/* The category tabs, drawn above the risk filter. Only rendered when there is
   a second category to choose — on an environment with no EIF products this
   returns the marketplace exactly as it was. */
function renderMarketCategoryTabs() {
  const host = document.getElementById('mktCategoryTabs');
  if (!host) return;
  if (!_eifIsLive() || _selectedProductType) { host.innerHTML = ''; host.style.display = 'none'; return; }
  const cur = _mktCategory();
  const accent = EIF_ACCENT();
  host.style.display = '';
  host.innerHTML = `
    <button class="mkt-cat-tab${cur === 'all' ? ' active' : ''}" onclick="filterMarketCategory('all', this)">
      <i class="fa-solid fa-layer-group"></i><span>All products</span>
    </button>
    <button class="mkt-cat-tab mkt-cat-tab--eif${cur === 'eif' ? ' active' : ''}"
            style="--cat-accent:${accent}" onclick="filterMarketCategory('eif', this)">
      <i class="fa-solid ${EIF_ICON()}"></i><span>${EIF_LABEL()}</span>
    </button>`;
}

function filterMarketCategory(cat, btn) {
  PORTAL.marketCategory = cat;
  const host = document.getElementById('mktCategoryTabs');
  if (host) host.querySelectorAll('.mkt-cat-tab').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  /* Leaving a product detail open while the category changes under it would
     show a conventional product inside the EIF section. */
  _selectedProductType = null;
  renderMarketplace();
  SVC.track('svc_filter_changed', { filter_type: 'marketplace_category', filter_value: cat });
}

/* The headline figure's label. Same number as every other product — this is
   `benchmark_rate` or the achieved average — under a word that does not
   describe it as a rate of interest on money lent. */
function _rateSubLabel(p, isAvg, termMonths) {
  if (_isEifProduct(p)) {
    /* No period suffix. EIF benchmark_rate is annualised on every one of these
       products, and an early draft appended the term to all of them — which
       put "TARGET PROFIT SHARE (36 MO)" beside 12.5% on the Ijara, saying the
       lease pays 12.5% over three years rather than each year. The suffix
       exists for short_term, whose stored rate really is a period rate. */
    /* Short, because this label sits in a three-across metric row and the
       longer form — "TARGET PROFIT SHARE P.A." — wrapped to four lines and
       squeezed the figure beside it down to "11.". The full wording is in the
       comparison table directly below, and on the product's own page. */
    return isAvg ? 'AVG SHARE P.A.' : 'TARGET SHARE P.A.';
  }
  const isSt = p.product_type === 'short_term';
  /* The average is annualised for every product now, so the "(N MO)" form
     would be a lie about a figure that is no longer a period return. The
     TARGET below keeps it: a short_term pool's stored target really is a
     period rate. */
  if (isAvg) return 'AVG RETURN P.A.';
  return isSt && termMonths ? `TARGET RETURN (${termMonths} MO)` : 'TARGET RETURN P.A.';
}

/* The section header. States the principles and says plainly where the
   governance stands — the copy claims no certificate, because there is not one
   yet. The wording lives in a row (product_faqs, "Is this offering Sharia
   certified?") so it can be corrected without a deploy; this strip is the
   short version and is deliberately the same claim. */
function _eifBannerHtml() {
  const a = EIF_ACCENT();
  const principles = [
    ['fa-ban',            'No riba',          'Return comes from trade, rent or enterprise — never from lending money.'],
    ['fa-cubes',          'Backed by assets', 'Every structure sits on goods, an asset or a business that actually exists.'],
    ['fa-scale-balanced', 'Shared risk',      'If the underlying venture does not perform, neither does the return.'],
    ['fa-filter-circle-xmark', 'Screened sectors', 'No conventional lending, alcohol, tobacco, pork, gambling or weapons.'],
  ];
  return `
    <div class="eif-banner" style="--eif:${a}">
      <div class="eif-banner__head">
        <div class="eif-banner__mark"><i class="fa-solid ${EIF_ICON()}"></i></div>
        <div>
          <div class="eif-banner__title">Ethical &amp; Interest-Free</div>
          <div class="eif-banner__sub">Investments structured so the return is earned by trade, by ownership or by enterprise — not by charging for the use of money.</div>
        </div>
      </div>
      <div class="eif-principles">
        ${principles.map(([icon, t, d]) => `
          <div class="eif-principle">
            <i class="fa-solid ${icon}"></i>
            <div><strong>${t}</strong><span>${d}</span></div>
          </div>`).join('')}
      </div>
      <div class="eif-governance">
        <i class="fa-solid fa-circle-info"></i>
        <span><strong>Sharia advisory review is under way.</strong> These products are structured on established Islamic finance principles. We do not yet hold a Sharia certificate and do not claim one — the advisor, certificate and date will be published here as soon as it is issued. Please take your own advice in the meantime.</span>
      </div>
    </div>`;
}

/* ── The offering's FAQ ────────────────────────────────────────────────────
   Rows from product_faqs, not markup. Cached on PORTAL for the session; a
   failure leaves the section without its FAQ rather than without its
   products. */
async function loadEifFaqs() {
  if (PORTAL.eifFaqs) return PORTAL.eifFaqs;
  try {
    const res = await API._fetch('GET', 'products/faqs', null, { category: 'eif' });
    PORTAL.eifFaqs = (res && res.data) || [];
  } catch (err) {
    console.warn('[eif] could not load FAQs:', err);
    PORTAL.eifFaqs = [];
  }
  return PORTAL.eifFaqs;
}

function _eifFaqHtml(faqs) {
  if (!faqs || !faqs.length) return '';
  return `
    <div class="panel eif-faq" style="--eif:${EIF_ACCENT()};margin-top:20px">
      <div class="panel__header"><span class="panel__title">Questions about this offering</span></div>
      <div class="panel__body">
        ${faqs.map(f => `
          <div class="faq-quick-item">
            <button class="faq-quick-q" onclick="toggleQuickFaq(this)">${_esc(f.question)}<i class="fa-solid fa-chevron-down"></i></button>
            <div class="faq-quick-a">${_esc(f.answer)}</div>
          </div>`).join('')}
      </div>
    </div>`;
}

/* ── The interest-free election ────────────────────────────────────────────
   The platform credits interest imported from 3PIM into investor wallets. A
   client who chose this offering keeps their money in that same wallet, so
   this is where they say they do not want it. Not implied by holding an EIF
   product — some clients hold both kinds and want the interest. */
async function loadEifElection() {
  try {
    const res = await API._fetch('GET', 'products/eif/election');
    PORTAL.eifElection = !!(res && res.interest_free_election);
  } catch (err) {
    console.warn('[eif] could not read the interest election:', err);
    PORTAL.eifElection = null;          // unknown — the toggle says so
  }
  return PORTAL.eifElection;
}

function _eifElectionHtml() {
  const on = PORTAL.eifElection === true;
  const unknown = PORTAL.eifElection === null || PORTAL.eifElection === undefined;
  return `
    <div class="eif-election" style="--eif:${EIF_ACCENT()}">
      <div class="eif-election__text">
        <strong>Decline interest on my wallet balance</strong>
        <span>Money waiting in your wallet sits in the platform's client account, and interest earned on it is normally credited to you each period. Turn this on and none of it will be paid into your wallet or your sub-accounts.</span>
      </div>
      ${unknown
        ? '<span class="eif-election__err">Could not load this setting — reload the page to try again.</span>'
        : `<button class="eif-switch${on ? ' on' : ''}" role="switch" aria-checked="${on}"
                   aria-label="Decline interest on my wallet balance"
                   onclick="toggleEifElection(${on ? 'false' : 'true'})"><span></span></button>`}
    </div>`;
}

async function toggleEifElection(next) {
  const want = next === true;
  try {
    await API._fetch('PUT', 'products/eif/election', { interest_free_election: want });
    PORTAL.eifElection = want;
    Toast.success(want
      ? 'Interest will no longer be credited to your wallet.'
      : 'Interest will be credited to your wallet again.');
  } catch (err) {
    console.error('[eif] could not save the interest election:', err);
    Toast.error('Could not save that — please try again.');
  }
  renderMarketplace();
}

function renderMarketplace() {
  // Risk filter bar: visible on the product grid, hidden inside a product detail
  const tabBar = document.getElementById('marketRiskTabBar');
  if (tabBar) tabBar.style.display = _selectedProductType ? 'none' : '';
  /* The two shells title this view differently — .section-banner__title on the
     web, .mkt-hero__title in the app. Ask for both; whichever is absent is
     null and the assignment below is skipped. */
  const banner = document.querySelector('#view-marketplace .section-banner__title')
              || document.querySelector('#view-marketplace .mkt-hero__title');
  renderMarketCategoryTabs();
  if (_selectedProductType) { if (banner) banner.textContent = 'Product Details'; renderProductDetailView(_selectedProductType); }
  else {
    if (banner) banner.textContent = _mktCategory() === 'eif' ? 'Ethical & Interest-Free' : 'Investment Products';
    renderProductsGrid();
  }

  // Sub-account context banner
  let saBanner = document.getElementById('mktSaContextBanner');
  if (_pmSaId) {
    const _sa = (PORTAL.subAccounts || []).find(s => s.id === _pmSaId);
    if (_sa) {
      if (!saBanner) {
        saBanner = document.createElement('div');
        saBanner.id = 'mktSaContextBanner';
        saBanner.style.cssText = 'margin-bottom:14px;padding:10px 14px;border-radius:10px;background:rgba(237,165,255,0.1);border:1px solid rgba(237,165,255,0.3);display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:0.83rem';
        const grid = document.getElementById('marketplaceGrid');
        if (grid) grid.before(saBanner);
      }
      saBanner.innerHTML = `<span style="display:flex;align-items:center;gap:8px"><i class="fa-solid fa-wallet" style="color:#eda5ff"></i> Investing from sub-account <strong style="color:#eda5ff">${_esc(_sa.name)}</strong> &mdash; available: <strong>${Utils.rand(parseFloat(_sa.wallet_balance)||0)}</strong></span><button class="btn btn--ghost btn--sm" style="white-space:nowrap" onclick="_cancelSaInvestMode()"><i class="fa-solid fa-xmark"></i> Cancel</button>`;
      saBanner.style.display = 'flex';
    }
  } else if (saBanner) {
    saBanner.style.display = 'none';
  }
}

function _cancelSaInvestMode() {
  _pmSaId = null;
  renderMarketplace();
}

/* ─── ONE PRODUCT CARD, TWO FRONT DOORS ────────────────────────────
 *
 * The personal marketplace and the group's Investments tab show the same
 * products, and showed them completely differently: the marketplace gave
 * the overview, the metrics, the factsheet and the blurb; the group got a
 * bare list of pool names with a rate beside them. A committee deciding
 * where its savings go was asked to decide on less than a member deciding
 * for themselves, which is the wrong way round — it is more people's money.
 *
 * So the card is one function, and each surface supplies only what differs:
 * `footer` is the action, because the action is the only honest difference
 * between "I will invest" and "we will ask our signatories".
 */
function _svProductCard(p, open, opts) {
  const o = opts || {};

  /* WHICH SECTION THIS CARD IS BEING DRAWN IN, and it has to be asked for
   * here rather than inherited.
   *
   * This function was lifted out of renderProductsGrid, which holds a
   * `const cat = _mktCategory()` of its own — and the interest-free tag
   * below still referred to it. Out here `cat` is not in scope, so every
   * call threw ReferenceError and the whole Invest grid came back as
   * "Could not load pools", on the live portal, for every client.
   *
   * IT HID BEHIND A SHORT CIRCUIT. The reference sits in
   * `eif && cat !== 'eif'`, so it is only evaluated for a product that IS
   * ethical and interest-free. check-group-investments drove this function
   * and passed, because its fixture was a cattle product and the left side
   * was false. An undefined variable that only one kind of row reaches is
   * invisible until that row exists — and production had one.
   *
   * The tag says "interest-free" on a card OUTSIDE the interest-free
   * section, where that is news; inside it, every card is, so it would be
   * noise. A surface that is not a section at all — a group's Investments
   * tab — wants the tag, which is what 'all' means here. */
  const cat = o.category != null ? o.category
            : (typeof _mktCategory === 'function' ? _mktCategory() : 'all');

    const pi = Utils.productInfo(p.product_type);
    const color = Utils.productColor(p);
    const icon = p.icon || pi.icon;
    /* avg_annual_rate, not avg_actual_rate. avg_actual_rate is the return
       achieved over each pool's OWN period; this tile labels it "P.A." for
       every product except short_term, so a seven-year solar pool's whole
       return was being read as one year's. The products route has carried
       the annualised average all along — AVG(actual_rate × 12 / term) — with
       a comment saying it exists for exactly this tile and that nothing read
       it yet. Something does now.

       This also puts the grid on the same basis as the track record and the
       Browse Pools tile, which annualise already. One rule: what is shown is
       the average calculated for the product, per annum. */
    const avg = p.avg_annual_rate > 0 ? parseFloat(p.avg_annual_rate)
      : (p.avg_actual_rate > 0 ? parseFloat(p.avg_actual_rate) : null);
    /* THE POOL'S OWN TARGET COMES FIRST, under a label that says TARGET.
       This read the product's benchmark_rate before the pool's
       annual_rate, so a Solar pool whose target return was set to 15%
       went on showing 12% — the product's benchmark, which is a
       different number: the hurdle the 80/20 performance split is
       measured from, not what the pool aims to return.

       The achieved average still wins over both, because when there is
       one the label changes to AVG and it is no longer a target. */
    const poolRate = open[0] && parseFloat(open[0].annual_rate) > 0
      ? parseFloat(open[0].annual_rate) : null;
    const rateLabel = avg != null ? `${(avg * 100).toFixed(2)}%`
      : poolRate != null ? `${(poolRate * 100).toFixed(1)}%`
      : (p.benchmark_rate ? `${(parseFloat(p.benchmark_rate) * 100).toFixed(1)}%` : '—');
    const termMonths = p.term_months || (open[0] && open[0].term_months) || null;
    const rateSub = _rateSubLabel(p, avg != null, termMonths);
    const eif = _isEifProduct(p);
    // soonest closing among the open pools
    const days = open.map(o => Utils.daysRemaining(o.end_date)).filter(d => d !== null);
    const soonest = days.length ? Math.min(...days) : null;
    /* What the cheapest open pool will actually take, not what the product
       record happens to say. */
    const cardMin = eifCardMinimum(p, open);
    return `
      <div class="market-pool-card mpc-v2${eif ? ' mpc-v2--eif' : ''}" style="cursor:pointer" onclick="openProductDetail('${p.product_type}')">
        <div class="mpc2-accent" style="background:linear-gradient(90deg,${color},${color}88)"></div>
        <div class="mpc2-top">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
            <div class="mpc2-icon" style="background:${color}18;color:${color}"><i class="fa-solid ${icon}"></i></div>
            <span class="mpc2-badge" style="background:${color}14;color:${color};border-color:${color}30">${open.length ? `${open.length} open pool${open.length === 1 ? '' : 's'}` : 'Details & factsheets'}</span>
          </div>
          ${eif && cat !== 'eif' ? `<div class="eif-tag"><i class="fa-solid ${EIF_ICON()}"></i> Interest-free</div>` : ''}
          <div style="margin-top:14px">
            <div class="mpc2-title">${_esc((p.label || '').replace(/\s*\(\d+yr\)/gi, '').trim())}</div>
            <div class="mpc2-blurb">${_esc(p.headline || p.description || '')}</div>
          </div>
        </div>
        <div class="mpc2-metrics">
          <div class="mpc2-metric">
            <div class="mpc2-metric__val" style="background:linear-gradient(135deg,${color},${color}bb);-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text">${rateLabel}</div>
            <div class="mpc2-metric__lbl">${rateSub}</div>
          </div>
          <div class="mpc2-metric-sep"></div>
          <div class="mpc2-metric">
            <div class="mpc2-metric__val" style="font-size:1.25rem">${Utils.rand(cardMin.amount)}</div>
            <div class="mpc2-metric__lbl">${cardMin.indicative ? 'minimum &middot; indicative' : 'minimum'}</div>
          </div>
          <div class="mpc2-metric-sep"></div>
          <div class="mpc2-metric">
            <div class="mpc2-metric__val">${termMonths || '—'}<span style="font-size:1rem;opacity:0.7">mo</span></div>
            <div class="mpc2-metric__lbl">term</div>
          </div>
        </div>
        <div class="mpc2-pills">
          ${soonest !== null ? `<div class="mpc2-pill${soonest <= 7 ? ' mpc2-pill--urgent' : ''}"><i class="fa-solid fa-clock"></i><span>Next pool closes in <strong>${soonest}d</strong></span></div>` : ''}
          ${p.factsheet_url ? `<div class="mpc2-pill"><i class="fa-solid fa-file-pdf"></i><span>Factsheet</span></div>` : ''}
        </div>
        <div class="mpc2-footer">
          ${o.footer ? o.footer(p, open) : `<button class="btn btn--primary btn--full" onclick="event.stopPropagation();openProductDetail('${p.product_type}')">
            <i class="fa-solid fa-arrow-right"></i> View product & pools
          </button>`}
        </div>
      </div>`;
}

function renderProductsGrid() {
  const grid = document.getElementById('marketplaceGrid');
  if (!grid) return;
  const strip = document.getElementById('mktWalletStrip');
  const _saGrid = _pmSaId ? (PORTAL.subAccounts || []).find(s => s.id === _pmSaId) : null;
  const walletBal = _saGrid ? (parseFloat(_saGrid.wallet_balance) || 0) : (parseFloat(PORTAL.investor?.wallet_balance) || 0);
  if (strip) {
    strip.style.display = 'flex';
    const balEl = document.getElementById('mktWalletBal');
    if (balEl) { balEl.textContent = (_saGrid ? _saGrid.name + ': ' : '') + Utils.rand(walletBal); balEl.style.color = walletBal >= 500 ? 'var(--green)' : 'var(--gold)'; }
  }

  /* The EIF section header, above the grid. Drawn as its own node so the grid
     itself stays a plain product grid — the section is a frame around the same
     component, not a second implementation of it. */
  const inEif = _mktCategory() === 'eif';
  let eifHead = document.getElementById('eifSectionHead');
  if (inEif) {
    if (!eifHead) {
      eifHead = document.createElement('div');
      eifHead.id = 'eifSectionHead';
      grid.before(eifHead);
    }
    eifHead.innerHTML = _eifBannerHtml() + _eifElectionHtml();
    eifHead.style.display = '';
    /* Both are fetched once and re-render when they land. */
    if (PORTAL.eifElection === undefined) loadEifElection().then(renderMarketplace);
    if (!PORTAL.eifFaqs) loadEifFaqs().then(renderMarketplace);
  } else if (eifHead) {
    eifHead.style.display = 'none';
  }

  /* Below the cards, above the FAQ: the three compared on the axes that
     separate them. The cards carry three numbers; this carries the choice. */
  let eifCmp = document.getElementById('eifSectionCompare');
  if (inEif) {
    if (!eifCmp) {
      eifCmp = document.createElement('div');
      eifCmp.id = 'eifSectionCompare';
      grid.after(eifCmp);
    }
    eifCmp.innerHTML = _eifCompareHtml();
    eifCmp.style.display = '';
  } else if (eifCmp) {
    eifCmp.style.display = 'none';
  }

  let eifFaq = document.getElementById('eifSectionFaq');
  if (inEif && PORTAL.eifFaqs && PORTAL.eifFaqs.length) {
    if (!eifFaq) {
      eifFaq = document.createElement('div');
      eifFaq.id = 'eifSectionFaq';
      /* After the comparison, so the order reads: what they are, how they
         differ, then the questions. */
      (eifCmp || grid).after(eifFaq);
    }
    eifFaq.innerHTML = _eifFaqHtml(PORTAL.eifFaqs);
    eifFaq.style.display = '';
  } else if (eifFaq) {
    eifFaq.style.display = 'none';
  }

  // First-time explainer strip — for users who have never invested
  const _mktHasInvested = (PORTAL.investments || []).length > 0;
  let _mktLearnStrip = document.getElementById('mktFirstTimeStrip');
  /* Not inside the EIF section: its banner already explains what these are and
     two stacked explainer strips read as clutter rather than as help. */
  if (!_mktHasInvested && !inEif) {
    if (!_mktLearnStrip) {
      _mktLearnStrip = document.createElement('div');
      _mktLearnStrip.id = 'mktFirstTimeStrip';
      _mktLearnStrip.style.cssText = 'margin-bottom:16px;padding:14px 16px;border-radius:12px;background:rgba(0,150,255,0.05);border:1px solid rgba(0,150,255,0.15);display:flex;gap:12px;align-items:flex-start';
      _mktLearnStrip.innerHTML = `
        <i class="fa-solid fa-circle-info" style="color:#0096ff;font-size:1rem;flex-shrink:0;margin-top:1px"></i>
        <div style="font-size:0.82rem;color:var(--text-muted);line-height:1.6">
          <strong style="color:var(--text)">New here?</strong>
          Each product has a minimum investment amount and a term — the period your money stays invested.
          At the end of the term, your capital is returned to your wallet along with a return based on the product's performance.
          Returns are not guaranteed and may vary.
          <a style="color:#0096ff;cursor:pointer;font-weight:600;text-decoration:none" onclick="navigate('learn', document.querySelector('[data-view=learn]'))"> Learning Hub →</a>
        </div>`;
      grid.before(_mktLearnStrip);
    }
  } else if (_mktLearnStrip) {
    _mktLearnStrip.remove();
  }

  // All active products (details + factsheets browsable even with no open pool),
  // sorted by sort order. Products with open pools rank first.
  // Filtered by risk level (Conservative / Moderate / Aggressive).
  const mf = PORTAL.marketFilter || 'all';
  /* The category narrows first, then risk within it. "All products" shows
     every product a client may browse, EIF ones included and badged — except
     any the admin has marked as belonging to its own tab only. The EIF tab
     excludes standard products; category_exclusive is the other direction. */
  const cat = _mktCategory();
  const products = (_mktProducts || []).filter(p => {
    if (!p.is_active) return false;
    if (cat === 'eif' && !_isEifProduct(p)) return false;
    /* A category-exclusive product is reached through its own tab and nowhere
       else. Without this the flag would be a half-truth: the product would
       still be sitting in the general grid it was marked as staying out of. */
    if (cat === 'all' && _isCategoryExclusive(p)) return false;
    if (mf === 'all') return true;
    return (p.risk_profile || 'Medium') === mf;   // risk from the product (admin console)
  }).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const shown = products
    .map(p => ({ p, open: _openPoolsForProduct(p.product_type) }))
    .sort((a, b) => (b.open.length > 0) - (a.open.length > 0));

  if (!shown.length) {
    /* Inside a section, an empty grid usually means the risk filter excluded
       everything rather than that the section is empty. Saying "no products
       available" there sends the reader looking for a fault that is one tab
       away. */
    const filteredOut = inEif && mf !== 'all' && _eifProducts().length > 0;
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">
      <i class="fa-solid fa-box-open"></i>
      <div class="empty-state__title">${filteredOut ? `No ${_esc(mf)} products in this section` : 'No products available yet'}</div>
      <div class="empty-state__sub">${filteredOut
        ? 'Set the risk filter back to All to see the rest of the Ethical &amp; Interest-Free range.'
        : 'New investment products are added regularly — check back soon or ask a question.'}</div>
      <div style="margin-top:12px">${filteredOut
        ? `<button class="btn btn--primary btn--sm" onclick="filterMarket('all', document.querySelector('#marketRiskTabBar .tab-btn'))">Show all risk levels</button>`
        : `<button class="btn btn--primary btn--sm" onclick="navigate('support', document.querySelector('[data-view=support]'))"><i class="fa-solid fa-headset"></i> Ask a question</button>`}</div>
    </div>`;
    return;
  }

  grid.innerHTML = shown.map(({ p, open }) => _svProductCard(p, open)).join('');
}

function openProductDetail(type) {
  _selectedProductType = type;
  renderMarketplace();
  const v = document.getElementById('view-marketplace');
  if (v) v.scrollIntoView({ behavior: 'smooth', block: 'start' });
  SVC.track('select_item', { item_list_id: 'products', items: [{ item_id: type }] });
}

function backToProducts() {
  _selectedProductType = null;
  renderMarketplace();
}

function _renderProductGrowthChart(rate, termMonths, color) {
  const canvas = document.getElementById('prodGrowthChart');
  /* The Chart check moved into Utils.chart, which also puts a line in
     place of the picture. Returning here left a blank panel. */
  if (!canvas) return;
  try { if (_prodGrowthChart) { _prodGrowthChart.destroy(); _prodGrowthChart = null; } } catch (_) {}
  const months = Math.max(1, Math.min(120, parseInt(termMonths) || 12));
  const labels = [], data = [];
  for (let m = 0; m <= months; m++) { labels.push(m === 0 ? 'Start' : `M${m}`); data.push(Math.round(10000 * Math.pow(1 + rate, m / 12))); }
  _prodGrowthChart = Utils.chart(canvas.getContext('2d'), {
    type: 'line',
    data: { labels, datasets: [{ data, borderColor: color, backgroundColor: color + '22', fill: true, tension: 0.3, pointRadius: 0, borderWidth: 2 }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => Utils.rand(c.parsed.y) } } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 6, color: 'rgba(0,0,0,0.4)', font: { size: 9 } } },
                y: { ticks: { callback: v => 'R' + (v / 1000).toFixed(0) + 'k', color: 'rgba(0,0,0,0.4)', font: { size: 9 } }, grid: { color: 'rgba(0,0,0,0.05)' } } },
    },
  });
}

async function _getTrackRecord() {
  if (_trackRecordCache) return _trackRecordCache;
  try { const r = await API._fetch('GET', 'products/track-record'); _trackRecordCache = r.data || {}; }
  catch (_) { _trackRecordCache = {}; }
  return _trackRecordCache;
}

function _fmtShort(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return 'R' + (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return 'R' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return 'R' + (n / 1e3).toFixed(1) + 'K';
  return 'R' + n.toFixed(0);
}

async function _renderProductTrackRecord(type, color) {
  const el = document.getElementById('prodTrackRecord');
  if (!el) return;
  el.innerHTML = `<div style="font-size:0.78rem;color:var(--text-muted)"><i class="fa-solid fa-spinner fa-spin"></i> Loading past performance…</div>`;
  try {
  const data = await _getTrackRecord();
  const isSolar = (type || '').startsWith('solar');
  const keys = Object.keys(data).filter(k => isSolar ? k.startsWith('solar') : k === type);
  let pools = [], paidBack = 0, sumA = 0, nA = 0, nTotal = 0;
  keys.forEach(k => {
    const d = data[k];
    pools = pools.concat(d.pools || []);
    paidBack  += d.total_paid_back || 0;
    sumA      += (d.avg_actual_rate || 0) * (d.matured_count || 0);
    nA        += d.matured_count || 0;
    nTotal    += d.matured_count || 0;
  });
  if (!nTotal) { el.innerHTML = ''; return; }
  pools.sort((a, b) => new Date(b.ended) - new Date(a.ended)); // newest first

  const avgRate = nA ? (sumA / nA * 100).toFixed(2) : '—';

  const poolRows = pools.map(p => {
    const rateColor = p.actual_rate > 0 && p.benchmark_rate > 0
      ? (p.actual_rate >= p.benchmark_rate ? '#22c55e' : '#f59e0b')
      : '#9ca3af';
    const statusLabel = p.status === 'paid_out' ? 'Paid Out' : 'Matured';
    const statusColor = p.status === 'paid_out' ? '#22c55e' : '#eda5ff';
    return `<tr>
      <td style="font-weight:600;font-size:0.82rem">${_esc(p.name)}</td>
      <td style="text-align:center;font-size:0.82rem">${p.term_months ? p.term_months + ' mo' : '—'}</td>
      <td style="text-align:center">
        <span style="font-weight:700;color:${rateColor};font-size:0.85rem">${p.actual_rate > 0 ? (p.actual_rate * 100).toFixed(2) + '%' : '—'}</span>
        ${p.benchmark_rate > 0 ? `<div style="font-size:0.68rem;color:var(--text-muted)">target ${(p.benchmark_rate * 100).toFixed(2)}%</div>` : ''}
      </td>
      <td style="text-align:right;font-size:0.82rem;font-variant-numeric:tabular-nums">${(p.live_raised ?? p.raised_amount ?? 0) > 0 ? Utils.rand(p.live_raised ?? p.raised_amount) : '—'}</td>
      <td style="text-align:center;font-size:0.78rem;color:var(--text-muted)">${p.ended ? Utils.date(p.ended) : '—'}</td>
      <td style="text-align:center"><span style="font-size:0.7rem;font-weight:700;color:${statusColor};background:${statusColor}18;border-radius:20px;padding:2px 9px">${statusLabel}</span></td>
    </tr>`;
  }).join('');

  el.innerHTML = `
    <div style="margin-bottom:6px">
      <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-muted);margin-bottom:12px">
        <i class="fa-solid fa-chart-line" style="color:${color};margin-right:5px"></i>Past Performance
      </div>

      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:16px">
        <div style="background:${color}12;border:1px solid ${color}30;border-radius:12px;padding:12px 8px;text-align:center;min-width:0">
          <div style="font-size:clamp(0.85rem,4vw,1.5rem);font-weight:900;color:${color};letter-spacing:-0.02em;overflow-wrap:break-word">${avgRate}%</div>
          <div style="font-size:0.65rem;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);margin-top:3px">${_isEifProduct((_mktProducts || []).find(x => x.product_type === type)) ? 'Avg profit share p.a.' : 'Avg return p.a.'}</div>
        </div>
        <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:12px 8px;text-align:center;min-width:0">
          <div style="font-size:clamp(0.85rem,4vw,1.5rem);font-weight:900;color:var(--text);letter-spacing:-0.02em;overflow-wrap:break-word">${nTotal}</div>
          <div style="font-size:0.65rem;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);margin-top:3px">Pool${nTotal === 1 ? '' : 's'} completed</div>
        </div>
        <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:12px 8px;text-align:center;min-width:0">
          <div style="font-size:clamp(0.85rem,4vw,1.5rem);font-weight:900;color:var(--text);letter-spacing:-0.02em;white-space:nowrap">${_fmtShort(paidBack)}</div>
          <div style="font-size:0.65rem;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);margin-top:3px">Invested to date</div>
        </div>
      </div>

      <p style="font-size:0.65rem;color:var(--text-muted);margin-top:10px;line-height:1.5;opacity:0.7">
        <i class="fa-solid fa-circle-info" style="margin-right:4px"></i>Past performance is not a guarantee of future returns. Investment returns may vary.
      </p>
    </div>`;
  } catch (e) {
    el.innerHTML = '';
  }
}

async function _renderSolarHistory(containerId, color) {
  const el = document.getElementById(containerId);
  if (!el) return;
  let h;
  try { h = await API._fetch('GET', 'products/solar-history'); } catch (_) { h = null; }
  if (!h || h.unavailable || !h.series || !h.series.length) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);margin-bottom:8px"><i class="fa-solid fa-chart-column" style="color:${color}"></i> Daily generation this month</div>
    <div style="position:relative;height:150px"><canvas id="prodSolarHistChart"></canvas></div>`;
  const canvas = document.getElementById('prodSolarHistChart');
  /* The Chart check moved into Utils.chart, which also puts a line in
     place of the picture. Returning here left a blank panel. */
  if (!canvas) return;
  try { if (_solarHistChart) { _solarHistChart.destroy(); _solarHistChart = null; } } catch (_) {}
  _solarHistChart = Utils.chart(canvas.getContext('2d'), {
    type: 'bar',
    data: { labels: h.series.map(d => d.day), datasets: [{ data: h.series.map(d => d.kwh), backgroundColor: color + 'cc' }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.parsed.y + ' kWh' } } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 10, font: { size: 9 }, color: 'rgba(0,0,0,0.4)' } },
                y: { ticks: { callback: v => v + ' kWh', font: { size: 9 }, color: 'rgba(0,0,0,0.4)' }, grid: { color: 'rgba(0,0,0,0.05)' } } },
    },
  });
}

/* ── Factsheets & documents ────────────────────────────────────────────
   This is an archive, and it grows by one sheet a month for as long as a
   product exists. Rendered flat it was a wall of near-identical rows —
   "April 2025 - Factsheet", "October 2023 - Factsheet" — in the order the
   API happened to return them, each stamped with its UPLOAD date, which for
   a bulk import is the same day for all of them. Nothing to scan by, and it
   pushed the open pools off the bottom of the screen.

   So: newest first, by the period in the sheet's own name rather than by
   when someone uploaded it; grouped by year; the recent handful shown and
   the rest behind one tap; and a search box once the list is long enough to
   need one. */

/* This file carries no top-level state and runs nothing at load — see
   check-portal-split. So the collapsed/searching state lives on the rendered
   list element itself, which suits it better anyway: it belongs to that list,
   and re-rendering the product page resets it without anyone remembering to.

   The month table is memoised on the function object rather than built at
   load, for the same reason. */
function _fsMonths() {
  if (!_fsMonths._map) {
    const names = ['january','february','march','april','may','june',
                   'july','august','september','october','november','december'];
    const map = {};
    names.forEach((n, i) => { map[n] = i; map[n.slice(0, 3)] = i; });
    map.sept = 8;
    _fsMonths._map = map;
  }
  return _fsMonths._map;
}

/* Sheets shown before "show all", and the list length that earns a search box. */
function _fsCollapsedCount() { return 4; }
function _fsSearchAt()       { return 8; }

/* The period a factsheet covers.

   period_date is the real answer — a column, set from the pool the sheet
   belongs to. Reading the month out of file_name is the fallback for rows
   written before that column existed, and it is why this used to be guesswork:
   a sheet named in any other way had no place in the order.

   Sorting on the upload date is what made the list look shuffled — most of
   these were imported on one day. And the upload date is NOT the fallback of
   last resort either: it is on the same numeric scale as a period but means
   something different, so a document uploaded last week outranked every dated
   sheet and sat at the top of the archive. Unreadable ones sort to the end
   instead, ordered among themselves by upload. */
function _fsPeriod(sheet) {
  const months = _fsMonths();
  if (sheet && sheet.period_date) {
    const t = new Date(sheet.period_date);
    if (!isNaN(t)) return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1);
  }
  const name = String((sheet && sheet.file_name) || '');
  const m = name.match(/([A-Za-z]{3,9})[\s\-_]+(20\d{2})/);
  if (m && months[m[1].toLowerCase()] != null) {
    return Date.UTC(Number(m[2]), months[m[1].toLowerCase()], 1);
  }
  const y = name.match(/\b(20\d{2})\b/);
  if (y) return Date.UTC(Number(y[1]), 0, 1);
  return null;
}

function _fsUploaded(sheet) {
  const t = sheet && sheet.created_at ? Date.parse(sheet.created_at) : NaN;
  return isNaN(t) ? 0 : t;
}

/* Newest period first; anything undated after all of it. */
function _fsCompare(a, b) {
  const pa = _fsPeriod(a), pb = _fsPeriod(b);
  if (pa === null && pb === null) return _fsUploaded(b) - _fsUploaded(a);
  if (pa === null) return 1;
  if (pb === null) return -1;
  return pb - pa;
}

/* The heading a sheet files under. */
function _fsYear(sheet) {
  const p = _fsPeriod(sheet);
  return p === null ? 'Other' : String(new Date(p).getUTCFullYear());
}

/* Rows and year headings are shown or hidden in place rather than re-rendered,
   so typing in the search box does not cost the input its focus on every
   keystroke. */
function _fsApplyVisibility() {
  const list = document.getElementById('fsList');
  if (!list) return;
  const limit    = _fsCollapsedCount();
  const expanded = list.getAttribute('data-fs-expanded') === '1';
  const input    = document.getElementById('fsFilter');
  const q        = String((input && input.value) || '').trim().toLowerCase();
  const searching = q.length > 0;

  let shown = 0;
  const visibleYears = new Set();
  list.querySelectorAll('[data-fs-kind="row"]').forEach(row => {
    const matches = !searching || (row.getAttribute('data-fs-text') || '').includes(q);
    /* A search looks through the whole archive — collapsing it would hide the
       one sheet the person is searching for and report nothing found. */
    const visible = matches && (searching || expanded || shown < limit);
    if (visible) { shown++; visibleYears.add(row.getAttribute('data-fs-year')); }
    row.style.display = visible ? '' : 'none';
  });

  list.querySelectorAll('[data-fs-kind="year"]').forEach(h => {
    h.style.display = visibleYears.has(h.getAttribute('data-fs-year')) ? '' : 'none';
  });

  const total  = list.querySelectorAll('[data-fs-kind="row"]').length;
  const toggle = document.getElementById('fsToggle');
  if (toggle) {
    /* Hidden while searching: the collapse is not what is limiting the list
       then, so offering to expand it would be a lie about why a sheet is not
       on screen. Hidden too when everything fits — a control that does
       nothing still has to be read before it can be dismissed. */
    if (searching || total <= limit) {
      toggle.style.display = 'none';
    } else {
      toggle.style.display = '';
      toggle.innerHTML = expanded
        ? `Show fewer <i class="fa-solid fa-chevron-up"></i>`
        : `Show all ${total} factsheets <i class="fa-solid fa-chevron-down"></i>`;
    }
  }

  const empty = document.getElementById('fsEmpty');
  if (empty) empty.style.display = shown === 0 ? '' : 'none';
}

function _toggleFsList() {
  const list = document.getElementById('fsList');
  if (!list) return;
  list.setAttribute('data-fs-expanded', list.getAttribute('data-fs-expanded') === '1' ? '0' : '1');
  _fsApplyVisibility();
}

/* Reads the input directly, so nothing has to be kept in step with it. */
/* One opener for every stored document in the portal. Utils.documentUrl
   turns the base64 the database holds into a blob the browser will navigate
   to; a data: URL is refused outright by Chrome and a data: frame is refused
   by this platform's CSP, and both fail silently. */
function _viewStoredDoc(url) {
  if (!Utils.openDocument(url)) Toast.error('Could not open this document');
}

function _filterFsRows() { _fsApplyVisibility(); }

async function _renderProductFactsheets(type, product) {
  const el = document.getElementById('prodFactsheets');
  if (!el) return;
  el.innerHTML = `<div style="font-size:0.78rem;color:var(--text-muted)"><i class="fa-solid fa-spinner fa-spin"></i> Loading factsheets…</div>`;
  const poolIds = new Set((PORTAL.pools || []).filter(p => p.product_type === type).map(p => p.id));
  let sheets = [];
  try {
    /* Asked by PRODUCT, not by which pools happen to be loaded.
       This fetched every factsheet and kept the ones whose pool_id was in
       PORTAL.pools — so a sheet lost its place the moment its pool was merged
       away, deleted, or simply not in the page the pools call returned. The
       archive belongs to the product; the pool is only where it came in. */
    const res = await API._fetch('GET', `factsheets?product_type=${encodeURIComponent(type)}`);
    sheets = res.data || [];
  } catch (_) {}
  // Reveal factsheet buttons for pools that have at least one sheet
  sheets.forEach(s => {
    const btn = document.getElementById(`fsBtn-${s.pool_id}`);
    if (btn) btn.style.display = '';
  });
  const productSheet = product && product.factsheet_url ? {
    file_url: product.factsheet_url, file_name: product.factsheet_name || `${product.label} factsheet`,
    created_at: product.updated_at, _product: true,
  } : null;

  /* The same sheet can reach this list once per pool it is attached to, so
     "April 2024 - Factsheet" appeared twice with nothing to tell them apart.
     But the key was the file plus the name, which also collapses two DIFFERENT
     months that happen to share a document and a title — an archive quietly
     missing a month because the same PDF was filed twice. The period is part
     of the key now: one entry per month, and a sheet with no period keeps its
     own id so it can never swallow another. */
  const seen = new Set();
  const archive = sheets.filter(s => {
    const when = s.period_date || s.period_label || `#${s.id}`;
    const key = `${when}|${s.file_url || ''}|${s.file_name || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort(_fsCompare);

  // The product-level sheet is the current one and is pinned above the archive.
  const all = [productSheet, ...archive].filter(Boolean);

  // If there's a product-level factsheet, reveal buttons for ALL pools of this product
  if (productSheet) {
    poolIds.forEach(pid => {
      const btn = document.getElementById(`fsBtn-${pid}`);
      if (btn) btn.style.display = '';
    });
  }

  if (!all.length) {
    el.innerHTML = `
      <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);margin-bottom:8px"><i class="fa-solid fa-file-pdf" style="color:#ef4444"></i> Factsheets &amp; documents</div>
      <div style="font-size:0.82rem;color:var(--text-muted)">No factsheets uploaded yet for this product.</div>`;
    return;
  }

  _fsDocCache = all;

  const row = (s, i, year) => `
    <a href="#" onclick="event.preventDefault();_openFsDoc(${i})"
       class="fs-row ${s._product ? 'fs-row--current' : ''}"
       data-fs-kind="row" data-fs-year="${year}"
       data-fs-text="${_esc(String(s.file_name || '').toLowerCase())} ${year}">
      <div class="fs-row__icon"><i class="fa-solid fa-file-pdf"></i></div>
      <div class="fs-row__info">
        <div class="fs-row__name">${_esc(s.file_name)}${s._product ? ' <span class="fs-current-tag">Current</span>' : ''}</div>
        <div class="fs-row__meta">Uploaded ${Utils.date(s.created_at)}</div>
      </div>
      <i class="fa-solid fa-arrow-up-right-from-square fs-row__arrow"></i>
    </a>`;

  /* Built in one pass so the index passed to _openFsDoc stays the index into
     _fsDocCache. A year heading is emitted when the year changes, which means
     the headings follow the sort rather than being computed separately from
     it — the two cannot disagree. */
  const parts = [];
  let lastYear = null;
  all.forEach((s, i) => {
    const year = s._product ? 'current' : _fsYear(s);
    if (year !== lastYear && !s._product) {
      parts.push(`<div data-fs-kind="year" data-fs-year="${year}"
        style="font-size:0.68rem;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:var(--text-muted);margin:10px 0 2px">${year}</div>`);
      lastYear = year;
    }
    parts.push(row(s, i, year));
  });

  const searchable = archive.length >= _fsSearchAt();

  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
      <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted)">
        <i class="fa-solid fa-file-pdf" style="color:#ef4444"></i> Factsheets &amp; documents
        <span style="font-weight:800;color:var(--text)">${all.length}</span>
      </div>
      ${searchable ? `<input type="search" id="fsFilter" placeholder="Search month or year…"
        oninput="_filterFsRows()" autocomplete="off"
        style="flex:1;min-width:150px;font-size:0.8rem;padding:6px 10px;border-radius:8px;
               border:1px solid rgba(128,128,128,0.28);background:transparent;color:var(--text)">` : ''}
    </div>
    <div id="fsList" data-fs-expanded="0" style="display:flex;flex-direction:column;gap:8px">${parts.join('')}</div>
    <div id="fsEmpty" style="display:none;font-size:0.82rem;color:var(--text-muted);padding:10px 2px">
      No factsheet matches that.</div>
    <button type="button" id="fsToggle" onclick="_toggleFsList()"
      style="margin-top:10px;width:100%;font-size:0.78rem;font-weight:700;color:var(--text-muted);
             background:transparent;border:1px dashed rgba(128,128,128,0.3);border-radius:9px;
             padding:8px;cursor:pointer"></button>`;

  _fsApplyVisibility();
}

async function _getPortalProducts() {
  if (_portalProductsCache && _portalProductsCache.length) return _portalProductsCache;
  try {
    const r = await API._fetch('GET', 'products');
    _portalProductsCache = r.data || null;
    if (_portalProductsCache && _portalProductsCache.length) Utils.setProductCache(_portalProductsCache);
  } catch (_) { _portalProductsCache = null; }
  return _portalProductsCache || [];
}

async function _getCattleStats() {
  if (_cattleStatsCache) return _cattleStatsCache;
  try { _cattleStatsCache = await API._fetch('GET', 'products/cattle-stats'); }
  catch (_) { _cattleStatsCache = null; }
  return _cattleStatsCache;
}

function _cattleHerdStatusCompactHtml(s) {
  if (!s || !s.total_purchased) return '';
  const mortRate = s.total_purchased ? (s.mortality_count || 0) / s.total_purchased * 100 : 0;
  const survival = (100 - mortRate).toFixed(1);
  const weight = s.avg_current_weight || s.avg_entry_weight;
  return `<div style="background:rgba(254,194,79,0.07);border:1px solid rgba(254,194,79,0.25);border-radius:10px;padding:10px 14px;margin-bottom:14px;display:flex;align-items:center;gap:10px;font-size:0.82rem;flex-wrap:wrap">
    <i class="fa-solid fa-cow" style="color:#fec24f;flex-shrink:0"></i>
    <span style="color:var(--text)"><strong>${(s.live_count || 0).toLocaleString('en-ZA')}</strong> cattle live</span>
    ${weight ? `<span style="color:var(--text-muted)">·</span><span style="color:var(--text)">avg <strong>${weight}kg</strong></span>` : ''}
    <span style="color:var(--text-muted)">·</span>
    <span style="color:#65ed00;font-weight:700"><i class="fa-solid fa-heart-pulse" style="font-size:0.72rem"></i> ${survival}% survival</span>
  </div>`;
}

function _cattleHerdStatusHtml(s) {
  if (!s || !s.total_purchased) return '';
  const weight  = s.avg_current_weight || s.avg_entry_weight;
  const genders = (s.by_gender || []).filter(g => g.count > 0 && (g.label || '').toLowerCase() !== 'unspecified');
  const breeds  = (s.by_breed  || []).filter(b => b.count > 0 && (b.label || '').toLowerCase() !== 'unspecified');
  const totalG  = genders.reduce((a, g) => a + g.count, 0) || 1;
  const totalB  = breeds.reduce((a, b) => a + b.count, 0) || 1;

  const gChip = txt => `<span style="font-size:0.73rem;background:rgba(254,194,79,0.15);color:#8a6d1f;border-radius:6px;padding:3px 9px;font-weight:600;white-space:nowrap">${txt}</span>`;
  const bChip = txt => `<span style="font-size:0.73rem;background:rgba(0,0,0,0.05);color:var(--text-muted);border-radius:6px;padding:3px 9px;white-space:nowrap">${txt}</span>`;

  const mortRate = s.total_purchased ? (s.mortality_count || 0) / s.total_purchased * 100 : 0;
  const survival = (100 - mortRate).toFixed(1);

  return `
    <div style="background:rgba(254,194,79,0.06);border:1px solid rgba(254,194,79,0.22);border-radius:12px;padding:14px 16px;margin-top:16px;margin-bottom:14px">

      <!-- Header row -->
      <div style="display:flex;align-items:center;margin-bottom:12px">
        <span style="font-size:0.7rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#b8860b"><i class="fa-solid fa-cow" style="margin-right:5px"></i>Live Herd Status</span>
        <span style="margin-left:auto;display:inline-flex;align-items:center;gap:4px;background:rgba(34,197,94,0.1);border-radius:100px;padding:2px 9px;font-size:0.67rem;color:#16a34a;font-weight:700">
          <span style="width:6px;height:6px;border-radius:50%;background:#22c55e;display:inline-block"></span>Live
        </span>
      </div>

      <!-- Stat strip: Total · Weight · Survival.
           A grid, not a flex row. Every item was flex:0 0 auto with a flex:1
           spacer pushing survival to the right, all inside overflow:hidden —
           so nothing could shrink and on a phone the survival stat was CLIPPED
           by the container instead of wrapping. auto-fit wraps it onto a
           second line when three do not fit.

           The dividers went with it: a 1px separator is a single-row idea, and
           once the row can wrap it lands at the start of a line. -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:10px 16px;border:1px solid rgba(0,0,0,0.07);border-radius:8px;padding:10px 14px;margin-bottom:12px">
        <div style="min-width:0">
          <div style="font-size:1.15rem;font-weight:800;color:var(--text);line-height:1.1">${s.total_purchased.toLocaleString('en-ZA')}</div>
          <div style="font-size:0.7rem;color:var(--text-muted);margin-top:2px">purchased to date</div>
        </div>
        ${weight ? `<div style="min-width:0">
          <div style="font-size:1.15rem;font-weight:800;color:var(--text);line-height:1.1">${weight}<span style="font-size:0.78rem;font-weight:600"> kg</span></div>
          <div style="font-size:0.7rem;color:var(--text-muted);margin-top:2px">average weight</div>
        </div>` : ''}
        <div style="min-width:0">
          <div style="font-size:1.15rem;font-weight:800;color:#16a34a;line-height:1.1"><i class="fa-solid fa-heart-pulse" style="font-size:0.8rem;margin-right:3px"></i>${survival}%</div>
          <div style="font-size:0.7rem;color:var(--text-muted);margin-top:2px">survival rate</div>
        </div>
      </div>

      <!-- Breakdown grid: Gender | Breeds -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px">
        ${genders.length ? `<div>
          <div style="font-size:0.75rem;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);margin-bottom:6px">Gender</div>
          <div style="display:flex;gap:5px;flex-wrap:wrap">${genders.map(g => gChip(`${_esc(g.label)} <strong>${Math.round(g.count / totalG * 100)}%</strong>`)).join('')}</div>
        </div>` : ''}
        ${breeds.length ? `<div>
          <div style="font-size:0.75rem;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);margin-bottom:6px">Breeds</div>
          <div style="display:flex;gap:5px;flex-wrap:wrap">${breeds.slice(0, 4).map(b => bChip(`${_esc(b.label)} ${Math.round(b.count / totalB * 100)}%`)).join('')}</div>
        </div>` : ''}
      </div>
    </div>`;
}

async function _renderCattleHerdStatus(containerId, compact = false) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = `<div style="font-size:0.78rem;color:var(--text-muted);padding:6px 0"><i class="fa-solid fa-spinner fa-spin"></i> Loading herd status…</div>`;
  const s = await _getCattleStats();
  el.innerHTML = compact ? _cattleHerdStatusCompactHtml(s) : _cattleHerdStatusHtml(s);
}

async function _getSolarStats() {
  if (_solarStatsCache) return _solarStatsCache;
  try { _solarStatsCache = await API._fetch('GET', 'products/solar-stats'); }
  catch (_) { _solarStatsCache = null; }
  return _solarStatsCache;
}

function _solarStatusHtml(s) {
  if (!s || s.unavailable || (!s.total_kwh && !s.today_kwh && !s.current_power_kw)) return '';
  const kwh = v => Number(v || 0).toLocaleString('en-ZA');
  const total = s.total_kwh >= 1000 ? `${(s.total_kwh / 1000).toFixed(1)} MWh` : `${kwh(s.total_kwh)} kWh`;
  const live = (s.current_power_kw || 0) > 0;
  return `
    <div style="background:rgba(34,197,94,0.07);border:1px solid rgba(34,197,94,0.28);border-radius:12px;padding:14px 16px;margin-bottom:14px">
      <div style="display:flex;align-items:center;gap:8px;font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#1f9d57;margin-bottom:10px">
        <i class="fa-solid fa-solar-panel"></i> Live Solar Generation
        ${live ? '<span style="display:inline-flex;align-items:center;gap:5px;margin-left:auto;font-size:0.68rem;color:#22c55e;text-transform:none;letter-spacing:0"><span style="width:7px;height:7px;border-radius:50%;background:#22c55e;display:inline-block;animation:pulse 1.5s infinite"></span> generating now</span>' : ''}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:10px">
        <div><div style="font-size:1.15rem;font-weight:800;color:var(--text)">${(s.current_power_kw || 0).toLocaleString('en-ZA')}<span style="font-size:0.78rem"> kW</span></div><div style="font-size:0.7rem;color:var(--text-muted)">generating now</div></div>
        <div><div style="font-size:1.15rem;font-weight:800;color:var(--text)">${kwh(s.today_kwh)}<span style="font-size:0.78rem"> kWh</span></div><div style="font-size:0.7rem;color:var(--text-muted)">today</div></div>
        <div><div style="font-size:1.15rem;font-weight:800;color:var(--text)">${kwh(s.month_kwh)}<span style="font-size:0.78rem"> kWh</span></div><div style="font-size:0.7rem;color:var(--text-muted)">this month</div></div>
        <div><div style="font-size:1.15rem;font-weight:800;color:var(--text)">${total}</div><div style="font-size:0.7rem;color:var(--text-muted)">total generated</div></div>
        ${s.co2_avoided_kg ? `<div><div style="font-size:1.15rem;font-weight:800;color:var(--text)">${(s.co2_avoided_kg / 1000).toFixed(1)}<span style="font-size:0.78rem"> t</span></div><div style="font-size:0.7rem;color:var(--text-muted)">CO₂ avoided</div></div>` : ''}
        ${s.device_count ? `<div><div style="font-size:1.15rem;font-weight:800;color:var(--text)">${s.device_count}</div><div style="font-size:0.7rem;color:var(--text-muted)">inverter${s.device_count === 1 ? '' : 's'}</div></div>` : ''}
      </div>
    </div>`;
}

async function _renderSolarStatus(containerId) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = `<div style="font-size:0.78rem;color:var(--text-muted);padding:6px 0"><i class="fa-solid fa-spinner fa-spin"></i> Loading live solar data…</div>`;
  const s = await _getSolarStats();
  el.innerHTML = _solarStatusHtml(s);
}

async function viewFactsheet(poolId, poolName) {
  const modal = document.getElementById('factsheetModal');
  const title = document.getElementById('fsModalTitle');
  const body  = document.getElementById('fsModalBody');
  if (!modal || !body) return;

  if (title) title.textContent = `${poolName} — Factsheets`;
  body.innerHTML = `<div style="text-align:center;padding:32px;color:var(--text-muted)"><i class="fa-solid fa-spinner fa-spin"></i> Loading…</div>`;
  Modal.open('factsheetModal');

  try {
    const [res, products] = await Promise.all([
      API._fetch('GET', `factsheets?pool_id=${poolId}`),
      _getPortalProducts(),
    ]);
    const sheets = res.data || [];

    // Also surface the product-level factsheet (managed in the admin Products area)
    const pool = (PORTAL.pools || []).find(p => p.id === poolId);
    const product = pool ? products.find(p => p.product_type === pool.product_type) : null;
    const productSheet = product && product.factsheet_url ? {
      file_url:    product.factsheet_url,
      file_name:   product.factsheet_name || `${product.label} factsheet`,
      created_at:  product.updated_at,
      is_current:  true,
      _product:    true,
    } : null;

    const all = [productSheet, ...sheets].filter(Boolean);
    if (!all.length) {
      body.innerHTML = `<div class="empty-state" style="padding:32px">
        <i class="fa-solid fa-file-pdf" style="font-size:2rem;color:var(--border-dark)"></i>
        <div class="empty-state__title" style="margin-top:12px">No factsheet uploaded yet</div>
        <div class="empty-state__sub">Contact your investment manager for product documentation.</div>
      </div>`;
      return;
    }
    body.innerHTML = `
      <p style="font-size:0.78rem;color:var(--text-muted);margin-bottom:16px">${all.length} document${all.length > 1 ? 's' : ''} available</p>
      <div style="display:flex;flex-direction:column;gap:10px">
        ${(() => { _fsDocCache = all; return all.map((s, i) => `
          <a href="#" onclick="event.preventDefault();_openFsDoc(${i})" class="fs-row ${s.is_current ? 'fs-row--current' : ''}">
            <div class="fs-row__icon"><i class="fa-solid fa-file-pdf"></i></div>
            <div class="fs-row__info">
              <div class="fs-row__name">${_esc(s.file_name)}${s._product ? ' <span class="fs-current-tag">Product</span>' : (s.is_current ? ' <span class="fs-current-tag">Current</span>' : '')}</div>
              <div class="fs-row__meta">${s.version ? `v${_esc(s.version)} · ` : ''}${Utils.date(s.created_at)}${s.uploaded_by ? ` · ${_esc(s.uploaded_by)}` : ''}</div>
            </div>
            <i class="fa-solid fa-arrow-up-right-from-square fs-row__arrow"></i>
          </a>`).join(''); })()}
      </div>`;
  } catch (err) {
    body.innerHTML = `<div style="color:var(--red);text-align:center;padding:24px">Failed to load factsheets. Please try again.</div>`;
  }
}

/* ─── Waitlist ───────────────────────────────────────────────────── */
async function joinWaitlist(poolId) {
  const investorId = PORTAL.investor?.id;
  if (!investorId) { Toast.error('Please log in to join the waitlist'); return; }

  // Check already on waitlist
  if ((PORTAL.waitlist || []).some(w => w.pool_id === poolId && w.investor_id === investorId)) {
    Toast.info('You are already on the waitlist for this pool.');
    return;
  }

  try {
    const entry = {
      id: Utils.genId('WL'),
      investor_id: investorId,
      pool_id: poolId,
      created_at: new Date().toISOString()
    };

    await API._fetch('POST', 'tables/investment_waitlist', entry);

    // Update local state
    PORTAL.waitlist = PORTAL.waitlist || [];
    PORTAL.waitlist.push(entry);

    // Persist to localStorage for instant UI
    try {
      const key = `svc_waitlist_${investorId}`;
      const stored = JSON.parse(localStorage.getItem(key) || '[]');
      stored.push(entry);
      localStorage.setItem(key, JSON.stringify(stored));
    } catch (_) { /* localStorage unavailable */ }

    Toast.success("You're on the waitlist! We'll notify you when this pool reopens.");
    renderMarketplace();
  } catch (e) {
    console.error('joinWaitlist error:', e);
    Toast.error('Could not join waitlist. Please try again.');
  }
}

function _maturityProductIcon(type) {
  const t = (type || '').toLowerCase();
  if (t.includes('cattle'))   return 'cow';
  if (t.includes('solar'))    return 'solar-panel';
  if (t.includes('delivery')) return 'bicycle';
  if (t.includes('short'))    return 'clock-rotate-left';
  return 'chart-line';
}

function _maturityProductColor(type) {
  const t = (type || '').toLowerCase();
  if (t.includes('cattle'))   return '#fec24f';   // brand gold
  if (t.includes('solar'))    return '#65ed00';   // brand green
  if (t.includes('delivery')) return '#eda5ff';   // brand lavender
  if (t.includes('short'))    return '#0096ff';   // brand blue
  return '#fec24f';                               // brand orange
}

function _maturityInstructionLabel(key) {
  // One map, in js/api.js. This one covered four of the six the server
  // accepts, so a client who chose a custom payout saw "payout custom".
  return Utils.instructionLabel(key) || 'Not set';
}

async function loadMaturity() {
  if (!PORTAL.investments.length) await loadPortalData();

  const container = document.getElementById('maturityInvestments');
  const matured = PORTAL.investments.filter(i => i.status === 'matured');
  const active  = PORTAL.investments.filter(i => i.status === 'active');

  let html = '';

  if (active.length) {
    // Soonest first — the section is called Upcoming Maturities.
    const activeGroups = _groupInvsByPool(active).sort((a, b) => Utils.byGroupMaturity(a, b));
    html += `
      <div class="mc2-section-header">
        <span class="mc2-section-header__icon"><i class="fa-solid fa-hourglass-half"></i></span>
        <span class="mc2-section-header__title">Upcoming Maturities</span>
        <span class="mc2-section-header__count">${activeGroups.length}</span>
      </div>`;

    html += activeGroups.map(group => {
      const inv         = group[0];
      const days        = Utils.daysRemaining(inv.maturity_date);
      const color       = _maturityProductColor(inv.product_type);
      const icon        = _maturityProductIcon(inv.product_type);
      const urgencyCls  = days <= 7 ? 'soon' : days <= 30 ? 'near' : 'far';
      const stripColor  = days <= 7 ? '#ff5229' : days <= 30 ? '#fec24f' : '#65ed00';
      const multiple    = group.length > 1;
      const uid         = 'mat_' + (inv.pool_id || inv.id);

      const start    = new Date(inv.start_date || inv.created_at).getTime();
      const end      = new Date(inv.maturity_date).getTime();
      const progress = (start && end && end > start)
        ? Math.min(100, Math.max(2, Math.round((Date.now() - start) / (end - start) * 100)))
        : 50;

      const totalAmount  = group.reduce((s, i) => s + (i.amount || 0), 0);
      // Posted only. This said "Expected return" and showed a benchmark on an
      // investment that had earned nothing.
      const _postedTot   = Utils.postedReturnTotal(group);
      const totalReturn  = _postedTot ? _postedTot.amount : 0;
      const productLabel = Utils.productInfo ? (Utils.productInfo(inv.product_type)||{}).label : inv.product_type;

      /* Pool-level instruction state, from the shared definition. The local
         version used `new Set(...).size === 1`, which called a pool fully set
         when one of three investments had an instruction — the other two
         contribute nothing to the set, so it still had one member. */
      const _instrState = Utils.maturityInstructionState(group);
      const poolInstr   = _instrState.instruction;
      const hasMixed    = _instrState.state === 'mixed';
      /* A payout-only product settles by its own contract — the client has
         nothing to choose, so the card reports it as decided rather than
         showing an "Awaiting instruction" warning it can never clear. */
      const payoutOnly  = Utils.isPayoutOnlyProduct(inv.product_type);
      const instrSet    = payoutOnly || _instrState.state !== 'none';
      const instrLabel  = payoutOnly ? 'Paid out in full at maturity'
                        : _instrState.state === 'none' ? 'No instruction set yet' : _instrState.label;

      const modalCall = multiple
        ? `openPoolMaturityModal(${JSON.stringify(inv.pool_id)})`
        : `openMaturityModal(${JSON.stringify(inv.id)})`;

      const indivRows = multiple ? group.map(i => {
        const hasInstr = payoutOnly || !!i.maturity_instruction;
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-top:1px solid var(--border);gap:8px">
            <div style="font-size:0.78rem;min-width:0">
              <div style="color:var(--gold);font-weight:700">${Utils.rand(i.amount)}</div>
              <div style="color:var(--text-muted);font-size:0.72rem">${Utils.date(i.investment_date || i.start_date || i.created_at)}</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
              <span style="font-size:0.72rem;color:${hasInstr ? 'var(--green)' : 'var(--text-muted)'}">
                <i class="fa-solid fa-${hasInstr ? 'circle-check' : 'circle-exclamation'}"></i>
                ${payoutOnly ? 'Paid out' : hasInstr ? _maturityInstructionLabel(i.maturity_instruction) : 'Not set'}
              </span>
              <button class="btn btn--ghost btn--sm" style="font-size:0.72rem;padding:3px 8px" onclick='openMaturityModal(${JSON.stringify(i.id)})'>
                ${payoutOnly ? 'View' : hasInstr ? 'Update' : 'Set'}
              </button>
            </div>
          </div>`;
      }).join('') : '';

      return `
      <div class="mc2 mc2--active" data-id="${_esc(inv.id)}">
        <div class="mc2__strip" style="background:${stripColor}"></div>
        <div class="mc2__body">
          <div class="mc2__header">
            <div class="mc2__icon" style="background:${color}1a;color:${color}">
              <i class="fa-solid fa-${icon}"></i>
            </div>
            <div class="mc2__titles">
              <div class="mc2__name">${_esc(inv.pool_name)}</div>
              <div class="mc2__sub">${inv.term_months ? inv.term_months + '-month term' : ''}${productLabel ? ' · ' + _esc(productLabel) : ''}${multiple ? ` · <span style="color:var(--gold)">${group.length} investments</span>` : ''}</div>
            </div>
            <div class="mc2__badge mc2__badge--${urgencyCls}">
              <i class="fa-solid fa-clock"></i>
              ${days === 0 ? 'Today' : days === 1 ? '1 day' : days + ' days'}
            </div>
          </div>

          <div class="mc2__stats">
            <div class="mc2__stat">
              <div class="mc2__stat-val">${Utils.rand(totalAmount)}</div>
              <div class="mc2__stat-lbl">${multiple ? 'Total invested' : 'Invested'}</div>
            </div>
            <div class="mc2__stat">
              <div class="mc2__stat-val mc2__stat-val--gold">${totalReturn ? '+' + Utils.rand(totalReturn) : '—'}</div>
              <div class="mc2__stat-lbl">Return posted</div>
            </div>
            <div class="mc2__stat">
              <div class="mc2__stat-val">${Utils.date(inv.maturity_date)}</div>
              <div class="mc2__stat-lbl">Maturity date</div>
            </div>
          </div>

          <div class="mc2__progress-wrap">
            <div class="mc2__progress-meta">
              <span>${Utils.date(inv.start_date)}</span>
              <span>${progress}% complete</span>
              <span>${Utils.date(inv.maturity_date)}</span>
            </div>
            <div class="mc2__progress-bar">
              <div class="mc2__progress-fill" style="width:${progress}%;background:${stripColor}"></div>
            </div>
          </div>

          <div class="mc2__footer">
            <div class="mc2__instruction ${instrSet ? 'mc2__instruction--set' : 'mc2__instruction--unset'}">
              <i class="fa-solid fa-${instrSet ? 'circle-check' : 'circle-exclamation'}"></i>
              ${instrLabel}
            </div>
            <button class="mc2__cta ${instrSet ? 'mc2__cta--secondary' : 'mc2__cta--primary'}"
                    onclick='${modalCall}'>
              <i class="fa-solid fa-${payoutOnly ? 'circle-info' : instrSet ? 'pen' : 'paper-plane'}"></i>
              ${payoutOnly ? 'View' : instrSet ? 'Update' : 'Set Instruction'}
            </button>
          </div>

          ${multiple ? `
          <div style="border-top:1px solid var(--border);margin-top:8px;padding-top:4px">
            <button class="btn btn--ghost btn--full btn--sm" onclick="toggleInvBreakdown('${uid}')" style="font-size:0.73rem;color:var(--text-muted)">
              <i class="fa-solid fa-list" id="icon-${uid}"></i> Individual instructions (${group.length})
            </button>
            <div id="breakdown-${uid}" style="display:none;padding:0 2px">
              ${indivRows}
            </div>
          </div>` : ''}
        </div>
      </div>`;
    }).join('');
  }

  if (matured.length) {
    // Most recently matured first — for these, latest is what matters.
    const maturedGroups = _groupInvsByPool(matured).sort((a, b) => Utils.byGroupMaturity(a, b));
    if (active.length) {
      html += `<div class="mc2-section-divider">
        <div class="mc2-section-divider__line"></div>
        <div class="mc2-section-divider__label"><i class="fa-solid fa-circle-check"></i> Matured (${maturedGroups.length})</div>
        <div class="mc2-section-divider__line"></div>
      </div>`;
    } else {
      html += `<div class="mc2-section-header">
        <span class="mc2-section-header__icon" style="color:#22c55e"><i class="fa-solid fa-circle-check"></i></span>
        <span class="mc2-section-header__title" style="color:#22c55e">Matured</span>
        <span class="mc2-section-header__count" style="background:rgba(34,197,94,0.1);color:#16a34a">${maturedGroups.length}</span>
      </div>`;
    }

    html += maturedGroups.map(group => {
      const inv         = group[0];
      const totalAmount = group.reduce((s, i) => s + (i.amount || 0), 0);
      // A matured investment with no return recorded has earned nothing on
      // record — quoting its benchmark instead would invent the figure.
      const totalReturn = Utils.earnedReturns(group);
      const total       = totalAmount + totalReturn;
      const color       = _maturityProductColor(inv.product_type);
      const icon        = _maturityProductIcon(inv.product_type);
      // Shared definition — see the note in the active section above.
      const _instrState2 = Utils.maturityInstructionState(group);
      const poolInstr   = _instrState2.instruction;
      const hasMixed    = _instrState2.state === 'mixed';
      /* A payout-only product settles by its own contract — the client has
         nothing to choose, so the card reports it as decided rather than
         showing an "Awaiting instruction" warning it can never clear. */
      const payoutOnly  = Utils.isPayoutOnlyProduct(inv.product_type);
      const instrSet    = payoutOnly || _instrState2.state !== 'none';
      const instrLabel  = payoutOnly ? 'Paid out in full at maturity'
                        : _instrState2.state === 'none' ? 'Awaiting instruction' : _instrState2.label;

      return `
      <div class="mc2 mc2--matured">
        <div class="mc2__strip" style="background:#65ed00"></div>
        <div class="mc2__body">
          <div class="mc2__header">
            <div class="mc2__icon" style="background:${color}1a;color:${color}">
              <i class="fa-solid fa-${icon}"></i>
            </div>
            <div class="mc2__titles">
              <div class="mc2__name">${_esc(inv.pool_name)}</div>
              <div class="mc2__sub">Matured ${Utils.date(inv.maturity_date)}${group.length > 1 ? ` · <span style="color:var(--gold)">${group.length} investments</span>` : ''}</div>
            </div>
            <div class="mc2__badge mc2__badge--done">
              <i class="fa-solid fa-circle-check"></i> Matured
            </div>
          </div>

          <div class="mc2__payout">
            <i class="fa-solid fa-sack-dollar" style="color:#22c55e;font-size:1.1rem"></i>
            <div>
              <div class="mc2__payout-val">${Utils.rand(total)}</div>
              <div class="mc2__payout-lbl">Total payout value</div>
            </div>
          </div>

          <div class="mc2__footer">
            <div class="mc2__instruction ${instrSet ? 'mc2__instruction--set' : 'mc2__instruction--unset'}">
              <i class="fa-solid fa-${instrSet ? 'circle-check' : 'circle-exclamation'}"></i>
              ${instrLabel}
            </div>
          </div>
        </div>
      </div>`;
    }).join('');
  }

  if (!matured.length && !active.length) {
    html = '<div class="empty-state"><i class="fa-solid fa-hourglass"></i><p>No investments to show maturity instructions for.</p></div>';
  }

  container.innerHTML = html;
}

/* The reason a maturity instruction was refused belongs NEXT TO THE FORM, not
   only in a toast. Toasts on this portal were invisible and off-screen until
   today, and even fixed they are the wrong home for a form error: they expire,
   they sit away from the field, and on a phone the client may be scrolled past
   them. The toast still fires — it is how every other action reports — but the
   modal now states it too, and keeps stating it until the client changes
   something. */
function _matShowError(msg) {
  const el = document.getElementById('matError');
  if (el) {
    el.innerHTML = `<i class="fa-solid fa-circle-exclamation" style="margin-right:6px"></i>${_esc(msg)}`;
    el.style.display = 'block';
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  Toast.error(msg);
}

/* The chosen product, or null. Reads the selected OPTION so a disabled
   placeholder resolves to nothing rather than to an empty string that looks
   like a choice. */
function _matSelectedProduct(type) {
  if (type !== 'switch_product' && type !== 'custom_switch') return null;
  const sel = document.getElementById('matSwitchProductType');
  const opt = sel && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
  if (!opt || opt.disabled) return null;
  return (opt.value || '').trim() || null;
}

function _matClearError() {
  const el = document.getElementById('matError');
  if (el) { el.style.display = 'none'; el.innerHTML = ''; }
}

/* A function, not a top-level const. This file is shared by the portal and the
   app and must contain nothing that runs at load — check-portal-split enforces
   that, and it caught this the moment it was written. */
function _matErrorSlot() {
  return `<div id="matError" role="alert" style="display:none;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.4);color:#ef4444;border-radius:10px;padding:11px 13px;font-size:0.85rem;line-height:1.5;font-weight:600;margin-bottom:14px"></div>`;
}

/* An instruction the client cannot complete must not be offerable. When no
   other product has a pool, "Switch Product" led to a select with nothing in it
   but a disabled placeholder — the client picked the instruction, could not pick
   a product, and got an error they could not act on. */
function _switchOptionAttrs(canSwitch) {
  return canSwitch ? '' : ' disabled';
}
function _switchUnavailableNote(canSwitch, reason) {
  if (canSwitch) return '';
  return ` <span style="opacity:.7">(${_esc(reason || 'no other product is open right now')})</span>`;
}

/* ─── What a maturity can actually be switched into ────────────────────

   The destination list was every product that had a pool ROW, which was
   wrong twice over.

   It ignored whether the pool was still open, so a product whose last pool
   closed months ago was offered as somewhere to put money — while the
   option's own note claimed nothing else was open.

   And it ignored the pool's MINIMUM. A client with R2 000 maturing was shown
   a product that will not take less than R10 000. They chose it, the
   instruction saved without complaint, and nothing told them: at maturity
   the money goes wherever the engine can put it, which is not where they
   asked.

   A minimum belongs to the POOL, not the product — CLAUDE.md is explicit,
   and the two figures are set in different places in the console and drift.
   So a product's minimum here is its CHEAPEST OPEN POOL: the cheapest thing
   that can be bought today, which is the same rule eifCardMinimum states for
   the marketplace card.

   Open means what the maturity engine means by it — status 'open' and not
   past its close date. Waitlist pools are left out: the engine will not
   place into one, so offering it would be a promise we cannot keep.

   Canonical product types on both sides, so the alias pair (delivery_bikes /
   delivery_bike) cannot offer a client a switch into what they already hold.

   Sorted by minimum ascending, which makes candidates[0] of a rejected set
   the cheapest thing out of reach — the one figure worth telling somebody. */
function _matSwitchCandidates(fromProductType) {
  const from   = svcCanonProductType(fromProductType);
  const byType = new Map();

  (PORTAL.pools || []).forEach(p => {
    if (!p || !p.product_type) return;
    if (p.status !== 'open' || _poolPastClose(p)) return;
    if (svcCanonProductType(p.product_type) === from) return;
    /* A category-exclusive product is reached through its own tab, on
       purpose. Offering it here would hand it to every client, including one
       switching out of a conventional product. */
    if (_isCategoryExclusive((_mktProducts || []).find(x => x.product_type === p.product_type))) return;

    const raw = parseFloat(p.min_investment);
    const min = Number.isFinite(raw) && raw > 0 ? raw : 0;
    const cur = byType.get(p.product_type);
    if (cur === undefined || min < cur) byType.set(p.product_type, min);
  });

  return [...byType.entries()]
    .map(([productType, min]) => ({
      productType, min,
      label: (Utils.productInfo(productType) || {}).label || productType,
    }))
    .sort((a, b) => a.min - b.min || String(a.label).localeCompare(String(b.label)));
}

/* Split on what this amount can reach. A cent of tolerance, because the
   amount is money arithmetic and a minimum met exactly must not be refused
   by a rounding artefact. */
function _matAffordable(candidates, switchable) {
  const amt = Number.isFinite(switchable) ? switchable : 0;
  return {
    offered: (candidates || []).filter(c => c.min <= amt + 0.005),
    blocked: (candidates || []).filter(c => c.min >  amt + 0.005),
  };
}

/* The amount this instruction actually sends INTO the new product — which is
   what the minimum is a rule about, never the gross payout.

   Switch Product sends the whole payout. Custom Switch sends what is left
   after the client takes their cash, so the list shrinks as they type a
   larger figure. Nothing typed yet means nothing has been taken yet, so the
   whole payout is the honest assumption until they do.

   No fee enters this: both legs of a maturity go through reinvestAmount in
   the engine and are fee-free, which is the reason the switch instructions
   exist at all. */
function _matSwitchableAmount(perInvestmentValue, type, customAmount) {
  const base = Number(perInvestmentValue) || 0;
  if (type !== 'custom_switch') return base;
  const take = Number(customAmount);
  if (!Number.isFinite(take) || take <= 0) return base;
  return Math.max(0, base - take);
}

function _matSwitchOptionsHtml(candidates, switchable, selected) {
  const { offered } = _matAffordable(candidates, switchable);
  if (!offered.length) {
    return `<option value="" disabled>${(candidates || []).length
      ? 'Nothing this amount can be switched into'
      : 'No other product has an open pool'}</option>`;
  }
  return offered.map(c =>
    `<option value="${_esc(c.productType)}"${c.productType === selected ? ' selected' : ''}>` +
    `${_esc(c.label)}${c.min > 0 ? ` — from ${Utils.rand(c.min)}` : ''}</option>`
  ).join('');
}

/* An empty list, or a shorter one than the client expected, must say why.
   A select that silently holds three of six products reads as the platform
   being broken; naming the next minimum up makes it a decision instead. */
function _matSwitchNoteHtml(candidates, switchable, perLabel) {
  if (!(candidates || []).length) return '';
  const { offered, blocked } = _matAffordable(candidates, switchable);
  const suffix = perLabel ? ` ${perLabel}` : '';

  if (!offered.length) {
    const cheapest = blocked[0];
    return `<div style="font-size:0.72rem;color:#f59e0b;margin-top:6px;padding:9px 11px;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.28);border-radius:8px;line-height:1.55">
      <i class="fa-solid fa-circle-exclamation" style="margin-right:5px"></i>
      ${Utils.rand(switchable)}${_esc(suffix)} does not meet the minimum of any other product open today. The smallest is <strong>${Utils.rand(cheapest.min)}</strong> (${_esc(cheapest.label)}). Take less in cash, or choose a payout instead.
    </div>`;
  }
  if (blocked.length) {
    const n = blocked.length;
    return `<div style="font-size:0.72rem;color:var(--text-dim);margin-top:6px;padding:9px 11px;background:rgba(0,150,255,0.07);border:1px solid rgba(0,150,255,0.22);border-radius:8px;line-height:1.55">
      <i class="fa-solid fa-filter" style="margin-right:5px"></i>
      Showing what ${Utils.rand(switchable)}${_esc(suffix)} can be put into. ${n} other product${n === 1 ? '' : 's'} ${n === 1 ? 'is' : 'are'} not listed because ${n === 1 ? 'its' : 'their'} pool minimum is higher — the next starts at <strong>${Utils.rand(blocked[0].min)}</strong>.
    </div>`;
  }
  return '';
}

/* Repaint the destination list in place. Called when the instruction changes
   and on every keystroke in the cash amount, because on Custom Switch the
   amount typed is what decides which products are reachable.

   The selection is kept when it is still reachable and dropped when it is
   not — silently leaving a now-unreachable product selected is how the
   original defect would come back through the back door. */
function _matRepaintSwitchTargets(candidates, perInvestmentValue, perLabel) {
  const sel = document.getElementById('matSwitchProductType');
  if (!sel) return;
  const type       = (document.getElementById('matInstructionType') || {}).value || '';
  const customEl   = document.getElementById('matCustomAmount');
  const switchable = _matSwitchableAmount(perInvestmentValue, type, customEl ? customEl.value : null);
  const wanted     = _matSelectedProduct('switch_product');

  sel.innerHTML = _matSwitchOptionsHtml(candidates, switchable, wanted);
  const note = document.getElementById('matSwitchMinNote');
  if (note) note.innerHTML = _matSwitchNoteHtml(candidates, switchable, perLabel);
}

/* Why an Ethical & Interest-Free holding offers nothing but a payout.

   A greyed-out dropdown with no explanation reads as a fault. The reason is
   the substance of the product, not a limitation of the form: a murabaha sale
   is concluded when the goods are paid for, an ijara when the lease ends, a
   mudarabah when the venture is wound up. There is no continuing contract to
   roll into. Rolling one over would mean entering the client into a NEW
   contract they never signed — which is the opposite of the care that brought
   them to an interest-free product in the first place.

   Named by structure where we know it, so the sentence is about the contract
   the client actually holds rather than a category in the abstract. */
function _payoutOnlyNote(productType) {
  const term = (EIF_STRUCTURES()[productType] || {}).term;
  return `<div style="font-size:0.72rem;color:var(--text-dim);margin-top:6px;padding:9px 11px;background:rgba(0,150,255,0.07);border:1px solid rgba(0,150,255,0.22);border-radius:8px;line-height:1.55">
    <i class="fa-solid fa-scale-balanced" style="color:${EIF_ACCENT()};margin-right:5px"></i>
    ${term ? `Your ${_esc(term)} contract is` : 'Ethical &amp; Interest-Free contracts are'} concluded at the end of the term, so there is nothing to roll over.
    The full capital and return are paid into your wallet. To invest again, choose a new pool from the Ethical &amp; Interest-Free tab.
  </div>`;
}

async function openMaturityModal(investmentId) {
  const inv = PORTAL.investments.find(i => i.id === investmentId);
  if (!inv) return;

  const isDeliveryBike = (inv.product_type || '').includes('delivery_bike');
  /* Ethical & Interest-Free: settled in cash, always. Each pool is its own
     concluded contract, so there is nothing to roll into and a reinvest would
     enter the client into a new one they never agreed to. The server refuses
     anything else; this is the same rule, so the form never offers a choice
     that comes back as an error. */
  const payoutOnly    = Utils.isPayoutOnlyProduct(inv.product_type);
  const isActive      = inv.status === 'active';
  const hasActualRate = !!(inv.actual_return_amount && inv.actual_return_amount > 0);
  const total         = hasActualRate ? inv.amount + inv.actual_return_amount : null;

  // Payout-only products are pinned to payout_all; delivery bikes default to
  // it but may still switch.
  const existing = payoutOnly
    ? 'payout_all'
    : isDeliveryBike
      ? (inv.maturity_instruction === 'reinvest' || !inv.maturity_instruction ? 'payout_all' : inv.maturity_instruction)
      : (inv.maturity_instruction || '');

  /* Where this maturity could go, and what each destination will take.

     _matSwitchCandidates holds the two rules: the pool has to still be open,
     and a category-exclusive product is reached through its own tab rather
     than offered to everybody here.

     This does NOT settle the larger question of whether a client who has
     elected interest-free should be offered conventional products at maturity
     — that picker is still category-blind and needs its own decision.

     The value tested is capital plus the return that has been DECLARED, the
     same figure submitMaturityInstruction caps the custom payout with. One
     definition, so the list of destinations and the cap on the cash cannot
     disagree about what this investment is worth. */
  const candidates  = _matSwitchCandidates(inv.product_type);
  const invValue    = (parseFloat(inv.amount) || 0) + Utils.earnedReturns([inv]);
  /* Switch Product sends the whole value, so if nothing is reachable with THAT
     then nothing is reachable at all and both switch instructions are closed
     off. Custom Switch can still empty the list once an amount is typed; the
     note and the submit guard carry that case. */
  const reachable   = _matAffordable(candidates, invValue);
  const canSwitch   = reachable.offered.length > 0;
  const noSwitchWhy = candidates.length
    ? `${Utils.rand(invValue)} is below every other product’s minimum`
    : 'no other product is open right now';
  const switchProductsHtml = _matSwitchOptionsHtml(candidates, invValue,
    existing === 'switch_product' || existing === 'custom_switch' ? inv.switch_product_type : null);

  const poolNote = `<div style="font-size:0.72rem;color:var(--text-dim);margin-top:4px"><i class="fa-solid fa-info-circle"></i> The first available open pool for this product will be assigned when your investment matures.</div>`;

  document.getElementById('maturityModalBody').innerHTML = `
    ${_matErrorSlot()}
    <div class="info-list mb-16">
      <div class="info-row"><span class="info-row__label">Pool</span><span class="info-row__value">${_esc(inv.pool_name)}</span></div>
      <div class="info-row"><span class="info-row__label">Capital</span><span class="info-row__value">${Utils.rand(inv.amount)}</span></div>
      ${hasActualRate ? `
      <div class="info-row"><span class="info-row__label">Actual Rate (Achieved)</span><span class="info-row__value text-green">${Utils.rand(inv.actual_return_amount)}</span></div>
      <div class="info-row"><span class="info-row__label">Total Payout</span><span class="info-row__value text-gold fw-700">${Utils.rand(total)}</span></div>
      ` : ''}
    </div>

    <div class="form-group">
      <label class="form-label">Instruction Type *</label>
      <select class="form-select" id="matInstructionType"${payoutOnly ? ' disabled' : ''}>
        <option value="payout_all"     ${existing==='payout_all'    ?'selected':''}>Payout All — Receive full capital + returns</option>
        ${payoutOnly ? '' : isDeliveryBike ? `
        <option value="switch_product" ${existing==='switch_product'?'selected':''}${_switchOptionAttrs(canSwitch)}>Switch Product — into a different product${_switchUnavailableNote(canSwitch, noSwitchWhy)}</option>
        ` : `
        <option value="payout_return"  ${existing==='payout_return' ?'selected':''}>Payout Returns Only — keep capital invested</option>
        <option value="reinvest"       ${existing==='reinvest'      ?'selected':''}>Reinvest — roll over into the same product</option>
        <option value="switch_product" ${existing==='switch_product'?'selected':''}${_switchOptionAttrs(canSwitch)}>Switch Product — into a different product${_switchUnavailableNote(canSwitch, noSwitchWhy)}</option>
        <option value="payout_custom"  ${existing==='payout_custom' ?'selected':''}>Custom Payout — take an amount, reinvest the rest</option>
        <option value="custom_switch"  ${existing==='custom_switch' ?'selected':''}${_switchOptionAttrs(canSwitch)}>Custom Switch — take an amount, switch the rest${_switchUnavailableNote(canSwitch, noSwitchWhy)}</option>
        `}
      </select>
      ${payoutOnly ? _payoutOnlyNote(inv.product_type) : ''}
    </div>

    ${(!isDeliveryBike && !payoutOnly) ? `
    <div id="reinvestGroup" style="display:${existing==='reinvest'?'block':'none'}">
      <div style="font-size:0.72rem;color:var(--text-dim);padding:10px 12px;background:rgba(254,194,79,0.06);border-radius:8px;border:1px solid rgba(254,194,79,0.15)">
        <i class="fa-solid fa-rotate" style="color:var(--gold);margin-right:4px"></i>
        Your full payout will be rolled into the next available open pool for <strong>${Utils.productInfo(inv.product_type).label}</strong>. ${poolNote}
      </div>
    </div>
    ` : ''}

    ${payoutOnly ? `<div id="switchProductGroup" style="display:none"></div>` : `
    <div id="switchProductGroup" style="display:${(existing==='switch_product'||existing==='custom_switch')?'block':'none'}">
      <div class="form-group">
        <label class="form-label">Switch to Product *</label>
        <select class="form-select" id="matSwitchProductType">
          ${switchProductsHtml}
        </select>
        <div id="matSwitchMinNote">${_matSwitchNoteHtml(candidates, invValue)}</div>
        ${poolNote}
      </div>
    </div>`}

    ${(!isDeliveryBike && !payoutOnly) ? `
    <div id="customPayoutGroup" style="display:${(existing==='payout_custom'||existing==='custom_switch')?'block':'none'}">
      <div class="form-group">
        <label class="form-label">Amount to Pay Out (R)</label>
        <input type="number" class="form-input" id="matCustomAmount" placeholder="Amount to withdraw" max="${total ?? ''}" value="${inv.custom_payout_amount || ''}" />
        <div style="font-size:0.72rem;color:var(--text-dim);margin-top:4px"><i class="fa-solid fa-info-circle"></i> The remaining balance is reinvested (Custom Payout) or switched to the chosen product (Custom Switch).</div>
      </div>
    </div>
    ` : `<div id="customPayoutGroup" style="display:none"></div>`}

    <div style="font-size:0.72rem;color:var(--text-dim);line-height:1.6;margin-top:8px">
      <i class="fa-solid fa-clock" style="color:var(--gold)"></i>
      ${payoutOnly
        ? `Nothing to submit — this happens automatically on the maturity date.`
        : isActive
          ? `You can update this instruction at any time before maturity. If not submitted, funds will be automatically ${isDeliveryBike ? 'paid out to your wallet' : 'reinvested'}.`
          : `Instruction must be submitted before <strong>5:00 PM on ${Utils.date(inv.maturity_date)}</strong>. If not submitted, funds will be automatically ${isDeliveryBike ? 'paid out to your wallet' : 'reinvested'}.`
      }
    </div>
  `;

  document.getElementById('matInstructionType').addEventListener('change', e => {
    _matClearError();
    const v = e.target.value;
    document.getElementById('switchProductGroup').style.display  = (v === 'switch_product' || v === 'custom_switch') ? 'block' : 'none';
    if (!isDeliveryBike && !payoutOnly) {
      document.getElementById('reinvestGroup').style.display      = v === 'reinvest'       ? 'block' : 'none';
      document.getElementById('customPayoutGroup').style.display  = (v === 'payout_custom' || v === 'custom_switch') ? 'block' : 'none';
    }
    _matRepaintSwitchTargets(candidates, invValue);
  });

  /* On Custom Switch the cash the client takes decides what the remainder can
     buy, so the destinations are re-read as they type rather than left showing
     what the full payout could have reached. */
  const matCustomEl = document.getElementById('matCustomAmount');
  if (matCustomEl) matCustomEl.addEventListener('input', () => _matRepaintSwitchTargets(candidates, invValue));

  const matBtn = document.getElementById('maturityConfirmBtn');
  matBtn.onclick = () => _withBtn(matBtn, () => submitMaturityInstruction(inv));
  Modal.open('maturityModal');
}

async function submitMaturityInstruction(inv) {
  const type              = document.getElementById('matInstructionType').value;
  // Capital plus what has actually been declared. A benchmark must not raise
  // the amount a client may request; the server enforces the real ceiling.
  const total             = (parseFloat(inv.amount) || 0) + Utils.earnedReturns([inv]);
  const needsCustom       = (type === 'payout_custom' || type === 'custom_switch');
  const customAmt         = needsCustom ? parseFloat(document.getElementById('matCustomAmount')?.value || 0) : null;
  /* Read from the SELECTED OPTION, not the select's value. They agree in every
     ordinary case; they differ when the only option is the disabled "no other
     product types" placeholder, and reading the option makes that state
     obvious here rather than sending an empty product the server refuses with
     a message the client cannot act on. */
  const switchProductType = _matSelectedProduct(type);

  _matClearError();
  if (needsCustom && (!customAmt || customAmt <= 0))  { _matShowError('Enter the amount you want paid out.'); return; }
  if (needsCustom && customAmt >= total)              { _matShowError(`The payout amount must be less than ${Utils.rand(total)}, the value of this investment.`); return; }
  if ((type === 'switch_product' || type === 'custom_switch') && !switchProductType) {
    _matShowError('Choose the product to switch into. If the list is empty, nothing open today will take what this maturity would send it — choose a payout, or take less in cash.');
    return;
  }

  /* The list is filtered, so reaching here with an unreachable product means
     the amount moved after the list was painted. Checked against the figure
     actually being switched rather than the gross, because that is what the
     pool minimum is a rule about. */
  if (type === 'switch_product' || type === 'custom_switch') {
    const chosen = _matSwitchCandidates(inv.product_type).find(c => c.productType === switchProductType);
    const going  = _matSwitchableAmount(total, type, customAmt);
    if (!chosen) {
      _matShowError('That product no longer has an open pool. Choose another, or a payout.');
      return;
    }
    if (chosen.min > going + 0.005) {
      _matShowError(`${Utils.rand(going)} would be switched into ${chosen.label}, which will not take less than ${Utils.rand(chosen.min)}. Take less in cash, or choose a different product.`);
      return;
    }
  }

  try {
    // One request, one transaction. The custom amount and switch target used to
    // be a second PATCH sent after this call: between the two the investment
    // read "pay out a custom amount" with no amount, and if the PATCH failed it
    // stayed that way. The endpoint enforces the 17:00 SAST cutoff and now
    // writes the companion fields alongside the instruction.
    await API._fetch('POST', 'investments/' + inv.id + '/instruction', {
      instruction:          type,
      custom_payout_amount: customAmt,
      switch_product_type:  switchProductType,
    });

    Toast.success('Maturity instruction saved successfully!');
    SVC.track('svc_maturity_instruction', { investment_id: inv.id, action: type });
    Modal.close('maturityModal');
    PORTAL.investments = [];
    await loadPortalData();
    loadMaturity();
  } catch (e) {
    console.error('[maturity]', e, { instruction: type, switch_product_type: switchProductType, custom_payout_amount: customAmt });
    _matShowError(e.message || 'Could not save this instruction. Please try again.');
  }
}

async function openPoolMaturityModal(poolId) {
  const poolInvs = PORTAL.investments.filter(i => i.pool_id === poolId && i.status === 'active');
  if (!poolInvs.length) return;
  const first = poolInvs[0];

  const isDeliveryBike = (first.product_type || '').includes('delivery_bike');
  const payoutOnly     = Utils.isPayoutOnlyProduct(first.product_type);
  const totalAmount    = poolInvs.reduce((s, i) => s + (i.amount || 0), 0);

  // Preselects the dropdown. Same semantics as before — an instruction when
  // one choice covers the pool or part of it, blank when they differ.
  let   existing     = Utils.maturityInstructionState(poolInvs).instruction || '';
  if (payoutOnly) existing = 'payout_all';
  else if (isDeliveryBike && (existing === 'reinvest' || !existing)) existing = 'payout_all';

  /* One instruction, many investments — and the cash amount on this form is
     applied PER INVESTMENT, which the form says. So the minimum has to be
     cleared by the SMALLEST holding in the pool, not by their total: a
     destination the big ones can reach and the small one cannot would place
     that one below the pool's own minimum, which is the defect this filter
     exists to stop.

     This modal also never had the category-exclusive rule the per-investment
     one has, so it offered EIF-only products to everybody. Both now come from
     the one helper. */
  const candidates  = _matSwitchCandidates(first.product_type);
  const perValues   = poolInvs.map(i => (parseFloat(i.amount) || 0) + Utils.earnedReturns([i]));
  const smallestInv = perValues.length ? Math.min(...perValues) : 0;
  const reachable   = _matAffordable(candidates, smallestInv);
  const canSwitch   = reachable.offered.length > 0;
  const noSwitchWhy = candidates.length
    ? `the smallest investment here, ${Utils.rand(smallestInv)}, is below every other product’s minimum`
    : 'no other product is open right now';
  const perLabel    = poolInvs.length > 1 ? 'per investment' : '';
  const switchProductsHtml = _matSwitchOptionsHtml(candidates, smallestInv,
    existing === 'switch_product' || existing === 'custom_switch' ? first.switch_product_type : null);
  const poolNote = `<div style="font-size:0.72rem;color:var(--text-dim);margin-top:4px"><i class="fa-solid fa-info-circle"></i> The first available open pool for this product will be assigned when your investment matures.</div>`;

  document.getElementById('maturityModalBody').innerHTML = `
    ${_matErrorSlot()}
    <div class="info-list mb-16">
      <div class="info-row"><span class="info-row__label">Pool</span><span class="info-row__value">${_esc(first.pool_name)}</span></div>
      <div class="info-row"><span class="info-row__label">Investments</span><span class="info-row__value">${poolInvs.length}</span></div>
      <div class="info-row"><span class="info-row__label">Total Capital</span><span class="info-row__value text-gold fw-700">${Utils.rand(totalAmount)}</span></div>
    </div>
    <div style="font-size:0.8rem;color:var(--text-muted);background:rgba(254,194,79,0.08);border:1px solid rgba(254,194,79,0.2);border-radius:8px;padding:10px 12px;margin-bottom:16px">
      <i class="fa-solid fa-layer-group" style="color:var(--gold);margin-right:6px"></i>
      This instruction applies to all ${poolInvs.length} investments in this pool. To set per-investment instructions expand <strong>Individual instructions</strong> on the card.
    </div>
    <div class="form-group">
      <label class="form-label">Instruction Type *</label>
      <select class="form-select" id="matInstructionType"${payoutOnly ? ' disabled' : ''}>
        <option value="payout_all"     ${existing==='payout_all'    ?'selected':''}>Payout All — Receive full capital + returns</option>
        ${payoutOnly ? '' : isDeliveryBike ? `
        <option value="switch_product" ${existing==='switch_product'?'selected':''}${_switchOptionAttrs(canSwitch)}>Switch Product — into a different product${_switchUnavailableNote(canSwitch, noSwitchWhy)}</option>
        ` : `
        <option value="payout_return"  ${existing==='payout_return' ?'selected':''}>Payout Returns Only — keep capital invested</option>
        <option value="reinvest"       ${existing==='reinvest'      ?'selected':''}>Reinvest — roll over into the same product</option>
        <option value="switch_product" ${existing==='switch_product'?'selected':''}${_switchOptionAttrs(canSwitch)}>Switch Product — into a different product${_switchUnavailableNote(canSwitch, noSwitchWhy)}</option>
        <option value="payout_custom"  ${existing==='payout_custom' ?'selected':''}>Custom Payout — take an amount, reinvest the rest</option>
        <option value="custom_switch"  ${existing==='custom_switch' ?'selected':''}${_switchOptionAttrs(canSwitch)}>Custom Switch — take an amount, switch the rest${_switchUnavailableNote(canSwitch, noSwitchWhy)}</option>
        `}
      </select>
      ${payoutOnly ? _payoutOnlyNote(first.product_type) : ''}
    </div>
    ${(!isDeliveryBike && !payoutOnly) ? `
    <div id="reinvestGroup" style="display:${existing==='reinvest'?'block':'none'}">
      <div style="font-size:0.72rem;color:var(--text-dim);padding:10px 12px;background:rgba(254,194,79,0.06);border-radius:8px;border:1px solid rgba(254,194,79,0.15)">
        <i class="fa-solid fa-rotate" style="color:var(--gold);margin-right:4px"></i>
        Your full payout will be rolled into the next available open pool for <strong>${Utils.productInfo(first.product_type).label}</strong>. ${poolNote}
      </div>
    </div>
    ` : ''}
    ${payoutOnly ? `<div id="switchProductGroup" style="display:none"></div>` : `
    <div id="switchProductGroup" style="display:${(existing==='switch_product'||existing==='custom_switch')?'block':'none'}">
      <div class="form-group">
        <label class="form-label">Switch to Product *</label>
        <select class="form-select" id="matSwitchProductType">${switchProductsHtml}</select>
        <div id="matSwitchMinNote">${_matSwitchNoteHtml(candidates, smallestInv, perLabel)}</div>
        ${poolNote}
      </div>
    </div>`}
    ${(!isDeliveryBike && !payoutOnly) ? `
    <div id="customPayoutGroup" style="display:${(existing==='payout_custom'||existing==='custom_switch')?'block':'none'}">
      <div class="form-group">
        <label class="form-label">Amount to Pay Out (R) — applied per investment</label>
        <input type="number" class="form-input" id="matCustomAmount" placeholder="Amount per investment" />
      </div>
    </div>
    ` : `<div id="customPayoutGroup" style="display:none"></div>`}
    <div style="font-size:0.72rem;color:var(--text-dim);line-height:1.6;margin-top:8px">
      <i class="fa-solid fa-clock" style="color:var(--gold)"></i>
      ${payoutOnly
        ? `Nothing to submit — this happens automatically on the maturity date.`
        : `You can update this instruction at any time before maturity. If not submitted, funds will be automatically ${isDeliveryBike ? 'paid out to your wallet' : 'reinvested'}.`}
    </div>
  `;

  document.getElementById('matInstructionType').addEventListener('change', e => {
    _matClearError();
    const v = e.target.value;
    document.getElementById('switchProductGroup').style.display  = (v === 'switch_product' || v === 'custom_switch') ? 'block' : 'none';
    if (!isDeliveryBike && !payoutOnly) {
      document.getElementById('reinvestGroup').style.display      = v === 'reinvest' ? 'block' : 'none';
      document.getElementById('customPayoutGroup').style.display  = (v === 'payout_custom' || v === 'custom_switch') ? 'block' : 'none';
    }
    _matRepaintSwitchTargets(candidates, smallestInv, perLabel);
  });

  const matCustomEl = document.getElementById('matCustomAmount');
  if (matCustomEl) matCustomEl.addEventListener('input', () => _matRepaintSwitchTargets(candidates, smallestInv, perLabel));

  const matBtn = document.getElementById('maturityConfirmBtn');
  matBtn.onclick = () => _withBtn(matBtn, () => submitPoolMaturityInstruction(poolId));
  Modal.open('maturityModal');
}

async function submitPoolMaturityInstruction(poolId) {
  const poolInvs = PORTAL.investments.filter(i => i.pool_id === poolId && i.status === 'active');
  if (!poolInvs.length) return;

  const type              = document.getElementById('matInstructionType').value;
  const needsCustom       = (type === 'payout_custom' || type === 'custom_switch');
  const customAmt         = needsCustom ? parseFloat(document.getElementById('matCustomAmount')?.value || 0) : null;
  const switchProductType = _matSelectedProduct(type);

  _matClearError();
  if (needsCustom && (!customAmt || customAmt <= 0)) { _matShowError('Enter the amount you want paid out.'); return; }
  if ((type === 'switch_product' || type === 'custom_switch') && !switchProductType) {
    _matShowError('Choose the product to switch into. If the list is empty, nothing open today will take what these investments would send it — choose a payout, or take less in cash.');
    return;
  }

  /* Cleared by the SMALLEST holding, because the instruction is applied to
     each investment separately and so is the cash amount. */
  if (type === 'switch_product' || type === 'custom_switch') {
    const chosen   = _matSwitchCandidates(poolInvs[0].product_type).find(c => c.productType === switchProductType);
    const smallest = Math.min(...poolInvs.map(i => (parseFloat(i.amount) || 0) + Utils.earnedReturns([i])));
    const going    = _matSwitchableAmount(smallest, type, customAmt);
    if (!chosen) {
      _matShowError('That product no longer has an open pool. Choose another, or a payout.');
      return;
    }
    if (chosen.min > going + 0.005) {
      _matShowError(`The smallest investment here would send ${Utils.rand(going)} into ${chosen.label}, which will not take less than ${Utils.rand(chosen.min)}. Take less in cash, choose a different product, or set this one on its own under Individual instructions.`);
      return;
    }
  }

  try {
    /* One request, applied to the whole pool inside a single transaction.
       This was Promise.all over the investments with one or two writes each
       and no transaction: a failure partway left some carrying the new
       instruction and the rest on the old one — on the setting that decides
       whether the money pays out or reinvests — reported as one generic error
       with no way to tell which had taken. It also sent one confirmation
       e-mail per investment for a single decision. */
    const r = await API._fetch('POST', 'investments/pool/' + poolId + '/instruction', {
      instruction:          type,
      custom_payout_amount: customAmt,
      switch_product_type:  switchProductType,
    });
    const n = r?.updated ?? poolInvs.length;
    Toast.success(`Maturity instruction applied to ${n} investment${n === 1 ? '' : 's'}!`);
    SVC.track('svc_pool_maturity_instruction', { pool_id: poolId, action: type });
    Modal.close('maturityModal');
    PORTAL.investments = [];
    await loadPortalData();
    loadMaturity();
  } catch (e) {
    console.error('[pool maturity]', e, { instruction: type, switch_product_type: switchProductType, custom_payout_amount: customAmt });
    _matShowError(e.message || 'Could not save this instruction. Please try again.');
  }
}

async function loadSupport() {
  try {
    const res = await API.tickets.list({ limit: 100 });
    // Exclude system-generated tickets (AML checks etc.) from client view
    PORTAL.tickets = (res.data || []).filter(t =>
      t.investor_id === DEMO_INVESTOR_ID && !t.is_system && t.category !== 'aml_review'
    );
    renderMyTickets();
    restoreSupportDraft();
  } catch (e) { Toast.error('Failed to load tickets'); }
}

function handleTicketAttachment(input) {
  const file = input.files[0];
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    Toast.error('File too large — maximum 10 MB');
    input.value = '';
    return;
  }
  _tktAttachFile = file;
  const status = document.getElementById('tktAttachStatus');
  const name   = document.getElementById('tktAttachName');
  if (status && name) { name.textContent = file.name; status.style.display = 'flex'; }
  const reader = new FileReader();
  reader.onload = e => { _tktAttachBase64 = e.target.result; };
  reader.readAsDataURL(file);
  Toast.success(`Attached: ${file.name}`);
}

function removeTicketAttachment() {
  _tktAttachFile   = null;
  _tktAttachBase64 = null;
  const inp = document.getElementById('tktAttachFile');
  if (inp) inp.value = '';
  const status = document.getElementById('tktAttachStatus');
  if (status) status.style.display = 'none';
}

async function submitTicket(btn) {
  const subject = document.getElementById('tktSubject').value.trim();
  const message = document.getElementById('tktMessage').value.trim();
  if (!subject || !message) { Toast.error('Subject and message are required'); return; }
  if (message.length > 1200) { Toast.error('Please keep your message under 1,200 characters'); return; }

  let attachmentInfo = '';
  if (_tktAttachFile) {
    attachmentInfo = `\n\n📎 Attachment: ${_tktAttachFile.name} (${(_tktAttachFile.size/1024).toFixed(1)} KB)`;
  }

  await _withBtn(btn, async () => {
    try {
      await API.tickets.create({
        id:             Utils.genId('TKT'),
        investor_id:    PORTAL.investor?.id,
        investor_name:  `${PORTAL.investor?.first_name || ''} ${PORTAL.investor?.last_name || ''}`.trim(),
        investor_email: PORTAL.investor?.email || '',
        subject,
        category:       document.getElementById('tktCategory').value,
        priority:       document.getElementById('tktPriority').value,
        message:        message + attachmentInfo,
        proof_attached: !!_tktAttachFile,
        proof_filename: _tktAttachFile ? _tktAttachFile.name : '',
        file_url:       _tktAttachBase64 || null,
        status:         'open',
      });
      Toast.success('Support ticket submitted. We\'ll respond within 1 business day.');
      document.getElementById('tktSubject').value = '';
      document.getElementById('tktMessage').value = '';
      document.getElementById('tktCategory').value = 'investment_query';
      document.getElementById('tktPriority').value = 'medium';
      removeTicketAttachment();
      clearSupportDraft();
      await loadSupport();
    } catch (e) { Toast.error('Failed to submit ticket'); }
  });
}

/* ─── FAQ ─── */
function toggleQuickFaq(btn) {
  const item = btn.closest('.faq-quick-item');
  const wasOpen = item.classList.contains('open');
  document.querySelectorAll('.faq-quick-item.open').forEach(i => i.classList.remove('open'));
  if (!wasOpen) item.classList.add('open');
}

function initStatementView() {
  // Set wide default date range: 2020-01-01 → today to catch all seeded data
  const today = new Date();
  const toDate   = today.toISOString().split('T')[0];
  const fromDate = '2020-01-01';
  const fromEl = document.getElementById('stmtFrom');
  const toEl   = document.getElementById('stmtTo');
  if (fromEl && !fromEl.value) fromEl.value = fromDate;
  if (toEl && !toEl.value)     toEl.value   = toDate;
  /* The certificate's year list is built here rather than written into the
     markup, which is how it came to be missing the year that ended seven
     months ago. */
  svcFillTaxYearSelect(null, today, PORTAL.investor && PORTAL.investor.date_joined);
  bindStatementAssist();
  updateStmtQuickStats();
  renderStatementAssistCard({ trigger: 'init' });
}

function updateStmtQuickStats() {
  const previewEl = document.getElementById('stmtQuickStats');
  if (!previewEl) return;
  // Use ALL portal data (ignore date filter for summary)
  const investments  = PORTAL.investments  || [];
  const transactions = PORTAL.transactions || [];
  const investor     = PORTAL.investor     || {};
  const totalInvested = investments.filter(i => !i.is_reinvestment).reduce((s, i) => s + (Number(i.amount) || 0), 0);
  // Earned, not projected — a target return must never move portfolio value.
  const totalReturns  = Utils.earnedReturns(investments);
  const walletBal     = Number(investor.wallet_balance) || 0;
  const totalValue    = Utils.portfolioValue(investments, walletBal);

  if (investments.length === 0 && transactions.length === 0) {
    previewEl.innerHTML = `<div style="text-align:center;padding:20px;color:var(--text-muted)">
      <i class="fa-solid fa-file-invoice" style="font-size:2rem;margin-bottom:8px;display:block;opacity:0.4"></i>
      <span style="font-size:0.8rem">Portfolio data loading…</span>
    </div>`;
    return;
  }

  previewEl.innerHTML = `<div style="display:flex;flex-direction:column;gap:0">
    ${qsr('Investor', `${_esc(investor.first_name||'Thabo')} ${_esc(investor.last_name||'Khumalo')}`)}
    ${qsr('Investor ID', investor.id||'INV-002')}
    ${qsr('Total Investments', investments.length)}
    ${qsr('Total Transactions', transactions.length)}
    ${qsr('Capital Deployed', Utils.rand(totalInvested, 2))}
    ${qsr('Returns Earned', Utils.rand(totalReturns, 2))}
    ${qsr('Portfolio Value', Utils.rand(totalValue, 2))}
  </div>`;
}

function qsr(label, val) {
  return `<div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid rgba(0,0,0,0.06);font-size:0.78rem">
    <span style="color:#6b7280;font-weight:500">${label}</span>
    <span style="font-weight:700;color:#1a1a1a">${val}</span>
  </div>`;
}

async function generateStatement() {
  // Guard: PORTAL.investor must be populated (set in loadPortalData)
  if (!PORTAL.investor) {
    Toast.error('Portfolio data is still loading — please wait a moment and try again.');
    return;
  }

  /* Fetched once per session. The dashboard's 200-row page is enough for the
     dashboard; a statement needs all of it. */
  if (!PORTAL._fullHistory) {
    const btn = document.getElementById('stmtGenerateBtn');
    const label = btn ? btn.innerHTML : null;
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Loading your history…'; }
    PORTAL._fullHistory = await loadFullTransactionHistory();
    if (btn) { btn.disabled = false; if (label) btn.innerHTML = label; }
  }
  const _hist = PORTAL._fullHistory;

  const fromEl = document.getElementById('stmtFrom');
  const toEl   = document.getElementById('stmtTo');
  const fromVal = fromEl ? fromEl.value : '2020-01-01';
  const toVal   = toEl   ? toEl.value   : new Date().toISOString().split('T')[0];

  const from = new Date(fromVal + 'T00:00:00');
  const to   = new Date(toVal   + 'T23:59:59');
  // Safety: if dates are invalid, use wide range
  if (isNaN(from.getTime())) from.setFullYear(2020, 0, 1);
  if (isNaN(to.getTime()))   to.setTime(Date.now());

  const incPortfolio    = !!(document.getElementById('stmtIncPortfolio')?.checked);
  const incInvestments  = !!(document.getElementById('stmtIncInvestments')?.checked);
  const incTransactions = !!(document.getElementById('stmtIncTransactions')?.checked);
  const incPerformance  = !!(document.getElementById('stmtIncPerformance')?.checked);

  // Always include at least portfolio summary if nothing checked
  const anyChecked = incPortfolio || incInvestments || incTransactions || incPerformance;
  const effectivePortfolio    = anyChecked ? incPortfolio    : true;
  const effectiveInvestments  = anyChecked ? incInvestments  : true;
  const effectiveTransactions = anyChecked ? incTransactions : true;
  const effectivePerformance  = anyChecked ? incPerformance  : true;

  const investor       = PORTAL.investor || {};
  const allInvestments = PORTAL.investments || [];
  const allTxns        = (_hist && _hist.transactions && _hist.transactions.length)
                          ? _hist.transactions : (PORTAL.transactions || []);

  /* All the arithmetic in one place, shared with the mobile app. The balances
     only reconcile if every transaction is present, so whether the portal
     managed to load the full history is passed in and printed on the document
     when it did not. */
  const F = computeStatementFigures({
    investor, transactions: allTxns, investments: allInvestments,
    from, to, complete: !!(_hist && _hist.complete),
  });

  const transactions  = F.transactions;
  const investments   = F.investments;
  const walletBal     = F.walletNow;
  const totalValue    = F.portfolioValueToday;
  const totalDeposits = F.deposits;
  const totalReturns  = F.returns;
  const activeInv     = F.activeInvCount;
  const totalCapital  = F.capitalInPeriod;
  const activeInvAmt  = F.activeInvAmt;

  // Build preview quick stats
  const previewEl = document.getElementById('stmtQuickStats');
  if (previewEl) {
    previewEl.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px">
        ${quickStatRow('Period', `${fmtDate(from)} — ${fmtDate(to)}`)}
        ${quickStatRow('Investments in Period', investments.length)}
        ${quickStatRow('Transactions in Period', transactions.length)}
        ${quickStatRow('Capital Placed in Period', Utils.rand(totalCapital))}
        ${quickStatRow('Returns in Period', Utils.rand(totalReturns))}
        ${quickStatRow('Closing Balance', Utils.rand(F.closing))}
        ${quickStatRow('Portfolio Value (today)', Utils.rand(totalValue))}
      </div>
    `;
  }

  // Build full statement document
  const doc = document.getElementById('statementDocument');
  if (!doc) return;

  const stmtNo = statementNumber(investor.id, from, to);
  const generatedAt = new Date().toLocaleString('en-ZA', {dateStyle:'long', timeStyle:'short'});

  /* THE SAME DOCUMENT THE CONSOLE PRODUCES.
   *
   * The portal used to assemble its own statement from whatever the browser
   * had cached, with its own idea of which transaction types move cash. Two
   * implementations of one document is two answers to "what is my balance",
   * and a client can hold both. It now asks the server for the same payload
   * the console reads and renders it with the same builder — see
   * js/investor-documents.js and server/services/accountStatement.js.
   *
   * It goes in an IFRAME. The document is a complete HTML page whose stylesheet
   * targets bare `table`, `th`, `td` and `body`; dropped into a div those rules
   * would escape and restyle the portal around it. */
  let stmtData;
  try {
    stmtData = await API._fetch('GET',
      `statements/account-statement?from=${encodeURIComponent(fromVal)}&to=${encodeURIComponent(toVal)}`);
  } catch (err) {
    doc.innerHTML = `<div style="padding:24px;text-align:center;color:#b91c1c;font-size:0.85rem">
      Could not generate your statement: ${_esc(err.message || 'error')}<br>
      <button class="btn btn--secondary btn--sm" style="margin-top:10px" onclick="generateStatement()">Try again</button>
    </div>`;
    return;
  }
  PORTAL._lastStatement = stmtData;

  /* Scaled to fit rather than squeezed. The statement is an A4 LANDSCAPE
     document that lays out at 1100px and does not reflow — on a phone the
     unscaled frame showed a sliver of the page with the right-hand column off
     the edge. What downloads is unaffected: still A4, still full size. */
  /* THE TICK BOXES REACH THE DOCUMENT. They were read above, turned into
     effective* flags, and then this call built the whole statement from
     the payload alone — so a client could clear three of the four, watch
     the card tell them "Included sections: Portfolio", and get back every
     section as before. Three of the flags were computed and never read by
     anything; the fourth only chose a word in a summary line. */
  const stmtSections = {
    portfolio:    effectivePortfolio,
    investments:  effectiveInvestments,
    transactions: effectiveTransactions,
    performance:  effectivePerformance,
  };
  /* Kept for the save/print path, which renders the same payload again and
     must not quietly hand back sections the client left out. */
  PORTAL._lastStatementSections = stmtSections;
  SVCDocs.mountScaled(doc, SVCDocs.accountStatementHTML(stmtData, { sections: stmtSections }),
                      SVCDocs.STATEMENT_WIDTH);
  const generatedSummary = `${transactions.length} transaction${transactions.length === 1 ? '' : 's'} in range · ${effectivePerformance ? 'performance included' : 'summary only'}`;
  renderStatementAssistCard({
    generatedAt: new Date().toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' }),
    summary: generatedSummary,
    txCount: transactions.length,
    preset: 'custom'
  });
  document.getElementById('statementPreview').style.display = 'block';
  document.getElementById('statementPreview').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function quickStatRow(label, val) {
  return `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(0,0,0,0.06);font-size:0.78rem">
    <span style="color:#6b7280;font-weight:500">${label}</span>
    <span style="font-weight:700;color:#1a1a1a">${val}</span>
  </div>`;
}

function fmtDate(d) {
  if (!d) return '—';
  const dt = typeof d === 'number' ? new Date(d) : new Date(d);
  if (isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString('en-ZA', { day:'2-digit', month:'short', year:'numeric' });
}

function fmtNum(n) {
  const val = Number(n) || 0;
  return 'R\u00A0' + val.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202F');
}

function stmtKPIBox(label, value, color) {
  return `<div style="background:linear-gradient(135deg,${color}08,${color}12);border:1px solid ${color}22;border-radius:10px;padding:16px;text-align:center">
    <div style="font-size:9px;text-transform:uppercase;letter-spacing:0.08em;color:#9ca3af;font-weight:700;margin-bottom:6px">${label}</div>
    <div style="font-size:15px;font-weight:900;color:${color};letter-spacing:-0.02em">${value}</div>
  </div>`;
}

function stmtMiniBox(label, value, color) {
  return `<div style="background:#F7F8FA;border:1px solid rgba(0,0,0,0.06);border-radius:8px;padding:12px">
    <div style="font-size:9px;text-transform:uppercase;letter-spacing:0.08em;color:#9ca3af;font-weight:700;margin-bottom:4px">${label}</div>
    <div style="font-size:13px;font-weight:800;color:${color}">${value}</div>
  </div>`;
}

function stmtInfoRow(label, val) {
  return `<div style="display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-bottom:1px solid rgba(0,0,0,0.05);font-size:10px">
    <span style="color:#9ca3af;font-weight:600">${label}</span>
    <span style="font-weight:700;color:#1a1a1a">${val}</span>
  </div>`;
}

function getProductInfo(type) {
  // Colours align with each product's assigned colour (see Utils.productColor).
  const base  = (window.Utils && Utils.productInfo) ? Utils.productInfo(type) : { label: '' };
  const color = (window.Utils && Utils.productColor) ? Utils.productColor(type) : (base.color || '#6b7280');
  const label = base.label || (type ? type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Investment');
  return { label, color, bg: color + '1f' };   // 8-digit hex → light tint of the product colour
}

/* ── Sub-account deposit ─────────────────────── */
function openSaDeposit(saId) {
  /* NOT FOR A STOKVEL. Topping a group wallet up directly credits it with
     nothing recording whose money it was, and stokvelShares.reconcile then
     shares the increase across every member pro-rata — right for interest
     and for a maturity, wrong for a member's own money, which would mostly
     end up belonging to everybody else. A member pays in from their own
     wallet instead, which keeps the attribution.

     Guarded here as well as on the buttons, because the buttons are not the
     only way somebody arrives at this function. */
  const sa = (PORTAL.subAccounts || []).find(a => a.id === saId);
  if (sa && sa.account_type === 'stokvel') return payIntoStokvel(saId);
  Modal.close('saDetailModal');
  openTopUpModal(null, saId);
}

/* Money into the pot, from the member's own wallet. Deliberately not a
   deposit screen: the money has to come through a wallet that already knows
   whose it is. */
async function payIntoStokvel(groupId) {
  /* From inside the workspace this is a form; from a sub-account card
     there is no workspace body to render into yet, so switching in first
     is both simpler and where the member wants to end up anyway. */
  if (!document.getElementById('svWsBody')) { await openStokvelHub(groupId); }
  _svFormShell(groupId, {
    icon: 'fa-wallet',
    title: 'Pay into the pot',
    intro: 'It comes out of your own SV Capital wallet and is recorded as yours. '
         + 'Anything you owe the group is settled oldest first.',
    fields: _svField('svPayAmount', 'How much', 'number',
      'You need the money in your own wallet first \u2014 top it up the normal way if you do not.',
      'min="0" step="0.01" inputmode="decimal"'),
    submit: `submitStokvelPayIn('${_esc(groupId)}')`,
    submitIcon: 'fa-wallet',
    submitLabel: 'Pay it in',
  });
}

async function submitStokvelPayIn(groupId) {
  const amount = parseFloat(_svVal('svPayAmount'));
  if (!(amount > 0)) return _svFormError('Enter an amount.');
  try {
    const res = await API._fetch('POST', `stokvels/${groupId}/pay-in`, { amount });
    const d = (res && res.data) || {};
    _svToast(Number(d.settled) > 0
      ? `Paid in ${Utils.rand(d.paid)} \u2014 ${Utils.rand(d.settled)} of it went to what you owed.`
      : `Paid in ${Utils.rand(d.paid)}.`, 'success');
  } catch (err) {
    return _svFormError(err.message || 'Could not pay that in.');
  }
  await Promise.all([loadSubAccounts(), loadStokvels()]);
  renderSubAccountsView();
  await _svRenderHub(groupId, 'contributions');
}

/* ─── Referral ─── */
/* The small button beside the displayed link. It copies the same thing the
   big one does — the whole invite — because a bare URL pasted into a chat
   arrives as a preview card with no sentence and no code to type in. The link
   stays on screen next to it for anyone who wants to read it. */
async function copyReferralLink() {
  const code = PORTAL.investor?.referral_code || '';
  if (!code) { Toast.error('Your referral code has not been issued yet.'); return; }
  const copied = await svcCopyToClipboard(svcReferralMessage(code, svcReferralLink(code)));
  if (copied) Toast.success('Invite copied — paste it into any chat.');
  else Toast.error('Copy failed');
  SVC.track('svc_referral_link_copied', { referral_code: code });
}

function _getLevelForXP(xp) {
  let level = XP_LEVELS[0];
  for (const l of XP_LEVELS) {
    if (xp >= l.min) level = l;
    else break;
  }
  return level;
}

function _getNextLevel(xp) {
  return XP_LEVELS.find(l => l.min > xp) || null;
}

/* ─── Fetch quest data from server ─────────────────────── */
async function loadQuestData() {
  try {
    const token = Auth.getToken();
    if (!token) return;
    const res  = await fetch((window.__SVC_API_BASE__ || '/api/') + 'quests/my', {
      headers: { 'Authorization': `Bearer ${token}` },
      credentials: 'include',
    });
    if (!res.ok) return;
    const data = await res.json();
    PORTAL.quests = data;

    // Auto-detect and claim milestone quests silently
    await _autoClaimMilestones();

    renderXPWidget();
    _updateXPNavBadge();

    // Update the pov-rewards stat tile — renderOverview() runs before this
    // resolves so the tile would otherwise stay at "Seed · 0 XP" indefinitely
    const _rewEl = document.getElementById('pov-rewards');
    if (_rewEl) {
      const _xp = PORTAL.quests?.xp || 0;
      const _lvl = _getLevelForXP(_xp);
      const _refTotal = (PORTAL.transactions || [])
        .filter(t => t.type === 'referral_bonus' && t.status !== 'rejected')
        .reduce((s, t) => s + Math.abs(parseFloat(t.amount) || 0), 0);
      if (_refTotal > 0) {
        _animateNum(_rewEl, _refTotal, 'R ', '', 600);
      } else {
        _rewEl.textContent = `${_lvl.label} · ${_xp.toLocaleString('en-ZA')} XP`;
      }
    }
  } catch (e) {
    console.warn('[Quests] loadQuestData failed:', e.message);
  }
}

/* ─── Check milestone conditions and auto-claim if met ─── */
/* One definition of what each milestone requires.

   These badges are lifetime achievements — "R50,000 Invested", "Join the R50k
   club" — not statements about a current balance, so they count every
   investment the client has ever made, excluding only cancelled ones. An
   investor whose money has matured and cycled keeps what they earned.
   investors.total_invested is itself cumulative (only ever incremented, never
   reduced at maturity); the ledger sum is a fallback for investors migrated in
   without one.

   This map used to be written out three times. That is how set_maturity came
   to be hardcoded false in one copy and missing from the other two, and
   first_referral with it — so neither badge could ever unlock, however many
   instructions were set or friends referred. */
function _milestoneConditions() {
  const inv     = PORTAL.investor     || {};
  const invests = PORTAL.investments   || [];
  const txns    = PORTAL.transactions  || [];
  const quests  = PORTAL.quests        || {};

  const lifetime = invests.filter(i => i.status !== 'cancelled');
  const stored   = parseFloat(inv.total_invested) || 0;
  const ledger   = lifetime.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
  const totalInvested = Math.max(stored, ledger);

  const productTypes = new Set(lifetime.map(i => i.product_type).filter(Boolean));

  return {
    first_topup:      txns.some(t => t.type === 'deposit'),
    first_investment: lifetime.length > 0,
    diversify:        productTypes.size >= 2,
    milestone_10k:    totalInvested >= 10000,
    milestone_50k:    totalInvested >= 50000,
    milestone_100k:   totalInvested >= 100000,
    // Met as soon as any investment carries an instruction.
    set_maturity:     lifetime.some(i => i.maturity_instruction),
    /* The portal only ever loads its own investor, so it cannot see who signed
       up under this referral code. The count arrives with the quests. */
    first_referral:   (quests.referralCount || 0) > 0,
  };
}

async function _autoClaimMilestones() {
  if (!PORTAL.quests || !PORTAL.investor) return;
  const completed = new Set(PORTAL.quests.completedIds || []);
  const milestoneConditions = _milestoneConditions();

  for (const [questId, met] of Object.entries(milestoneConditions)) {
    if (met && !completed.has(questId)) {
      try {
        const result = await _postQuestComplete(questId, {});
        if (result && !result.error) {
          completed.add(questId);
          PORTAL.quests.completedIds = [...completed];
          PORTAL.quests.xp   = result.newXP;
          PORTAL.quests.xpToNext = result.xpToNext;
          if (result.leveledUp) _showLevelUpModal(result);
        }
      } catch (_) {}
    }
  }
}

/* ─── POST to complete a quest ──────────────────────────── */
async function _postQuestComplete(questId, data) {
  const token = Auth.getToken();
  if (!token) return null;
  const res = await fetch((window.__SVC_API_BASE__ || '/api/') + 'quests/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    credentials: 'include',
    body: JSON.stringify({ questId, data }),
  });
  return res.json();
}

/* ─── XP bar widget in overview ─────────────────────────── */
function renderXPWidget() {
  const q = PORTAL.quests;
  if (!q) return;

  const xp    = q.xp || 0;
  const lvl   = _getLevelForXP(xp);
  const next  = _getNextLevel(xp);
  const pct   = next ? Math.round(((xp - lvl.min) / (next.min - lvl.min)) * 100) : 100;

  const wrap = document.getElementById('xpProgressWrap');
  if (wrap) wrap.style.display = 'flex';

  const pill = document.getElementById('xpLevelPill');
  if (pill) {
    pill.innerHTML = `<i class="fa-solid ${lvl.icon}"></i> ${lvl.label}`;
    pill.style.background = lvl.color;
  }

  const fill = document.getElementById('xpProgressFill');
  if (fill) fill.style.width = pct + '%';

  const label = document.getElementById('xpProgressLabel');
  if (label) label.textContent = xp.toLocaleString('en-ZA') + ' XP';

  const nextEl = document.getElementById('xpProgressNext');
  if (nextEl) nextEl.textContent = next ? `+${(next.min - xp).toLocaleString('en-ZA')} to ${next.label}` : 'Max level!';
}

/* ─── Update sidebar XP badge with pending quest count ─── */
function _updateXPNavBadge() {
  const q = PORTAL.quests;
  if (!q) return;

  const completed = new Set(q.completedIds || []);
  const inv       = PORTAL.investor;
  const invests   = PORTAL.investments;
  const txns      = PORTAL.transactions;
  const milestones = _milestoneConditions();

  const readyCount = q.quests.filter(quest => {
    if (completed.has(quest.id)) return false;
    if (quest.category === 'milestone') return milestones[quest.id] === true;
    if (quest.category === 'profile' || quest.category === 'learning') return true;
    return false;
  }).length;

  const badge = document.getElementById('xpNavBadge');
  if (badge) {
    if (readyCount > 0) {
      badge.textContent = readyCount;
      badge.style.display = 'inline-flex';
    } else {
      badge.style.display = 'none';
    }
  }
}

/* Where a quest can be gone and done. A quest with no route here is one
   the client cannot act on directly — reaching R100,000 invested is not a
   button — and those say "Not yet" instead of offering one.

   Functions, not a const map, because portal-core may declare no top-level
   state and check-portal-split refuses one. */
function _questRoutes() {
  const go = v => `navigate('${v}', document.querySelector('[data-view=${v}]'))`;
  return {
    first_referral:   go('referral'),
    first_investment: go('marketplace'),
    diversify:        go('marketplace'),
    first_deposit:    go('wallet'),
  };
}
function _questCta() {
  return {
    first_referral:   'Invite',
    first_investment: 'Invest',
    diversify:        'Invest',
    first_deposit:    'Top up',
  };
}

function renderQuestView() {
  if (!PORTAL.quests) {
    const _catEl = document.getElementById('questCategories');
    if (_catEl && !_catEl.dataset.questLoading) {
      _catEl.dataset.questLoading = '1';
      _catEl.innerHTML = '<div style="text-align:center;padding:40px 16px;color:var(--text-muted)"><i class="fa-solid fa-spinner fa-spin" style="font-size:1.4rem;margin-bottom:10px;display:block"></i>Loading quests…</div>';
    }
    if (!_catEl?.dataset.questLoading || _catEl.dataset.questLoading === '1') {
      if (_catEl) _catEl.dataset.questLoading = '2';
      loadQuestData().then(() => {
        if (_catEl) delete _catEl.dataset.questLoading;
        renderQuestView();
      });
    }
    return;
  }

  const q         = PORTAL.quests;
  const xp        = q.xp || 0;
  const lvl       = _getLevelForXP(xp);
  const next      = _getNextLevel(xp);
  const completed = new Set(q.completedIds || []);

  // ── Hero
  const heroIcon = document.getElementById('questLevelIcon');
  if (heroIcon) { heroIcon.innerHTML = `<i class="fa-solid ${lvl.icon}"></i>`; heroIcon.style.background = lvl.color; }
  const heroName = document.getElementById('questLevelName');
  if (heroName) heroName.textContent = lvl.label;
  const heroXP = document.getElementById('questXpVal');
  if (heroXP) heroXP.textContent = xp.toLocaleString('en-ZA') + ' XP';
  const heroBar = document.getElementById('questXpBar');
  if (heroBar) {
    const pct = next ? Math.round(((xp - lvl.min) / (next.min - lvl.min)) * 100) : 100;
    heroBar.style.width = pct + '%';
    heroBar.style.background = lvl.color;
  }
  const heroTrackLabel = document.getElementById('questXpTrackLabel');
  if (heroTrackLabel) heroTrackLabel.textContent = next ? `${(next.min - xp).toLocaleString('en-ZA')} XP to ${next.label}` : 'Maximum level reached!';

  // ── Quests completed count
  const questsEl = document.getElementById('questRewardsEarned');
  const completedCount = PORTAL.quests?.completedIds?.length || 0;
  if (questsEl) questsEl.textContent = `${completedCount} Quest${completedCount !== 1 ? 's' : ''}`;

  // ── Rewards stats row ────────────────────────────────────────
  const referralBonuses = PORTAL.transactions
    .filter(t => t.type === 'referral_bonus' && t.status !== 'rejected')
    .reduce((s, t) => s + Math.abs(parseFloat(t.amount) || 0), 0);
  const statsRow = document.getElementById('rewardsStatsRow');
  if (statsRow) {
    statsRow.style.display = 'flex';
    const rwXP  = document.getElementById('rwStatXP');
    const rwLvl = document.getElementById('rwStatLevel');
    const rwCash = document.getElementById('rwStatCash');
    const rwRef  = document.getElementById('rwStatRef');
    const rwTot  = document.getElementById('rwStatTotal');
    if (rwXP)   rwXP.textContent   = xp.toLocaleString('en-ZA') + ' XP';
    if (rwLvl)  rwLvl.innerHTML    = `<i class="fa-solid ${lvl.icon}" style="margin-right:4px"></i>${lvl.label}`;
    if (rwCash) rwCash.textContent = completedCount;
    if (rwRef)  rwRef.textContent  = `${Utils.rand(referralBonuses)}`;
    if (rwTot)  rwTot.textContent  = `${XP_LEVELS.filter(l => l.min > 0 && xp >= l.min).length} / ${XP_LEVELS.length - 1}`;
  }

  // ── Level track
  const trackEl = document.getElementById('levelTrack');
  if (trackEl) {
    trackEl.innerHTML = XP_LEVELS.map(l => {
      const isDone    = xp >= l.min;
      const isCurrent = lvl.id === l.id;
      return `
        <div class="level-step ${isDone ? 'done' : ''} ${isCurrent ? 'current' : ''}">
          <div class="level-step__icon" style="${isCurrent ? `background:${l.color};color:#fff;box-shadow:0 4px 14px ${l.color}55` : isDone ? `background:${l.color}22;color:${l.color};border:2px solid ${l.color}` : ''}">
            <i class="fa-solid ${l.icon}"></i>
          </div>
          <div class="level-step__name">${l.label}</div>
          ${l.min > 0 ? `<div class="level-step__reward" style="color:${isCurrent||isDone?l.color:'#9ca3af'}">${l.min} XP</div>` : ''}
        </div>`;
    }).join('');
  }

  // ── Quest categories
  const categories = [
    { key: 'profile',   label: 'Profile & Compliance', icon: 'fa-user-check',      desc: 'Help us know you better. Each survey unlocks better investment recommendations.' },
    { key: 'milestone', label: 'Investment Milestones', icon: 'fa-trophy',          desc: 'Earn XP for reaching investment goals. Milestones are auto-detected.' },
    { key: 'learning',  label: 'Learning Modules',      icon: 'fa-graduation-cap',  desc: 'Earn XP for completing educational modules in the Learning Hub.' },
  ];

  const catEl = document.getElementById('questCategories');
  if (!catEl) return;

  const inv       = PORTAL.investor;
  const invests   = PORTAL.investments;
  const txns      = PORTAL.transactions;
  const milestones = _milestoneConditions();

  // ── Helper: build a single quest card HTML
  function _qCard(quest, cat) {
    const isDone  = completed.has(quest.id);
    const isReady = !isDone && (
      cat === 'profile'   ? true :
      cat === 'milestone' ? milestones[quest.id] === true :
      cat === 'learning'  ? true : false
    );
    return `
      <div class="quest-card ${isDone ? 'quest-card--done' : isReady ? 'quest-card--ready' : ''}" id="qcard-${quest.id}">
        <div class="quest-card__icon" style="background:${quest.color}22;color:${quest.color}">
          <i class="fa-solid ${quest.icon}"></i>
        </div>
        <div class="quest-card__body">
          <div class="quest-card__title">${quest.title}</div>
          ${quest.description ? `<div class="quest-card__desc">${quest.description}</div>` : ''}
        </div>
        <div class="quest-card__right">
          <div class="quest-card__xp" style="color:${quest.color}">+${quest.xp} XP</div>
          ${isDone
            ? `<div class="quest-card__done-badge"><i class="fa-solid fa-circle-check"></i> Done</div>`
            : isReady
              ? (cat === 'milestone'
                  ? `<button class="btn quest-claim-btn" style="background:${quest.color}" onclick="claimMilestoneQuest('${quest.id}')">Claim</button>`
                  : cat === 'learning'
                    ? `<button class="btn quest-claim-btn" style="background:${quest.color}" onclick="startLearningQuest('${quest.id}')">Start</button>`
                    : `<button class="btn quest-claim-btn" style="background:${quest.color}" onclick="openSurveyModal('${quest.id}')">Start</button>`)
              /* NOT a padlock. This read "Available" beside a lock icon,
                 which is a contradiction, and it was reported as exactly
                 that: "the Refer & Earn option remains locked under Earn
                 Rewards". Nothing was locked — the quest simply had not
                 been met yet, and the card offered no way to go and meet
                 it, so the only route was finding Refer & Earn in the side
                 menu.

                 A quest you can go and DO now gets the way there. The rest
                 say plainly what is still outstanding. */
              : (_questRoutes()[quest.id]
                  ? `<button class="btn quest-claim-btn" style="background:${quest.color}"
                        onclick="${_questRoutes()[quest.id]}">${_questCta()[quest.id] || 'Go'}</button>`
                  : `<div class="quest-card__locked"><i class="fa-regular fa-circle"></i> Not yet</div>`)
          }
        </div>
      </div>`;
  }

  // ── "What to do next" pending section ─────────────────
  const claimable  = q.quests.filter(quest => quest.category === 'milestone' && !completed.has(quest.id) && milestones[quest.id] === true);
  const quickWins  = q.quests.filter(quest => quest.category === 'profile'   && !completed.has(quest.id));
  const learnReady = q.quests.filter(quest => quest.category === 'learning'  && !completed.has(quest.id));
  const totalPending = claimable.length + quickWins.length + learnReady.length;

  let pendingHtml = '';
  if (totalPending > 0) {
    const pendingXP = [...claimable, ...quickWins, ...learnReady].reduce((s, qst) => s + qst.xp, 0);
    const nextLvlXp = next ? (next.min - xp) : 0;

    let pendingGroups = '';
    if (claimable.length) {
      pendingGroups += `
        <div class="pending-group">
          <div class="pending-group__label"><i class="fa-solid fa-gift" style="color:#22c55e"></i> Ready to claim — milestone reached!</div>
          <div class="quest-cards-grid">${claimable.map(qst => _qCard(qst, 'milestone')).join('')}</div>
        </div>`;
    }
    if (quickWins.length) {
      pendingGroups += `
        <div class="pending-group">
          <div class="pending-group__label"><i class="fa-solid fa-bolt" style="color:#fec24f"></i> Quick wins — complete a short survey</div>
          <div class="quest-cards-grid">${quickWins.map(qst => _qCard(qst, 'profile')).join('')}</div>
        </div>`;
    }
    if (learnReady.length) {
      pendingGroups += `
        <div class="pending-group">
          <div class="pending-group__label"><i class="fa-solid fa-graduation-cap" style="color:#656565"></i> Learning modules — earn XP & knowledge</div>
          <div class="quest-cards-grid">${learnReady.map(qst => _qCard(qst, 'learning')).join('')}</div>
        </div>`;
    }

    pendingHtml = `
      <div class="pending-section mb-28">
        <div class="pending-section__header">
          <div class="pending-section__title-row">
            <div>
              <div class="pending-section__title"><i class="fa-solid fa-list-check"></i> What to do next</div>
              <div class="pending-section__sub">${totalPending} quest${totalPending !== 1 ? 's' : ''} waiting for you · <span style="color:var(--gold)">${pendingXP} XP available</span>${nextLvlXp > 0 ? ` · <span style="color:#22c55e">${nextLvlXp} XP to next level</span>` : ''}</div>
            </div>
          </div>
        </div>
        ${pendingGroups}
      </div>`;
  }

  // ── Full category breakdown ──────────────────────────
  const categoryHtml = categories.map(cat => {
    const catQuests = q.quests.filter(quest => quest.category === cat.key);
    const doneCount = catQuests.filter(quest => completed.has(quest.id)).length;
    const questCards = catQuests.map(quest => _qCard(quest, cat.key)).join('');

    return `
      <div class="quest-category mb-24">
        <div class="quest-category__header">
          <div class="quest-category__icon-wrap" style="background:rgba(254,194,79,0.1)">
            <i class="fa-solid ${cat.icon}" style="color:#fec24f"></i>
          </div>
          <div>
            <div class="quest-category__title">${cat.label}</div>
            <div class="quest-category__sub">${cat.desc}</div>
          </div>
          <div class="quest-category__progress ml-auto">
            <div class="quest-category__count">${doneCount}/${catQuests.length}</div>
            <div class="quest-cat-bar"><div class="quest-cat-bar__fill" style="width:${Math.round((doneCount/catQuests.length)*100)}%"></div></div>
          </div>
        </div>
        <div class="quest-cards-grid">${questCards}</div>
      </div>`;
  }).join('');

  catEl.innerHTML = pendingHtml + categoryHtml;

  // ── Referral rewards history ─────────────────────────────────
  const refSection = document.getElementById('rewardsReferralSection');
  const refList    = document.getElementById('rewardsReferralList');
  const refTxns    = PORTAL.transactions.filter(t => t.type === 'referral_bonus').sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  /* Shown only to somebody who has some. The programme pays XP rather than
     cash now, so referral_bonus rows are history — an empty "Referral Rewards
     History" panel on every account would be a promise of money the
     programme does not make. */
  if (refSection) refSection.style.display = refTxns.length ? '' : 'none';
  if (refList && refTxns.length) {
    refList.innerHTML = refTxns.map(t => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid rgba(0,0,0,0.06)">
        <div>
          <div style="font-size:0.85rem;font-weight:600;color:#1a1a1a">${_esc(t.description || 'Referral bonus')}</div>
          <div style="font-size:0.72rem;color:#6b7280">${Utils.date(t.created_at)}</div>
        </div>
        <div style="font-weight:700;color:#22c55e;white-space:nowrap">${Utils.rand(t.amount)}</div>
      </div>`).join('');
  }

  // Load existing feedback state for the Leave a Review card
  loadMyFeedback();
}

function setFbStar(n) {
  _fbRating = n;
  document.querySelectorAll('.fb-star').forEach(s => {
    s.style.color = parseInt(s.dataset.v) <= n ? '#fec24f' : '#d1d5db';
  });
}

async function loadMyFeedback() {
  try {
    const res = await fetch((window.__SVC_API_BASE__ || '/api/') + 'testimonials/my', {
      headers: { Authorization: 'Bearer ' + (localStorage.getItem('svc_token') || '') },
    });
    const { data } = await res.json();
    if (data) {
      const wrap = document.getElementById('feedbackFormWrap');
      const done = document.getElementById('feedbackSubmitted');
      const statusEl = document.getElementById('feedbackSubmittedStatus');
      if (wrap) wrap.style.display = 'none';
      if (done) done.style.display = '';
      if (statusEl) {
        const msgs = { pending: 'Your review is pending admin approval.', approved: '✓ Your review is live on the homepage!', rejected: 'Your review was not approved. You can resubmit.' };
        statusEl.textContent = msgs[data.status] || '';
        if (data.status === 'rejected') {
          statusEl.innerHTML += ` <button class="btn btn--sm btn--ghost" style="margin-top:8px;display:block" onclick="document.getElementById('feedbackFormWrap').style.display='';document.getElementById('feedbackSubmitted').style.display='none'">Edit & Resubmit</button>`;
          if (wrap) wrap.style.display = '';
          if (done) done.style.display = 'none';
          // Pre-fill
          const bodyEl = document.getElementById('feedbackBody');
          const lblEl = document.getElementById('feedbackProductLabel');
          if (bodyEl) bodyEl.value = data.body || '';
          if (lblEl) lblEl.value = data.product_label || '';
          setFbStar(data.rating || 0);
        }
      }
    }
  } catch (_) {}
}

async function submitFeedback() {
  const btn = document.getElementById('feedbackSubmitBtn');
  const msg = document.getElementById('feedbackMsg');
  const body = document.getElementById('feedbackBody')?.value?.trim();
  const productLabel = document.getElementById('feedbackProductLabel')?.value?.trim();

  if (!_fbRating) { if (msg) { msg.style.display = ''; msg.style.color = '#ef4444'; msg.textContent = 'Please select a star rating.'; } return; }
  if (!body || body.length < 20) { if (msg) { msg.style.display = ''; msg.style.color = '#ef4444'; msg.textContent = 'Please write at least 20 characters.'; } return; }

  if (btn) btn.disabled = true;
  if (msg) msg.style.display = 'none';

  try {
    const res = await fetch((window.__SVC_API_BASE__ || '/api/') + 'testimonials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (localStorage.getItem('svc_token') || '') },
      body: JSON.stringify({ rating: _fbRating, body, product_label: productLabel }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Submission failed');

    const wrap = document.getElementById('feedbackFormWrap');
    const done = document.getElementById('feedbackSubmitted');
    const statusEl = document.getElementById('feedbackSubmittedStatus');
    if (wrap) wrap.style.display = 'none';
    if (done) done.style.display = '';
    if (statusEl) statusEl.textContent = 'Your review is pending admin approval.';

    if (data.xpAwarded > 0) {
      Toast.success(`+${data.xpAwarded} XP earned for your feedback! 🌟`);
      if (PORTAL.quests) {
        PORTAL.quests.xp = (PORTAL.quests.xp || 0) + data.xpAwarded;
        renderXPWidget && renderXPWidget();
        _updateXPNavBadge && _updateXPNavBadge();
      }
    } else {
      Toast.success('Feedback submitted — thank you!');
    }
  } catch (err) {
    if (msg) { msg.style.display = ''; msg.style.color = '#ef4444'; msg.textContent = err.message; }
    if (btn) btn.disabled = false;
  }
}

/* ─── Claim a milestone quest via button ─────────────────── */
async function claimMilestoneQuest(questId) {
  const btn = document.querySelector(`#qcard-${questId} .quest-claim-btn`);
  if (btn) { btn.disabled = true; btn.textContent = '...'; }

  try {
    const result = await _postQuestComplete(questId, {});
    if (result.error) {
      if (result.error.includes('already completed')) {
        Toast.info('Already claimed!');
      } else {
        Toast.error(result.error);
      }
    } else {
      Toast.success(`+${result.xpAwarded} XP earned!`);
      if (PORTAL.quests) {
        PORTAL.quests.xp  = result.newXP;
        PORTAL.quests.xpToNext = result.xpToNext;
        PORTAL.quests.completedIds = [...(PORTAL.quests.completedIds || []), questId];
      }
      if (result.leveledUp) _showLevelUpModal(result);
      renderQuestView();
      renderXPWidget();
      _updateXPNavBadge();
    }
  } catch (e) {
    Toast.error('Failed to claim reward. Try again.');
    if (btn) { btn.disabled = false; btn.textContent = 'Claim'; }
  }
}

/* ─── Survey Modal ───────────────────────────────────────── */
function openSurveyModal(questId) {
  const q = PORTAL.quests?.quests?.find(q => q.id === questId);
  if (!q) return;

  const answers = {};
  const questionsHtml = (q.questions || []).map((ques, i) => {
    if (ques.type === 'choice') {
      return `
        <div class="survey-q" data-qid="${ques.id}">
          <div class="survey-q__label">${i + 1}. ${ques.label}</div>
          <div class="survey-q__options">
            ${ques.options.map((opt, j) => `
              <label class="survey-opt">
                <input type="radio" name="sq_${questId}_${i}" value="${opt}">
                <span>${opt}</span>
              </label>`).join('')}
          </div>
        </div>`;
    }
    // text input
    return `
      <div class="survey-q" data-qid="${ques.id}">
        <div class="survey-q__label">${i + 1}. ${ques.label}</div>
        <input class="form-input" type="text" placeholder="${ques.placeholder || ''}" data-sqid="${questId}-${ques.id}">
      </div>`;
  }).join('');

  document.getElementById('surveyModalContent').innerHTML = `
    <div class="survey-modal-header">
      <div class="survey-modal-icon" style="background:${q.color}22;color:${q.color}">
        <i class="fa-solid ${q.icon}"></i>
      </div>
      <div>
        <div class="survey-modal-title">${q.title}</div>
        <div class="survey-modal-sub">${q.description || ''}</div>
      </div>
      <div class="survey-modal-xp" style="color:${q.color}">+${q.xp} XP</div>
    </div>
    <div class="survey-body">${questionsHtml}</div>
    <div class="survey-footer">
      <button class="btn btn--secondary" onclick="closeSurveyModal()">Cancel</button>
      <button class="btn btn--primary survey-submit-btn" onclick="submitSurvey('${questId}')">
        <i class="fa-solid fa-paper-plane"></i> Submit &amp; Earn XP
      </button>
    </div>`;

  // Use Modal.open so the overlay gets the `.open` class (opacity/pointer-events);
  // setting style.display alone leaves it at opacity:0 / pointer-events:none.
  if (window.Modal && Modal.open) Modal.open('surveyModal');
  else document.getElementById('surveyModal').classList.add('open');
}

function closeSurveyModal() {
  if (window.Modal && Modal.close) Modal.close('surveyModal');
  else document.getElementById('surveyModal').classList.remove('open');
}

async function submitSurvey(questId) {
  const q = PORTAL.quests?.quests?.find(q => q.id === questId);
  if (!q) return;

  const data = {};
  let allAnswered = true;

  (q.questions || []).forEach((ques, i) => {
    if (ques.type === 'choice') {
      const checked = document.querySelector(`input[name="sq_${questId}_${i}"]:checked`);
      if (checked) data[ques.id] = checked.value;
      else allAnswered = false;
    } else {
      const inp = document.querySelector(`input[data-sqid="${questId}-${ques.id}"]`);
      if (inp && inp.value.trim()) data[ques.id] = inp.value.trim();
      else allAnswered = false;
    }
  });

  if (!allAnswered) {
    Toast.error('Please answer all questions before submitting.');
    return;
  }

  const btn = document.querySelector('.survey-submit-btn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Submitting...'; }

  try {
    const result = await _postQuestComplete(questId, data);
    if (result.error) {
      Toast.error(result.error.includes('already') ? 'Already completed!' : result.error);
      closeSurveyModal();
    } else {
      closeSurveyModal();
      Toast.success(`+${result.xpAwarded} XP earned!`);
      if (PORTAL.quests) {
        PORTAL.quests.xp  = result.newXP;
        PORTAL.quests.xpToNext = result.xpToNext;
        PORTAL.quests.completedIds = [...(PORTAL.quests.completedIds || []), questId];
      }
      if (result.leveledUp) _showLevelUpModal(result);
      renderQuestView();
      renderXPWidget();
      _updateXPNavBadge();
    }
  } catch (e) {
    Toast.error('Submission failed. Please try again.');
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Submit & Earn XP'; }
  }
}

/* ─── Level-up Celebration Modal ────────────────────────── */
function _showLevelUpModal(result) {
  const lvl = XP_LEVELS.find(l => l.id === result.newLevel) || XP_LEVELS[0];

  document.getElementById('levelupIcon').innerHTML    = `<i class="fa-solid ${lvl.icon}"></i>`;
  document.getElementById('levelupIcon').style.background = lvl.color;
  document.getElementById('levelupLevel').textContent = lvl.label;
  document.getElementById('levelupXP').textContent    = `${result.newXP.toLocaleString('en-ZA')} XP total`;

  const rewardEl = document.getElementById('levelupReward');
  if (rewardEl) rewardEl.style.display = 'none';

  document.getElementById('levelUpModal').style.display = 'flex';
  _launchConfettiParticles();
}

function closeLevelUpModal() {
  document.getElementById('levelUpModal').style.display = 'none';
}

function _launchConfettiParticles() {
  const container = document.getElementById('levelupConfetti');
  if (!container) return;
  container.innerHTML = '';
  const colors = ['#fec24f', '#22c55e', '#656565', '#fec24f', '#eda5ff'];
  for (let i = 0; i < 40; i++) {
    const p = document.createElement('span');
    p.style.cssText = `
      position:absolute;
      width:${6 + Math.random()*8}px;height:${6 + Math.random()*8}px;
      background:${colors[Math.floor(Math.random()*colors.length)]};
      border-radius:${Math.random()>0.5?'50%':'2px'};
      top:0;left:${Math.random()*100}%;
      animation:confettiFall ${0.8 + Math.random()*1.2}s ease-in ${Math.random()*0.5}s forwards;
      opacity:0;
    `;
    container.appendChild(p);
  }
}

function renderLearnView() {
  const completed = new Set(PORTAL.quests?.completedIds || []);
  const totalInv  = parseFloat(PORTAL.investor?.total_invested) || 0;

  // Auto-select recommended track based on invested amount
  const recommended = [...LEARN_TRACKS].reverse().find(t => totalInv >= t.minInvested) || LEARN_TRACKS[0];
  if (!_learnActiveTrack) _learnActiveTrack = recommended.id;

  // Update header sub label
  const sub = document.getElementById('learnTrackLabel');
  if (sub) sub.textContent = `Recommended for you: ${recommended.label} track`;

  const container = document.getElementById('learnContent');
  if (!container) return;

  // Track tabs
  const tabs = LEARN_TRACKS.map(t => `
    <button class="learn-track-tab ${_learnActiveTrack === t.id ? 'active' : ''}"
            onclick="_setLearnTrack('${t.id}')"
            style="${_learnActiveTrack === t.id ? `border-color:${t.color};color:${t.color}` : ''}">
      <i class="fa-solid ${t.icon}"></i>
      <div>
        <div class="learn-tab-name">${t.label}</div>
        <div class="learn-tab-sub">${t.desc}</div>
      </div>
      ${t.id === recommended.id ? `<span class="learn-tab-recommended">Recommended</span>` : ''}
    </button>`).join('');

  const activeTrack = LEARN_TRACKS.find(t => t.id === _learnActiveTrack) || LEARN_TRACKS[0];
  const modules = LEARN_MODULES.filter(m => m.track === _learnActiveTrack)
    .sort((a, b) => a.order - b.order);

  const moduleCards = modules.map(mod => {
    const isDone = completed.has(mod.id);
    return `
      <div class="learn-module-card ${isDone ? 'learn-module-card--done' : ''}" id="lmod-${mod.id}">
        <div class="learn-module-card__header">
          <div class="learn-module-card__icon" style="background:${mod.color}22;color:${mod.color}">
            <i class="fa-solid ${mod.icon}"></i>
          </div>
          <div class="learn-module-card__meta">
            <div class="learn-module-card__title">${mod.title}</div>
            <div class="learn-module-card__info">
              <span><i class="fa-regular fa-clock"></i> ${mod.readTime} min</span>
              <span style="color:${mod.color}"><i class="fa-solid fa-star"></i> +${mod.xp} XP</span>
            </div>
          </div>
          ${isDone ? `<div class="learn-done-badge"><i class="fa-solid fa-circle-check"></i> Completed</div>` : ''}
          <button class="learn-expand-btn" onclick="_toggleModule('${mod.id}')" aria-label="View module">
            <i class="fa-solid fa-chevron-down" id="lchev-${mod.id}"></i>
          </button>
        </div>
        <div class="learn-module-body" id="lbody-${mod.id}" style="display:none">
          <div class="learn-key-points">
            <div class="learn-key-points__title"><i class="fa-solid fa-list-check"></i> Key Takeaways</div>
            <ul>${mod.keyPoints.map(p => `<li>${p}</li>`).join('')}</ul>
          </div>
          <div class="learn-content-text">${mod.content.split('\n\n').map(p => `<p>${p.trim()}</p>`).join('')}</div>
          <div class="learn-module-footer">
            ${isDone
              ? `<div class="learn-earned-note"><i class="fa-solid fa-circle-check"></i> Completed — +${mod.xp} XP already earned</div>`
              : `<button class="btn btn--primary" id="lquiz-btn-${mod.id}" onclick="_showModuleQuiz('${mod.id}')">
                   <i class="fa-solid fa-circle-question"></i> Take Quiz — Earn ${mod.xp} XP
                 </button>`
            }
          </div>
          <div class="learn-quiz-section" id="lquiz-${mod.id}" style="display:none">
            <div class="learn-quiz-title"><i class="fa-solid fa-circle-question"></i> Knowledge Check — answer all questions correctly to earn XP</div>
            <div id="lquiz-questions-${mod.id}"></div>
            <div id="lquiz-footer-${mod.id}"></div>
          </div>
        </div>
      </div>`;
  }).join('');

  container.innerHTML = `
    <div class="learn-track-tabs">${tabs}</div>
    <div class="learn-modules-list">${moduleCards}</div>`;
}

function _setLearnTrack(trackId) {
  _learnActiveTrack = trackId;
  renderLearnView();
}

function _toggleModule(modId) {
  const body = document.getElementById(`lbody-${modId}`);
  const chev = document.getElementById(`lchev-${modId}`);
  if (!body) return;
  const isOpen = body.style.display !== 'none';
  body.style.display = isOpen ? 'none' : 'block';
  if (chev) chev.style.transform = isOpen ? '' : 'rotate(180deg)';
}

function startLearningQuest(modId) {
  navigate('learn', document.querySelector('[data-view=learn]'));
  const mod = LEARN_MODULES.find(m => m.id === modId);
  if (mod && typeof _setLearnTrack === 'function') _setLearnTrack(mod.track);
  setTimeout(() => {
    const body = document.getElementById(`lbody-${modId}`);
    const card = document.getElementById(`lmod-${modId}`);
    if (body && body.style.display === 'none') _toggleModule(modId);
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 180);
}

function _showModuleQuiz(modId) {
  const mod = LEARN_MODULES.find(m => m.id === modId);
  if (!mod?.quiz?.length) { markModuleComplete(modId); return; }

  const btn = document.getElementById(`lquiz-btn-${modId}`);
  if (btn) btn.style.display = 'none';

  const section = document.getElementById(`lquiz-${modId}`);
  if (section) section.style.display = 'block';

  if (!window._quizState) window._quizState = {};
  window._quizState[modId] = { answers: {}, submitted: false };
  _renderQuizQuestions(modId);
}

function _renderQuizQuestions(modId) {
  const mod = LEARN_MODULES.find(m => m.id === modId);
  if (!mod?.quiz) return;

  const questionsEl = document.getElementById(`lquiz-questions-${modId}`);
  if (questionsEl) {
    questionsEl.innerHTML = mod.quiz.map((q, qi) => `
      <div class="learn-quiz-q">
        <div class="learn-quiz-q__text">${qi + 1}. ${q.q}</div>
        <div class="learn-quiz-opts">
          ${q.options.map((opt, oi) => `
            <button class="learn-quiz-opt" id="lquiz-opt-${modId}-${qi}-${oi}"
                    onclick="_selectQuizOpt('${modId}',${qi},${oi})">
              <span class="learn-quiz-opt__letter">${'ABCD'[oi]}</span>
              <span class="learn-quiz-opt__text">${opt}</span>
            </button>`).join('')}
        </div>
      </div>`).join('');
  }

  const footerEl = document.getElementById(`lquiz-footer-${modId}`);
  if (footerEl) {
    footerEl.innerHTML = `
      <button class="btn btn--primary learn-quiz-submit-btn" onclick="_submitModuleQuiz('${modId}')">
        <i class="fa-solid fa-paper-plane"></i> Submit Answers — Earn ${mod.xp} XP
      </button>`;
  }
}

function _selectQuizOpt(modId, qi, oi) {
  const state = window._quizState?.[modId];
  if (!state || state.submitted) return;
  state.answers[qi] = oi;

  const mod = LEARN_MODULES.find(m => m.id === modId);
  const numOpts = mod?.quiz?.[qi]?.options?.length || 4;
  for (let o = 0; o < numOpts; o++) {
    const el = document.getElementById(`lquiz-opt-${modId}-${qi}-${o}`);
    if (el) el.classList.toggle('learn-quiz-opt--selected', o === oi);
  }
}

async function _submitModuleQuiz(modId) {
  const state = window._quizState?.[modId];
  const mod = LEARN_MODULES.find(m => m.id === modId);
  if (!state || !mod?.quiz) return;

  for (let qi = 0; qi < mod.quiz.length; qi++) {
    if (state.answers[qi] === undefined) {
      Toast.error('Please answer all questions before submitting.');
      return;
    }
  }

  state.submitted = true;
  let allCorrect = true;

  mod.quiz.forEach((q, qi) => {
    const selected = state.answers[qi];
    const correct = q.correct;
    if (selected !== correct) allCorrect = false;
    q.options.forEach((_, oi) => {
      const el = document.getElementById(`lquiz-opt-${modId}-${qi}-${oi}`);
      if (!el) return;
      el.classList.remove('learn-quiz-opt--selected');
      if (oi === correct) el.classList.add('learn-quiz-opt--correct');
      else if (oi === selected) el.classList.add('learn-quiz-opt--wrong');
      el.disabled = true;
    });
  });

  const footerEl = document.getElementById(`lquiz-footer-${modId}`);
  if (allCorrect) {
    if (footerEl) footerEl.innerHTML = `<div class="learn-quiz-success"><i class="fa-solid fa-circle-check"></i> All correct! Awarding ${mod.xp} XP…</div>`;
    await markModuleComplete(modId);
  } else {
    if (footerEl) footerEl.innerHTML = `
      <div class="learn-quiz-fail"><i class="fa-solid fa-circle-xmark"></i> Some answers were incorrect. Review the highlighted answers above, then try again.</div>
      <button class="btn btn--secondary" style="margin-top:10px" onclick="_retryModuleQuiz('${modId}')">
        <i class="fa-solid fa-rotate-right"></i> Try Again
      </button>`;
  }
}

function _retryModuleQuiz(modId) {
  if (!window._quizState?.[modId]) return;
  window._quizState[modId] = { answers: {}, submitted: false };
  _renderQuizQuestions(modId);
}

async function markModuleComplete(modId) {
  const btn = document.querySelector(`#lmod-${modId} .btn--primary`);
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving...'; }

  try {
    const result = await _postQuestComplete(modId, { source: 'learning_hub' });
    if (result.error) {
      if (result.error.includes('already')) {
        Toast.info('Already completed!');
      } else if (/not found/i.test(result.error)) {
        Toast.success('Module complete!');
        if (PORTAL.quests) {
          PORTAL.quests.completedIds = [...(PORTAL.quests.completedIds || []), modId];
        }
        renderLearnView();
      } else {
        Toast.error(result.error);
      }
    } else {
      Toast.success(`Module complete! +${result.xpAwarded} XP`);
      if (PORTAL.quests) {
        PORTAL.quests.xp  = result.newXP;
        PORTAL.quests.xpToNext = result.xpToNext;
        PORTAL.quests.completedIds = [...(PORTAL.quests.completedIds || []), modId];
      }
      if (result.leveledUp) _showLevelUpModal(result);
      renderLearnView();
      renderXPWidget();
      _updateXPNavBadge();
    }
  } catch (e) {
    Toast.error('Could not save completion. Try again.');
    if (btn) { btn.disabled = false; btn.innerHTML = `<i class="fa-solid fa-check"></i> Mark Complete — Earn ${LEARN_MODULES.find(m=>m.id===modId)?.xp||50} XP`; }
  }
}

function renderPoliciesView() {
  const container = document.getElementById('policiesContent');
  if (!container) return;

  container.innerHTML = POLICY_SECTIONS.map(sec => `
    <div class="policy-accordion ${_policyOpenId === sec.id ? 'policy-accordion--open' : ''}" id="pacc-${sec.id}">
      <button class="policy-accordion__header" onclick="_togglePolicy('${sec.id}')">
        <div class="policy-accordion__icon" style="background:${sec.color}22;color:${sec.color}">
          <i class="fa-solid ${sec.icon}"></i>
        </div>
        <span class="policy-accordion__title">${sec.title}</span>
        <i class="fa-solid fa-chevron-down policy-accordion__chev" id="pachev-${sec.id}"
           style="${_policyOpenId === sec.id ? 'transform:rotate(180deg)' : ''}"></i>
      </button>
      <div class="policy-accordion__body" id="pabody-${sec.id}" style="display:${_policyOpenId === sec.id ? 'block' : 'none'}">
        <div class="policy-accordion__content">${sec.staticContent}</div>
      </div>
    </div>`).join('');
}

function _togglePolicy(secId) {
  _policyOpenId = _policyOpenId === secId ? null : secId;
  renderPoliciesView();
}

/* ═══════════════════════════════════════════════════════════════════
   Sharing a referral

   One message, and every button produces the whole of it: the sentence, the
   code, and the link — with the invite card riding along as the link's
   preview.

   The picture does NOT travel as an attached file, and the first version of
   this was wrong about that. navigator.share({ files, text }) looks like it
   sends both; WhatsApp takes the file and throws the text away, on Android
   and on iOS alike, because its share handler ignores the text when a stream
   is present. So the client got a picture with no sentence, no code and no
   link — the one part that actually carries the referral.

   The link's Open Graph card is what puts the image in the conversation
   instead. /register carries og:image, so WhatsApp draws the invite under the
   message on its own, from any device, without the sender having to attach
   anything. Text and picture, which is what was asked for, and the way round
   that keeps the link.

   Copying works the same way for the same reason: it copies the message, not
   the bare URL. A pasted URL on its own produced the card and nothing else —
   no sentence and, worse, no referral code for somebody who prefers to type
   it in.
   ═══════════════════════════════════════════════════════════════════ */

/* A function, not a top-level const: portal-core declares no load-time state
   of its own — it is loaded beside two shells and a const here is a
   redeclaration waiting to happen. */
function svcPublicOrigin() { return 'https://platform.svcapital.co.za'; }

/* Where the referral link should point.

   Not window.location.origin, which is the one thing this must not be inside
   the app: Capacitor serves the bundle from https://localhost on Android and
   capacitor://localhost on iOS, so every referral shared from the app would
   have been https://localhost/register?ref=CODE — a link that opens nothing
   on the recipient's phone. The app's API base is the Railway host rather
   than the public one, so that is no better to hand somebody either.

   A share leaves this device. It gets the public address, always — anywhere
   that is plainly not a browser sitting on the real site. */
function svcShareOrigin(env) {
  const e = env || (typeof window !== 'undefined' ? window : {});
  const loc = e.location && e.location.origin ? String(e.location.origin) : '';
  if (e.__SVC_NATIVE__) return svcPublicOrigin();
  if (!loc) return svcPublicOrigin();
  if (/^(capacitor|ionic|file):/i.test(loc)) return svcPublicOrigin();
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/i.test(loc)) return svcPublicOrigin();
  return loc;
}

function svcReferralLink(code, origin) {
  const base = origin || svcShareOrigin();
  return `${base}/register?ref=${encodeURIComponent(code)}`;
}

function svcReferralMessage(code, link) {
  return `Join SV Capital and start earning inflation-beating returns! Use my referral code ${code}: ${link}`;
}

/* navigator.clipboard is unavailable outside a secure context and in older
   WebViews, where it is undefined rather than failing — so the old path is
   kept as a fallback rather than letting the copy silently do nothing. */
async function svcCopyToClipboard(text, nav, doc) {
  const n = nav || (typeof navigator !== 'undefined' ? navigator : {});
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (n.clipboard && typeof n.clipboard.writeText === 'function') {
    try {
      await n.clipboard.writeText(text);
      /* READ IT BACK where the browser allows. Reported from the app: an
         invite was copied and what arrived in the chat had no referral code
         in it. Every path in here was verified to copy the whole message,
         so whatever happened was between writeText resolving and the paste
         — and a writeText that resolves is the only evidence this had that
         anything landed. Where readText is available, the copy is now
         CHECKED rather than assumed, and a short or empty clipboard falls
         through to the textarea route instead of reporting success.

         readText is unavailable or permission-gated in most WebViews, which
         is not a failure: an unverifiable copy is still a copy, and it is
         treated as one. */
      if (typeof n.clipboard.readText === 'function') {
        try {
          const back = await n.clipboard.readText();
          if (typeof back === 'string' && back !== text) throw new Error('clipboard mismatch');
        } catch (e) {
          if (e && e.message === 'clipboard mismatch') throw e;
          /* Could not read it back — allowed, and not evidence of failure. */
        }
      }
      return true;
    } catch (_) { /* fall through to the textarea route */ }
  }
  if (!d || typeof d.execCommand !== 'function') return false;
  try {
    const ta = d.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    d.body.appendChild(ta);
    ta.select();
    const okay = d.execCommand('copy');
    d.body.removeChild(ta);
    return !!okay;
  } catch (_) { return false; }
}

async function shareReferral(method) {
  const code = PORTAL.investor?.referral_code || '';
  if (!code) { Toast.error('Your referral code has not been issued yet.'); return; }
  const msg = svcReferralMessage(code, svcReferralLink(code));

  if (method === 'whatsapp') {
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
    SVC.track('svc_referral_shared', { referral_code: code, channel: 'whatsapp' });
    return;
  }

  const copied = await svcCopyToClipboard(msg);
  if (copied) {
    Toast.success('Invite copied — paste it into any chat.');
    SVC.track('svc_referral_shared', { referral_code: code, channel: 'copy' });
  } else {
    Toast.error('Copy failed — please copy the link manually');
  }
}

function initDarkMode() {
  document.body.classList.remove('dark-mode');
  localStorage.removeItem('svc_dark_mode');
}

function toggleDarkMode() {}

function _applyDark() { document.body.classList.remove('dark-mode'); }

function _checkAutoStartTour() {
  // Tour disabled on native Android — on-device UX is different enough that
  // the desktop-oriented tour is confusing. Users can still tap the tour
  // button manually if the topbar button is visible.
  if (window.__SVC_NATIVE__) return;
  if (localStorage.getItem('svc_tour_done')) return;
  /* NOT OVER SOMETHING THEY ASKED FOR. A deep link from a notification has
     already opened a group by this point, and a ten-step tour of the
     personal portal thrown over it is the first thing a member sees after
     being told their signature is needed. Not marked done either, so the
     tour still happens the next time they arrive at the dashboard. */
  if (!_svcOnDashboard()) return;
  const inv = PORTAL.investor;
  if (!inv || (!inv.first_name && !inv.last_name && !inv.email)) return;
  // Mark as done BEFORE starting so that closing the browser tab during the
  // tour doesn't restart it on the next visit.
  localStorage.setItem('svc_tour_done', '1');
  requestAnimationFrame(() => setTimeout(startTour, 400));
}

function startTour() {
  _tourActive = true;
  _tourStep = 0;
  // Always scroll back to the top of the page before showing the tour so the
  // welcome banner (not the onboarding wizard) is at the top of the viewport.
  // On Android, WebView can restore a previous scroll position on relaunch,
  // making the top content appear to be a blank gray area.
  const pc = document.querySelector('.page-content');
  if (pc) pc.scrollTop = 0;
  document.getElementById('tourOverlay').style.display = 'block';
  window.addEventListener('scroll', _tourTrack, true);
  window.addEventListener('resize', _tourTrack);
  const pulse = document.querySelector('.tour-btn-pulse');
  if (pulse) pulse.style.display = 'none';
  _renderTourStep(_tourStep);
}

function skipTour() {
  _endTour(false);
}

function nextTourStep() {
  if (_tourStep >= TOUR_STEPS.length - 1) {
    _endTour(true);
  } else {
    _tourStep++;
    _renderTourStep(_tourStep);
  }
}

function prevTourStep() {
  if (_tourStep > 0) {
    _tourStep--;
    _renderTourStep(_tourStep);
  }
}

function _endTour(completed) {
  _tourActive = false;
  window.removeEventListener('scroll', _tourTrack, true);
  window.removeEventListener('resize', _tourTrack);
  document.getElementById('tourOverlay').style.display = 'none';
  /* The tour opens the phone sidebar to point at items that live only there.
     Leaving it open would hand the client a menu they never asked for. */
  closeSidebar();

  localStorage.setItem('svc_tour_done', '1');

  if (completed) {
    const alreadyClaimed = PORTAL.quests?.completedIds?.includes('complete_tour');
    if (alreadyClaimed) {
      Toast.info('Tour complete! XP already claimed — come back any time to revisit.');
    } else {
      _postQuestComplete('complete_tour', { completed: true }).then(result => {
        if (result && !result.error) {
          Toast.success(`Tour complete! +${result.xpAwarded} XP earned`);
          if (PORTAL.quests) {
            PORTAL.quests.xp  = result.newXP;
            PORTAL.quests.completedIds = [...(PORTAL.quests.completedIds || []), 'complete_tour'];
          }
          if (result.leveledUp) _showLevelUpModal(result);
          renderXPWidget();
          _updateXPNavBadge();
        }
      }).catch(() => {});
    }
  }
}

/* Which element a tour step should spotlight.

   Two things make the obvious `querySelector(step.target)` wrong.

   The sidebar folds its less-used items into a "More" group that is
   display:none until it is opened, so a step pointing at one of them
   measured zero and the spotlight silently fell back to a centred tooltip —
   the step described a menu item while highlighting nothing.

   And several data-view selectors match twice: once in the desktop sidebar
   and once in the phone bottom bar. querySelector returns the first in
   document order, which is the sidebar — and on a phone the sidebar is slid
   off-canvas rather than hidden, so it still measures 260x44 and still wins.
   That is why this tests for being ON SCREEN and not merely laid out: the
   same test _positionTour applies before it will draw anything.

   When nothing is on screen, the target may be a menu item that only exists
   in the sidebar — My Investments and everything under More. On a phone
   that means opening the sidebar, which is what a client would have to do
   to reach it anyway. */
function _tourOnScreen(el) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0
      && r.top < window.innerHeight && r.left < window.innerWidth;
}

/* The spotlight follows its target rather than being placed once and hoped
   for. scrollIntoView is smooth, so the position taken straight afterwards is
   a position the element is still moving away from — and the client can
   scroll during the tour too, which used to strand the cut-out somewhere the
   highlighted thing no longer is. Throttled to a frame; the pending flag
   lives on the function so portal-core keeps its no-top-level-state rule. */
function _tourTrack() {
  if (_tourTrack.pending) return;
  _tourTrack.pending = true;
  requestAnimationFrame(() => {
    _tourTrack.pending = false;
    if (!_tourActive) return;
    const step = TOUR_STEPS[_tourStep];
    if (step) _positionTour(step);
  });
}

function _tourEl(step) {
  if (!step || !step.target) return null;

  if (step.reveal === 'navMore') {
    const sec = document.getElementById('navMoreSection');
    if (sec && sec.style.display === 'none') toggleNavMore();
  }

  const all = [...document.querySelectorAll(step.target)];
  let hit = all.find(_tourOnScreen);
  if (hit) return hit;

  const sidebar = document.getElementById('sidebar');
  if (sidebar && all.some(el => sidebar.contains(el)) && !sidebar.classList.contains('open')) {
    toggleSidebar();
    hit = all.find(_tourOnScreen);
  }
  return hit || all[0] || null;
}

function _renderTourStep(idx) {
  const step    = TOUR_STEPS[idx];
  const total   = TOUR_STEPS.length;
  const isFirst = idx === 0;
  const isLast  = idx === total - 1;

  // Update text content
  document.getElementById('tourStepBadge').textContent = `Step ${idx + 1} of ${total}`;
  document.getElementById('tourTitle').textContent      = step.title;
  document.getElementById('tourBody').innerHTML         = step.body;

  // Icon
  const iconEl = document.getElementById('tourIcon');
  if (step.icon) {
    iconEl.innerHTML = `<i class="fa-solid ${step.icon}"></i>`;
    iconEl.style.display = 'flex';
  } else {
    iconEl.style.display = 'none';
  }

  // Dots
  const dotsEl = document.getElementById('tourDots');
  dotsEl.innerHTML = TOUR_STEPS.map((_, i) =>
    `<span class="tour-dot ${i === idx ? 'active' : i < idx ? 'done' : ''}"></span>`
  ).join('');

  // Prev / Next buttons
  document.getElementById('tourPrevBtn').style.display = isFirst ? 'none' : 'flex';
  const nextBtn = document.getElementById('tourNextBtn');
  if (isLast) {
    nextBtn.innerHTML = '<i class="fa-solid fa-check"></i> Done — Earn 100 XP';
    nextBtn.className = 'tour-next-btn tour-next-btn--done';
  } else {
    nextBtn.innerHTML = 'Next <i class="fa-solid fa-arrow-right"></i>';
    nextBtn.className = 'tour-next-btn';
  }

  // Scroll target into view, then wait for layout to settle before positioning.
  // On mobile one rAF is not enough — the scroll hasn't completed yet, so
  // getBoundingClientRect() returns stale positions and the tooltip jumps.
  if (step.target && step.type !== 'center') {
    const el = _tourEl(step);
    if (el) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  }
  // Native mobile needs extra time for scroll to settle
  const scrollDelay = window.__SVC_NATIVE__ ? 350 : 80;
  setTimeout(() => _positionTour(step), scrollDelay);
  /* A step that had to open the More group or slide the sidebar in is being
     measured mid-transition by the pass above. Measure once more when it has
     finished, and only if this is still the step on screen. */
  setTimeout(() => {
    if (_tourActive && _tourStep === idx) _positionTour(step);
  }, scrollDelay + 340);
}

function _positionTour(step) {
  const spotlight = document.getElementById('tourSpotlight');
  const tooltip   = document.getElementById('tourTooltip');

  const isMobile = window.innerWidth < 600 || window.__SVC_NATIVE__;

  const _centerTooltip = () => {
    spotlight.style.cssText = 'display:none';
    tooltip.style.cssText   = `
      display:flex; position:fixed;
      top:50%; left:50%; transform:translate(-50%,-50%);
      z-index:10002; max-width:440px; width:calc(100vw - 32px);`;
  };

  // On mobile always pin tooltip at bottom — avoids all jumping/positioning issues
  const _mobileTooltip = (r) => {
    const pad = 8;
    if (r) {
      spotlight.style.cssText = `
        display:block; position:fixed;
        left:${r.left - pad}px; top:${r.top - pad}px;
        width:${r.width + pad * 2}px; height:${r.height + pad * 2}px;
        border-radius:12px;
        box-shadow: 0 0 0 9999px rgba(0,0,0,0.72);
        z-index:10001; pointer-events:none;`;
    } else {
      spotlight.style.cssText = 'display:none';
    }
    const ttW = Math.min(360, window.innerWidth - 32);
    tooltip.style.cssText = `
      display:flex; position:fixed;
      bottom:90px; left:50%; transform:translateX(-50%);
      width:${ttW}px; max-width:${ttW}px;
      z-index:10002;`;
  };

  if (step.type === 'center' || !step.target) { _centerTooltip(); return; }

  const el = _tourEl(step);
  if (!el) { isMobile ? _mobileTooltip(null) : _centerTooltip(); return; }

  const r  = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // If element is invisible (hidden sidebar on mobile, display:none, zero size), centre tooltip
  const isVisible = r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
  if (!isVisible) { isMobile ? _mobileTooltip(null) : _centerTooltip(); return; }

  // Mobile: pin tooltip at bottom, spotlight on the element — no jumping
  if (isMobile) { _mobileTooltip(r); return; }

  const pad = 8;

  // Desktop spotlight with smooth transition
  spotlight.style.cssText = `
    display:block; position:fixed;
    left:${r.left - pad}px; top:${r.top - pad}px;
    width:${r.width + pad * 2}px; height:${r.height + pad * 2}px;
    border-radius:12px;
    box-shadow: 0 0 0 9999px rgba(0,0,0,0.72);
    z-index:10001; pointer-events:none;
    transition: left 0.3s ease, top 0.3s ease, width 0.3s ease, height 0.3s ease;`;

  // Tooltip positioning
  const ttW    = Math.min(340, vw - 32);
  const ttHEst = 220; // estimated tooltip height
  let left, top, transform = '';

  if (step.position === 'right') {
    left = r.right + 16;
    top  = r.top + r.height / 2;
    transform = 'translateY(-50%)';
    // If tooltip would overflow right edge, flip to left
    if (left + ttW + 8 > vw) { left = r.left - ttW - 16; }
  } else if (step.position === 'bottom') {
    left = r.left + r.width / 2;
    top  = r.bottom + 16;
    transform = 'translateX(-50%)';
    if (top + ttHEst > vh) { top = r.top - 16; transform = 'translateX(-50%) translateY(-100%)'; }
  } else if (step.position === 'top') {
    left = r.left + r.width / 2;
    top  = r.top - 16;
    transform = 'translateX(-50%) translateY(-100%)';
    if (top - ttHEst < 0) { top = r.bottom + 16; transform = 'translateX(-50%)'; }
  } else {
    left = r.left - ttW - 16;
    top  = r.top + r.height / 2;
    transform = 'translateY(-50%)';
  }

  // Clamp horizontally and vertically
  left = Math.max(8, Math.min(left, vw - ttW - 8));
  top  = Math.max(8, Math.min(top,  vh - ttHEst - 8));

  tooltip.style.cssText = `
    display:flex; position:fixed;
    left:${left}px; top:${top}px;
    width:${ttW}px; max-width:${ttW}px;
    transform:${transform};
    z-index:10002;`;
}

async function checkFirstDepositPrompt() {
  const investorId = PORTAL.investor?.id || DEMO_INVESTOR_ID;
  const neverKey   = `svc_deposit_never_${investorId}`;
  const laterKey   = `svc_deposit_later_${investorId}`;

  if (localStorage.getItem(neverKey)) return;  // permanently dismissed

  const snoozeUntil = parseInt(localStorage.getItem(laterKey) || '0');
  if (Date.now() < snoozeUntil) return;   // snoozed

  const hasDeposit = PORTAL.transactions.some(t => t.type === 'deposit');
  if (hasDeposit) return;  // already deposited

  // Populate product pills from products marked display_on_homepage
  try {
    const products = await _getPortalProducts();
    const el = document.getElementById('depositPromptProducts');
    if (el) {
      const visible = products.filter(p => p.display_on_homepage && p.is_active);
      el.innerHTML = visible.map(p =>
        `<span><i class="fa-solid ${p.icon || 'fa-circle'}"></i> ${p.label}</span>`
      ).join('');
    }
  } catch (_) {}

  /* Shown after a short delay so the overview loads first — and ONLY if
     the person is still looking at the overview when it fires. A deep link
     from a notification opens a group inside those 2.5 seconds, and this
     used to land on top of it: a prompt about their own wallet over a
     screen about their group's money.

     Nothing is recorded when it is skipped, so it is shown the next time
     they are on the dashboard rather than silently spent. */
  setTimeout(() => {
    if (!_svcOnDashboard()) return;
    /* Nor on top of another dialog. The request to replace a two-factor key
       can be open by now, and a client shown two dialogs at once reads
       neither. Skipped, not spent: it is shown the next time. */
    if (_svcDialogOpen()) return;
    const m = document.getElementById('depositPromptModal');
    if (m) { m.style.display = 'flex'; m.classList.add('open'); }
  }, 2500);
}

function dismissDepositPrompt(never) {
  const m = document.getElementById('depositPromptModal');
  if (m) { m.style.display = 'none'; m.classList.remove('open'); }
  const investorId = PORTAL.investor?.id || DEMO_INVESTOR_ID;
  if (never) {
    localStorage.setItem(`svc_deposit_never_${investorId}`, '1');
  } else {
    // Snooze for 24 hours
    localStorage.setItem(`svc_deposit_later_${investorId}`, String(Date.now() + 86_400_000));
  }
}

function goFundWallet() {
  dismissDepositPrompt(false);
  navigate('wallet', document.querySelector('[data-view="wallet"]'));
}

/* ── Age group helper ───────────────────────────────────────── */
function _saAgeGroup(dobStr) {
  if (!dobStr) return null;
  const dob = new Date(dobStr);
  const age = Math.floor((Date.now() - dob) / (365.25 * 86400000));
  if (age <= 5)  return { age, group: 'little',  label: 'Little Saver 🐣',   theme: 'minor-little' };
  if (age <= 9)  return { age, group: 'young',   label: 'Young Saver ⭐',    theme: 'minor-young' };
  if (age <= 12) return { age, group: 'growing', label: 'Money Master 🎓',   theme: 'minor-growing' };
  return         { age, group: 'teen',   label: 'Future Investor 🚀', theme: 'minor-teen' };
}

/* ── Load & render ──────────────────────────────────────────── */
async function loadSubAccounts() {
  try {
    const myId = PORTAL.investor?.id || DEMO_INVESTOR_ID;
    const res = await API._fetch('GET', 'tables/sub_accounts', null, { parent_investor_id: myId, limit: 200 });
    const all = res.data || (Array.isArray(res) ? res : []);
    PORTAL.subAccounts = all.filter(a => a.parent_investor_id === myId || a.investor_id === myId);
    // Derive total_invested from actual investment records — more reliable than the DB field
    // which may be stale if investments were created before the column was maintained.
    if (Array.isArray(PORTAL.investments)) {
      PORTAL.subAccounts.forEach(sa => {
        const invs = PORTAL.investments.filter(i => i.sub_account_id === sa.id);
        const computed = invs.reduce((sum, i) => sum + (parseFloat(i.amount) || 0), 0);
        if (computed > 0) sa.total_invested = computed;
      });
    }
  } catch (e) {
    console.warn('loadSubAccounts:', e);
    PORTAL.subAccounts = [];
  }
  renderSubAccountsView();
  /* The union, not just what this function fetched. Counting only
     sub_accounts would show a stokvel member a badge of zero beside a grid
     with their stokvel in it. */
  const badge = document.getElementById('subacctsBadge');
  if (badge) {
    const total = PORTAL.subAccounts.length + _stokvelsNotMine().length;
    badge.textContent = total || '';
    badge.style.display = total ? '' : 'none';
  }
}

function renderSubAccountsView() {
  /* The sidebar switcher is built from the same two lists, so it is kept
     current here rather than by every caller remembering to. */
  try { renderStokvelSwitcher(); } catch (_) {}
  try { _svRenderGroupSurfaces(); } catch (_) {}

  const grid  = document.getElementById('subacctsGrid');
  const empty = document.getElementById('subacctsEmpty');
  if (!grid) return;

  /* Stokvels a member belongs to but did not open. loadSubAccounts() asks
     for sub_accounts where the caller is parent_investor_id, so everyone in
     a stokvel except the chairperson had nothing here to see. */
  const joined  = _stokvelsNotMine();
  const pending = PORTAL.stokvelInvites || [];

  const badge = document.getElementById('subacctsBadge');
  if (badge) badge.textContent = (PORTAL.subAccounts.length + joined.length + pending.length) || '';

  /* An invitation counts as something to see. Treating it otherwise sends
     somebody who was invited to the empty state — which invites them to
     open an account they have already been asked to join. */
  if (!PORTAL.subAccounts.length && !joined.length && !pending.length) {
    grid.style.display  = 'none';
    if (empty) empty.style.display = '';
    return;
  }
  if (empty) empty.style.display = 'none';
  grid.style.display = '';

  grid.innerHTML = pending.map(v => _svInviteCard(v)).join('')
                 + PORTAL.subAccounts.map(sa => _saCard(sa)).join('')
                 + joined.map(sv => _stokvelCard(sv)).join('');
}

function _saCard(sa) {
  const meta    = SA_TYPE_META[sa.account_type] || SA_TYPE_META.business;
  const balance = parseFloat(sa.wallet_balance) || 0;
  const invested= parseFloat(sa.total_invested)  || 0;
  const kycBadge = sa.kyc_status === 'approved'
    ? `<span class="sa-kyc-badge sa-kyc-badge--ok"><i class="fa-solid fa-circle-check"></i> FICA Verified</span>`
    : sa.kyc_status === 'under_review'
    ? `<span class="sa-kyc-badge sa-kyc-badge--pending"><i class="fa-solid fa-clock"></i> Under Review</span>`
    : `<span class="sa-kyc-badge sa-kyc-badge--missing"><i class="fa-solid fa-triangle-exclamation"></i> FICA Required</span>`;

  const isMinor = sa.account_type === 'minor';
  const age     = isMinor ? _saAgeGroup(sa.date_of_birth) : null;

  return `<div class="sa-card${isMinor ? ' sa-card--minor' : ''}" style="--sa-color:${meta.color}">
    <div class="sa-card__header" style="background:${meta.bg}">
      <div class="sa-card__type">
        <span class="sa-card__icon"><i class="fa-solid ${meta.icon}"></i></span>
        <span class="sa-card__type-label">${meta.label}</span>
      </div>
      ${isMinor && age ? `<span class="sa-age-chip">${age.label} · Age ${age.age}</span>` : ''}
      ${sa.account_type === 'stokvel' ? _svBadge(sa.id) : ''}
      ${kycBadge}
    </div>
    <div class="sa-card__body">
      <div class="sa-card__name">${sa.name}</div>
      <div class="sa-card__stats">
        <div class="sa-stat"><span class="sa-stat__label">Wallet</span><span class="sa-stat__value">${Utils.rand(balance)}</span></div>
        <div class="sa-stat"><span class="sa-stat__label">Invested</span><span class="sa-stat__value">${Utils.rand(invested)}</span></div>
      </div>
      ${isMinor && sa.savings_goal > 0 ? _saGoalBar(balance + invested, sa.savings_goal, sa.savings_goal_label) : ''}
    </div>
    <div class="sa-card__actions">
      <button class="btn btn--sm btn--primary" onclick="${sa.account_type === 'stokvel' ? `payIntoStokvel('${sa.id}')` : `openSaDeposit('${sa.id}')`}"><i class="fa-solid fa-wallet"></i> ${sa.account_type === 'stokvel' ? 'Pay in' : 'Deposit'}</button>
      <button class="btn btn--sm btn--secondary" onclick="openSaInvest('${sa.id}')"><i class="fa-solid fa-chart-line"></i> Invest</button>
      ${sa.kyc_status === 'approved' ? `<button class="btn btn--sm btn--ghost" onclick="openSaWithdrawal('${sa.id}')"><i class="fa-solid fa-arrow-up-from-bracket"></i> Withdraw</button>` : ''}
      <button class="btn btn--sm btn--secondary" onclick="openSaDetail('${sa.id}')"><i class="fa-solid fa-${isMinor ? 'star' : 'eye'}"></i> ${isMinor ? 'Hub' : 'Details'}</button>
    </div>
  </div>`;
}

function _saGoalBar(current, goal, label) {
  const pct = Math.min(100, Math.round((current / goal) * 100));
  return `<div class="sa-goal-bar">
    <div class="sa-goal-bar__label"><i class="fa-solid fa-flag"></i> ${label || 'Savings Goal'} — ${pct}%</div>
    <div class="sa-goal-bar__track"><div class="sa-goal-bar__fill" style="width:${pct}%"></div></div>
    <div class="sa-goal-bar__nums">${Utils.rand(current)} of ${Utils.rand(goal)}</div>
  </div>`;
}

function openCreateSubAccountModal(preselectedType) {
  _saCreateType = null;
  _saCreateStep = 1;
  Modal.open('createSaModal');
  if (preselectedType) {
    saSelectType(preselectedType);
    saStep1Next();
  } else {
    _saShowCreateStep(1);
  }
}

function _saShowCreateStep(step) {
  _saCreateStep = step;
  [1, 2, 3].forEach(s => {
    const body = document.getElementById(`saStep${s}`);
    const foot = document.getElementById(`saStep${s}Footer`);
    if (body) body.style.display = s === step ? '' : 'none';
    if (foot) foot.style.display = s === step ? '' : 'none';
  });
  const progFill = document.getElementById('saCreateProg');
  if (progFill) progFill.style.width = `${Math.round((step / 3) * 100)}%`;
  /* THE MODAL SAYS WHAT IS BEING OPENED. It was headed "Open a
     Sub-Account" throughout, which is the internal word for the record and
     not what anybody came here to do — somebody starting a savings club
     reads it and wonders whether they are in the right place.

     Named by the type they chose rather than renamed outright: the same
     modal opens a business, a trust and a minor's account, and calling
     all four "a Group" would be worse than the generic word. The step line
     says what the step is for, which the step number alone never did. */
  const TITLES = {
    stokvel:  'Open a Group',
    business: 'Open a Business Account',
    trust:    'Open a Trust Account',
    minor:    "Open a Minor's Account",
  };
  const STEPS = {
    stokvel: { 1: 'Choose the kind of account',
               2: 'Set up your group wallet, pot split, and signing mandate',
               3: 'Check it over' },
  };
  const titleEl = document.getElementById('saCreateTitle');
  if (titleEl) titleEl.textContent = TITLES[_saCreateType] || 'Open a Sub-Account';
  const stepLbl = document.getElementById('saCreateStepLbl');
  const what = (STEPS[_saCreateType] || {})[step];
  if (stepLbl) stepLbl.textContent = `Step ${step} of 3${what ? ` — ${what}` : ''}`;
}

function saSelectType(type) {
  _saCreateType = type;
  document.querySelectorAll('.sa-type-btn').forEach(b => b.classList.toggle('active', b.dataset.type === type));
  document.getElementById('saStep1Next').removeAttribute('disabled');
}

function saStep1Next() {
  if (!_saCreateType) { Toast.warn('Please choose an account type'); return; }
  const meta = SA_TYPE_META[_saCreateType];
  // Build the step 2 form dynamically
  document.getElementById('saStep2TypeLabel').textContent = `${meta.label} Account Details`;
  document.getElementById('saStep2TypeIcon').className = `fa-solid ${meta.icon}`;
  document.getElementById('saStep2Fields').innerHTML = _saFormFields(_saCreateType);
  _saShowCreateStep(2);
}

function _saFormFields(type) {
  const common = `
    <div class="form-group"><label class="form-label">Account Name <span style="color:#ef4444">*</span></label>
      <input type="text" class="form-input" id="saFieldName" placeholder="${
        type === 'business' ? 'e.g. Khumalo Holdings (Pty) Ltd'
      : type === 'trust'   ? 'e.g. The Khumalo Family Trust'
      : type === 'stokvel' ? 'e.g. Ubuntu Savings Club'
                           : 'e.g. Amahle Khumalo'
      }" required /></div>`;

  if (type === 'business') return common + `
    <div class="form-row form-row--2">
      <div class="form-group"><label class="form-label">Company Reg. Number</label><input type="text" class="form-input" id="saFieldReg" placeholder="2024/123456/07" /></div>
      <div class="form-group"><label class="form-label">VAT Number (if applicable)</label><input type="text" class="form-input" id="saFieldVat" placeholder="4012345678" /></div>
    </div>
    <div class="form-row form-row--2">
      <div class="form-group"><label class="form-label">Business Email</label><input type="email" class="form-input" id="saFieldEmail" placeholder="accounts@yourbusiness.co.za" /></div>
      <div class="form-group"><label class="form-label">Business Phone</label><input type="tel" class="form-input" id="saFieldPhone" placeholder="+27 11 123 4567" /></div>
    </div>`;

  if (type === 'trust') return common + `
    <div class="form-row form-row--2">
      <div class="form-group"><label class="form-label">Trust Registration Number</label><input type="text" class="form-input" id="saFieldReg" placeholder="IT 1234/2020" /></div>
      <div class="form-group"><label class="form-label">Main Trustee Name</label><input type="text" class="form-input" id="saFieldTrustee" placeholder="Full name of lead trustee" /></div>
    </div>
    <div class="form-row form-row--2">
      <div class="form-group"><label class="form-label">Trust Email</label><input type="email" class="form-input" id="saFieldEmail" placeholder="trust@example.com" /></div>
      <div class="form-group"><label class="form-label">Trust Phone</label><input type="tel" class="form-input" id="saFieldPhone" placeholder="+27 82 000 0000" /></div>
    </div>`;

  if (type === 'stokvel') return common + `
    <!-- No member count and no club email or phone. The roster is built
         from the invitations, so a typed-in count was a number nothing read
         (and allowed 200 against a limit of 50); the contact details were
         stored and never used. What is left is what the group decides. -->
    <div class="form-group"><label class="form-label">Group registration number (if any)</label><input type="text" class="form-input" id="saFieldReg" placeholder="Leave blank if unregistered" /></div>
    <div style="font-size:0.76rem;color:var(--text-muted);margin:-4px 0 12px;line-height:1.5">
      You add members after this, by inviting them. A group can have up to 50 members.
    </div>
    <!-- THE SIGNING RULES, SET HERE. A group's first mandate is the one no
         signatory can approve, because it is what creates them; the check is
         that everybody invited afterwards is SHOWN it before they join. Asked
         at creation so there is never a window in which somebody can be
         invited to a group with no rules to disclose. -->
    ${/* THE GROUP PALETTE REACHES HERE TOO. This block is stokvel-only — it
          is the mandate somebody sets while opening a group — but it lives
          in _saFormFields, which draws the fields for all four kinds of
          account. The colour pass scoped itself to functions named _sv*
          and so walked straight past it, and this box stayed lilac while
          every other group surface had moved. A filter that looks right
          is still a filter. */''}
    <div style="margin-top:4px;padding:12px 14px;border-radius:12px;
                background:${SV_WASH()};border-left:3px solid ${SV_GREEN()}">
      <div style="font-weight:800;font-size:0.84rem;margin-bottom:2px">Signing rules</div>
      <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:10px;line-height:1.5">
        Everybody you invite is shown these before they decide to join. Once they are in
        force, changing them needs the signatories&rsquo; approval &mdash; not yours alone.
      </div>
      <div class="form-row form-row--2">
        <div class="form-group"><label class="form-label">Approvals needed before money leaves <span style="color:#ef4444">*</span></label>
          <input type="number" class="form-input" id="saFieldQuorum" min="2" max="20" value="2" />
          <div style="font-size:0.72rem;color:var(--text-muted);margin-top:3px">Two at least &mdash; a mandate of one is not a mandate.</div></div>
        <div class="form-group"><label class="form-label">How the pot divides</label>
          <select class="form-input" id="saFieldBasis">
            <option value="contribution">By what each member paid in</option>
            <option value="equal">Equally between members</option>
          </select></div>
      </div>
      <div class="form-group"><label class="form-label">Lock the money until (optional)</label>
        <input type="date" class="form-input" id="saFieldLock" />
        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:3px">
          Leave blank unless the group has agreed a date.</div></div>
    </div>`;

  // Minor
  return common + `
    <div class="form-row form-row--2">
      <div class="form-group"><label class="form-label">Date of Birth <span style="color:#ef4444">*</span></label><input type="date" class="form-input" id="saFieldDob" max="${new Date().toISOString().split('T')[0]}" required /></div>
      <div class="form-group"><label class="form-label">SA ID Number (if 16+)</label><input type="text" class="form-input" id="saFieldId" placeholder="Leave blank if under 16" maxlength="13" /></div>
    </div>
    <div class="form-group"><label class="form-label">Your Relationship to Child <span style="color:#ef4444">*</span></label>
      <select class="form-select" id="saFieldRelationship" required>
        <option value="">Select relationship…</option>
        <option value="parent">Parent</option>
        <option value="legal_guardian">Legal Guardian</option>
        <option value="grandparent">Grandparent</option>
        <option value="other">Other (specify in notes)</option>
      </select></div>
    <div class="form-row form-row--2">
      <div class="form-group"><label class="form-label">Savings Goal Amount (R)</label><input type="number" class="form-input" id="saFieldGoalAmt" placeholder="e.g. 50000" min="0" /></div>
      <div class="form-group"><label class="form-label">What are they saving for?</label><input type="text" class="form-input" id="saFieldGoalLabel" placeholder="e.g. University, First Car…" /></div>
    </div>`;
}

function saStep2Next() {
  const name = document.getElementById('saFieldName')?.value?.trim();
  if (!name) { Toast.error('Please enter an account name'); return; }
  if (_saCreateType === 'minor') {
    const dob = document.getElementById('saFieldDob')?.value;
    const rel = document.getElementById('saFieldRelationship')?.value;
    if (!dob) { Toast.error('Please enter the child\'s date of birth'); return; }
    if (!rel) { Toast.error('Please select your relationship to the child'); return; }
    const age = Math.floor((Date.now() - new Date(dob)) / (365.25 * 86400000));
    if (age >= 18) { Toast.error('The child must be under 18 years old'); return; }
  }
  // Populate step 3 review
  _saRenderReview();
  _saShowCreateStep(3);
}

function _saRenderReview() {
  const meta  = SA_TYPE_META[_saCreateType];
  const name  = document.getElementById('saFieldName')?.value?.trim() || '';
  const el    = document.getElementById('saStep3Review');
  if (!el) return;

  const rows = [
    ['Account Type', `<span style="color:${meta.color}"><i class="fa-solid ${meta.icon}"></i> ${meta.label}</span>`],
    ['Account Name', name],
  ];

  if (_saCreateType === 'minor') {
    const dob = document.getElementById('saFieldDob')?.value;
    const rel = document.getElementById('saFieldRelationship')?.value;
    const age = dob ? _saAgeGroup(dob) : null;
    rows.push(['Date of Birth', dob || '—']);
    rows.push(['Age', age ? `${age.age} years (${age.label})` : '—']);
    rows.push(['Relationship', rel || '—']);
    const goalAmt = parseFloat(document.getElementById('saFieldGoalAmt')?.value) || 0;
    const goalLbl = document.getElementById('saFieldGoalLabel')?.value?.trim();
    if (goalAmt) rows.push(['Savings Goal', `${Utils.rand(goalAmt)}${goalLbl ? ` — ${goalLbl}` : ''}`]);
  } else {
    const reg = document.getElementById('saFieldReg')?.value?.trim();
    if (reg) rows.push(['Registration #', reg]);
    const email = document.getElementById('saFieldEmail')?.value?.trim();
    if (email) rows.push(['Email', email]);
  }

  const createBtn = document.getElementById('saCreateBtn');
  if (createBtn) { createBtn.disabled = false; createBtn.innerHTML = '<i class="fa-solid fa-check"></i> Create Account'; }

  el.innerHTML = `
    <div class="sa-review-banner" style="background:${meta.bg}">
      <i class="fa-solid ${meta.icon}" style="font-size:2rem;color:#fff;margin-bottom:8px"></i>
      <div style="font-size:1.1rem;font-weight:800;color:#fff">${name}</div>
      <div style="font-size:0.8rem;color:rgba(255,255,255,0.8)">${meta.tagline}</div>
    </div>
    <div class="info-list mt-16">${rows.map(([k,v]) => `<div class="info-row"><span class="info-row__label">${k}</span><span class="info-row__value">${v}</span></div>`).join('')}</div>
    ${_saCreateType === 'stokvel' ? `<div class="sa-fica-notice">
      <i class="fa-solid fa-list-check" style="color:#fec24f"></i>
      <div><strong>What happens next</strong><br><span style="font-size:0.8rem;color:var(--text-muted)">The group opens on a
        short checklist: invite the members, have the signatories confirm, and send us the group&rsquo;s
        constitution, proof of its bank account and the signatories&rsquo; ID. Money can come in straight
        away; withdrawals open once the group is verified.</span></div>
    </div>` : `<div class="sa-fica-notice">
      <i class="fa-solid fa-id-card" style="color:#fec24f"></i>
      <div><strong>FICA documents required</strong><br><span style="font-size:0.8rem;color:var(--text-muted)">After creating, you'll upload the required documents in the account details view. Investing is enabled once FICA is approved.</span></div>
    </div>`}`;
}

async function saConfirmCreate() {
  const btn = document.getElementById('saCreateBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Creating…'; }

  const name = document.getElementById('saFieldName')?.value?.trim() || '';
  const body = {
    parent_investor_id: PORTAL.investor?.id || DEMO_INVESTOR_ID,
    account_type:       _saCreateType,
    name,
    kyc_status:         'pending',
    status:             'active',
    wallet_balance:     0,
    total_invested:     0,
    total_returns:      0,
  };

  if (_saCreateType === 'business') {
    body.registration_number = document.getElementById('saFieldReg')?.value?.trim() || '';
    body.vat_number          = document.getElementById('saFieldVat')?.value?.trim() || '';
    body.email               = document.getElementById('saFieldEmail')?.value?.trim() || '';
    body.phone               = document.getElementById('saFieldPhone')?.value?.trim() || '';
  } else if (_saCreateType === 'trust') {
    body.trust_number  = document.getElementById('saFieldReg')?.value?.trim() || '';
    body.trustee_name  = document.getElementById('saFieldTrustee')?.value?.trim() || '';
    body.email         = document.getElementById('saFieldEmail')?.value?.trim() || '';
    body.phone         = document.getElementById('saFieldPhone')?.value?.trim() || '';
  } else if (_saCreateType === 'stokvel') {
    body.stokvel_reg_number = document.getElementById('saFieldReg')?.value?.trim() || '';
  } else if (_saCreateType === 'minor') {
    body.date_of_birth   = document.getElementById('saFieldDob')?.value || '';
    body.id_number       = document.getElementById('saFieldId')?.value?.trim() || '';
    body.relationship    = document.getElementById('saFieldRelationship')?.value || '';
    body.savings_goal    = parseFloat(document.getElementById('saFieldGoalAmt')?.value) || 0;
    body.savings_goal_label = document.getElementById('saFieldGoalLabel')?.value?.trim() || '';
  }

  try {
    const made = await API._fetch('POST', 'tables/sub_accounts', body);
    /* The signing rules, as their own call: they are a mandate and not a
       column somebody may PATCH, so the generic writer refuses them — see
       MANDATE_COLS in server/routes/tables.js. The group exists either way,
       so a failure here is reported and the founder can set them from the
       group's Approvals section rather than losing the account. */
    let rulesSaved = true;
    if (_saCreateType === 'stokvel' && made && made.id) {
      const q = parseInt((document.getElementById('saFieldQuorum') || {}).value, 10);
      try {
        await API._fetch('POST', `stokvels/${made.id}/founding-mandate`, {
          quorum: q >= 2 ? q : 2,
          share_basis: (document.getElementById('saFieldBasis') || {}).value || 'contribution',
          lock_date: (document.getElementById('saFieldLock') || {}).value || null,
          nominate_me: true,
        });
      } catch (e) {
        rulesSaved = false;
        Toast.error('The group is open, but its signing rules were not saved: '
          + (e.message || 'unknown error') + ' Set them in the group\u2019s Approvals section.');
      }
    }

    Modal.close('createSaModal');
    await loadSubAccounts();

    /* \u2500\u2500 What the founder is told, and where they land \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
       This said "account created! Please upload the required FICA
       documents" for EVERY type, including a stokvel \u2014 one screen after the
       review panel had told them the opposite: that the group opens on a
       checklist and money can come in straight away. A founder read both in
       the space of a tap and went looking for a FICA upload that is not
       their next step.

       It also fired a success toast on top of the error toast when the
       signing rules failed to save, so a half-made group announced itself
       as finished.

       A group now OPENS. Landing inside it on the first thing to do is the
       whole answer to "what now?" \u2014 better than any sentence, and it is
       what the review panel promised. The other types keep their FICA
       notice, which is right for them: they have no checklist to land on. */
    if (_saCreateType === 'stokvel' && made && made.id) {
      if (rulesSaved) Toast.success(`${name || 'The group'} is open. Here is what to do next.`);
      await openStokvelHub(made.id);
      return;
    }
    Toast.success(`${SA_TYPE_META[_saCreateType].label} account created! `
      + 'Please upload the required FICA documents.');
  } catch (e) {
    Toast.error('Failed to create account. Please try again.');
    console.error(e);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-check"></i> Create Account'; }
  }
}

/* ── Sub account detail ─────────────────────────────────────── */
async function openSaDetail(saId) {
  const sa = PORTAL.subAccounts.find(a => a.id === saId);
  if (!sa) return;

  /* A stokvel has members, a mandate and a contribution ledger, none of
     which the generic sub-account view knows about. The chairperson reaches
     it through this path because the group is also their sub-account. */
  if (sa.account_type === 'stokvel') return openStokvelHub(sa.id);

  const isMinor = sa.account_type === 'minor';
  const meta    = SA_TYPE_META[sa.account_type] || SA_TYPE_META.business;
  SVC.track('svc_subaccount_viewed', { account_type: sa.account_type, kyc_status: sa.kyc_status });

  /* The app's page has no title bar on this dialog — the account's name is
     in the body it draws — and writing to the missing element threw here,
     before anything was drawn: in the app, tapping "Hub" on a child's
     account or "Details" on a business did nothing at all. */
  const _saTitle = document.getElementById('saDetailTitle');
  if (_saTitle) _saTitle.textContent = sa.name;

  if (isMinor) {
    document.getElementById('saDetailBody').innerHTML = _saMinorHub(sa);
    _saInitTipCarousel(sa);
  } else {
    /* Wrapped so the app can give it a surface. The app shows this dialog
       as a sheet that is transparent on purpose — the Minor Hub paints its
       own — and a business or trust account's detail was drawn straight onto
       the page behind it, unreadable. On the web the wrapper changes nothing. */
    document.getElementById('saDetailBody').innerHTML = `<div class="sa-normal-detail">${_saNormalDetail(sa, meta)}</div>`;
  }

  Modal.open('saDetailModal');
}

function _saNormalDetail(sa, meta) {
  const ficaItems = (SA_TYPE_META[sa.account_type]?.ficaDocs || [])
    .map(d => `<div class="sa-fica-item"><i class="fa-solid fa-file-alt" style="color:${meta.color}"></i><span>${d}</span></div>`)
    .join('');

  const saAllTxns = PORTAL.transactions
    .filter(t => t.sub_account_id === sa.id);

  const saInvs = (PORTAL.investments || []).filter(i => i.sub_account_id === sa.id);

  return `
    <div class="sa-detail-banner" style="background:${meta.bg}">
      <div style="display:flex;align-items:center;gap:12px">
        <div class="sa-detail-icon"><i class="fa-solid ${meta.icon}"></i></div>
        <div>
          <div style="font-size:1.1rem;font-weight:800;color:#fff">${sa.name}</div>
          <div style="font-size:0.78rem;color:rgba(255,255,255,0.75)">${meta.label} Account · ${Utils.statusBadge ? Utils.statusBadge(sa.kyc_status) : sa.kyc_status}</div>
        </div>
      </div>
      <div style="display:flex;gap:24px;margin-top:16px">
        <div><div style="font-size:0.7rem;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:.5px">Wallet</div><div style="font-size:1.3rem;font-weight:800;color:#fff">${Utils.rand(sa.wallet_balance)}</div></div>
        <div><div style="font-size:0.7rem;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:.5px">Invested</div><div style="font-size:1.3rem;font-weight:800;color:#fff">${Utils.rand(sa.total_invested)}</div></div>
        <div><div style="font-size:0.7rem;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:.5px">Returns</div><div style="font-size:1.3rem;font-weight:800;color:rgba(255,255,255,0.9)">${Utils.rand(sa.total_returns)}</div></div>
      </div>
    </div>

    <div style="display:flex;gap:8px;margin:16px 0;flex-wrap:wrap">
      <button class="btn btn--primary btn--sm" onclick="${sa.account_type === 'stokvel' ? `payIntoStokvel('${sa.id}')` : `Modal.close('saDetailModal');openSaDeposit('${sa.id}')`}"><i class="fa-solid fa-wallet"></i> ${sa.account_type === 'stokvel' ? 'Pay in' : 'Deposit'}</button>
      <button class="btn btn--secondary btn--sm" onclick="Modal.close('saDetailModal');openSaInvest('${sa.id}')"><i class="fa-solid fa-chart-line"></i> Invest</button>
      ${sa.kyc_status === 'approved' ? `<button class="btn btn--secondary btn--sm" onclick="openSaWithdrawal('${sa.id}')"><i class="fa-solid fa-arrow-up-from-bracket"></i> Withdraw</button>` : ''}
      <button class="btn btn--ghost btn--sm" onclick="Modal.close('saDetailModal');downloadSaStatement('${sa.id}','${sa.name}')"><i class="fa-solid fa-file-pdf"></i> Statement</button>
      <button class="btn btn--ghost btn--sm" onclick="openSaBankDetails('${sa.id}')"><i class="fa-solid fa-building-columns"></i> Banking</button>
    </div>

    <div class="sa-section-title mt-16"><i class="fa-solid fa-building-columns"></i> Banking Details</div>
    <div style="padding:10px 0;font-size:0.82rem;color:var(--text-muted)">
      ${sa.sa_bank_name
        ? `<div style="display:flex;justify-content:space-between;align-items:center">
            <div>
              <div style="font-weight:700;color:var(--text)">${sa.sa_bank_name}</div>
              <div>${sa.sa_bank_holder} · ****${(sa.sa_bank_number||'').slice(-4)} · ${sa.sa_bank_type || 'current'}</div>
            </div>
            <span class="badge badge--${sa.sa_bank_status === 'pending' ? 'orange' : sa.sa_bank_status === 'approved' ? 'green' : 'gray'}">${sa.sa_bank_status || 'none'}</span>
          </div>`
        : `<span style="color:var(--text-dim)">No banking details on file</span>`}
    </div>

    ${saInvs.length ? `
    <div class="sa-section-title"><i class="fa-solid fa-chart-line"></i> Active Investments</div>
    <table class="data-table">
      <thead><tr><th>Pool</th><th>Status</th><th>Matures In</th><th>Amount</th><th></th></tr></thead>
      <tbody>${saInvs.map(inv => {
        const pi = Utils.productInfo(inv.product_type);
        const daysLeft = inv.maturity_date ? Math.max(0, Math.ceil((new Date(inv.maturity_date) - Date.now()) / 86400000)) : null;
        return `<tr style="cursor:pointer" onclick="Modal.close('saDetailModal');navigate('investments',document.querySelector('[data-view=investments]'))">
          <td><span style="display:inline-flex;align-items:center;gap:6px"><span style="width:10px;height:10px;border-radius:50%;background:${pi.color};flex-shrink:0;display:inline-block"></span>${inv.pool_name || 'Investment'}</span></td>
          <td>${Utils.statusBadge(inv.status)}</td>
          <td class="td-muted">${daysLeft !== null ? `${daysLeft}d` : '—'}</td>
          <td class="td-green fw-700">${Utils.rand(inv.amount)}</td>
          <td>${inv.status === 'matured' && !inv.maturity_instruction && !Utils.isPayoutOnlyProduct(inv.product_type) ? `<button class="btn btn--ghost btn--sm" style="font-size:0.7rem;padding:2px 8px;white-space:nowrap" onclick="event.stopPropagation();Modal.close('saDetailModal');openMaturityModal('${inv.id}')">Give Instruction</button>` : ''}</td>
        </tr>`;
      }).join('')}</tbody>
    </table>` : ''}

    <div class="sa-section-title mt-16"><i class="fa-solid fa-id-card"></i> FICA Documents Required</div>
    <div class="sa-fica-list">${ficaItems}</div>
    <button class="btn btn--secondary btn--sm mt-8" onclick="openSaFicaUpload('${sa.id}')"><i class="fa-solid fa-upload"></i> Upload FICA Document</button>

    ${saAllTxns.length ? `
    <div class="sa-section-title mt-16"><i class="fa-solid fa-receipt"></i> All Transactions (${saAllTxns.length})</div>
    ${saAllTxns.length > 10 ? `<div style="max-height:320px;overflow-y:auto">` : ''}
    <table class="data-table">
      <thead><tr><th>Type</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead>
      <tbody>${saAllTxns.map(t => { const _p = !['withdrawal','fee','investment','gift_sent'].includes(t.type); return `<tr>
        <td><span class="badge badge--gray">${t.type}</span></td>
        <td class="${_p ? 'td-green' : 'td-red'} fw-700">${_p ? '' : '-'}${Utils.rand(Math.abs(t.amount))}</td>
        <td>${Utils.statusBadge(t.status)}</td>
        <td class="td-muted">${Utils.date(t.created_at)}</td>
      </tr>`; }).join('')}</tbody>
    </table>
    ${saAllTxns.length > 10 ? `</div>` : ''}` : ''}`;
}

/* ── Minor Hub ──────────────────────────────────────────────── */
function _saMinorHub(sa) {
  const age     = _saAgeGroup(sa.date_of_birth);
  const balance = parseFloat(sa.wallet_balance) || 0;
  const invested= parseFloat(sa.total_invested) || 0;
  const total   = balance + invested;
  const goal    = parseFloat(sa.savings_goal) || 0;
  const goalPct = goal > 0 ? Math.min(100, Math.round((total / goal) * 100)) : 0;
  const jarFill = Math.min(100, Math.max(5, total > 0 ? Math.min(100, (total / Math.max(goal, total + 1)) * 100) : 0));

  const ageInfo     = age || { age: '?', label: 'Saver', theme: 'minor-young' };
  const saInvsM     = (PORTAL.investments || []).filter(i => i.sub_account_id === sa.id);
  const saAllTxnsM  = (PORTAL.transactions || []).filter(t => t.sub_account_id === sa.id);

  return `
  <div class="minor-hub minor-hub--${ageInfo.theme || 'minor-young'}">

    <!-- Child header -->
    <div class="minor-hub__header">
      <div class="minor-avatar">${sa.name.split(' ').map(w => w[0]).join('').slice(0,2).toUpperCase()}</div>
      <div class="minor-hub__intro">
        <div class="minor-hub__name">${sa.name}</div>
        <div class="minor-hub__age-badge">${ageInfo.label} · Age ${ageInfo.age}</div>
        ${sa.kyc_status !== 'approved' ? `<div class="minor-fica-warn"><i class="fa-solid fa-triangle-exclamation"></i> FICA documents needed to start investing</div>` : ''}
      </div>
    </div>

    <!-- Stats row -->
    <div class="minor-stats">
      <div class="minor-stat minor-stat--wallet"><div class="minor-stat__icon">🐷</div><div class="minor-stat__value">${Utils.rand(balance)}</div><div class="minor-stat__label">In Wallet</div></div>
      <div class="minor-stat minor-stat--invested"><div class="minor-stat__icon">📈</div><div class="minor-stat__value">${Utils.rand(invested)}</div><div class="minor-stat__label">Invested</div></div>
      <div class="minor-stat minor-stat--total"><div class="minor-stat__icon">⭐</div><div class="minor-stat__value">${Utils.rand(total)}</div><div class="minor-stat__label">Total Saved</div></div>
    </div>

    <!-- Savings Jar -->
    <div class="minor-jar-section">
      <div class="minor-jar-label">💰 ${sa.savings_goal_label || 'Savings Jar'}</div>
      <div class="minor-jar">
        <div class="minor-jar__lid"></div>
        <div class="minor-jar__body">
          <div class="minor-jar__fill" style="height:${jarFill}%"></div>
          <div class="minor-jar__amount">${Utils.rand(total)}</div>
        </div>
      </div>
      ${goal > 0 ? `
      <div class="minor-goal-track">
        <div class="minor-goal-track__bar"><div class="minor-goal-track__fill" style="width:${goalPct}%"></div></div>
        <div class="minor-goal-track__label">${goalPct}% of ${Utils.rand(goal)} goal ${goalPct >= 100 ? '🎉' : goalPct >= 50 ? '🔥' : '💪'}</div>
      </div>` : `<div style="margin-top:8px;font-size:0.78rem;color:rgba(255,255,255,0.7);text-align:center">No savings goal set — <a href="#" style="color:#fec24f" onclick="openSaGoalModal('${sa.id}')">set one now!</a></div>`}
    </div>

    <!-- Actions -->
    <div class="minor-actions">
      <button class="minor-btn minor-btn--deposit" onclick="Modal.close('saDetailModal');openSaDeposit('${sa.id}')"><i class="fa-solid fa-piggy-bank"></i><span>Add to Jar</span></button>
      <button class="minor-btn minor-btn--invest" onclick="Modal.close('saDetailModal');openSaInvest('${sa.id}')"><i class="fa-solid fa-seedling"></i><span>Invest</span></button>
      <button class="minor-btn minor-btn--fica" onclick="openSaFicaUpload('${sa.id}')"><i class="fa-solid fa-id-card"></i><span>FICA Docs</span></button>
    </div>
    <div style="display:flex;gap:8px;padding:0 22px 16px">
      <button class="btn btn--ghost btn--sm" style="flex:1" onclick="Modal.close('saDetailModal');downloadSaStatement('${sa.id}','${sa.name}')"><i class="fa-solid fa-file-pdf"></i> Statement</button>
      <button class="btn btn--ghost btn--sm" style="flex:1" onclick="openSaBankDetails('${sa.id}')"><i class="fa-solid fa-building-columns"></i> Banking</button>
    </div>

    ${saInvsM.length ? `
    <!-- Active Investments -->
    <div class="minor-investments">
      <div class="minor-investments__title"><i class="fa-solid fa-chart-line" style="color:#4ade80;margin-right:6px"></i>Active Investments</div>
      ${saInvsM.map(inv => {
        const pi = Utils.productInfo(inv.product_type);
        const daysLeft = inv.maturity_date ? Math.max(0, Math.ceil((new Date(inv.maturity_date) - Date.now()) / 86400000)) : null;
        return `<div class="minor-inv-row" onclick="Modal.close('saDetailModal');navigate('investments',document.querySelector('[data-view=investments]'))">
          <div class="minor-inv-row__icon" style="background:${pi.color}22;color:${pi.color}"><i class="fa-solid ${pi.icon}"></i></div>
          <div class="minor-inv-row__info">
            <div class="minor-inv-row__name">${inv.pool_name || 'Investment'}</div>
            <div class="minor-inv-row__sub">${daysLeft !== null ? `${daysLeft} days remaining` : inv.status}</div>
          </div>
          <div class="minor-inv-row__amount">${Utils.rand(inv.amount)}</div>
        </div>`;
      }).join('')}
    </div>` : ''}

    <!-- Learning Zone -->
    <div class="minor-learn-zone">
      <div class="minor-learn-zone__title">✨ Learning Zone</div>
      <div class="minor-tips-carousel" id="minorTipsCarousel">
        <!-- Populated by JS -->
      </div>
      <div class="minor-tips-dots" id="minorTipsDots"></div>
    </div>

    <!-- Banking Details -->
    <div class="minor-investments" style="margin-top:12px">
      <div class="minor-investments__title"><i class="fa-solid fa-building-columns" style="color:#eda5ff;margin-right:6px"></i>Banking Details</div>
      ${sa.sa_bank_name
        ? `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0">
            <div>
              <div style="font-size:0.82rem;font-weight:700;color:#fff">${sa.sa_bank_name}</div>
              <div style="font-size:0.72rem;color:rgba(255,255,255,0.6)">${sa.sa_bank_holder || ''} · ****${(sa.sa_bank_number||'').slice(-4)} · ${sa.sa_bank_type||'current'}</div>
            </div>
            <span class="badge badge--${sa.sa_bank_status==='approved'?'green':sa.sa_bank_status==='pending'?'orange':'gray'}" style="font-size:0.65rem">${sa.sa_bank_status||'none'}</span>
          </div>`
        : `<div style="font-size:0.78rem;color:rgba(255,255,255,0.5);padding:4px 0">No banking details — tap Banking above to add</div>`}
    </div>

    <!-- All Transactions -->
    ${saAllTxnsM.length ? `
    <div class="minor-investments" style="margin-top:12px">
      <div class="minor-investments__title"><i class="fa-solid fa-receipt" style="color:#fec24f;margin-right:6px"></i>All Transactions (${saAllTxnsM.length})</div>
      <div style="${saAllTxnsM.length > 8 ? 'max-height:240px;overflow-y:auto' : ''}">
        ${saAllTxnsM.map(t => `
        <div class="minor-inv-row">
          <div class="minor-inv-row__icon" style="background:rgba(255,255,255,0.08);color:rgba(255,255,255,0.7)"><i class="fa-solid fa-receipt" style="font-size:0.8rem"></i></div>
          <div class="minor-inv-row__info">
            <div class="minor-inv-row__name">${t.description || t.type}</div>
            <div class="minor-inv-row__sub">${Utils.date(Utils.txnDate(t))}</div>
          </div>
          <div class="minor-inv-row__amount" style="color:${!['withdrawal','fee','investment','gift_sent'].includes(t.type)?'#4ade80':'#ef4444'}">${['withdrawal','fee','investment','gift_sent'].includes(t.type)?'-':''}${Utils.rand(Math.abs(t.amount))}</div>
        </div>`).join('')}
      </div>
    </div>` : ''}

    <!-- FICA section -->
    <div class="minor-fica-section">
      <div class="minor-fica-section__title"><i class="fa-solid fa-id-card"></i> Required Documents</div>
      ${SA_TYPE_META.minor.ficaDocs.map(d => `<div class="sa-fica-item sa-fica-item--minor"><i class="fa-solid fa-circle-dot" style="color:#fec24f"></i><span>${d}</span></div>`).join('')}
      <button class="btn btn--primary btn--sm mt-12 w-full" onclick="openSaFicaUpload('${sa.id}')"><i class="fa-solid fa-upload"></i> Upload Documents</button>
    </div>

  </div>`;
}

function _saInitTipCarousel(sa) {
  _tipIdx = 0;
  const age  = _saAgeGroup(sa.date_of_birth);
  const tips = _SA_TIPS[age?.group || 'young'] || _SA_TIPS.young;

  const carousel = document.getElementById('minorTipsCarousel');
  const dots     = document.getElementById('minorTipsDots');
  if (!carousel || !dots) return;

  carousel.innerHTML = tips.map((t, i) => `
    <div class="minor-tip-card${i === 0 ? ' active' : ''}" data-tip="${i}">
      <div class="minor-tip-card__emoji">${t.emoji}</div>
      <div class="minor-tip-card__title">${t.title}</div>
      <div class="minor-tip-card__body">${t.body}</div>
    </div>`).join('');

  dots.innerHTML = tips.map((_, i) => `<button class="minor-tip-dot${i === 0 ? ' active' : ''}" onclick="_saTipGo(${i})"></button>`).join('');
}

function _saTipGo(idx) {
  _tipIdx = idx;
  document.querySelectorAll('.minor-tip-card').forEach((c, i) => c.classList.toggle('active', i === idx));
  document.querySelectorAll('.minor-tip-dot').forEach((d, i) => d.classList.toggle('active', i === idx));
}

async function confirmSaDeposit() {
  const saId    = document.getElementById('saDepositSaId').value;
  const amount  = parseFloat(document.getElementById('saDepositAmount').value);
  const ref     = document.getElementById('saDepositRef').value.trim() || `SA-EFT-${Date.now()}`;
  const sa      = PORTAL.subAccounts.find(a => a.id === saId);
  if (!sa || !amount || amount <= 0) { Toast.error('Enter a valid deposit amount'); return; }

  try {
    // Do NOT credit wallet_balance here — EFT funds are unconfirmed until admin verifies receipt.
    // Admin manually credits the balance once the bank transfer clears.
    await API._fetch('POST', 'tables/transactions', {
      investor_id:    PORTAL.investor?.id || DEMO_INVESTOR_ID,
      sub_account_id: saId,
      type:           'deposit',
      amount,
      status:         'pending',
      reference:      ref,
      description:    `EFT deposit to ${sa.name} — awaiting admin confirmation`,
    });
    Toast.success(`Deposit of ${Utils.rand(amount)} submitted for ${sa.name}. Your balance will be updated once we confirm receipt of the funds.`);
    Modal.close('saDepositModal');
    await loadSubAccounts();
  } catch (e) {
    Toast.error('Failed to record deposit. Please try again.');
    console.error(e);
  }
}

/* ── Invest from sub account ────────────────────────────────── */
function _showSaNoFundsPrompt(sa, minNeeded) {
  const bal     = parseFloat(sa.wallet_balance) || 0;
  const isEmpty = bal <= 0;
  document.getElementById('saNoFundsTitle').textContent = isEmpty
    ? `${sa.name}'s wallet is empty`
    : `Insufficient funds in ${sa.name}'s wallet`;
  document.getElementById('saNoFundsMsg').textContent = isEmpty
    ? `You need to deposit funds into ${sa.name}'s wallet before you can invest.`
    : `The cheapest open product requires a minimum of ${Utils.rand(minNeeded)}. The 1% platform fee is taken from your wallet amount (already included). Current balance: ${Utils.rand(bal)}.`;
  document.getElementById('saNoFundsBal').textContent   = Utils.rand(bal);
  document.getElementById('saNoFundsDepositBtn').onclick = () => {
    Modal.close('saNoFundsModal');
    openSaDeposit(sa.id);
  };
  Modal.open('saNoFundsModal');
}

function openSaInvest(saId) {
  const sa = PORTAL.subAccounts.find(a => a.id === saId);
  if (!sa) return;
  const bal      = parseFloat(sa.wallet_balance) || 0;
  const openPools = (PORTAL.pools || []).filter(p => p.status === 'open' && !_poolPastClose(p));
  const poolMins  = openPools.map(p => parseFloat(p.min_investment)).filter(v => v > 0);
  /* The wallet has to cover the cheapest minimum AND the fee charged on it.
     The fee is added to the investment, so a balance equal to the minimum is
     short by 1% — sending them to the marketplace only to be refused at the
     last screen is worse than saying so here. */
  const cheapest  = poolMins.length ? Math.min(...poolMins) : 0;
  const minNeeded = cheapest > 0 ? svcWalletSpend(cheapest) : 0;
  if (bal <= 0 || (minNeeded > 0 && bal < minNeeded)) { _showSaNoFundsPrompt(sa, minNeeded); return; }

  _pmSaId = saId;
  Modal.close('saDetailModal');
  Toast.info(`Investing from ${sa.name} — select a product below`);
  navigate('marketplace', document.querySelector('[data-view="marketplace"]'));
}

function openSaFicaUpload(saId) {
  _saFicaSaId = saId;
  _saFicaFile = null;
  _saFicaB64  = null;
  const sa   = PORTAL.subAccounts.find(a => a.id === saId);
  const meta = sa ? SA_TYPE_META[sa.account_type] : SA_TYPE_META.business;
  document.getElementById('saFicaAccountName').textContent = sa ? sa.name : '';
  document.getElementById('saFicaDocList').innerHTML = (meta?.ficaDocs || [])
    .map(d => `<li>${d}</li>`).join('');
  document.getElementById('saFicaFileInput').value = '';
  document.getElementById('saFicaDocType').value   = '';
  document.getElementById('saFicaFilePreview').style.display = 'none';
  Modal.open('saFicaModal');
}

function saFicaFileChange(input) {
  const file = input.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { Toast.error('File must be under 5 MB'); input.value = ''; return; }
  _saFicaFile = file;
  const reader = new FileReader();
  reader.onload = e => {
    _saFicaB64 = e.target.result;
    const prev = document.getElementById('saFicaFilePreview');
    if (prev) { prev.style.display = ''; prev.textContent = `📎 ${file.name} (${(file.size / 1024).toFixed(1)} KB)`; }
  };
  reader.readAsDataURL(file);
}

async function submitSaFica() {
  if (!_saFicaSaId) { Toast.error('No sub-account selected'); return; }
  if (!_saFicaFile || !_saFicaB64) {
    Toast.error('An attachment is required — please select a file to upload');
    const inp = document.getElementById('saFicaFileInput');
    if (inp) { inp.style.outline = '2px solid #ef4444'; setTimeout(() => { inp.style.outline = ''; }, 2500); }
    return;
  }
  const docType = document.getElementById('saFicaDocType').value;
  if (!docType) { Toast.error('Please select a document type'); return; }
  const sa = PORTAL.subAccounts.find(a => a.id === _saFicaSaId);

  try {
    await API._fetch('POST', 'tables/kyc_documents', {
      investor_id:    PORTAL.investor?.id || DEMO_INVESTOR_ID,
      sub_account_id: _saFicaSaId,
      doc_type:       docType,
      status:         'pending',
      file_name:      _saFicaFile.name,
      file_data:      _saFicaB64,
      notes:          `FICA document for sub-account: ${sa?.name || _saFicaSaId}. File: ${_saFicaFile.name} (${((_saFicaFile.size)/1024).toFixed(1)} KB)`,
    });
    Toast.success('FICA document submitted! The admin team will review it within 1-2 business days.');
    Modal.close('saFicaModal');
  } catch (e) {
    Toast.error('Upload failed. Please try again.');
    console.error(e);
  }
}

/* ── Savings goal modal ─────────────────────────────────────── */
function openSaGoalModal(saId) {
  const sa = PORTAL.subAccounts.find(a => a.id === saId);
  if (!sa) return;
  document.getElementById('saGoalSaId').value   = saId;
  document.getElementById('saGoalAmount').value  = sa.savings_goal || '';
  document.getElementById('saGoalLabel').value   = sa.savings_goal_label || '';
  Modal.open('saGoalModal');
}

async function saveSaGoal() {
  const saId  = document.getElementById('saGoalSaId').value;
  const goal  = parseFloat(document.getElementById('saGoalAmount').value) || 0;
  const label = document.getElementById('saGoalLabel').value.trim();
  try {
    await API._fetch('PATCH', `tables/sub_accounts/${saId}`, { savings_goal: goal, savings_goal_label: label });
    Toast.success('Savings goal updated!');
    Modal.close('saGoalModal');
    await loadSubAccounts();
  } catch (e) { Toast.error('Failed to save goal'); }
}

function openSaBankDetails(saId) {
  _saBankSaId = saId;
  const sa = PORTAL.subAccounts.find(s => s.id === saId);
  if (!sa) return;
  const f = id => document.getElementById(id);
  if (f('saBankName'))   f('saBankName').value   = sa.sa_bank_name   || '';
  if (f('saBankHolder')) f('saBankHolder').value  = sa.sa_bank_holder || '';
  if (f('saBankNumber')) f('saBankNumber').value  = sa.sa_bank_number || '';
  if (f('saBankBranch')) f('saBankBranch').value  = sa.sa_bank_branch || '';
  if (f('saBankType'))   f('saBankType').value    = sa.sa_bank_type   || 'current';
  Modal.open('saBankModal');
}

async function saveSaBankDetails() {
  const fv = id => document.getElementById(id)?.value?.trim();
  const name      = fv('saBankName');
  const holder    = fv('saBankHolder');
  const number    = fv('saBankNumber');
  const branch    = fv('saBankBranch');
  const type      = fv('saBankType') || 'current';
  const proofFile = document.getElementById('saBankProof')?.files?.[0] || null;

  if (!name || !holder || !number) { Toast.warn('Please fill in bank name, account holder, and account number'); return; }
  const sa = PORTAL.subAccounts.find(s => s.id === _saBankSaId);
  const hasExisting = !!(sa?.sa_bank_number);
  if (!proofFile && !hasExisting) { Toast.warn('Please attach proof of bank account (statement or confirmation letter)'); return; }

  try {
    let proofData = null;
    if (proofFile) {
      proofData = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload  = e => resolve(e.target.result);
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.readAsDataURL(proofFile);
      });
    }

    await API._fetch('PATCH', `tables/sub_accounts/${_saBankSaId}`, {
      sa_bank_name:   name,
      sa_bank_holder: holder,
      sa_bank_number: number,
      sa_bank_branch: branch,
      sa_bank_type:   type,
      sa_bank_status: 'pending',
    });
    if (sa) { Object.assign(sa, { sa_bank_name: name, sa_bank_holder: holder, sa_bank_number: number, sa_bank_branch: branch, sa_bank_type: type, sa_bank_status: 'pending' }); }

    const maskedNum = number.slice(-4).padStart(number.length, '•');
    const investorId   = PORTAL.investor?.id;
    const investorName = `${PORTAL.investor?.first_name || ''} ${PORTAL.investor?.last_name || ''}`.trim();

    if (proofData) await API.kyc.create({
      investor_id:    investorId,
      investor_name:  investorName || undefined,
      doc_type:       'proof_of_bank',
      status:         'pending',
      file_name:      proofFile.name,
      file_data:      proofData,
      notes:          `Sub-account banking: ${sa?.name || _saBankSaId} — ${name} ${maskedNum}`,
    }).catch(e => console.warn('[saBankDetails] KYC doc failed:', e.message));

    Modal.close('saBankModal');
    Toast.success('Banking details submitted — the admin team will verify within 1–2 business days.');
    await loadSubAccounts();
  } catch (err) {
    Toast.error('Failed to save banking details');
    console.error(err);
  }
}

function _renderBankDetailsPanel() {
  const panel = document.getElementById('bankDetailsPanel');
  if (!panel) return;
  const inv = PORTAL.investor;
  if (!inv) return;

  const statusMap = {
    none:     { label: 'Not added',           cls: 'badge--grey'   },
    pending:  { label: 'Pending verification', cls: 'badge--yellow' },
    approved: { label: 'Verified',             cls: 'badge--green'  },
    rejected: { label: 'Rejected',             cls: 'badge--red'    },
  };
  const s = statusMap[inv.bank_account_status] || statusMap.none;

  if (!inv.bank_account_number) {
    panel.innerHTML = `
      <div style="color:var(--text-muted);font-size:0.82rem;margin-bottom:12px">No bank account linked yet. Add your details to enable withdrawals.</div>
      <button class="btn btn--primary btn--full" onclick="openBankDetailsModal()">
        <i class="fa-solid fa-plus"></i> Add Bank Account
      </button>`;
    return;
  }

  const masked = inv.bank_account_number ? '••••••' + String(inv.bank_account_number).slice(-4) : '—';
  panel.innerHTML = `
    <div class="info-list">
      <div class="info-row"><span class="info-row__label">Bank</span><span class="info-row__value">${inv.bank_name || '—'}</span></div>
      <div class="info-row"><span class="info-row__label">Account Holder</span><span class="info-row__value">${inv.bank_account_holder || '—'}</span></div>
      <div class="info-row"><span class="info-row__label">Account Number</span><span class="info-row__value">${masked}</span></div>
      <div class="info-row"><span class="info-row__label">Branch Code</span><span class="info-row__value">${inv.bank_branch_code || '—'}</span></div>
      <div class="info-row"><span class="info-row__label">Account Type</span><span class="info-row__value" style="text-transform:capitalize">${inv.bank_account_type || '—'}</span></div>
      <div class="info-row"><span class="info-row__label">Verification Status</span><span class="info-row__value"><span class="badge ${s.cls}">${s.label}</span></span></div>
    </div>
    ${inv.bank_account_notes ? `<div style="margin-top:10px;font-size:0.78rem;color:var(--text-muted);background:rgba(239,68,68,0.06);border-radius:8px;padding:8px 12px">${_esc(inv.bank_account_notes)}</div>` : ''}
  `;
}

function openBankDetailsModal() {
  const inv = PORTAL.investor;
  if (inv) {
    document.getElementById('bdBankName').value       = inv.bank_name || '';
    document.getElementById('bdAccountType').value    = inv.bank_account_type || 'current';
    document.getElementById('bdAccountHolder').value  = inv.bank_account_holder || '';
    document.getElementById('bdAccountNumber').value  = inv.bank_account_number || '';
    document.getElementById('bdBranchCode').value     = inv.bank_branch_code || '';
  }
  const proofEl = document.getElementById('bdProofFile');
  if (proofEl) proofEl.value = '';
  Modal.open('bankDetailsModal');
}

async function saveBankDetails() {
  const bank_name            = document.getElementById('bdBankName').value.trim();
  const bank_account_type    = document.getElementById('bdAccountType').value;
  const bank_account_holder  = document.getElementById('bdAccountHolder').value.trim();
  const bank_account_number  = document.getElementById('bdAccountNumber').value.trim();
  const bank_branch_code     = document.getElementById('bdBranchCode').value.trim();
  const proofFile            = document.getElementById('bdProofFile')?.files?.[0] || null;

  if (!bank_name || !bank_account_holder || !bank_account_number || !bank_branch_code) {
    Toast.error('Please fill in all required fields'); return;
  }
  // Proof is required for first-time submission; optional when updating existing details
  const hasExistingBank = !!(PORTAL.investor?.bank_account_number);
  if (!proofFile && !hasExistingBank) {
    Toast.error('Please attach a proof of bank account'); return;
  }

  const investorId = PORTAL.investor?.id || DEMO_INVESTOR_ID;
  const investorName = `${PORTAL.investor?.first_name || ''} ${PORTAL.investor?.last_name || ''}`.trim();
  try {
    // Read the proof of bank file as a base64 data URL so admin can view & approve it
    let proofData = null;
    if (proofFile) {
      proofData = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload  = e => resolve(e.target.result);
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.readAsDataURL(proofFile);
      });
    }

    const bankPatch = {
      bank_name,
      bank_account_holder,
      bank_account_number,
      bank_branch_code,
      bank_account_type,
      bank_account_status: 'pending',
      bank_account_notes: null,
    };
    const updated = await API._fetch('PATCH', `tables/investors/${investorId}`, bankPatch);
    if (PORTAL.investor) Object.assign(PORTAL.investor, updated);

    // Create a KYC document entry only when the investor attached a proof file
    const maskedAccNum = bank_account_number.slice(-4).padStart(bank_account_number.length, '•');
    if (proofData) await API.kyc.create({
      investor_id:   investorId,
      investor_name: investorName || undefined,
      doc_type:      'proof_of_bank',
      status:        'pending',
      file_name:     proofFile.name,
      file_data:     proofData,
      notes:         `Bank account submitted: ${bank_name} — ${maskedAccNum}`,
    }).catch(e => console.warn('[bank details] KYC doc failed:', e.message));

    _renderBankDetailsPanel();
    Toast.success('Bank details saved! The admin team will verify them within 1–2 business days.');
    Modal.close('bankDetailsModal');
  } catch (e) {
    Toast.error('Failed to save bank details. Please try again.');
    console.error(e);
  }
}

function openSaWithdrawal(saId) {
  _saWithdrawalId = saId;
  const content = document.getElementById('withdrawalModalContent');
  const footer  = document.getElementById('withdrawalModalFooter');
  const sa      = (PORTAL.subAccounts || []).find(s => s.id === saId);
  if (!sa) { Toast.error('Sub-account not found'); return; }
  const balance = parseFloat(sa.wallet_balance || 0);

  if (sa.kyc_status !== 'approved') {
    content.innerHTML = `
      <div style="text-align:center;padding:20px 0">
        <i class="fa-solid fa-shield-halved" style="font-size:2.5rem;color:#656565;margin-bottom:16px"></i>
        <p style="font-size:0.9rem;font-weight:700;color:#1a1a1a;margin-bottom:8px">FICA verification required</p>
        <p style="font-size:0.85rem;color:var(--text-muted);margin-bottom:16px">${sa.name} needs completed FICA/KYC before withdrawals. Upload the required documents from the sub-account details page.</p>
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  if (!sa.sa_bank_number) {
    content.innerHTML = `
      <div style="text-align:center;padding:20px 0">
        <i class="fa-solid fa-building-columns" style="font-size:2.5rem;color:#9ca3af;margin-bottom:16px"></i>
        <p style="font-size:0.9rem;color:var(--text-muted);margin-bottom:16px">You need to add a verified bank account to ${sa.name} before withdrawing.</p>
        <button class="btn btn--primary" onclick="Modal.close('withdrawalModal');openSaBankDetails('${sa.id}')"><i class="fa-solid fa-plus"></i> Add Bank Account</button>
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  if (sa.sa_bank_status !== 'approved') {
    content.innerHTML = `
      <div style="text-align:center;padding:20px 0">
        <i class="fa-solid fa-clock" style="font-size:2.5rem;color:#fec24f;margin-bottom:16px"></i>
        <p style="font-size:0.9rem;color:var(--text-muted)">${sa.sa_bank_status === 'pending' ? 'The bank account for ' + sa.name + ' is pending verification. Withdrawals will be available once approved.' : 'Bank account not verified. Please update bank details.'}</p>
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  const pendingWithdrawal = (PORTAL.transactions || []).find(t => t.sub_account_id === saId && t.type === 'withdrawal' && t.status === 'pending');
  if (pendingWithdrawal) {
    content.innerHTML = `
      <div style="padding:14px 16px;border-radius:14px;background:rgba(47,140,155,0.08);border:1px solid rgba(47,140,155,0.18)">
        <div style="font-size:0.92rem;font-weight:800;color:#1a1a1a">A withdrawal for ${sa.name} is already in progress.</div>
        <div style="font-size:0.8rem;color:var(--text-muted);margin-top:4px;line-height:1.55">${Utils.rand(Math.abs(parseFloat(pendingWithdrawal.amount)||0))} was requested on ${Utils.date(Utils.txnDate(pendingWithdrawal))}. Most payouts land within 1–2 business days.</div>
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  if (balance < 50) {
    content.innerHTML = `
      <div style="text-align:center;padding:20px 0">
        <i class="fa-solid fa-wallet" style="font-size:2.5rem;color:#9ca3af;margin-bottom:16px"></i>
        <p style="font-size:0.9rem;color:var(--text-muted)">The available balance for ${sa.name} is <strong>${Utils.rand(balance)}</strong>. The minimum withdrawal is R50.</p>
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  const masked = '••••••' + String(sa.sa_bank_number).slice(-4);
  const quickAmounts = [0.25, 0.5, 1].map(r => Math.floor((balance * r) / 10) * 10).filter(v => v >= 50);
  content.innerHTML = `
    <div style="margin-bottom:10px;padding:8px 12px;border-radius:8px;background:rgba(237,165,255,0.08);border:1px solid rgba(237,165,255,0.2);font-size:0.8rem;color:var(--text-muted)">
      <i class="fa-solid fa-folder-open" style="color:#eda5ff;margin-right:6px"></i>Withdrawing from <strong>${Utils.esc ? Utils.esc(sa.name) : sa.name}</strong>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px">
      <div style="padding:12px 14px;border-radius:12px;background:#F8FAFC;border:1px solid rgba(0,0,0,0.06)">
        <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:.06em;color:#9ca3af;font-weight:800">Available now</div>
        <div style="font-size:1.08rem;font-weight:900;color:#1a1a1a;margin-top:4px">${Utils.rand(balance)}</div>
      </div>
      <div style="padding:12px 14px;border-radius:12px;background:#F8FAFC;border:1px solid rgba(0,0,0,0.06)">
        <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:.06em;color:#9ca3af;font-weight:800">Destination</div>
        <div style="font-size:0.88rem;font-weight:800;color:#1a1a1a;margin-top:6px">${sa.sa_bank_name || ''} ${masked}</div>
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">Withdrawal Amount (R) <span style="color:#ef4444">*</span></label>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
        ${quickAmounts.map(v => `<button type="button" class="btn btn--secondary btn--sm" onclick="document.getElementById('wdAmount').value='${v}';_withdrawCalcSa(${balance})">${v >= balance ? 'All available' : Utils.rand(v)}</button>`).join('')}
      </div>
      <input type="number" class="form-input" id="wdAmount" placeholder="e.g. ${balance.toFixed(0)}" min="50" max="${balance.toFixed(2)}" oninput="_withdrawCalcSa(${balance})" />
      <div style="font-size:0.75rem;color:var(--text-muted);margin-top:4px">Maximum: ${Utils.rand(balance)} · Minimum: R50</div>
    </div>
    <div id="wdCalcBox" style="display:none;margin-top:4px"></div>
    <div class="info-box" style="background:rgba(254,194,79,0.06);border:1px solid rgba(254,194,79,0.2);border-radius:10px;padding:12px 14px;font-size:0.8rem;color:var(--text-muted);margin-top:12px;line-height:1.6">
      <i class="fa-solid fa-shield-halved" style="color:#fec24f"></i>
      Funds are sent only to the verified bank account on file for this sub-account. Requests are reviewed within 1–2 business days.
    </div>`;
  footer.style.display = '';
  Modal.open('withdrawalModal');
}

function _withdrawCalcSa(balance) {
  const amount = parseFloat(document.getElementById('wdAmount')?.value || 0);
  const box    = document.getElementById('wdCalcBox');
  if (!box) return;
  if (!amount || amount <= 0) { box.style.display = 'none'; return; }
  if (amount > balance) {
    box.style.display = '';
    box.innerHTML = `<div style="color:#ef4444;font-size:0.8rem"><i class="fa-solid fa-triangle-exclamation"></i> Amount exceeds available balance of ${Utils.rand(balance)}</div>`;
    return;
  }
  if (amount < 50) {
    box.style.display = '';
    box.innerHTML = `<div style="color:#ef4444;font-size:0.8rem"><i class="fa-solid fa-triangle-exclamation"></i> Minimum withdrawal is R50</div>`;
    return;
  }
  box.style.display = '';
  box.innerHTML = `
    <div style="padding:10px 12px;border-radius:10px;background:#F8FAFC;border:1px solid rgba(0,0,0,0.06)">
      <div class="info-row" style="padding:0 0 6px"><span class="info-row__label">You will receive</span><span class="info-row__value" style="font-weight:800;color:#1a1a1a">${Utils.rand(amount)}</span></div>
      <div class="info-row" style="padding:6px 0;border-top:1px solid rgba(0,0,0,0.06)"><span class="info-row__label">Remaining in sub-account wallet</span><span class="info-row__value text-gold">${Utils.rand(balance - amount)}</span></div>
    </div>`;
}

function openWithdrawalModal() {
  _saWithdrawalId = null;
  const content  = document.getElementById('withdrawalModalContent');
  const footer   = document.getElementById('withdrawalModalFooter');
  const inv      = PORTAL.investor;
  const balance  = parseFloat(inv?.wallet_balance || 0);
  const status   = inv?.bank_account_status;
  const pendingWithdrawal = (PORTAL.transactions || []).find(t => t.type === 'withdrawal' && t.status === 'pending');
  SVC.track('svc_withdrawal_modal_opened', { wallet_balance_bucket: _amtBucket(balance), has_bank_account: !!(inv?.bank_account_number) });

  if (!_isInvestorFicaApproved(inv)) {
    content.innerHTML = `
      <div style="text-align:center;padding:20px 0">
        <i class="fa-solid fa-shield-halved" style="font-size:2.5rem;color:#656565;margin-bottom:16px"></i>
        <p style="font-size:0.9rem;font-weight:700;color:#1a1a1a;margin-bottom:8px">FICA verification required</p>
        <p style="font-size:0.85rem;color:var(--text-muted);margin-bottom:16px">You need to complete FICA/KYC verification before you can withdraw funds. You can still top up your wallet and invest in the meantime.</p>
        <button class="btn btn--primary" onclick="Modal.close('withdrawalModal');navigate('profile', document.querySelector('[data-view=profile]'));openKycUploadModal()"><i class="fa-solid fa-upload"></i> Complete FICA/KYC</button>
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  if (!inv?.bank_account_number) {
    content.innerHTML = `
      <div style="text-align:center;padding:20px 0">
        <i class="fa-solid fa-building-columns" style="font-size:2.5rem;color:#9ca3af;margin-bottom:16px"></i>
        <p style="font-size:0.9rem;color:var(--text-muted);margin-bottom:16px">You need to add a verified bank account before you can withdraw funds.</p>
        <button class="btn btn--primary" onclick="Modal.close('withdrawalModal');openBankDetailsModal()"><i class="fa-solid fa-plus"></i> Add Bank Account</button>
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  if (status !== 'approved') {
    const pending = status === 'pending';
    content.innerHTML = `
      <div style="text-align:center;padding:20px 0">
        <i class="fa-solid fa-clock" style="font-size:2.5rem;color:#fec24f;margin-bottom:16px"></i>
        <p style="font-size:0.9rem;color:var(--text-muted)">${pending ? 'Your bank account is pending verification by our team. Withdrawals will be available once approved.' : 'Your bank account has not been verified. Please update your bank details.'}</p>
        ${!pending ? `<button class="btn btn--secondary mt-12" onclick="Modal.close('withdrawalModal');openBankDetailsModal()"><i class="fa-solid fa-pen"></i> Update Bank Details</button>` : ''}
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  if (pendingWithdrawal) {
    content.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:14px;padding:8px 0">
        <div style="padding:14px 16px;border-radius:14px;background:rgba(47,140,155,0.08);border:1px solid rgba(47,140,155,0.18)">
          <div style="font-size:0.92rem;font-weight:800;color:#1a1a1a">A withdrawal is already in progress.</div>
          <div style="font-size:0.8rem;color:var(--text-muted);margin-top:4px;line-height:1.55">${Utils.rand(Math.abs(parseFloat(pendingWithdrawal.amount) || 0))} was requested on ${Utils.date(Utils.txnDate(pendingWithdrawal))}. Most payouts land within 1–2 business days.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn--secondary" onclick="Modal.close('withdrawalModal');navigate('support', document.querySelector('[data-view=support]'))"><i class="fa-solid fa-headset"></i> Contact support</button>
          <button class="btn btn--primary" onclick="Modal.close('withdrawalModal')"><i class="fa-solid fa-check"></i> Got it</button>
        </div>
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  if (balance < 50) {
    content.innerHTML = `
      <div style="text-align:center;padding:20px 0">
        <i class="fa-solid fa-wallet" style="font-size:2.5rem;color:#9ca3af;margin-bottom:16px"></i>
        <p style="font-size:0.9rem;color:var(--text-muted);margin-bottom:12px">Your available balance is <strong>${Utils.rand(balance)}</strong>. The minimum withdrawal is R50.</p>
        <button class="btn btn--secondary" onclick="Modal.close('withdrawalModal');openTopUpModal()"><i class="fa-solid fa-plus"></i> Top up instead</button>
      </div>`;
    footer.style.display = 'none';
    Modal.open('withdrawalModal');
    return;
  }

  const masked = '••••••' + String(inv.bank_account_number).slice(-4);
  const quickAmounts = [0.25, 0.5, 1].map(r => Math.floor((balance * r) / 10) * 10).filter(v => v >= 50);
  content.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px">
      <div style="padding:12px 14px;border-radius:12px;background:#F8FAFC;border:1px solid rgba(0,0,0,0.06)">
        <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:.06em;color:#9ca3af;font-weight:800">Available now</div>
        <div style="font-size:1.08rem;font-weight:900;color:#1a1a1a;margin-top:4px">${Utils.rand(balance)}</div>
      </div>
      <div style="padding:12px 14px;border-radius:12px;background:#F8FAFC;border:1px solid rgba(0,0,0,0.06)">
        <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:.06em;color:#9ca3af;font-weight:800">Destination</div>
        <div style="font-size:0.88rem;font-weight:800;color:#1a1a1a;margin-top:6px">${inv.bank_name} ${masked}</div>
      </div>
      <div style="padding:12px 14px;border-radius:12px;background:#F8FAFC;border:1px solid rgba(0,0,0,0.06)">
        <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:.06em;color:#9ca3af;font-weight:800">Expected timing</div>
        <div style="font-size:0.88rem;font-weight:800;color:#1a1a1a;margin-top:6px">1–2 business days</div>
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">Withdrawal Amount (R) <span style="color:#ef4444">*</span></label>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
        ${quickAmounts.map(v => `<button type="button" class="btn btn--secondary btn--sm" onclick="document.getElementById('wdAmount').value='${v}';_withdrawCalc()">${v >= balance ? 'All available' : Utils.rand(v)}</button>`).join('')}
      </div>
      <input type="number" class="form-input" id="wdAmount" placeholder="e.g. ${balance.toFixed(0)}" min="50" max="${balance.toFixed(2)}" oninput="_withdrawCalc()" />
      <div style="font-size:0.75rem;color:var(--text-muted);margin-top:4px">Maximum: ${Utils.rand(balance)} · Minimum: R50</div>
    </div>
    <div id="wdCalcBox" style="display:none;margin-top:4px"></div>
    <div class="info-box" style="background:rgba(254,194,79,0.06);border:1px solid rgba(254,194,79,0.2);border-radius:10px;padding:12px 14px;font-size:0.8rem;color:var(--text-muted);margin-top:12px;line-height:1.6">
      <i class="fa-solid fa-shield-halved" style="color:#fec24f"></i>
      We only send withdrawals to your verified bank account. Requests submitted now are queued for the next finance run and you can track follow-up in Support if needed.
    </div>`;
  footer.style.display = '';
  Modal.open('withdrawalModal');
}

function _withdrawCalc() {
  const balance  = parseFloat(PORTAL.investor?.wallet_balance || 0);
  const amount   = parseFloat(document.getElementById('wdAmount')?.value || 0);
  const box      = document.getElementById('wdCalcBox');
  if (!box) return;
  if (!amount || amount <= 0) { box.style.display = 'none'; return; }

  if (amount > balance) {
    box.style.display = '';
    box.innerHTML = `<div style="color:#ef4444;font-size:0.8rem"><i class="fa-solid fa-triangle-exclamation"></i> Amount exceeds available balance of ${Utils.rand(balance)}</div>`;
    return;
  }
  if (amount < 50) {
    box.style.display = '';
    box.innerHTML = `<div style="color:#ef4444;font-size:0.8rem"><i class="fa-solid fa-triangle-exclamation"></i> Minimum withdrawal is R50</div>`;
    return;
  }
  const remaining = balance - amount;
  box.style.display = '';
  box.innerHTML = `
    <div style="padding:10px 12px;border-radius:10px;background:#F8FAFC;border:1px solid rgba(0,0,0,0.06)">
      <div class="info-row" style="padding:0 0 6px"><span class="info-row__label">You will receive</span><span class="info-row__value" style="font-weight:800;color:#1a1a1a">${Utils.rand(amount)}</span></div>
      <div class="info-row" style="padding:6px 0;border-top:1px solid rgba(0,0,0,0.06)"><span class="info-row__label">Remaining in wallet</span><span class="info-row__value text-gold">${Utils.rand(remaining)}</span></div>
      <div style="font-size:0.74rem;color:var(--text-muted);margin-top:8px">Estimated payout window: 1–2 business days after finance review.</div>
    </div>`;
}

async function confirmWithdrawal() {
  const amount = parseFloat(document.getElementById('wdAmount')?.value || 0);
  const btn    = document.getElementById('withdrawalConfirmBtn');

  if (_saWithdrawalId) {
    const sa      = (PORTAL.subAccounts || []).find(s => s.id === _saWithdrawalId);
    const balance = parseFloat(sa?.wallet_balance || 0);
    if (!amount || amount < 50) { Toast.error('Minimum withdrawal is R50'); return; }
    if (amount > balance)       { Toast.error('Amount exceeds available balance'); return; }
    if (btn) { btn.disabled = true; btn.textContent = 'Processing…'; }
    try {
      const result = await API._fetch('POST', 'withdrawals/request', {
        amount,
        sub_account_id:      _saWithdrawalId,
        bank_account_number: sa.sa_bank_number || undefined,
        bank_name:           sa.sa_bank_name   || undefined,
      });
      Toast.success('Withdrawal request submitted! Funds will be sent within 1–2 business days.');
      Modal.close('withdrawalModal');
      _saWithdrawalId = null;
      await loadPortalData();
    } catch (e) {
      Toast.error(e.message || 'Withdrawal failed. Please try again.');
      console.error(e);
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Request Withdrawal'; }
    }
    return;
  }

  const balance = parseFloat(PORTAL.investor?.wallet_balance || 0);
  if (!amount || amount < 50) { Toast.error('Minimum withdrawal is R50'); return; }
  if (amount > balance)       { Toast.error('Amount exceeds available balance'); return; }

  if (btn) { btn.disabled = true; btn.textContent = 'Processing…'; }

  try {
    const result = await API._fetch('POST', 'withdrawals/request', {
      amount,
      bank_account_number: PORTAL.investor?.bank_account_number || undefined,
      bank_name:           PORTAL.investor?.bank_name           || undefined,
    });
    SVC.track('svc_withdrawal_requested', { amount, amount_bucket: _amtBucket(amount), currency: 'ZAR', reference: result.reference });
    Toast.success('Withdrawal request submitted! Funds will be sent within 1–2 business days.');
    Modal.close('withdrawalModal');
    await loadPortalData();
    loadWallet();
  } catch (e) {
    SVC.error('withdrawal', e.message);
    Toast.error(e.message || 'Withdrawal failed. Please try again.');
    console.error(e);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Request Withdrawal'; }
  }
}

async function generateTaxCertificate(yearArg) {
  /* THE SAME DOCUMENT THE CONSOLE PRODUCES.
   *
   * This used to build its own certificate from whatever the browser had
   * cached, and it was wrong in the two ways the console's copy had already
   * been corrected for: it counted `payout` as income — a payout is the
   * client's capital coming back PLUS the return on it, so returned capital
   * was declared as taxable earnings — and it windowed the tax year on
   * created_at, which on a migrated ledger is one import timestamp across
   * every row.
   *
   * It now asks the server for the same payload the console reads and renders
   * it with the same builder. A client and a staff member looking at the same
   * tax year cannot be shown different figures, or a different document.
   *
   * The realised return still comes from the POOL's posted rate, which is the
   * part a client-side rebuild cannot get right: investments.actual_return
   * defaults to 0 rather than NULL, so anything reading it directly reports
   * R 0,00 against every matured holding. */
  if (!PORTAL.investor) { Toast.error('Portfolio data still loading — please wait'); return; }

  /* A year may be passed in. The statement archive's certificate buttons name
     the year on the button and have no picker to read, and they used to call
     a SECOND implementation of this document — see _downloadTaxCert, now
     gone. One function, one document, whoever asks. */
  const taxYearEl = document.getElementById('taxYearSelect');
  const taxYear = Number.isFinite(yearArg) ? yearArg
                : taxYearEl ? parseInt(taxYearEl.value, 10) : NaN;
  /* Second line of defence. The picker is emptied and the buttons disabled for
     a client with no completed tax year, but a disabled button is a UI state
     and this is the function that would build the document. */
  if (!Number.isFinite(taxYear)) {
    Toast.info('Your first tax certificate will be available once your first full tax year has ended.');
    return;
  }

  let data;
  try {
    data = await API._fetch('GET', `statements/income-reference/${taxYear}`);
  } catch (err) {
    Toast.error('Could not generate your income reference: ' + (err.message || 'please try again'));
    return;
  }

  /* Parked on PORTAL rather than in a module-level variable: portal-core.js
     carries no top-level state, because the file is shared by two bundles and
     a second declaration of the same name is a redeclaration error. */
  PORTAL._lastTaxCertHTML = SVCDocs.incomeReferenceHTML(data);
  PORTAL._lastTaxCert     = data;

  SVC.track('svc_tax_cert_generated', { tax_year: taxYear });
  SVCDocs.openIncomeReference(data);
}

/* ── IT3(b) jsPDF download ── */
function downloadTaxCertPDF(htmlContent) {
  const lib = (window.jspdf && window.jspdf.jsPDF) ? window.jspdf.jsPDF
            : (window.jsPDF) ? window.jsPDF : null;
  if (!lib) { Toast.error('PDF library not loaded — please refresh and try again.'); return; }
  const div = document.createElement('div');
  div.style.cssText = 'position:fixed;left:-9999px;top:0;width:740px;background:#fff';
  document.body.appendChild(div);
  div.innerHTML = htmlContent;
  const doc = new lib({ unit: 'mm', format: 'a4' });
  doc.html(div, {
    callback: async d => {
      svcDeliverToast(await svcDeliverFile(
        d.output('blob'), 'SVC-IT3b-' + new Date().getFullYear() + '.pdf',
        'Tax certificate'), 'Tax certificate');
      document.body.removeChild(div);
      SVC.track('svc_pdf_downloaded', { doc_type: 'tax_certificate_it3b' });
    },
    x: 10, y: 10, width: 190, windowWidth: 740,
  });
}

/* ═══════════════════════════════════════════════════════════════════════
   REPLACING A TWO-FACTOR KEY

   Until 21 December 2026 this portal drew the setup QR code by asking an
   outside service for it, so every client's key was sent out (the comment
   in _draw2FAQr has the detail). A key that has been sent cannot be called
   back. The server knows which clients hold one — /auth/2fa/status answers
   resetDue — and this asks them to replace it.

   It ASKS. Nothing is locked: a client can say "later", and is asked again
   the next day and shown a notice on their profile until it is done.
   Whether to insist is a decision for the directors, not for this file.

   Everything here is built by script and shown in the two-factor dialog
   both pages already have, on purpose: the app carries its own copy of the
   portal page, and markup added to one page is markup the other never gets.
   ═══════════════════════════════════════════════════════════════════════ */

/* The dialog's heading. It is fixed text in both pages, written for first
   setup; the replacement needs its own. */
function _tfaModalTitle(title, sub) {
  const head = document.querySelector('#twoFAModal .modal__title');
  if (!head) return;
  head.textContent = title;
  const under = head.nextElementSibling;
  if (under) under.textContent = sub || '';
}

function _tfaLaterKey() { return 'svc_2fa_reset_later'; }
function _tfaToday() { return new Date().toISOString().slice(0, 10); }

/* The notice on the profile, above the two-factor row. There until it is done. */
function _render2FAResetNotice(due) {
  const existing = document.getElementById('twoFAResetNotice');
  if (!due) { if (existing) existing.remove(); return; }
  if (existing) return;
  const anchor = document.getElementById('twoFAStatusText');
  const row = anchor && anchor.parentElement && anchor.parentElement.parentElement && anchor.parentElement.parentElement.parentElement;
  if (!row || !row.parentElement) return;
  const box = document.createElement('div');
  box.id = 'twoFAResetNotice';
  box.setAttribute('role', 'status');
  box.style.cssText = 'padding:12px 14px;border-radius:8px;border:1px solid #ff9b0c;background:rgba(255,155,12,0.07);overflow:visible';
  box.innerHTML = `
    <div style="font-size:0.84rem;font-weight:700;color:#303030;margin-bottom:4px"><i class="fa-solid fa-rotate" style="color:#ff9b0c;margin-right:6px"></i>Please set up two-factor again</div>
    <div style="font-size:0.76rem;color:#656565;line-height:1.5;margin-bottom:10px">The key behind your two-factor codes was set up in a way we have since made safer. It takes about a minute, and two-factor stays on while you do it.</div>
    <button class="btn btn--primary btn--sm" onclick="open2FAReplaceModal()"><i class="fa-solid fa-shield-halved"></i> Set up two-factor again</button>`;
  row.parentElement.insertBefore(box, row);
}

/* The key, for somebody who cannot or would rather not scan — and a button
   that copies it. Typing thirty-two characters of capitals and digits from
   one screen into another is where setting up two-factor goes wrong, and on
   a phone the authenticator app is on the SAME screen, so there is nothing
   to scan with at all: the client has to switch apps and paste.

   One block for first setup and for replacing a key, so the two cannot
   drift. The element named `id` holds the key and nothing else. */
function _tfaKeyBlock(id, secret) {
  return `
      <div style="font-size:0.72rem;color:#656565;margin-bottom:4px">Or enter this key manually:</div>
      <div id="${id}" style="font-family:monospace;font-size:0.85rem;font-weight:700;background:rgba(0,0,0,0.035);padding:8px 14px;border-radius:8px;letter-spacing:0.08em;word-break:break-all;user-select:all;-webkit-user-select:all">${Utils.esc(secret)}</div>
      <button type="button" class="btn btn--secondary btn--sm" style="margin-top:8px" onclick="_tfaCopyKey('${id}', this)"><i class="fa-regular fa-copy"></i> <span>Copy key</span></button>
      <div id="${id}Hint" role="status" style="display:none;font-size:0.72rem;color:#656565;margin-top:6px"></div>`;
}

/* Copies the key shown in `id`. Only ever WRITES to the clipboard: the
   shared copier reads back what it wrote where it can, to check it, and in
   a browser that read is what brings up "allow this site to see your
   clipboard?" — the wrong question to put to somebody in the middle of a
   security step. So it is handed a clipboard that can only write.

   If nothing can copy, the key is selected instead, so the phone's or the
   browser's own "Copy" is one tap away, and the client is told so. */
async function _tfaCopyKey(id, btn) {
  const el = document.getElementById(id);
  const key = el ? el.textContent.trim() : '';
  if (!key) return false;
  const hint = document.getElementById(id + 'Hint');
  const say = t => { if (hint) { hint.textContent = t; hint.style.display = 'block'; } };
  const real = (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') ? navigator.clipboard : null;
  let copied = false;
  try { copied = await svcCopyToClipboard(key, real ? { clipboard: { writeText: t => real.writeText(t) } } : {}); } catch (_) { copied = false; }
  if (copied) {
    const label = btn && btn.querySelector('span');
    if (label) { label.textContent = 'Copied'; setTimeout(() => { label.textContent = 'Copy key'; }, 2500); }
    say('Copied. In your authenticator app choose “Enter a setup key” and paste it.');
    return true;
  }
  try {
    const range = document.createRange(); range.selectNodeContents(el);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
  } catch (_) {}
  say('We could not copy it for you. The key is selected — press and hold it (or Ctrl+C) and choose Copy.');
  return false;
}

/* Is a dialog, or the guided tour, on the screen right now? */
function _svcDialogOpen() {
  if (document.querySelector('.modal-overlay.open, .modal-overlay.active')) return true;
  const tour = document.getElementById('tourOverlay');
  return !!(tour && tour.style.display === 'block');
}

/* Asked once when the portal opens — not on every refresh of the status —
   and not again the same day once they have said "later".

   NEVER ON TOP OF ANOTHER DIALOG, and never under one. The portal opens
   several things by itself as it loads — the first-deposit prompt, the
   non-resident declaration, the tour — each on its own timer, none knowing
   about the others. This one waits until the screen has been clear for two
   looks running (about three seconds), so whatever was going to open has
   opened and been dealt with first. It keeps looking for ten minutes and
   then leaves it for the next visit; the notice on the profile is there
   either way. */
function _prompt2FAReset() {
  if (typeof PORTAL === 'undefined' || PORTAL._tfaResetAsked) return;
  PORTAL._tfaResetAsked = true;
  let later = null;
  try { later = localStorage.getItem(_tfaLaterKey()); } catch (_) {}
  if (later === _tfaToday()) return;
  let clear = 0, looks = 0;
  const look = () => {
    if (++looks > 400) return;
    clear = _svcDialogOpen() ? 0 : clear + 1;
    if (clear >= 2) return open2FAReplaceModal();
    setTimeout(look, 1500);
  };
  setTimeout(look, 1500);
}

function later2FAReplace() {
  try { localStorage.setItem(_tfaLaterKey(), _tfaToday()); } catch (_) {}
  Modal.close('twoFAModal');
}

/* Step 0 — what is being asked, and why, in plain words. */
function open2FAReplaceModal() {
  const body   = document.getElementById('twoFAModalBody');
  const footer = document.getElementById('twoFAModalFooter');
  if (!body || !footer) return;
  if (typeof PORTAL !== 'undefined') PORTAL._tfaReplace = null;
  _tfaModalTitle('Please set up two-factor again', 'About a minute — two-factor stays on throughout');
  body.innerHTML = `
    <div style="font-size:0.86rem;color:#303030;line-height:1.6">
      <p style="margin:0 0 12px">When you turned on two-factor authentication, the QR code you scanned was drawn for us by an outside service. That meant the key behind your codes was sent outside SV Capital.</p>
      <p style="margin:0 0 12px">We have changed this — the code is now drawn on your own device and goes nowhere — and to be safe we are asking you to replace the key with a new one.</p>
      <div style="padding:10px 14px;border-radius:8px;background:rgba(0,0,0,0.035);border:1px solid rgba(0,0,0,0.08);font-size:0.8rem;color:#656565">
        <strong style="color:#303030">You will need</strong> the authenticator app you use for SV Capital. You will type one code from it as it is now, scan a new QR code, then type one code from the new entry.
      </div>
    </div>`;
  footer.innerHTML = `
    <button class="btn btn--secondary" onclick="later2FAReplace()">Remind me later</button>
    <button class="btn btn--primary" onclick="_tfaReplaceStep1()"><i class="fa-solid fa-arrow-right"></i> Set it up again</button>`;
  Modal.open('twoFAModal');
}

/* Step 1 — a code from the key in use. */
function _tfaReplaceStep1(message) {
  const body   = document.getElementById('twoFAModalBody');
  const footer = document.getElementById('twoFAModalFooter');
  if (!body || !footer) return;
  _tfaModalTitle('Step 1 of 2 — confirm it is you', 'A code from your authenticator app as it is now');
  body.innerHTML = `
    <p style="font-size:0.84rem;color:#656565;margin:0 0 14px">Open your authenticator app and type the 6 digits it shows for <strong style="color:#303030">SV Capital</strong>.</p>
    <div class="form-group">
      <label class="form-label" for="tfaReplaceCurrent">Current code <span style="color:#ef4444">*</span></label>
      <input type="text" class="form-input" id="tfaReplaceCurrent" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" style="text-align:center;font-size:1.3rem;letter-spacing:0.2em;font-weight:700" onkeydown="if(event.key==='Enter')_tfaReplaceBegin()" />
      <div id="tfaReplaceError" style="${message ? '' : 'display:none;'}color:#ef4444;font-size:0.78rem;margin-top:6px">${message ? Utils.esc(message) : ''}</div>
    </div>
    <p style="font-size:0.74rem;color:#656565;margin:0">Lost the phone it was on? Close this, and sign in next time with one of your backup codes.</p>`;
  footer.innerHTML = `
    <button class="btn btn--secondary" onclick="later2FAReplace()">Remind me later</button>
    <button class="btn btn--primary" id="tfaReplaceBeginBtn" onclick="_tfaReplaceBegin()">Continue <i class="fa-solid fa-arrow-right"></i></button>`;
  const input = document.getElementById('tfaReplaceCurrent');
  if (input) setTimeout(() => input.focus(), 50);
}

async function _tfaReplaceBegin() {
  const code  = (document.getElementById('tfaReplaceCurrent')?.value || '').replace(/\s/g, '');
  const errEl = document.getElementById('tfaReplaceError');
  const say = t => { if (errEl) { errEl.textContent = t; errEl.style.display = 'block'; } };
  if (!/^\d{6}$/.test(code)) return say('Please enter the 6 digits.');
  const btn = document.getElementById('tfaReplaceBeginBtn');
  if (btn) btn.disabled = true;
  try {
    const data = await API._fetch('POST', 'auth/2fa/replace/begin', { token: code, localQr: true });
    PORTAL._tfaReplace = { ticket: data.ticket, secret: data.secret, label: data.label || '' };
    await _tfaReplaceStep2(data);
  } catch (e) {
    say(e.message || 'That code is not right — please try again.');
    if (btn) btn.disabled = false;
  }
}

/* Step 2 — the new key, drawn here, and a code from it. */
async function _tfaReplaceStep2(data) {
  const body   = document.getElementById('twoFAModalBody');
  const footer = document.getElementById('twoFAModalFooter');
  if (!body || !footer) return;
  _tfaModalTitle('Step 2 of 2 — add the new key', 'Scan it, then type the code it gives you');
  body.innerHTML = `
    <div style="text-align:center;margin-bottom:16px">
      <p style="font-size:0.84rem;color:#656565;margin:0 0 14px">In your authenticator app, <strong style="color:#303030">add a new account</strong> and scan this code. It will appear as a second SV Capital entry${data.label ? `, marked <strong style="color:#303030">${Utils.esc(data.label)}</strong>` : ''}.</p>
      <div id="qrCodeCanvas" style="display:inline-block;background:#fff;padding:14px;border-radius:12px;margin-bottom:12px"></div>
      ${_tfaKeyBlock('tfaReplaceKey', data.secret)}
    </div>
    <div class="form-group">
      <label class="form-label" for="tfaReplaceNew">Code from the NEW entry <span style="color:#ef4444">*</span></label>
      <input type="text" class="form-input" id="tfaReplaceNew" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="000000" style="text-align:center;font-size:1.3rem;letter-spacing:0.2em;font-weight:700" onkeydown="if(event.key==='Enter')_tfaReplaceComplete()" />
      <div id="tfaReplaceError" style="display:none;color:#ef4444;font-size:0.78rem;margin-top:6px"></div>
    </div>
    <p style="font-size:0.74rem;color:#656565;margin:0">Nothing has changed yet. Your current codes keep working until you finish this step.</p>`;
  footer.innerHTML = `
    <button class="btn btn--secondary" onclick="later2FAReplace()">Cancel</button>
    <button class="btn btn--primary" id="tfaReplaceDoBtn" onclick="_tfaReplaceComplete()"><i class="fa-solid fa-check"></i> Replace my key</button>`;
  if (data.uri) await _draw2FAQr(document.getElementById('qrCodeCanvas'), data.uri);
  else { const q = document.getElementById('qrCodeCanvas'); if (q) q.remove(); }
}

async function _tfaReplaceComplete() {
  const code  = (document.getElementById('tfaReplaceNew')?.value || '').replace(/\s/g, '');
  const errEl = document.getElementById('tfaReplaceError');
  const say = t => { if (errEl) { errEl.textContent = t; errEl.style.display = 'block'; } };
  const held = (typeof PORTAL !== 'undefined') && PORTAL._tfaReplace;
  if (!held) return _tfaReplaceStep1('Please start again.');
  if (!/^\d{6}$/.test(code)) return say('Please enter the 6 digits shown for the new entry.');
  const btn = document.getElementById('tfaReplaceDoBtn');
  if (btn) btn.disabled = true;
  let res;
  try {
    /* Asked for directly rather than through API._fetch, which throws away
       everything in a refusal but its message — and this one says whether
       the client can simply try another code or has to begin again. */
    const token = Auth.getToken();
    const r = await fetch((window.__SVC_API_BASE__ || '/api/') + 'auth/2fa/replace/complete', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ ticket: held.ticket, secret: held.secret, token: code }),
    });
    res = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (res.restart) { PORTAL._tfaReplace = null; return _tfaReplaceStep1(res.error || 'Please start again.'); }
      say(res.error || 'That code is not right — please try again.');
      if (btn) btn.disabled = false;
      return;
    }
  } catch (e) {
    say('We could not reach the server. Nothing has changed — please try again.');
    if (btn) btn.disabled = false;
    return;
  }
  const label = held.label;
  PORTAL._tfaReplace = null;
  /* Every other session was just ended; this is the token for this one. */
  if (res.token) { try { Auth.setToken(res.token); } catch (_) {} }
  try { localStorage.removeItem(_tfaLaterKey()); } catch (_) {}
  _tfaReplaceDone(res.recoveryCodes || [], label);
}

function _tfaReplaceDone(codes, label) {
  const body   = document.getElementById('twoFAModalBody');
  const footer = document.getElementById('twoFAModalFooter');
  if (!body || !footer) return;
  _tfaModalTitle('Your two-factor key has been replaced', 'Two things left to do');
  body.innerHTML = `
    <div style="font-size:0.84rem;color:#303030;line-height:1.55">
      <p style="margin:0 0 10px"><strong>1. Delete the old SV Capital entry</strong> from your authenticator app. It no longer works. Keep the one you have just added${label ? ` — it is marked <strong>${Utils.esc(label)}</strong>` : ' — it is the one whose code you typed a moment ago'}.</p>
      <p style="margin:0 0 10px"><strong>2. Save these new backup codes.</strong> Your old backup codes have stopped working. Each of these can be used once if you lose your authenticator.</p>
    </div>
    <div style="background:#f8f9fa;border-radius:10px;padding:14px;margin-bottom:12px;display:grid;grid-template-columns:1fr 1fr;gap:6px">
      ${codes.map(c => `<div style="font-family:monospace;font-size:0.88rem;font-weight:700;text-align:center;padding:6px 10px;background:#fff;border-radius:6px;border:1px solid #e5e7eb">${Utils.esc(c)}</div>`).join('')}
    </div>
    <p style="font-size:0.75rem;color:#ef4444;text-align:center;margin:0 0 8px"><i class="fa-solid fa-triangle-exclamation"></i> These codes will not be shown again.</p>
    <p style="font-size:0.74rem;color:#656565;text-align:center;margin:0">For your safety you have been signed out on every other device.</p>`;
  footer.innerHTML = `<button class="btn btn--primary btn--full" onclick="Modal.close('twoFAModal');load2FAStatus()"><i class="fa-solid fa-check"></i> I've saved my backup codes</button>`;
  /* Now, not only on that button: the dialog can also be closed by its
     cross, and the notice behind it must not go on asking for something
     that has been done. */
  load2FAStatus();
}

async function toggle2FA() {
  const enabled = await load2FAStatus();
  if (enabled) {
    document.getElementById('disable2FACode').value = '';
    Modal.open('disable2FAModal');
  } else {
    await open2FASetupModal();
  }
}

/* Draws the two-factor setup code into `el`, locally. Returns true if it
   drew one. Never builds an address from `uri` — see open2FASetupModal. */
async function _draw2FAQr(el, uri) {
  if (!el) return false;
  try {
    if (typeof QRCode === 'undefined' || typeof QRCode.toDataURL !== 'function') throw new Error('QR library not loaded');
    const url = await QRCode.toDataURL(uri, { width: 180, margin: 1, color: { dark: '#000000', light: '#ffffff' } });
    if (!/^data:image\//.test(url)) throw new Error('QR library returned something that is not an image');
    const img = document.createElement('img');
    img.src = url; img.width = 180; img.height = 180; img.alt = 'Two-factor setup code';
    img.style.cssText = 'border-radius:8px;display:block';
    el.replaceChildren(img);
    return true;
  } catch (_qrErr) {
    el.style.padding = '10px 14px';
    el.innerHTML = '<div style="font-size:0.78rem;color:#656565;max-width:220px">The code could not be drawn on this device. Type the key below into your authenticator app instead — it does the same thing.</div>';
    return false;
  }
}

async function open2FASetupModal() {
  const body   = document.getElementById('twoFAModalBody');
  const footer = document.getElementById('twoFAModalFooter');
  body.innerHTML = '<div style="text-align:center;padding:20px"><i class="fa-solid fa-spinner fa-spin" style="font-size:1.5rem;color:#fec24f"></i><p style="margin-top:10px;color:var(--text-muted);font-size:0.85rem">Generating your secret…</p></div>';
  footer.innerHTML = '';
  Modal.open('twoFAModal');
  try {
    /* localQr: this script draws the code on the device, so the server may
       give it the setup address. A caller that does not say so is given the
       key alone — see qrAddressFor in server/routes/auth.js. */
    const data = await API._fetch('POST', 'auth/2fa/setup', { localQr: true });
    _2faSecret = data.secret;
    _tfaModalTitle('Set Up Two-Factor Authentication', 'Protect your account with an authenticator app');
    body.innerHTML = `
      <div style="text-align:center;margin-bottom:18px">
        <p style="font-size:0.84rem;color:var(--text-muted);margin-bottom:14px">
          1. Install <strong>Google Authenticator</strong>, <strong>Authy</strong>, or any TOTP app.<br>
          2. Scan the QR code below, or enter the key manually.<br>
          3. Enter the 6-digit code to confirm setup.
        </p>
        <div id="qrCodeCanvas" style="display:inline-block;background:#fff;padding:14px;border-radius:12px;margin-bottom:12px"></div>
        ${_tfaKeyBlock('tfaSetupKey', data.secret)}
      </div>
      <div class="form-group">
        <label class="form-label">Verification Code <span style="color:#ef4444">*</span></label>
        <input type="text" class="form-input" id="totpVerifyInput" inputmode="numeric" maxlength="6" placeholder="000000" style="text-align:center;font-size:1.3rem;letter-spacing:0.2em;font-weight:700" />
        <div id="totpVerifyError" style="display:none;color:#ef4444;font-size:0.78rem;margin-top:6px"></div>
      </div>
    `;
    footer.innerHTML = `
      <button class="btn btn--secondary" onclick="Modal.close('twoFAModal')">Cancel</button>
      <button class="btn btn--primary" onclick="confirm2FASetup()"><i class="fa-solid fa-check"></i> Enable 2FA</button>
    `;
    /* The code is drawn HERE, on the client's own device, and nowhere else.
       What it encodes is the two-factor secret itself: whoever holds it can
       produce this client's codes for good.

       This used to fall back, when the QR library was missing, to an <img>
       whose address was an outside QR service with the whole secret in the
       query string — and the library was ALWAYS missing: the page asked a
       CDN for qrcode@1.5.3/build/qrcode.min.js, and that version was
       published without a build/ folder. So the fallback was the only path
       that ever ran. The library is now js/vendor/qrcode.js, served by us.
       If it still cannot draw, the client types the key in, which every
       authenticator app accepts. The secret is never put in an address. */
    _draw2FAQr(document.getElementById('qrCodeCanvas'), data.uri);
  } catch (e) {
    body.innerHTML = '<div style="color:#ef4444;text-align:center;padding:20px">Failed to generate 2FA secret. Please try again.</div>';
    Toast.error('Could not set up 2FA');
  }
}

async function confirm2FASetup() {
  const code  = (document.getElementById('totpVerifyInput')?.value || '').replace(/\s/g, '');
  const errEl = document.getElementById('totpVerifyError');
  if (!/^\d{6}$/.test(code)) {
    if (errEl) { errEl.textContent = 'Please enter your 6-digit code.'; errEl.style.display = 'block'; }
    return;
  }
  if (errEl) errEl.style.display = 'none';
  try {
    const result = await API._fetch('POST', 'auth/2fa/enable', { secret: _2faSecret, token: code });
    _2faSecret = null;
    // Show recovery codes before closing modal
    const body = document.getElementById('twoFAModalBody');
    const footer = document.getElementById('twoFAModalFooter');
    if (body) body.innerHTML = `
  <div style="text-align:center;margin-bottom:12px">
    <i class="fa-solid fa-shield-check" style="font-size:2rem;color:var(--green)"></i>
    <h3 style="margin:10px 0 4px;font-size:1rem">2FA Enabled!</h3>
    <p style="font-size:0.82rem;color:var(--text-muted);margin-bottom:16px">Save these backup codes somewhere safe. Each code can only be used once if you lose access to your authenticator app.</p>
  </div>
  <div style="background:#f8f9fa;border-radius:10px;padding:14px;margin-bottom:16px;display:grid;grid-template-columns:1fr 1fr;gap:6px">
    ${(result.recoveryCodes || []).map(c => `<div style="font-family:monospace;font-size:0.88rem;font-weight:700;text-align:center;padding:6px 10px;background:#fff;border-radius:6px;border:1px solid #e5e7eb">${c}</div>`).join('')}
  </div>
  <p style="font-size:0.75rem;color:#ef4444;text-align:center"><i class="fa-solid fa-triangle-exclamation"></i> These codes will not be shown again.</p>
`;
    if (footer) footer.innerHTML = `<button class="btn btn--primary btn--full" onclick="Modal.close('twoFAModal');load2FAStatus()"><i class="fa-solid fa-check"></i> I've saved my recovery codes</button>`;
  } catch (e) {
    if (errEl) { errEl.textContent = e.message || 'Invalid code — please try again.'; errEl.style.display = 'block'; }
  }
}

async function confirmDisable2FA() {
  const code  = (document.getElementById('disable2FACode')?.value || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) { Toast.error('Please enter your 6-digit authenticator code'); return; }
  try {
    await API._fetch('POST', 'auth/2fa/disable', { token: code });
    Toast.success('Two-factor authentication disabled.');
    Modal.close('disable2FAModal');
    await load2FAStatus();
  } catch (e) { Toast.error(e.message || 'Invalid code'); }
}

function openChangePasswordModal() {
  Toast.info('Use the Change Password option in your account settings.');
}

function renderOnboardingChecklist() {
  if (!PORTAL.investor) return;
  const inv = PORTAL.investor;

  const steps = [
    {
      id: 'fica',
      label: 'Complete your FICA verification',
      desc: 'Submit your ID document and proof of address.',
      done: inv.fica_status === 'approved',
      action: "navigate('profile', document.querySelector('[data-view=profile]'))",
      actionLabel: 'Go to KYC',
    },
    {
      id: 'wallet',
      label: 'Fund your wallet',
      desc: 'Make your first deposit to start investing.',
      done: Number(inv.wallet_balance || 0) > 0 || Number(inv.total_invested || 0) > 0,
      action: "navigate('wallet', document.querySelector('[data-view=wallet]'))",
      actionLabel: 'Fund Wallet',
    },
    {
      id: 'invest',
      label: 'Make your first investment',
      desc: 'Choose a pool and put your money to work.',
      done: Number(inv.total_invested || 0) > 0,
      action: "navigate('marketplace', document.querySelector('[data-view=marketplace]'))",
      actionLabel: 'Browse Pools',
    },
  ];

  const allDone = steps.every(s => s.done);
  const wrap = document.getElementById('onboardingChecklist');
  if (!wrap) return;
  if (allDone) { wrap.style.display = 'none'; return; }

  const doneCount = steps.filter(s => s.done).length;
  const progEl = document.getElementById('onboardingProgress');
  if (progEl) progEl.textContent = `${doneCount} / ${steps.length} complete`;

  const stepsEl = document.getElementById('onboardingSteps');
  if (stepsEl) {
    stepsEl.innerHTML = steps.map(s => `
      <div style="display:flex;align-items:center;gap:12px;padding:8px 10px;border-radius:8px;background:${s.done ? 'rgba(16,185,129,0.08)' : 'rgba(0,0,0,0.04)'}">
        <div style="width:24px;height:24px;border-radius:50%;flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:0.75rem;background:${s.done ? 'rgba(16,185,129,0.2)' : 'rgba(0,0,0,0.08)'};color:${s.done ? '#10b981' : '#6b7280'}">
          <i class="fa-solid ${s.done ? 'fa-check' : 'fa-circle-dot'}"></i>
        </div>
        <div style="flex:1;min-width:0">
          <div style="font-size:0.82rem;font-weight:600;color:${s.done ? '#10b981' : '#1a1a1a'}${s.done ? ';text-decoration:line-through;opacity:0.7' : ''}">${s.label}</div>
          ${!s.done ? `<div style="font-size:0.73rem;color:#6b7280">${s.desc}</div>` : ''}
        </div>
        ${!s.done ? `<button class="btn btn--primary btn--sm" onclick="${s.action}" style="white-space:nowrap">${s.actionLabel}</button>` : ''}
      </div>
    `).join('');
  }

  wrap.style.display = '';
}

async function downloadMyData() {
  try {
    Toast.info('Preparing your data export…');
    const [invRes, invstRes, txnRes, kycRes, ticketRes] = await Promise.all([
      API.investors.list({ limit: 1 }),
      API.investments.list({ limit: 500 }),
      API.transactions.list({ limit: 500 }),
      API._fetch('GET', 'tables/kyc_documents', null, { investor_id: PORTAL.investor?.id, limit: 100 }),
      API._fetch('GET', 'tables/support_tickets', null, { investor_id: PORTAL.investor?.id, limit: 100 }),
    ]);

    const inv = PORTAL.investor || {};
    // Strip sensitive server fields before export
    const safeInvestor = { ...inv };
    delete safeInvestor.password_hash;
    delete safeInvestor.totp_secret;

    const exportData = {
      exported_at: new Date().toISOString(),
      notice: 'This data is provided under POPIA Section 23. Handle securely.',
      personal_information: safeInvestor,
      investments: invstRes.data || [],
      transactions: txnRes.data || [],
      kyc_documents: (kycRes.data || []).map(d => ({ id: d.id, doc_type: d.doc_type, status: d.status, uploaded_at: d.created_at })),
      support_tickets: ticketRes.data || [],
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    svcDeliverToast(await svcDeliverFile(
      blob, `SV_Capital_My_Data_${new Date().toISOString().slice(0, 10)}.json`,
      'Your data'), 'Your data');
    Toast.success('Your data has been downloaded.');
  } catch (e) {
    Toast.error('Failed to export data. Please try again.');
    console.error(e);
  }
}

function openInvestNowPicker() {
  const body = document.getElementById('investNowPickerBody');
  if (!body) return;

  const products = (_mktProducts && _mktProducts.length)
    ? _mktProducts
    : [...new Set((PORTAL.pools || []).map(p => p.product_type))].map(t => ({ product_type: t }));

  const openCounts = {};
  (PORTAL.pools || []).forEach(p => {
    if (p.status === 'open' && !_poolPastClose(p)) {
      const k = svcCanonProductType(p.product_type);
      openCounts[k] = (openCounts[k] || 0) + 1;
    }
  });

  body.innerHTML = products.map(prod => {
    const pi = Utils.productInfo(prod.product_type);
    const meta = _POOL_META[prod.product_type] || {};
    const _canonType = svcCanonProductType(prod.product_type);
    const open = openCounts[_canonType] || 0;
    return `
      <div onclick="selectInvestNowProduct('${_esc(prod.product_type)}')" style="display:flex;align-items:center;gap:14px;padding:14px;border:1.5px solid rgba(0,0,0,0.07);border-radius:14px;cursor:pointer;background:var(--panel-bg,#fff);transition:border-color 0.15s" onmouseenter="this.style.borderColor='#fec24f'" onmouseleave="this.style.borderColor='rgba(0,0,0,0.07)'">
        <div style="width:46px;height:46px;border-radius:12px;background:${pi.color}1a;color:${pi.color};display:flex;align-items:center;justify-content:center;font-size:1.3rem;flex-shrink:0">
          <i class="fa-solid ${pi.icon}"></i>
        </div>
        <div style="flex:1;min-width:0">
          <div style="font-size:0.92rem;font-weight:800;color:var(--text-primary,#1a1a1a)">${prod.label || pi.label}</div>
          ${meta.blurb ? `<div style="font-size:0.75rem;color:var(--text-muted,#6b7280);margin-top:2px">${meta.blurb}</div>` : ''}
          <div style="font-size:0.72rem;margin-top:4px;font-weight:600;${open ? 'color:#65ed00' : 'color:#9ca3af'}">
            <i class="fa-solid ${open ? 'fa-circle-check' : 'fa-clock'}" style="font-size:0.65rem"></i>
            ${open ? `${open} open pool${open !== 1 ? 's' : ''}` : 'No open pools currently'}
          </div>
        </div>
        <i class="fa-solid fa-chevron-right" style="color:#9ca3af;font-size:0.8rem;flex-shrink:0"></i>
      </div>`;
  }).join('');

  Modal.open('investNowPickerModal');
}

function selectInvestNowProduct(type) {
  Modal.close('investNowPickerModal');
  navigate('marketplace', document.querySelector('[data-view=marketplace]'));
  setTimeout(() => openProductDetail(type), 200);
}

function openCalcModal() {
  const sel = document.getElementById('calcPoolSelect');
  if (sel) {
    /* No "Custom rate" option. It let a client model a return on a rate
       SV Capital has never offered, and the result is indistinguishable
       from a quote. The rate is now whichever pool is chosen, and the
       field below it is read-only. */
    sel.innerHTML = '<option value="">— Choose a pool —</option>' +
      (PORTAL.pools || []).filter(p => p.status === 'open' && !_poolPastClose(p) && p.product_type !== 'delivery_bikes' && p.product_type !== 'delivery_bike').map(p =>
        `<option value="${p.id}" data-rate="${p.annual_rate}" data-term="${p.term_months}">${p.name} — ${Utils.pct(p.annual_rate)} p.a.</option>`
      ).join('');
  }
  _calcPoolId = null;
  // Reset inputs to defaults
  const amtEl = document.getElementById('calcAmount');
  const sldEl = document.getElementById('calcAmountSlider');
  if (amtEl) amtEl.value = '50000';
  if (sldEl) sldEl.value = '50000';
  /* No rate or term to reset — they are read off the select, which the
     caller has just cleared. Only the shown figures need blanking. */
  const rateShown = document.getElementById('calcRateShown');
  const termShown = document.getElementById('calcTermShown');
  if (rateShown) rateShown.innerHTML = '&mdash;';
  if (termShown) termShown.innerHTML = '&mdash;';
  const ctaBar = document.getElementById('calcCTABar');
  if (ctaBar) ctaBar.style.display = 'none';
  /* Open on a real pool rather than on a default rate nobody chose. With
     the rate read-only there is nothing a client can do to make an unopened
     calculator mean anything, and 14% was a number with no pool behind it.
     A client with no open pool to model sees the empty option and a rate
     field that stays blank, which is the truth. */
  if (sel && sel.options.length > 1) {
    sel.selectedIndex = 1;
    calcLoadPool();
  } else {
    if (rateEl) rateEl.value = '';
    updateCalc();
  }
  Modal.open('calcModal');
}

/* Sync slider → amount input */
function calcSyncAmount(val) {
  const el = document.getElementById('calcAmount');
  if (el) el.value = val;
}

/* Sync amount input → slider */
function calcSyncSlider(val) {
  const el = document.getElementById('calcAmountSlider');
  if (el) el.value = Math.max(1000, Math.min(1000000, parseFloat(val) || 50000));
}

/* The chosen pool's rate and term, read off the select every time rather
   than cached.
   
   NO TOP-LEVEL STATE: portal-core is loaded beside the web and mobile
   platform files, so a `let` here is a binding that can collide with one of
   theirs — check-portal-split refuses it, and refused the two I added. A
   function has no such problem, and reading the select each time cannot
   drift out of step with it either. */
function _calcPoolTerms() {
  const sel = document.getElementById('calcPoolSelect');
  const opt = sel && sel.options[sel.selectedIndex];
  if (!opt || !opt.value) return { rate: 0, term: 0 };
  return {
    rate: parseFloat(opt.dataset.rate || 0) || 0,      // decimal, e.g. 0.12
    term: parseInt(opt.dataset.term || 0, 10) || 0,    // whole months
  };
}

function calcLoadPool() {
  const sel = document.getElementById('calcPoolSelect');
  const opt = sel?.options[sel.selectedIndex];
  if (!opt?.value) {
    _calcPoolId = null;
    const ctaBar = document.getElementById('calcCTABar');
    if (ctaBar) ctaBar.style.display = 'none';
    return;
  }
  _calcPoolId = opt.value;
  /* THE POOL'S OWN FIGURES, NOT THE NEAREST ONES. The term used to be a
     select of 6/12/18/24/36 and this snapped the pool's real term to the
     closest of them — a five-month pool calculated over six, a seven-year
     solar pool over three. The rate was a read-only box beside it, which
     looked editable enough to be worth asking about. Both are now read
     straight off the chosen pool and shown rather than entered. */
  const { rate, term } = _calcPoolTerms();
  const rateShown = document.getElementById('calcRateShown');
  const termShown = document.getElementById('calcTermShown');
  if (rateShown) rateShown.textContent = (Math.round(rate * 1000) / 10).toFixed(2) + '% p.a.';
  if (termShown) termShown.textContent = term
    ? `${term} month${term === 1 ? '' : 's'}` : '\u2014';
  const ctaBar = document.getElementById('calcCTABar');
  if (ctaBar) ctaBar.style.display = 'block';
  updateCalc();
}

function updateCalc() {
  const principal = parseFloat(document.getElementById('calcAmount')?.value) || 0;
  /* From the chosen pool, through calcLoadPool. There are no rate or term
     inputs any more — a figure a client can type is a figure they can put
     in a screenshot, and a term they can pick is one the pool may not
     offer. */
  const terms = _calcPoolTerms();
  const term  = terms.term;
  // Stored as a decimal (0.14); tolerate a percentage if one ever lands here.
  const rate  = terms.rate > 1 ? terms.rate / 100 : terms.rate;

  const totalInterest = principal * rate * (term / 12);
  const total         = principal + totalInterest;
  const monthly       = term > 0 ? totalInterest / term : 0;
  const effYield      = rate * 100;

  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('calcReturn',  Utils.rand(totalInterest));
  set('calcTotal',   Utils.rand(total));
  set('calcMonthly', Utils.rand(monthly));
  set('calcYield',   effYield.toFixed(2) + '%');

  // Visual capital vs returns bar
  const capBar = document.getElementById('calcBarCapital');
  const intBar = document.getElementById('calcBarInterest');
  if (capBar && intBar && total > 0) {
    const capPct = Math.round((principal / total) * 100);
    const intPct = 100 - capPct;
    capBar.style.width = capPct + '%';
    intBar.style.width = intPct + '%';
  }
}

function calcGoInvest() {
  if (_calcPoolId) { openInvestModal(_calcPoolId); }
  Modal.close('calcModal');
}

async function loadReferralDashboard() {
  if (!PORTAL.investor) await loadPortalData();
  const inv  = PORTAL.investor;
  const code = inv?.referral_code || '';

  /* The same builder the WhatsApp share uses, so what is shown here and what
     gets sent are one string. They used to be two: this said /signup and the
     share said /register, and only one of them was a route. */
  const codeEl = document.getElementById('referralCode');
  const linkEl = document.getElementById('referralLink');
  if (codeEl) codeEl.textContent = code || '—';
  const refLink = code ? svcReferralLink(code) : '—';
  if (linkEl) linkEl.textContent = refLink;

  /* Who signed up under this code has to come from the server. This used to
     filter PORTAL.investors, which the investor portal never populates — an
     investor only ever loads their own record — so every stat read zero no
     matter how many people had joined. */
  let referred = [], approved = 0, invested = 0, points = 0;
  let POINTS_PER_REFERRAL = 100;
  try {
    const r = await API._fetch('GET', 'referrals/my');
    referred = r?.referrals    || [];
    approved = r?.approved     || 0;
    invested = r?.invested     || 0;
    points   = r?.pointsEarned || 0;
    POINTS_PER_REFERRAL = r?.pointsPerReferral || POINTS_PER_REFERRAL;
  } catch (e) {
    console.warn('[referrals] could not load:', e.message);
  }

  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('refStatTotal',    referred.length);
  set('refStatApproved', approved);
  set('refStatInvested', invested);
  // Points, not rand — referring earns XP towards the next level, not cash.
  set('refStatBonuses',  points ? `${points} XP` : '0 XP');

  /* The two shells hold this list in different containers: the web portal in
     a <tbody>, the mobile one in a <div class="ref-people-list">. Writing
     <tr> into a div is invalid markup — the browser throws the tags away and
     leaves the text bare — so the shape follows the container rather than
     being assumed. */
  const body = document.getElementById('referredInvestorsBody');
  if (!body) return;
  const asRows = body.tagName === 'TBODY';

  if (!referred.length) {
    body.innerHTML = asRows
      ? `<tr><td colspan="4" class="text-center text-muted" style="padding:20px">No referrals yet &mdash; share your code to get started</td></tr>`
      : `<div class="text-center text-muted" style="padding:20px">No referrals yet &mdash; share your code to get started</div>`;
    return;
  }

  const invBadge = r => r.invested
    ? `<span class="badge badge--green">Invested</span>`
    : `<span class="badge badge--gray">Not yet</span>`;

  body.innerHTML = referred.map(r => {
    const name = `${_esc(r.firstName)} ${_esc(r.lastName)}`;
    if (asRows) return `
    <tr>
      <td><div style="font-weight:600;font-size:0.82rem;color:#1a1a1a">${name}</div></td>
      <td>${Utils.statusBadge(r.status)}</td>
      <td>${invBadge(r)}</td>
      <td style="font-size:0.75rem;color:#6b7280">${Utils.date(r.joinedAt)}</td>
    </tr>`;
    return `
    <div class="ref-person">
      <div class="ref-person__main">
        <div class="ref-person__name">${name}</div>
        <div class="ref-person__date">Joined ${Utils.date(r.joinedAt)}</div>
      </div>
      <div class="ref-person__badges">${Utils.statusBadge(r.status)} ${invBadge(r)}</div>
    </div>`;
  }).join('');
}

function _kycFileSelected(file) {
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) { Toast.error('File too large — maximum 10 MB. Please compress the image and try again.'); return; }
  _kycFile = file;
  const statusEl = document.getElementById('kycFileStatus');
  const nameEl   = document.getElementById('kycFileName');
  if (statusEl) statusEl.style.display = 'flex';
  if (nameEl)   nameEl.textContent = file.name;
  const zone = document.getElementById('kycDropZone');
  if (zone) { zone.style.borderColor = '#22c55e'; zone.style.background = 'rgba(34,197,94,0.04)'; }
  // After iOS file picker closes, blur any focused element (prevents zoom) and
  // scroll modal body to keep Submit button in view.
  setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) {
      document.activeElement.blur();
    }
    const modalBody = document.querySelector('#kycUploadModal .modal__body');
    if (modalBody) modalBody.scrollTop = modalBody.scrollHeight;
  }, 150);
}

function _kycHandleDrop(event) {
  event.preventDefault();
  const zone = document.getElementById('kycDropZone');
  if (zone) zone.style.borderColor = 'rgba(254,194,79,0.35)';
  const file = event.dataTransfer?.files?.[0];
  if (file) {
    // Bug #10 fix: actually reset the input value (the old line was a no-op read)
    const inp = document.getElementById('kycFileInput');
    if (inp) inp.value = '';
    _kycFileSelected(file);
  }
}

function _kycClearFile() {
  _kycFile = null;
  const input = document.getElementById('kycFileInput');
  if (input) input.value = '';
  const statusEl = document.getElementById('kycFileStatus');
  if (statusEl) statusEl.style.display = 'none';
  const zone = document.getElementById('kycDropZone');
  if (zone) { zone.style.borderColor = 'rgba(254,194,79,0.35)'; zone.style.background = 'rgba(254,194,79,0.03)'; }
}

function _kycDocTypeChanged(val) {
  const grp = document.getElementById('kycDocSubtypeGroup');
  if (grp) grp.style.display = val === 'id_document' ? '' : 'none';
}

function openKycUploadModal(docType) {
  _kycClearFile();
  const typeEl     = document.getElementById('kycDocType');
  const notesEl    = document.getElementById('kycNotes');
  const subtypeEl  = document.getElementById('kycDocSubtype');
  const subtypeGrp = document.getElementById('kycDocSubtypeGroup');
  if (typeEl)     typeEl.value     = docType || '';
  if (notesEl)    notesEl.value    = '';
  if (subtypeEl)  subtypeEl.value  = '';
  if (subtypeGrp) subtypeGrp.style.display = docType === 'id_document' ? '' : 'none';
  Modal.open('kycUploadModal');
}

async function submitKycDocument() {
  const docType = document.getElementById('kycDocType')?.value;
  if (!docType) { Toast.error('Please select a document type'); return; }
  if (!_kycFile) {
    Toast.error('An attachment is required — please select a file to upload');
    const dz = document.getElementById('kycDropZone');
    if (dz) { dz.style.borderColor = '#ef4444'; setTimeout(() => { dz.style.borderColor = 'rgba(255,155,12,0.35)'; }, 2500); }
    return;
  }

  const btn = document.getElementById('kycSubmitBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Submitting…'; }

  try {
    // Read file as base64 data URL so it can be stored and viewed by compliance team
    const fileData = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload  = e => resolve(e.target.result);
      reader.onerror = () => reject(new Error('Could not read file'));
      reader.readAsDataURL(_kycFile);
    });

    const inv = PORTAL.investor;
    const notes      = (document.getElementById('kycNotes')?.value || '').trim();
    const docSubtype = document.getElementById('kycDocSubtype')?.value || '';

    if (docType === 'id_document' && !docSubtype) {
      Toast.error('Please select the ID document type (SA ID, Passport, or Asylum Permit)');
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Submit for Review'; }
      return;
    }

    const subtypeLabels = { rsa_id: 'SA ID', passport: 'Passport', asylum_permit: 'Asylum Permit' };
    const noteParts = [notes];
    if (docSubtype) noteParts.push(`DocType: ${subtypeLabels[docSubtype] || docSubtype}`);
    noteParts.push(`File: ${_kycFile.name} (${(_kycFile.size / 1024).toFixed(1)} KB)`);

    await API.kyc.create({
      investor_id:   inv?.id || DEMO_INVESTOR_ID,
      investor_name: inv ? `${inv.first_name} ${inv.last_name}`.trim() : undefined,
      doc_type:      docType,
      doc_subtype:   docSubtype || undefined,
      status:        'pending',
      file_name:     _kycFile.name,
      file_data:     fileData,
      notes:         noteParts.filter(Boolean).join(' — '),
    });
    // Reflect that documents are now being checked (unless already fully verified)
    if (inv && inv.kyc_status !== 'approved' && inv.fica_status !== 'approved') {
      /* The documents themselves uploaded fine above; only this status flag is at
         risk. It used to swallow the failure AND update local state regardless, so the
         investor saw "verification in progress" while the server still had them as not
         started — and their KYC gates whether they can invest at all. Only reflect
         locally what the server actually accepted. */
      try {
        await API._fetch('PATCH', `tables/investors/${inv.id}`, { kyc_status: 'in_progress', fica_status: 'in_progress' });
        Object.assign(inv, { kyc_status: 'in_progress', fica_status: 'in_progress' });
      } catch (statusErr) {
        console.error('[kyc] status update failed:', statusErr.message);
        Toast.warning('Documents uploaded. Your verification status will refresh shortly.');
      }
    }
    Toast.success('Document submitted! The compliance team will review it within 1–2 business days.');
    SVC.track('svc_kyc_uploaded', { doc_type: docType });
    /* CLEARED HERE, ON SUCCESS, AND THROUGH THE ONE FUNCTION THAT CLEARS
       ALL THREE — the variable, the chip and the input. It used to be
       done in `finally`, which also ran when the upload FAILED: the
       variable went to null while the chip went on naming the file, so
       the retry the error toast asks for hit "An attachment is required"
       with the attachment visibly listed above it. Whatever the
       outcome, what the page shows and what it holds now agree. */
    _kycClearFile();
    Modal.close('kycUploadModal');
    // Refresh both KYC panels with a single shared fetch (Bug #7 fix)
    _refreshKycPanels();
  } catch (e) {
    // Bug #15 fix: also check HTTP status 413, not just message keywords
    const msg = e?.message || '';
    if (e?.status === 413 || msg.includes('too large') || msg.includes('entity') || msg.includes('limit')) {
      Toast.error('File too large for upload. Please compress the image or use a smaller file (max 10 MB).');
    } else {
      Toast.error('Upload failed — please try again');
    }
    console.error('[submitKycDocument]', e);
  } finally {
    /* THE SELECTION SURVIVES A FAILURE, DELIBERATELY. This cleared
       _kycFile unconditionally to keep a large object from sitting in
       memory after a failed upload. The object it was worried about is
       the base64 string, which is a local in the try block and is
       collected either way; _kycFile is a File handle, which is a
       reference to something the browser already holds. So the clear
       bought nothing and cost the user the one thing they needed to
       retry — on a failure, their selection is exactly what must stay. */
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Submit for Review'; }
  }
}

// Refresh the investor record from the server so that admin-side KYC/FICA
// status changes (approvals, rejections) are immediately visible on the portal
// without requiring a full page reload. Called whenever the profile tab opens.
async function _refreshInvestorThenKyc() {
  try {
    if (PORTAL.investor?.id) {
      const fresh = await API.investors.get(PORTAL.investor.id).catch(() => null);
      if (fresh && fresh.id) Object.assign(PORTAL.investor, fresh);
    }
  } catch (_) {}
  _refreshKycPanels();
}

// Bug #7 fix: single fetch shared between both panel renderers to avoid two
// back-to-back identical API calls after every upload.
async function _refreshKycPanels() {
  if (!PORTAL.investor) return;
  let docs = [];
  try {
    const res = await API.kyc.list({ investor_id: PORTAL.investor.id, limit: 20 });
    docs = res.data || [];
    PORTAL._kycDocs = docs;
  } catch (_) {}
  _renderKycStatusPanel(docs);
  _renderKycDocsList(docs);
}

// Bug #7 fix: accepts optional pre-fetched docs from _refreshKycPanels()
async function _renderKycStatusPanel(preloadedDocs) {
  const body = document.getElementById('kycStatusBody');
  if (!body || !PORTAL.investor) return;

  let docs = preloadedDocs;
  if (!docs) {
    try {
      const res = await API.kyc.list({ investor_id: PORTAL.investor.id, limit: 20 });
      docs = res.data || [];
    } catch (_) { docs = []; }
  }

  const inv = PORTAL.investor;
  const overallStatus = inv.fica_status || inv.kyc_status || 'pending';
  const overallNorm   = _normFicaStatus(overallStatus);
  const statusColor   = { approved: '#22c55e', verified: '#22c55e', rejected: '#ef4444', pending: '#fec24f', in_progress: '#fec24f', submitted: '#fec24f', not_started: '#9ca3af' };
  const color = statusColor[overallNorm] || '#9ca3af';

  // Bug #13 fix: shared label map — 'other' is 'Other Document' in both panels
  const typeLabel = {
    id_document: 'SA ID / Passport', proof_of_address: 'Proof of Address',
    proof_of_bank: 'Proof of Bank Account',
    selfie: 'Selfie / Liveness', tax_certificate: 'Tax Certificate', other: 'Other Document',
  };

  body.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid rgba(0,0,0,0.07);margin-bottom:12px">
      <div style="width:40px;height:40px;border-radius:50%;background:${color}22;display:flex;align-items:center;justify-content:center;flex-shrink:0">
        <i class="fa-solid fa-${overallNorm === 'approved' || overallNorm === 'verified' ? 'shield-check' : overallNorm === 'rejected' ? 'shield-xmark' : overallNorm === 'not_started' ? 'circle-xmark' : 'clock'}" style="color:${color};font-size:1.1rem"></i>
      </div>
      <div>
        <div style="font-size:0.88rem;font-weight:700;color:#1a1a1a">FICA / KYC Verification</div>
        <div style="font-size:0.78rem;color:#6b7280;margin-top:1px">${Utils.ficaBadge(overallStatus)}</div>
      </div>
    </div>
    ${docs.length ? `
      <div style="display:flex;flex-direction:column;gap:8px">
        ${docs.map(d => `
          <div style="display:flex;align-items:flex-start;gap:10px;padding:8px 10px;background:${d.status === 'rejected' ? 'rgba(239,68,68,0.05)' : 'rgba(0,0,0,0.03)'};border:${d.status === 'rejected' ? '1px solid rgba(239,68,68,0.2)' : '1px solid transparent'};border-radius:8px">
            <i class="fa-solid fa-file-lines" style="color:${d.status === 'rejected' ? '#ef4444' : '#fec24f'};font-size:0.9rem;flex-shrink:0;margin-top:2px"></i>
            <div style="flex:1;min-width:0">
              <div style="font-size:0.82rem;font-weight:600;color:#1a1a1a">${typeLabel[d.doc_type] || _esc(d.doc_type)}</div>
              <div style="font-size:0.72rem;color:#9ca3af">${_esc(d.file_name)} · ${Utils.date(d.created_at)}</div>
              ${d.status === 'rejected' ? `<button class="btn btn--secondary btn--sm" style="margin-top:6px;font-size:0.72rem" onclick="openKycUploadModal('${d.doc_type}')"><i class="fa-solid fa-rotate-right"></i> Replace &amp; Resubmit</button>` : ''}
            </div>
            ${Utils.statusBadge(d.status)}
          </div>
        `).join('')}
      </div>
    ` : `<div style="font-size:0.82rem;color:#9ca3af;text-align:center;padding:12px 0">No documents uploaded yet.</div>`}
    <div style="margin-top:14px">
      <button class="btn btn--primary btn--sm" onclick="openKycUploadModal()"><i class="fa-solid fa-cloud-arrow-up"></i> Upload Document</button>
    </div>
  `;
}

async function _renderKycDocsList(preloadedDocs) {
  const list = document.getElementById('kycDocsList');
  if (!list || !PORTAL.investor) return;

  let docs = preloadedDocs;
  if (!docs) {
    try {
      const res = await API.kyc.list({ investor_id: PORTAL.investor.id, limit: 20 });
      docs = res.data || [];
    } catch (_) { docs = []; }
  }
  PORTAL._kycDocs = docs;

  const inv = PORTAL.investor;
  const overallStatus = inv.fica_status || inv.kyc_status || 'pending';
  const typeLabel = {
    id_document: 'SA ID / Passport', proof_of_address: 'Proof of Address',
    proof_of_bank: 'Proof of Bank Account',
    selfie: 'Selfie / Liveness', tax_certificate: 'Tax Certificate', other: 'Other',
  };
  const requiredTypes = ['id_document', 'proof_of_address', 'proof_of_bank'];
  const submittedTypes = new Set(docs.map(d => d.doc_type));
  const missingRequired = requiredTypes.filter(t => !submittedTypes.has(t));

  list.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:10px;background:${overallStatus === 'approved' ? 'rgba(34,197,94,0.08)' : 'rgba(254,194,79,0.07)'};margin-bottom:14px">
      <i class="fa-solid fa-${overallStatus === 'approved' ? 'circle-check' : 'circle-info'}" style="color:${overallStatus === 'approved' ? '#22c55e' : '#fec24f'};font-size:1rem"></i>
      <div style="flex:1">
        <span style="font-size:0.82rem;font-weight:700;color:#1a1a1a">Overall FICA Status: </span>
        ${Utils.statusBadge(overallStatus)}
        ${missingRequired.length ? `<div style="font-size:0.75rem;color:#9ca3af;margin-top:3px">Still needed: ${missingRequired.map(t => typeLabel[t]).join(', ')}</div>` : ''}
      </div>
    </div>
    ${docs.length ? `
      <div style="overflow-x:auto">
        <table class="data-table">
          <thead><tr><th>Document Type</th><th>File</th><th>Submitted</th><th>Status</th><th>Notes</th><th></th></tr></thead>
          <tbody>
            ${docs.map(d => `<tr${d.status === 'rejected' ? ' style="background:rgba(239,68,68,0.03)"' : ''}>
              <td class="td-strong">${typeLabel[d.doc_type] || _esc(d.doc_type)}</td>
              <td class="td-muted" style="font-size:0.78rem">${_esc(d.file_name)}</td>
              <td class="td-muted">${Utils.date(d.created_at)}</td>
              <td>${Utils.statusBadge(d.status)}</td>
              <td class="td-muted" style="font-size:0.72rem;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_esc(d.notes)}</td>
              <td style="white-space:nowrap">${
                d.status === 'rejected'
                  ? `<button class="btn btn--secondary btn--sm" onclick="openKycUploadModal('${d.doc_type}')"><i class="fa-solid fa-rotate-right"></i> Resubmit</button>`
                  : d.file_url
                    /* _safeUrl passes http(s) and rewrites everything else to
                       "#", which is right for a javascript: URL and wrong for
                       the base64 data: URLs these are actually stored as: the
                       link rendered, and clicking it did nothing. */
                    ? `<button class="btn btn--secondary btn--sm" onclick='_viewStoredDoc(${_esc(JSON.stringify(d.file_url))})'><i class="fa-solid fa-download"></i> View</button>`
                    : d.file_data
                      ? `<button class="btn btn--secondary btn--sm" onclick="_viewKycDoc('${d.id}')"><i class="fa-solid fa-eye"></i> View</button>`
                      : '—'
              }</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    ` : `<div style="text-align:center;padding:24px;color:#9ca3af;font-size:0.85rem">
      <i class="fa-solid fa-id-card" style="font-size:1.6rem;display:block;margin-bottom:8px;opacity:0.4"></i>
      No documents uploaded yet. Upload your ID and proof of address to get verified.
    </div>`}
  `;
}

function _viewKycDoc(docId) {
  const kycDoc = (PORTAL._kycDocs || []).find(d => d.id === docId);
  if (!kycDoc) { Toast.error('Document not found'); return; }
  const rawData = kycDoc.file_data || kycDoc.file_url || '';
  if (!rawData) { Toast.error('No file data available for this document'); return; }

  const fileName = kycDoc.file_name || 'document';
  const mime = rawData.startsWith('data:')
    ? (rawData.match(/^data:(.*?);/) || [])[1] || ''
    : '';
  const isImage = /image\//i.test(mime) || /\.(png|jpg|jpeg|gif|webp)$/i.test(fileName);
  const isPdf   = /pdf/i.test(mime)   || /\.pdf$/i.test(fileName);

  // Build blob URL so both images and PDFs can be embedded without popup
  let viewSrc = rawData;
  let blobUrl  = null;
  if (rawData.startsWith('data:')) {
    try {
      const [header, b64] = rawData.split(',');
      const mimeType = header.match(/:(.*?);/)?.[1] || 'application/octet-stream';
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      const blob  = new Blob([bytes], { type: mimeType });
      blobUrl  = URL.createObjectURL(blob);
      viewSrc  = blobUrl;
    } catch (_) { /* fall back to raw data URI */ }
  }

  // Singleton guard — close any existing overlay before opening a new one (Bug #11)
  document.getElementById('_kycOverlay')?.remove();

  // Overlay container
  const overlay = document.createElement('div');
  overlay.id = '_kycOverlay';
  overlay.style.cssText = [
    'position:fixed','inset:0','z-index:99999',
    'background:rgba(0,0,0,0.82)',
    'display:flex','flex-direction:column',
    'align-items:center','justify-content:flex-start',
  ].join(';');

  // Toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = [
    'width:100%','max-width:960px',
    'display:flex','align-items:center','justify-content:space-between',
    'padding:10px 16px','box-sizing:border-box',
    'background:#1a1a1a','flex-shrink:0',
  ].join(';');
  toolbar.innerHTML = `
    <span id="_kycDocTitle" style="color:#e5e7eb;font-size:0.85rem;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:60%"></span>
    <span style="display:flex;gap:10px">
      <button id="_kycDownBtn" style="background:#fec24f;color:#000;border:none;border-radius:6px;padding:6px 14px;font-size:0.8rem;font-weight:600;cursor:pointer">Download</button>
      <button id="_kycCloseBtn" style="background:#374151;color:#f3f4f6;border:none;border-radius:6px;padding:6px 14px;font-size:0.8rem;font-weight:600;cursor:pointer">Close ✕</button>
    </span>
  `;
  toolbar.querySelector('#_kycDocTitle').textContent = fileName;

  // Content area
  const content = document.createElement('div');
  content.style.cssText = [
    'flex:1','width:100%','max-width:960px',
    'overflow:auto','display:flex',
    'align-items:center','justify-content:center',
    'padding:12px','box-sizing:border-box',
  ].join(';');

  if (isImage) {
    const img = document.createElement('img');
    img.src = viewSrc;
    img.style.cssText = 'max-width:100%;max-height:calc(100vh - 80px);object-fit:contain;border-radius:4px';
    img.onerror = () => { img.alt = 'Image could not be loaded'; };
    content.appendChild(img);
  } else if (isPdf) {
    const iframe = document.createElement('iframe');
    iframe.src = viewSrc;
    iframe.style.cssText = 'width:100%;height:calc(100vh - 80px);border:none;border-radius:4px;background:#fff';
    content.appendChild(iframe);
  } else {
    content.innerHTML = `<div style="color:#e5e7eb;text-align:center;padding:32px">
      <i class="fa-solid fa-file" style="font-size:3rem;display:block;margin-bottom:12px;opacity:0.5"></i>
      <p style="margin:0 0 16px">Preview not available for this file type.</p>
      <button id="_kycDlOnly" style="background:#fec24f;color:#000;border:none;border-radius:6px;padding:8px 20px;font-size:0.85rem;font-weight:600;cursor:pointer">Download File</button>
    </div>`;
  }

  overlay.appendChild(toolbar);
  overlay.appendChild(content);
  document.body.appendChild(overlay);

  const _cleanup = () => {
    overlay.remove();
    if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  };
  const _download = async () => {
    /* A stored document arrives as a data: URL or a blob URL; the share
       sheet needs the bytes, so it is fetched back out of whichever one
       this is. Both are same-origin or inline, so the fetch is local. */
    try {
      const res  = await fetch(blobUrl || rawData);
      const blob = await res.blob();
      svcDeliverToast(await svcDeliverFile(blob, fileName, 'Document'), 'Document');
    } catch (err) {
      console.error('[document download]', err);
      Toast.error('Could not open that document.');
    }
  };

  overlay.querySelector('#_kycCloseBtn').addEventListener('click', _cleanup);
  overlay.querySelector('#_kycDownBtn').addEventListener('click', _download);
  const dlOnly = overlay.querySelector('#_kycDlOnly');
  if (dlOnly) dlOnly.addEventListener('click', _download);
  overlay.addEventListener('click', e => { if (e.target === overlay) _cleanup(); });
}

async function loadGiftsView() {
  const inv = PORTAL.investor;
  const balHint = document.getElementById('giftBalanceHint');
  if (balHint && inv) balHint.textContent = `Your wallet balance: ${Utils.rand(inv.wallet_balance || 0)}`;
  const fromEl = document.getElementById('previewFrom');
  if (fromEl && inv) fromEl.textContent = `From: ${inv.first_name} ${inv.last_name}`;
  updateGiftPreview();
  await Promise.all([_loadSentGifts(), _loadReceivedGifts()]);
}

function setGiftAmount(amount) {
  document.getElementById('giftAmount').value = amount;
  document.querySelectorAll('.gift-preset').forEach(b => {
    b.classList.toggle('active', parseInt(b.textContent.replace(/\D/g,'')) === amount);
  });
  updateGiftPreview();
}

function updateGiftPreview() {
  const amt = parseFloat(document.getElementById('giftAmount')?.value) || 0;
  const to  = document.getElementById('giftRecipientName')?.value?.trim()
            || document.getElementById('giftRecipientEmail')?.value?.trim()?.split('@')[0]
            || '—';
  const msg = document.getElementById('giftMessage')?.value?.trim() || '';
  const inv = PORTAL.investor;
  const walletBal = parseFloat(inv?.wallet_balance) || 0;

  const amtEl = document.getElementById('previewAmount');
  const toEl  = document.getElementById('previewTo');
  const msgEl = document.getElementById('previewMessage');
  if (amtEl) amtEl.textContent = amt > 0 ? Utils.rand(amt) : 'R—';
  if (toEl)  toEl.textContent  = `To: ${to}`;
  if (msgEl) msgEl.textContent = msg ? `"${msg}"` : '';
  if (document.getElementById('previewFrom') && inv) {
    document.getElementById('previewFrom').textContent = `From: ${inv.first_name} ${inv.last_name}`;
  }

  // Inline balance check
  const balHint = document.getElementById('giftBalanceHint');
  const sendBtn = document.getElementById('giftSendBtn');
  const overBudget = amt > 0 && walletBal > 0 && amt > walletBal;
  if (balHint) {
    if (overBudget) {
      balHint.innerHTML = `<span style="color:#ef4444"><i class="fa-solid fa-circle-exclamation"></i> Amount exceeds your wallet balance of ${Utils.rand(walletBal)}</span>`;
    } else {
      balHint.textContent = `Your wallet balance: ${Utils.rand(walletBal)}`;
    }
  }
  if (sendBtn) sendBtn.disabled = overBudget;
}

function onGiftEmailInput() {
  clearTimeout(_giftEmailDebounce);
  updateGiftPreview();
  const email = document.getElementById('giftRecipientEmail')?.value?.trim();
  const statusEl = document.getElementById('giftRecipientStatus');
  if (!statusEl) return;
  if (!email || !email.includes('@')) { statusEl.textContent = ''; return; }
  statusEl.textContent = '…';
  statusEl.style.color = 'var(--text-muted)';
  _giftEmailDebounce = setTimeout(async () => {
    try {
      const res = await API._fetch('GET', `gifts/check-recipient?email=${encodeURIComponent(email)}`);
      if (res.exists) {
        statusEl.textContent = `✓ ${res.name} is on SV Capital`;
        statusEl.style.color = '#22c55e';
        if (!document.getElementById('giftRecipientName').value) {
          document.getElementById('giftRecipientName').value = res.name;
          updateGiftPreview();
        }
      } else {
        statusEl.textContent = '✉ Will receive an invite email';
        statusEl.style.color = '#fec24f';
      }
    } catch (_) { statusEl.textContent = ''; }
  }, 500);
}

async function sendGift() {
  const btn   = document.getElementById('giftSendBtn');
  const email = document.getElementById('giftRecipientEmail')?.value?.trim();
  const name  = document.getElementById('giftRecipientName')?.value?.trim();
  const amount= parseFloat(document.getElementById('giftAmount')?.value);
  const msg   = document.getElementById('giftMessage')?.value?.trim();

  if (!email || !email.includes('@')) { Toast.error('Please enter a valid recipient email'); return; }
  if (!amount || amount < 50) { Toast.error('Minimum gift amount is R50'); return; }

  const inv = PORTAL.investor;
  const walletBal = parseFloat(inv?.wallet_balance) || 0;
  if (walletBal < amount) {
    Toast.error(`Insufficient balance — you have ${Utils.rand(walletBal)} available in your wallet`); return;
  }

  await _withBtn(btn, async () => {
    try {
      const res = await API._fetch('POST', 'gifts/send', { recipientEmail: email, recipientName: name, amount, message: msg });
      if (res.success) {
        Toast.success(res.recipientExists
          ? `🎁 Gift sent! The funds have been added to their wallet.`
          : `🎁 Gift sent! ${email} will receive an invitation to claim it.`);
        // Reset form
        document.getElementById('giftAmount').value = '';
        document.getElementById('giftRecipientEmail').value = '';
        document.getElementById('giftRecipientName').value = '';
        document.getElementById('giftMessage').value = '';
        document.getElementById('giftCharCount').textContent = '0/280';
        document.getElementById('giftRecipientStatus').textContent = '';
        document.querySelectorAll('.gift-preset').forEach(b => b.classList.remove('active'));
        updateGiftPreview();
        // Update local wallet balance immediately
        if (inv) { inv.wallet_balance = Math.max(0, (parseFloat(inv.wallet_balance)||0) - amount); }
        const balHint = document.getElementById('giftBalanceHint');
        if (balHint && inv) balHint.textContent = `Your wallet balance: ${Utils.rand(inv.wallet_balance)}`;
        // Refresh gift history and reload transactions in background
        _launchGiftConfetti();
        await _loadSentGifts();
        loadPortalData().then(() => { renderOverviewTxns(); renderWallet(); }).catch(() => {});
      }
    } catch (e) {
      Toast.error('Failed to send gift: ' + (e.message || 'unknown error'));
    }
  });
}

async function _loadSentGifts() {
  try {
    const res = await API._fetch('GET', 'gifts/my');
    _giftSentCache = res.data || [];
    _renderGiftHistory('sent');
  } catch (_) {}
}

async function _loadReceivedGifts() {
  try {
    const res = await API._fetch('GET', 'gifts/received');
    _giftReceivedCache = res.data || [];
    _renderGiftHistory('received');
  } catch (_) {}
}

function switchGiftTab(tab) {
  document.getElementById('giftTabSent').classList.toggle('active', tab === 'sent');
  document.getElementById('giftTabReceived').classList.toggle('active', tab === 'received');
  document.getElementById('giftHistorySent').style.display     = tab === 'sent'     ? '' : 'none';
  document.getElementById('giftHistoryReceived').style.display = tab === 'received' ? '' : 'none';
}

function _renderGiftHistory(type) {
  const isSent = type === 'sent';
  const data   = isSent ? _giftSentCache : _giftReceivedCache;
  const listEl = document.getElementById(isSent ? 'giftSentList' : 'giftReceivedList');
  const emptyEl= document.getElementById(isSent ? 'giftSentEmpty' : 'giftReceivedEmpty');
  if (!listEl) return;

  if (!data.length) {
    if (emptyEl) emptyEl.style.display = 'flex';
    listEl.innerHTML = '';
    return;
  }
  if (emptyEl) emptyEl.style.display = 'none';

  const statusColors = { pending:'#fec24f', claimed:'#22c55e', expired:'#6b7280', cancelled:'#ef4444' };
  const statusLabels = { pending:'Pending — awaiting claim', claimed:'Claimed', expired:'Expired', cancelled:'Cancelled' };

  listEl.innerHTML = data.map(g => {
    const iconBg = isSent ? 'rgba(254,194,79,0.12)' : 'rgba(34,197,94,0.12)';
    const iconColor = isSent ? '#fec24f' : '#22c55e';
    const personName = isSent
      ? (g.r_first ? `${g.r_first} ${g.r_last}`.trim() : (g.recipient_name || g.recipient_email))
      : (g.s_first ? `${g.s_first} ${g.s_last}`.trim() : 'SV Capital Gift');
    const dateStr = Utils.date ? Utils.date(g.created_at) : new Date(g.created_at).toLocaleDateString('en-ZA');
    const msgSnippet = g.message ? `"${g.message.slice(0,60)}${g.message.length > 60 ? '…' : ''}"` : '';
    const cancelBtn = isSent && g.status === 'pending'
      ? `<button class="gift-row__cancel" onclick="cancelGift('${g.id}')">Cancel & Refund</button>` : '';

    return `<div class="gift-row">
      <div class="gift-row__icon" style="background:${iconBg};color:${iconColor}">
        <i class="fa-solid fa-${isSent ? 'paper-plane' : 'gift'}"></i>
      </div>
      <div class="gift-row__body">
        <div class="gift-row__name">${_esc ? _esc(personName) : personName}</div>
        <div class="gift-row__meta">${dateStr}${msgSnippet ? ` · ${msgSnippet}` : ''}</div>
      </div>
      <div class="gift-row__right">
        <div class="gift-row__amount">${isSent ? '-' : '+'}${Utils.rand ? Utils.rand(g.amount) : 'R'+g.amount}</div>
        <div class="gift-row__status" style="color:${statusColors[g.status]||'#888'}">${statusLabels[g.status]||g.status}</div>
        ${cancelBtn}
      </div>
    </div>`;
  }).join('');
}

async function cancelGift(giftId) {
  if (!await Confirm.ask('Cancel this gift?', { body: 'The gift amount will be refunded to your wallet.', confirmLabel: 'Cancel Gift' })) return;
  try {
    await API._fetch('DELETE', `gifts/${giftId}`);
    Toast.success('Gift cancelled — funds refunded to your wallet');
    const inv = PORTAL.investor;
    const gift = _giftSentCache.find(g => g.id === giftId);
    if (gift && inv) {
      inv.wallet_balance = (parseFloat(inv.wallet_balance)||0) + parseFloat(gift.amount);
      const balHint = document.getElementById('giftBalanceHint');
      if (balHint) balHint.textContent = `Your wallet balance: ${Utils.rand(inv.wallet_balance)}`;
    }
    await _loadSentGifts();
  } catch (e) {
    Toast.error('Failed to cancel: ' + (e.message || 'unknown error'));
  }
}

function _launchGiftConfetti() {
  const colours = ['#fec24f','#ff5229','#fec24f','#22c55e','#eda5ff'];
  for (let i = 0; i < 60; i++) {
    const el = document.createElement('div');
    el.style.cssText = `position:fixed;top:${Math.random()*40}%;left:${Math.random()*100}%;
      width:${6+Math.random()*6}px;height:${6+Math.random()*6}px;
      background:${colours[Math.floor(Math.random()*colours.length)]};
      border-radius:${Math.random()>.5?'50%':'2px'};
      pointer-events:none;z-index:99999;opacity:1;
      transform:rotate(${Math.random()*360}deg);
      animation:giftConfettiFall ${1+Math.random()*1.5}s ease-out ${Math.random()*0.5}s forwards`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2500);
  }
}

function loadDocuments() {
  if (!PORTAL.investor) { Toast.error('Portfolio data still loading'); return; }
  _renderKycDocsList();
  _renderAgreementsTable();
  _renderCertificatesTable();
  _renderReceiptsTable();
}

/* ── Signed agreements ────────────────────────────────────────────────
   The contract a client signed is the one document on this screen they did
   not generate themselves — the certificate and the receipt are rendered on
   demand from data, and this is the stored bytes they actually put their
   name to. It is served from the server rather than rebuilt here, because a
   copy rebuilt in the browser is not the document that was signed. */
async function _renderAgreementsTable() {
  const body = document.getElementById('docAgreementsBody');
  if (!body) return;
  const cols = 7;
  const row = html => `<tr><td colspan="${cols}" class="text-center text-muted" style="padding:24px">${html}</td></tr>`;

  let list = [];
  try {
    const r = await API._fetch('GET', 'agreements');
    list = (r && r.agreements) || [];
  } catch (e) {
    body.innerHTML = row('Could not load your agreements. Please try again.');
    return;
  }
  if (!list.length) {
    body.innerHTML = row('No signed agreements yet. You sign one each time you invest.');
    return;
  }

  const STATUS = {
    signed: ['badge--yellow', 'Signed — awaiting funds'],
    funded: ['badge--green',  'Active'],
    lapsed: ['badge--gray',   'Lapsed'],
  };
  body.innerHTML = list.map(a => {
    const [cls, label] = STATUS[a.status] || ['badge--gray', a.status || '—'];
    const pool = (PORTAL.pools || []).find(p => p.id === a.pool_id);
    const total = (Number(a.amount_cents) || 0) / 100;
    const fee   = (Number(a.fee_cents) || 0) / 100;
    return `<tr>
      <td style="font-family:monospace;font-size:0.78rem">${_esc(a.agreement_no)}</td>
      <td>${_esc((pool && pool.name) || a.pool_id || '—')}</td>
      <td>${a.signed_at ? Utils.date(a.signed_at) : '—'}</td>
      <td>${Utils.rand(total - fee)}</td>
      <td>${Utils.rand(total)}</td>
      <td><span class="badge ${cls}">${_esc(label)}</span></td>
      <td><button class="btn btn--secondary btn--sm" onclick="viewAgreement('${_esc(a.id)}')">
            <i class="fa-solid fa-file-lines"></i> View
          </button></td>
    </tr>`;
  }).join('');
}

/* Fetched with the session's own credentials and written into a new window.
   A plain link to the endpoint would 401 in the native shell, which
   authenticates with a bearer token a new tab does not carry. */
async function viewAgreement(id) {
  try {
    const html = await _agreementHtml(id);
    const w = window.open('', '_blank');
    if (!w) { Toast.error('Your browser blocked the new window. Please allow pop-ups for this site.'); return; }
    w.document.open(); w.document.write(html); w.document.close();
  } catch (e) {
    Toast.error(e.message || 'Could not open that agreement.');
  }
}

async function _agreementHtml(id) {
  const token = Auth.getToken();
  const res = await fetch((window.__SVC_API_BASE__ || '/api/') + `agreements/${encodeURIComponent(id)}/document`, {
    credentials: 'include',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error('Could not load that agreement.');
  return res.text();
}

/* ── Investment Certificate PDF (html path) ── */
function generateInvestmentCertificate(invId) {
  const inv = PORTAL.investments.find(i => i.id === invId);
  const investor = PORTAL.investor;
  if (!inv || !investor) return Toast.error('Investment not found');

  const certNo = 'SVC-CERT-' + (invId||'').slice(-6).toUpperCase() + '-' + Date.now().toString(36).toUpperCase();
  const pool = (PORTAL.pools || []).find(p => p.id === inv.pool_id) || {};

  const html = `<div style="font-family:Arial,sans-serif;padding:40px;max-width:700px;margin:0 auto">
    <div style="text-align:center;margin-bottom:30px">
      <h1 style="font-size:22px;color:#1a1a1a;margin:0">INVESTMENT CERTIFICATE</h1>
      <div style="color:#fec24f;font-size:13px;font-weight:700;margin-top:4px">SV CAPITAL</div>
    </div>
    <div style="border:2px solid #fec24f;border-radius:8px;padding:24px;margin-bottom:20px">
      <table style="width:100%;font-size:13px;border-collapse:collapse">
        <tr><td style="padding:6px 0;color:#6b7280;width:45%">Certificate Number</td><td style="font-weight:700;color:#1a1a1a">${certNo}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280">Investor Name</td><td style="font-weight:700">${_esc(investor.first_name)} ${_esc(investor.last_name)}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280">Investor ID</td><td style="font-weight:700">${investor.id}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280">Investment Pool</td><td style="font-weight:700">${inv.pool_name||pool.name||'—'}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280">Amount Invested</td><td style="font-weight:700;color:#fec24f;font-size:16px">${Utils.rand(inv.amount)}</td></tr>
        ${(() => {
          // "Annual Rate" is the contracted figure. Once a return is posted it
          // is no longer what this row is showing, so the label follows it.
          const _b = Utils.rateBasis({ ...inv, pool_actual_rate: inv.pool_actual_rate ?? pool.actual_rate });
          // Only a posted rate is stated. The contracted benchmark belongs on
          // the pool listing, not on a certificate of what is held.
          return _b && _b.posted
            ? `<tr><td style="padding:6px 0;color:#6b7280">Return Achieved</td><td style="font-weight:700">${Utils.pct(_b.rate)}</td></tr>`
            : '';
        })()}
        ${(() => {
          // A certificate states facts. Only a posted return goes on it.
          const _p = Utils.postedReturn({ ...inv, pool_actual_rate: inv.pool_actual_rate ?? pool.actual_rate });
          return _p ? `<tr><td style="padding:6px 0;color:#6b7280">Return Posted</td><td style="font-weight:700;color:#22c55e">${Utils.rand(_p.amount)}</td></tr>` : '';
        })()}
        <tr><td style="padding:6px 0;color:#6b7280">Investment Date</td><td style="font-weight:700">${Utils.date(inv.investment_date||inv.start_date)}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280">Maturity Date</td><td style="font-weight:700">${Utils.date(inv.maturity_date||inv.end_date)}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280">Status</td><td>${Utils.statusBadge(inv.status)}</td></tr>
      </table>
    </div>
    <div style="font-size:10px;color:#9ca3af;text-align:center;margin-top:20px">
      This certificate is issued by SV Capital (Pty) Ltd. Generated ${new Date().toLocaleDateString('en-ZA')}.<br>
      Certificate No: ${certNo}
    </div>
  </div>`;

  const lib = (window.jspdf && window.jspdf.jsPDF) ? window.jspdf.jsPDF
            : (window.jsPDF) ? window.jsPDF : null;
  if (!lib) { Toast.error('PDF library not loaded — please refresh and try again.'); return; }

  const div = document.createElement('div');
  div.style.cssText = 'position:fixed;left:-9999px;top:0;width:700px;background:#fff';
  document.body.appendChild(div);
  div.innerHTML = html;

  const doc = new lib({ unit: 'mm', format: 'a4' });
  doc.html(div, {
    callback: async d => {
      svcDeliverToast(await svcDeliverFile(
        d.output('blob'), `SVC-CERT-${invId.slice(-8)}.pdf`, 'Certificate'), 'Certificate');
      document.body.removeChild(div);
      SVC.track('svc_pdf_downloaded', { doc_type: 'investment_certificate', investment_id: invId });
    },
    x: 5, y: 5, width: 200, windowWidth: 700,
  });
}

async function _preloadLogo() {
  try {
    const toDataUrl = async (url) => {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const blob = await resp.blob();
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload  = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    };
    _cachedLogoDataUrl        = await toDataUrl(new URL('../assets/logo.png',         window.location.href).href);
    _cachedLogoOutlineDataUrl = await toDataUrl(new URL('../assets/logo-outline.png', window.location.href).href);
  } catch (_) {}
}

/* ── PDF helper: get jsPDF instance ── */
function _getPDF(orientation = 'portrait') {
  // jsPDF 2.x UMD exposes window.jspdf.jsPDF; older builds use window.jsPDF
  const lib = (window.jspdf && window.jspdf.jsPDF) ? window.jspdf.jsPDF
            : (window.jsPDF) ? window.jsPDF
            : null;
  if (!lib) {
    Toast.error('PDF library not loaded — please refresh the page and try again.');
    return null;
  }
  return new lib({ orientation, unit: 'mm', format: 'a4' });
}

/* ── PDF: watermark (centred logo outline at low opacity) ── */
function _pdfWatermark(doc) {
  if (!_cachedLogoOutlineDataUrl) return;
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const size = 100; // mm
  doc.saveGraphicsState?.();
  // jsPDF doesn't support native opacity for images; draw at reduced opacity via GState if available
  try { doc.setGState(new doc.GState({ opacity: 0.05 })); } catch (_) {}
  doc.addImage(_cachedLogoOutlineDataUrl, 'PNG', (W - size) / 2, (H - size) / 2, size, size);
  try { doc.setGState(new doc.GState({ opacity: 1 })); } catch (_) {}
  doc.restoreGraphicsState?.();
}

/* ── PDF: dark header bar ── */
function _pdfHeader(doc, title, subtitle) {
  const W = doc.internal.pageSize.getWidth();
  // Dark header band
  doc.setFillColor(48, 48, 48); // #303030
  doc.rect(0, 0, W, 38, 'F');
  // Gold accent line
  doc.setFillColor(255, 155, 12);
  doc.rect(0, 38, W, 3, 'F');
  // Logo icon (square lotus mark) + brand name text
  if (_cachedLogoDataUrl) {
    doc.addImage(_cachedLogoDataUrl, 'PNG', 9, 7, 22, 22);
  }
  const textX = _cachedLogoDataUrl ? 34 : 14;
  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 155, 12);
  doc.text('SV Capital', textX, 17);
  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(156, 163, 175);
  doc.text('SV Capital (Pty) Ltd', textX, 24);
  // Document title (right aligned)
  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text(title, W - 14, 17, { align: 'right' });
  if (subtitle) {
    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(156, 163, 175);
    doc.text(subtitle, W - 14, 24, { align: 'right' });
  }
  doc.setTextColor(0, 0, 0); // reset
  return 48; // Y position after header
}

/* ── PDF: footer ── */
function _pdfFooter(doc) {
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.3);
  doc.line(14, H - 16, W - 14, H - 16);
  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(107, 114, 128);
  doc.text('This document is issued by SV Capital (Pty) Ltd · Confidential · Not for distribution', 14, H - 10);
  doc.text(`Generated: ${new Date().toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' })}`, W - 14, H - 10, { align: 'right' });
  doc.setTextColor(0, 0, 0);
}

/* ── Info row helper for PDF ── */
function _pdfInfoRow(doc, label, value, y, labelX = 14, valueX = 75) {
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(107, 114, 128);
  doc.text(label, labelX, y);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(26, 26, 26);
  doc.text(String(value || '—'), valueX, y);
  return y + 6;
}

/* downloadCertificate(investmentId) */
async function downloadCertificate(investmentId) {
  try {
  const inv = PORTAL.investments.find(i => String(i.id) === String(investmentId));
  if (!inv) { Toast.error('Investment not found — please refresh and try again.'); return; }
  const investor = PORTAL.investor;
  const pool = (PORTAL.pools || []).find(p => p.id === inv.pool_id) || {};

  const doc = _getPDF('portrait');
  if (!doc) return;

  const W = doc.internal.pageSize.getWidth();

  // Header
  let y = _pdfHeader(doc, 'INVESTMENT CERTIFICATE', `#${inv.id}`);
  _pdfWatermark(doc);

  // Certificate outer box — spans full content area
  const certBoxY = y + 6;
  doc.setFillColor(255, 249, 235);
  doc.setDrawColor(255, 155, 12);
  doc.setLineWidth(0.8);
  doc.roundedRect(14, certBoxY, W - 28, 155, 4, 4, 'FD');

  // Title strip inside outer box
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(180, 100, 0);
  doc.text('CERTIFICATE OF INVESTMENT', W / 2, certBoxY + 9, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(120, 80, 0);
  doc.text('This certifies that the investor has made a valid investment with SV Capital.', W / 2, certBoxY + 16, { align: 'center' });

  // Divider line between title and info panels
  doc.setDrawColor(255, 155, 12);
  doc.setLineWidth(0.3);
  doc.line(18, certBoxY + 21, W - 18, certBoxY + 21);

  y = certBoxY + 26;

  // Two-column info layout
  const leftX  = 14;
  const rightX = W / 2 + 4;
  const valLeft  = 70;
  const valRight = W / 2 + 54;

  doc.setFillColor(255, 255, 255);
  doc.roundedRect(leftX + 4, y, (W - 28) / 2 - 6, 62, 2, 2, 'F');
  doc.roundedRect(rightX, y, (W - 28) / 2 - 6, 62, 2, 2, 'F');

  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(107, 114, 128);
  doc.text('INVESTOR DETAILS', leftX + 8, y + 8);
  doc.text('INVESTMENT DETAILS', rightX + 4, y + 8);

  let ly = y + 16;
  let ry = y + 16;

  /* Values are wrapped to the width left inside their own panel. doc.text()
     takes a point, not a box, and draws straight past the edge of the page if
     the string is long enough — which a migrated investment id
     ("INV-MIGR-" plus a 20-character key) comfortably is. It ran over the
     panel, over the certificate border and off the sheet.

     The panel's right edge is derived from the same expressions that drew it,
     so the two cannot drift apart. */
  const PANEL_W    = (W - 28) / 2 - 6;
  const leftValMax  = (leftX + 4 + PANEL_W) - valLeft  - 5;
  const rightValMax = (rightX + PANEL_W)    - valRight - 5;
  const LINE = 4.2;

  const infoAt = (lbl, val, lblX, valX, maxW, atY) => {
    doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.setTextColor(107, 114, 128);
    doc.text(lbl, lblX, atY);
    doc.setFont('helvetica', 'normal'); doc.setTextColor(26, 26, 26);
    const lines = doc.splitTextToSize(String(val || '—'), maxW);
    doc.text(lines, valX, atY);
    return Math.max(7, lines.length * LINE + 2.8);
  };
  const infoL = (lbl, val) => { ly += infoAt(lbl, val, leftX + 8,  valLeft,  leftValMax,  ly); };
  const infoR = (lbl, val) => { ry += infoAt(lbl, val, rightX + 4, valRight, rightValMax, ry); };

  infoL('Investor Name', `${investor.first_name} ${investor.last_name}`);
  infoL('Investor ID', investor.id);
  infoL('Email', investor.email || '—');
  const _ficaPdfLabels = { approved:'KYC VERIFIED', verified:'KYC VERIFIED', rejected:'REJECTED', Declined:'REJECTED', not_started:'NO FICA UPLOADED', Unverified:'NO FICA UPLOADED', submitted:'PENDING REVIEW', in_progress:'PENDING REVIEW', pending:'PENDING REVIEW', Pending:'PENDING REVIEW', Outstanding:'PENDING REVIEW', Approved:'KYC VERIFIED' };
  infoL('FICA Status', _ficaPdfLabels[investor.fica_status] || _ficaPdfLabels[_normFicaStatus(investor.fica_status)] || 'PENDING REVIEW');

  infoR('Investment ID', inv.id);
  infoR('Pool Name', inv.pool_name || pool.name || '—');
  infoR('Amount Invested', Utils.rand(inv.amount));

  y = Math.max(ly, ry) + 4;

  doc.setFillColor(255, 255, 255);
  doc.roundedRect(leftX + 4, y, W - 36, 26, 2, 2, 'F');

  let iy = y + 10;
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold'); doc.setTextColor(107, 114, 128);
  doc.text('Start Date', leftX + 8, iy);
  doc.text('Maturity Date', W / 2 - 18, iy);
  doc.text('Status', W - 58, iy);

  doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
  doc.setTextColor(26, 26, 26);
  doc.text(Utils.date(inv.investment_date || inv.start_date), leftX + 8, iy + 8);
  doc.text(Utils.date(inv.maturity_date || inv.end_date), W / 2 - 18, iy + 8);
  const statusColor = inv.status === 'active' ? [47, 140, 155] : inv.status === 'paid_out' ? [34, 197, 94] : [156, 163, 175];
  doc.setTextColor(...statusColor);
  doc.text((inv.status || '').toUpperCase(), W - 58, iy + 8);

  y += 32;

  // Disclaimer
  y += 6;
  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'italic');
  doc.setTextColor(156, 163, 175);
  doc.text('This certificate is a record of investment and does not constitute a guarantee of returns. All investments are subject to the terms and conditions of SV Capital.', leftX + 4, y, { maxWidth: W - 36 });
  y += 8;
  doc.setFontSize(6.5);
  doc.text('IMPORTANT NOTICE: This investment is not a regulated financial product under the Financial Sector Conduct Authority (FSCA) and is not covered by the Financial Advisory and Intermediary Services Act (FAIS) or the Collective Investment Schemes Control Act (CISCA). This investment is managed solely by SV Capital (Pty) Ltd. Investors should be aware that their capital is at risk and there is no guarantee of returns. Past performance is not indicative of future results.', leftX + 4, y, { maxWidth: W - 36 });

  _pdfFooter(doc);
  svcDeliverToast(await svcDeliverFile(doc.output('blob'), `SVC-Certificate-${inv.id}.pdf`,
                                      'Certificate'), 'Certificate');
  } catch (err) {
    console.error('[downloadCertificate]', err);
    Toast.error('Could not generate certificate: ' + (err.message || 'unknown error'));
  }
}

/* downloadReceipt(transactionId) */
async function downloadReceipt(transactionId) {
  const txn = PORTAL.transactions.find(t => t.id === transactionId);
  if (!txn) { Toast.error('Transaction not found'); return; }
  const investor = PORTAL.investor;

  const doc = _getPDF('portrait');
  if (!doc) return;

  const W = doc.internal.pageSize.getWidth();

  // Header
  let y = _pdfHeader(doc, 'DEPOSIT RECEIPT', `REF: ${txn.reference || txn.id}`);
  y += 8;

  // Amount hero box
  doc.setFillColor(240, 253, 244);
  doc.setDrawColor(34, 197, 94);
  doc.setLineWidth(0.5);
  doc.roundedRect(14, y, W - 28, 30, 3, 3, 'FD');
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(22, 101, 52);
  doc.text('AMOUNT RECEIVED', W / 2, y + 8, { align: 'center' });
  doc.setFontSize(22);
  doc.setTextColor(21, 128, 61);
  doc.text(Utils.rand(Math.abs(txn.amount)), W / 2, y + 22, { align: 'center' });
  y += 38;

  // Details table
  doc.setFillColor(247, 248, 250);
  doc.roundedRect(14, y, W - 28, 74, 2, 2, 'F');

  const details = [
    ['Receipt No.',       txn.id],
    ['Investor',          `${investor.first_name} ${investor.last_name} (${investor.id})`],
    ['Date',              Utils.date(txn.transaction_date || txn.created_at)],
    ['Amount',            Utils.rand(Math.abs(txn.amount))],
    ['Payment Method',    txn.description || 'Bank Transfer'],
    ['Reference',         txn.reference || '—'],
    ['Status',            (txn.status || 'completed').toUpperCase()],
  ];

  let dy = y + 12;
  details.forEach(([label, value]) => {
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(107, 114, 128);
    doc.text(label, 20, dy);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(26, 26, 26);
    doc.text(String(value), 90, dy);
    dy += 9;
  });

  y += 80;
  y += 10;

  // Thank you note
  doc.setFillColor(255, 249, 235);
  doc.setDrawColor(255, 155, 12);
  doc.setLineWidth(0.3);
  doc.roundedRect(14, y, W - 28, 16, 2, 2, 'FD');
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(180, 100, 0);
  doc.text('Thank you for investing with SV Capital', W / 2, y + 10, { align: 'center' });

  _pdfFooter(doc);
  svcDeliverToast(await svcDeliverFile(doc.output('blob'), `SVC-Receipt-${txn.id}.pdf`,
                                      'Receipt'), 'Receipt');
}

/* downloadSaStatement() — sub-account statement (matches main investor statement structure) */
async function downloadSaStatement(saId, saName) {
  const sa           = (PORTAL.subAccounts || []).find(a => a.id === saId) || { id: saId, name: saName, wallet_balance: 0 };
  const investments  = (PORTAL.investments  || []).filter(i => i.sub_account_id === saId);
  const transactions = (PORTAL.transactions || []).filter(t => t.sub_account_id === saId);
  const investor     = PORTAL.investor || {};

  /* Same arithmetic as the main statement, over this sub-account's rows only.
     It used to count every transaction whose status was not 'cancelled' — so a
     PENDING or REJECTED deposit was reported to the client as money in the
     account. Over a whole account life, so the range is deliberately open. */
  const _saF = computeStatementFigures({
    investor: { wallet_balance: sa.wallet_balance },
    transactions, investments,
    from: new Date(0), to: new Date(8640000000000000),
    complete: true,
  });

  const walletBal     = _saF.walletNow;
  const activeInvAmt  = _saF.activeInvAmt;
  const totalValue    = _saF.portfolioValueToday;
  const totalDeposits = _saF.deposits;
  const totalReturns  = _saF.returns;
  const totalInvested = totalDeposits;
  const activeInv     = _saF.activeInvCount;

  const now           = new Date();
  const generatedAt   = now.toLocaleString('en-ZA', { dateStyle: 'long', timeStyle: 'short' });
  /* Stable, not random: the same sub-account statement must carry the same
     reference every time it is produced. */
  const statementNumber = statementNumber_sa(sa.id);
  const logoUrl       = `${window.location.origin}/assets/sv-capital-logo-horizontal-outline-1.png`;
  const logoOutlineUrl = new URL('../assets/logo-outline.png', window.location.href).href;
  const saType        = sa.type ? sa.type.charAt(0).toUpperCase() + sa.type.slice(1) : 'Sub-Account';
  const parentName    = `${investor.first_name || ''} ${investor.last_name || ''}`.trim() || 'Parent Investor';

  // ─── PORTFOLIO SUMMARY ───
  const summarySection = `
    <section style="margin-bottom:36px">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;padding-bottom:12px;border-bottom:2px solid #fec24f">
        <div style="width:4px;height:22px;background:linear-gradient(180deg,#fec24f,#FF5229);border-radius:2px"></div>
        <h3 style="font-size:13px;font-weight:800;color:#1a1a1a;letter-spacing:0.06em;text-transform:uppercase;margin:0">Portfolio Summary</h3>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:12px;margin-bottom:20px">
        ${stmtKPIBox('Total Portfolio Value', fmtNum(totalValue), '#fec24f')}
        ${stmtKPIBox('Deposits', fmtNum(totalDeposits), '#656565')}
        ${stmtKPIBox('Returns Earned', fmtNum(totalReturns), '#22C55E')}
        ${stmtKPIBox('Wallet Balance', fmtNum(walletBal), '#0096ff')}
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        <div style="background:#F7F8FA;border-radius:8px;padding:14px;border:1px solid rgba(0,0,0,0.06)">
          <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.08em;color:#9ca3af;font-weight:700;margin-bottom:10px">Account Details</div>
          ${stmtInfoRow('Account Name', _esc(sa.name))}
          ${stmtInfoRow('Account ID', sa.id)}
          ${stmtInfoRow('Account Type', saType)}
          ${stmtInfoRow('Parent Investor', parentName)}
          ${stmtInfoRow('Investor ID', investor.id || '—')}
          ${stmtInfoRow('Email', investor.email || '—')}
        </div>
        <div style="background:#F7F8FA;border-radius:8px;padding:14px;border:1px solid rgba(0,0,0,0.06)">
          <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.08em;color:#9ca3af;font-weight:700;margin-bottom:10px">Investment Snapshot</div>
          ${stmtInfoRow('Total Investments', investments.length)}
          ${stmtInfoRow('Active Investments', activeInv)}
          ${stmtInfoRow('Matured', investments.filter(i => ['matured', 'paid_out'].includes(i.status)).length)}
          ${stmtInfoRow('Total Transactions', transactions.length)}
          ${stmtInfoRow('Total Deposits', fmtNum(transactions.filter(t => t.type === 'deposit').reduce((s, t) => s + Math.abs(Number(t.amount) || 0), 0)))}
          ${stmtInfoRow('Fees Charged', fmtNum(transactions.filter(t => t.type === 'fee').reduce((s, t) => s + Math.abs(Number(t.amount) || 0), 0)))}
        </div>
      </div>
    </section>`;

  // ─── PERFORMANCE ANALYSIS ───
  let performanceSection = '';
  if (investments.length > 0) {
    const byProduct = {};
    investments.forEach(inv => {
      const p = (inv.product_type === 'smme' ? 'short_term' : inv.product_type) || 'unknown';
      if (!byProduct[p]) byProduct[p] = { count: 0, capital: 0, returns: 0 };
      byProduct[p].count++;
      if (!inv.is_reinvestment) byProduct[p].capital += Number(inv.amount) || 0;
      byProduct[p].returns += Utils.investmentReturn(inv);
    });
    const perfRows = Object.entries(byProduct).map(([prod, d]) => {
      const pct  = d.capital > 0 ? ((d.returns / d.capital) * 100).toFixed(2) : '0.00';
      const info = getProductInfo(prod);
      return `<tr style="border-bottom:1px solid #f0f0f0">
        <td style="padding:8px 10px;font-size:11px;font-weight:700;color:#1a1a1a">${info.label}</td>
        <td style="padding:8px 10px;font-size:11px;color:#6b7280;text-align:center">${d.count}</td>
        <td style="padding:8px 10px;font-size:11px;color:#1a1a1a;text-align:right;font-weight:600">${fmtNum(d.capital)}</td>
        <td style="padding:8px 10px;font-size:11px;color:#22C55E;text-align:right;font-weight:700">${fmtNum(d.returns)}</td>
        <td style="padding:8px 10px;font-size:11px;color:#fec24f;text-align:right;font-weight:700">${pct}%</td>
      </tr>`;
    }).join('');
    performanceSection = `
      <section style="margin-bottom:36px">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;padding-bottom:12px;border-bottom:2px solid #656565">
          <div style="width:4px;height:22px;background:#656565;border-radius:2px"></div>
          <h3 style="font-size:13px;font-weight:800;color:#1a1a1a;letter-spacing:0.06em;text-transform:uppercase;margin:0">Performance Analysis</h3>
        </div>
        <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #eaeaea">
          <thead><tr style="background:#F7F8FA">
            <th style="padding:9px 10px;font-size:10px;text-align:left;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Product</th>
            <th style="padding:9px 10px;font-size:10px;text-align:center;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Count</th>
            <th style="padding:9px 10px;font-size:10px;text-align:right;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Capital</th>
            <th style="padding:9px 10px;font-size:10px;text-align:right;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Returns</th>
            <th style="padding:9px 10px;font-size:10px;text-align:right;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Return %</th>
          </tr></thead>
          <tbody>${perfRows}</tbody>
          <tfoot><tr style="background:#F7F8FA">
            <td colspan="2" style="padding:9px 10px;font-size:11px;font-weight:800;color:#1a1a1a">TOTAL</td>
            <td style="padding:9px 10px;font-size:11px;font-weight:800;color:#1a1a1a;text-align:right">${fmtNum(totalInvested)}</td>
            <td style="padding:9px 10px;font-size:11px;font-weight:800;color:#22C55E;text-align:right">${fmtNum(totalReturns)}</td>
            <td style="padding:9px 10px;font-size:11px;font-weight:800;color:#fec24f;text-align:right">${totalInvested > 0 ? ((totalReturns / totalInvested) * 100).toFixed(2) : 0}%</td>
          </tr></tfoot>
        </table>
      </section>`;
  }

  // ─── INVESTMENT DETAILS ───
  let investmentSection = '';
  if (investments.length > 0) {
    /* Newest first. This table mixes active and matured holdings, so it is
       ordered by the date each one began — the one date every row has. */
    const _saMs = v => { const d = new Date(v); return isNaN(d.getTime()) ? null : d.getTime(); };
    const _saStart = i => _saMs(i.start_date) ?? _saMs(i.created_at);
    const invSorted = investments.slice().sort((a, b) => {
      const x = _saStart(a), y = _saStart(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return y - x;
    });
    const invRows = invSorted.map(inv => {
      const info       = getProductInfo(inv.product_type);
      const poolRate2  = (Number(inv.pool_actual_rate) || 0) * 100;
      const rateCell   = poolRate2 > 0 ? `${poolRate2.toFixed(2)}%` : '—';
      const statusColor = inv.status === 'active' ? '#656565' : inv.status === 'paid_out' ? '#22C55E' : '#9ca3af';
      return `<tr style="border-bottom:1px solid #f0f0f0">
        <td style="padding:8px 10px;font-size:10px;color:#9ca3af;font-family:monospace">${inv.id}</td>
        <td style="padding:8px 10px;font-size:11px;font-weight:600;color:#1a1a1a">${_esc(inv.pool_name) || '—'}</td>
        <td style="padding:8px 10px"><span style="background:${info.bg};color:${info.color};font-size:9px;font-weight:700;padding:2px 7px;border-radius:20px;text-transform:uppercase;letter-spacing:0.05em">${info.label}</span></td>
        <td style="padding:8px 10px;font-size:11px;color:#1a1a1a;text-align:right;font-weight:700">${fmtNum(inv.amount)}</td>
        <td style="padding:8px 10px;font-size:11px;color:${rateCell === '—' ? '#9ca3af' : '#fec24f'};text-align:right;font-weight:700">${rateCell}</td>
        <td style="padding:8px 10px;font-size:11px;color:#1a1a1a;text-align:right">${fmtDate(inv.investment_date)}</td>
        <td style="padding:8px 10px;font-size:11px;color:#1a1a1a;text-align:right">${inv.maturity_date ? fmtDate(inv.maturity_date) : '—'}</td>
        <td style="padding:8px 10px"><span style="color:${statusColor};font-size:10px;font-weight:700;text-transform:uppercase">${inv.status}</span></td>
      </tr>`;
    }).join('');
    investmentSection = `
      <section style="margin-bottom:36px">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;padding-bottom:12px;border-bottom:2px solid #22C55E">
          <div style="width:4px;height:22px;background:linear-gradient(180deg,#22C55E,#16A34A);border-radius:2px"></div>
          <h3 style="font-size:13px;font-weight:800;color:#1a1a1a;letter-spacing:0.06em;text-transform:uppercase;margin:0">Investment Details</h3>
          <span style="margin-left:auto;font-size:10px;color:#9ca3af">${investments.length} records</span>
        </div>
        <div style="overflow-x:auto">
          <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #eaeaea;min-width:700px">
            <thead><tr style="background:#F7F8FA">
              <th style="padding:9px 10px;font-size:10px;text-align:left;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">ID</th>
              <th style="padding:9px 10px;font-size:10px;text-align:left;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Pool</th>
              <th style="padding:9px 10px;font-size:10px;text-align:left;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Product</th>
              <th style="padding:9px 10px;font-size:10px;text-align:right;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Amount</th>
              <th style="padding:9px 10px;font-size:10px;text-align:right;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Actual Rate</th>
              <th style="padding:9px 10px;font-size:10px;text-align:right;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Invested</th>
              <th style="padding:9px 10px;font-size:10px;text-align:right;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Maturity</th>
              <th style="padding:9px 10px;font-size:10px;text-align:left;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Status</th>
            </tr></thead>
            <tbody>${invRows}</tbody>
          </table>
        </div>
      </section>`;
  }

  // ─── TRANSACTION LEDGER ───
  const typeMap = { deposit: 'Deposit', withdrawal: 'Withdrawal', investment: 'Investment', return: 'Return', payout: 'Payout', fee: 'Fee', referral_bonus: 'Referral Bonus', gift_sent: 'Gift Sent', gift_received: 'Gift Received', reward: 'XP Reward', transfer_in: 'Transfer In', transfer_out: 'Transfer Out' };
  const sortedTxns = [...transactions].sort((a, b) => new Date(b.transaction_date || b.created_at) - new Date(a.transaction_date || a.created_at));
  const txnRows = sortedTxns.length > 0 ? sortedTxns.map(t => {
    const isPos    = !['withdrawal', 'fee', 'investment', 'gift_sent', 'transfer_out'].includes(t.type);
    const amt      = isPos ? `+${fmtNum(Math.abs(t.amount))}` : `-${fmtNum(Math.abs(t.amount))}`;
    const amtColor = isPos ? '#22C55E' : '#EF4444';
    return `<tr style="border-bottom:1px solid #f0f0f0">
      <td style="padding:7px 10px;font-size:10px;color:#9ca3af;font-family:monospace">${t.reference || '—'}</td>
      <td style="padding:7px 10px;font-size:11px;color:#1a1a1a">${typeMap[t.type] || t.type}</td>
      <td style="padding:7px 10px;font-size:11px;color:#1a1a1a">${t.description || '—'}</td>
      <td style="padding:7px 10px;font-size:11px;font-weight:700;color:${amtColor};text-align:right">${amt}</td>
      <td style="padding:7px 10px;font-size:11px;color:#9ca3af;text-align:right">${fmtDate(t.transaction_date || t.created_at)}</td>
      <td style="padding:7px 10px">
        <span style="background:${t.status === 'completed' ? '#dcfce7' : '#fef9c3'};color:${t.status === 'completed' ? '#16a34a' : '#92400e'};font-size:9px;font-weight:700;padding:2px 7px;border-radius:20px;text-transform:uppercase">${t.status || '—'}</span>
      </td>
    </tr>`;
  }).join('') : `<tr><td colspan="6" style="padding:20px;text-align:center;color:#9ca3af;font-size:11px">No transactions found for this account</td></tr>`;

  const totalTransferIn  = transactions.filter(t => t.type === 'transfer_in').reduce((s, t) => s + Math.abs(Number(t.amount) || 0), 0);
  const totalFees        = transactions.filter(t => t.type === 'fee').reduce((s, t) => s + Math.abs(Number(t.amount) || 0), 0);

  const ledgerSection = `
    <section style="margin-bottom:36px">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;padding-bottom:12px;border-bottom:2px solid #eda5ff">
        <div style="width:4px;height:22px;background:#eda5ff;border-radius:2px"></div>
        <h3 style="font-size:13px;font-weight:800;color:#1a1a1a;letter-spacing:0.06em;text-transform:uppercase;margin:0">Transaction Ledger</h3>
        <span style="margin-left:auto;font-size:10px;color:#9ca3af">${transactions.length} transactions · all time</span>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:16px">
        ${stmtMiniBox('Total Deposits', fmtNum(totalDeposits + totalTransferIn), '#22C55E')}
        ${stmtMiniBox('Total Invested', fmtNum(totalInvested), '#656565')}
        ${stmtMiniBox('Fees Charged', fmtNum(totalFees), '#EF4444')}
      </div>
      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #eaeaea;min-width:600px">
          <thead><tr style="background:#F7F8FA">
            <th style="padding:9px 10px;font-size:10px;text-align:left;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Reference</th>
            <th style="padding:9px 10px;font-size:10px;text-align:left;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Type</th>
            <th style="padding:9px 10px;font-size:10px;text-align:left;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Description</th>
            <th style="padding:9px 10px;font-size:10px;text-align:right;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Amount</th>
            <th style="padding:9px 10px;font-size:10px;text-align:right;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Date</th>
            <th style="padding:9px 10px;font-size:10px;text-align:left;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em">Status</th>
          </tr></thead>
          <tbody>${txnRows}</tbody>
        </table>
      </div>
    </section>`;

  // ─── FULL DOCUMENT ───
  const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>SV Capital — Sub-Account Statement · ${_esc(sa.name)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <style>
    *,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Poppins',-apple-system,BlinkMacSystemFont,sans-serif;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact;color:#1a1a1a}
    @page{size:A4;margin:0}
    @media print{.no-print{display:none!important}.print-body{padding-top:0!important}}
    .no-print{position:fixed;top:0;left:0;right:0;background:#1a1a1a;padding:12px 24px;display:flex;justify-content:space-between;align-items:center;z-index:999;box-shadow:0 2px 12px rgba(0,0,0,0.3)}
    .no-print span{color:#fff;font-size:13px;font-weight:600}
    .no-print button{background:linear-gradient(135deg,#fec24f,#FF5229);color:#fff;border:none;padding:8px 22px;border-radius:6px;font-size:13px;font-weight:700;cursor:pointer}
    .print-body{padding-top:52px}
  </style>
</head>
<body>
  <div class="no-print">
    <span>SV Capital — Sub-Account Statement · ${_esc(sa.name)}</span>
    <button onclick="window.print()">⬇&nbsp; Save as PDF / Print</button>
  </div>
  <div class="print-body">
    <div style="font-family:'Poppins',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1a1a1a;background:#fff;min-height:100%;position:relative">
      <div style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);pointer-events:none;z-index:0;opacity:0.04;width:480px;height:480px;background:url('${logoOutlineUrl}') center/contain no-repeat;print-color-adjust:exact;-webkit-print-color-adjust:exact"></div>
      <div style="background:#303030;padding:24px 40px;display:flex;align-items:center;justify-content:space-between;position:relative;z-index:1">
        <div style="background:#fff;padding:8px 14px;border-radius:8px;display:inline-block"><img src="${logoUrl}" alt="SV Capital" style="height:40px;width:auto;max-width:220px;object-fit:contain;display:block"></div>
        <div style="text-align:right">
          <div style="font-size:16px;font-weight:800;color:#fec24f;letter-spacing:0.04em">SUB-ACCOUNT STATEMENT</div>
          <div style="font-size:10px;color:rgba(255,255,255,0.55);margin-top:4px"># ${statementNumber}</div>
          <div style="font-size:10px;color:rgba(255,255,255,0.55);margin-top:2px">Generated: ${generatedAt}</div>
        </div>
      </div>
      <div style="background:linear-gradient(90deg,rgba(254,194,79,0.08),rgba(47,140,155,0.06));border-top:3px solid #fec24f;border-bottom:1px solid rgba(0,0,0,0.06);padding:12px 40px;display:flex;align-items:center;justify-content:space-between">
        <div style="display:flex;align-items:center;gap:6px">
          <span style="font-size:10px;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.08em">Account:</span>
          <span style="font-size:12px;font-weight:800;color:#1a1a1a">${_esc(sa.name)}</span>
          <span style="background:rgba(237,165,255,0.12);color:#c070d8;font-size:9px;font-weight:700;padding:2px 8px;border-radius:20px;border:1px solid rgba(237,165,255,0.25);margin-left:4px">${saType}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px">
          <span style="font-size:10px;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.08em">Investor:</span>
          <span style="font-size:12px;font-weight:800;color:#1a1a1a">${parentName}</span>
          <span style="background:rgba(254,194,79,0.1);color:#ff5229;font-size:9px;font-weight:700;padding:2px 8px;border-radius:20px;border:1px solid rgba(254,194,79,0.2);margin-left:4px">${investor.id || ''}</span>
        </div>
      </div>
      <div style="padding:32px 40px">
        ${summarySection}
        ${performanceSection}
        ${investmentSection}
        ${ledgerSection}
      </div>
      <div style="background:#F7F8FA;border-top:3px solid #fec24f;padding:20px 40px">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:10px">
          <div>
            <div style="font-size:10px;font-weight:700;color:#1a1a1a;margin-bottom:3px">SV Capital (Pty) Ltd</div>
            <div style="font-size:9px;color:#9ca3af">enquiry@svcapital.co.za · www.svcapital.co.za</div>
          </div>
          <div style="text-align:right">
            <div style="font-size:9px;color:#c1c7d0">This statement is computer generated and does not require a signature.</div>
          </div>
        </div>
        <div style="font-size:7.5px;color:#b0b8c4;border-top:1px solid rgba(0,0,0,0.06);padding-top:8px;line-height:1.5">
          IMPORTANT NOTICE: This investment is not a regulated financial product under the Financial Sector Conduct Authority (FSCA) and is not covered by the Financial Advisory and Intermediary Services Act (FAIS) or the Collective Investment Schemes Control Act (CISCA). This investment is managed solely by SV Capital (Pty) Ltd. Capital is at risk and returns are not guaranteed.
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;

  const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
  const url  = URL.createObjectURL(blob);
  /* window.open on a blob is a no-op in the app's WebView — no new tab,
     no error. The share sheet is the route a phone actually has, and the
     browser keeps the tab it has always had. */
  if (window.__SVC_NATIVE__) {
    svcDeliverToast(await svcDeliverFile(blob, `SVC-Statement-${(saName || 'Account').replace(/[^a-zA-Z0-9_-]/g, '-')}-${now.toISOString().slice(0, 10)}.html`, 'Statement'), 'Statement');
  } else {
    const win = window.open(url, '_blank');
    if (!win) svcDeliverToast(await svcDeliverFile(blob, `SVC-Statement-${(saName || 'Account').replace(/[^a-zA-Z0-9_-]/g, '-')}-${now.toISOString().slice(0, 10)}.html`, 'Statement'), 'Statement');
  }
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

function openRiskQuestionnaire() {
  // Clear all radio selections
  document.querySelectorAll('#riskModal input[type=radio]').forEach(r => r.checked = false);
  Modal.open('riskModal');
}

async function submitRiskQuestionnaire() {
  // Read all 5 radio values
  const scores = [1, 2, 3, 4, 5].map(n => {
    const checked = document.querySelector(`input[name="rq${n}"]:checked`);
    return checked ? parseInt(checked.value) : null;
  });

  if (scores.some(s => s === null)) {
    Toast.error('Please answer all 5 questions before submitting.');
    return;
  }

  const total = scores.reduce((a, b) => a + b, 0);
  let result;
  if (total <= 8) result = 'conservative';
  else if (total <= 11) result = 'moderate';
  else result = 'aggressive';

  try {
    await API._fetch('PATCH', `tables/investors/${PORTAL.investor.id}`, { risk_profile: result });
    PORTAL.investor.risk_profile = result;
    Modal.close('riskModal');
    Toast.success(`Your risk profile: ${result.charAt(0).toUpperCase() + result.slice(1)}. Your dashboard has been updated.`);
    renderRiskProfile();
  } catch (e) {
    console.warn('Risk profile save error:', e);
    // Still update locally even if server fails
    PORTAL.investor.risk_profile = result;
    Modal.close('riskModal');
    Toast.success(`Your risk profile: ${result.charAt(0).toUpperCase() + result.slice(1)}.`);
    renderRiskProfile();
  }
}

async function _loadStatementArchive() {
  const el = document.getElementById('statementArchiveBody');
  if (!el) return;
  try {
    const data = await API._fetch('GET', 'statements');
    const currentYear = new Date().getFullYear();
    const taxYear = new Date().getMonth() >= 2 ? currentYear : currentYear - 1; // Feb cutoff
    const taxSection = `
      <div style="margin-bottom:14px;padding:12px;background:rgba(254,194,79,0.06);border-radius:8px;border:1px solid rgba(254,194,79,0.2)">
        <div style="font-size:0.84rem;font-weight:700;margin-bottom:6px"><i class="fa-solid fa-file-shield" style="color:var(--gold);margin-right:6px"></i>Investment Income Certificate</div>
        <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px">Download your annual IT3(b)-style investment income summary for SARS submission.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${[taxYear, taxYear-1, taxYear-2].map(y => `<button class="btn btn--ghost btn--sm" onclick="generateTaxCertificate(${y})" style="font-size:0.75rem"><i class="fa-solid fa-file-lines"></i> ${y}/${y+1}</button>`).join('')}
        </div>
      </div>`;
    if (!data.statements || !data.statements.length) {
      el.innerHTML = taxSection + '<div style="color:var(--text-muted);font-size:0.82rem;text-align:center;padding:12px 0">No statements available yet. Statements are generated on the 1st of each month.</div>';
      return;
    }
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    el.innerHTML = taxSection + `<div style="display:flex;flex-direction:column;gap:6px">${data.statements.map(s => `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;background:var(--surface2,#f8f9fa);border-radius:8px">
        <div style="font-size:0.84rem;font-weight:600">${months[s.period_month-1]} ${s.period_year} Statement</div>
        <a href="${(window.__SVC_API_BASE__ || '/api/')}statements/${s.id}/pdf" target="_blank" class="btn btn--ghost btn--sm" style="font-size:0.75rem"><i class="fa-solid fa-download"></i> PDF</a>
      </div>`).join('')}</div>`;
  } catch (_) {
    if (el) el.innerHTML = '<div style="color:var(--text-muted);font-size:0.82rem;text-align:center;padding:12px 0">Unable to load statements</div>';
  }
}

/* _downloadTaxCert is gone.
 *
 * It was a SECOND tax certificate, built in the browser with jsPDF, and it
 * was wrong in three ways at once. It printed `totalReturns` and dropped
 * `maturedReturns` — the figure the endpoint returns separately and which,
 * for a client whose income comes from maturities, IS their income; so the
 * certificate reported a fraction of what they earned. It ended in
 * doc.save(), which is an anchor download and does nothing inside a WebView,
 * so in the packaged app it built a PDF and silently dropped it — reported as
 * "Investment Income Certificates are not loading nor is there a download
 * option". And it destructured window.jspdf without checking, so a missing
 * library threw before any of that.
 *
 * The buttons now call generateTaxCertificate(year), which asks the server
 * for the same payload the admin console reads and renders it with the same
 * builder — the one that excludes a maturity settlement typed as income, and
 * that reaches the share sheet on a phone. A client and a staff member
 * cannot be shown two different answers to what the client earned. */

/* load2FAStatus — fetches 2FA status and updates all UI elements */
async function load2FAStatus() {
  try {
    const data = await API._fetch('GET', 'auth/2fa/status');
    const enabled = !!data.enabled;

    // Update button
    const label = document.getElementById('twoFAToggleLabel');
    if (label) label.textContent = enabled ? 'Disable 2FA' : 'Enable 2FA';
    const btn = document.getElementById('twoFAToggleBtn');
    if (btn) {
      btn.className = enabled
        ? 'btn btn--danger btn--full'
        : 'btn btn--secondary btn--full';
    }

    // Update status row
    const statusText = document.getElementById('twoFAStatusText');
    const statusBadge = document.getElementById('twoFAStatusBadge');
    const resetDue = enabled && !!data.resetDue;
    if (statusText) statusText.textContent = resetDue ? 'On — but please set it up again (see above)'
      : enabled ? 'Enabled — your account is protected' : 'Not enabled — recommended for security';
    if (statusBadge) {
      statusBadge.style.display = 'inline-block';
      statusBadge.innerHTML = resetDue
        ? '<span class="badge badge--gold"><i class="fa-solid fa-rotate"></i> Set up again</span>'
        : enabled
        ? '<span class="badge badge--green"><i class="fa-solid fa-check"></i> Enabled</span>'
        : '<span class="badge badge--gray">Disabled</span>';
    }
    _render2FAResetNotice(resetDue);
    if (resetDue) _prompt2FAReset();

    return enabled;
  } catch (e) {
    const label = document.getElementById('twoFAToggleLabel');
    if (label) label.textContent = 'Enable 2FA';
    const statusText = document.getElementById('twoFAStatusText');
    if (statusText) statusText.textContent = 'Status unavailable';
  }
}

async function _loadLoginHistory() {
  const el = document.getElementById('loginHistoryList');
  if (!el) return;
  try {
    const data = await API._fetch('GET', 'auth/login-history');
    if (!data.events || !data.events.length) {
      el.innerHTML = '<div style="color:var(--text-muted)">No login history yet</div>';
      return;
    }
    el.innerHTML = data.events.slice(0, 5).map(e => {
      const ua = e.user_agent || '';
      const device = ua.includes('Mobile') || ua.includes('Android') ? '📱 Mobile' : '💻 Desktop';
      const browser = ua.includes('Chrome') ? 'Chrome' : ua.includes('Firefox') ? 'Firefox' : ua.includes('Safari') ? 'Safari' : 'Browser';
      const date = new Date(e.login_at).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      return `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(0,0,0,0.05)">
        <div><span style="font-weight:600">${device} · ${browser}</span><br><span style="color:var(--text-muted)">${_esc(e.ip_address) || 'Unknown IP'}</span></div>
        <div style="text-align:right;white-space:nowrap">${date}</div>
      </div>`;
    }).join('');
  } catch (_) {
    if (el) el.innerHTML = '<div style="color:var(--text-muted)">Unable to load login history</div>';
  }
}

/* Override renderMyTickets to add "View Conversation" button */
function renderMyTickets() {
  const body = document.getElementById('myTicketsBody');
  if (!PORTAL.tickets.length) {
    body.innerHTML = `<div class="empty-state">
      <i class="fa-solid fa-headset"></i>
      <div class="empty-state__title">No support tickets yet</div>
      <div class="empty-state__sub">Use the form below to submit a ticket if you have questions or need assistance with your account.</div>
    </div>`;
    return;
  }

  body.innerHTML = PORTAL.tickets.map(t => {
    const hasAdminReply = !!(t.admin_response && t.admin_response.trim());
    const unreadBadge = hasAdminReply
      ? '<span style="background:#ef4444;color:#fff;font-size:0.62rem;font-weight:800;padding:2px 7px;border-radius:20px;margin-left:6px">NEW</span>'
      : '';
    return `
      <div class="my-ticket-item" style="padding:12px 14px;border-radius:10px;border:1px solid rgba(0,0,0,0.07);margin-bottom:8px;background:var(--ci-bg-light,#F7F8FA)">
        <div class="my-ticket-header" style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:4px">
          <span class="my-ticket-subject" style="font-weight:700;font-size:0.86rem;color:#1a1a1a;flex:1">${_esc(t.subject)}</span>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
            ${unreadBadge}
            ${Utils.statusBadge(t.status)}
          </div>
        </div>
        <div class="my-ticket-meta" style="font-size:0.74rem;color:var(--text-muted);margin-bottom:8px">${Utils.date(t.created_at)} &middot; ${(t.category || '').replace(/_/g, ' ')}</div>
        ${hasAdminReply ? `<div style="font-size:0.78rem;color:#1a1a1a;background:rgba(47,140,155,0.08);border:1px solid rgba(47,140,155,0.2);border-radius:6px;padding:6px 10px;margin-bottom:8px"><strong style="color:#656565">Support:</strong> ${(t.admin_response || '').slice(0, 120)}${(t.admin_response || '').length > 120 ? '…' : ''}</div>` : ''}
        <button class="btn btn--ghost btn--sm" onclick="openTicketConversation('${t.id}')" style="font-size:0.78rem;padding:5px 12px">
          <i class="fa-solid fa-comment-dots"></i> View Conversation
        </button>
      </div>
    `;
  }).join('');
}

async function openTicketConversation(ticketId) {
  _activeTicketId = ticketId;
  const ticket = PORTAL.tickets.find(t => t.id === ticketId);
  if (!ticket) return;

  // Show conversation panel, hide new ticket form area
  document.getElementById('myTicketsPanel').style.display = 'none';
  const convPanel = document.getElementById('ticketConversationPanel');
  convPanel.style.display = '';

  // Set header info
  const subjectEl = document.getElementById('convTicketSubject');
  if (subjectEl) subjectEl.textContent = ticket.subject;
  const statusEl = document.getElementById('convTicketStatus');
  if (statusEl) statusEl.innerHTML = Utils.statusBadge(ticket.status);

  // Render loading state
  const thread = document.getElementById('ticketConversationThread');
  if (thread) thread.innerHTML = '<div style="text-align:center;padding:16px;color:var(--text-muted)"><i class="fa-solid fa-spinner fa-spin"></i> Loading conversation…</div>';

  // Fetch replies from ticket_replies table
  let replies = [];
  try {
    const res = await API._fetch('GET', 'tables/ticket_replies', null, { ticket_id: ticketId, limit: 100 });
    replies = res.data || [];
  } catch (e) {
    // table may not exist yet — fall back to just the ticket message + admin_response
    replies = [];
  }

  // Build thread: original message first, then replies, then admin_response if no replies
  const messages = [];

  // Original investor message
  messages.push({
    sender: 'investor',
    text: ticket.message || '',
    time: ticket.created_at,
    name: `${PORTAL.investor?.first_name || ''} ${PORTAL.investor?.last_name || ''}`.trim() || 'You',
  });

  // Replies from ticket_replies table
  replies.sort((a, b) => new Date(a.created_at) - new Date(b.created_at)).forEach(r => {
    messages.push({
      sender: r.sender === 'investor' ? 'investor' : 'admin',
      text: r.message || '',
      time: r.created_at,
      name: r.sender === 'investor' ? 'You' : 'SV Capital Support',
    });
  });

  // If no replies from table but admin_response exists on the ticket, show it
  if (!replies.length && ticket.admin_response && ticket.admin_response.trim()) {
    messages.push({
      sender: 'admin',
      text: ticket.admin_response,
      time: ticket.responded_at || ticket.updated_at || ticket.created_at,
      name: 'SV Capital Support',
    });
  }

  if (thread) {
    thread.innerHTML = messages.map(m => {
      const isInvestor = m.sender === 'investor';
      const wrapClass = isInvestor ? 'chat-bubble-wrap--investor' : 'chat-bubble-wrap--admin';
      const bubbleClass = isInvestor ? 'chat-bubble--investor' : 'chat-bubble--admin';
      return `
        <div class="chat-bubble-wrap ${wrapClass}">
          <div class="chat-bubble-meta">${m.name} &middot; ${Utils.date(m.time)}</div>
          <div class="chat-bubble ${bubbleClass}">${(m.text || '').replace(/\n/g, '<br>')}</div>
        </div>
      `;
    }).join('');
    // Scroll to bottom
    thread.scrollTop = thread.scrollHeight;
  }

  // Clear reply input
  const replyInput = document.getElementById('ticketReplyInput');
  if (replyInput) replyInput.value = '';
}

function closeTicketConversation() {
  _activeTicketId = null;
  document.getElementById('ticketConversationPanel').style.display = 'none';
  document.getElementById('myTicketsPanel').style.display = '';
}

async function sendTicketReply() {
  if (!_activeTicketId) return;
  const input = document.getElementById('ticketReplyInput');
  const message = (input?.value || '').trim();
  if (!message) { Toast.error('Please enter a reply message'); return; }

  try {
    // Try to post to ticket_replies table
    await API._fetch('POST', 'tables/ticket_replies', {
      id: Utils.genId('RPL'),
      ticket_id: _activeTicketId,
      sender: 'investor',
      sender_id: PORTAL.investor?.id || DEMO_INVESTOR_ID,
      sender_name: `${PORTAL.investor?.first_name || ''} ${PORTAL.investor?.last_name || ''}`.trim(),
      message,
      created_at: new Date().toISOString(),
    });
  } catch (e) {
    // ticket_replies table may not exist — update the ticket message instead
    const ticket = PORTAL.tickets.find(t => t.id === _activeTicketId);
    const existingMsg = ticket ? (ticket.message || '') : '';
    const appendedMsg = existingMsg + `\n\n[Investor reply ${new Date().toLocaleDateString('en-ZA')}]: ${message}`;
    try {
      await API._fetch('PATCH', `tables/support_tickets/${_activeTicketId}`, { message: appendedMsg });
      if (ticket) ticket.message = appendedMsg;
    } catch (e2) {
      Toast.error('Could not send reply. Please try again.');
      return;
    }
  }

  Toast.success('Reply sent!');
  if (input) input.value = '';

  // Reload conversation
  await openTicketConversation(_activeTicketId);
}

function updateRecurringToggleStyle() {
  const toggle = document.getElementById('recurringEnabledToggle');
  const slider = document.getElementById('recurringToggleSlider');
  if (!slider) return;
  const on = !!(toggle && toggle.checked);
  slider.style.background = on ? '#fec24f' : '#ccc';
}

function openRecurringModal(prefill) {
  const inv     = PORTAL.investor;
  const toggle  = document.getElementById('recurringEnabledToggle');
  const amtEl   = document.getElementById('recurringAmount');
  const prodSel = document.getElementById('recurringProductSelect');
  const daySel  = document.getElementById('recurringDay');

  if (toggle) {
    toggle.checked = !!(inv && inv.recurring_enabled);
    updateRecurringToggleStyle();
  }
  /* A prefill arrives when this was opened straight off an investment the
     client has just made: the amount and the product are the ones they chose a
     second ago, so asking them again is asking them to decide twice. Their own
     saved settings still win if they already have a schedule. */
  if (amtEl) amtEl.value = inv?.recurring_amount || (prefill && prefill.amount) || '';
  if (daySel && inv?.recurring_day)   daySel.value = inv.recurring_day;
  if (toggle && prefill && !inv?.recurring_enabled) { toggle.checked = true; updateRecurringToggleStyle(); }

  // Populate product types from pools that currently have an open pool
  if (prodSel) {
    const openProductTypes = [...new Set(
      (PORTAL.pools || [])
        .filter(p => p.status === 'open' && !_poolPastClose(p))
        .map(p => p.product_type)
        .filter(Boolean)
    )];
    prodSel.innerHTML = '<option value="">Select a product…</option>' +
      openProductTypes.map(pt => `<option value="${pt}">${Utils.productInfo(pt).label || pt}</option>`).join('');
    const wanted = inv?.recurring_product_type || (prefill && prefill.productType);
    if (wanted) {
      /* Matched canonically: a pool carrying `delivery_bikes` has to select the
         `delivery_bike` option, or the product silently comes back unset and
         the client is looking at a form that lost their answer. */
      const want = (typeof svcCanonProductType === 'function') ? svcCanonProductType(wanted) : wanted;
      const opt = [...prodSel.options].find(o => o.value &&
        ((typeof svcCanonProductType === 'function') ? svcCanonProductType(o.value) : o.value) === want);
      if (opt) prodSel.value = opt.value;
    }
  }

  Modal.open('recurringModal');
}

/* Offered at the moment an investment completes, which is the only moment a
   client has just proved they want this product and knows what it costs.

   Recurring contribution is the whole machinery for investing more over time —
   the columns, the nightly cron and a portal tab all exist — and production
   reports "0 investor(s) scheduled for today" because it lives two levels down,
   as a sub-tab inside the wallet. Nobody finds it. This does not move it; it
   asks once, at the point where the answer is most likely to be yes.

   A toast rather than a modal: they have just finished a task and interrupting
   a success with another form is how a helpful prompt becomes a nuisance. */
function offerRecurringAfterInvest(pool, poolAmount) {
  try {
    if (!pool || !(poolAmount > 0)) return;
    if (PORTAL.investor?.recurring_enabled) return;   // they already have one

    /* Asked at most once a fortnight. Somebody who invests weekly and keeps
       ignoring this should stop being asked; localStorage can throw or come
       back empty, so nothing here depends on it succeeding. */
    const KEY = 'svc_recurring_offer_at';
    let last = 0;
    try { last = parseInt(localStorage.getItem(KEY) || '0', 10) || 0; } catch (_) {}
    if (Date.now() - last < 14 * 24 * 60 * 60 * 1000) return;
    try { localStorage.setItem(KEY, String(Date.now())); } catch (_) {}

    const label = Utils.productInfo(pool.product_type).label || pool.product_type;
    SVC.track('svc_recurring_offer_shown', { pool_id: pool.id, product_type: pool.product_type });
    Toast.action(
      `Invest ${Utils.rand(poolAmount)} in ${label} every month?`,
      'Set it up',
      () => {
        SVC.track('svc_recurring_offer_taken', { pool_id: pool.id, product_type: pool.product_type });
        openRecurringModal({ amount: poolAmount, productType: pool.product_type });
      },
      'info');
  } catch (e) {
    /* An offer is not worth breaking a completed investment over. */
    console.warn('[recurring offer]', e && e.message);
  }
}

async function saveRecurringInvestment() {
  const toggle  = document.getElementById('recurringEnabledToggle');
  const amtEl   = document.getElementById('recurringAmount');
  const prodSel = document.getElementById('recurringProductSelect');
  const daySel  = document.getElementById('recurringDay');

  const enabled     = !!(toggle && toggle.checked);
  const amount      = parseFloat(amtEl?.value || 0);
  const productType = prodSel?.value || null;
  const day         = parseInt(daySel?.value || 1, 10);

  if (enabled) {
    if (!amount || amount < 100) { Toast.error('Please enter a monthly amount of at least R100'); return; }
    if (!productType) { Toast.error('Please select a product type'); return; }
    if (!day || day < 1 || day > 31) { Toast.error('Please select a valid day (1–31)'); return; }

    // Validate against the open pool's minimum investment
    const openPool = (PORTAL.pools || []).find(p => p.status === 'open' && !_poolPastClose(p) && p.product_type === productType);
    if (openPool) {
      const minInvest = parseFloat(openPool.min_investment) || 0;
      if (amount < minInvest) {
        Toast.error(`Minimum investment for this product is ${Utils.rand(minInvest)}`);
        return;
      }
      const platformFee = Math.round(amount * 0.01 * 100) / 100;
      const totalRequired = amount + platformFee;
      const walletBal = parseFloat(PORTAL.investor?.wallet_balance) || 0;
      if (walletBal < totalRequired) {
        Toast.warn(`Note: your wallet (${Utils.rand(walletBal)}) will need at least ${Utils.rand(totalRequired)} on the chosen day (${Utils.rand(amount)} + ${Utils.rand(platformFee)} platform fee).`);
      }
    }
  }

  const investorId = PORTAL.investor?.id || DEMO_INVESTOR_ID;
  try {
    await API._fetch('PATCH', `tables/investors/${investorId}`, {
      recurring_enabled:      enabled,
      recurring_amount:       enabled ? amount       : null,
      recurring_product_type: enabled ? productType  : null,
      recurring_day:          enabled ? day          : null,
    });

    if (PORTAL.investor) {
      PORTAL.investor.recurring_enabled      = enabled;
      PORTAL.investor.recurring_amount       = enabled ? amount      : null;
      PORTAL.investor.recurring_product_type = enabled ? productType : null;
      PORTAL.investor.recurring_day          = enabled ? day         : null;
    }

    Modal.close('recurringModal');
    SVC.track('svc_recurring_investment_set', { enabled, product_type: productType, amount, day });

    const PRODUCT_LABELS = { cattle:'Cattle Finance', solar_7yr:'Solar 7yr', solar_6yr:'Solar 6yr', solar_5yr:'Solar 5yr', short_term:'Short Term', smme:'Short Term', delivery_bike:'Delivery Bike', other:'Other' };
    if (enabled) {
      const suffix = day === 1 ? 'st' : day === 2 ? 'nd' : day === 3 ? 'rd' : 'th';
      Toast.success(`Recurring ${Utils.rand(amount)}/month into ${PRODUCT_LABELS[productType] || productType} set for the ${day}${suffix} of each month`);
    } else {
      Toast.success('Recurring investment disabled.');
    }

    _renderRecurringStatusSummary();
    if (document.getElementById('walletRecurringTab')?.style.display !== 'none') _renderRecurringTab();
    const badge = document.getElementById('recurringActiveBadge');
    if (badge) badge.style.display = enabled ? 'inline-flex' : 'none';
  } catch (e) {
    Toast.error('Failed to save recurring settings. Please try again.');
    console.error(e);
  }
}

function _renderRecurringStatusSummary() {
  const inv = PORTAL.investor;
  const summaryEl = document.getElementById('recurringStatusSummary');
  if (!summaryEl) return;

  const PRODUCT_LABELS = { cattle:'Cattle Finance', solar_7yr:'Solar 7yr', solar_6yr:'Solar 6yr', solar_5yr:'Solar 5yr', short_term:'Short Term', smme:'Short Term', delivery_bike:'Delivery Bike', other:'Other' };
  if (inv && inv.recurring_enabled && inv.recurring_amount && inv.recurring_product_type) {
    const day    = inv.recurring_day || 1;
    const suffix = day === 1 ? 'st' : day === 2 ? 'nd' : day === 3 ? 'rd' : 'th';
    summaryEl.style.display = '';
    summaryEl.innerHTML = `<i class="fa-solid fa-check-circle" style="color:#22c55e"></i> <strong>Active:</strong> ${Utils.rand(inv.recurring_amount)}/month into ${PRODUCT_LABELS[inv.recurring_product_type] || inv.recurring_product_type} on the ${day}${suffix}`;
  } else {
    summaryEl.style.display = 'none';
  }
}

/* CLOSING AN ACCOUNT.

   What was here POSTed to privacy/account, which only answers to DELETE, so
   it 404'd every single time. The catch then swallowed the 404, quietly
   filed a SUPPORT TICKET, and told the person "account deletion request
   submitted". They believed they had been erased. They had not, and under
   POPIA that is the worst of the three possible outcomes: worse than
   failing, because failing would have told them.

   Now it calls the right method, and shows what is in the way BEFORE the
   confirmation box rather than after — somebody who still has money here
   should be told that, not asked to type a phrase and then refused. */
async function openDeleteAccountModal() {
  const input = document.getElementById('deleteAccountConfirmInput');
  if (input) input.value = '';
  const host = document.getElementById('deleteAccountBlockers');
  const go   = document.getElementById('deleteAccountGo');
  if (host) host.innerHTML = '';
  Modal.open('deleteAccountModal');

  if (!host) return;
  let res;
  try {
    res = await API._fetch('GET', 'privacy/account/closure');
  } catch (e) {
    /* Not fatal: the DELETE refuses again with the same list, so the worst
       case is the old behaviour of finding out one step later. */
    return;
  }
  const blockers = (res && res.data && res.data.blockers) || [];
  if (go) go.disabled = blockers.length > 0;
  if (!blockers.length) return;

  host.innerHTML = `
    <div style="border:1px solid rgba(239,68,68,0.35);background:rgba(239,68,68,0.08);
         border-radius:10px;padding:12px 14px;margin-bottom:12px">
      <div style="font-weight:700;font-size:0.88rem;margin-bottom:6px">
        There ${blockers.length === 1 ? 'is one thing' : `are ${blockers.length} things`}
        to settle first
      </div>
      ${blockers.map(b => `
        <div style="padding:7px 0;border-top:1px solid rgba(255,255,255,0.06)">
          <div style="font-size:0.84rem;font-weight:600">${_esc(b.title)}</div>
          <div style="font-size:0.76rem;color:var(--text-muted);line-height:1.5">${_esc(b.detail || '')}</div>
          ${b.action ? `<div style="font-size:0.76rem;color:#eda5ff;margin-top:2px">${_esc(b.action)}</div>` : ''}
        </div>`).join('')}
      <div style="font-size:0.74rem;color:var(--text-muted);margin-top:8px">
        Your money stays yours either way \u2014 closing the account is just the
        last step, not a way to walk away from it.
      </div>
    </div>`;
}

async function confirmAccountDeletion() {
  const input = document.getElementById('deleteAccountConfirmInput');
  const value = (input?.value || '').trim();

  if (value !== 'DELETE MY ACCOUNT') {
    Toast.error('Please type exactly: DELETE MY ACCOUNT');
    return;
  }

  try {
    await API._fetch('DELETE', 'privacy/account', { confirm: 'DELETE MY ACCOUNT' });
    Modal.close('deleteAccountModal');
    Toast.success('Account closed. You are being signed out.');
    setTimeout(() => { window.location.href = '/login.html'; }, 2500);
  } catch (e) {
    /* Said, not swallowed. The old code turned a failure into a support
       ticket and a success message, which left somebody believing they had
       been erased when they had not. */
    const msg = (e && e.message) || '';
    Toast.error(msg || 'Could not close the account. Please try again.');
    if (/settle/i.test(msg)) openDeleteAccountModal();
  }
}

/**
 * Convert a base64url VAPID public key to a Uint8Array for pushManager.subscribe()
 */
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64  = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw     = atob(base64);
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

function _initPushNotifToggle() {
  const toggle     = document.getElementById('pushNotifToggle');
  const slider     = document.getElementById('pushNotifSlider');
  const statusText = document.getElementById('pushNotifStatusText');
  if (!toggle) return;

  const saved   = localStorage.getItem(PUSH_PREF_KEY);
  const enabled = saved === 'true';
  toggle.checked = enabled;
  if (slider) {
    slider.style.background = enabled ? '#fec24f' : '#ccc';
  }
  if (statusText) statusText.textContent = enabled
    ? 'Enabled — you will receive investment alerts'
    : 'Enable to receive investment alerts';
}

async function togglePushNotifications(checked) {
  const slider     = document.getElementById('pushNotifSlider');
  const statusText = document.getElementById('pushNotifStatusText');

  if (checked) {
    // Native Capacitor app — push is managed by native.js on startup
    if (window.__SVC_NATIVE__) {
      localStorage.setItem(PUSH_PREF_KEY, 'true');
      if (slider) slider.style.background = '#fec24f';
      if (statusText) statusText.textContent = 'Enabled — you will receive investment alerts';
      Toast.success('Push notifications enabled!');
      return;
    }

    // Check browser support
    if (!('Notification' in window)) {
      Toast.info('Push notifications are not supported in this browser. Install the SV Capital app (PWA) for notifications.');
      const toggle = document.getElementById('pushNotifToggle');
      if (toggle) toggle.checked = false;
      return;
    }

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      localStorage.setItem(PUSH_PREF_KEY, 'false');
      const toggle = document.getElementById('pushNotifToggle');
      if (toggle) toggle.checked = false;
      if (slider) slider.style.background = '#ccc';
      if (statusText) statusText.textContent = 'Permission denied — enable in browser settings';
      Toast.error('Notification permission denied. Please enable in your browser settings.');
      return;
    }

    // Get SW registration
    let swReg = window._swReg;
    if (!swReg && 'serviceWorker' in navigator) {
      try { swReg = await navigator.serviceWorker.ready; } catch (_) {}
    }

    if (!swReg) {
      Toast.error('Service worker not ready. Please reload and try again.');
      const toggle = document.getElementById('pushNotifToggle');
      if (toggle) toggle.checked = false;
      return;
    }

    try {
      // Fetch VAPID public key
      const keyRes = await fetch((window.__SVC_API_BASE__ || '/api/') + 'push/vapid-public-key');
      if (!keyRes.ok) throw new Error('Could not fetch VAPID public key');
      const { publicKey } = await keyRes.json();

      // Subscribe via push manager
      const subscription = await swReg.pushManager.subscribe({
        userVisibleOnly:      true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });

      // Send subscription to server
      const token  = (typeof Auth !== 'undefined' ? Auth.getToken() : null) || localStorage.getItem('svc_token');
      const subRes = await fetch((window.__SVC_API_BASE__ || '/api/') + 'push/subscribe', {
        method:  'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          subscription: subscription.toJSON(),
          userAgent:    navigator.userAgent,
        }),
      });

      if (!subRes.ok) throw new Error('Failed to save subscription on server');

      localStorage.setItem(PUSH_PREF_KEY, 'true');
      if (slider) slider.style.background = '#fec24f';
      if (statusText) statusText.textContent = 'Enabled — you will receive investment alerts';
      Toast.success('Push notifications enabled!');
    } catch (err) {
      console.error('[Push] subscribe error:', err);
      localStorage.setItem(PUSH_PREF_KEY, 'false');
      const toggle = document.getElementById('pushNotifToggle');
      if (toggle) toggle.checked = false;
      if (slider) slider.style.background = '#ccc';
      Toast.error('Could not enable push notifications: ' + err.message);
    }
  } else {
    // Unsubscribe
    try {
      let swReg = window._swReg;
      if (!swReg && 'serviceWorker' in navigator) {
        try { swReg = await navigator.serviceWorker.ready; } catch (_) {}
      }
      if (swReg) {
        const existing = await swReg.pushManager.getSubscription();
        if (existing) {
          const endpoint = existing.endpoint;
          await existing.unsubscribe();
          const token = (typeof Auth !== 'undefined' ? Auth.getToken() : null) || localStorage.getItem('svc_token');
          await fetch((window.__SVC_API_BASE__ || '/api/') + 'push/unsubscribe', {
            method:  'DELETE',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ endpoint }),
          }).catch(() => {});
        }
      }
    } catch (err) {
      console.warn('[Push] unsubscribe error:', err);
    }
    localStorage.setItem(PUSH_PREF_KEY, 'false');
    if (slider) slider.style.background = '#ccc';
    if (statusText) statusText.textContent = 'Disabled';
    Toast.info('Push notifications disabled.');
  }
}

/* pwaInstall, _dismissPwaPrompt and _dismissIosBanner were removed with the
   banners they drove. Nothing called them — no markup, no handler, anywhere
   in this repository — and pwaInstall read _pwaPromptEvt, which went with the
   listener that set it. Left in place they would have thrown on the first
   caller. The working equivalents are svcInitAppBanner and
   svcDismissAppBanner at the foot of this file. */

async function loadAnalytics() {
  if (!PORTAL.investments.length && PORTAL.investor) {
    await loadPortalData();
  }
  _renderAnalyticsKPIs();
  _renderMonthlyReturnsChart();
  _renderAnalyticsAllocChart();
  _renderAnalyticsTimeline();
  updateWealthProjection();
}

function _renderAnalyticsKPIs() {
  const all   = PORTAL.investments;
  const done  = all.filter(i => i.status === 'paid_out' || i.status === 'matured');
  const capital  = done.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
  const netRet   = done.reduce((s, i) => s + (parseFloat(i.net_return) || parseFloat(i.expected_return) || 0), 0);
  const moic     = capital > 0 ? (capital + netRet) / capital : 0;
  const avgDays  = done.length
    ? done.reduce((s, i) => {
        const start = new Date(i.start_date || i.created_at);
        const end   = new Date(i.end_date || i.maturity_date || i.updated_at);
        const actual = isNaN(start) || isNaN(end) ? 0 : Math.max(0, (end - start) / 86400000);
        const expected = (parseFloat(i.term_months) || 0) * 30;
        return s + Math.max(actual, expected, 30);
      }, 0) / done.length
    : 0;
  // Weighted-average annual rate across all investments (contracted rate × amount)
  const totalAmt = all.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
  // effectiveRate, not annual_rate: a pool-level posted return leaves the
  // investment's own rate at "0.0000" (truthy), which zeroed its contribution
  // and dragged the whole weighted average down.
  const weightedRate = totalAmt > 0
    ? all.reduce((s, i) => s + (Utils.effectiveRate(i) || 0) * (parseFloat(i.amount) || 0), 0) / totalAmt
    : 0;
  const irr = weightedRate > 0 ? weightedRate
    : (moic > 0 && avgDays > 0 ? (Math.pow(moic, 365 / avgDays) - 1) : 0);

  const byPool = {};
  done.forEach(i => {
    const name = i.pool_name || 'Unknown';
    if (!byPool[name]) byPool[name] = { capital: 0, ret: 0 };
    byPool[name].capital += parseFloat(i.amount) || 0;
    byPool[name].ret     += parseFloat(i.net_return) || parseFloat(i.expected_return) || 0;
  });
  let bestPool = '—', bestRate = -Infinity;
  Object.entries(byPool).forEach(([name, v]) => {
    const r = v.capital > 0 ? v.ret / v.capital : 0;
    if (r > bestRate) { bestRate = r; bestPool = name; }
  });

  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  set('an-moic',    moic > 0 ? moic.toFixed(3) + 'x' : '—');
  set('an-irr',     irr > 0 ? Math.min(irr * 100, 9999).toFixed(2) + '% p.a.' : '—');
  set('an-best',    bestPool !== '—' ? bestPool : (all.length ? (all[0].pool_name || '—') : '—'));
  set('an-avgdays', avgDays > 0 ? Math.round(avgDays) + ' d' : '—');
}

function _renderMonthlyReturnsChart() {
  const ctx = document.getElementById('analyticsMonthlyChart');
  if (!ctx) return;

  /* Completed only. A pending or rejected return charted as earned tells the
     client they made money they have not been paid. */
  /* Income only. Including `payout` charted the client's returned CAPITAL as
     a return, so the month a holding matured showed a spike the size of the
     holding itself. See _isIncomeTxn. */
  /* And personal income only. A sub-account's rows carry the holder's
     investor_id, so interest earned by a group was charted as the
     chairperson's own earnings — money that is not theirs, divided among
     the members by share. The group's own screens chart the group. */
  const txns = PORTAL.transactions.filter(t => _isOwnTxn(t)
                                            && _isIncomeTxn(t) && _stmtCounts(t));

  const monthly = {};
  txns.forEach(t => {
    const d = new Date(t.created_at || t.date);
    if (isNaN(d)) return;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    monthly[key] = (monthly[key] || 0) + (parseFloat(t.amount) || 0);
  });

  const sorted = Object.keys(monthly).sort();
  const last12 = sorted.slice(-12);
  const labels = last12.map(k => {
    const [y, m] = k.split('-');
    return new Date(+y, +m - 1).toLocaleDateString('en-ZA', { month: 'short', year: '2-digit' });
  });
  const data = last12.map(k => +monthly[k].toFixed(2));

  if (PORTAL.charts.analyticsMonthly) { PORTAL.charts.analyticsMonthly.destroy(); }
  PORTAL.charts.analyticsMonthly = Utils.chart(ctx, {
    type: 'bar',
    data: {
      labels: labels.length ? labels : ['No data'],
      datasets: [{
        label: 'Returns (R)',
        data: data.length ? data : [0],
        backgroundColor: 'rgba(254,194,79,0.75)',
        borderRadius: 6,
        borderSkipped: false,
      }],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      animation: window.__SVC_NATIVE__ ? false : undefined,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => 'R ' + c.raw.toLocaleString('en-ZA') } } },
      scales: {
        x: { grid: { display: false }, ticks: { font: { size: 11 } } },
        y: { grid: { color: 'rgba(0,0,0,0.06)' }, ticks: { callback: v => 'R' + v.toLocaleString('en-ZA'), font: { size: 11 } } },
      },
    },
  });
}

function _renderAnalyticsAllocChart() {
  const ctx = document.getElementById('analyticsAllocChart');
  const list = document.getElementById('analyticsAllocList');
  if (!ctx) return;

  const active = PORTAL.investments.filter(i => i.status === 'active' || i.status === 'paid_out' || i.status === 'matured');
  const byPool = {};
  active.forEach(i => {
    const name = i.pool_name || 'Other';
    if (!byPool[name]) byPool[name] = { amount: 0, product_type: i.product_type || 'other' };
    byPool[name].amount += parseFloat(i.amount) || 0;
  });
  const entries = Object.entries(byPool).sort((a, b) => b[1].amount - a[1].amount);
  const total   = entries.reduce((s, [, v]) => s + v.amount, 0);
  const colors  = entries.map(([, v]) => Utils.productColor(v.product_type));

  if (PORTAL.charts.analyticsAlloc) { PORTAL.charts.analyticsAlloc.destroy(); }
  PORTAL.charts.analyticsAlloc = Utils.chart(ctx, {
    type: 'doughnut',
    data: {
      labels: entries.map(([n]) => n),
      datasets: [{ data: entries.map(([, v]) => v.amount), backgroundColor: colors, borderWidth: 2, borderColor: '#fff' }],
    },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: '62%',
      animation: window.__SVC_NATIVE__ ? false : undefined,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.label + ': R' + c.raw.toLocaleString('en-ZA') } } },
    },
  });

  if (list) {
    list.innerHTML = entries.map(([name, val], i) => `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
        <span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${colors[i]};flex-shrink:0"></span>
        <span style="font-size:0.78rem;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-body)">${_esc(name)}</span>
        <span style="font-size:0.78rem;font-weight:700;color:var(--text-body)">${total > 0 ? ((val.amount/total)*100).toFixed(1) : 0}%</span>
      </div>`).join('') || '<p style="font-size:0.78rem;color:var(--text-muted)">No investment data yet.</p>';
  }
}

function _renderAnalyticsTimeline() {
  const tbody = document.getElementById('analyticsTimelineBody');
  if (!tbody) return;
  const invs = [...PORTAL.investments].sort((a, b) => new Date(b.start_date || b.created_at) - new Date(a.start_date || a.created_at));
  if (!invs.length) {
    tbody.innerHTML = '<div class="text-center text-muted" style="padding:24px">No investments yet.</div>';
    return;
  }
  const statusMeta = s => {
    const map = { active:'#22c55e', paid_out:'#656565', matured:'#eda5ff', cancelled:'#ef4444', pending:'#f97316', open:'#22c55e', closed:'#656565' };
    return map[s] || '#9ca3af';
  };
  const fmt = v => v ? new Date(v).toLocaleDateString('en-ZA', { day:'numeric', month:'short', year:'numeric' }) : '—';
  tbody.innerHTML = invs.slice(0, 30).map(i => {
    const pool    = (PORTAL.pools || []).find(p => p.id === i.pool_id) || {};
    const capital = parseFloat(i.amount) || 0;
    /* The investment's own dates. These read pool.start_date and pool.end_date
       first, which are the raise window: a client whose money had been working
       for two months saw the dates the pool was open for subscription. */
    const start   = svcInvestmentStart(i, pool);
    const end     = svcInvestmentMaturity(i, pool);
    const days    = (start && end) ? Math.max(0, Math.round((end - start) / 86400000)) : (i.term_days || '—');
    const status  = (pool.status === 'matured' || pool.status === 'paid_out') ? 'matured' : (i.status || pool.status);
    const sc      = statusMeta(status);
    // Returns are posted while a pool is still running, not only once it
    // matures — gating this on isMatured hid a real, posted figure behind the
    // target rate on every active investment.
    const _num        = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    const actualRate  = _num(i.pool_actual_rate) || _num(pool.actual_rate);
    const targetRate  = _num(pool.annual_rate) || _num(i.annual_rate) || _num(i.expected_return_rate);
    const posted      = actualRate > 0;
    const rateVal     = posted ? actualRate : targetRate;
    const rateLbl     = posted ? 'Return Achieved' : 'Target Return';
    return `
      <div class="atl-card">
        <div class="atl-card__head">
          <div class="atl-card__name">${_esc(pool.name || i.pool_name || 'Pool')}</div>
          <span class="atl-card__status" style="background:${sc}1f;color:${sc};border:1px solid ${sc}44">${String(status||'').replace('_',' ').toUpperCase()}</span>
        </div>
        <div class="atl-card__figures">
          <div><span class="atl-card__k">Invested</span><span class="atl-card__v">R ${capital.toLocaleString('en-ZA')}</span></div>
          <div><span class="atl-card__k">${rateLbl}</span><span class="atl-card__v" style="color:${posted ? '#eda5ff' : '#16a34a'}">${Utils.pct(rateVal)}</span></div>
          <div><span class="atl-card__k">Duration</span><span class="atl-card__v">${typeof days === 'number' ? days + ' d' : days}</span></div>
        </div>
        <div class="atl-card__dates">
          <span><i class="fa-solid fa-play"></i> ${fmt(start)}</span>
          <span><i class="fa-solid fa-flag-checkered"></i> ${fmt(end)}</span>
        </div>
      </div>`;
  }).join('');
}

function updateWealthProjection() {
  const capital = parseFloat(document.getElementById('wpCapital')?.value) || 0;
  const rate    = parseFloat(document.getElementById('wpRate')?.value) || 0;
  const months  = parseFloat(document.getElementById('wpMonths')?.value) || 0;
  const ret     = capital * (rate / 100) * (months / 12);
  const total   = capital + ret;
  const setEl = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setEl('wpReturn', '+R ' + ret.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  setEl('wpTotal',  'R '  + total.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
}

async function exportAnalyticsCSV() {
  const rows = [['Pool', 'Invested (R)', 'Return (% p.a.)', 'Rate Basis', 'Start', 'End', 'Days', 'Status']];
  PORTAL.investments.forEach(i => {
    const pool = (PORTAL.pools || []).find(p => p.id === i.pool_id) || {};
    const fmt = v => v ? new Date(v).toLocaleDateString('en-ZA') : '';
    /* The investment's own dates. These read pool.start_date and pool.end_date
       first, which are the raise window: a client whose money had been working
       for two months saw the dates the pool was open for subscription. */
    const start = svcInvestmentStart(i, pool);
    const end   = svcInvestmentMaturity(i, pool);
    const days  = (start && end) ? Math.max(0, Math.round((end - start) / 86400000)) : (i.term_days || '');
    const status = (pool.status === 'matured' || pool.status === 'paid_out') ? 'matured' : (i.status || pool.status || '');
    rows.push([
      pool.name || i.pool_name || '', parseFloat(i.amount) || 0,
      ...(() => {
        // Mirror the timeline card beside it: a posted return wins over the
        // target, and the basis is named so the two columns can't be confused.
        const n = v => { const x = parseFloat(v); return Number.isFinite(x) ? x : 0; };
        const actual = n(i.pool_actual_rate) || n(pool.actual_rate);
        if (actual > 0) return [Utils.pct(actual), 'Achieved'];
        return [Utils.pct(n(pool.annual_rate) || n(i.annual_rate) || n(i.expected_return_rate)), 'Target'];
      })(),
      fmt(start), fmt(end), days, status,
    ]);
  });
  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  svcDeliverToast(await svcDeliverFile(
    new Blob([csv], { type: 'text/csv' }),
    `SVC-Analytics-${new Date().toISOString().slice(0,10)}.csv`,
    'Analytics export'), 'Analytics export');
}

function openPortalCmd() {
  const overlay = document.getElementById('portalCmdOverlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  _portalCmdActive = -1;
  const inp = document.getElementById('portalCmdInput');
  if (inp) { inp.value = ''; inp.focus(); }
  renderPortalCmdResults('');
}

function closePortalCmd() {
  const overlay = document.getElementById('portalCmdOverlay');
  if (overlay) overlay.style.display = 'none';
}

function renderPortalCmdResults(q) {
  const list = document.getElementById('portalCmdList');
  if (!list) return;
  _portalCmdActive = -1;
  const query = (q || '').toLowerCase().trim();
  const hits = query
    ? PORTAL_CMD_ITEMS.filter(c => c.label.toLowerCase().includes(query) || c.group.toLowerCase().includes(query))
    : PORTAL_CMD_ITEMS;

  const groups = {};
  hits.forEach(c => { (groups[c.group] = groups[c.group] || []).push(c); });

  let html = '';
  const globalIdx = { i: 0 };
  Object.entries(groups).forEach(([grp, items]) => {
    html += `<div style="padding:4px 14px 2px;font-size:0.65rem;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.3)">${_esc(grp)}</div>`;
    items.forEach(item => {
      const idx = globalIdx.i++;
      html += `<div class="portal-cmd-item" data-idx="${idx}"
        style="display:flex;align-items:center;gap:12px;padding:9px 14px;cursor:pointer;border-radius:8px;margin:0 6px;transition:background 0.15s"
        onmouseover="portalCmdHover(${idx})" onclick="portalCmdSelect(${idx})">
        <i class="fa-solid ${_esc(item.icon)}" style="width:16px;text-align:center;color:rgba(254,194,79,0.8);font-size:0.85rem"></i>
        <span style="font-size:0.88rem;color:#f0f4ff">${_esc(item.label)}</span>
      </div>`;
    });
  });

  list.innerHTML = html || `<div style="padding:24px;text-align:center;color:rgba(255,255,255,0.35);font-size:0.85rem">No results for "${_esc(q)}"</div>`;
  list._hits = hits;
}

function portalCmdHover(idx) {
  _portalCmdActive = idx;
  document.querySelectorAll('#portalCmdList .portal-cmd-item').forEach(el => {
    el.style.background = +el.dataset.idx === idx ? 'rgba(254,194,79,0.12)' : '';
  });
}

function portalCmdSelect(idx) {
  const list = document.getElementById('portalCmdList');
  const hits = list?._hits || PORTAL_CMD_ITEMS;
  if (hits[idx]) { closePortalCmd(); hits[idx].action(); }
}

function portalCmdKeyNav(e) {
  const list  = document.getElementById('portalCmdList');
  const items = list?.querySelectorAll('.portal-cmd-item') || [];
  const count = items.length;
  if (!count) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    _portalCmdActive = (_portalCmdActive + 1) % count;
    portalCmdHover(_portalCmdActive);
    items[_portalCmdActive]?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    _portalCmdActive = (_portalCmdActive - 1 + count) % count;
    portalCmdHover(_portalCmdActive);
    items[_portalCmdActive]?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (_portalCmdActive >= 0) portalCmdSelect(_portalCmdActive);
  } else if (e.key === 'Escape') {
    closePortalCmd();
  }
}

/* ═══════════════════════════════════════════════════════════════════
   Signing an investment agreement

   Sits between "how much" and the money leaving the wallet. The order is
   the whole point: a wallet debited against an unsigned agreement has to
   be found, held and reversed by hand, so the server refuses it too —
   this is the screen that lets an investor satisfy that refusal, not the
   thing that enforces it.

   Built in JS rather than added to three index.html shells, so the
   portal, the mobile shell and the native build all get one copy.
   ═══════════════════════════════════════════════════════════════════ */

/* State lives in a bag created on first use, not in a top-level `let`.
   portal-core.js is loaded by three shells and may declare no load-time
   state of its own — a const or let here is a redeclaration the moment two
   scripts carry it.

   docHtml holds the document as served to this screen. Opening the full-size
   copy writes those bytes into a new window rather than re-requesting the
   endpoint, because the native shell authenticates with a bearer token that
   a plain new tab does not carry — there the link 401s and the investor is
   told their own agreement does not exist. */
function _agrBag() {
  if (!window.__svcAgreement) window.__svcAgreement = { state: null, docHtml: '' };
  return window.__svcAgreement;
}

function _agrOpenFull() {
  if (!_agrBag().docHtml) return;
  const w = window.open('', '_blank');
  if (!w) { Toast.error('Your browser blocked the new window. Please allow pop-ups for this site.'); return; }
  w.document.open(); w.document.write(_agrBag().docHtml); w.document.close();
  /* Reading the full copy IS reading it, and it is the honest way out if the
     embedded frame cannot report for itself — an extension blocking frame
     scripts, say. Without this the investor would be stuck again, with no
     route to the end of a document they are looking at in another window. */
  _agrMarkRead('opened');
}

function _agrEnsureModal() {
  let el = document.getElementById('agreementModal');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'modal-overlay';
  el.id = 'agreementModal';
  el.innerHTML = `
    <div class="modal" style="max-width:640px">
      <div class="modal__header">
        <span class="modal__title" id="agrTitle">Investment Agreement</span>
        <button class="modal__close" aria-label="Close" onclick="_agrCancel()"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div class="modal__body" id="agrBody"></div>
      <div id="agrWhy" style="padding:0 20px 8px;font-size:0.78rem;color:#b45309;display:none"></div>
      <div class="modal__footer">
        <button class="btn btn--secondary" onclick="_agrCancel()">Cancel</button>
        <button class="btn btn--primary" id="agrSignBtn" disabled onclick="_agrSign()">
          <i class="fa-solid fa-pen-nib"></i> Sign &amp; continue
        </button>
      </div>
    </div>`;
  document.body.appendChild(el);
  return el;
}

/* Draws the agreement, shows it, and resolves true only once it is signed.
   Resolves false on cancel — the caller must treat that as "do not invest",
   not as an error to report. */
async function signAgreementFor(pool, walletSpend, subAccountId) {
  let drawn;
  try {
    drawn = await API._fetch('POST', 'agreements/draw', {
      pool_id: pool.id, amount: walletSpend,
      sub_account_id: subAccountId || undefined,
    });
  } catch (e) {
    Toast.error(e.message || 'Could not prepare your agreement. Please try again.');
    return false;
  }

  /* Switched off in this environment: there is nothing to sign, so the
     investment carries on. The server decides, not this file — the gate that
     refuses an unsigned investment reads the same switch, so the modal and
     the money can never end up on opposite sides of it. */
  if (drawn && drawn.required === false) return true;

  _agrEnsureModal();
  document.getElementById('agrTitle').textContent = drawn.title || 'Investment Agreement';

  const acks = drawn.acknowledgements || [];
  document.getElementById('agrBody').innerHTML = `
    <div style="font-family:ui-monospace,monospace;font-size:0.74rem;letter-spacing:.06em;
                text-transform:uppercase;color:var(--text-muted);margin-bottom:10px">
      ${_esc(drawn.agreement_no)}
    </div>

    <div id="agrDoc" style="border:1px solid rgba(0,0,0,0.12);border-radius:10px;height:280px;
         overflow:hidden;background:#fff;padding:0">
      <iframe id="agrFrame" title="Investment agreement" style="width:100%;height:100%;border:0;display:block"></iframe>
    </div>
    <div id="agrReadHint" style="font-size:0.78rem;color:var(--text-muted);margin-top:6px">
      Scroll to the end of the agreement to continue.
    </div>
    <div style="margin-top:8px">
      <button class="btn btn--secondary btn--sm" onclick="_agrOpenFull()">
        <i class="fa-solid fa-arrow-up-right-from-square"></i> Open full size to read or save
      </button>
    </div>

    <div style="margin-top:16px;display:flex;flex-direction:column;gap:10px" id="agrAcks">
      ${acks.map((a, i) => `
        <label style="display:flex;gap:10px;align-items:flex-start;font-size:0.85rem;line-height:1.5;cursor:pointer">
          <input type="checkbox" id="agrAck${i}" data-key="${_esc(a.key)}" onchange="_agrRecheck()"
                 style="margin-top:3px;flex-shrink:0;width:17px;height:17px">
          <span>${_esc(a.text)}</span>
        </label>`).join('')}
    </div>

    <div class="form-group" style="margin-top:16px">
      <label class="form-label" for="agrName">Type your full name to sign</label>
      <input type="text" class="form-input" id="agrName" autocomplete="name"
             placeholder="As it appears on your account" oninput="_agrRecheck()">
    </div>

    <div class="form-group">
      <label class="form-label">Draw your signature</label>
      <canvas id="agrPad" height="120"
              style="width:100%;height:120px;border:1px dashed rgba(0,0,0,0.25);border-radius:10px;
                     background:#fff;touch-action:none;display:block"></canvas>
      <button class="btn btn--secondary btn--sm" style="margin-top:6px" onclick="_agrClearPad()">Clear</button>
    </div>

    <div style="font-size:0.75rem;color:var(--text-muted);margin-top:6px">
      Signed electronically in terms of the Electronic Communications and Transactions Act 25 of 2002.
      Your funds move only after this is signed.
    </div>`;

  /* srcdoc, not a blob URL or innerHTML: the document is self-contained and
     must render as its own document without inheriting the portal's styles
     or reaching the portal's DOM. */
  const frame = document.getElementById('agrFrame');
  /* allow-scripts and nothing else. The document runs the few lines that
     report it has been scrolled to the end; without allow-same-origin it
     stays in an opaque origin, so it still cannot read the portal's DOM,
     cookies or storage, and cannot navigate the top window. */
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.srcdoc = drawn.document_html || '';
  _agrBag().docHtml = drawn.document_html || '';

  _agrSetupPad();

  _agrListen();

  return new Promise(resolve => {
    _agrBag().state = { id: drawn.id, acks, resolve, read: false, drawnSig: false };
    Modal.open('agreementModal');
    _agrRecheck();
  });
}

/* A document nobody scrolled is a document nobody read. Not proof, but the
   difference between "we showed it" and "we put it behind a tick box".

   Judged from INSIDE the document now. It used to be judged from outside: the
   agreement went into a 1200px-tall iframe inside a 280px scrolling box, and
   that box's onscroll was the signal. The agreement runs to about 4 000px, so
   1200px of frame showed less than a third of it and the rest could not be
   reached at all; and because an iframe scrolls its own content, a wheel over
   it never reached the box, so the box's onscroll never fired either. The
   investor ticked every acknowledgement, typed their name, drew their
   signature, and "Sign & continue" did nothing and said nothing.

   The frame is the scroller now and the document reports for itself. This
   believes the report only from the frame it put there — a sandboxed frame
   posts from an opaque origin, so identity is the window, not the origin. */
function _agrMarkRead(why) {
  const st = _agrBag().state;
  if (!st || st.read) return;
  st.read = true;
  const hint = document.getElementById('agrReadHint');
  if (hint) {
    hint.textContent = why === 'opened'
      ? 'You opened the full agreement.'
      : 'You have reached the end of the agreement.';
    hint.style.color = 'var(--green-mid, #22c55e)';
  }
  _agrRecheck();
}

function _agrListen() {
  if (window.__svcAgreementListening) return;
  window.__svcAgreementListening = true;
  window.addEventListener('message', e => {
    const frame = document.getElementById('agrFrame');
    if (!frame || e.source !== frame.contentWindow) return;
    if (e.data && e.data.svcAgreement === 'read') _agrMarkRead('scrolled');
  });
}

function _agrSetupPad() {
  const c = document.getElementById('agrPad');
  if (!c) return;
  const ratio = window.devicePixelRatio || 1;
  c.width  = c.clientWidth * ratio;
  c.height = 120 * ratio;
  const ctx = c.getContext('2d');
  ctx.scale(ratio, ratio);
  ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#14180f';
  let drawing = false;
  const pt = e => {
    const r = c.getBoundingClientRect();
    const t = e.touches ? e.touches[0] : e;
    return { x: t.clientX - r.left, y: t.clientY - r.top };
  };
  const start = e => { e.preventDefault(); drawing = true; const p = pt(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); };
  const move  = e => { if (!drawing) return; e.preventDefault(); const p = pt(e); ctx.lineTo(p.x, p.y); ctx.stroke();
                       if (_agrBag().state) { _agrBag().state.drawnSig = true; _agrRecheck(); } };
  const end   = () => { drawing = false; };
  c.addEventListener('mousedown', start);  c.addEventListener('touchstart', start, { passive: false });
  c.addEventListener('mousemove', move);   c.addEventListener('touchmove',  move,  { passive: false });
  window.addEventListener('mouseup', end); c.addEventListener('touchend',   end);
}

function _agrClearPad() {
  const c = document.getElementById('agrPad');
  if (!c) return;
  c.getContext('2d').clearRect(0, 0, c.width, c.height);
  if (_agrBag().state) { _agrBag().state.drawnSig = false; _agrRecheck(); }
}

/* Every condition, every time, and the reason when one is not met.

   A disabled button is invisible on this platform — nothing styles
   .btn:disabled, so it looks exactly like a live one. That is half of why a
   gate that could never be satisfied was reported as "nothing happens when I
   click Sign & continue" rather than "the button is greyed out": there was
   nothing to see and nothing to read. The list below is the answer to "why
   can I not continue", written where the question is asked. */
function _agrOutstanding() {
  const st = _agrBag().state;
  if (!st) return [];
  const missing = [];
  if (!st.read) missing.push('read to the end of the agreement');
  if (!st.acks.every((_, i) => (document.getElementById('agrAck' + i) || {}).checked)) {
    missing.push('tick every box');
  }
  if (String((document.getElementById('agrName') || {}).value || '').trim().length <= 1) {
    missing.push('type your full name');
  }
  if (!st.drawnSig) missing.push('draw your signature');
  return missing;
}

function _agrRecheck() {
  const btn = document.getElementById('agrSignBtn');
  if (!btn || !_agrBag().state) return;
  const missing = _agrOutstanding();
  btn.disabled = missing.length > 0;

  const why = document.getElementById('agrWhy');
  if (why) {
    why.textContent = missing.length
      ? `Still to do: ${missing.join(', ')}.`
      : '';
    why.style.display = missing.length ? '' : 'none';
  }
}

function _agrCancel() {
  const st = _agrBag().state;
  _agrBag().state = null;
  Modal.close('agreementModal');
  if (st) st.resolve(false);
}

async function _agrSign() {
  if (!_agrBag().state) return;
  const btn  = document.getElementById('agrSignBtn');
  const pad  = document.getElementById('agrPad');
  const name = String((document.getElementById('agrName') || {}).value || '').trim();
  const acknowledged = _agrBag().state.acks
    .map((a, i) => (document.getElementById('agrAck' + i) || {}).checked ? a.key : null)
    .filter(Boolean);

  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Signing…'; }
  try {
    const r = await API._fetch('POST', `agreements/${encodeURIComponent(_agrBag().state.id)}/sign`, {
      signer_name: name,
      signature_png: pad ? pad.toDataURL('image/png') : null,
      acknowledged,
    });
    const st = _agrBag().state;
    _agrBag().state = null;
    Modal.close('agreementModal');
    Toast.success(`Agreement ${r.agreement_no} signed.`);
    st.resolve(true);
  } catch (e) {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-pen-nib"></i> Sign &amp; continue'; }
    Toast.error(e.message || 'Could not record your signature. Please try again.');
  }
}

/* ═══════════════════════════════════════════════════════════════════
   The platform fee, in one place

   The fee is ADDED to the investment, not taken out of it. The amount a
   client enters is the amount that reaches the pool; the 1% is charged on
   top, and the wallet pays both. Enter R500 into a pool with a R500 minimum
   and R500 reaches the pool, R5,00 is the fee, and R505,00 leaves the wallet.

   This is the reason for the model. The pool minimum is a rule about the
   POOL, so it has to be tested against what reaches the pool. Taking the fee
   out of the amount meant R500 entered against a R500 minimum placed R495,05
   — short of the minimum it was supposed to satisfy, while the screen said
   R500. Charging on top keeps the entered figure and the pool figure the
   same number, which is the one clients check.

   The cost is that the wallet no longer empties by typing the balance:
   R1 000,00 cannot be split into an amount and 1% of itself that add to
   exactly R1 000,00 for every balance. svcMaxInvestable solves for the
   largest amount whose total the balance covers, so "invest everything"
   still works — it is a search rather than the balance itself.
   ═══════════════════════════════════════════════════════════════════ */

/* 1% of the investment, charged on top of it. Kept as a function rather than
   a const because portal-core is loaded alongside shells that declare their
   own PLATFORM_FEE_RATE, and a second top-level const is a redeclaration. */
function svcFeeRate() { return 0.01; }

/* The fee on an investment of `poolAmount`. */
function svcPlatformFee(poolAmount) {
  const a = Math.round((parseFloat(poolAmount) || 0) * 100) / 100;
  if (a <= 0) return 0;
  return Math.round(a * svcFeeRate() * 100) / 100;
}

/* What leaves the wallet: the investment plus its fee. */
function svcWalletSpend(poolAmount) {
  const a = Math.round((parseFloat(poolAmount) || 0) * 100) / 100;
  if (a <= 0) return 0;
  return Math.round((a + svcPlatformFee(a)) * 100) / 100;
}

/* What reaches the pool. The entered amount IS the pool amount now, so this
   is an identity — kept as a named function because the callers read better
   for it and because it is the thing that changes if the model changes. */
function svcPoolAmount(poolAmount) {
  return Math.round((parseFloat(poolAmount) || 0) * 100) / 100;
}

/* The wallet balance needed to invest the pool minimum: the minimum plus the
   fee charged on it. The server tests the minimum against the POOL amount,
   so a client with exactly the minimum in their wallet cannot invest — they
   are short by the fee, and this is the figure that says so. */
function svcMinWalletFor(pool) {
  const min = parseFloat(pool && pool.min_investment) || 0;
  return svcWalletSpend(min);
}

/* The largest investment whose total the balance covers.

   Not balance / 1.01: that is a real number and the answer has to be a cent
   figure whose fee, itself rounded to a cent, still fits. Divide, floor to a
   cent, then step up while the total still fits — at most a step or two, and
   it lands on an exact drain of the wallet wherever one exists. */
/* The quick-pick amounts offered in the invest modal.

   The ladder used to be [minimum, 5 000, 10 000, 25 000] filtered on whether
   the wallet could afford each one — and nothing else. On a pool with a
   R100 000 minimum that offered R5 000, R10 000 and R25 000 beside it, all
   three below the minimum the pool will accept. Tapping one filled the
   amount field with a figure the pool refuses, blanked the fee breakdown to
   dashes, and left Confirm live: the client's next move was a server error.

   So a rung has to clear the pool's minimum before it is offered at all.

   The minimum itself is always offered, even when the wallet cannot cover it
   — that chip is what the pool costs, and hiding it would leave a client
   short of funds looking at an empty row with nothing to tell them the
   figure they need. The wallet warning above it already says the rest.

   Deduplicated, because a pool whose minimum IS 5 000 would otherwise show
   R5 000 twice, and sorted, because a ladder that runs R5 000, R10 000,
   R25 000, R12 500 reads as a mistake. */
function svcInvestQuickPicks(minInvestment, walletBalance) {
  const min = Math.max(0, parseFloat(minInvestment) || 0);
  const bal = parseFloat(walletBalance) || 0;
  /* The minimum goes in LAST so the sort below is doing real work rather
     than restating the order the list was written in. */
  const rungs = [...new Set([5000, 10000, 25000, min])]
    .filter(v => v > 0 && v >= min)
    .sort((a, b) => a - b);
  return rungs.filter(v => v === min || svcWalletSpend(v) <= bal);
}

function svcMaxInvestable(walletBalance) {
  const w = Math.round((parseFloat(walletBalance) || 0) * 100) / 100;
  if (w <= 0) return 0;
  let best = Math.floor((w / (1 + svcFeeRate())) * 100) / 100;
  if (best < 0) best = 0;
  for (let i = 0; i < 4; i++) {
    const next = Math.round((best + 0.01) * 100) / 100;
    if (svcWalletSpend(next) <= w + 0.0001) best = next; else break;
  }
  /* Never offer more than the balance covers. */
  while (best > 0 && svcWalletSpend(best) > w + 0.0001) {
    best = Math.round((best - 0.01) * 100) / 100;
  }
  return best;
}

/* ═══════════════════════════════════════════════════════════════════
   The standing order, offered once the money has landed

   Both halves of this already existed and almost nobody used them. A card
   saved from a Paystack top-up can be charged again on a chosen day
   (auto_topup_*, charged by recurringCron at 03:00 UTC), and a wallet can be
   invested on a chosen day into a chosen product (recurring_*, placed by the
   same file an hour later at 04:00). The machinery, the crons and two portal
   screens were all in place, and production reported "0 investor(s)
   scheduled for today", because both live two levels down inside the wallet
   tab and nobody finds them.

   So this does not build a feature. It asks, once, at the only moment a
   client has just proved they want to fund the account and has a card on
   file to do it with: the card top-up they have just finished.

   Two steps, in the order the money moves. First the top-up, because a
   monthly investment with nothing arriving to pay for it just fails on the
   day. Then the product, which is the question that makes the top-up worth
   setting up at all.

   Not offered when: auto top-up is already on, no reusable card was saved
   (an EFT or a one-off card saves none, and without one there is nothing to
   debit), the deposit was into a sub-account (the debit credits the main
   wallet, so offering it there would set up something the client did not
   ask for), or they said "not now" recently.
   ═══════════════════════════════════════════════════════════════════ */

function _atoBag() {
  if (!window.__svcAutoTopUp) {
    window.__svcAutoTopUp = { pending: null, card: null, settings: null, amount: 0, day: 1 };
  }
  return window.__svcAutoTopUp;
}

/* How long "not now" lasts. A prompt that returns on every deposit is one
   people learn to dismiss without reading, and then it is worth nothing on
   the occasion they would have said yes. */
function _atoQuietDays() { return 60; }

function _atoDismissedRecently(settings) {
  const at = settings && settings.auto_topup_prompt_dismissed_at;
  if (!at) return false;
  const then = new Date(at).getTime();
  if (!Number.isFinite(then)) return false;
  return (Date.now() - then) < _atoQuietDays() * 86400000;
}

/* Days 1–28 only. Every month has them, so a client cannot pick a date that
   does not exist in February and then wonder why nothing happened. The crons
   clamp 29–31 to the month's last day for anyone who set one on the older
   screen; this simply never creates the question. */
function _atoDefaultDay() {
  return Math.min(new Date().getDate(), 28);
}

/* Products with an open pool, and the cheapest open pool's minimum for each.

   The minimum is read from the POOL, not the product record — they are set in
   different places and drift, and it is the pool that will refuse the money.
   Category-exclusive products are left out: they are reached deliberately
   from their own tab, and a general picker is how somebody ends up with a
   monthly order into a product they never chose to look at. */
function _atoProductOptions() {
  const byType = new Map();
  for (const p of (PORTAL.pools || [])) {
    if (!p || p.status !== 'open' || _poolPastClose(p)) continue;
    const pt = p.product_type;
    if (!pt) continue;
    if (_isCategoryExclusive((_mktProducts || []).find(x => x.product_type === pt))) continue;
    const min = parseFloat(p.min_investment);
    const cur = byType.get(pt);
    if (!cur) byType.set(pt, { productType: pt, label: Utils.productInfo(pt).label || pt, min: Number.isFinite(min) && min > 0 ? min : 0 });
    else if (Number.isFinite(min) && min > 0 && (!cur.min || min < cur.min)) cur.min = min;
  }
  /* Cheapest first. The default selection is the first entry, and a default
     the client's top-up cannot cover hands them a disabled button on open. */
  return [...byType.values()].sort((a, b) => (a.min || 0) - (b.min || 0) || a.label.localeCompare(b.label));
}

/* Remembered after a successful card top-up so the offer can be made once the
   client has closed the payment screen, rather than stacked on top of it. */
function _atoRemember(info) { _atoBag().pending = info; }

async function _maybeOfferAutoTopUp() {
  const bag = _atoBag();
  const pending = bag.pending;
  bag.pending = null;
  if (!pending) return;

  /* The debit credits the main wallet, so a sub-account top-up is not the
     thing this sets up. */
  if (pending.subAccount) return;
  if (!PORTAL.investor) return;

  let card, settings;
  try {
    [card, settings] = await Promise.all([
      API._fetch('GET', 'payments/topup-card').then(r => r && r.card),
      API._fetch('GET', 'payments/auto-topup'),
    ]);
  } catch (e) { return; }

  if (!card) return;                                  // nothing to debit
  if (settings && settings.auto_topup_enabled) return; // already set up
  if (_atoDismissedRecently(settings)) return;

  bag.card     = card;
  bag.settings = settings;
  bag.amount   = Math.round((parseFloat(pending.amount) || 0) * 100) / 100;
  bag.day      = _atoDefaultDay();

  _atoEnsureModal();
  _atoRenderStepTopUp();
  Modal.open('autoOrderModal');
  SVC.track('svc_auto_order_offered', { amount: bag.amount });
}

function _atoEnsureModal() {
  let el = document.getElementById('autoOrderModal');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'modal-overlay';
  el.id = 'autoOrderModal';
  el.innerHTML = `
    <div class="modal" style="max-width:520px">
      <div class="modal__header">
        <span class="modal__title" id="atoTitle">Make this automatic?</span>
        <button class="modal__close" aria-label="Close" onclick="_atoDismiss()"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div class="modal__body" id="atoBody"></div>
      <div id="atoWhy" style="padding:0 20px 8px;font-size:0.78rem;color:#b45309;display:none"></div>
      <div class="modal__footer" id="atoFooter"></div>
    </div>`;
  document.body.appendChild(el);
  return el;
}

function _atoCardLine(card) {
  const brand = (card && card.card_type) ? String(card.card_type).toUpperCase() : 'Card';
  const last4 = (card && card.last4) ? card.last4 : '••••';
  return `${_esc(brand)} ending ${_esc(last4)}`;
}

function _atoDayOptions(selected) {
  let out = '';
  for (let d = 1; d <= 28; d++) {
    out += `<option value="${d}"${d === selected ? ' selected' : ''}>${d}${_atoOrdinal(d)}</option>`;
  }
  return out;
}

function _atoOrdinal(d) {
  if (d > 3 && d < 21) return 'th';
  return { 1: 'st', 2: 'nd', 3: 'rd' }[d % 10] || 'th';
}

/* ── Step 1: the top-up ─────────────────────────────────────────────── */
function _atoRenderStepTopUp() {
  const bag = _atoBag();
  document.getElementById('atoTitle').textContent = 'Top up automatically every month?';
  document.getElementById('atoBody').innerHTML = `
    <div style="font-size:0.88rem;line-height:1.6;color:var(--text-muted);margin-bottom:16px">
      You have just added <strong style="color:var(--gold)">${Utils.rand(bag.amount)}</strong> with your
      ${_atoCardLine(bag.card)}. We can charge that card the same amount each month, like a debit order,
      so your wallet is funded without you having to remember.
    </div>

    <div class="form-group">
      <label class="form-label" for="atoAmount">Amount each month</label>
      <input type="number" class="form-input" id="atoAmount" min="50" step="1"
             value="${bag.amount || ''}" oninput="_atoRecheck()">
      <div id="atoFeeLine" style="font-size:0.74rem;color:var(--text-dim);margin-top:5px"></div>
    </div>

    <div class="form-group">
      <label class="form-label" for="atoDay">On the</label>
      <select class="form-select" id="atoDay" onchange="_atoRecheck()">${_atoDayOptions(bag.day)}</select>
      <div style="font-size:0.72rem;color:var(--text-dim);margin-top:5px">
        <i class="fa-solid fa-circle-info"></i> Days 1&ndash;28, so the date exists in every month.
      </div>
    </div>

    <div style="font-size:0.74rem;color:var(--text-dim);line-height:1.6;margin-top:4px">
      You can change the amount, change the day, or stop it altogether at any time from
      <strong>Wallet &rarr; Auto Top-Up</strong>. Nothing is charged today.
    </div>`;

  document.getElementById('atoFooter').innerHTML = `
    <button class="btn btn--secondary" onclick="_atoDismiss()">Not now</button>
    <button class="btn btn--primary" id="atoGoBtn" onclick="_atoSaveTopUp()">
      <i class="fa-solid fa-rotate"></i> Turn on automatic top-ups
    </button>`;
  _atoRecheck();
}

/* What the card is actually charged. The cron grosses the amount up so the
   wallet receives exactly what was asked for, which means the card is debited
   with more than the figure typed here. Saying so now is the difference
   between a standing order and a surprise. */
function _atoRecheck() {
  const amtEl = document.getElementById('atoAmount');
  const btn   = document.getElementById('atoGoBtn');
  const why   = document.getElementById('atoWhy');
  const line  = document.getElementById('atoFeeLine');
  if (!amtEl || !btn) return;

  const amount = parseFloat(amtEl.value);
  const valid  = Number.isFinite(amount) && amount >= 50;

  if (line) {
    if (!valid) line.textContent = '';
    else {
      const fee   = Math.min(_pmFee(amount), 800);
      const gross = Math.round((amount + fee) * 100) / 100;
      line.innerHTML = `Your card is charged ${Utils.rand(gross)} so ${Utils.rand(amount)} reaches your wallet ` +
                       `(${Utils.rand(Math.round(fee * 100) / 100)} Paystack fee).`;
    }
  }

  btn.disabled = !valid;
  if (why) {
    why.textContent = valid ? '' : 'The smallest automatic top-up is R50.';
    why.style.display = valid ? 'none' : '';
  }
}

async function _atoSaveTopUp() {
  const bag    = _atoBag();
  const amount = parseFloat(document.getElementById('atoAmount').value);
  const day    = parseInt(document.getElementById('atoDay').value, 10);
  const btn    = document.getElementById('atoGoBtn');

  if (!Number.isFinite(amount) || amount < 50) return;

  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Setting up…'; }
  try {
    await API._fetch('POST', 'payments/auto-topup', { enabled: true, amount, day });
    bag.amount = amount;
    bag.day    = day;
    SVC.track('svc_auto_order_topup_set', { amount, day });
    Toast.success(`Automatic top-up of ${Utils.rand(amount)} set for the ${day}${_atoOrdinal(day)} of each month`);
    if (typeof _loadAutoTopUpCard === 'function') _loadAutoTopUpCard().catch(() => {});
    _atoRenderStepInvest();
  } catch (e) {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-rotate"></i> Turn on automatic top-ups'; }
    const why = document.getElementById('atoWhy');
    if (why) { why.textContent = e.message || 'Could not set that up. Please try again.'; why.style.display = ''; }
  }
}

/* ── Step 2: what the money buys ────────────────────────────────────── */
function _atoRenderStepInvest() {
  const bag      = _atoBag();
  const products = _atoProductOptions();

  document.getElementById('atoTitle').textContent = 'And invest it automatically?';

  if (!products.length) {
    document.getElementById('atoBody').innerHTML = `
      <div style="font-size:0.88rem;line-height:1.6;color:var(--text-muted)">
        <i class="fa-solid fa-circle-check" style="color:#22c55e"></i>
        Your automatic top-up is on. No product has an open pool right now, so there is nothing to
        invest into automatically yet — set that up from <strong>Wallet &rarr; Recurring</strong>
        once a pool opens.
      </div>`;
    document.getElementById('atoFooter').innerHTML =
      `<button class="btn btn--primary" onclick="_atoClose()">Done</button>`;
    return;
  }

  /* The largest investment the monthly top-up covers, fee included. The 1%
     platform fee is charged ON TOP, so a R1 000 top-up does not buy R1 000 of
     product — svcMaxInvestable solves for the figure whose total the top-up
     actually covers. Suggesting the top-up amount itself would set up an order
     that is short by the fee every single month. */
  const covered = svcMaxInvestable(bag.amount);
  /* Never open on a figure the chosen product refuses. Where the top-up does
     not stretch to the cheapest minimum, the field opens at that minimum and
     the line below says plainly what the shortfall is and what top-up would
     cover it — rather than a disabled button and no way to see why. */
  const cheapest  = products[0].min || 0;
  const suggested = Math.max(covered, cheapest);

  document.getElementById('atoBody').innerHTML = `
    <div style="display:flex;align-items:flex-start;gap:9px;padding:10px 12px;border-radius:9px;
                background:rgba(34,197,94,0.08);border:1px solid rgba(34,197,94,0.22);margin-bottom:16px">
      <i class="fa-solid fa-circle-check" style="color:#22c55e;margin-top:2px"></i>
      <div id="atoTopUpSummary" style="font-size:0.82rem;line-height:1.55;color:var(--text-muted)">
        <strong style="color:var(--text)">Automatic top-up is on.</strong>
        ${Utils.rand(bag.amount)} on the ${bag.day}${_atoOrdinal(bag.day)} of each month.
      </div>
    </div>

    <div style="font-size:0.86rem;line-height:1.6;color:var(--text-muted);margin-bottom:16px">
      Money sitting in a wallet earns nothing. Choose a product and we will invest for you on the
      same day, an hour after the top-up lands.
    </div>

    <div class="form-group">
      <label class="form-label" for="atoProduct">Invest into</label>
      <select class="form-select" id="atoProduct" onchange="_atoRecheckInvest()">
        ${products.map(p => `<option value="${_esc(p.productType)}">${_esc(p.label)}${p.min ? ` — from ${Utils.rand(p.min)}` : ''}</option>`).join('')}
      </select>
    </div>

    <div class="form-group">
      <label class="form-label" for="atoInvestAmount">Amount each month</label>
      <input type="number" class="form-input" id="atoInvestAmount" min="0" step="1"
             value="${suggested > 0 ? suggested : ''}" oninput="_atoRecheckInvest()">
      <div id="atoInvestLine" style="font-size:0.74rem;color:var(--text-dim);margin-top:5px"></div>
    </div>`;

  document.getElementById('atoFooter').innerHTML = `
    <button class="btn btn--secondary" onclick="_atoClose()">Just the top-up</button>
    <button class="btn btn--primary" id="atoInvestBtn" onclick="_atoSaveInvest()">
      <i class="fa-solid fa-seedling"></i> Invest it automatically
    </button>`;
  _atoRecheckInvest();
}

function _atoRecheckInvest() {
  const bag   = _atoBag();
  const amtEl = document.getElementById('atoInvestAmount');
  const selEl = document.getElementById('atoProduct');
  const btn   = document.getElementById('atoInvestBtn');
  const line  = document.getElementById('atoInvestLine');
  const why   = document.getElementById('atoWhy');
  if (!amtEl || !selEl || !btn) return;

  const amount  = parseFloat(amtEl.value);
  const product = _atoProductOptions().find(p => p.productType === selEl.value);
  const min     = product ? product.min : 0;

  let problem = '';
  if (!Number.isFinite(amount) || amount <= 0) problem = 'Enter the amount to invest each month.';
  /* The minimum is a rule about the POOL, so it is tested against the amount
     that reaches the pool, never against what leaves the wallet. */
  else if (min && amount < min) problem = `${product.label} takes ${Utils.rand(min)} or more.`;

  if (line) {
    if (!Number.isFinite(amount) || amount <= 0) line.textContent = '';
    else {
      const fee   = svcPlatformFee(amount);
      const spend = svcWalletSpend(amount);
      const short = Math.round((spend - bag.amount) * 100) / 100;
      line.innerHTML =
        `${Utils.rand(amount)} into the pool plus ${Utils.rand(fee)} platform fee &mdash; ` +
        `${Utils.rand(spend)} from your wallet.` +
        (short > 0
          ? ` <span style="color:#b45309">That is ${Utils.rand(short)} more than your ` +
            `${Utils.rand(bag.amount)} monthly top-up, so the difference has to already be in your wallet.</span> ` +
            `<button type="button" class="btn btn--secondary btn--sm" style="margin-top:6px" ` +
            `onclick="_atoRaiseTopUp(${spend})">Raise my top-up to ${Utils.rand(spend)}</button>`
          : '');
    }
  }

  btn.disabled = !!problem;
  if (why) {
    why.textContent = problem;
    why.style.display = problem ? '' : 'none';
  }
}

async function _atoSaveInvest() {
  const bag     = _atoBag();
  const amount  = parseFloat(document.getElementById('atoInvestAmount').value);
  const product = document.getElementById('atoProduct').value;
  const btn     = document.getElementById('atoInvestBtn');
  const id      = PORTAL.investor && PORTAL.investor.id;
  if (!id || !product || !Number.isFinite(amount) || amount <= 0) return;

  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Setting up…'; }
  try {
    /* Same day as the top-up on purpose: the top-up cron runs at 03:00 UTC and
       the investment cron at 04:00, so the money is in the wallet an hour
       before it is spent. */
    await API._fetch('PATCH', `tables/investors/${id}`, {
      recurring_enabled:      true,
      recurring_amount:       amount,
      recurring_product_type: product,
      recurring_day:          bag.day,
    });
    if (PORTAL.investor) {
      PORTAL.investor.recurring_enabled      = true;
      PORTAL.investor.recurring_amount       = amount;
      PORTAL.investor.recurring_product_type = product;
      PORTAL.investor.recurring_day          = bag.day;
    }
    SVC.track('svc_auto_order_invest_set', { amount, product_type: product, day: bag.day });
    Toast.success(`${Utils.rand(amount)} into ${Utils.productInfo(product).label || product} each month`);
    _atoClose();
    loadPortalData().catch(() => {});
  } catch (e) {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-seedling"></i> Invest it automatically'; }
    const why = document.getElementById('atoWhy');
    if (why) { why.textContent = e.message || 'Could not set that up. Please try again.'; why.style.display = ''; }
  }
}

/* The way out of a shortfall, in one tap. Without it the client is told the
   monthly investment costs more than the monthly top-up and left to find the
   auto top-up screen themselves to fix a number this screen already knows. */
async function _atoRaiseTopUp(toAmount) {
  const bag    = _atoBag();
  const amount = Math.round((parseFloat(toAmount) || 0) * 100) / 100;
  if (!(amount >= 50)) return;
  try {
    await API._fetch('POST', 'payments/auto-topup', { enabled: true, amount, day: bag.day });
    bag.amount = amount;
    SVC.track('svc_auto_order_topup_raised', { amount, day: bag.day });
    Toast.success(`Monthly top-up raised to ${Utils.rand(amount)}`);
    if (typeof _loadAutoTopUpCard === 'function') _loadAutoTopUpCard().catch(() => {});
    const banner = document.getElementById('atoTopUpSummary');
    if (banner) banner.innerHTML = `<strong style="color:var(--text)">Automatic top-up is on.</strong> ` +
      `${Utils.rand(bag.amount)} on the ${bag.day}${_atoOrdinal(bag.day)} of each month.`;
    _atoRecheckInvest();
  } catch (e) {
    Toast.error(e.message || 'Could not change the top-up amount.');
  }
}

function _atoClose() { Modal.close('autoOrderModal'); }

/* "Not now" — recorded server side so declining on a phone settles it on the
   laptop too, and a cleared cache does not start the asking over. */
function _atoDismiss() {
  Modal.close('autoOrderModal');
  SVC.track('svc_auto_order_declined', {});
  API._fetch('POST', 'payments/auto-topup/dismiss', {}).catch(() => {});
}

/* The "get the app" banner moved to js/app-banner.js. It has to run on pages
   that do not load portal-core at all — login.html and signup.html are where
   a client on a phone without a session actually lands, and the sign-in page
   is the one they see for longest. A widget that only works behind the
   sign-in prompts the people who already signed in. */

/* ═══════════════════════════════════════════════════════════════════
   South African tax years, for the income certificate

   A tax year runs 1 March to the last day of February and is named for the
   year it ENDS in: "March 2025 – February 2026" is the 2026 tax year.

   These were three hard-coded <option> tags, last edited when 2025 was the
   newest. By September 2026 the newest year a client could ask for had ended
   seven months earlier and was not on the list — and it would have fallen a
   year further behind every March. Derived from the date instead, so it
   cannot go stale again.

   Only COMPLETED years are offered. A certificate for a year still running
   would show part of a year beside a heading that names the whole of it,
   which is worse than not offering it.
   ═══════════════════════════════════════════════════════════════════ */

/* The tax year a date falls in. March onwards belongs to the year that ends
   next February; January and February belong to the one ending this one. */
function svcTaxYearOf(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d)) return null;
  return d.getMonth() >= 2 ? d.getFullYear() + 1 : d.getFullYear();
}

/* The most recent tax year that has actually ended. */
function svcLatestCompleteTaxYear(now) {
  const d = now instanceof Date ? now : (now ? new Date(now) : new Date());
  return d.getMonth() >= 2 ? d.getFullYear() : d.getFullYear() - 1;
}

/* Newest first. Starts at the client's first tax year on the platform, so
   somebody who joined last year is not offered five certificates that are
   all empty; falls back to a five-year span when the join date is unknown,
   and never goes below 2019, which is the earliest the server will build. */
function svcTaxYears(now, joinedAt) {
  const MAX = 6;   /* SARS asks taxpayers to keep records for five years; a
                      longer list is clutter, and staff can generate any year
                      from the console. */
  const latest = svcLatestCompleteTaxYear(now);
  const joined = joinedAt ? svcTaxYearOf(joinedAt) : null;

  /* A client who joined in April 2026 is in the year ending February 2027,
     which has not ended: they have NO completed tax year and belong on none
     of these certificates.

     This returned six of them. The test was `joined <= latest ? joined :
     fallback`, which conflated "we do not know when they joined" with
     "they joined after the last completed year" and answered the second with
     the first — so a client of five months was offered certificates for five
     years before they existed. Empty is the honest answer, and the caller
     says so rather than showing a picker with nothing in it. */
  if (joined && joined > latest) return [];

  let earliest = joined || latest - (MAX - 1);
  if (earliest < latest - (MAX - 1)) earliest = latest - (MAX - 1);
  if (earliest < 2019) earliest = 2019;
  if (earliest > latest) earliest = latest;

  const out = [];
  for (let y = latest; y >= earliest; y--) {
    out.push({ value: y, label: `March ${y - 1} – February ${y}` });
  }
  return out;
}

/* Fills the certificate's year picker. Called when the statement view opens,
   so it is right on the day the tax year turns over rather than on the day
   somebody remembers to edit the markup. */
function svcFillTaxYearSelect(el, now, joinedAt) {
  const sel = el || document.getElementById('taxYearSelect');
  if (!sel) return;
  const years = svcTaxYears(now, joinedAt);
  const note  = document.getElementById('taxCertNote');
  const btns  = ['taxCertPreviewBtn', 'taxCertPdfBtn']
    .map(id => document.getElementById(id)).filter(Boolean);

  /* Nothing to offer. Disabling the controls and saying why beats an empty
     picker beside a live button, which invites a client to press it and get
     a certificate covering a year they were not here for. */
  if (!years.length) {
    sel.innerHTML = '<option value="">No completed tax year yet</option>';
    sel.disabled = true;
    btns.forEach(b => { b.disabled = true; });
    if (note) {
      note.style.display = '';
      note.textContent = 'Your first certificate will be available after '
        + svcTaxYearEndLabel(svcLatestCompleteTaxYear(now) + 1)
        + ', once your first full tax year has ended.';
    }
    return;
  }

  sel.disabled = false;
  btns.forEach(b => { b.disabled = false; });
  if (note) { note.style.display = 'none'; note.textContent = ''; }

  const keep = sel.value;
  sel.innerHTML = years
    .map(y => `<option value="${y.value}">${y.label}</option>`).join('');
  /* A year the client had already picked stays picked across a re-render. */
  if (keep && years.some(y => String(y.value) === String(keep))) sel.value = keep;
}

/* "28 February 2027" — the day a tax year ends, for telling somebody when
   their first certificate becomes available. 2028 is a leap year, so the
   last day is not always the 28th. */
function svcTaxYearEndLabel(taxYear) {
  const last = new Date(taxYear, 2, 0);   // day 0 of March is the last of Feb
  return `${last.getDate()} February ${taxYear}`;
}

/* ═══════════════════════════════════════════════════════════════════
   An investment's own dates

   A pool has two date pairs and they mean different things:

     start_date / end_date       the FUNDRAISING WINDOW — when the pool opens
                                 to money and when it shuts
     investment_start_date       when money in it starts earning, which is the
                                 day after it shuts
     maturity_date               when the pool's term ends

   The investment cards and the investments table read pool.start_date and
   pool.end_date FIRST and fell back to the investment's own, so a client
   whose money had been working for two months saw the dates the pool was
   open for subscription — usually a month earlier and a month shorter, and
   never what their certificate or statement said.

   These read the investment first and never touch the raise window at all.
   The pool's MATURITY is a legitimate fallback; the pool's CLOSE is not.
   ═══════════════════════════════════════════════════════════════════ */

function _svcDate(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d) ? null : d;
}

/* When this investment started earning. */
function svcInvestmentStart(inv, pool) {
  if (!inv) return null;
  return _svcDate(inv.start_date)
      || _svcDate(inv.investment_date)
      /* The pool's investment start, NOT its open date: the day the pool's
         money began working, which is the day after the raise shut. */
      || _svcDate(pool && pool.investment_start_date)
      || _svcDate(inv.created_at);
}

/* When it matures. */
function svcInvestmentMaturity(inv, pool) {
  if (!inv) return null;
  const own = _svcDate(inv.maturity_date) || _svcDate(inv.end_date);
  if (own) return own;
  const poolMat = _svcDate(inv.pool_maturity_date) || _svcDate(pool && pool.maturity_date);
  if (poolMat) return poolMat;
  /* Last resort: the term, counted from the investment's own start. */
  const start = svcInvestmentStart(inv, pool);
  const months = parseInt(inv.term_months, 10);
  if (start && Number.isFinite(months) && months > 0) {
    const d = new Date(start.getTime());
    d.setMonth(d.getMonth() + months);
    return d;
  }
  return null;
}

/* ═══════════════════════════════════════════════════════════
   THE GROUP SURFACES' PALETTE, and the one place it is written down.

   These screens were accented in the platform purple, #eda5ff. A review of
   them asked for green and amber instead: a group's banner reads as its
   own thing, what has been approved reads as settled, and what is waiting
   on somebody reads as waiting.

   THIS IS A DELIBERATE EXCEPTION to the brand rule in CLAUDE.md, which
   says #eda5ff is the single canonical purple platform-wide. It is still
   the canonical purple, and the personal portal still uses it — the group
   screens are carved out, and CLAUDE.md records that so the next person
   does not read the divergence as a mistake and "fix" it back.

   FOUR NAMES, NOT THIRTY-FIVE LITERALS. The purple was written out at
   thirty-five sites, which is why it could not be changed without reading
   all of them. Each of these says what the colour is FOR, so the next
   change is to one line, and check-group-colour can hold the rule by
   asserting the group functions carry no raw purple at all.

     SV_GREEN()  the group's own colour: its banner, and anything settled —
               approved, confirmed, done, verified.
     SV_GOLD()   a thing waiting on a person: a vote they owe, a payment
               due, the step in progress, the primary button.
     SV_INK()    text.
     SV_GREY()   borders, dividers, and an icon that is punctuation rather
               than a signal.

   A border that was purple becomes SV_GREY() and not SV_GREEN(): it was
   carrying the brand, not saying anything, and a green box round
   everything would make the green that DOES mean something worthless.

   FUNCTIONS, NOT CONSTS. portal-core.js is loaded in the same scope as
   portal.js in both shells, so a top-level `const` here collides with one
   of the same name there — and a redeclaration is a SyntaxError, which
   does not break one card, it stops the whole portal parsing.
   check-portal-split holds that line for the whole file. The codebase
   already has the shape for a constant that must survive it:
   EIF_CATEGORY() and EIF_ICON() are the same thing. */
function SV_GREEN() { return '#078e07'; }
function SV_GOLD()  { return '#ff9b0c'; }
function SV_INK()   { return '#303030'; }
function SV_GREY()  { return '#656565'; }
/* The faint wash behind a highlighted box. Neutral, so the box's border
   does the speaking. */
function SV_WASH()  { return 'rgba(0,0,0,0.035)'; }

/* ═══════════════════════════════════════════════════════════
   Stokvels — the member's view.

   Everything the three phases built is server-side: membership, the mandate,
   the contribution ledger. Until now a stokvel member could not reach any of
   it, because the sub-accounts view lists what loadSubAccounts() fetches, and
   that is scoped to sub_accounts.parent_investor_id — the chairperson. A
   member who is not the chairperson had no row to render.

   So this loads from /api/stokvels, which answers on MEMBERSHIP, and merges
   what it finds with the sub-accounts already on the page. The chairperson
   sees one card either way; everybody else sees one for the first time.

   Every string that came from a person — a stokvel's name, a member's name,
   the reason on a request — goes through _esc. The roster is other people's
   names rendered into innerHTML, which is the shape of problem this escapes.
   ═══════════════════════════════════════════════════════════ */

async function loadStokvels() {
  try {
    const res = await API._fetch('GET', 'stokvels');
    PORTAL.stokvels = (res && res.data) || [];
  } catch (_) {
    PORTAL.stokvels = [];
  }
  return PORTAL.stokvels;
}

/* The groups a member belongs to but did not open. The chairperson's own
   stokvels are already rendered as sub-accounts; these are the ones that
   would otherwise be invisible. */
function _stokvelsNotMine() {
  const mine = new Set((PORTAL.subAccounts || []).map(a => a.id));
  return (PORTAL.stokvels || []).filter(s => !mine.has(s.id));
}

/* What this stokvel needs from the person looking at it, as a pill on the
   card. Push and email are both silent failures waiting to happen — one
   member never granted push, another's address bounces — and the app is the
   one surface that cannot fail to be looked at. So anything waiting on them
   is on the card before they open anything.

   Reads from PORTAL.stokvels by id rather than taking the row, because the
   chairperson's stokvel is rendered by _saCard off the sub-accounts list,
   which has none of these counts on it. Without the lookup the one person
   most likely to be holding up a request would be the one person not told.

   Only ever shows what the viewer can act on: a vote of theirs that is
   outstanding, and money they themselves owe. */
/* ─── Invitations ──────────────────────────────────────────────────
   There is no link in a stokvel invitation, on purpose: a link is a
   capability, and forwarded once it would let a stranger see a group's
   balances and roster. The invitation is addressed to an email or a cell
   number instead, and THIS CARD is the entire discovery mechanism — it
   appears for whoever signs in holding that contact. Which makes it the one
   piece of UI in the feature that cannot be allowed to be subtle. */
/* ─── Where a notification sends you ───────────────────────────────
   Every stokvel notification carries a url naming the group it is about.
   Without this the url was decoration: the service worker focused whatever
   portal tab was open and threw it away, and a cold start landed on the
   dashboard. A signatory told that R10 000 needs their approval had to find
   Sub-accounts, then the group, then the panel.

   The query string is CLEARED once acted on, so a refresh does not reopen
   the hub over whatever the member moved on to, and a shared link does not
   keep reopening it. */
async function svcOpenDeepLink(href) {
  let params;
  try {
    const q = String(href || window.location.search || '');
    params = new URLSearchParams(q.includes('?') ? q.slice(q.indexOf('?') + 1) : q);
  } catch (_) { return false; }

  const stokvel = params.get('stokvel');
  const view    = params.get('view');
  /* WHICH SECTION OF THE GROUP. A notification that says "yours is one of
     the approvals it needs" used to land the signatory on the Overview,
     with the decision two taps away. Checked against the sections that
     exist rather than passed through: a stale or mistyped link opens the
     group at its Overview instead of nowhere. */
  const wantTab = params.get('tab');
  const tab     = _svKnownSection(wantTab) ? wantTab : null;
  if (!stokvel && !view) return false;

  try {
    const clean = window.location.pathname + window.location.hash;
    window.history.replaceState({}, '', clean);
  } catch (_) { /* a browser that will not rewrite the bar is not a reason to stop */ }

  /* Sub-accounts either way: it is where a stokvel lives, and where an
     invitation card appears for somebody who is not in one yet. */
  const target = view === 'groups' ? 'groups'
               : view === 'subaccounts' || stokvel ? 'subaccounts' : view;
  if (typeof navigate === 'function') {
    navigate(target, document.querySelector(`[data-view="${target}"]`));
  }
  if (!stokvel) return true;

  /* The groups have to be loaded before one can be opened — on a cold
     start this runs before the member's own data has arrived. */
  try { await Promise.all([loadSubAccounts(), loadStokvels(), loadStokvelInvites()]); } catch (_) {}
  renderSubAccountsView();
  const mine = (PORTAL.stokvels || []).some(x => x.id === stokvel)
            || (PORTAL.subAccounts || []).some(x => x.id === stokvel);
  if (!mine) {
    /* A link to a stokvel they are not in. Says so rather than opening an
       empty modal or a spinner that never resolves. */
    _svToast('That group is not one of yours.', 'error');
    return true;
  }
  openStokvelHub(stokvel, tab);
  return true;
}

/* Called once at the end of boot. Handles the url this page was opened
   with, and listens for the service worker telling an ALREADY OPEN page
   where to go — the case the old notificationclick handler dropped. */
function svcInitDeepLinks() {
  if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener('message', ev => {
      if (ev && ev.data && ev.data.type === 'svc-open') {
        svcOpenDeepLink(ev.data.url).catch(() => {});
      }
    });
  }
  return svcOpenDeepLink();
}

async function loadStokvelInvites() {
  try {
    const res = await API._fetch('GET', 'stokvels/invites/mine');
    PORTAL.stokvelInvites = (res && res.data) || [];
  } catch (_) {
    PORTAL.stokvelInvites = [];
  }
  return PORTAL.stokvelInvites;
}

function _svInviteCard(v) {
  return `<div class="sa-card" style="--sa-color:${SV_GREEN()};border:1px solid var(--border)">
    <div class="sa-card__header" style="background:${SV_GREEN()}">
      <div class="sa-card__type"><i class="fa-solid fa-envelope-open-text"></i> ${_esc(_svT('inv.card', 'Invitation'))}</div>
      <div class="sa-card__name">${_esc(v.stokvel_name)}</div>
      <div style="font-size:0.72rem;color:rgba(255,255,255,0.85);margin-top:2px">
        ${_esc(v.invited_by_name || 'A member')} invited you · ${v.active_members || 0} member${v.active_members === 1 ? '' : 's'}
      </div>
    </div>
    <div class="sa-card__body">
      <div style="font-size:0.8rem;color:var(--text-muted);line-height:1.5">
        ${_esc(_svT('inv.card.body', 'Joining means the group can see what you contribute and what you owe, and that several signatories must agree before any of its money moves. You join as an ordinary member.'))}
      </div>
      ${/* THE RULES, BEFORE THE BUTTON. A group's first mandate is set by
            whoever starts it and approved by nobody \u2014 agreeing to it IS the
            check, so it cannot be a screen somebody reaches afterwards. */
        v.mandate_line ? `<div style="margin-top:10px;padding:10px 12px;border-radius:10px;
            background:${SV_WASH()};border-left:3px solid ${SV_GREEN()}">
          <div style="font-size:0.7rem;text-transform:uppercase;letter-spacing:.5px;color:${SV_GREEN()};font-weight:800;margin-bottom:4px">
            ${_esc(_svT('inv.rules', 'The group\u2019s rules'))}
          </div>
          <div style="font-size:0.79rem;line-height:1.5">${_esc(v.mandate_line)}</div>
          ${v.as_signatory ? `<div style="font-size:0.74rem;color:var(--text-muted);margin-top:6px">
            ${_esc(_svT('inv.sigask', 'You will be asked to confirm this yourself once you have joined \u2014 accepting the invitation does not make you a signatory.'))}
          </div>` : ''}
        </div>` : ''}
    </div>
    <div class="sa-card__actions">
      <button class="btn btn--sm btn--primary" onclick="acceptStokvelInvite('${_esc(v.id)}')">
        <i class="fa-solid fa-check"></i> ${_esc(_svT('inv.accept', 'Accept'))}
      </button>
      <button class="btn btn--sm btn--ghost" onclick="declineStokvelInvite('${_esc(v.id)}')">
        ${_esc(_svT('inv.decline', 'Decline'))}
      </button>
    </div>
    <div id="svInvProof-${_esc(v.id)}"></div>
  </div>`;
}

/* Accepting takes a code. The invitation was sent to an email address or a
   cell number, and the server now sends a six-digit code to THAT contact and
   asks for it back before anybody joins — signing in to an account that
   merely lists the contact was never proof of holding it. The first tap
   asks for the code (HTTP 428, which is "one more step", not a failure);
   the form below sends it. */
/* ─── "Confirm your email address" ───────────────────────────────────
   A new account is sent a link when it is opened. Until it has been used,
   the dashboard says so and offers to send it again — and withdrawals and
   gifts wait for it (the server refuses them; this only explains why).
   Asked of the server once per page: the answer is about the sign-in, not
   about the investor record the rest of the dashboard is drawn from. */
async function svcEmailConfirmBanner() {
  if (document.body.dataset.emailConfirmAsked) return;
  document.body.dataset.emailConfirmAsked = '1';
  let state;
  try { state = await API._fetch('GET', 'email-confirmation'); } catch (_) { return; }
  if (!state || state.pending !== true || document.getElementById('emailConfirmBanner')) return;
  const banner = document.createElement('div');
  banner.id = 'emailConfirmBanner';
  banner.className = 'fica-alert-banner';
  banner.setAttribute('role', 'status');
  banner.innerHTML = `
    <div class="fica-alert-banner__icon"><i class="fa-solid fa-envelope-circle-check"></i></div>
    <div class="fica-alert-banner__body">
      <div class="fica-alert-banner__title">Confirm your email address</div>
      <div class="fica-alert-banner__sub">We sent a link to <strong>${_esc(state.email || 'your email address')}</strong>.
        Open it and press Confirm. You can use your account in the meantime — withdrawals and gifts unlock once you have.</div>
    </div>
    <div class="fica-alert-banner__action">
      <button class="btn btn--primary btn--sm" id="emailConfirmResend" onclick="resendEmailConfirmation(this)">
        <i class="fa-solid fa-paper-plane"></i> Send it again
      </button>
    </div>`;
  const welcome = document.getElementById('welcomeBanner');
  if (welcome) welcome.after(banner);
}

async function resendEmailConfirmation(btn) {
  if (btn) btn.disabled = true;
  try {
    const out = await API._fetch('POST', 'email-confirmation/resend', {});
    if (out && out.sent) {
      Toast.success(`Sent to ${out.to}. Check your inbox, and your spam folder.`);
    } else {
      /* Confirmed in another tab or on another device since this was drawn. */
      const banner = document.getElementById('emailConfirmBanner');
      if (banner) banner.remove();
      Toast.success('Your email address is already confirmed.');
    }
  } catch (err) {
    Toast.error((err && err.message) || 'Could not send that just now.');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function acceptStokvelInvite(inviteId, opts) {
  const o = opts || {};
  const body = {};
  if (o.code) body.code = o.code;
  if (o.resend) body.resend = true;
  try {
    await API._fetch('POST', `stokvels/invites/${inviteId}/accept`, body);
    _svToast('You have joined. Welcome in.', 'success');
  } catch (err) {
    const msg = (err && err.message) || 'Could not accept that invitation.';
    if (err && err.status === 428) { _svInviteCodeForm(inviteId, msg, !!o.resend); return; }
    /* A wrong code, or asking again too soon: said in the form, which stays. */
    if ((o.code || o.resend) && document.getElementById('svInvNote-' + inviteId)) {
      _svInviteCodeNote(inviteId, msg);
      return;
    }
    _svToast(msg, 'error');
  }
  await Promise.all([loadSubAccounts(), loadStokvels(), loadStokvelInvites()]);
  renderSubAccountsView();
}

function _svInviteCodeForm(inviteId, message, resent) {
  const slot = document.getElementById('svInvProof-' + inviteId);
  /* The server's sentence ends with what to do in an app too old to show
     this form. Here the form is on the screen, so that part is dropped. */
  const said = String(message || '').split(' If you cannot see')[0];
  if (!slot) { _svToast(message, 'error'); return; }
  const id = _esc(inviteId);
  slot.innerHTML = `
    <div style="margin-top:12px;padding:12px 14px;border:1px solid ${SV_GREY};border-radius:12px;background:${SV_WASH}">
      <div style="font-size:0.82rem;color:${SV_INK};line-height:1.55;margin-bottom:10px">${_esc(said)}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <input id="svInvCode-${id}" class="form-input" inputmode="numeric" autocomplete="one-time-code"
               maxlength="6" placeholder="6-digit code" aria-label="The 6-digit code"
               style="max-width:160px;letter-spacing:3px">
        <button class="btn btn--sm btn--primary" onclick="submitStokvelInviteCode('${id}')">
          <i class="fa-solid fa-check"></i> Join
        </button>
        <button class="btn btn--sm btn--ghost" onclick="acceptStokvelInvite('${id}', { resend: true })">Send a new code</button>
      </div>
      <div id="svInvNote-${id}" role="status" style="font-size:0.78rem;color:${SV_INK};min-height:18px;margin-top:8px">${resent ? 'A new code is on its way.' : ''}</div>
    </div>`;
  const el = document.getElementById('svInvCode-' + inviteId);
  if (el) el.focus();
}

function _svInviteCodeNote(inviteId, msg) {
  const n = document.getElementById('svInvNote-' + inviteId);
  if (n) n.textContent = msg; else _svToast(msg, 'error');
}

function submitStokvelInviteCode(inviteId) {
  const el = document.getElementById('svInvCode-' + inviteId);
  const code = String((el && el.value) || '').replace(/\D/g, '');
  if (code.length !== 6) { _svInviteCodeNote(inviteId, 'Enter the six digits from the message.'); return; }
  return acceptStokvelInvite(inviteId, { code });
}

async function declineStokvelInvite(inviteId) {
  if (!await _svConfirm('Whoever invited you would have to send another.',
      { title: 'Decline this invitation?', confirmLabel: 'Decline' })) return;
  try {
    await API._fetch('POST', `stokvels/invites/${inviteId}/decline`, {});
    _svToast('Declined.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not decline that invitation.', 'error');
  }
  await loadStokvelInvites();
  renderSubAccountsView();
}

/* The committee's side, inside the hub. Every member sees who has been
   asked — a group that cannot see who was invited cannot see who is about
   to have a say in its money — and only the committee gets the buttons. */
function _svInvitations(res, gid) {
  const rows = (res && res.data) || [];
  const can  = !!(res && res.can_invite);
  const live = rows.filter(v => v.status === 'pending');
  const past = rows.filter(v => v.status !== 'pending').slice(0, 5);

  const row = v => `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;
       border:1px solid var(--border);border-radius:10px;padding:10px;margin-bottom:6px">
      <div>
        <div style="font-weight:700;font-size:0.86rem">${_esc(v.invitee_name || 'Invited')}</div>
        <div style="font-size:0.72rem;color:var(--text-muted)">
          ${_esc(v.contact)}${v.already_on_the_platform ? ' · already on SV Capital' : ''}
        </div>
      </div>
      <div style="text-align:right;white-space:nowrap">
        <div style="font-size:0.72rem;color:var(--text-muted)">${_esc(v.status)}</div>
        ${v.status === 'pending' && can ? `<button class="btn btn--ghost btn--sm" style="margin-top:4px"
          onclick="revokeStokvelInvite('${_esc(gid)}','${_esc(v.id)}')">Withdraw</button>` : ''}
      </div>
    </div>`;

  return `<div class="sa-section-title mt-16"><i class="fa-solid fa-user-plus"></i> Invitations</div>
    ${live.length ? live.map(row).join('')
      : `<div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:8px">Nobody is waiting to answer.</div>`}
    ${can ? `<button class="btn btn--secondary btn--sm" onclick="inviteToStokvel('${_esc(gid)}')">
        <i class="fa-solid fa-plus"></i> Invite someone
      </button>
      <div style="font-size:0.72rem;color:var(--text-muted);margin-top:8px">
        ${_svFoundingOpen(gid)
          ? `They join as an ordinary member. You can ask somebody to be a signatory while
             the group is still setting up — the invitation says so and they confirm it
             themselves. An invitation never grants it.`
          : `They join as an ordinary member. Signing power is a change to the mandate —
             an invitation cannot grant it, and no one person can arrange it.`}
      </div>` : ''}
    ${/* AN ACCEPTED INVITATION IS ALREADY ON THE SCREEN. Everybody who
          accepted is listed by name in Members, immediately above this —
          so the Answered list repeated the same three or four people a
          second time, and a reader counting members got the wrong number.

          What is NOT elsewhere is an invitation that did not become a
          membership: declined, withdrawn, expired. Those keep their rows.
          The accepted ones collapse to a count, so the fact that they were
          invited is still recorded without listing them twice. */''}
    ${(() => {
      const accepted = past.filter(v => String(v.status).toLowerCase() === 'accepted');
      const other    = past.filter(v => String(v.status).toLowerCase() !== 'accepted');
      if (!accepted.length && !other.length) return '';
      return `<div style="font-size:0.74rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;margin:14px 0 6px">Answered</div>
        ${other.map(row).join('')}
        ${accepted.length ? `<div style="font-size:0.78rem;color:var(--text-muted);padding:8px 10px;
          border:1px solid var(--border);border-radius:10px">
          ${accepted.length} invitation${accepted.length === 1 ? ' was' : 's were'} accepted &mdash;
          ${accepted.length === 1 ? 'that member is' : 'those members are'} in the list above.
        </div>` : ''}`;
    })()}`;
}

function inviteToStokvel(groupId) {
  _svFormShell(groupId, {
    icon: 'fa-user-plus',
    title: 'Invite someone to join',
    intro: `We send the invitation to this person. They accept it themselves, by signing in
      to SV Capital with the same email address or cell number &mdash; there is no link to
      forward, because a forwarded link would let anybody see the group&rsquo;s money.`,
    fields: _svField('svInvName', 'Their name', 'text', '', 'maxlength="80"')
      + _svField('svInvEmail', 'Email address', 'email', '',
                 'inputmode="email" autocapitalize="off"')
      + _svField('svInvCell', 'Cell number', 'tel',
          `Either one is enough; both means we can reach them either way. Use the address
           they already have an SV Capital account under, if they have one &mdash; an
           invitation sent anywhere else is invisible to them.`, 'inputmode="tel"')
      /* Offered only while the group is still gathering its founding
         signatories. After that, signing power is a vote, and a tick box
         here would be promising something the platform then refuses. */
      + (_svFoundingOpen(groupId) ? `<label style="display:flex;gap:9px;align-items:flex-start;
            margin:4px 0 2px;cursor:pointer">
          <input type="checkbox" id="svInvSig" style="margin-top:3px">
          <span style="font-size:0.82rem">Ask them to be a <strong>signatory</strong>
            <span style="display:block;font-size:0.74rem;color:var(--text-muted);margin-top:2px">
              The invitation will say so, and they confirm it themselves after joining.
              This does not make them one.</span></span>
        </label>` : ''),
    submit: `submitStokvelInvite('${_esc(groupId)}')`,
    submitIcon: 'fa-paper-plane',
    submitLabel: 'Send the invitation',
    extra: `<button class="btn btn--ghost btn--sm" style="margin-top:10px"
        onclick="inviteManyToStokvel('${_esc(groupId)}')">
        <i class="fa-solid fa-users"></i> Invite several at once</button>`,
  });
}

/* ─── Cash, recorded at the meeting ────────────────────────────────
 *
 * A stokvel collects in a room. Until now a member could pay only from
 * their own wallet, so Mama Dlamini putting R500 on the table could not be
 * recorded at all: her row stayed overdue, the arrears list lied to the
 * committee, the reminder chased a woman who had paid.
 *
 * RECORDING MOVES NOTHING — see services/stokvelCash.js. The money is in
 * the treasurer's hands, not in the group's account, so what changes is
 * what the row SAYS. It settles when the takings are banked, against a
 * named deposit.
 *
 * THE WHOLE GROUP READS IT, which is the control. A treasurer who can
 * record a payment can record a false one, exactly as the treasurer of any
 * stokvel can write a false line in the book; what makes the book work is
 * that the meeting reads it. So this panel is shown to every member, with
 * who recorded each one.
 */
async function _svCash(gid) {
  let d = null, can = false;
  try {
    const res = await API._fetch('GET', `stokvels/${gid}/cash`);
    d = (res && res.data) || [];
    can = !!(res && res.can_record);
  } catch (_) {
    /* A group on an older server has no cash panel rather than an error
       under its contributions. */
    return '';
  }
  const waiting = d.filter(r => r.status === 'recorded');
  const done    = d.filter(r => r.status === 'settled').slice(0, 5);
  if (!d.length && !can) return '';

  const money = n => Utils.rand(n);
  const how = m => m === 'eft' ? 'EFT' : m === 'other' ? 'Payment' : 'Cash';
  const row = r => `<tr>
      <td>${_esc(r.name)}</td>
      <td class="text-right"><strong>${money(r.amount)}</strong></td>
      <td style="font-size:0.74rem;color:var(--text-muted)">
        ${_esc(how(r.method))} &middot; ${_esc(String(r.received_on).slice(0, 10))}
        &middot; recorded by ${_esc(r.recorded_by_name)}
        ${r.note ? '<br>' + _esc(r.note) : ''}
      </td>
      <td class="text-right">${r.status === 'recorded'
        ? `<span style="font-size:0.72rem;color:#f59e0b">waiting for the deposit</span>${
            can ? `<br><button class="btn btn--ghost btn--sm" style="margin-top:4px"
              onclick="cancelStokvelCash('${_esc(gid)}','${_esc(r.id)}')">Call it back</button>` : ''}`
        : `<span style="font-size:0.72rem;color:#22c55e">settled</span>`}</td>
    </tr>`;

  const total = waiting.reduce((n, r) => n + (parseFloat(r.amount) || 0), 0);

  return `<div style="margin-top:26px">
    <div class="sa-section-title"><i class="fa-solid fa-hand-holding-dollar"></i> Paid in the room</div>
    <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px;line-height:1.55">
      What members handed over in cash or paid the treasurer directly. Recording it
      <strong>moves no money</strong> &mdash; it says what was received. It counts towards a
      member&rsquo;s contributions once the group banks the takings and the deposit is matched to it.
    </div>
    ${waiting.length ? `<div style="border:1px solid #f59e0b;border-radius:10px;padding:10px 12px;
        background:rgba(245,158,11,0.06);font-size:0.82rem;margin-bottom:10px">
        <strong>${money(total)}</strong> recorded and waiting to be banked, from
        ${waiting.length} payment${waiting.length === 1 ? '' : 's'}.
        ${can ? ' Once it is in the group&rsquo;s account, match the deposit to it.' : ''}
      </div>` : ''}
    ${d.length ? `<table class="data-table" style="font-size:0.8rem"><tbody>
      ${waiting.map(row).join('')}${done.map(row).join('')}
    </tbody></table>` : `<div style="font-size:0.82rem;color:var(--text-muted)">
      Nothing has been recorded yet.</div>`}
    ${can ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
      <button class="btn btn--secondary btn--sm" onclick="recordStokvelCash('${_esc(gid)}')">
        <i class="fa-solid fa-plus"></i> Record a payment</button>
      ${waiting.length ? `<button class="btn btn--primary btn--sm" onclick="matchStokvelDeposit('${_esc(gid)}')">
        <i class="fa-solid fa-link"></i> The takings are banked</button>` : ''}
    </div>` : ''}
  </div>`;
}

function recordStokvelCash(groupId) {
  const cached = _svCache(groupId) || {};
  const roster = ((cached.members && cached.members.data) || []).filter(m => m.status === 'active');
  if (!roster.length) { _svToast('The roster has not loaded yet.', 'error'); return; }
  const name = m => _esc(`${m.first_name || ''} ${m.last_name || ''}`.trim() || 'A member');
  _svFormShell(groupId, {
    icon: 'fa-hand-holding-dollar',
    title: 'Record a payment',
    intro: `For money a member handed over &mdash; cash at the meeting, or an EFT to the
      treasurer. <strong>This moves no money and changes nobody&rsquo;s share.</strong> It records
      what was received, for the whole group to see, and counts once the takings are banked
      into the group&rsquo;s account and you match the deposit to it.`,
    fields: `<label for="svCaWho" style="display:block;font-size:0.74rem;text-transform:uppercase;
          letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">Who paid</label>
        <select id="svCaWho" class="form-input" style="width:100%;margin-bottom:12px">
          ${roster.map(m => `<option value="${_esc(m.investor_id)}">${name(m)}</option>`).join('')}
        </select>`
      + _svField('svCaAmount', 'How much', 'number', '', 'min="0" step="0.01" inputmode="decimal"')
      + _svField('svCaDate', 'When it was received', 'date', '',
                 `value="${_esc(new Date().toISOString().slice(0, 10))}"`)
      + `<label for="svCaHow" style="display:block;font-size:0.74rem;text-transform:uppercase;
          letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">How</label>
        <select id="svCaHow" class="form-input" style="width:100%;margin-bottom:12px">
          <option value="cash">Cash</option><option value="eft">EFT to the treasurer</option>
          <option value="other">Another way</option>
        </select>`
      + _svField('svCaNote', 'A note (optional)', 'text',
                 'Everybody in the group sees this.', 'maxlength="200"'),
    submit: `submitStokvelCash('${_esc(groupId)}')`,
    submitIcon: 'fa-check',
    submitLabel: 'Record it',
  });
}

async function submitStokvelCash(groupId) {
  const amount = parseFloat(_svVal('svCaAmount'));
  if (!(amount > 0)) return _svFormError('How much was handed over?');
  try {
    await API._fetch('POST', `stokvels/${groupId}/cash`, {
      investor_id: _svVal('svCaWho'), amount,
      received_on: _svVal('svCaDate'), method: _svVal('svCaHow'),
      note: _svVal('svCaNote'),
    });
  } catch (err) {
    return _svFormError(err.message || 'Could not record that payment.');
  }
  _svToast('Recorded. It counts once the takings are banked and matched.', 'success');
  await _svRenderHub(groupId, 'contributions');
}

async function cancelStokvelCash(groupId, receiptId) {
  if (!await _svConfirm('The record goes away and the member goes back to owing it. '
      + 'Everybody in the group can see that it was called back.',
      { title: 'Call this record back?', confirmLabel: 'Call it back' })) return;
  try {
    await API._fetch('DELETE', `stokvels/${groupId}/cash/${receiptId}`);
    _svToast('Called back.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not call that record back.', 'error');
  }
  await _svRenderHub(groupId, 'contributions');
}

function matchStokvelDeposit(groupId) {
  _svFormShell(groupId, {
    icon: 'fa-link',
    title: 'The takings are banked',
    intro: `Give the reference the deposit arrived under in the group&rsquo;s account. What was
      recorded is matched to it, oldest first, and <strong>never for more than the deposit
      brought in</strong> &mdash; so a payment can only count once the money behind it is
      really here. Anything the deposit cannot cover waits for the next one.`,
    fields: _svField('svCaRef', 'The deposit reference', 'text',
      'As it appears on the group&rsquo;s transactions.', 'maxlength="80"'),
    submit: `submitStokvelCashMatch('${_esc(groupId)}')`,
    submitIcon: 'fa-link',
    submitLabel: 'Match it',
  });
}

async function submitStokvelCashMatch(groupId) {
  const reference = _svVal('svCaRef').trim();
  if (!reference) return _svFormError('Which deposit? Give the reference it arrived under.');
  let d;
  try {
    const res = await API._fetch('POST', `stokvels/${groupId}/cash/settle`, { reference });
    d = (res && res.data) || {};
  } catch (err) {
    return _svFormError(err.message || 'Could not match that deposit.');
  }
  _svToast(d.not_settled
    ? `${d.settled.length} settled. One more needs ${Utils.rand(d.not_settled.short)} before it can be.`
    : `${d.settled.length} payment${d.settled.length === 1 ? '' : 's'} settled.`, 'success');
  await Promise.all([loadSubAccounts(), loadStokvels()]);
  await _svRenderHub(groupId, 'contributions');
}

/* ─── A roster, pasted ─────────────────────────────────────────────
 *
 * A stokvel arrives with its members already written down somewhere — a
 * WhatsApp group, a book, the treasurer's notes. Twenty invitations typed
 * one at a time, three fields each, is why a committee leaves the meeting
 * meaning to do it later.
 *
 * READ, THEN SEND. The paste is turned into a table the committee reads
 * before anything is sent, because a list full of mistakes sending twenty
 * invitations is worse than typing them. What cannot be read is shown as a
 * problem on its own line rather than quietly dropped.
 *
 * THE PARSER IS DELIBERATELY FORGIVING about shape and strict about
 * substance. Commas, tabs, semicolons and pipes all separate; the email is
 * whichever piece has an @ in it, the cell is whichever is a run of digits
 * long enough to be one, and whatever is left is the name. That is what a
 * pasted list actually looks like — nobody exports a tidy CSV from a
 * WhatsApp group.
 */
function _svParseRoster(text) {
  const out = [];
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const parts = raw.split(/[,;\t|]+/).map(s => s.trim()).filter(Boolean);
    let email = '', cell = '';
    const rest = [];
    for (const p of parts) {
      if (!email && p.indexOf('@') > 0) { email = p; continue; }
      const digits = p.replace(/[^0-9]/g, '');
      /* A South African cell is ten digits, or eleven with the 27. Nine is
         the floor so a short number is a problem rather than a name. */
      if (!cell && digits.length >= 9 && digits.length <= 15
          && p.replace(/[0-9+()\s-]/g, '') === '') { cell = p; continue; }
      rest.push(p);
    }
    const name = rest.join(' ').replace(/\s+/g, ' ').trim();
    const row = { line: i + 1, raw, name, email, cell, problem: '' };
    if (!email && !cell) {
      row.problem = 'No email address or cell number on this line.';
    } else if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      row.problem = 'That email address does not look right.';
    } else if (!name) {
      row.problem = 'No name on this line.';
    }
    out.push(row);
  }
  /* The same person twice in one paste is a copy-and-paste slip, not a
     decision. The second one is shown as a duplicate rather than sent — the
     server would refuse it anyway, and saying so before it is sent is the
     difference between a tidy list and twenty rows of red. */
  const seen = new Set();
  for (const r of out) {
    if (r.problem) continue;
    /* BOTH, not whichever is there. One row carrying a name and a cell and
       another carrying the same cell with an email is the same person
       pasted twice from two places, which is exactly how a roster kept in
       two places arrives. */
    const keys = [];
    if (r.email) keys.push('e:' + r.email.toLowerCase());
    if (r.cell)  keys.push('c:' + r.cell.replace(/[^0-9]/g, '').replace(/^27/, '0'));
    if (keys.some(k => seen.has(k))) { r.problem = 'This person is on the list twice.'; continue; }
    for (const k of keys) seen.add(k);
  }
  return out;
}

function inviteManyToStokvel(groupId) {
  _svFormShell(groupId, {
    icon: 'fa-users',
    title: 'Invite several at once',
    intro: `One person a line, in any order &mdash; <strong>name, email address, cell
      number</strong>, separated by commas. Paste it straight from wherever the group keeps
      its list. Nothing is sent until you have read it back.`,
    fields: `<textarea id="svRoster" class="form-input" rows="8"
        style="width:100%;font-family:ui-monospace,monospace;font-size:0.82rem"
        placeholder="Bongani Zulu, bongani@example.co.za, 082 999 0002
Nomsa Dlamini, 083 444 1234
Thabo Mokoena, thabo@example.co.za"></textarea>
      <div id="svRosterRead" style="margin-top:10px"></div>`,
    submit: `_svRosterPreview('${_esc(groupId)}')`,
    submitIcon: 'fa-list-check',
    submitLabel: 'Read the list',
  });
}

function _svRosterPreview(groupId) {
  const rows = _svParseRoster(_svVal('svRoster'));
  const host = document.getElementById('svRosterRead');
  if (!host) return;
  if (!rows.length) { _svFormError('There is nobody on that list.'); return; }
  if (typeof window !== 'undefined') window.__svRoster = { id: groupId, rows };

  const good = rows.filter(r => !r.problem);
  host.innerHTML = `
    <table class="data-table" style="font-size:0.8rem"><tbody>
      ${rows.map(r => `<tr>
        <td style="width:26px;color:var(--text-muted);font-size:0.74rem">${r.line}</td>
        <td>${r.problem ? `<span style="color:var(--text-muted)">${_esc(r.raw)}</span>`
                        : `<strong>${_esc(r.name)}</strong>`}</td>
        <td style="font-size:0.76rem;color:var(--text-muted)">${_esc(r.email || r.cell)}</td>
        <td class="text-right" style="font-size:0.74rem;color:${r.problem ? '#ef4444' : '#22c55e'}">
          ${r.problem ? _esc(r.problem) : 'Ready'}</td>
      </tr>`).join('')}
    </tbody></table>
    <div style="font-size:0.78rem;color:var(--text-muted);margin:10px 0">
      ${good.length} ready${rows.length - good.length
        ? ` · ${rows.length - good.length} will not be sent` : ''}.
      ${good.length ? 'Each person gets their own invitation and accepts it themselves.' : ''}
    </div>
    ${good.length ? `<button class="btn btn--primary btn--sm" onclick="submitStokvelRoster('${_esc(groupId)}')">
      <i class="fa-solid fa-paper-plane"></i> Send ${good.length} invitation${good.length === 1 ? '' : 's'}
    </button>` : ''}`;
}

async function submitStokvelRoster(groupId) {
  const held = (typeof window !== 'undefined' && window.__svRoster) || null;
  if (!held || held.id !== groupId) { _svFormError('Read the list again.'); return; }
  const people = held.rows.filter(r => !r.problem)
    .map(r => ({ name: r.name, email: r.email, cell: r.cell }));
  if (!people.length) { _svFormError('There is nobody on that list to invite.'); return; }

  let data;
  try {
    const res = await API._fetch('POST', `stokvels/${groupId}/invites/bulk`, { people });
    data = (res && res.data) || {};
  } catch (err) {
    return _svFormError(err.message || 'Could not send those invitations.');
  }
  if (typeof window !== 'undefined') window.__svRoster = null;
  const sent = (data.sent || []).length, skipped = (data.skipped || []).length;
  _svToast(skipped
    ? `${sent} sent. ${skipped} could not be — see the invitations list.`
    : `${sent} invitation${sent === 1 ? '' : 's'} sent.`, skipped ? 'info' : 'success');
  await _svRenderHub(groupId, 'members');
}

async function submitStokvelInvite(groupId) {
  const name  = _svVal('svInvName');
  const email = _svVal('svInvEmail');
  const cell  = _svVal('svInvCell');
  if (!email.trim() && !cell.trim()) {
    _svFormError('An email address or a cell number is needed \u2014 that is how it reaches them.');
    return;
  }
  let res;
  try {
    res = await API._fetch('POST', `stokvels/${groupId}/invites`, { name, email, cell,
      as_signatory: !!(document.getElementById('svInvSig') || {}).checked });
  } catch (err) {
    _svFormError(err.message || 'Could not send that invitation.');
    return;
  }
  _svToast(res.data && res.data.already_on_the_platform
    ? 'Sent. They already have an SV Capital account, so it is waiting in their app.'
    : 'Sent. They accept it by signing up with the same details.', 'success');
  await _svRenderHub(groupId, 'members');
}

async function revokeStokvelInvite(groupId, inviteId) {
  if (!await _svConfirm('They will not be able to accept it.',
      { title: 'Withdraw this invitation?', confirmLabel: 'Withdraw' })) return;
  try {
    await API._fetch('DELETE', `stokvels/${groupId}/invites/${inviteId}`);
    _svToast('Withdrawn.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not withdraw it.', 'error');
  }
  await _svRenderHub(groupId);
}

function _svBadge(id) {
  const sv = (PORTAL.stokvels || []).find(x => x.id === id);
  if (!sv) return '';
  const votes = parseInt(sv.awaiting_my_vote, 10) || 0;
  const owed  = parseFloat(sv.my_outstanding)   || 0;
  const pill = (text, colour) => `<span style="display:inline-block;font-size:0.66rem;font-weight:800;
      text-transform:uppercase;letter-spacing:.4px;border-radius:999px;padding:2px 9px;margin-right:4px;
      background:${colour};color:#1a1a1a">${text}</span>`;
  return (votes ? pill(`${votes} waiting on you`, SV_GOLD()) : '')
       + (owed  ? pill(`${Utils.rand(owed)} due`, '#fec24f') : '');
}

function _stokvelCard(s) {
  const meta = (typeof SA_TYPE_META !== 'undefined' && SA_TYPE_META.stokvel) || { color: '#22c55e', bg: '#064e1e', icon: 'fa-people-group' };
  const role = s.my_role ? String(s.my_role).replace(/^\w/, c => c.toUpperCase()) : 'Member';
  return `<div class="sa-card" style="--sa-color:${meta.color}" onclick="openStokvelHub('${_esc(s.id)}')">
    <div class="sa-card__header" style="background:${meta.bg}">
      <div class="sa-card__type"><i class="fa-solid ${meta.icon}"></i> Group</div>
      <div class="sa-card__name">${_esc(s.name)}</div>
      <div style="font-size:0.72rem;color:rgba(255,255,255,0.75);margin-top:2px">
        ${_esc(role)} · ${s.active_members || 0} member${s.active_members === 1 ? '' : 's'}
      </div>
      ${_svBadge(s.id) ? `<div style="margin-top:6px">${_svBadge(s.id)}</div>` : ''}
    </div>
    <div class="sa-card__body">
      <div style="display:flex;justify-content:space-between;font-size:0.8rem">
        <span style="color:var(--text-muted)">Group wallet</span>
        <strong>${Utils.rand(s.wallet_balance)}</strong>
      </div>
    </div>
  </div>`;
}

/* ─── The hub ──────────────────────────────────────────────────────
   The stokvel id is threaded through every function and every handler
   rather than parked in a module variable. portal-core.js is shared by the
   web portal and the app and may declare no top-level state — a `let` here
   is a redeclaration waiting for the next script that loads beside it, and
   check-portal-split refuses one. Threading it also means a handler cannot
   act on a stokvel other than the one whose markup it came from. */
/* ─── The switcher ─────────────────────────────────────────────────
   How a member gets into their group without going through Sub-accounts
   first. Rendered into the sidebar after the stokvel list loads, and
   HIDDEN ENTIRELY for somebody in no stokvel — most clients are not in one
   and the shell should not grow an empty control for them.

   One stokvel is a button; several is a list, because a person in three
   groups should not have to guess which one a single button opens. */
function renderStokvelSwitcher() {
  const host = document.getElementById('svSwitcher');
  if (!host) return;
  const groups = (PORTAL.stokvels || []).slice();
  for (const sa of (PORTAL.subAccounts || [])) {
    if (sa.account_type === 'stokvel' && !groups.some(g => g.id === sa.id)) groups.push(sa);
  }
  if (!groups.length) { host.innerHTML = ''; host.style.display = 'none'; return; }
  host.style.display = '';

  const waiting = g => (parseInt(g.awaiting_my_vote, 10) || 0);
  const pill = n => n ? `<span style="background:${SV_GOLD()};color:#1a1a1a;border-radius:999px;
      font-size:0.62rem;font-weight:800;padding:1px 6px;margin-left:6px">${n}</span>` : '';

  host.innerHTML = `
    <div style="font-size:0.66rem;font-weight:700;letter-spacing:1px;text-transform:uppercase;
                color:var(--text-muted);padding:10px 14px 4px">My groups</div>
    ${groups.map(g => `
      <button class="nav-item" onclick="openStokvelHub('${_esc(g.id)}')" style="width:100%;text-align:left">
        <i class="fa-solid fa-people-group"></i>
        <span>${_esc(g.name)}${pill(waiting(g))}</span>
      </button>`).join('')}`;
}

/* ─── My groups ─────────────────────────────────────────────────────
   Groups used to live under More → My Accounts, filed beside trusts and
   children's accounts, and the sidebar list of a member's groups only
   appeared after they had opened that screen. So a member who never went
   there never saw their group in the menu, and an invitation waited on a
   screen the invitee had no reason to open.

   Now: a My Groups entry in the main menu, a screen that holds the groups,
   the invitations and "Start a group", and a banner on the dashboard when
   an invitation is waiting. All three are drawn from the same loads as
   Sub-accounts, by _svRenderGroupSurfaces, which renderSubAccountsView
   calls — so accepting, declining or creating refreshes every one. */
function _svAllGroups() {
  const groups = (PORTAL.stokvels || []).slice();
  for (const sa of (PORTAL.subAccounts || [])) {
    if (sa.account_type === 'stokvel' && !groups.some(g => g.id === sa.id)) groups.push(sa);
  }
  return groups;
}

/* Load the groups once per page load, in the background, so the menu, the
   badge and the dashboard banner are right without visiting a screen. */
function _svBootGroups() {
  if (window.__SVGRPBOOT) return;
  window.__SVGRPBOOT = true;
  Promise.all([loadSubAccounts(), loadStokvels(), loadStokvelInvites()])
    .then(() => { try { renderSubAccountsView(); } catch (_) { _svRenderGroupSurfaces(); } })
    .catch(() => { window.__SVGRPBOOT = false; });
}

function _svRenderGroupSurfaces() {
  const invites = PORTAL.stokvelInvites || [];
  const badge = document.getElementById('navGroupsBadge');
  if (badge) {
    badge.textContent = invites.length ? String(invites.length) : '';
    badge.style.display = invites.length ? '' : 'none';
  }
  _svRenderInviteBanner();
  renderGroupsView();
}

function _svRenderInviteBanner() {
  const host = document.getElementById('svInviteBanner');
  if (!host) return;
  const invites = PORTAL.stokvelInvites || [];
  if (!invites.length) { host.innerHTML = ''; return; }
  const v = invites[0];
  const more = invites.length - 1;
  host.innerHTML = `<div role="status" style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;
        margin-bottom:16px;padding:14px 16px;border-radius:14px;border:1px solid ${SV_GREEN()};
        background:${SV_WASH()}">
      <i class="fa-solid fa-envelope-open-text" style="font-size:1.4rem;color:${SV_GREEN()}"></i>
      <div style="flex:1;min-width:200px">
        <div style="font-weight:800">${_esc(v.invited_by_name || 'Somebody')} invited you to join ${_esc(v.stokvel_name || 'a group')}</div>
        <div style="font-size:0.8rem;color:var(--text-muted)">See the group&rsquo;s rules before you decide.${
          more > 0 ? ` You have ${more} more invitation${more === 1 ? '' : 's'} waiting.` : ''}</div>
      </div>
      <button class="btn btn--primary btn--sm" onclick="navigate('groups', document.querySelector('[data-view=&quot;groups&quot;]'))">
        See the invitation</button>
    </div>`;
}

function renderGroupsView() {
  const host = document.getElementById('groupsBody');
  if (!host) return;
  const invites = PORTAL.stokvelInvites || [];
  const groups  = _svAllGroups();
  const card = g => {
    const waiting = parseInt(g.awaiting_my_vote, 10) || 0;
    const owed = parseFloat(g.my_outstanding) || 0;
    const role = g.my_role || (g.i_opened_it ? 'chairperson' : 'member');
    return `<button type="button" onclick="openStokvelHub('${_esc(g.id)}')"
        style="text-align:left;width:100%;cursor:pointer;border:1px solid var(--border);border-left:3px solid ${SV_GREEN()};
               border-radius:14px;padding:14px 16px;background:var(--card-bg,transparent);color:inherit;font:inherit">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:start">
          <div>
            <div style="font-weight:800;font-size:1rem">${_esc(g.name)}</div>
            <div style="font-size:0.76rem;color:var(--text-muted)">${_esc(String(role).replace(/^\w/, c => c.toUpperCase()))}${
              g.active_members ? ` &middot; ${_esc(String(g.active_members))} members` : ''}</div>
          </div>
          <div style="text-align:right">
            <div style="font-size:0.7rem;color:var(--text-muted);text-transform:uppercase">In the wallet</div>
            <div style="font-weight:800">${Utils.rand(g.wallet_balance)}</div>
          </div>
        </div>
        ${waiting || owed > 0 ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
          ${waiting ? `<span style="font-size:0.72rem;font-weight:700;background:${SV_GOLD()};color:#1a1a1a;border-radius:999px;padding:2px 9px">
            ${waiting} waiting on your approval</span>` : ''}
          ${owed > 0 ? `<span style="font-size:0.72rem;font-weight:700;border:1px solid #f59e0b;color:#f59e0b;border-radius:999px;padding:2px 9px">
            You owe ${Utils.rand(owed)}</span>` : ''}
        </div>` : ''}
      </button>`;
  };
  host.innerHTML = `<div style="max-width:860px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:6px">
      <div>
        <div style="font-size:1.3rem;font-weight:800">My groups</div>
        <div style="font-size:0.84rem;color:var(--text-muted)">Savings clubs and investment groups you belong to.</div>
      </div>
      <button class="btn btn--primary btn--sm" onclick="openCreateSubAccountModal('stokvel')">
        <i class="fa-solid fa-plus"></i> Start a group</button>
    </div>
    ${invites.length ? `<div class="sa-section-title mt-16"><i class="fa-solid fa-envelope-open-text"></i> Waiting for your answer</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px">
        ${invites.map(_svInviteCard).join('')}</div>` : ''}
    ${groups.length ? `<div class="sa-section-title mt-16"><i class="fa-solid fa-people-group"></i> Your groups</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px">
        ${groups.map(card).join('')}</div>`
      : !invites.length ? `<div class="empty-state" style="margin-top:20px;text-align:left;max-width:560px">
          <p style="font-weight:700">You are not in a group yet.</p>
          <p style="font-size:0.86rem;color:var(--text-muted);line-height:1.6">
            Start one for your savings club or investment group: you set how many signatories must
            approve before money leaves, invite the members, and everybody sees who has paid. If somebody
            has invited you, the invitation appears here as soon as you are signed in with the email
            address or cell number they used.</p>
          <button class="btn btn--secondary btn--sm" onclick="openCreateSubAccountModal('stokvel')">
            <i class="fa-solid fa-plus"></i> Start a group</button>
        </div>` : ''}
    ${invites.length ? '' : _svWhoAmINote()}
  </div>`;
}

/* WHO THIS SCREEN BELONGS TO.
 *
 * An invitation says "sign in with this email address" and links here. On a
 * phone somebody else has used — which, for a savings club, is most of
 * them — the browser is still signed in as that other person, so the
 * recipient arrives in an account that is not theirs, finds no invitation,
 * and reports that the link took them to somebody else's profile. Nothing
 * on the screen said whose profile it was.
 *
 * So it says. The address is the one thing that settles it, and signing out
 * is the one thing that helps, so both are here and nowhere else to look.
 */
function _svWhoAmINote() {
  let who = null;
  try { who = (typeof Auth !== 'undefined' && Auth.getUser && Auth.getUser()) || null; } catch (_) {}
  const email = who && (who.email || who.username);
  if (!email) return '';
  return `<div style="margin-top:18px;padding:12px 14px;border:1px dashed var(--border);border-radius:12px;
               font-size:0.82rem;color:var(--text-muted);line-height:1.6;max-width:560px">
      <i class="fa-solid fa-circle-info"></i>
      Expecting an invitation? It is sent to one address, and appears here only for that address.
      You are signed in as <strong style="color:var(--text-primary)">${_esc(email)}</strong>.
      <button class="btn btn--ghost btn--sm" style="margin-left:6px"
              onclick="Auth.logout('/login.html')">Not you? Sign out</button>
    </div>`;
}

/* ─── Switching into a stokvel ─────────────────────────────────────
   This was a modal. Everything the group had — the pot, the mandate,
   contributions, shares, payouts, invitations, the roster — stacked in one
   scrolling dialog, which is how a stokvel came to read as an accessory to
   a personal account rather than the thing a committee runs its group from.

   It is now a WORKSPACE: a view of its own with its own sections. One view
   rather than seventeen made context-aware — the personal screens are
   untouched, so nothing here can render one account's money under another's
   name, which is the risk that made a whole-portal context switch a bad
   trade in a file this size.

   openStokvelHub keeps its name because the sub-account cards, the deep
   links and every notification already point at it. They all now land in
   the workspace, and there is no second place showing the same group. */
async function openStokvelHub(id, section) {
  if (typeof Modal !== 'undefined') Modal.close('saDetailModal');
  /* A fresh switch always reloads: the member may have been away for days. */
  window.__SVWS = null;
  if (typeof navigate === 'function') {
    navigate('stokvel', document.querySelector('[data-view="stokvel"]'));
  }
  /* OPENED AT A SECTION when the caller names one — a notification about an
     approval opens the approvals, not the Overview with the approval
     somewhere behind a tab. An unknown key is ignored rather than refused:
     landing on the Overview is a worse answer than landing nowhere, and
     only by a little. */
  const at = _svKnownSection(section) ? section : undefined;
  if (at && typeof window !== 'undefined') {
    /* Reveal the tab that holds it, the same way svWorkspaceTab does, so a
       group that has not grown into that tab still shows it on arrival. */
    window.__svRevealed = window.__svRevealed || {};
    window.__svRevealed[_svGroupOf(at)] = true;
  }
  await _svRenderHub(id, at);
}

/* A message to the member, from the group screens. They called
   Utils.toast, which the portal never had — the portal's notices are
   Toast.success / Toast.error (js/api.js) — so every success message in a
   group threw. Inside a try, that turned a vote, an invitation or a saved
   contribution that HAD gone through into a red "Utils.toast is not a
   function" under the form. One function, so it cannot drift again: it
   uses Utils.toast where something provides one (the screen checks stub
   it) and the portal's Toast everywhere else. Never throws. */
function _svToast(message, type) {
  try {
    if (typeof Utils !== 'undefined' && Utils && typeof Utils.toast === 'function') return Utils.toast(message, type);
    const T = typeof Toast !== 'undefined' ? Toast : (typeof window !== 'undefined' ? window.Toast : null);
    if (!T) return;
    const kind = type === 'warn' ? 'warning' : (type || 'info');
    if (typeof T[kind] === 'function') return T[kind](message);
    if (typeof T.show === 'function') return T.show(message, kind);
  } catch (_) { /* a notice that cannot be shown must never undo what happened */ }
}

/* Asking a member to confirm, in the portal's own dialog.
 *
 * THE GROUP SCREENS USED THE BROWSER'S confirm(). Twelve of them, including
 * every one that moves money — paying a contribution, running a payout,
 * settling an exit, closing the group. The rest of the portal has used
 * Confirm.ask since it was written, so at the exact moment a member is
 * asked to part with money the app handed them an operating-system dialog
 * headed with the host name, in the system font, with OK and Cancel. It
 * also blocks the page thread, and on a phone it is the least trustworthy
 * thing on the screen.
 *
 * One function, as _svToast is, and for the same reason: Confirm lives in
 * each bundle's portal.js rather than in core, so core must ask for it
 * rather than assume it. Falls back to confirm() where there is none, so a
 * surface that loads core alone still asks before it acts — a dialog that
 * cannot be drawn must never become a silent yes. */
/* IS THE PERSON STILL ON THE DASHBOARD?
 *
 * Two full-screen things fire on a timer after the portal boots: the
 * ten-step tour, and the first-deposit prompt 2.5 seconds in. Neither
 * asked where the person had got to in those 2.5 seconds — and
 * svcInitDeepLinks runs BEFORE both, so a member who tapped "your group
 * needs your approval" watched their group open and then had a prompt to
 * fund their PERSONAL wallet thrown over it.
 *
 * The one question both should have asked. Unknown or absent view counts
 * as the dashboard, so a surface without these views still behaves as it
 * did. */
/* CHASING THE MEMBER WHO IS BEHIND, the way a treasurer actually does it.
 *
 * The group knows who owes what and shows it in three places, and there was
 * nothing to do about it on any of them. The platform deliberately sends
 * ONE reminder per obligation and no more — see jobs/stokvelContributionCron:
 * a platform that chases somebody daily about R500 is one they mute, and
 * then the message that mattered is muted too. The rest is the treasurer's
 * conversation.
 *
 * So this is not another notification. It is that conversation, opened for
 * them on WhatsApp with the figures already in it, which is where a
 * committee runs its business anyway. The number comes with the arrears for
 * the committee alone; for anybody else there is nothing to render.
 *
 * The text is theirs to change before they send it — nothing is sent by us. */
function _svChaseLink(a, groupName) {
  const digits = String((a && a.phone) || '').replace(/\D/g, '');
  if (!digits) return '';
  /* 082… is a South African number typed the South African way; wa.me wants
     it in full. Anything already carrying a country code is left alone. */
  const wa = digits.length === 10 && digits[0] === '0' ? '27' + digits.slice(1)
           : digits.length === 9 ? '27' + digits
           : digits;
  if (wa.length < 10) return '';
  const msg = `Hi ${a.name || 'there'}, your contribution to ${groupName || 'the group'} `
            + `of ${Utils.rand(a.owed)} is still outstanding`
            + `${a.periods > 1 ? ` (${a.periods} periods)` : ''}. `
            + 'You can pay it in the app.';
  return `<a href="https://wa.me/${encodeURIComponent(wa)}?text=${encodeURIComponent(msg)}"
      target="_blank" rel="noopener" class="btn btn--secondary btn--sm"
      style="font-size:0.72rem;padding:3px 10px;white-space:nowrap"
      aria-label="Remind ${_esc(a.name || 'this member')} on WhatsApp">
      <i class="fa-brands fa-whatsapp"></i> Remind</a>`;
}

function _svcOnDashboard() {
  try {
    const el = document.querySelector('.view.active');
    if (!el || !el.id) return true;
    return el.id === 'view-overview';
  } catch (_) { return true; }
}

async function _svConfirm(message, opts) {
  const o = opts || {};
  try {
    const C = typeof Confirm !== 'undefined' ? Confirm
            : (typeof window !== 'undefined' ? window.Confirm : null);
    if (C && typeof C.ask === 'function') {
      return !!(await C.ask(message, {
        title: o.title || 'Are you sure?',
        confirmLabel: o.confirmLabel || 'Confirm',
        confirmClass: o.confirmClass || 'btn--danger',
        cancelLabel: o.cancelLabel || 'Cancel',
      }));
    }
  } catch (_) { /* fall through to the browser's own */ }
  try { return !!confirm(o.title ? `${o.title}\n\n${message}` : message); }
  catch (_) { return false; }
}

/* ─── The group workspace in isiZulu and Sesotho ──────────────────────
   Many members of a savings club or investment group read isiZulu or
   Sesotho more comfortably than English, and the screens that settle
   who has paid and who approved what should be readable by all of them.

   THESE ARE DRAFTS until a qualified translator has checked them. A
   language reaches clients only when staff list it in Settings →
   group_languages_live; until then it is offered only to a reviewer who
   opens the portal with ?svDraftLang=1, and every screen in it carries a
   banner saying it is a draft. Money words matter here — "signatory",
   "mandate", "maturity" — and a translation that is nearly right about
   who must approve a withdrawal is wrong.

   English stays the source: every call passes its English text, so a
   missing key shows English rather than a blank, and English is what
   every member sees by default. Functions only: portal-core may declare
   no top-level state (check-portal-split). */
function _svLangList() {
  return [['en', 'English'], ['zu', 'isiZulu'], ['st', 'Sesotho']];
}

function _svDict() {
  return {
    zu: {
      'lang.label': 'Ulimi',
      'kind.investment': 'Tshala',
      'kind.exit': 'Ukuphuma',
      'kind.mandate': 'Imithetho',
      'kind.payout': 'Inkokhelo',
      'kind.withdrawal': 'Khipha',
      'status.pending': 'kulindile',
      'status.approved': 'kuvunyiwe',
      'status.rejected': 'kwenqatshiwe',
      'status.used': 'kwenziwe',
      'status.expired': 'kuphelelwe yisikhathi',
      'lang.draft': 'Lokhu ukuhumusha okusalingwayo — kusahlolwa ngumhumushi. Uma kukhona okungacacile, buyela esiNgisini.',
      'tab.overview': 'Isifinyezo',
      'tab.contributions': 'Iminikelo',
      'tab.approvals': 'Izimvume',
      'tab.proposals': 'Iziphakamiso',
      'tab.shares': 'Izabelo',
      'tab.payouts': 'Izinkokhelo',
      'tab.members': 'Amalungu',
      'tab.investments': 'Ukutshala imali',
      'kind.dissolve': 'Ukuvala',
      'tab.transactions': 'Ukuhamba kwemali',
      'tab.statement': 'Isitatimende',
      'tab.documents': 'Amadokhumenti',
      'hdr.pot': 'Isikhwama seqembu',
      'hdr.wallet': 'Esikhwameni semali',
      'hdr.invested': 'Okutshaliwe',
      'hdr.myshare': 'Isabelo sakho',
      'hdr.back': 'I-akhawunti yami',
      'hdr.member': 'Ilungu',
      'hdr.nomoney.ready': 'Ayikho imali esikhwameni okwamanje. Iqembu selilungele umnikelo walo wokuqala.',
      'hdr.nomoney.setup': 'Ayikho imali esikhwameni okwamanje. Qedela izinyathelo ezingezansi bese iqembu liyaqala ukuqoqa.',
      'ap.title': 'Izimvume zabasayinayo',
      'ap.intro': 'Imali yeqembu iyahamba kuphela uma abasayinayo abanele beyivumile — iya e-akhawunti yasebhange noma ekutshalweni kwemali. Akekho ilungu elilodwa elingakwenza lodwa, futhi lonke iqembu liyabona ukuthi ubani uvume ini.',
      'ap.mustapprove': 'abasayinayo kumele bavume',
      'ap.nomandate': 'Ayikabi khona imithetho yokusayina',
      'ap.locked': 'Imali ikhiyiwe kuze kube ngu',
      'ap.nolock': 'Alukho usuku lokukhiya olubekiwe',
      'ap.none': 'Akukho okulindele imvume.',
      'ap.recent': 'Okwakamuva',
      'btn.withdraw': 'Cela ukukhipha imali',
      'btn.invest': 'Cela ukutshala imali',
      'btn.mandate': 'Shintsha imithetho yokusayina noma usuku lokukhiya',
      'btn.dissolve': 'Vala iqembu',
      'btn.approve': 'Vuma',
      'btn.reject': 'Yenqaba',
      'pr.title': 'Iziphakamiso',
      'pr.intro': 'Buza lonke iqembu umbuzo, bese wonke amalungu evota. Isiphakamiso siyaphumelela uma amalungu angaphezu kwesigamu ethi yebo, noma uma kunamavoti ayebo amaningi kunawacha lapho ukuvota kuvalwa. Isiphakamiso esiphumelele asiyihambisi imali: ukutshala imali kusadinga ukuthi abasayinayo bakuvume.',
      'pr.none': 'Akukho okuvotelwayo.',
      'pr.new': 'Phakamisa okuthile',
      'pr.decided': 'Okunqunyiwe',
      'pr.put': 'Kudlulisele kubasayinayo',
      'pr.withdraw': 'Hoxisa',
      'pr.carries': 'kuyaphumelela',
      'vote.yes': 'Yebo',
      'vote.no': 'Cha',
      'vote.abstain': 'Angivoti',
      'st.open': 'Ukuvota kuvuliwe',
      'st.carried': 'Siphumelele',
      'st.defeated': 'Sehlulekile',
      'st.withdrawn': 'Sihoxisiwe',
      'inv.none': 'Leli qembu alikatshali lutho okwamanje.',
      'inv.now': 'Okutshaliwe manje',
      'inv.expected': 'Okulindelekile kukho',
      'inv.expected.hint': 'Okuhlosiwe yisikhwama sokutshala, akusona isithembiso',
      'inv.realised': 'Inzuzo etholakele',
      'inv.realised.hint': 'Ibuyiselwe esikhwameni semali seqembu',
      'inv.next': 'Ukuphela okulandelayo',
      'inv.calendar': 'Imali izobuya nini',
      'inv.every': 'Konke ukutshala imali',
      'inv.late': 'ngemuva kosuku lokukhiya',
      'mem.title': 'Amalungu',
      'mem.fine': 'Bhala inhlawulo',
      'mem.templates': 'Izifanekiso zekomidi lakho:',
      'mem.constitution': 'Umthethosisekelo',
      'mem.policy': 'Inqubomgomo yokutshala imali',
      'inv.card': 'Isimemo',
      'inv.card.body': 'Ukujoyina kusho ukuthi iqembu lingabona okufakayo nokukweletayo, nokuthi abasayinayo abaningana kumele bavumelane ngaphambi kokuba imali yalo ihambe. Ujoyina njengelungu elijwayelekile.',
      'inv.rules': 'Imithetho yeqembu',
      'inv.sigask': 'Uzocelwa ukuqinisekisa lokhu wena uqobo uma usujoyinile — ukwamukela isimemo akukwenzi umsayini.',
      'fm.none.t': 'Leli qembu alinayo imithetho yokusayina',
      'fm.none.b': 'Kuze kube nayo, imali yeqembu ayikwazi ukuhamba. Beka ukuthi bangaki abasayinayo okumele bavume, ukuthi imali yehlukaniswa kanjani, nokuthi ikhiyiwe kuze kube nini. Wonke umuntu omenywayo kusukela manje uboniswa le mithetho ngaphambi kokujoyina.',
      'fm.set': 'Beka imithetho yokusayina',
      'fm.none.who': 'Usihlalo, unobhala noma umgcinimafa uyibeka.',
      'fm.open.t': 'Imithetho yokusayina ibekwe, kodwa ayikasebenzi',
      'fm.open.b': 'Izosebenza uma abasayinayo abanele sebeqinisekisile ukumiswa kwabo — akekho ongenziwa umsayini ngomunye umuntu.',
      'fm.open.c': 'baqinisekisile',
      'fm.open.more': 'abasele',
      'fm.open.asked': 'ilungu/amalungu aceliwe kodwa angakaqinisekisi.',
      'fm.confirm': 'Ngiyaqinisekisa ukuthi ngizoba umsayini',
      'inv.accept': 'Yamukela',
      'inv.decline': 'Yenqaba',
    },
    st: {
      'lang.label': 'Puo',
      'kind.investment': 'Tsetela',
      'kind.exit': 'Ho tswa',
      'kind.mandate': 'Melao',
      'kind.payout': 'Tefo',
      'kind.withdrawal': 'Ntsha',
      'status.pending': 'e emetse',
      'status.approved': 'e dumelletswe',
      'status.rejected': 'e hannwe',
      'status.used': 'e entswe',
      'status.expired': 'nako e fedile',
      'lang.draft': 'Ena ke phetolelo ya teko — e ntse e hlahlojwa ke mofetoledi. Haeba ho na le se sa hlakang, kgutlela Sekgoweng.',
      'tab.overview': 'Kakaretso',
      'tab.contributions': 'Menehelo',
      'tab.approvals': 'Ditumello',
      'tab.proposals': 'Ditlhahiso',
      'tab.shares': 'Dikarolo',
      'tab.payouts': 'Ditefo',
      'tab.members': 'Ditho',
      'tab.investments': 'Matsete',
      'kind.dissolve': 'Ho kwala',
      'tab.transactions': 'Motsamao wa tjhelete',
      'tab.statement': 'Setatemente',
      'tab.documents': 'Ditokomane',
      'hdr.pot': 'Sekgwama sa sehlopha',
      'hdr.wallet': 'Ka sepacheng',
      'hdr.invested': 'Se tsetetsweng',
      'hdr.myshare': 'Karolo ya hao',
      'hdr.back': 'Akhaonto ya ka',
      'hdr.member': 'Setho',
      'hdr.nomoney.ready': 'Ha ho chelete ka sekgwameng hajoale. Sehlopha se se loketse monehelo wa sona wa pele.',
      'hdr.nomoney.setup': 'Ha ho chelete ka sekgwameng hajoale. Qeta mehato e ka tlase mme sehlopha se ka qala ho bokella.',
      'ap.title': 'Ditumello tsa basaeni',
      'ap.intro': 'Tjhelete ya sehlopha e tsamaya feela ha basaeni ba lekaneng ba e dumeletse — e ya akhaontong ya banka kapa letseteng. Ha ho setho se le seng se ka e etsa se le seng, mme sehlopha kaofela se bona hore na ke mang ya dumetseng eng.',
      'ap.mustapprove': 'basaeni ba tlameha ho dumela',
      'ap.nomandate': 'Ha ho so be le melao ya ho saena',
      'ap.locked': 'Tjhelete e notletswe ho fihlela',
      'ap.nolock': 'Ha ho letsatsi la ho notlela le behilweng',
      'ap.none': 'Ha ho letho le emetseng tumello.',
      'ap.recent': 'Tsa morao tjena',
      'btn.withdraw': 'Kopa ho ntsha tjhelete',
      'btn.invest': 'Kopa ho tsetela',
      'btn.mandate': 'Fetola melao ya ho saena kapa letsatsi la ho notlela',
      'btn.dissolve': 'Koala sehlopha',
      'btn.approve': 'Dumela',
      'btn.reject': 'Hana',
      'pr.title': 'Ditlhahiso',
      'pr.intro': 'Botsa sehlopha kaofela potso, mme setho se seng le se seng se a vouta. Tlhahiso e a atleha ha ditho tse fetang halofo di re e, kapa ha divoutu tsa e di feta tsa tjhe ha ho vouta ho kwalwa. Tlhahiso e atlehileng ha e tsamaise tjhelete: letsete le ntse le hloka hore basaeni ba le dumele.',
      'pr.none': 'Ha ho letho le voutelwang.',
      'pr.new': 'Hlahisa ntho e itseng',
      'pr.decided': 'Tse nketsweng qeto',
      'pr.put': 'E fetisetse ho basaeni',
      'pr.withdraw': 'Hula',
      'pr.carries': 'e a atleha',
      'vote.yes': 'E',
      'vote.no': 'Tjhe',
      'vote.abstain': 'Ha ke voute',
      'st.open': 'Ho vouta ho butswe',
      'st.carried': 'E atlehile',
      'st.defeated': 'E hlotswe',
      'st.withdrawn': 'E hutswe',
      'inv.none': 'Sehlopha sena ha se so tsetele letho.',
      'inv.now': 'Se tsetetsweng hona jwale',
      'inv.expected': 'Se lebelletsweng ho sona',
      'inv.expected.hint': 'Sepheo sa letlole la matsete, eseng tshepiso',
      'inv.realised': 'Phaello e fumanweng',
      'inv.realised.hint': 'E kgutlisetswa sepacheng sa sehlopha',
      'inv.next': 'Ho fela ho latelang ha nako',
      'inv.calendar': 'Tjhelete e tla kgutla neng',
      'inv.every': 'Matsete ohle',
      'inv.late': 'kamora letsatsi la ho notlela',
      'mem.title': 'Ditho',
      'mem.fine': 'Ngola faene',
      'mem.templates': 'Ditempleite tsa komiti ya hao:',
      'mem.constitution': 'Molaotheo',
      'mem.policy': 'Leano la matsete',
      'inv.card': 'Memo',
      'inv.card.body': 'Ho kena ho bolela hore sehlopha se ka bona seo o se kenyang le seo o se kolotang, le hore basaeni ba mmalwa ba tlameha ho dumellana pele tjhelete ya sona e tsamaya. O kena jwalo ka setho se tlwaelehileng.',
      'inv.rules': 'Melao ya sehlopha',
      'inv.sigask': 'O tla kopuwa ho netefatsa sena ka bowena ha o se o kene — ho amohela memo ha ho o etse mosaeni.',
      'fm.none.t': 'Sehlopha sena ha se na melao ya ho saena',
      'fm.none.b': 'Ho fihlela se e na le yona, tjhelete ya sehlopha e ke ke ya tsamaya. Beha hore basaeni ba bakae ba tlameha ho dumela, hore tjhelete e arolwa jwang, le hore e notletswe ho fihlela neng. Mang kapa mang ya memuwang ho tloha jwale o bontshwa melao ena pele a kena.',
      'fm.set': 'Beha melao ya ho saena',
      'fm.none.who': 'Modulasetulo, mongodi kapa ramatlotlo o e beha.',
      'fm.open.t': 'Melao ya ho saena e behilwe, empa ha e so sebetse',
      'fm.open.b': 'E tla sebetsa ha basaeni ba lekaneng ba netefalitse ho khethwa ha bona — ha ho motho ya ka etswang mosaeni ke motho e mong.',
      'fm.open.c': 'ba netefalitse',
      'fm.open.more': 'ba setseng',
      'fm.open.asked': 'setho/ditho ba kopuwe empa ha ba so netefatse.',
      'fm.confirm': 'Ke netefatsa hore ke tla ba mosaeni',
      'inv.accept': 'Amohela',
      'inv.decline': 'Hana',
    },
  };
}

/* Which languages have been signed off, read once per page load from the
   public release flags and kept on window (made on first use, like the
   workspace cache). Fails closed: if the flags cannot be read, only English
   is offered. */
async function _svLoadReleased() {
  if (window.__SVREL) return window.__SVREL;
  let live = [], templates = false;
  try {
    const r = await API._fetch('GET', 'legal/group-resources');
    live = (r && Array.isArray(r.languages_live)) ? r.languages_live : [];
    templates = !!(r && r.templates_live === true);
  } catch (_) { live = []; templates = false; }
  window.__SVREL = { live, templates };
  return window.__SVREL;
}

/* A reviewer sees the drafts: ?svDraftLang=1 once, remembered for the tab. */
function _svDraftPreview() {
  try {
    if (/[?&]svDraftLang=1\b/.test(location.search)) sessionStorage.setItem('svc_draft_lang', '1');
    return sessionStorage.getItem('svc_draft_lang') === '1';
  } catch (_) { return false; }
}

function _svOfferedLangs() {
  const live = ((window.__SVREL || {}).live) || [];
  const preview = _svDraftPreview();
  return _svLangList().filter(([code]) => code === 'en' || live.includes(code) || preview);
}

function _svLang() {
  let want = 'en';
  try { want = localStorage.getItem('svc_group_lang') || 'en'; } catch (_) {}
  return _svOfferedLangs().some(([code]) => code === want) ? want : 'en';
}

/* The text for a key in the member's language, or the English given. */
function _svT(key, en) {
  const lang = _svLang();
  if (lang === 'en') return en;
  const d = _svDict()[lang] || {};
  return Object.prototype.hasOwnProperty.call(d, key) ? d[key] : en;
}

function svSetGroupLang(code, groupId) {
  try { localStorage.setItem('svc_group_lang', code); } catch (_) {}
  if (groupId) _svRenderHub(groupId, null, { cached: true });
}

/* The picker, and the draft banner when the language on screen has not been
   signed off. Hidden entirely while English is the only language offered. */
function _svLangBar(groupId) {
  const offered = _svOfferedLangs();
  if (offered.length < 2) return '';
  const lang = _svLang();
  const live = ((window.__SVREL || {}).live) || [];
  const draft = lang !== 'en' && !live.includes(lang);
  return `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:10px 0 0">
      <label for="svLangPick" style="font-size:0.74rem;color:var(--text-muted)">
        <i class="fa-solid fa-language"></i> ${_esc(_svT('lang.label', 'Language'))}</label>
      <select id="svLangPick" class="form-input" style="width:auto;padding:4px 8px;font-size:0.8rem"
              onchange="svSetGroupLang(this.value,'${_esc(groupId)}')">
        ${offered.map(([code, name]) => `<option value="${code}"${code === lang ? ' selected' : ''}>${_esc(name)}${
          code !== 'en' && !live.includes(code) ? ' (draft)' : ''}</option>`).join('')}
      </select>
    </div>
    ${draft ? `<div role="note" style="margin-top:8px;padding:8px 10px;border-radius:8px;font-size:0.78rem;
        background:rgba(254,194,79,0.12);border:1px solid #fec24f">
        <i class="fa-solid fa-triangle-exclamation" style="color:#fec24f"></i>
        ${_esc(_svT('lang.draft', 'This translation is a draft and is being checked by a translator.'))}</div>` : ''}`;
}

/* Which section is open. Threaded through the handlers rather than parked
   in a module variable: portal-core is shared by the web portal and the
   app and may declare no top-level state — check-portal-split refuses one. */
/* A function, not a const. portal-core.js is shared by the web portal and
   the app and may declare NO TOP-LEVEL STATE — a const here is a
   redeclaration waiting for the next script that loads beside it, and
   check-portal-split refuses one. */
/* ── Sections, and the five tabs they live under ──────────────────────
   There were ELEVEN tabs, every one of them from the moment a group was
   created. A committee opening its first stokvel met Overview,
   Contributions, Approvals, Proposals, Shares, Payouts, Members,
   Investments, Transactions, Statement and Documents — ten of them empty,
   several about things that did not exist yet — scrolling off the side of a
   phone. That is the screen this group experience was reported as
   confusing on.

   The eleven SECTIONS are unchanged; what changed is that they are now
   grouped under five tabs, and a tab is only in the bar once the group has
   something in it. A new group shows Overview and People. It grows the rest
   as it grows into them.

   Section keys are kept as the unit of navigation, so every existing
   svWorkspaceTab(id, 'approvals') call, every checklist action and every
   deep link still works and still lands on the right thing. */
function _svSections() {
  return {
    overview:      ['Overview',      'fa-gauge-high'],
    contributions: ['Contributions', 'fa-calendar-check'],
    approvals:     ['Approvals',     'fa-user-shield'],
    proposals:     ['Proposals',     'fa-check-to-slot'],
    shares:        ['Shares',        'fa-chart-pie'],
    payouts:       ['Payouts',       'fa-gift'],
    members:       ['Members',       'fa-users'],
    investments:   ['Investments',   'fa-seedling'],
    transactions:  ['Transactions',  'fa-receipt'],
    statement:     ['Statement',     'fa-file-lines'],
    documents:     ['Documents',     'fa-folder-open'],
  };
}

/* Every tab, in order, with the sections it holds. `when` decides whether it
   is in the bar; a tab that is not in the bar is still REACHABLE — see
   svWorkspaceTab — so a checklist action or a notification link can take
   somebody to a section before the group has grown into it. Hidden means
   "not worth a tab yet", never "shut". */
function _svTabGroups() {
  return [
    { key: 'overview',  label: 'Overview',  icon: 'fa-gauge-high',
      sections: ['overview'], when: () => true },
    { key: 'people',    label: 'People',    icon: 'fa-users',
      sections: ['members'], when: () => true },
    { key: 'money',     label: 'Money',     icon: 'fa-sack-dollar',
      sections: ['contributions', 'shares', 'payouts', 'transactions', 'statement'],
      /* Once there is money, or a schedule that will bring some. Before
         that every one of these sections is an empty table. */
      when: c => c.hasMoney || c.hasSchedule },
    /* INVESTMENTS IS ITS OWN TAB, not a section buried in Money. What a
       group can put its savings into is a decision the committee comes to
       the app to make, and it was six scrolls down a tab about what the
       group already has. It is also the only screen that shows what is
       OPEN to them rather than what they hold — so a group with nothing
       invested had the most useful screen in the workspace hidden behind
       an empty one.

       Shown whenever the group could invest or already has: a group with
       no money yet still gets to see what its savings are for. */
    { key: 'investments', label: 'Investments', icon: 'fa-seedling',
      sections: ['investments'],
      when: c => c.hasMoney || c.hasSchedule },
    { key: 'decisions', label: 'Decisions', icon: 'fa-user-shield',
      sections: ['approvals', 'proposals'],
      /* Once there is something to decide, or somebody who can decide it.
         A group with no signatories confirmed has nothing to put here. */
      when: c => c.waiting > 0 || c.proposals > 0 || c.signatories > 0 || c.iAmNominated },
    { key: 'records',   label: 'Records',   icon: 'fa-folder-open',
      sections: ['documents'],
      /* The committee has to get the documents in; everybody else only
         needs this once there is something to look at. */
      when: c => c.committee || c.hasDocuments },
  ];
}

/* Kept because svTabKeys and the deep-link router read it: the flat list of
   section keys, in tab order. */
function _svTabList() {
  const s = _svSections();
  return _svTabGroups().reduce((out, g) =>
    out.concat(g.sections.map(k => [k, s[k][0], s[k][1]])), []);
}

/* IS THIS A SECTION THAT EXISTS? Used by the deep link and by
   openStokvelHub to decide whether a ?tab= is worth honouring.
 *
 * Both of them first asked _svTabList().includes(key) — and that function
 * returns [key, label, icon] TRIPLES, not keys, so the test was false for
 * every section there is and every notification landed on the Overview
 * anyway. The fix looked right in the source and did nothing; it took
 * opening the link in a browser to see it. One predicate now, reading the
 * section map directly, so there is nothing to get wrong twice. */
function _svKnownSection(key) {
  return !!key && Object.prototype.hasOwnProperty.call(_svSections(), key);
}

/* Which tab a section lives under. */
function _svGroupOf(section) {
  const g = _svTabGroups().find(x => x.sections.includes(section));
  return g ? g.key : 'overview';
}

/* The tabs to draw. A tab whose `when` is false is left out UNLESS
   something has already navigated into it this session, which is what keeps
   a revealed tab on screen instead of vanishing under the person who just
   used it. */
function _svVisibleGroups(ctx) {
  const revealed = (typeof window !== 'undefined' && window.__svRevealed) || {};
  return _svTabGroups().filter(g => g.when(ctx) || revealed[g.key]);
}

/* What the visibility rules are read from, in one place so the bar and any
   check agree about what "this group has money" means. */
function _svTabContext(g, parts) {
  const members = (parts.members && parts.members.data) || [];
  const contribs = (parts.contributions && parts.contributions.data) || [];
  const d = (parts.shareData && parts.shareData.data) || null;
  const setup = g.setup || {};
  return {
    hasMoney: Number(d ? d.net_assets : g.wallet_balance) > 0
      || Number(g.total_invested) > 0 || contribs.length > 0,
    hasSchedule: !!setup.schedule,
    /* Live, not pending: an approved authority still has something to do
       about it — somebody has to press the button that carries it out. */
    waiting: ((parts.requests && parts.requests.data) || [])
      .filter(_svAuthorityLive).length,
    proposals: Number(g.open_proposals) || 0,
    signatories: members.filter(m => m.status === 'active' && m.is_signatory).length,
    iAmNominated: !!g.i_am_nominated,
    committee: !!g.i_opened_it
      || ['chairperson', 'secretary', 'treasurer'].includes(g.my_role),
    hasDocuments: !!(setup.verification && setup.verification !== 'pending'),
  };
}

/* Moving between sections reuses what is loaded, so a tab is instant
   instead of seven requests. */
function svWorkspaceTab(id, tab) {
  /* Navigating to a section REVEALS its tab, whether or not the group has
     grown into it yet. A checklist that says "Set the signing rules" and a
     notification that links to an approval must both land somewhere, and a
     tab that vanished under the person who had just been sent to it would
     be worse than the eleven this replaced. Held on window rather than in a
     module variable: portal-core may declare no top-level state and
     check-portal-split refuses one. */
  if (typeof window !== 'undefined') {
    window.__svRevealed = window.__svRevealed || {};
    window.__svRevealed[_svGroupOf(tab)] = true;
  }
  const body = document.getElementById('svWsBody');
  if (body) body.setAttribute('data-tab', tab);
  /* Returned, not fired and forgotten. An onclick ignores it, but anything
     that needs to know the section has actually drawn — a deep link, the
     founder being dropped on step one, a check driving the workspace — can
     await it instead of guessing at a timeout. */
  return _svRenderHub(id, tab, { cached: true });
}

/* The workspace, rendered. One fetch of everything the group has, then the
   open section draws from it — a stokvel's payloads are small and a member
   moving between tabs should not wait for the network each time.

   The two heavier sections (the ledger and the holdings) are fetched only
   when they are opened, because a group with three hundred transactions
   should not make the overview slow. */
/* What the workspace last loaded, so moving between sections does not go
   back to the network seven times for data that has not changed.

   On window rather than a module const: portal-core may declare no
   top-level state and no load-time statements, so the holder is made on
   first use. Keyed by the stokvel's id, so switching groups cannot show
   the previous group's figures for a frame. */
/* Is this group still gathering its FOUNDING signatories?
   Read from the group the hub already loaded, so a screen and the server
   cannot disagree about which phase a group is in. Defaults to false on a
   cache miss: offering to nominate a signatory when we do not know would
   promise something the server then refuses, and the opposite mistake only
   hides a tick box for one render. */
function _svFoundingOpen(id) {
  const c = _svCache(id);
  const st = c && c.group && c.group.data && c.group.data.mandate_state;
  return !!(st && st.founding);
}

function _svCache(id, data) {
  if (!window.__SVWS || window.__SVWS.id !== id) window.__SVWS = { id, data: null };
  if (data) window.__SVWS.data = data;
  return window.__SVWS.data;
}

async function _svRenderHub(id, tab, opts) {
  const body = document.getElementById('svWsBody');
  const open = tab || (body && body.getAttribute('data-tab')) || 'overview';
  if (body && !body.innerHTML) {
    body.innerHTML = `<div style="padding:40px;text-align:center;color:var(--text-muted)">
      <i class="fa-solid fa-circle-notch fa-spin"></i> Loading…</div>`;
  }

  /* ANYTHING THAT CHANGED THE GROUP REFETCHES. Only moving between
     sections reuses: every handler that pays, votes, invites or settles
     calls back without `cached`, so a stale figure cannot survive an
     action. */
  let payload = (opts && opts.cached) ? _svCache(id) : null;
  let group, members, contributions, requests, invitations, shareData, payoutData;
  if (payload) {
    ({ group, members, contributions, requests, invitations, shareData, payoutData } = payload);
  } else {
  try {
    [group, members, contributions, requests, invitations, shareData, payoutData] = await Promise.all([
      API._fetch('GET', `stokvels/${id}`),
      API._fetch('GET', `stokvels/${id}/members`),
      API._fetch('GET', `stokvels/${id}/contributions`),
      API._fetch('GET', `stokvels/${id}/withdrawal-requests`),
      API._fetch('GET', `stokvels/${id}/invites`),
      API._fetch('GET', `stokvels/${id}/shares`),
      API._fetch('GET', `stokvels/${id}/payouts`),
    ]);
  } catch (err) {
    /* A RATE LIMIT IS NOT A BROKEN GROUP. "Could not load this group. Too
       many requests — please try again in 15 minutes." reads, to the
       member it happens to, as being locked out of their own savings: the
       limit is counted per connection, so the one who trips it is often
       not the one who caused it. Said as the temporary, not-your-fault
       thing it is, with the group's name kept off the apology. */
    const busy = err && err.status === 429;
    if (body) body.innerHTML = busy
      ? `<div class="empty-state">
           <p><strong>Too busy to load this just now.</strong></p>
           <p style="font-size:0.84rem;color:var(--text-muted)">Nothing is wrong with your group
              and nothing has been lost. This happens when a lot of requests come from one
              connection at once. Try again in a few minutes.</p>
         </div>`
      : `<div class="empty-state"><p>Could not load this group. ${_esc(err.message || '')}</p></div>`;
    return;
  }
  _svCache(id, { group, members, contributions, requests, invitations, shareData, payoutData });
  }

  const g    = (group && group.data) || {};
  const mine = ((contributions && contributions.data) || []).filter(c => c.is_me && c.status === 'due');
  const meIsSignatory = ((members && members.data) || [])
    .some(m => m.is_me && m.is_signatory);

  await _svLoadReleased();
  const head = document.getElementById('svWsHeader');
  if (head) head.innerHTML = _svWsHeader(g, shareData, id);
  const tabCtx = _svTabContext(g, { members, contributions, requests, shareData });
  const tabs = document.getElementById('svWsTabs');
  if (tabs) tabs.innerHTML = _svWsTabs(id, open, { requests, contributions, tabCtx });
  _svScrollTabIntoView(_svGroupOf(open));

  /* One section or several. A tab holds its sections stacked, each under its
     own heading, because a member on a phone scrolls far more readily than
     they hunt through a row of tabs for the one that has what they want. */
  const section = async key => {
    let out = '';
    switch (key) {
    case 'contributions': out = _svContributions(contributions, mine, id, g)
                              + (await _svCash(id)); break;
    case 'approvals':     out = _svWithdrawals(requests, meIsSignatory, id, {
                              g, canPropose: _svCanProposeMandate(g, meIsSignatory),
                              signatories: ((members && members.data) || [])
                                .filter(m => m.status === 'active' && m.is_signatory).length }); break;
    case 'shares':        out = _svShares(shareData, id); break;
    case 'payouts':       out = _svPayouts(payoutData, id, requests); break;
    case 'members':       out = _svMembers(members, id, !!(invitations && invitations.can_invite),
                              { g, canPropose: _svCanProposeMandate(g, meIsSignatory) })
                               + _svInvitations(invitations, id); break;
    case 'investments':   out = (await _svNoticeFund(id)) + (await _svInvestments(id)); break;
    case 'proposals':     out = await _svProposals(id); break;
    case 'documents':     out = await _svDocuments(id); break;
    case 'transactions':  out = await _svTransactions(id); break;
    case 'statement':     out = _svStatement(g, id); break;
    default:              out = _svOverview(id, { g, shareData, payoutData, contributions,
                                                   requests, members, mine, meIsSignatory })
                              + (await _svNoticeSummary(id));
    }
    return out;
  };

  const grp  = _svTabGroups().find(x => x.key === _svGroupOf(open));
  const keys = grp ? grp.sections : [open];
  const defs = _svSections();
  const parts = [];
  for (const key of keys) {
    const inner = await section(key);
    /* A single-section tab carries no heading: the tab already said what it
       is, and a heading repeating it is noise. Several sections stacked need
       their names, and an anchor each so arriving at a section scrolls to
       it rather than to the top of the tab. */
    /* A SECTION MAY HAVE A BETTER NAME THAN ITS TAB'S. "Approvals" names
       the tab; "Signatory approvals" names the section — and for a member
       reading isiZulu or Sesotho that heading is the only place the word
       for signatory appears at all, because the sentence under it is in
       English. The section builders used to carry these titles themselves,
       which is what drew them twice; the name moved here with them.

       Written as calls rather than a table of key strings so that the
       translation sweep, which reads the source for _svT('…'), can see
       them: a key it cannot see reads as one nobody uses. */
    const OWN_NAME = {
      approvals: () => _svT('ap.title', 'Signatory approvals'),
      proposals: () => _svT('pr.title', 'Proposals'),
    };
    const title = OWN_NAME[key] ? OWN_NAME[key]() : _svT('tab.' + key, defs[key][0]);
    parts.push(keys.length === 1 ? `<div id="svSec-${key}">${inner}</div>`
      : `<section id="svSec-${key}" style="margin-bottom:26px">
           <div class="sa-section-title"><i class="fa-solid ${defs[key][1]}"></i>
             ${_esc(title)}</div>
           ${inner}
         </section>`);
  }

  if (body) {
    body.innerHTML = _svLangBar(id) + parts.join('');
    body.setAttribute('data-tab', open);
    body.setAttribute('role', 'tabpanel');
    body.setAttribute('aria-labelledby', 'svTab-' + _svGroupOf(open));
    /* Arrived at a section inside a stacked tab: take them to it. */
    if (keys.length > 1 && keys[0] !== open) {
      const at = document.getElementById('svSec-' + open);
      if (at && at.scrollIntoView) {
        try { at.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (_) {}
      }
    }
  }
}

/* The strip above the tabs: whose space this is, what it holds, and the way
   back. The way back matters more than it looks — somebody who switched in
   and cannot see how to leave will not switch in again. */
function _svWsHeader(g, shareRes, id) {
  const meta = (typeof SA_TYPE_META !== 'undefined' && SA_TYPE_META.stokvel) || { bg: '#064e1e', icon: 'fa-people-group' };
  const d = (shareRes && shareRes.data) || null;
  const stat = (label, value, colour) => `<div>
      <div style="font-size:0.7rem;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:.5px">${_esc(label)}</div>
      <div style="font-size:1.3rem;font-weight:800;color:${colour || '#fff'}">${value}</div>
    </div>`;

  return `<div class="sa-detail-banner" style="background:${meta.bg};margin-bottom:0">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
      <div style="display:flex;align-items:center;gap:12px">
        <div class="sa-detail-icon"><i class="fa-solid ${meta.icon}"></i></div>
        <div>
          <div style="font-size:1.15rem;font-weight:800;color:#fff">${_esc(g.name)}</div>
          <div style="font-size:0.78rem;color:rgba(255,255,255,0.75)">
            ${g.my_role ? _esc(String(g.my_role).replace(/^\w/, c => c.toUpperCase())) : _esc(_svT('hdr.member', 'Member'))}
            ${g.stokvel_reg_number ? ' · ' + _esc(g.stokvel_reg_number) : ''}
          </div>
        </div>
      </div>
      <!-- The way out, and it has to be legible. btn--ghost is not defined
           in the portal's stylesheets at all, so this fell back to .btn's
           pale background and rendered white text on near-white INSIDE the
           group's green banner: the one control somebody needs when they
           feel lost was the one they could not see. The background is set
           here rather than left to a class that does not exist. -->
      <button class="btn btn--sm" style="color:#fff;background:rgba(0,0,0,0.22);
              border:1px solid rgba(255,255,255,0.55)"
              onclick="svLeaveWorkspace()">
        <i class="fa-solid fa-arrow-left"></i> ${_esc(_svT('hdr.back', 'My account'))}
      </button>
    </div>
    ${_svHeaderFigures(g, d, stat)}
  </div>`;
}

/* FOUR ZEROS SAY NOTHING. A group created a minute ago has no pot, nothing
   in the wallet, nothing invested and no share, and the banner reported all
   four as R 0,00 — the largest, boldest thing on the screen, saying nothing,
   above a checklist doing the actual work of getting the group going.
 *
 * So until there is money, the banner carries the state instead: what the
 * group is waiting on. Once a cent has moved it is the figures, for good —
 * a banner that keeps changing shape is worse than one that starts plain. */
function _svHeaderFigures(g, d, stat) {
  const pot = Number((d && d.net_assets) != null ? d.net_assets : g.wallet_balance) || 0;
  const invested = Number((d && d.invested) != null ? d.invested : g.total_invested) || 0;
  if (pot <= 0 && invested <= 0) {
    const verified = String(g.kyc_status || '') === 'approved';
    const line = verified
      ? _svT('hdr.nomoney.ready', 'Nothing in the pot yet. The group is ready for its first contribution.')
      : _svT('hdr.nomoney.setup', 'Nothing in the pot yet. Finish the steps below and the group can start collecting.');
    return `<div style="margin-top:16px;font-size:0.88rem;color:rgba(255,255,255,0.92);max-width:520px">
      <i class="fa-solid fa-seedling" style="margin-right:6px"></i>${_esc(line)}
    </div>`;
  }
  return `<div style="display:flex;gap:24px;margin-top:16px;flex-wrap:wrap">
      ${stat(_esc(_svT('hdr.pot', 'The pot')), Utils.rand(pot))}
      ${stat(_esc(_svT('hdr.wallet', 'In the wallet')), Utils.rand(d ? d.wallet : g.wallet_balance))}
      ${stat(_esc(_svT('hdr.invested', 'Invested')), Utils.rand(invested))}
      ${d ? stat(_esc(_svT('hdr.myshare', 'Your share')), Utils.rand(d.my_share)) : ''}
    </div>`;
}

/* The sections, with a count on the two that can be waiting on somebody. */
/* The sections, as REAL TABS.

   They were nine buttons in a row: no roles, no keyboard, and on a phone a
   horizontal scroll that could leave the open section off-screen. Most of
   the people this is built for are on a phone, so that is not a detail.

   Labels stay at every width. An earlier attempt hid them below 760px and
   left a row of nine unnamed icons, which is a guessing game — and the
   badges then floated against nothing. A scrolling row that says what each
   section is beats an icon row that does not, and the open tab is scrolled
   into view so the scroll never hides where you are. */
function _svWsTabs(id, open, counts) {
  const waiting = ((counts.requests && counts.requests.data) || [])
    .filter(_svAuthorityLive).length;
  const owed = ((counts.contributions && counts.contributions.data) || [])
    .filter(c => c.is_me && c.status === 'due').length;
  const badge = n => n ? `<span aria-label="${n} waiting" style="background:${SV_GOLD()};color:#1a1a1a;
      border-radius:999px;font-size:0.64rem;font-weight:800;padding:1px 6px;margin-left:5px">${n}</span>` : '';

  return `<div role="tablist" aria-label="Group sections" id="svWsTablist"
       onkeydown="svTabKeys(event,'${_esc(id)}')"
       style="display:flex;gap:4px;overflow-x:auto;scroll-snap-type:x proximity;
              scroll-padding-inline:2px;
              padding:10px 0;border-bottom:1px solid var(--border);margin-bottom:14px;
              -webkit-overflow-scrolling:touch">
    ${_svVisibleGroups(counts.tabCtx || {}).map(g => {
      /* The open SECTION decides which tab reads as open, so arriving at a
         section directly lights its tab rather than none of them. */
      const isOpen = g.sections.includes(open);
      return `
      <button role="tab" id="svTab-${g.key}" data-tab="${g.key}"
              aria-selected="${isOpen}" tabindex="${isOpen ? 0 : -1}"
              class="btn btn--sm ${isOpen ? 'btn--primary' : 'btn--ghost'}"
              style="white-space:nowrap;flex:0 0 auto;scroll-snap-align:start"
              onclick="svWorkspaceTab('${_esc(id)}','${g.sections[0]}')">
        <i class="fa-solid ${g.icon}"></i> ${_esc(_svT('tab.' + g.key, g.label))}${
          g.sections.includes('approvals') ? badge(waiting) : ''}${
          g.sections.includes('contributions') ? badge(owed) : ''}
      </button>`;
    }).join('')}
  </div>
  <style>
    @media (max-width: 760px) {
      #svWsTablist { gap: 6px; padding: 8px 0; }
      #svWsTablist .btn { padding: 6px 10px; font-size: 0.8rem; }
    }
    /* A PHONE FITS ALL FIVE, or very nearly. At 430px the bar used to run
       past the edge and, because the open tab was scrolled to the CENTRE,
       it came to rest with the first tab sliced down the middle: "Overview"
       read as "view" and "Records" as "Re", which looks like a mislabelled
       tab rather than a bar with more to the side. */
    @media (max-width: 460px) {
      #svWsTablist { gap: 4px; }
      #svWsTablist .btn { padding: 6px 8px; font-size: 0.74rem; }
      #svWsTablist .btn i { margin-right: 3px; }
    }
  </style>`;
}

/* Arrow keys move along the tablist, as a tablist is expected to. */
function svTabKeys(ev, id) {
  /* Read off the tabs actually rendered, not off a list of every section
     there is. The bar now holds TAB keys and shows only the tabs this group
     has grown into, so a static list would walk the arrow keys onto tabs
     that are not on screen. */
  const list = document.getElementById('svWsTablist');
  const keys = list
    ? [...list.querySelectorAll('[role="tab"]')].map(b => b.getAttribute('data-tab'))
    : _svTabGroups().map(g => g.key);
  const here = keys.indexOf(ev.target && ev.target.getAttribute('data-tab'));
  if (here < 0) return;
  let next = null;
  if (ev.key === 'ArrowRight') next = keys[(here + 1) % keys.length];
  if (ev.key === 'ArrowLeft')  next = keys[(here - 1 + keys.length) % keys.length];
  if (ev.key === 'Home')       next = keys[0];
  if (ev.key === 'End')        next = keys[keys.length - 1];
  if (!next) return;
  ev.preventDefault();
  /* `next` is a TAB key; svWorkspaceTab takes a section. Open the tab's
     first section, which is what clicking the tab does too. */
  const grp = _svTabGroups().find(x => x.key === next);
  svWorkspaceTab(id, grp ? grp.sections[0] : next);
  const el = document.getElementById('svTab-' + next);
  if (el) el.focus();
}

/* Keep the open section on screen. A tab bar that scrolls and leaves the
   section you are reading off the edge is worse than one that does not
   scroll at all. */
function _svScrollTabIntoView(open) {
  const el = document.getElementById('svTab-' + open);
  if (!el || !el.scrollIntoView) return;
  /* NEAREST, NOT CENTRE. Centring scrolled the bar even when the open tab
     was already fully on screen, and the tab at the left edge was then cut
     down the middle — a button reading "view" where "Overview" should be.
     `nearest` moves the bar only when the tab is actually out of sight. */
  try { el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }
  catch (_) { el.scrollIntoView(); }
}

function svLeaveWorkspace() {
  const body = document.getElementById('svWsBody');
  if (body) { body.innerHTML = ''; body.removeAttribute('data-tab'); }
  if (typeof navigate === 'function') {
    navigate('subaccounts', document.querySelector('[data-view="subaccounts"]'));
  }
}

/* ─── Overview ─────────────────────────────────────────────────────
   The point of having a workspace at all. Everything the group needs a
   person to know, each tile answering one question and taking you to the
   section that answers it fully:

     what the pot is · what my share of it is · what I owe · what is
     waiting on MY approval · when we are paid out · who is behind

   "Waiting on you" is first among the actionable ones on purpose: a mandate
   is only as fast as the person who has not voted yet. */
/* ─── Forms, instead of prompt() ───────────────────────────────────
   Four flows collected money, dates and reasons through browser prompt()
   boxes: a withdrawal, a payment into the pot, planning a payout, and
   levying a fine. In a modal that was forgivable. In a workspace a
   committee runs its group from, it is the most visibly unfinished thing
   on the screen — a prompt cannot be styled, cannot validate before it
   closes, cannot say what a field is for, and on a phone it covers
   everything the member was reading.

   One shell, so the four read alike and the next one does too. */
function _svFormShell(gid, opts) {
  const body = document.getElementById('svWsBody');
  if (!body) return;
  body.innerHTML = `
    <div style="max-width:520px">
      <div class="sa-section-title"><i class="fa-solid ${opts.icon}"></i> ${_esc(opts.title)}</div>
      ${opts.intro ? `<div style="font-size:0.82rem;color:var(--text-muted);line-height:1.6;margin-bottom:14px">${opts.intro}</div>` : ''}
      ${opts.fields}
      <div id="svFormNote" style="font-size:0.78rem;color:#ef4444;min-height:18px;margin-bottom:8px"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn--primary btn--sm" onclick="${opts.submit}">
          <i class="fa-solid ${opts.submitIcon || 'fa-check'}"></i> ${_esc(opts.submitLabel)}
        </button>
        <button class="btn btn--ghost btn--sm" onclick="_svRenderHub('${_esc(gid)}',null,{cached:true})">Cancel</button>
      </div>
      ${opts.extra || ''}
    </div>`;
  const first = body.querySelector('input, select, textarea');
  if (first) first.focus();
}

/* A labelled field. Validation lands in one place under the form rather
   than in an alert that takes the page away. */
function _svField(id, label, type, hint, attrs) {
  return `<label for="${id}" style="display:block;font-size:0.74rem;text-transform:uppercase;
      letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">${_esc(label)}</label>
    <input id="${id}" class="form-input" type="${type}" style="width:100%;margin-bottom:${hint ? '4' : '12'}px" ${attrs || ''}>
    ${hint ? `<div style="font-size:0.74rem;color:var(--text-muted);margin-bottom:12px">${hint}</div>` : ''}`;
}

function _svFormError(msg) {
  const n = document.getElementById('svFormNote');
  if (n) n.textContent = msg; else _svToast(msg, 'error');
}
function _svVal(id) { const el = document.getElementById(id); return el ? el.value : ''; }

/* The setup steps for a group, each { key, core, done, title, note, action }.
   Pure: reads only what the workspace has already loaded. A group record
   from before mandate_state existed falls back to the quorum and the
   roster, so an older group is judged on the same facts. */
function _svSetupSteps(id, ctx, d) {
  const g       = ctx.g || {};
  const gid     = _esc(id);
  const roster  = ((ctx.members && ctx.members.data) || []).filter(m => m.status === 'active');
  const quorum  = parseInt(g.stokvel_quorum, 10) || 0;
  const sigs    = roster.filter(m => m.is_signatory).length;
  const ms      = g.mandate_state || { has_mandate: !!quorum, quorum: quorum || null,
                                       signatories: sigs, short_by: quorum ? Math.max(0, quorum - sigs) : null };
  const setup   = g.setup || {};
  const pot     = d ? Number(d.net_assets) : Number(g.wallet_balance) || 0;
  const committee = !!g.i_opened_it || ['chairperson', 'secretary', 'treasurer'].includes(g.my_role);
  const btn = (label, onclick, icon) => `<button class="btn btn--secondary btn--sm" onclick="${onclick}">
      ${icon ? `<i class="fa-solid ${icon}"></i> ` : ''}${_esc(label)}</button>`;
  const kyc = String(setup.verification || g.kyc_status || '');
  const sched = setup.schedule || null;
  const tpl = (window.__SVREL || {}).templates;

  return [
    { key: 'rules', core: true, done: !!ms.has_mandate,
      title: 'Set the signing rules',
      note: ms.has_mandate
        ? `${ms.quorum} signatories must approve before money moves.`
        : committee
          ? 'How many signatories must approve before money leaves (two at least), how the pot divides, and any date the money is locked until. Everybody you invite is shown these before they join.'
          : 'The chairperson, secretary or treasurer sets these. Nothing can be paid out until they have.',
      action: committee ? btn('Set the signing rules', `svWorkspaceTab('${gid}','approvals')`, 'fa-pen-nib') : '' },
    { key: 'members', core: true, done: roster.length >= 2,
      title: 'Get the members in',
      note: roster.length >= 2
        ? `${roster.length} members are in.`
        : 'Invite them by email address or cell number. They accept it themselves \u2014 nobody is added to a group that can see their money without agreeing to it. When you invite somebody you want as a signatory, tick the box to ask them.',
      action: committee ? btn('Invite members', `svWorkspaceTab('${gid}','members')`, 'fa-user-plus') : '' },
    { key: 'signatories', core: true, done: !!ms.has_mandate && ms.short_by === 0,
      title: 'Signatories confirm',
      note: !ms.has_mandate
        ? 'Once the rules are set, the people asked to sign confirm it themselves. Nobody is made a signatory by somebody else.'
        : ms.short_by === 0
          ? `${ms.signatories} signatories have confirmed. The rules are in force.`
          : `${ms.signatories} of the ${ms.quorum} signatories needed have confirmed. ${ms.short_by} more must confirm before any money can leave.`,
      action: g.i_am_nominated
        ? btn('Confirm I will sign', `svWorkspaceTab('${gid}','approvals')`, 'fa-signature')
        : (committee && ms.has_mandate ? btn('Ask somebody to sign', `svWorkspaceTab('${gid}','members')`, 'fa-user-plus') : '') },
    /* NOT "monthly". A group can collect every month, every second week or
       every week, and the step that sets it said monthly — in the
       chairperson's checklist and in every member's. The sentence under it
       is the one the server builds, which already says which. */
    { key: 'schedule', core: false, done: !!sched,
      title: 'Set the contribution',
      note: sched
        ? `${_esc(sched.label || `${Utils.rand(sched.amount)} each`)}.`
        : committee
          ? 'What each member pays, how often, and the day it is due. Every member is told when you set it or change it.'
          : 'The chairperson, secretary or treasurer sets this. You will be told what it is.',
      action: committee ? btn('Set the contribution', `raiseStokvelSchedule('${gid}')`, 'fa-calendar-check') : '' },
    { key: 'documents', core: false, done: kyc === 'approved',
      title: 'Upload the group\u2019s documents',
      note: kyc === 'approved'
        ? 'The group is verified.'
        : kyc === 'under_review'
          ? 'We have the documents and are checking them. Withdrawals open once the group is verified.'
          : 'The group\u2019s constitution, proof of its bank account and the signatories\u2019 ID. Money can come in now; withdrawals open once the group is verified.'
            + (tpl ? ' No constitution yet? Start from our <a href="../group-constitution-template.html" target="_blank" rel="noopener">template</a>.' : ''),
      action: (committee || g.i_am_signatory) && kyc !== 'approved'
        ? btn(kyc === 'under_review' ? 'See the documents' : 'Upload the documents', `svWorkspaceTab('${gid}','documents')`, 'fa-upload')
        : '' },
    { key: 'money', core: true, done: pot > 0,
      title: 'First money into the pot',
      note: pot > 0
        ? `The pot holds ${Utils.rand(pot)}.`
        : 'Each member pays their share from their own wallet, and the whole group can see who has and who has not.',
      action: btn('Pay into the pot', `payIntoStokvel('${gid}')`, 'fa-wallet') },
  ];
}

function _svSetupStep(x) {
  return `<div style="display:flex;gap:12px;align-items:flex-start;padding:14px 0;border-bottom:1px solid var(--border)">
      <div style="width:26px;height:26px;border-radius:50%;flex-shrink:0;display:grid;place-items:center;
                  background:${x.done ? '#22c55e' : 'var(--border)'};color:${x.done ? '#fff' : 'var(--text-muted)'};font-size:0.72rem">
        <i class="fa-solid ${x.done ? 'fa-check' : 'fa-ellipsis'}"></i>
      </div>
      <div style="flex:1">
        <div style="font-weight:700;font-size:0.92rem;${x.done ? 'text-decoration:line-through;opacity:.6' : ''}">${_esc(x.title)}</div>
        <div style="font-size:0.8rem;color:var(--text-muted);line-height:1.5">${x.note}</div>
        ${!x.done && x.action ? `<div style="margin-top:8px">${x.action}</div>` : ''}
      </div>
    </div>`;
}

function _svOverview(id, ctx) {
  const d        = (ctx.shareData && ctx.shareData.data) || null;
  const payouts  = (ctx.payoutData && ctx.payoutData.data) || [];
  const planned  = payouts.find(p => p.status === 'planned');
  const reqs     = (ctx.requests && ctx.requests.data) || [];
  const arrears  = (ctx.contributions && ctx.contributions.arrears) || [];
  const owedByMe = ctx.mine.reduce((n, c) =>
    n + (parseFloat(c.amount_due) - parseFloat(c.amount_paid)), 0);

  /* Only what this member can act on. A count of requests they cannot vote
     on is news, not a task. */
  const myVotes = ctx.meIsSignatory
    ? reqs.filter(r => r.status === 'pending'
        && !(r.votes || []).some(v => v.is_me)).length
    : 0;

  /* The tiles carry their own frame. .sa-card is shaped for an account
     card and .sa-grid does not exist at all — the first version of this
     leaned on both and rendered as one unstyled column. */
  const tile = (icon, label, value, note, tab, colour) => `
    <div onclick="svWorkspaceTab('${_esc(id)}','${tab}')"
         style="cursor:pointer;border:1px solid var(--border);border-left:3px solid ${colour || '#22c55e'};
                border-radius:12px;padding:14px 16px;background:var(--card-bg,transparent);
                transition:transform .12s ease"
         onmouseover="this.style.transform='translateY(-1px)'"
         onmouseout="this.style.transform='none'">
      <div style="display:flex;align-items:center;gap:7px;font-size:0.7rem;
                  text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted)">
        <i class="fa-solid ${icon}"></i> ${_esc(label)}
      </div>
      <div style="font-size:1.4rem;font-weight:800;margin:6px 0 3px;color:${colour || 'inherit'}">${value}</div>
      <div style="font-size:0.77rem;color:var(--text-muted);line-height:1.45">${note}</div>
    </div>`;

  /* GETTING A GROUP GOING. The checklist is read off the group's real
     state, step by step, in the order a committee actually works through
     it: the rules, the people, the signatures, the contribution, the
     documents, the first rand. It used to name three of those, send the
     mandate step to WhatsApp after founders could set it themselves, and say
     nothing about the two steps only SV Capital can complete today — so a
     group found out about them when its first withdrawal was refused.

     The four that make a group WORK (rules, members, signatories, money)
     take over the overview until they are done. The two that can lag
     behind (the contribution schedule and the group's documents) then sit
     above the ordinary overview as "still to do" until they are done too. */
  /* ── A GROUP THAT HAS ENDED IS NOT A GROUP STARTING ──────────────
   *
   * The checklist is read off the group's state, and a wound-up group
   * looks exactly like a new one: the pot is zero because the members
   * were paid out, and the roster is empty because every membership
   * ended with the group. So the chairperson who had just closed a
   * two-year-old stokvel was shown "Getting Siyakhula Savings going —
   * step 4 of 6, get the members in", inviting people back into a group
   * that no longer exists.
   *
   * Checked FIRST, before anything is read off the figures, because the
   * figures of a finished group and a new one are the same figures. */
  if (String(ctx.g.status || '') === 'closed') {
    return `<div style="max-width:640px">
      <div class="sa-section-title"><i class="fa-solid fa-box-archive"></i> ${_esc(ctx.g.name)} has been wound up</div>
      <div style="font-size:0.86rem;color:var(--text-muted);line-height:1.6">
        The signatories agreed to close it, the members were paid their shares, and every
        membership ended with the group. Nothing more can be paid in or out.
      </div>
      <div style="font-size:0.84rem;line-height:1.6;margin-top:12px">
        What it did is still here: the contributions, the shares as they stood, every payout,
        and the register of who approved what. Build the statement for any period you need —
        that is the document to keep.
      </div>
      <button class="btn btn--secondary btn--sm" style="margin-top:14px"
              onclick="svWorkspaceTab('${_esc(id)}','statement')">
        <i class="fa-solid fa-file-lines"></i> Build its statement
      </button>
    </div>`;
  }

  const steps = _svSetupSteps(id, ctx, d);
  const core  = steps.filter(x => x.core);
  /* Only a group with no money in yet loses its overview to the checklist.
     One that is already running \u2014 contributions, arrears, requests waiting
     on a vote \u2014 keeps its overview and gets the unfinished steps above it,
     because hiding a pending approval behind a to-do list is worse than
     the to-do list being one scroll further down. */
  const started = steps.some(x => x.key === 'money' && x.done);
  if (!started && core.some(x => !x.done)) {
    /* ── ONE STEP AT A TIME ───────────────────────────────────────────
       This drew all six steps at equal weight under "6 things are left
       before this is a working group" — which is a mountain to open on, and
       gives no answer to the only question a founder has, which is what to
       do FIRST. The steps are sequential in practice: the rules come before
       anybody can be asked to sign, and signing comes before money can
       leave.

       So the next undone step is the screen, with its action in it. What is
       already done collapses to a line of ticks. What comes after is listed
       small, because hiding it entirely would leave somebody unable to see
       how long the road is — and a founder deciding whether to start today
       deserves to know that. */
    const done = steps.filter(x => x.done);
    const left = steps.filter(x => !x.done);
    const now  = left[0];
    const rest = left.slice(1);
    const n    = done.length + 1;

    return `<div style="max-width:640px">
      <div class="sa-section-title"><i class="fa-solid fa-flag-checkered"></i> Getting ${_esc(ctx.g.name)} going</div>

      <div style="display:flex;gap:4px;margin:2px 0 14px">
        ${steps.map(x => `<div title="${_esc(x.title)}" style="height:4px;flex:1;border-radius:999px;
          background:${x.done ? SV_GREEN() : (x === now ? SV_GOLD() : 'var(--border)')}"></div>`).join('')}
      </div>

      ${done.length ? `<div style="font-size:0.76rem;color:var(--text-muted);margin-bottom:12px">
        <i class="fa-solid fa-circle-check" style="color:#22c55e"></i>
        ${done.map(x => _esc(x.title)).join(' · ')}
      </div>` : ''}

      <div style="border:1px solid var(--border);border-radius:14px;padding:16px">
        <div style="font-size:0.7rem;text-transform:uppercase;letter-spacing:.6px;color:${SV_GOLD()};font-weight:800">
          Step ${n} of ${steps.length}</div>
        <div style="font-weight:800;font-size:1.05rem;margin:4px 0 6px">${_esc(now.title)}</div>
        <div style="font-size:0.86rem;color:var(--text-muted);line-height:1.6">${now.note}</div>
        ${now.action ? `<div style="margin-top:12px">${now.action}</div>` : ''}
      </div>

      ${rest.length ? `<div style="margin-top:14px">
        <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:6px">
          Then</div>
        ${rest.map(x => `<div style="font-size:0.82rem;color:var(--text-muted);padding:3px 0">
          <i class="fa-regular fa-circle" style="font-size:0.7rem;margin-right:6px"></i>${_esc(x.title)}</div>`).join('')}
      </div>` : ''}
    </div>`;
  }
  const todo = steps.filter(x => !x.done);

  return `
    ${todo.length ? `<div style="border:1px solid #f59e0b;border-radius:12px;padding:4px 14px 6px;margin-bottom:16px">
      <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:.5px;color:#f59e0b;margin-top:10px">
        <i class="fa-solid fa-list-check"></i> Still to do</div>
      ${todo.map(_svSetupStep).join('')}
    </div>` : ''}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));
                gap:12px;margin-bottom:18px">
      ${myVotes ? tile('fa-user-shield', 'Waiting on you', String(myVotes),
          myVotes === 1 ? 'A request needs your approval.' : 'Requests need your approval.',
          'approvals', SV_GOLD()) : ''}
      ${owedByMe > 0 ? tile('fa-calendar-check', 'You owe', Utils.rand(owedByMe),
          'Pay it from your wallet.', 'contributions', '#f59e0b') : ''}
      ${tile('fa-chart-pie', 'Your share', Utils.rand(d ? d.my_share : 0),
          d && d.basis === 'equal' ? 'The pot divides equally, less what you owe.'
                                   : 'What you have put in, and your part of what the group has earned.',
          'shares')}
      ${tile('fa-sack-dollar', 'The pot', Utils.rand(d ? d.net_assets : 0),
          d ? `${Utils.rand(d.wallet)} in the wallet · ${Utils.rand(d.invested)} invested` : '',
          'shares')}
      ${planned ? tile('fa-gift', 'Next payout', _esc(String(planned.pay_on).slice(0, 10)),
          _esc(planned.label) + (planned.authority_id ? ' — approved' : ' — not yet approved'),
          'payouts', SV_GREEN()) : ''}
      ${tile('fa-users', 'Members', String((ctx.members && (ctx.members.data || []).length) || 0),
          arrears.length ? `${arrears.length} behind on contributions` : 'Everybody is up to date.',
          'members')}
    </div>

    ${arrears.length ? `<div class="sa-section-title"><i class="fa-solid fa-triangle-exclamation"></i> Who is behind</div>
      <table class="data-table" style="font-size:0.82rem;margin-bottom:16px">
      ${/* COLUMNS THAT SAY WHAT THEY HOLD. Three numbers sat here
            unlabelled, and a reader had to infer that the rand figure was
            a debt and the count beside it was periods rather than
            payments.

            TOTAL CONTRIBUTED SITS BESIDE OWING, and it is a real figure
            now — the server aggregates SUM(amount_paid) per member rather
            than the page summing the rows it happens to hold, which are
            capped at 500 and would have under-reported a long-running
            group. The two columns are the point of the section: somebody
            who has paid for two years and missed one month is a different
            conversation from somebody who has never paid, and the arrears
            figure alone does not tell them apart. */''}
      <thead><tr>
        <th>Member</th>
        <th class="text-right">Total contributed</th>
        <th class="text-right">Owing</th>
        <th class="text-right">Periods</th>
        <th></th>
      </tr></thead><tbody>
      ${arrears.slice(0, 6).map(a => `<tr>
        <td>${_esc(a.name)}</td>
        <td class="text-right" style="color:var(--text-muted)">${
          /* Only when the server sent it: an older payload shows a dash
             rather than a confident R 0,00 against somebody who may well
             have paid. */
          a.contributed == null ? '&mdash;' : Utils.rand(a.contributed)}</td>
        <td class="text-right" style="font-weight:700">${Utils.rand(a.owed)}</td>
        <td class="text-right" style="color:var(--text-muted)">${a.periods} period${a.periods === 1 ? '' : 's'}</td>
        <td class="text-right">${_svChaseLink(a, ctx.g && ctx.g.name)}</td>
      </tr>`).join('')}
      </tbody></table>` : ''}

    ${reqs.filter(_svAuthorityLive).length ? `
      <div class="sa-section-title"><i class="fa-solid fa-user-shield"></i> Awaiting approval</div>
      ${reqs.filter(_svAuthorityLive).slice(0, 4).map(r => `
        <div style="display:flex;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid var(--border);font-size:0.85rem">
          <span>${_esc(r.requested_by_name || 'A member')} · ${Utils.rand(r.amount)}</span>
          <strong style="color:${r.satisfied ? '#22c55e' : 'var(--text-muted)'}">${
            /* An approved one is not "2 of 2" news — it is a thing somebody
               still has to carry out, and saying so is the difference
               between a record and a task. */
            _svAuthorityReady(r) ? 'Ready' : `${r.approvals} of ${r.required}`}</strong>
        </div>`).join('')}
      <button class="btn btn--secondary btn--sm" style="margin-top:12px"
              onclick="svWorkspaceTab('${_esc(id)}','approvals')">See all</button>` : ''}`;
}

/* ─── The 30-day notice fund ──────────────────────────────────────
   A pooled fund the group holds beside its wallet: always open to money
   coming in (with the signatories' approval, as any investment), paid back
   to the group's wallet no sooner than the notice period after the group
   asks. Its return is a PROJECTED monthly rate the fund's managers declare
   before each month, earned day by day and added to the fund, replaced by
   the month's ACTUAL return once it is posted. Shown at the
   top of Investments, only once it is offered. */
/* ─── The notice account, in one line, on Overview ────────────────
 *
 * The review asked whether this card belongs on Investments or also on
 * Overview. Both, but not twice: the full card — the rate, the notice
 * period, the minimum and "Ask to move money in" — stays on Investments,
 * and Overview carries a row that only reports.
 *
 * ONE PLACE TO ACT. Two cards each carrying the action is how one of them
 * quietly stops showing the minimum, or shows a stale rate, and a
 * committee acts on whichever they happened to open. The row says what
 * the group has in there and sends them to the card to do anything about
 * it.
 *
 * It appears even at nil, because "you have nothing in this" is the thing
 * a group that has never used it needs to be told; it just says so rather
 * than drawing an empty figure.
 */
async function _svNoticeSummary(id) {
  let res;
  try { res = await API._fetch('GET', `stokvels/${id}/notice`); }
  catch (_) { return ''; }
  const d = res && res.data;
  if (!d || !d.available) return '';
  const gid = _esc(id), f = d.fund || {}, p = d.position || {};
  const inIt = Number(p.value) > 0;
  return `<div class="sa-section-title mt-16"><i class="fa-solid fa-seedling"></i> Investments</div>
    <div onclick="svWorkspaceTab('${gid}','investments')"
         style="cursor:pointer;border:1px solid var(--border);border-left:3px solid ${SV_GREEN()};
                border-radius:12px;padding:12px 14px;display:flex;justify-content:space-between;
                gap:12px;flex-wrap:wrap;align-items:center">
      <div>
        <div style="font-weight:700;font-size:0.88rem">${_esc(f.name || 'Notice account')}</div>
        <div style="font-size:0.74rem;color:var(--text-muted);margin-top:2px">${inIt
          ? `${Utils.rand(p.cost)} put in &middot; open to more, with ${Number(f.notice_days) || 30} days&rsquo; notice to take it out`
          : 'The group has nothing in this yet &mdash; open Investments to ask the signatories'}</div>
      </div>
      <div style="text-align:right;white-space:nowrap">
        <div style="font-size:0.68rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px">Worth now</div>
        <div style="font-size:1.05rem;font-weight:800">${p.value == null ? '&mdash;' : Utils.rand(p.value)}</div>
      </div>
    </div>`;
}

async function _svNoticeFund(id) {
  let res;
  try { res = await API._fetch('GET', `stokvels/${id}/notice`); }
  catch (_) { return ''; }
  const d = res && res.data;
  if (!d || !d.available) return '';
  window.__SVNF = { id, d };
  const gid = _esc(id), f = d.fund, p = d.position || {}, pr = d.projected || {};
  /* 0.015 -> "1.5%", 0 -> "0%", -0.004 -> "-0.4%". Number() drops the
     trailing zeros; trimming them off a string would leave "%" for zero. */
  const pct = r => r == null ? null : `${Number((Number(r) * 100).toFixed(2))}%`;
  const days = Number(f.notice_days) || 30;
  const day = v => _esc(String(v || '').slice(0, 10));
  const waitingOut = (d.orders || []).find(o => o.kind === 'redemption' && o.status === 'pending');
  const recent = (d.orders || []).filter(o => o.status !== 'pending').slice(0, 5);
  return `<div style="border:1px solid var(--border);border-radius:14px;padding:14px 16px;margin:16px 0">
    <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start">
      <div>
        <div style="font-weight:800;font-size:1rem;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span><i class="fa-solid fa-hourglass-half" style="color:${SV_GREEN()}"></i> ${_esc(f.name)}</span>
          ${/* THE MINIMUM, BEFORE THEY ASK. It was only discovered after a
                member tapped "Ask to move money in" and the form refused
                the amount — a committee needs to know what the fund takes
                while they are deciding, not after. min_deposit is tested
                against what reaches the FUND, so the wallet pays it plus
                the 1% fee; the form says that, this says the threshold. */''}
          ${Number(f.min_deposit) > 0 ? `<span style="font-size:0.7rem;font-weight:700;color:var(--text-muted);
            border:1px solid var(--border);border-radius:999px;padding:2px 9px;white-space:nowrap">Minimum: ${
            Utils.rand(f.min_deposit)}</span>` : ''}
        </div>
        <div style="font-size:0.8rem;color:var(--text-muted);max-width:520px;line-height:1.5">
          Always open to money coming in, with the 1% platform fee on top. Taking money out needs ${days} days&rsquo;
          notice, and it comes back to the group&rsquo;s wallet. Capital is at risk and returns are not guaranteed.
          ${/* THE FULL TERMS, ONE TAP AWAY. This panel is a summary, and a
                committee deciding where to put a savings club's money is
                entitled to the whole thing before they decide rather than
                after. The page says the same as this in full: the fee on
                top, the notice, where the money lands, and that the
                monthly rate is a projection. */''}
          <a href="../group-notice-fund.html" target="_blank" rel="noopener">How this fund works</a></div>
      </div>
      <div style="text-align:right">
        <div style="font-size:0.7rem;color:var(--text-muted);text-transform:uppercase">Worth now</div>
        <div style="font-size:1.3rem;font-weight:800">${p.value == null ? '&mdash;' : Utils.rand(p.value)}</div>
        <div style="font-size:0.72rem;color:var(--text-muted)">${Utils.rand(p.cost)} put in${
          p.gain != null && p.cost > 0 ? ` &middot; <span style="color:${p.gain >= 0 ? '#22c55e' : '#ef4444'}">${p.gain >= 0 ? '+' : ''}${Utils.rand(p.gain)}</span>` : ''}</div>
      </div>
    </div>
    <div style="font-size:0.82rem;margin-top:10px;padding:8px 10px;border-radius:10px;background:${SV_WASH()}">
      <i class="fa-solid fa-chart-line" style="color:${SV_GREEN()}"></i>
      ${/* "INDICATIVE RATE", NOT "PROJECTED RETURN". The number is the same
            one the fund's managers declare before each month; the words
            around it were doing more work than they should. "Projected
            return" reads as a forecast of what the group WILL earn.
            "Indicative rate … variable, not guaranteed" says what it
            actually is — the rate in force, which can change and is not
            promised. On a regulated product the stronger disclosure is the
            correct one, and it is what the member sees first. */''}
      Indicative rate: <strong>${pct(pr.this_rate)
        ? `${pct(pr.this_rate)} / month (variable, not guaranteed)`
        : 'not declared for this month yet'}</strong>${
        pct(pr.next_rate) ? ` &middot; ${pct(pr.next_rate)} / month indicated for next month` : ''}
      <span style="color:var(--text-muted)">&mdash; declared before each month starts and earned day by day; it stays in the
        fund and earns too. Once a month ends, what it actually earned replaces the indicative rate.</span>
      ${pr.last_actual != null ? `<div style="margin-top:4px">${_esc(pr.last_month)} actually returned
        <strong style="color:${pr.last_actual >= 0 ? '#22c55e' : '#ef4444'}">${pct(pr.last_actual)}</strong>${
        pr.last_projected != null ? ` <span style="color:var(--text-muted)">(projected ${pct(pr.last_projected)})</span>` : ''}.</div>` : ''}
    </div>
    ${waitingOut ? `<div style="font-size:0.8rem;margin-top:8px;color:#f59e0b"><i class="fa-solid fa-clock"></i>
      ${waitingOut.all_units ? 'Everything' : Utils.rand(waitingOut.amount)} is coming back to the wallet after ${day(waitingOut.payable_at)}, at its value on that day.
      ${d.may_redeem ? `<button class="btn btn--ghost btn--sm" onclick="cancelNoticeRedemption('${gid}','${_esc(waitingOut.id)}')">Cancel</button>` : ''}</div>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
      <button class="btn btn--secondary btn--sm" onclick="raiseNoticeDeposit('${gid}')"><i class="fa-solid fa-plus"></i> Ask to move money in</button>
      ${d.may_redeem && !waitingOut && p.units > 0 ? `<button class="btn btn--ghost btn--sm" onclick="raiseNoticeRedemption('${gid}')">
        <i class="fa-solid fa-arrow-right-from-bracket"></i> Give notice to take money out</button>` : ''}
    </div>
    <!-- The unit count and the unit price used to be shown here. They are
         still how the fund values money — see services/noticeFund — but a
         member reads their holding in rands, and a line of six-decimal units
         beside it invites the question "is that a lot?" with no answer. The
         rand value above is the same fact, said once. -->
    ${recent.length ? `<table class="data-table" style="font-size:0.78rem;margin-top:10px"><tbody>
      ${recent.map(o => `<tr><td>${o.kind === 'subscription' ? 'In' : 'Out'}</td>
        <td>${o.status === 'cancelled' ? 'Cancelled' : `${Utils.rand(o.kind === 'subscription' ? o.amount : o.proceeds)}${
          o.kind === 'subscription' && Number(o.fee) > 0 ? ` <span style="color:var(--text-muted)">+ ${Utils.rand(o.fee)} fee</span>` : ''}`}</td>
        <td class="text-right">${day(o.completed_at)}</td></tr>`).join('')}
    </tbody></table>` : ''}
  </div>`;
}

function raiseNoticeDeposit(groupId) {
  const d = (window.__SVNF && window.__SVNF.id === groupId) ? window.__SVNF.d : null;
  const f = (d && d.fund) || {};
  _svFormShell(groupId, {
    icon: 'fa-hourglass-half',
    title: 'Move money into the notice fund',
    intro: `This moves nothing yet. It asks the signatories to approve this amount going from the group wallet
      into ${_esc(f.name || 'the fund')}. Once approved, any member can move it in, at that day&rsquo;s unit price.
      Taking it out later needs ${_esc(String(f.notice_days || 30))} days&rsquo; notice.`,
    fields: _svField('svNfAmount', 'How much should reach the fund', 'number',
      Number(f.min_deposit) > 0 ? `The fund takes ${Utils.rand(f.min_deposit)} or more at a time.` : '',
      'min="1" step="0.01" inputmode="decimal" oninput="_svNfFeeNote()"')
      + `<div id="svNfFee" style="font-size:0.76rem;color:var(--text-muted);margin:-4px 0 12px"></div>`,
    submit: `submitNoticeDeposit('${_esc(groupId)}')`,
    submitIcon: 'fa-paper-plane',
    submitLabel: 'Ask the signatories',
  });
}

/* What the wallet actually pays, said as it is typed: the amount reaches
   the fund and the 1% platform fee is charged on top, as on the pools. */
function _svNfFeeNote() {
  const el = document.getElementById('svNfFee');
  if (!el) return;
  const a = parseFloat(_svVal('svNfAmount')) || 0;
  el.innerHTML = a > 0 ? `${Utils.rand(a)} reaches the fund. With the 1% platform fee on top,
    <strong>${Utils.rand(svcWalletSpend(a))}</strong> leaves the group wallet.` : '';
}

async function submitNoticeDeposit(groupId) {
  const amount = parseFloat(_svVal('svNfAmount'));
  if (!(amount > 0)) return _svFormError('Say how much.');
  try {
    await API._fetch('POST', `stokvels/${groupId}/withdrawal-requests`, { kind: 'notice_deposit', amount });
    _svToast('Asked. The signatories have been told.', 'success');
  } catch (err) { return _svFormError(err.message || 'Could not ask for that.'); }
  await _svRenderHub(groupId, 'approvals');
}

async function moveIntoNoticeFund(groupId, authorityId) {
  try {
    await API._fetch('POST', `stokvels/${groupId}/notice/subscribe`, { authority_id: authorityId });
    _svToast('Moved into the fund at today\u2019s unit price, with the 1% fee on top.', 'success');
  } catch (err) { _svToast(err.message || 'Could not move it into the fund.', 'error'); return; }
  await _svRenderHub(groupId, 'investments');
}

function raiseNoticeRedemption(groupId) {
  const d = (window.__SVNF && window.__SVNF.id === groupId) ? window.__SVNF.d : null;
  const f = (d && d.fund) || {}, p = (d && d.position) || {};
  const days = Number(f.notice_days) || 30;
  const when = new Date(Date.now() + days * 86400000 + 2 * 3600 * 1000).toISOString().slice(0, 10);
  _svFormShell(groupId, {
    icon: 'fa-arrow-right-from-bracket',
    title: 'Give notice to take money out',
    intro: `The money comes back to the group&rsquo;s wallet after ${days} days &mdash; on or after <strong>${when}</strong> &mdash;
      at the unit price on that day, which may be more or less than today&rsquo;s. From the wallet it can only leave the
      group with the signatories&rsquo; approval, as always. If you need it for a payout, give notice at least ${days} days before.`,
    fields: _svField('svNfOut', `How much (worth about ${p.value == null ? '—' : Utils.rand(p.value)} now)`, 'number', '',
      'min="1" step="0.01" inputmode="decimal"')
      + `<label style="display:flex;gap:8px;align-items:center;font-size:0.84rem;margin-bottom:12px">
          <input type="checkbox" id="svNfAll" onchange="document.getElementById('svNfOut').disabled=this.checked"> Everything the group holds</label>`,
    submit: `submitNoticeRedemption('${_esc(groupId)}')`,
    submitIcon: 'fa-check',
    submitLabel: 'Give notice',
  });
}

async function submitNoticeRedemption(groupId) {
  const all = !!(document.getElementById('svNfAll') || {}).checked;
  const amount = parseFloat(_svVal('svNfOut'));
  if (!all && !(amount > 0)) return _svFormError('Say how much, or tick everything.');
  try {
    const r = await API._fetch('POST', `stokvels/${groupId}/notice/redeem`, all ? { all: true } : { amount });
    _svToast(`Notice given. It comes back to the wallet after ${String(r.data.payable_at).slice(0, 10)}.`, 'success');
  } catch (err) { return _svFormError(err.message || 'Could not give notice.'); }
  await _svRenderHub(groupId, 'investments');
}

async function cancelNoticeRedemption(groupId, orderId) {
  if (!await _svConfirm('The money stays invested and keeps earning. The group can ask again at any time, and the notice period starts over.',
      { title: 'Cancel this withdrawal from the fund?', confirmLabel: 'Cancel it' })) return;
  try { await API._fetch('POST', `stokvels/${groupId}/notice/redeem/${orderId}/cancel`, {}); _svToast('Cancelled.', 'success'); }
  catch (err) { _svToast(err.message || 'Could not cancel it.', 'error'); }
  await _svRenderHub(groupId, 'investments');
}

/* ─── The group's holdings ─────────────────────────────────────────
   Fetched when opened rather than with everything else: a group with
   years of investments should not make the overview wait. */
async function _svInvestments(id) {
  let res;
  try { res = await API._fetch('GET', `stokvels/${id}/investments`); }
  catch (err) { return `<div class="empty-state"><p>Could not load the investments. ${_esc(err.message || '')}</p></div>`; }
  const rows = (res && res.data) || [];
  const t = (res && res.totals) || {};
  const lock = (res && res.lock_date) || '';
  if (!rows.length) {
    /* A GROUP THAT HAS NOT INVESTED STILL NEEDS THE LIST. This used to be
       the end of the screen: a sentence saying the group had nothing, on a
       tab about investing, with no way to see what investing would even
       mean. What is OPEN to them is the useful half, and it is the half a
       committee opens this tab to find. */
    return `<div class="empty-state"><p>${_esc(_svT('inv.none', 'This group has not invested anything yet.'))}</p>
      <p style="font-size:0.84rem;color:var(--text-muted)">Investing the pot is the group&rsquo;s own
      decision and needs the signatories&rsquo; approval. Capital is at risk.</p></div>
      ${await _svOpenToGroup(id)}`;
  }

  /* Your part of each investment, read off your share of the pot today. An
     indication, not an entitlement: shares move with every contribution,
     and the Shares section is the record. */
  const cached = _svCache(id) || {};
  const sd = (cached.shareData && cached.shareData.data) || {};
  const frac = Number(sd.net_assets) > 0 ? Math.max(0, Number(sd.my_share) || 0) / Number(sd.net_assets) : 0;
  const day = v => String(v || '').slice(0, 10);
  const month = d => {
    const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${names[Number(d.slice(5, 7)) - 1] || ''} ${d.slice(0, 4)}`;
  };

  /* The maturity calendar: active money, grouped by the month it comes
     back. Anything returning after the lock date is marked, because that is
     money the group cannot pay out on the day it locked itself until. */
  const active = rows.filter(r => r.status === 'active' && r.maturity_date)
    .sort((a, b) => day(a.maturity_date).localeCompare(day(b.maturity_date)));
  const groups = [];
  for (const r of active) {
    const m = month(day(r.maturity_date));
    if (!groups.length || groups[groups.length - 1].m !== m) groups.push({ m, rows: [] });
    groups[groups.length - 1].rows.push(r);
  }
  const tile = (label, value, hint) => `<div style="min-width:140px">
      <div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase">${_esc(label)}</div>
      <div style="font-size:1.3rem;font-weight:800">${value}</div>
      ${hint ? `<div style="font-size:0.7rem;color:var(--text-muted)">${hint}</div>` : ''}</div>`;

  return `<div style="display:flex;gap:24px;flex-wrap:wrap;margin-bottom:16px">
      ${tile(_esc(_svT('inv.now', 'Invested now')), Utils.rand(t.active))}
      ${tile(_esc(_svT('inv.expected', 'Expected on that')), Utils.rand(t.expected_active),
             _esc(_svT('inv.expected.hint', 'The pools\u2019 targets, not a promise')))}
      ${tile(_esc(_svT('inv.realised', 'Returns realised')), Utils.rand(t.returns),
             _esc(_svT('inv.realised.hint', 'Paid back into the group wallet')))}
      ${tile(_esc(_svT('inv.next', 'Next maturity')), t.next_maturity ? _esc(day(t.next_maturity)) : '—',
             lock ? `${_esc(_svT('ap.locked', 'Money locked until'))} ${_esc(lock)}` : '')}
    </div>
    ${groups.length ? `<div class="sa-section-title"><i class="fa-solid fa-calendar-days"></i> ${_esc(_svT('inv.calendar', 'When the money comes back'))}</div>
      ${groups.map(gr => `<div style="margin-bottom:10px">
        <div style="font-size:0.74rem;font-weight:700;text-transform:uppercase;letter-spacing:.5px;
                    color:var(--text-muted);margin:8px 0 4px">${_esc(gr.m)}</div>
        ${gr.rows.map(r => {
          const late = lock && day(r.maturity_date) > lock;
          return `<div style="border:1px solid ${late ? '#f59e0b' : 'var(--border)'};border-radius:10px;
                              padding:9px 12px;margin-bottom:6px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div><strong>${_esc(r.pool_name || 'Investment')}</strong>
              <div style="font-size:0.74rem;color:var(--text-muted)">Matures ${_esc(day(r.maturity_date))}
                ${late ? ` &middot; <span style="color:#f59e0b">${_esc(_svT('inv.late', 'after the lock date'))}</span>` : ''}</div></div>
            <div style="text-align:right;font-size:0.82rem">
              <div>${Utils.rand(r.amount)} invested &middot; ${Utils.rand(r.expected_return)} expected</div>
              ${frac > 0 ? `<div style="font-size:0.72rem;color:var(--text-muted)">Your part today:
                ${Utils.rand(Number(r.amount) * frac)}</div>` : ''}
            </div>
          </div>`; }).join('')}
      </div>`).join('')}` : ''}
    <div class="sa-section-title mt-16"><i class="fa-solid fa-seedling"></i> ${_esc(_svT('inv.every', 'Every investment'))}</div>
    <table class="data-table" style="font-size:0.82rem"><thead><tr>
      <th>Pool</th><th class="text-right">Amount</th><th class="text-right">Earned</th><th>Status</th><th>Matures</th>
    </tr></thead><tbody>
    ${rows.map(r => `<tr>
      <td>${_esc(r.pool_name || '—')}</td>
      <td class="text-right"><strong>${Utils.rand(r.amount)}</strong></td>
      <td class="text-right">${Number(r.actual_return) ? Utils.rand(r.actual_return) : '—'}</td>
      <td>${_esc(r.status)}</td>
      <td>${_esc(day(r.maturity_date) || '—')}</td>
    </tr>`).join('')}
    </tbody></table>
    <div style="font-size:0.72rem;color:var(--text-muted);margin-top:8px">
      Expected figures are each pool&rsquo;s target return. Capital is at risk and a target is not a promise.
      &ldquo;Your part&rdquo; is read off your share of the pot today; the Shares section is the record.
    </div>
    ${await _svOpenToGroup(id)}`;
}

/* ─── What the group could put its savings into ────────────────────
 *
 * The Investments tab showed only what the group HOLDS. A committee
 * deciding what to do with the pot — which is the decision they open the
 * app to make — had nowhere to see what was on offer, and a group holding
 * nothing got one sentence saying so. The marketplace exists, but it is
 * the personal one: you reach it by leaving the group.
 *
 * SAME FILTER AS THE REQUEST FORM. raiseStokvelInvestment offers exactly
 * these pools, so a pool listed here is a pool the group can actually ask
 * for; a list that offered something the next screen refused would be
 * worse than no list.
 *
 * NOTHING IS BOUGHT FROM HERE. Every button raises a REQUEST — the
 * signatories approve the amount and the pool, and a member places it
 * afterwards. Saying so on each one, rather than once at the bottom,
 * because the button is what people read.
 */
async function _svOpenToGroup(gid) {
  /* THE SAME CARDS THE MARKETPLACE DRAWS — see _svProductCard. A committee
     deciding where the group's savings go was being shown less than a member
     deciding for themselves: a line of pool names and a rate, with no
     overview, no average achieved, no factsheet. It is more people's money,
     so it should be more information, not less.

     The products are fetched here rather than read off _mktProducts, which
     lives in the bundle and is only filled once somebody has opened the
     marketplace. A member who goes straight to their group has never been
     there. */
  let products = [];
  try { products = (await _getPortalProducts()) || []; } catch (_) { products = []; }
  const pools = (PORTAL.pools || []).filter(p => p.status === 'open' && !_poolPastClose(p));

  /* Fall back to the pools themselves where the products table is empty, as
     the marketplace does, so the tab is never blank when there is something
     to invest in. */
  if (!products.length && pools.length) {
    const seen = new Set();
    products = pools.filter(p => p.product_type && !seen.has(p.product_type) && seen.add(p.product_type))
      .map(p => Object.assign({ product_type: p.product_type, is_active: true, sort_order: 0 },
                              { label: (Utils.productInfo(p.product_type) || {}).label || p.product_type,
                                min_investment: p.min_investment, annual_rate: p.annual_rate }));
  }

  /* Only what the group can actually ask for: a product with no open pool
     is an overview of something they cannot buy, and the request form would
     not offer it either. */
  const shown = products
    .filter(p => p.is_active !== false && !_isCategoryExclusive(p))
    .map(p => ({ p, open: pools.filter(x => x.product_type === p.product_type) }))
    .filter(x => x.open.length)
    .sort((a, b) => (a.p.sort_order || 0) - (b.p.sort_order || 0));

  const head = `<div class="sa-section-title mt-16"><i class="fa-solid fa-store"></i> Open to the group</div>`;
  if (!shown.length) {
    return `${head}<div style="font-size:0.84rem;color:var(--text-muted)">
        Nothing is open to new money at the moment. The 30-day notice account above is always open.
      </div>`;
  }

  /* THE ONLY DIFFERENCE FROM THE PERSONAL CARD. A member invests; a group
     ASKS. Saying so on the button rather than once at the bottom, because
     the button is what people read. */
  const footer = (prod, open) => {
    const cheapest = open.slice().sort((a, b) =>
      (parseFloat(a.min_investment) || 0) - (parseFloat(b.min_investment) || 0))[0];
    return `<div style="display:flex;flex-direction:column;gap:7px">
      <button class="btn btn--primary btn--full"
              onclick="event.stopPropagation();raiseStokvelInvestment('${_esc(gid)}','${_esc(cheapest.id)}')">
        <i class="fa-solid fa-paper-plane"></i> Ask the signatories
      </button>
      <button class="btn btn--ghost btn--sm btn--full"
              onclick="event.stopPropagation();openProductDetail('${_esc(prod.product_type)}')">
        <i class="fa-solid fa-file-lines"></i> Product &amp; factsheets
      </button>
    </div>`;
  };

  return `${head}
    <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:12px;line-height:1.55">
      What the group&rsquo;s savings can go into. Every one of these needs the signatories to approve
      the amount and the pool before a member can place it, and the 1% platform fee is charged on
      top of what reaches the pool. <strong>Capital is at risk</strong> and a target return is not
      a promise.
    </div>
    <div class="market-grid">${shown.map(({ p, open }) =>
      _svProductCard(p, open, { footer })).join('')}</div>`;
}

/* ─── The group's documents ──────────────────────────────────────
   What the group has to send before withdrawals open, where each stands,
   and the form to send one. Members see the list; the committee and the
   signatories get the button. Fetched when the section opens. */
async function _svDocuments(id) {
  let res;
  try { res = await API._fetch('GET', `stokvels/${id}/documents`); }
  catch (err) { return `<div class="empty-state"><p>Could not load the group&rsquo;s documents. ${_esc(err.message || '')}</p></div>`; }
  window.__SVDOCS = { id, res };
  const gid  = _esc(id);
  const reqs = (res && res.requirements) || [];
  const docs = (res && res.data) || [];
  const ver  = String((res && res.verification) || 'pending');
  const chip = st => {
    const m = { approved: ['#22c55e', 'Approved'], pending: ['#f59e0b', 'Being checked'],
                rejected: ['#ef4444', 'Not accepted'], missing: ['var(--text-muted)', 'Not sent'] }[st]
             /* A status the map does not know goes to the screen as it came.
                They are enum-ish today, but "as it came" is how a value from
                the database ends up in innerHTML, and escaping it costs
                nothing. */
             || ['var(--text-muted)', _esc(st)];
    return `<span style="font-size:0.72rem;font-weight:700;border:1px solid ${m[0]};color:${m[0]};border-radius:999px;padding:1px 8px;white-space:nowrap">${m[1]}</span>`;
  };
  const head = ver === 'approved'
    ? `<div style="padding:12px 14px;border-radius:12px;border:1px solid #22c55e;margin-bottom:14px">
         <i class="fa-solid fa-circle-check" style="color:#22c55e"></i> <strong>The group is verified.</strong>
         Withdrawals are open, under the mandate.</div>`
    : `<div style="font-size:0.84rem;color:var(--text-muted);line-height:1.6;margin-bottom:14px">
         Money can come into the group now. <strong>Withdrawals open once these are approved</strong> &mdash; usually
         within 1&ndash;2 working days of the last one arriving. Send a PDF or a clear photo of each, under 5 MB.
       </div>`;
  const line = r => {
    const extra = r.type === 'stokvel_signatory_id'
      ? `<div style="font-size:0.76rem;color:var(--text-muted)">${r.approved} approved, ${r.sent} sent &mdash; ${r.need} needed, one for each signatory.</div>
         ${(r.rejected || []).map(x => `<div style="font-size:0.76rem;color:#ef4444">${_esc(x.name || 'A signatory')}&rsquo;s ID was not accepted${x.notes ? ': ' + _esc(x.notes) : ''}. Send it again.</div>`).join('')}`
      : (r.status === 'rejected' && r.notes ? `<div style="font-size:0.76rem;color:#ef4444">Not accepted: ${_esc(r.notes)}. Send it again.</div>` : '');
    return `<div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;padding:11px 0;border-bottom:1px solid var(--border)">
        <div><div style="font-weight:700;font-size:0.9rem">${_esc(r.label)}</div>${extra}</div>${chip(r.status)}</div>`;
  };
  return `<div style="max-width:680px">
    <div class="sa-section-title mt-16"><i class="fa-solid fa-folder-open"></i> The group&rsquo;s documents</div>
    ${head}
    ${reqs.map(line).join('')}
    ${res && res.may_upload && ver !== 'approved' ? `<div style="margin-top:12px">
      <button class="btn btn--primary btn--sm" onclick="raiseStokvelDocument('${gid}')"><i class="fa-solid fa-upload"></i> Upload a document</button>
      ${(window.__SVREL || {}).templates ? `<a style="font-size:0.8rem;margin-left:10px" href="../group-constitution-template.html" target="_blank" rel="noopener">No constitution yet? Start from our template</a>` : ''}
    </div>` : (ver !== 'approved' ? `<div style="font-size:0.8rem;color:var(--text-muted);margin-top:10px">The chairperson, secretary, treasurer or a signatory sends these.</div>` : '')}
    ${docs.length ? `<div style="font-size:0.74rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;margin:18px 0 6px">Sent</div>
      <table class="data-table" style="font-size:0.8rem"><tbody>
      ${docs.map(d => `<tr>
        <td>${_esc(d.label)}${d.signatory_name ? ' &middot; ' + _esc(d.signatory_name) : ''}<div style="font-size:0.72rem;color:var(--text-muted)">${_esc(d.file_name)} &middot; ${_esc(d.uploaded_by_name || '')} &middot; ${_esc(String(d.submitted_at || '').slice(0, 10))}</div></td>
        <td class="text-right">${chip(d.status)}</td></tr>`).join('')}
      </tbody></table>
      <div style="font-size:0.72rem;color:var(--text-muted);margin-top:6px">Members can see what was sent and where it stands. The files themselves are seen only by SV Capital&rsquo;s compliance team.</div>` : ''}
  </div>`;
}

function raiseStokvelDocument(groupId) {
  const cached = window.__SVDOCS && window.__SVDOCS.id === groupId ? window.__SVDOCS.res : {};
  const people = (cached && cached.signatories) || [];
  _svFormShell(groupId, {
    icon: 'fa-upload',
    title: 'Upload a group document',
    intro: 'A PDF or a clear photo, under 5 MB. It goes to SV Capital&rsquo;s compliance team; the other members see that it was sent, not the file.',
    fields: `<label for="svDocType" style="display:block;font-size:0.74rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">What is it?</label>
      <select id="svDocType" class="form-input" style="width:100%;margin-bottom:12px" onchange="_svDocTypeChange()">
        <option value="stokvel_constitution">The group&rsquo;s constitution or rules</option>
        <option value="stokvel_bank_proof">Proof of the group&rsquo;s bank account</option>
        <option value="stokvel_signatory_id">A signatory&rsquo;s ID document</option>
        <option value="stokvel_resolution">Minutes or resolution appointing the signatories</option>
      </select>
      <div id="svDocWhoWrap" style="display:none">
        <label for="svDocWho" style="display:block;font-size:0.74rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">Whose ID is it?</label>
        <select id="svDocWho" class="form-input" style="width:100%;margin-bottom:12px">
          ${people.length ? people.map(p => `<option value="${_esc(p.investor_id)}">${_esc(p.name)}${p.is_signatory ? '' : ' (asked to sign)'}</option>`).join('')
                          : '<option value="">Nobody is a signatory or has been asked yet</option>'}
        </select>
      </div>
      <label for="svDocFile" style="display:block;font-size:0.74rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">The file</label>
      <input id="svDocFile" type="file" accept="application/pdf,image/jpeg,image/png,image/webp,image/heic" class="form-input" style="width:100%;margin-bottom:12px" />`,
    submit: `submitStokvelDocument('${_esc(groupId)}')`,
    submitIcon: 'fa-upload',
    submitLabel: 'Send it',
  });
}

function _svDocTypeChange() {
  const t = document.getElementById('svDocType');
  const w = document.getElementById('svDocWhoWrap');
  if (t && w) w.style.display = t.value === 'stokvel_signatory_id' ? '' : 'none';
}

async function submitStokvelDocument(groupId) {
  const type = _svVal('svDocType');
  const input = document.getElementById('svDocFile');
  const file = input && input.files && input.files[0];
  if (!file) return _svFormError('Choose the file to send.');
  if (file.size > 5 * 1024 * 1024) return _svFormError('The file must be under 5 MB.');
  const who = type === 'stokvel_signatory_id' ? _svVal('svDocWho') : null;
  if (type === 'stokvel_signatory_id' && !who) return _svFormError('Say whose ID document this is.');
  let data;
  try {
    data = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = e => resolve(e.target.result);
      r.onerror = () => reject(new Error('Could not read the file.'));
      r.readAsDataURL(file);
    });
  } catch (e) { return _svFormError(e.message); }
  try {
    const res = await API._fetch('POST', `stokvels/${groupId}/documents`, {
      doc_type: type, file_name: file.name, file_data: data, signatory_investor_id: who,
    });
    _svToast(res && res.data && res.data.group_status === 'under_review'
      ? 'Sent. That is everything — we will check them and tell the group.'
      : 'Sent. Our compliance team will check it.', 'success');
  } catch (err) {
    return _svFormError(err.message || 'Could not send that document.');
  }
  await _svRenderHub(groupId, 'documents');
}

/* ─── Proposals ────────────────────────────────────────────────
   What the members decide before the signatories authorise. Every active
   member votes; a carried proposal to invest can then be put to the
   signatories, who still approve it to the quorum. Fetched when the section
   opens, like the holdings, so the overview stays quick. */
async function _svProposals(id) {
  let res;
  try { res = await API._fetch('GET', `stokvels/${id}/proposals`); }
  catch (err) { return `<div class="empty-state"><p>Could not load the proposals. ${_esc(err.message || '')}</p></div>`; }
  const rows = (res && res.data) || [];
  const mayWithdrawAny = !!(res && res.may_withdraw_any);
  const gid = _esc(id);
  const label = { open: _svT('st.open', 'Voting open'), carried: _svT('st.carried', 'Carried'),
                  defeated: _svT('st.defeated', 'Defeated'), withdrawn: _svT('st.withdrawn', 'Withdrawn') };
  const colour = { open: 'var(--text-muted)', carried: '#22c55e', defeated: '#ef4444', withdrawn: 'var(--text-muted)' };
  const card = p => {
    const t = p.tally || {};
    const voteBtn = (v, text) => `<button class="btn btn--${p.my_vote === v ? 'primary' : 'ghost'} btn--sm"
        onclick="voteStokvelProposal('${gid}','${_esc(p.id)}','${v}')">${_esc(text)}</button>`;
    return `<div style="border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:start">
        <div>
          <div style="font-weight:800">${_esc(p.title)}</div>
          <div style="font-size:0.74rem;color:var(--text-muted)">${_esc(p.raised_by_name || 'A member')}
            ${p.amount ? ' &middot; ' + Utils.rand(p.amount) : ''}${p.pool_name ? ' into ' + _esc(p.pool_name) : ''}
            &middot; ${p.status === 'open' ? 'closes ' + _esc(String(p.closes_at || '').slice(0, 10)) : _esc(String(p.decided_at || '').slice(0, 10))}</div>
          ${p.details ? `<div style="font-size:0.8rem;margin-top:6px">${_esc(p.details)}</div>` : ''}
        </div>
        <div style="text-align:right;white-space:nowrap">
          <div style="font-size:0.78rem;font-weight:700;color:${colour[p.status] || 'var(--text-muted)'}">${_esc(label[p.status] || p.status)}</div>
          <div style="font-size:0.72rem;color:var(--text-muted)">${t.yes || 0} yes &middot; ${t.no || 0} no &middot; ${t.abstain || 0} abstain</div>
          <div style="font-size:0.7rem;color:var(--text-muted)">${t.needed || 0} / ${t.members || 0} ${_esc(_svT('pr.carries', 'carries it'))}</div>
        </div>
      </div>
      ${p.status === 'open' ? `<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
          ${voteBtn('yes', _svT('vote.yes', 'Yes'))}${voteBtn('no', _svT('vote.no', 'No'))}${voteBtn('abstain', _svT('vote.abstain', 'Abstain'))}
          ${p.i_raised_it || mayWithdrawAny ? `<button class="btn btn--ghost btn--sm" style="margin-left:auto"
            onclick="withdrawStokvelProposal('${gid}','${_esc(p.id)}')">${_esc(_svT('pr.withdraw', 'Withdraw'))}</button>` : ''}
        </div>` : ''}
      ${p.status === 'carried' && p.pool_id && p.amount && !p.request_id ? `<div style="margin-top:10px">
          <button class="btn btn--primary btn--sm" onclick="proposalToSignatories('${gid}','${_esc(p.id)}','${_esc(p.pool_id)}','${_esc(String(p.amount))}')">
            <i class="fa-solid fa-user-shield"></i> ${_esc(_svT('pr.put', 'Put it to the signatories'))}</button></div>` : ''}
      ${p.request_id ? `<div style="font-size:0.74rem;color:var(--text-muted);margin-top:8px">
          Put to the signatories &mdash; see Approvals.</div>` : ''}
    </div>`;
  };
  const open = rows.filter(p => p.status === 'open');
  const past = rows.filter(p => p.status !== 'open').slice(0, 10);
  /* NO HEADING OF ITS OWN. This section is stacked inside a tab that heads
     each of its sections (see _svRenderHub), so a title here drew twice —
     "CONTRIBUTIONS" under "CONTRIBUTIONS". The hub's is the one kept: it
     carries the anchor the deep links and the checklist scroll to, and the
     tab's own translated name. */
  return `<div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px">
      ${_esc(_svT('pr.intro', 'Put a question to the whole group \u2014 \u201cshould we invest R50 000 for 12 months?\u201d \u2014 and every member votes. It carries when more than half the members say yes, or on more yes than no when voting closes. A carried proposal moves no money: an investment still needs the signatories to approve it.'))}
    </div>
    ${open.length ? open.map(card).join('') : `<div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:8px">${_esc(_svT('pr.none', 'Nothing is being voted on.'))}</div>`}
    <button class="btn btn--secondary btn--sm" onclick="raiseStokvelProposal('${gid}')">
      <i class="fa-solid fa-plus"></i> ${_esc(_svT('pr.new', 'Propose something'))}</button>
    ${past.length ? `<div style="font-size:0.74rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;margin:14px 0 6px">${_esc(_svT('pr.decided', 'Decided'))}</div>${past.map(card).join('')}` : ''}`;
}

function raiseStokvelProposal(groupId) {
  const pools = (PORTAL.pools || []).filter(p => p.status === 'open' && !_poolPastClose(p));
  _svFormShell(groupId, {
    icon: 'fa-check-to-slot',
    title: 'Propose something to the group',
    intro: 'Every member gets a vote. If it is an investment, name the pool and amount, so that a carried '
         + 'proposal can be put straight to the signatories.',
    fields: _svField('svPrTitle', 'What should the group decide?', 'text', '', 'maxlength="120"')
      + _svField('svPrDetails', 'More detail (optional)', 'text', '', 'maxlength="1000"')
      + `<label for="svPrPool" style="display:block;font-size:0.74rem;text-transform:uppercase;
          letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">Invest in a pool? (optional)</label>
        <select id="svPrPool" class="form-input" style="width:100%;margin-bottom:12px">
          <option value="">Not an investment</option>
          ${pools.map(p => `<option value="${_esc(p.id)}">${_esc(p.name)} \u2014 ${(parseFloat(p.annual_rate) * 100).toFixed(1)}% over ${_esc(String(p.term_months))} months</option>`).join('')}
        </select>`
      + _svField('svPrAmount', 'How much should reach the pool (if investing)', 'number', '',
                 'min="0" step="0.01" inputmode="decimal"')
      + _svField('svPrDays', 'Voting stays open for (days)', 'number', '1 to 30 days.', 'min="1" max="30" step="1" value="7"'),
    submit: `submitStokvelProposal('${_esc(groupId)}')`,
    submitIcon: 'fa-paper-plane',
    submitLabel: 'Put it to the vote',
  });
}

async function submitStokvelProposal(groupId) {
  const title = _svVal('svPrTitle').trim();
  if (!title) return _svFormError('Say what the group is being asked to decide.');
  const poolId = _svVal('svPrPool');
  const amount = _svVal('svPrAmount') ? parseFloat(_svVal('svPrAmount')) : null;
  if (poolId && !(amount > 0)) return _svFormError('Say how much should reach the pool.');
  try {
    await API._fetch('POST', `stokvels/${groupId}/proposals`, {
      title, details: _svVal('svPrDetails'), pool_id: poolId || null, amount,
      closes_in_days: parseInt(_svVal('svPrDays'), 10) || 7,
    });
    _svToast('Proposal raised. Every member can now vote on it.', 'success');
  } catch (err) {
    return _svFormError(err.message || 'Could not raise that proposal.');
  }
  await _svRenderHub(groupId, 'proposals');
}

async function voteStokvelProposal(groupId, proposalId, vote) {
  try {
    const res = await API._fetch('POST', `stokvels/${groupId}/proposals/${proposalId}/vote`, { vote });
    const st = res && res.data && res.data.status;
    _svToast(st === 'carried' ? 'Vote recorded \u2014 the proposal has carried.'
      : st === 'defeated' ? 'Vote recorded \u2014 the proposal has been defeated.'
      : 'Vote recorded. You can change it while voting is open.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not record that vote.', 'error');
  }
  await _svRenderHub(groupId, 'proposals');
}

async function withdrawStokvelProposal(groupId, proposalId) {
  if (!await _svConfirm('Voting on it will stop and the members who have already voted are told.',
      { title: 'Withdraw this proposal?', confirmLabel: 'Withdraw' })) return;
  try {
    await API._fetch('POST', `stokvels/${groupId}/proposals/${proposalId}/withdraw`, {});
    _svToast('Proposal withdrawn.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not withdraw that proposal.', 'error');
  }
  await _svRenderHub(groupId, 'proposals');
}

/* The members said yes; the signatories still decide whether the money
   moves. This raises that request for exactly what was voted on. */
async function proposalToSignatories(groupId, proposalId, poolId, amount) {
  try {
    const res = await API._fetch('POST', `stokvels/${groupId}/withdrawal-requests`, {
      kind: 'investment', pool_id: poolId, amount: parseFloat(amount), proposal_id: proposalId,
      reason: 'Carried by the group\u2019s vote',
    });
    _svToast(res && res.data && res.data.lock_warning
      ? 'Put to the signatories. Note: ' + res.data.lock_warning
      : 'Put to the signatories. They have been asked to approve it.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not put that to the signatories.', 'error');
    return;
  }
  await _svRenderHub(groupId, 'approvals');
}

/* ─── The group's ledger ───────────────────────────────────────────
   The running balance comes from the server, computed with the ledger's own
   definition of what moves cash — so this screen and the statement cannot
   disagree about a platform fee. */
async function _svTransactions(id) {
  let res;
  try { res = await API._fetch('GET', `stokvels/${id}/transactions`); }
  catch (err) { return `<div class="empty-state"><p>Could not load the transactions. ${_esc(err.message || '')}</p></div>`; }
  const rows = (res && res.data) || [];
  if (!rows.length) return `<div class="empty-state"><p>Nothing has moved on this wallet yet.</p></div>`;
  return `<table class="data-table" style="font-size:0.82rem"><thead><tr>
      <th>Date</th><th>What</th><th class="text-right">Amount</th><th class="text-right">Balance</th>
    </tr></thead><tbody>
    ${rows.map(r => `<tr>
      <td style="white-space:nowrap">${_esc(String(r.at || '').slice(0, 10))}</td>
      <td>${_esc(r.description || r.type)}</td>
      <td class="text-right" style="color:${Number(r.cash_effect) < 0 ? '#ef4444' : '#22c55e'};font-weight:700">
        ${Number(r.cash_effect) < 0 ? '−' : '+'}${Utils.rand(Math.abs(Number(r.cash_effect)))}
      </td>
      <td class="text-right">${Utils.rand(r.running_balance)}</td>
    </tr>`).join('')}
    </tbody></table>`;
}

/* ─── The statement ────────────────────────────────────────────────
   The document an AGM is run from. Built by the same service every other
   statement uses, scoped to this account. */
function _svStatement(g, id) {
  const year = new Date().getFullYear();
  /* NO HEADING OF ITS OWN. This section is stacked inside a tab that heads
     each of its sections (see _svRenderHub), so a title here drew twice —
     "CONTRIBUTIONS" under "CONTRIBUTIONS". The hub's is the one kept: it
     carries the anchor the deep links and the checklist scroll to, and the
     tab's own translated name. */
  return `<div style="max-width:620px">
    <p style="font-size:0.88rem;color:var(--text-muted);line-height:1.6">
      The group&rsquo;s statement for a period: what came in and went out, every
      member&rsquo;s contributions, each member&rsquo;s share at the closing date, and the
      register of who approved the money that moved. This is the document to table at
      an AGM.
    </p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-top:12px">
      <div>
        <label style="display:block;font-size:0.74rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">From</label>
        <input id="svStFrom" class="form-input" type="date" value="${year}-01-01">
      </div>
      <div>
        <label style="display:block;font-size:0.74rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">To</label>
        <input id="svStTo" class="form-input" type="date" value="${year}-12-31">
      </div>
      <button class="btn btn--primary btn--sm" onclick="svOpenStatement('${_esc(id)}')">
        <i class="fa-solid fa-file-arrow-down"></i> Build it
      </button>
    </div>
    <div id="svStOut" style="margin-top:16px"></div>
  </div>`;
}

async function svOpenStatement(id) {
  const from = (document.getElementById('svStFrom') || {}).value;
  const to   = (document.getElementById('svStTo')   || {}).value;
  const out  = document.getElementById('svStOut');
  if (!from || !to) { _svToast('Choose both dates.', 'error'); return; }
  if (out) out.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i> Building…`;
  try {
    const res = await API._fetch('GET', 'statements/account-statement', null,
                                 { from, to, sub_account_id: id });
    const d = (res && res.data) || res || {};
    if (!out) return;
    /* The whole pack, not four lines and a promise. */
    out.innerHTML = _svYearPack(d, from, to);
    return;
  } catch (err) {
    if (out) out.innerHTML = `<div style="color:#ef4444;font-size:0.85rem">${_esc(err.message || 'Could not build it.')}</div>`;
  }
}


/* ─── The year, as a document to table ─────────────────────────────
 *
 * A STOKVEL HAS AN AGM AND THE TREASURER HAS TO ACCOUNT. The platform
 * held every number that meeting needs — what each member paid, what the
 * group spent, what each share came to, which two signatories approved
 * each movement — and the screen printed four summary lines and the
 * sentence "included in the document itself" about a document that did
 * not exist. The numbers were built and thrown away.
 *
 * EVERY SECTION TIES TO THE ONE ABOVE IT, and says so. A member adding up
 * the members' column and finding it comes to the pot is the whole point
 * of handing it out; a pack whose own figures disagree is worse at an AGM
 * than no pack, because somebody will check it in the room.
 *
 * PURE. It takes the statement payload and gives back HTML, so what the
 * meeting reads can be checked without a browser.
 */
function _svYearPack(payload, from, to) {
  /* An answer the screen did not expect must not leave the treasurer
     looking at nothing. A pack with no numbers in it still says which
     group and which period, which is enough to tell somebody what went
     wrong. */
  const d  = payload || {};
  const sv = d.stokvel || {};
  const money = n => Utils.rand(Number(n) || 0);
  const esc = v => _esc(v == null ? '' : v);

  /* Contributions, gathered per member rather than per period: at an AGM
     the question is "what did Nomsa pay this year", not "what did period
     2026-07 collect". */
  const byMember = new Map();
  for (const c of (sv.contributions || [])) {
    const k = c.investor_id;
    if (!byMember.has(k)) byMember.set(k, { name: c.name || k, due: 0, paid: 0, periods: 0 });
    const m = byMember.get(k);
    m.due  += Number(c.due)  || 0;
    m.paid += Number(c.paid) || 0;
    m.periods += 1;
  }
  const contribRows = [...byMember.values()].sort((a, b) => b.paid - a.paid);
  const totDue  = contribRows.reduce((n, r) => n + r.due, 0);
  const totPaid = contribRows.reduce((n, r) => n + r.paid, 0);

  const shares = (sv.shares && sv.shares.members) || [];
  const shareSum = shares.reduce((n, r) => n + (Number(r.share) || 0), 0);
  const netAssets = Number(sv.shares && sv.shares.net_assets) || 0;
  /* Rounding a split across members leaves cents; the tie line says so
     rather than pretending to a precision the split cannot have. */
  const ties = Math.abs(shareSum - netAssets) < 0.05;

  const section = (title, inner) => `<div style="margin-top:22px">
    <div style="font-size:0.74rem;text-transform:uppercase;letter-spacing:.6px;
                color:var(--text-muted);margin-bottom:8px">${esc(title)}</div>${inner}</div>`;
  const line = (label, value, strong) => `<div style="display:flex;justify-content:space-between;
      font-size:0.86rem;padding:5px 0;${strong ? 'border-top:1px solid var(--border);font-weight:700' : ''}">
      <span${strong ? '' : ' style="color:var(--text-muted)"'}>${esc(label)}</span><span>${value}</span></div>`;

  return `<div id="svPack" style="border:1px solid var(--border);border-radius:12px;padding:18px">
    <div style="font-size:1.05rem;font-weight:800">${esc(sv.name || 'The group')}</div>
    <div style="font-size:0.78rem;color:var(--text-muted)">
      ${sv.registration ? esc(sv.registration) + ' &middot; ' : ''}${esc(from)} to ${esc(to)}
    </div>

    ${section('The money', `
      ${line('Opening balance', money(d.opening_balance))}
      ${line('Closing balance', money(d.closing_balance))}
      ${line('Movements in the period', String((d.transactions || []).length))}`)}

    ${section('What each member paid', contribRows.length ? `
      <table class="data-table" style="font-size:0.82rem"><tbody>
        ${contribRows.map(r => `<tr>
          <td>${esc(r.name)}</td>
          <td class="text-right" style="color:var(--text-muted)">${r.periods} period${r.periods === 1 ? '' : 's'}</td>
          <td class="text-right">${money(r.due)}</td>
          <td class="text-right"><strong>${money(r.paid)}</strong></td>
          <td class="text-right" style="color:${r.due - r.paid > 0.005 ? '#ef4444' : 'var(--text-muted)'}">
            ${r.due - r.paid > 0.005 ? money(r.due - r.paid) + ' owing' : 'paid up'}</td>
        </tr>`).join('')}
      </tbody></table>
      ${line('Due in the period', money(totDue))}
      ${line('Paid in the period', money(totPaid), true)}`
      : `<div style="font-size:0.84rem;color:var(--text-muted)">No contributions fell due in this period.</div>`)}

    ${sv.shares ? section('Each member’s share at the closing date', `
      <table class="data-table" style="font-size:0.82rem"><tbody>
        ${shares.map(r => `<tr>
          <td>${esc(r.name)}</td>
          <td class="text-right"><strong>${money(r.share)}</strong></td>
          <td class="text-right" style="color:var(--text-muted);font-size:0.76rem">
            ${Number(r.arrears) > 0.005 ? 'owes ' + money(r.arrears) : ''}</td>
        </tr>`).join('')}
      </tbody></table>
      ${line('The members’ shares add up to', money(shareSum))}
      ${line('and the group holds', money(netAssets), true)}
      <div style="font-size:0.76rem;color:${ties ? 'var(--text-muted)' : '#ef4444'};margin-top:6px">
        ${ties
          ? 'Those two figures are the same, which is what makes the split fair: every rand the group holds belongs to somebody in this list.'
          : 'These two do not agree. Do not table this pack — tell SV Capital.'}
      </div>
      <div style="font-size:0.76rem;color:var(--text-muted);margin-top:4px">
        ${money(sv.shares.wallet)} in the wallet, ${money(sv.shares.invested)} invested${
          Number(sv.shares.owed_to_former_members) > 0
            ? `, less ${money(sv.shares.owed_to_former_members)} still owed to members who have left` : ''}.
      </div>`) : ''}

    ${section('Who approved the money that moved', (sv.approvals || []).length ? `
      <table class="data-table" style="font-size:0.8rem"><tbody>
        ${(sv.approvals || []).map(a => `<tr>
          <td>${esc(a.kind || 'withdrawal')}</td>
          <td class="text-right">${money(a.amount)}</td>
          <td style="font-size:0.76rem;color:var(--text-muted)">
            ${esc((a.votes || []).filter(v => v.decision !== 'reject')
                   .map(v => v.name).filter(Boolean).join(', ') || 'no signatories recorded')}</td>
          <td class="text-right" style="font-size:0.74rem;color:var(--text-muted)">
            ${esc(String(a.at || a.created_at || '').slice(0, 10))}</td>
        </tr>`).join('')}
      </tbody></table>
      <div style="font-size:0.76rem;color:var(--text-muted);margin-top:6px">
        Not that enough people agreed, but which people — that is what a register is for.
      </div>`
      : `<div style="font-size:0.84rem;color:var(--text-muted)">Nothing needed the signatories in this period.</div>`)}

    <div style="font-size:0.72rem;color:var(--text-muted);margin-top:20px;line-height:1.5">
      Prepared by SV Capital from the group&rsquo;s own records on ${esc(new Date().toISOString().slice(0, 10))}.
      Every member of this group can produce the same document.
    </div>
  </div>
  <button class="btn btn--secondary btn--sm" style="margin-top:12px" onclick="_svPrintPack()">
    <i class="fa-solid fa-print"></i> Print it or save it as a PDF
  </button>`;
}

/* The pack on its own page, so printing gives the meeting the document
   rather than the whole portal around it. */
function _svPrintPack() {
  const el = document.getElementById('svPack');
  if (!el) return;
  const w = typeof window !== 'undefined' && window.open ? window.open('', '_blank') : null;
  if (!w) {
    /* No new window — the app, or a blocker. Printing the page is still
       better than nothing, and saying why is better than a dead button. */
    _svToast('Your browser would not open a new window. Use the web portal to print it.', 'info');
    return;
  }
  w.document.write(`<!doctype html><meta charset="utf-8"><title>Group statement</title>
    <style>body{font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;margin:32px;color:#1a1a1a}
      table{width:100%;border-collapse:collapse;margin:4px 0}
      td{padding:4px 6px;border-bottom:1px solid #eee}
      .text-right{text-align:right}</style>${el.innerHTML}`);
  w.document.close();
  w.focus();
  w.print();
}

function _svHeader(g, shareRes) {
  const meta = (typeof SA_TYPE_META !== 'undefined' && SA_TYPE_META.stokvel) || { bg: '#064e1e', icon: 'fa-people-group' };
  return `<div class="sa-detail-banner" style="background:${meta.bg}">
    <div style="display:flex;align-items:center;gap:12px">
      <div class="sa-detail-icon"><i class="fa-solid ${meta.icon}"></i></div>
      <div>
        <div style="font-size:1.1rem;font-weight:800;color:#fff">${_esc(g.name)}</div>
        <div style="font-size:0.78rem;color:rgba(255,255,255,0.75)">
          ${g.my_role ? _esc(String(g.my_role).replace(/^\w/, c => c.toUpperCase())) : 'Member'}
          ${g.stokvel_reg_number ? ' · ' + _esc(g.stokvel_reg_number) : ''}
        </div>
      </div>
    </div>
    <div style="display:flex;gap:24px;margin-top:16px">
      <div><div style="font-size:0.7rem;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:.5px">Group wallet</div><div style="font-size:1.3rem;font-weight:800;color:#fff">${Utils.rand(g.wallet_balance)}</div></div>
      <div><div style="font-size:0.7rem;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:.5px">Invested</div><div style="font-size:1.3rem;font-weight:800;color:#fff">${Utils.rand(g.total_invested)}</div></div>
      ${shareRes && shareRes.data ? `<div><div style="font-size:0.7rem;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:.5px">Your share</div><div style="font-size:1.3rem;font-weight:800">${Utils.rand(shareRes.data.my_share)}</div></div>` : ''}
    </div>
  </div>`;
}

/* ─── Contributions ────────────────────────────────────────────────
   My own outstanding first, because that is the one thing a member can act
   on. Everybody's arrears underneath, because the argument this ends is "I
   paid and you did not" and a private view reproduces it. */
/* A fine reads as a fine. Carried on the same table as a contribution so
   arrears, the chase and oldest-first settlement all work on it unchanged —
   but a member looking at what they owe has to be able to tell "this month's
   R500" from "R50 for missing the meeting", and see what it was for. */
/* Turning automatic collection on or off. Own membership only \u2014 the
   endpoint takes no member id, because a treasurer who could switch this on
   for other people would be arranging debits against other people's cards. */
async function toggleStokvelAutopay(groupId, enabled) {
  try {
    await API._fetch('PUT', `stokvels/${groupId}/autopay`, { enabled });
    _svToast(enabled
      ? 'On. Your contribution will be taken on the day it is due.'
      : 'Off. You will pay each contribution yourself.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not change that setting.', 'error');
  }
  await _svRenderHub(groupId, 'contributions');
}

function _svContributions(res, mine, gid, g) {
  const arrears = (res && res.arrears) || [];
  const rows    = (res && res.data) || [];

  const owed = mine.reduce((n, c) =>
    n + (parseFloat(c.amount_due) - parseFloat(c.amount_paid)), 0);

  const mineBlock = mine.length
    ? `<div style="background:${SV_WASH()};border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:14px">
         <div style="font-size:0.78rem;color:var(--text-muted)">You owe</div>
         <div style="font-size:1.4rem;font-weight:800;margin:2px 0 10px">${Utils.rand(owed)}</div>
         ${mine.map(c => `
           <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:6px 0;border-top:1px solid rgba(255,255,255,0.06)">
             <div>
               <div style="font-size:0.84rem;font-weight:600">
                 ${c.kind === 'fine' ? 'Fine' : _esc(c.period_label)}
                 ${c.kind === 'fine' ? `<span style="font-size:0.66rem;font-weight:700;text-transform:uppercase;
                     letter-spacing:.4px;border:1px solid #f59e0b;color:#f59e0b;border-radius:999px;
                     padding:1px 7px;margin-left:5px">Fine</span>` : ''}
               </div>
               ${c.kind === 'fine' && c.note ? `<div style="font-size:0.74rem;color:var(--text-muted)">${_esc(c.note)}</div>` : ''}
               <div style="font-size:0.72rem;color:${c.overdue ? '#ef4444' : 'var(--text-muted)'}">
                 ${c.overdue ? 'Overdue' : 'Due'} ${_esc(String(c.due_date).slice(0, 10))}
               </div>
             </div>
             <button class="btn btn--primary btn--sm" onclick="payStokvelContribution('${_esc(gid)}','${_esc(c.id)}',${
                 parseFloat(c.amount_due) - parseFloat(c.amount_paid)})">
               Pay ${Utils.rand(parseFloat(c.amount_due) - parseFloat(c.amount_paid))}
             </button>
           </div>`).join('')}
       </div>`
    : `<div style="background:rgba(34,197,94,0.08);border:1px solid rgba(34,197,94,0.25);border-radius:12px;padding:12px;margin-bottom:14px;font-size:0.84rem">
         <i class="fa-solid fa-circle-check" style="color:#22c55e"></i> You are up to date.
       </div>`;

  const arrearsBlock = arrears.length
    ? `<table class="data-table" style="font-size:0.8rem"><thead><tr>
         <th>Member</th><th class="text-right">Owing</th><th class="text-right">Periods</th><th></th>
       </tr></thead><tbody>
       ${arrears.map(a => `<tr>
         <td>${_esc(a.name)}</td>
         <td class="text-right" style="font-weight:700">${Utils.rand(a.owed)}</td>
         <td class="text-right">${a.periods}</td>
         <td class="text-right">${_svChaseLink(a, g && g.name)}</td>
       </tr>`).join('')}
       </tbody></table>`
    : `<div style="font-size:0.82rem;color:var(--text-muted)">Nobody is behind.</div>`;

  /* HAVING IT TAKEN, so nobody has to remember.
     Most of what the arrears table above shows is not somebody refusing to
     pay; it is friction. Offered here, right under what this member owes,
     because that is the moment the offer is worth anything. Hidden when
     there is no card on the account: a toggle whose only outcome is an
     error message is worse than no toggle. */
  const ap = (res && res.autopay) || {};
  const autopayBlock = ap.has_card
    ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;
            flex-wrap:wrap;border:1px solid var(--border);border-radius:12px;
            padding:12px 14px;margin-bottom:14px">
         <div style="min-width:0">
           <div style="font-size:0.86rem;font-weight:700">
             <i class="fa-solid fa-bolt" style="color:${SV_GOLD()};margin-right:6px"></i>Pay automatically
           </div>
           <div style="font-size:0.76rem;color:var(--text-muted);line-height:1.5;margin-top:3px">
             ${ap.enabled
               ? `On. Each contribution is taken on the day it is due \u2014 from your wallet
                  if there is enough in it, otherwise the shortfall goes to your card
                  ending ${_esc(ap.last4 || '\u2022\u2022\u2022\u2022')}.`
               : `Your contribution is taken on the day it is due. We use your wallet
                  first and only charge your card ending ${_esc(ap.last4 || '\u2022\u2022\u2022\u2022')}
                  for what the wallet cannot cover.`}
           </div>
         </div>
         <button class="btn ${ap.enabled ? 'btn--ghost' : 'btn--primary'} btn--sm"
                 onclick="toggleStokvelAutopay('${_esc(gid)}', ${ap.enabled ? 'false' : 'true'})">
           ${ap.enabled ? 'Turn off' : 'Turn on'}
         </button>
       </div>`
    : '';

  /* NO HEADING OF ITS OWN. This section is stacked inside a tab that heads
     each of its sections (see _svRenderHub), so a title here drew twice —
     "CONTRIBUTIONS" under "CONTRIBUTIONS". The hub's is the one kept: it
     carries the anchor the deep links and the checklist scroll to, and the
     tab's own translated name. */
  return `${_svScheduleBlock(g || {}, gid)}
    ${mineBlock}
    ${autopayBlock}
    <div style="font-size:0.74rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px">Who is behind</div>
    ${arrearsBlock}
    ${rows.length ? '' : `<div style="font-size:0.82rem;color:var(--text-muted);margin-top:8px">${
      /* "No contributions have been scheduled yet" sat directly under
         "R 250,00 a month, due on day 1 of the month", because the first
         period has not been opened — that happens on the nightly run. Two
         true sentences that read as a contradiction, on the screen the
         committee lands on straight after setting it up. */
      g && g.setup && g.setup.schedule
        ? _esc(`Nothing is owed yet. The first one opens on ${
            String((g.setup.schedule.from) || '').trim() || 'the day it starts'}.`)
        : 'No contributions have been scheduled yet.'}</div>`}`;
}

/* ─── The contribution schedule ──────────────────────────────────
   What each member pays and the day it is due, at the top of
   Contributions, with the committee's button to set or change it. */
function _svScheduleBlock(g, gid) {
  const sch = (g.setup && g.setup.schedule) || null;
  const committee = !!g.i_opened_it || ['chairperson', 'secretary', 'treasurer'].includes(g.my_role);
  const btn = committee ? `<button class="btn btn--secondary btn--sm" onclick="raiseStokvelSchedule('${_esc(gid)}')">
      <i class="fa-solid fa-calendar-check"></i> ${sch ? 'Change the contribution' : 'Set the contribution'}</button>` : '';
  if (!sch) {
    return `<div style="border:1px dashed var(--border);border-radius:12px;padding:12px 14px;margin-bottom:14px">
      <div style="font-weight:700;margin-bottom:2px">No contribution set yet</div>
      <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:${btn ? '10px' : '0'}">${committee
        ? 'Set what each member pays and the day it is due. Nothing is owed until you do.'
        : 'The chairperson, secretary or treasurer sets it. Nothing is owed until they do.'}</div>
      ${btn}</div>`;
  }
  const starts = String(sch.starts_on || '').slice(0, 10);
  const today = new Date(Date.now() + 2 * 3600 * 1000).toISOString().slice(0, 10);
  return `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;
      border:1px solid var(--border);border-radius:12px;padding:12px 14px;margin-bottom:14px">
    <div>
      <div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px">Each member pays</div>
      <div style="font-size:1.15rem;font-weight:800">${_esc(sch.label
        || `${Utils.rand(sch.amount)} each`)}</div>
      <div style="font-size:0.74rem;color:var(--text-muted)">${starts && starts > today ? `Starts ${_esc(starts)}. ` : ''}${
        sch.set_by_name ? `Set by ${_esc(sch.set_by_name)}.` : ''} Members on a different amount keep theirs.</div>
    </div>${btn}</div>`;
}

/* ─── Setting the contribution ──────────────────────────────────────
   MONTHLY, FORTNIGHTLY OR WEEKLY. A stokvel that collects on payday could
   not be set up here at all: the form asked only for a day of the month and
   the server refused anything but monthly.

   The three cadences do not ask the same question. Monthly wants a day of
   the MONTH; weekly wants a day of the WEEK; fortnightly wants neither,
   because the fortnight is counted from the day it starts and lands on that
   weekday for ever. So all three controls are in the form and the cadence
   decides which one is shown — a form that rebuilt itself would lose what
   had already been typed into it. */
/* A FUNCTION, not a const. portal-core.js may declare no top-level state
   and no load-time executable statements — check-portal-split enforces it,
   and caught this — because the same name declared in two scripts loaded
   into one page is a redeclaration error that takes the whole file down. */
function _svWeekdays() {
  return ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
}

function raiseStokvelSchedule(groupId) {
  const cached = _svCache(groupId) || {};
  const g = (cached.group && cached.group.data) || {};
  const sch = (g.setup && g.setup.schedule) || null;
  const cadence = (sch && sch.cadence) || 'monthly';
  const day = sch && cadence === 'monthly' ? Number(sch.due_day) : 1;
  const wday = sch && cadence === 'weekly' ? Number(sch.due_day) : 5;
  _svFormShell(groupId, {
    icon: 'fa-calendar-check',
    title: sch ? 'Change the contribution' : 'Set the contribution',
    intro: `What each member pays, how often, and the day it is due. Every member is told.
      ${sch ? 'Contributions already raised keep the amount they were raised at; the new amount applies from the period you choose.' : ''}`,
    fields: _svField('svSchAmount', 'Each member pays (R)', 'number', '', `min="1" step="0.01" inputmode="decimal" value="${sch ? _esc(String(sch.amount)) : ''}"`)
      + `<label for="svSchCadence" style="display:block;font-size:0.74rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">How often</label>
        <select id="svSchCadence" class="form-input" style="width:100%;margin-bottom:12px" onchange="_svSchCadenceChanged()">
          <option value="monthly"${cadence === 'monthly' ? ' selected' : ''}>Every month</option>
          <option value="fortnightly"${cadence === 'fortnightly' ? ' selected' : ''}>Every second week</option>
          <option value="weekly"${cadence === 'weekly' ? ' selected' : ''}>Every week</option>
        </select>
        <div id="svSchDayMonthly">`
      + _svField('svSchDay', 'Due on day of the month', 'number', 'A day past the end of a short month settles on its last day.',
                 `min="1" max="31" step="1" inputmode="numeric" value="${_esc(String(day))}" oninput="_svSchStartHint()"`)
      + `</div>
        <div id="svSchDayWeekly" style="display:none">
          <label for="svSchWeekday" style="display:block;font-size:0.74rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">Due every</label>
          <select id="svSchWeekday" class="form-input" style="width:100%;margin-bottom:12px" onchange="_svSchStartHint()">
            ${_svWeekdays().map((n, i) => `<option value="${i + 1}"${wday === i + 1 ? ' selected' : ''}>${n}</option>`).join('')}
          </select>
        </div>
        <div id="svSchDayFortnightly" style="display:none;font-size:0.8rem;color:var(--text-muted);margin-bottom:12px">
          Every second week, counted from the day it starts — so it falls on that
          same day of the week from then on.
        </div>
        <label for="svSchStart" style="display:block;font-size:0.74rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">Starting</label>
        <select id="svSchStart" class="form-input" style="width:100%;margin-bottom:6px"
                onchange="this.dataset.touched = '1'">
          <option value="now">This period</option>
          <option value="next">The next one</option>
        </select>
        <div id="svSchStartNote" style="font-size:0.74rem;color:var(--text-muted);margin-bottom:12px"></div>`,
    submit: `submitStokvelSchedule('${_esc(groupId)}')`,
    submitIcon: 'fa-check',
    submitLabel: sch ? 'Change it' : 'Set it',
  });
  _svSchCadenceChanged();
}

/* Show the control the chosen cadence actually asks for. */
function _svSchCadenceChanged() {
  const c = _svVal('svSchCadence') || 'monthly';
  const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
  show('svSchDayMonthly', c === 'monthly');
  show('svSchDayWeekly', c === 'weekly');
  show('svSchDayFortnightly', c === 'fortnightly');
  const sel = document.getElementById('svSchStart');
  if (sel && sel.options[0]) {
    sel.options[0].textContent = c === 'monthly' ? 'This month'
                               : c === 'weekly' ? 'This week' : 'Straight away';
    sel.options[1].textContent = c === 'monthly' ? 'Next month'
                               : c === 'weekly' ? 'Next week' : 'In two weeks';
  }
  _svSchStartHint();
}

/* Starting in a period whose due day has already gone by raises a
   contribution that is overdue the day it appears. Said, and the default
   avoids it. Fortnightly cannot have the problem: it is counted from the
   day it starts, so the first one falls on that day. */
function _svSchStartHint() {
  const note = document.getElementById('svSchStartNote');
  if (!note) return;
  const sast = new Date(Date.now() + 2 * 3600 * 1000);
  const c = _svVal('svSchCadence') || 'monthly';
  const sel = document.getElementById('svSchStart');
  let passed = false, msg = '';
  if (c === 'monthly') {
    const day = parseInt(_svVal('svSchDay'), 10) || 1;
    passed = Number(sast.toISOString().slice(8, 10)) > day;
    msg = `Day ${day} has already passed this month, so starting this month would make this month’s contribution overdue straight away.`;
  } else if (c === 'weekly') {
    const want = parseInt(_svVal('svSchWeekday'), 10) || 1;
    const today = sast.getUTCDay() || 7;
    passed = today > want;
    msg = `${_svWeekdays()[want - 1]} has already passed this week, so starting this week would make this week’s contribution overdue straight away.`;
  }
  note.textContent = passed ? msg : '';
  /* The default moves with the answer rather than only being warned about,
     which is what it did for monthly and is the reason the warning is
     rarely seen. */
  if (sel && !sel.dataset.touched) sel.value = passed ? 'next' : 'now';
}

async function submitStokvelSchedule(groupId) {
  const amount = parseFloat(_svVal('svSchAmount'));
  const cadence = _svVal('svSchCadence') || 'monthly';
  if (!(amount > 0)) return _svFormError('Say how much each member pays.');
  /* Each cadence validates the question it actually asked. */
  let due_day = null;
  if (cadence === 'monthly') {
    due_day = parseInt(_svVal('svSchDay'), 10);
    if (!(due_day >= 1 && due_day <= 31)) return _svFormError('The due day must be between 1 and 31.');
  } else if (cadence === 'weekly') {
    due_day = parseInt(_svVal('svSchWeekday'), 10);
    if (!(due_day >= 1 && due_day <= 7)) return _svFormError('Choose the day of the week it is due.');
  }
  try {
    const res = await API._fetch('PUT', `stokvels/${groupId}/schedule`,
      { amount, cadence, due_day, start: _svVal('svSchStart') });
    const d = (res && res.data) || {};
    _svToast(`Done: ${d.label || Utils.rand(amount)} from ${d.first_period || 'the period you chose'}. `
             + 'Every member has been told.', 'success');
  } catch (err) {
    return _svFormError(err.message || 'Could not set the contribution.');
  }
  await _svRenderHub(groupId, 'contributions');
}

/* ─── Payouts ──────────────────────────────────────────────────────
   The December payout. Put ABOVE the shares, because a distribution the
   group has decided on is the most important thing on a member's screen
   once it exists, and the line they care about is their own figure rather
   than the group's total. */
function _svPayouts(res, gid, requests) {
  const d = (res && res.data) || [];
  const can = !!(res && res.can_plan);
  const planned = d.find(p => p.status === 'planned');
  const past = d.filter(p => p.status === 'paid').slice(0, 3);
  if (!planned && !past.length && !can) return '';

  const mine = res && res.my_share_now;

  /* WHAT THE SIGNATORIES HAVE DONE ABOUT THIS PAYOUT, read from the
     requests rather than from the payout row. stokvel_payouts.authority_id
     is only written when the payout RUNS, so before that it is always
     empty — which left "Ask the signatories" on screen after they had
     approved it, and pressing it again raised a second authority for the
     same distribution. */
  const auth = planned
    ? ((requests && requests.data) || []).filter(r =>
        r.kind === 'payout' && String(r.payout_id || '') === String(planned.id)
        && _svAuthorityLive(r))
    : [];
  const asked = auth[0] || null;
  const ready = auth.find(_svAuthorityReady) || null;

  /* NO HEADING OF ITS OWN. This section is stacked inside a tab that heads
     each of its sections (see _svRenderHub), so a title here drew twice —
     "CONTRIBUTIONS" under "CONTRIBUTIONS". The hub's is the one kept: it
     carries the anchor the deep links and the checklist scroll to, and the
     tab's own translated name. */
  return `${planned ? `<div style="border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:10px;background:${SV_WASH()}">
        <div style="font-weight:800;font-size:0.95rem">${_esc(planned.label)}</div>
        <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px">
          Planned for ${_esc(String(planned.pay_on).slice(0, 10))}
        </div>
        ${mine != null ? `<div style="margin-top:10px;font-size:0.82rem">
          You would receive <strong style="font-size:1.05rem">${Utils.rand(mine)}</strong>
          <span style="color:var(--text-muted)">if it ran today — what you still owe comes off first,
          and the figure moves with whatever the group earns before then.</span>
        </div>` : ''}
        <div style="font-size:0.74rem;color:var(--text-muted);margin-top:8px">
          ${ready
            ? 'The signatories have approved it. Paying it out splits the pot between the '
              + 'members and resets it — nobody leaves the group and contributions carry on.'
            : asked
            ? _esc(`Waiting on the signatories — ${asked.approvals} of ${asked.required} have approved it. `)
              + 'Nobody leaves the group — the pot resets and contributions carry on.'
            : 'It needs the signatories&rsquo; approval before it can be paid, like anything else '
              + 'that moves the group&rsquo;s money. Nobody leaves the group — the pot resets and '
              + 'contributions carry on.'}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
          ${ready ? `<button class="btn btn--primary btn--sm"
            onclick="runStokvelPayout('${_esc(gid)}','${_esc(planned.id)}','${_esc(ready.id)}')">
            <i class="fa-solid fa-gift"></i> Pay the group out
          </button>` : ''}
          ${planned.authority_id || asked ? '' : `<button class="btn btn--primary btn--sm"
            onclick="requestStokvelPayout('${_esc(gid)}','${_esc(planned.id)}','${_esc(planned.label)}')">
            <i class="fa-solid fa-paper-plane"></i> Ask the signatories
          </button>`}
          ${can ? `<button class="btn btn--ghost btn--sm"
            onclick="cancelStokvelPayout('${_esc(gid)}','${_esc(planned.id)}')">Call it off</button>` : ''}
        </div>
      </div>`
      : (can ? `<button class="btn btn--secondary btn--sm" onclick="planStokvelPayout('${_esc(gid)}')">
          <i class="fa-solid fa-calendar-plus"></i> Plan a payout
        </button>` : '')}
    ${past.length ? `<div style="font-size:0.74rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;margin:12px 0 6px">Paid before</div>
      ${past.map(p => `<div style="display:flex;justify-content:space-between;font-size:0.82rem;padding:6px 0;border-bottom:1px solid var(--border)">
          <span>${_esc(p.label)}</span>
          <strong>${p.my_line ? Utils.rand(p.my_line.paid) : '—'}</strong>
        </div>`).join('')}` : ''}`;
}

function planStokvelPayout(groupId) {
  const yr = new Date().getFullYear();
  _svFormShell(groupId, {
    icon: 'fa-calendar-plus',
    title: 'Plan a payout',
    intro: 'The date the group pays itself out. Every member is paid their share, less anything '
         + 'they owe, into their own wallet \u2014 and <strong>nobody leaves</strong>: the pot resets '
         + 'and contributions carry on. The signatories still have to approve it.',
    fields: _svField('svPoLabel', 'What is it called', 'text',
              'Something the group will recognise on a statement.',
              `maxlength="80" value="December ${yr}"`)
          + _svField('svPoDate', 'Pay it on', 'date', '', `value="${yr}-12-01"`),
    submit: `submitStokvelPayout('${_esc(groupId)}')`,
    submitIcon: 'fa-calendar-plus',
    submitLabel: 'Plan it',
  });
}

async function submitStokvelPayout(groupId) {
  const label = _svVal('svPoLabel').trim();
  const payOn = _svVal('svPoDate');
  if (!label) return _svFormError('Give the payout a name.');
  if (!payOn) return _svFormError('Choose the date it is paid on.');
  try {
    await API._fetch('POST', `stokvels/${groupId}/payouts`, { label, pay_on: payOn });
    _svToast('Planned. Raise it for the signatories to approve.', 'success');
  } catch (err) {
    return _svFormError(err.message || 'Could not plan that payout.');
  }
  await _svRenderHub(groupId, 'payouts');
}

async function cancelStokvelPayout(groupId, payoutId) {
  if (!await _svConfirm('No money moves. The group can plan another at any time.',
      { title: 'Call this payout off?', confirmLabel: 'Call it off' })) return;
  try {
    await API._fetch('DELETE', `stokvels/${groupId}/payouts/${payoutId}`);
    _svToast('Called off.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not cancel it.', 'error');
  }
  await _svRenderHub(groupId);
}

/* Asking the signatories for it, and carrying it out once they have agreed.
   Both deliberately plain: the figures are on the panel above. */
async function requestStokvelPayout(groupId, payoutId, label) {
  try {
    const sh = await API._fetch('GET', `stokvels/${groupId}/shares`);
    const d = (sh && sh.data) || {};
    /* WHAT IS LEFT TO PAY OUT, not what is in the pot. Money the
       signatories have already released and nobody has sent yet is still
       sitting in the wallet — so raising the payout for the whole pot asked
       them to approve paying out a rand they had already promised to a
       funeral. `uncommitted` is net assets less those approvals. */
    const pot = (d.uncommitted != null ? d.uncommitted : d.net_assets) || 0.01;
    if (Number(d.committed) > 0 && !await _svConfirm(
        `${Utils.rand(d.committed)} is already approved and waiting to be sent, so the payout `
        + `is raised for ${Utils.rand(pot)} rather than the full ${Utils.rand(d.net_assets)}.`,
        { title: 'Some of the pot is spoken for', confirmLabel: `Ask for ${Utils.rand(pot)}` })) return;
    await API._fetch('POST', `stokvels/${groupId}/withdrawal-requests`, {
      kind: 'payout', payout_id: payoutId, amount: pot,
      /* Concatenated rather than interpolated, and deliberately so: this is
         a request BODY, not markup, so it must not be _esc'd — and
         check-portal-split's scan for unescaped person-typed values in the
         hub cannot tell the difference. Keeping it out of a template
         literal says which of the two it is. */
      reason: ('Payout — ' + (label || '')).trim(),
    });
    _svToast('Asked. The signatories have to approve it.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not raise that request.', 'error');
  }
  await _svRenderHub(groupId);
}

async function runStokvelPayout(groupId, payoutId, authorityId) {
  if (!await _svConfirm('Every member is paid their share, less anything they owe, into their own wallet. Nobody leaves the group.',
      { title: 'Pay the group out now?', confirmLabel: 'Pay the members' })) return;
  try {
    const res = await API._fetch('POST', `stokvels/${groupId}/payouts/${payoutId}/run`,
                                 { authority_id: authorityId });
    const d = (res && res.data) || {};
    _svToast(Number(d.queued) > 0
      ? `Paid ${Utils.rand(d.paid)}. ${Utils.rand(d.queued)} is owed as investments mature.`
      : `Paid ${Utils.rand(d.paid)} to ${(d.lines || []).length} member(s).`, 'success');
  } catch (err) {
    _svToast(err.message || 'Could not run that payout.', 'error');
  }
  await Promise.all([loadSubAccounts(), loadStokvels()]);
  await _svRenderHub(groupId);
}

/* ─── Shares ───────────────────────────────────────────────────────
   What each member's share of the pot is, for everybody to read.

   The same rule as the contribution list, for the same reason: a share each
   member can see only their own of is a treasurer's spreadsheet with extra
   steps, and the argument this feature exists to end is settled by one set
   of numbers everybody reads from.

   The sum is shown against the group's net assets on purpose. A member doing
   the arithmetic and finding it comes out is the point — and if it ever does
   not, they should be the first to know rather than the last. */
function _svShares(res, gid) {
  const d = (res && res.data) || null;
  if (!d) return '';
  const rows = d.shares || [];
  const basisNote = d.basis === 'equal'
    ? 'This group splits its pot equally, as its constitution says. What you still owe comes off your own share.'
    : 'Your share follows what you have put in and your part of everything the group has earned since.';

  /* NO HEADING OF ITS OWN. This section is stacked inside a tab that heads
     each of its sections (see _svRenderHub), so a title here drew twice —
     "CONTRIBUTIONS" under "CONTRIBUTIONS". The hub's is the one kept: it
     carries the anchor the deep links and the checklist scroll to, and the
     tab's own translated name. */
  return `<div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px">${basisNote}</div>
    <div style="border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:10px">
      <div style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px">
        <span style="color:var(--text-muted)">In the wallet</span><strong>${Utils.rand(d.wallet)}</strong>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px">
        <span style="color:var(--text-muted)">Invested</span><strong>${Utils.rand(d.invested)}</strong>
      </div>
      ${Number(d.owed_to_former_members) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px">
        <span style="color:var(--text-muted)">Owed to members who have left</span>
        <strong style="color:#f59e0b">−${Utils.rand(d.owed_to_former_members)}</strong>
      </div>` : ''}
      <div style="display:flex;justify-content:space-between;font-size:0.9rem;border-top:1px solid var(--border);padding-top:6px;margin-top:6px">
        <span style="font-weight:700">The pot</span><strong>${Utils.rand(d.net_assets)}</strong>
      </div>
      ${Number(d.committed) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:0.8rem;margin-top:6px">
        <span style="color:var(--text-muted)">Approved, waiting to be sent</span>
        <strong style="color:#f59e0b">−${Utils.rand(d.committed)}</strong>
      </div>
      ${/* OVER-COMMITTED READS AS A NEGATIVE, not as "R -18 000,00".
            Utils.rand puts the minus between the R and the digits, which on
            the one row where the number can go below zero is the row a
            committee most needs to read correctly. The sign goes in front
            and the row says what it means. */''}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:0.84rem;border-top:1px solid var(--border);padding-top:6px;margin-top:6px">
        <span style="font-weight:700">Left to decide on${Number(d.uncommitted) < 0
          ? ` <span style="font-weight:600;font-size:0.68rem;color:#f59e0b;border:1px solid #f59e0b;border-radius:999px;padding:1px 7px;white-space:nowrap">Over-committed by ${
              Utils.rand(Math.abs(Number(d.uncommitted)))}</span>` : ''}</span>
        <strong${Number(d.uncommitted) < 0 ? ' style="color:#f59e0b"' : ''}>${Number(d.uncommitted) < 0
          ? `&minus;${Utils.rand(Math.abs(Number(d.uncommitted)))}` : Utils.rand(d.uncommitted)}</strong>
      </div>
      <div style="font-size:0.72rem;color:var(--text-muted);margin-top:6px;line-height:1.45">
        ${/* Two sentences naming the two rows, rather than "that money",
              which could be either of them. */''}
        <strong>Approved, waiting to be sent</strong> has been released by the signatories and has not left the
        wallet yet. <strong>Left to decide on</strong> is what is free after it &mdash; the same rand cannot be
        spent twice.
      </div>` : ''}
    </div>
    ${/* THREE UNLABELLED COLUMNS, one of which is a share of the pot and
          one of which is a debt. A member reading across their own row had
          to work out which rand figure was theirs and which was owed, and
          the two mean opposite things. Named now. */''}
    <table class="data-table" style="font-size:0.8rem">
    <thead><tr>
      <th>Member</th>
      <th class="text-right">Share of the pot</th>
      <th class="text-right">Owing</th>
    </tr></thead><tbody>
    ${rows.map(r => `<tr${r.is_me ? ' style="background:rgba(237,165,255,0.08)"' : ''}>
      <td>${_esc(r.first_name)} ${_esc(r.last_name || '')}${r.is_me ? ' <span style="color:var(--text-muted)">(you)</span>' : ''}</td>
      <td class="text-right"><strong>${Utils.rand(r.share)}</strong></td>
      <td class="text-right" style="color:var(--text-muted);font-size:0.74rem">${r.arrears > 0 ? 'owes ' + Utils.rand(r.arrears) : ''}</td>
    </tr>`).join('')}
    </tbody></table>
    ${(d.exit_debts || []).length ? `<div style="font-size:0.74rem;color:var(--text-muted);margin-top:8px">
      Still owed to members who have left:
      ${(d.exit_debts || []).map(x => `${_esc(x.first_name)} ${Utils.rand(x.owed)}`).join(', ')}.
      Paid automatically as the group&rsquo;s investments mature.
    </div>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
      <button class="btn btn--secondary btn--sm" onclick="payIntoStokvel('${_esc(gid)}')">
        <i class="fa-solid fa-wallet"></i> Pay into the pot
      </button>
      <button class="btn btn--ghost btn--sm" onclick="requestStokvelExit('${_esc(gid)}')">
        <i class="fa-solid fa-door-open"></i> Ask to leave this group
      </button>
    </div>`;
}

/* Leaving. Raised against the mandate like anything else that takes money
   out of the pot — a member asks, the signatories approve, and only then is
   anything paid. Deliberately not a one-tap action: it ends a membership and
   draws a share. */
async function requestStokvelExit(groupId) {
  let share = 0;
  try {
    const res = await API._fetch('GET', `stokvels/${groupId}/shares`);
    share = (res && res.data && res.data.my_share) || 0;
  } catch (_) { /* the figure is for the confirmation; the server decides */ }
  if (!await _svConfirm(
      `Your share is about ${Utils.rand(share)}. The signatories have to approve it, anything `
    + `you still owe comes off, and if the group's money is tied up in investments you are paid `
    + `what it holds now and the rest as those mature.`,
      { title: 'Ask to leave this group?', confirmLabel: 'Ask to leave' })) return;
  try {
    await API._fetch('POST', `stokvels/${groupId}/withdrawal-requests`, {
      kind: 'exit', amount: share > 0 ? share : 0.01,
      reason: 'Member asked to leave',
    });
    _svToast('Asked. The signatories have to approve it.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not raise that request.', 'error');
  }
  await _svRenderHub(groupId);
}

/* Carrying out an approved exit. Any member may press it, exactly as with an
   approved investment: the approval is the control, not who taps. */
async function settleStokvelExit(groupId, requestId) {
  if (!await _svConfirm('The member is paid what the group holds for them, less anything they owe, and their membership ends. This cannot be undone.',
      { title: 'Settle this exit now?', confirmLabel: 'Settle and pay' })) return;
  try {
    const res = await API._fetch('POST', `stokvels/${groupId}/exits`, { authority_id: requestId });
    const d = (res && res.data) || {};
    _svToast(Number(d.queued) > 0
      ? `Settled. ${Utils.rand(d.paid)} paid, ${Utils.rand(d.queued)} owed as investments mature.`
      : `Settled. ${Utils.rand(d.paid)} paid.`, 'success');
  } catch (err) {
    _svToast(err.message || 'Could not settle that exit.', 'error');
  }
  await _svRenderHub(groupId);
}

/* ─── IS THIS AUTHORITY STILL LIVE? ───────────────────────────────────────
 *
 * A request has five states: pending, approved, rejected, used, expired.
 * The server moves it to 'approved' THE MOMENT the last signatory agrees
 * (routes/stokvels.js), and it stays spendable until something consumes it
 * — mandate.authorityFor asks whether it is SATISFIED, never what its
 * status is, and mandate.consume marks the spent one 'used'.
 *
 * The client only ever knew 'pending'. So every carry-it-out button was
 * gated on `satisfied && status === 'pending'` — a condition that cannot
 * hold, because the vote that makes a request satisfied is the same vote
 * that takes it out of 'pending'. Pay the group out, settle this exit,
 * move it into the fund: three buttons that could never render. And
 * stokvelInvestAuthority looked for a pending authority to place an
 * investment against, found none, and told the member to go and ask the
 * signatories for the approval they had already given.
 *
 * Driven in a browser: a payout approved 2 of 2, satisfied, with no way
 * to pay it; a group investment approved 2 of 2, refused at the
 * marketplace with "needs the signatories to approve it first".
 *
 * One predicate now, in one place. 'pending' is when a signatory may still
 * VOTE — that gate is different and stays as it was. */
function _svAuthorityLive(r) {
  /* Built inside the function, not at the top of the file: portal-core.js
     carries no load-time state, and check-portal-split holds that. */
  const LIVE = ['pending', 'approved'];
  return LIVE.indexOf(String((r && r.status) || '')) !== -1;
}
/* Approved, and not yet spent: the state in which a thing can be carried out. */
function _svAuthorityReady(r) {
  return !!(r && r.satisfied) && _svAuthorityLive(r);
}

/* ─── Signatory approvals ──────────────────────────────────────────────────
   The mandate, made visible. A member who is not a signatory sees exactly
   the same list — knowing what is being asked for is the point — and simply
   has no buttons on it.

   Two kinds sit in this list: money going OUT to a bank account, and money
   going INTO one of our pools. Both move the group's money, so both need the
   signatories; the row has to say which, or a signatory approving "R10 000"
   cannot tell a withdrawal from an investment. */
function _svWithdrawals(res, meIsSignatory, gid, ctx) {
  const c = ctx || {};
  const g = c.g || {};
  const rows = (res && res.data) || [];
  /* An approved authority nobody has spent yet belongs with the live ones,
     not in the history. It was filed under RECENT, under a heading that
     said "Nothing awaiting approval" — so the group was told the matter
     was closed while the money had not moved. */
  const open = rows.filter(_svAuthorityLive);
  const past = rows.filter(r => !_svAuthorityLive(r)).slice(0, 5);

  const row = r => `<div style="border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;align-items:start;gap:10px">
        <div>
          <div style="font-weight:800">
            ${r.kind === 'mandate' ? 'Change to the mandate'
              /* NOT A ZERO-RAND WITHDRAWAL. A dissolve carries no amount —
                 it moves no money — so it fell through to Utils.rand(0) and
                 a signatory being asked to END THE GROUP was shown
                 "R 0,00". The headline on the most irreversible decision a
                 group can take has to be the decision. */
              : r.kind === 'dissolve' ? 'Close the group for good'
              : Utils.rand(r.amount)}
            <span style="font-size:0.66rem;font-weight:700;text-transform:uppercase;letter-spacing:.5px;
                         border:1px solid var(--border);border-radius:999px;padding:1px 7px;margin-left:6px;
                         color:${r.kind === 'investment' || r.kind === 'mandate' ? SV_GREY()
                           /* Red, alone among the kinds: it is the only one
                              that cannot be undone. */
                           : r.kind === 'dissolve' ? '#ef4444'
                           : (r.kind === 'exit' ? '#f59e0b' : 'var(--text-muted)')}">
              ${_esc(r.kind === 'notice_deposit' ? 'Notice fund'
                : r.kind === 'investment' ? _svT('kind.investment', 'Invest')
                : r.kind === 'exit' ? _svT('kind.exit', 'Exit')
                : r.kind === 'mandate' ? _svT('kind.mandate', 'Mandate')
                : r.kind === 'dissolve' ? _svT('kind.dissolve', 'Closing')
                : r.kind === 'payout' ? _svT('kind.payout', 'Payout') : _svT('kind.withdrawal', 'Withdraw'))}
            </span>
          </div>
          <div style="font-size:0.74rem;color:var(--text-muted)">
            ${_esc(r.requested_by_name || 'A member')}${r.kind === 'investment'
              ? (r.pool_name ? ' · ' + _esc(r.pool_name) : (r.pool_id ? ' · ' + _esc(r.pool_id) : ''))
              : r.kind === 'exit'
                /* The member leaving, not a bank account — it is whose
                   membership ends that a signatory is being asked about. */
                ? (r.exit_name ? ' · ' + _esc(r.exit_name) + ' is leaving' : ' · a member is leaving')
              : r.kind === 'payout'
                /* And a payout names the distribution: what is being agreed
                   to is that the whole group is paid, not that a sum goes
                   somewhere. */
                ? ' · ' + _esc(r.payout_label || 'the whole group') + ' — everybody paid out'
              : r.kind === 'mandate'
                ? ' · proposes to ' + _esc(r.change_summary || 'change the mandate')
              : r.kind === 'notice_deposit'
                ? ' · into ' + _esc(r.fund_name || 'the 30-day notice fund')
                  + ' · ' + Utils.rand(svcWalletSpend(r.amount)) + ' leaves the wallet with the 1% fee'
              : r.kind === 'dissolve'
                /* Every other kind names its destination here. A dissolve's
                   is the group itself, and saying so beside the name of
                   whoever asked is the difference between a decision and a
                   row. */
                ? ' · asks the signatories to end this group permanently'
                : (r.bank_name ? ' · ' + _esc(r.bank_name) : '')
                  + (r.bank_account_number ? ' · account ' + _esc(r.bank_account_number) : '')}
          </div>
          ${r.reason && r.reason !== r.change_summary ? `<div style="font-size:0.78rem;margin-top:4px">${_esc(r.reason)}</div>` : ''}
          ${r.lock_warning ? `<div style="font-size:0.76rem;margin-top:6px;color:#f59e0b">
            <i class="fa-solid fa-triangle-exclamation"></i> ${_esc(r.lock_warning)}</div>` : ''}
        </div>
        <div style="text-align:right;white-space:nowrap">
          <div style="font-size:0.78rem;font-weight:700;color:${r.satisfied ? '#22c55e' : 'var(--text-muted)'}">
            ${r.approvals} of ${r.required}
          </div>
          <div style="font-size:0.7rem;color:var(--text-muted)">${_esc(_svT('status.' + r.status, r.status))}</div>
        </div>
      </div>
      ${r.status === 'pending' && meIsSignatory && !r.vote_refusal ? `
        <div style="display:flex;gap:8px;margin-top:10px">
          <button class="btn btn--primary btn--sm" onclick="voteStokvelRequest('${_esc(gid)}','${_esc(r.id)}','approve')">${_esc(_svT('btn.approve', 'Approve'))}</button>
          <button class="btn btn--ghost btn--sm" onclick="voteStokvelRequest('${_esc(gid)}','${_esc(r.id)}','reject')">${_esc(_svT('btn.reject', 'Reject'))}</button>
        </div>` : ''}
      ${r.status === 'pending' && meIsSignatory && r.vote_refusal ? `
        <div style="font-size:0.76rem;color:var(--text-muted);margin-top:10px;
                    border-left:2px solid var(--border);padding-left:9px">
          ${_esc(r.vote_refusal)}
        </div>` : ''}
      ${r.kind === 'payout' && _svAuthorityReady(r) ? `
        <div style="margin-top:10px">
          <button class="btn btn--primary btn--sm" onclick="runStokvelPayout('${_esc(gid)}','${_esc(r.payout_id)}','${_esc(r.id)}')">
            <i class="fa-solid fa-gift"></i> Pay the group out
          </button>
        </div>` : ''}
      ${r.kind === 'notice_deposit' && _svAuthorityReady(r) ? `
        <div style="margin-top:10px">
          <button class="btn btn--primary btn--sm" onclick="moveIntoNoticeFund('${_esc(gid)}','${_esc(r.id)}')">
            <i class="fa-solid fa-hourglass-half"></i> Move it into the fund
          </button>
        </div>` : ''}
      ${r.kind === 'exit' && _svAuthorityReady(r) ? `
        <div style="margin-top:10px">
          <button class="btn btn--primary btn--sm" onclick="settleStokvelExit('${_esc(gid)}','${_esc(r.id)}')">
            <i class="fa-solid fa-door-open"></i> Settle this exit
          </button>
        </div>` : ''}
      ${(!r.kind || r.kind === 'withdrawal') && _svAuthorityReady(r) ? `
        <div style="margin-top:10px">
          <button class="btn btn--primary btn--sm" onclick="payOutStokvelWithdrawal('${_esc(gid)}','${_esc(r.id)}')">
            <i class="fa-solid fa-paper-plane"></i> Send it to the bank
          </button>
          <div style="font-size:0.72rem;color:var(--text-muted);margin-top:5px">
            ${Utils.rand(r.amount)} to ${_esc(r.bank_name || 'the approved account')}${r.bank_account_number ? ', account ' + _esc(r.bank_account_number) : ''}, approved.
            It leaves the pot now and SV Capital pays it over — 1–2 business days.
          </div>
        </div>` : ''}
      ${r.kind === 'investment' && _svAuthorityReady(r) ? `
        <div style="margin-top:10px">
          <button class="btn btn--primary btn--sm" onclick="openSaInvest('${_esc(gid)}')">
            <i class="fa-solid fa-seedling"></i> Place this investment
          </button>
          <div style="font-size:0.72rem;color:var(--text-muted);margin-top:5px">
            ${Utils.rand(r.amount)} into ${_esc(r.pool_name || r.pool_id || 'the pool')},
            approved. Any member can place it.
          </div>
        </div>` : ''}
      ${(r.votes || []).length ? `
        <div style="margin-top:9px;padding-top:8px;border-top:1px solid var(--border)">
          ${r.votes.map(v => `<div style="font-size:0.74rem;display:flex;justify-content:space-between;gap:8px;padding:1px 0">
            <span style="color:${v.decision === 'reject' ? '#ef4444' : 'var(--text-muted)'}">
              <i class="fa-solid fa-${v.decision === 'reject' ? 'xmark' : 'check'}"></i>
              ${_esc(v.name || 'A signatory')}${v.is_me ? ' (you)' : ''}
              ${v.counts ? '' : '<span style="opacity:.7"> — no longer a signatory, not counted</span>'}
            </span>
            <span style="color:var(--text-muted);white-space:nowrap">${_esc(String(v.at || '').slice(0, 10))}</span>
          </div>`).join('')}
        </div>` : ''}
      ${r.blocked_because && r.status === 'pending' ? `
        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:6px">${_esc(r.blocked_because)}</div>` : ''}
    </div>`;

  /* NO HEADING OF ITS OWN. This section is stacked inside a tab that heads
     each of its sections (see _svRenderHub), so a title here drew twice —
     "CONTRIBUTIONS" under "CONTRIBUTIONS". The hub's is the one kept: it
     carries the anchor the deep links and the checklist scroll to, and the
     tab's own translated name. */
  return `<div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px">
      ${_esc(_svT('ap.intro', 'The group\u2019s money only moves \u2014 out to a bank account or into one of our pools \u2014 when enough signatories approve it. No one member can do it alone, and the whole group can see who has agreed to what.'))}
    </div>
    ${_svFoundingPanel(g, gid)}
    <div style="display:flex;gap:18px;flex-wrap:wrap;font-size:0.8rem;margin-bottom:12px">
      <span><i class="fa-solid fa-pen-nib" style="color:${SV_GREY()}"></i>
        ${g.stokvel_quorum ? `<strong>${_esc(String(g.stokvel_quorum))} / ${_esc(String(c.signatories || 0))}</strong> ${_esc(_svT('ap.mustapprove', 'signatories must approve'))}`
                           : _esc(_svT('ap.nomandate', 'No mandate on file yet'))}</span>
      <span><i class="fa-solid fa-lock" style="color:${SV_GREY()}"></i>
        ${g.lock_date ? `${_esc(_svT('ap.locked', 'Money locked until'))} <strong>${_esc(String(g.lock_date).slice(0, 10))}</strong>`
                      : _esc(_svT('ap.nolock', 'No lock date set'))}</span>
    </div>
    ${open.length ? open.map(row).join('') : `<div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:8px">${_esc(_svT('ap.none', 'Nothing awaiting approval.'))}</div>`}
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn btn--secondary btn--sm" onclick="raiseStokvelWithdrawal('${_esc(gid)}')">
        <i class="fa-solid fa-plus"></i> ${_esc(_svT('btn.withdraw', 'Request a withdrawal'))}
      </button>
      <button class="btn btn--secondary btn--sm" onclick="raiseStokvelInvestment('${_esc(gid)}')">
        <i class="fa-solid fa-seedling"></i> ${_esc(_svT('btn.invest', 'Request an investment'))}
      </button>
      ${c.canPropose && g.stokvel_quorum ? `<button class="btn btn--ghost btn--sm" onclick="raiseStokvelMandateChange('${_esc(gid)}')">
        <i class="fa-solid fa-pen-nib"></i> ${_esc(_svT('btn.mandate', 'Change the mandate or lock date'))}
      </button>` : ''}
      ${c.canPropose && g.stokvel_quorum ? `<button class="btn btn--ghost btn--sm" onclick="raiseStokvelDissolve('${_esc(gid)}')">
        <i class="fa-solid fa-box-archive"></i> ${_esc(_svT('btn.dissolve', 'Wind the group up'))}
      </button>` : ''}
    </div>
    ${_svDissolveReady(g, gid, open)}
    ${past.length ? `<div style="font-size:0.74rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;margin:14px 0 6px">${_esc(_svT('ap.recent', 'Recent'))}</div>${past.map(row).join('')}` : ''}`;
}

/* ── Winding the group up ─────────────────────────────────────────────
 *
 * Members could leave one at a time and the pot could be paid out, but
 * nothing ended the group — so a stokvel that had finished its life stayed
 * open for ever and the only way to be rid of it was to ask us.
 *
 * It goes through the signatories like every other decision that matters,
 * and it is the one a chairperson acting alone should least be able to
 * take. It moves NO money: paying the pot out is its own flow, with its
 * own per-member split, and the server refuses to close a group that still
 * holds anything rather than quietly emptying a wallet on the way past.
 */
function _svDissolveReady(g, gid, open) {
  const ready = (open || []).find(r => r.kind === 'dissolve' && r.status === 'approved');
  if (!ready) return '';
  const left = Number(g.wallet_balance) || 0;
  return `<div style="margin-top:12px;padding:12px 14px;border:1px solid rgba(239,68,68,0.3);
       border-radius:10px;background:rgba(239,68,68,0.06)">
    <div style="font-size:0.84rem;font-weight:700;margin-bottom:4px">
      <i class="fa-solid fa-box-archive" style="margin-right:6px"></i>The signatories have agreed to close this group</div>
    <div style="font-size:0.76rem;color:var(--text-muted);line-height:1.55;margin-bottom:10px">
      ${left > 0
        ? `There is still <strong>${Utils.rand(left)}</strong> in the group wallet. Pay the
           members out first — the payout splits it by each member's share, which closing
           the group would not do.`
        : 'The wallet is empty and no investments are open. Closing it ends every membership '
          + 'and cannot be undone.'}
    </div>
    ${left > 0 ? '' : `<button class="btn btn--sm" style="background:#ef4444;color:#fff"
        onclick="dissolveStokvel('${_esc(gid)}','${_esc(ready.id)}')">
        <i class="fa-solid fa-box-archive" style="margin-right:5px"></i>Close the group</button>`}
  </div>`;
}

async function raiseStokvelDissolve(groupId) {
  _svFormShell(groupId, {
    icon: 'fa-box-archive',
    title: 'Wind the group up',
    intro: 'This asks the signatories to agree that the group should close. It changes nothing '
         + 'by itself and moves no money. Once they have agreed, the group can be closed — but '
         + 'only when every investment has ended and the wallet has been paid out to the '
         + 'members. Closing is permanent.',
    fields: _svField('svDsReason', 'Why is the group closing? (optional)', 'text', '',
                     'maxlength="200"'),
    submit: `submitStokvelDissolve('${_esc(groupId)}')`,
    submitIcon: 'fa-paper-plane',
    submitLabel: 'Ask the signatories',
  });
}

async function submitStokvelDissolve(groupId) {
  try {
    await API._fetch('POST', `stokvels/${groupId}/withdrawal-requests`,
      { kind: 'dissolve', reason: _svVal('svDsReason') || 'Winding the group up' });
    _svToast('Asked. The signatories have been asked to agree to close the group.', 'success');
  } catch (err) {
    return _svFormError(err.message || 'Could not raise that.');
  }
  await _svRenderHub(groupId, 'approvals');
}

async function dissolveStokvel(groupId, authorityId) {
  /* The same confirm the rest of this file uses for an irreversible vote.
     Closing a group is the most irreversible thing in it. */
  if (!await _svConfirm('Every membership ends and it cannot be reopened. The record of who was in it stays.',
      { title: 'Close this group?', confirmLabel: 'Close the group' })) return;
  try {
    await API._fetch('POST', `stokvels/${groupId}/dissolve`, { authority_id: authorityId });
    _svToast('The group has been closed.', 'success');
    /* Back to the list — the workspace they were standing in is not theirs
       any more, and re-rendering it would ask the server for a group they
       are no longer an active member of. */
    /* loadStokvels refetches the member's groups AND redraws the list —
       the closed one is gone from it, because their membership ended with
       it. Re-rendering the workspace instead would ask the server for a
       group they are no longer an active member of. */
    if (typeof loadStokvels === 'function') await loadStokvels().catch(() => {});
    else if (typeof renderGroupsView === 'function') renderGroupsView();
  } catch (err) {
    _svToast(err.message || 'Could not close the group.', 'error');
  }
}

/* The founding mandate, which is the one nobody votes on.

   Three states, and a group in any of them needs to be told what to do next
   rather than only refused when it tries to move money:

     no mandate      the committee writes the rules, once
     founding        waiting on nominees to confirm their own appointments
     in force        this panel disappears; changes are a vote

   The second state is the one that used to be invisible: the group had a
   quorum on file, no signatories yet, and the only sign of it was a
   withdrawal being refused. */
function _svFoundingPanel(g, gid) {
  const d  = (g && g.mandate_state) || {};
  const me = g || {};
  if (d.adopted) return '';
  const box = (colour, title, body, actions) => `<div style="margin-bottom:12px;padding:12px 14px;
      border-radius:12px;background:${SV_WASH()};border-left:3px solid ${colour}">
      <div style="font-weight:800;font-size:0.86rem;margin-bottom:4px">${title}</div>
      <div style="font-size:0.79rem;color:var(--text-muted);line-height:1.5">${body}</div>
      ${actions ? `<div style="margin-top:9px;display:flex;gap:8px;flex-wrap:wrap">${actions}</div>` : ''}
    </div>`;

  if (d.needs_mandate) {
    const canSet = me.i_opened_it
      || ['chairperson', 'secretary', 'treasurer'].includes(me.my_role);
    return box('#fec24f',
      _esc(_svT('fm.none.t', 'This group has no signing rules yet')),
      _esc(_svT('fm.none.b', 'Until it does, the group\u2019s money cannot move. Set how many signatories must approve a withdrawal, how the pot divides, and whether the money is locked until a date. Everybody invited from then on is shown these rules before they join.')),
      canSet
        ? `<button class="btn btn--primary btn--sm" onclick="setFoundingMandate('${_esc(gid)}')">
             <i class="fa-solid fa-pen-nib"></i> ${_esc(_svT('fm.set', 'Set the signing rules'))}
           </button>`
        : `<span style="font-size:0.76rem;color:var(--text-muted)">${_esc(_svT('fm.none.who', 'The chairperson, secretary or treasurer sets them.'))}</span>`);
  }

  /* Founding: the rules exist and are not yet in force. */
  const short = d.short_by || 0;
  return box(SV_GREY(),
    _esc(_svT('fm.open.t', 'The signing rules are set, and not in force yet')),
    `${_esc(_svT('fm.open.b', 'They take effect once enough signatories have confirmed their own appointment \u2014 nobody can be made a signatory by somebody else.'))}
     <div style="margin-top:6px"><strong>${d.signatories || 0} of ${d.quorum || 0}</strong>
       ${_esc(_svT('fm.open.c', 'confirmed'))}${short ? ` — ${short} ${_esc(_svT('fm.open.more', 'still to go'))}` : ''}.
       ${d.awaiting_confirmation ? `${d.awaiting_confirmation} ${_esc(_svT('fm.open.asked', 'member(s) have been asked and have not confirmed.'))}` : ''}
     </div>`,
    g.i_am_nominated
      ? `<button class="btn btn--primary btn--sm" onclick="confirmStokvelSignatory('${_esc(gid)}')">
           <i class="fa-solid fa-signature"></i> ${_esc(_svT('fm.confirm', 'Confirm that I will be a signatory'))}
         </button>`
      : '');
}

async function setFoundingMandate(groupId) {
  _svFormShell(groupId, {
    icon: 'fa-pen-nib',
    title: 'The group\u2019s signing rules',
    intro: `Set once, by the committee, because there are no signatories yet to vote on it.
      Everybody invited from now on is shown these rules before they decide to join, and
      after they are in force a change needs the signatories’ approval.`,
    fields: _svField('fmQuorum', 'How many signatories must approve before money leaves?',
        'number', 'Two at least. A mandate of one is not a mandate.', 'min="2" max="20" value="2"')
      + `<div class="form-group"><label class="form-label">How does the pot divide?</label>
          <select class="form-input" id="fmBasis">
            <option value="contribution">By what each member has paid in</option>
            <option value="equal">Equally between members</option>
          </select>
          <div style="font-size:0.74rem;color:var(--text-muted);margin-top:4px">
            Your own constitution decides this. Most groups divide by contribution.
          </div></div>`
      + _svField('fmLock', 'Lock the money until (optional)', 'date',
          `Leave blank unless the group has agreed one. Before this date a withdrawal is
           refused even with full approval.`)
      + `<label style="display:flex;gap:9px;align-items:flex-start;margin:4px 0 2px;cursor:pointer">
          <input type="checkbox" id="fmMe" checked style="margin-top:3px">
          <span style="font-size:0.82rem">Ask me to be one of the signatories
            <span style="display:block;font-size:0.74rem;color:var(--text-muted);margin-top:2px">
              You will still confirm it yourself afterwards. Setting the rules does not
              make you a signatory of them.</span></span>
        </label>`,
    submit: `submitFoundingMandate('${_esc(groupId)}')`,
    submitIcon: 'fa-check',
    submitLabel: 'Set the rules',
  });
}

async function submitFoundingMandate(groupId) {
  const quorum = parseInt(_svVal('fmQuorum'), 10);
  if (!(quorum >= 2)) {
    _svFormError('At least two signatories must approve. A mandate of one is not a mandate.');
    return;
  }
  try {
    await API._fetch('POST', `stokvels/${groupId}/founding-mandate`, {
      quorum,
      share_basis: (document.getElementById('fmBasis') || {}).value || 'contribution',
      lock_date: _svVal('fmLock') || null,
      nominate_me: !!(document.getElementById('fmMe') || {}).checked,
    });
  } catch (err) {
    _svFormError(err.message || 'Could not set those rules.');
    return;
  }
  _svToast('Set. They take effect once the signatories have confirmed.', 'success');
  await _svRenderHub(groupId, 'approvals');
}

async function confirmStokvelSignatory(groupId) {
  if (!await _svConfirm('The group\u2019s money cannot move unless you and the other signatories approve it.',
      { title: 'Confirm that you will be a signatory?', confirmLabel: 'I will be a signatory',
        confirmClass: 'btn--primary' })) return;
  try {
    const r = await API._fetch('POST', `stokvels/${groupId}/signatory-confirmation`, {});
    _svToast(r.data && r.data.adopted
      ? 'Confirmed. The signing rules are now in force.'
      : `Confirmed. ${r.data.signatories} of ${r.data.quorum} signatories so far.`, 'success');
  } catch (err) {
    _svToast(err.message || 'Could not confirm that.', 'error');
  }
  await _svRenderHub(groupId, 'approvals');
}

/* WHO SIGNS, AND HOW THAT CHANGES.
 *
 * The roster showed a role and, for a signatory, a bare pink nib with the
 * word only in a tooltip — so on a phone, where there is no hover, nothing
 * on this screen said who could authorise money at all. And the control
 * that changes it lives on the Approvals tab, which is not where anybody
 * looks for it: the question "who are our signatories" and the question
 * "how do we change them" are asked in the same breath and were two
 * screens apart.
 *
 * The count is stated, the quorum with it, and the way to change it is the
 * SAME dialog the Approvals tab opens — not a second one that could drift
 * from it. For somebody who cannot propose, the sentence says who can
 * rather than the button simply being absent, because "I cannot see it"
 * and "I am not allowed" look identical otherwise.
 */
function _svSignatoryNote(gid, rows, ctx) {
  const g       = (ctx && ctx.g) || {};
  const active  = (rows || []).filter(m => m.status !== 'invited');
  const sigs    = active.filter(m => m.is_signatory);
  const quorum  = parseInt(g.stokvel_quorum, 10) || 0;
  const can     = !!(ctx && ctx.canPropose) && !!quorum;

  const count = sigs.length
    ? `<strong>${sigs.length}</strong> of ${active.length} member${active.length === 1 ? '' : 's'} `
      + `${sigs.length === 1 ? 'is a signatory' : 'are signatories'}`
    : 'No signatories are recorded yet';
  const needs = quorum
    ? ` · <strong>${quorum}</strong> must approve before money moves`
    : '';

  return `<div style="margin-top:10px;padding:11px 13px;border:1px solid var(--border);
       border-radius:10px;background:${SV_WASH()}">
    <div style="font-size:0.78rem;margin-bottom:${can ? '8px' : '4px'}">
      <i class="fa-solid fa-pen-nib" style="color:${SV_GREY()};margin-right:6px"></i>${count}${needs}.
    </div>
    ${can
      ? `<button class="btn btn--secondary btn--sm" onclick="raiseStokvelMandateChange('${_esc(gid)}')">
           <i class="fa-solid fa-user-pen" style="margin-right:5px"></i>Add or remove a signatory
         </button>
         <div style="font-size:0.72rem;color:var(--text-muted);margin-top:7px;line-height:1.5">
           This changes nothing on its own. It asks the signatories to approve, and takes
           effect once enough of them have. A signatory cannot vote on their own removal.
         </div>`
      : `<div style="font-size:0.72rem;color:var(--text-muted);line-height:1.5">
           Signatories are added and removed by asking the signatories to approve it.
           A signatory, the chairperson, the secretary or the treasurer can start that.
         </div>`}
  </div>`;
}

/* Who may ASK for a change to the mandate. Not who may make one — nobody
   can do that alone, which is the point of a mandate. Defined once because
   the Members tab and the Approvals tab both offer it and two answers to
   "can I change this?" is worse than one wrong one. */
function _svCanProposeMandate(g, meIsSignatory) {
  return !!meIsSignatory || !!(g && g.i_opened_it)
    || ['chairperson', 'secretary', 'treasurer'].includes((g && g.my_role) || '');
}

function _svMembers(res, gid, canLevy, ctx) {
  const rows = (res && res.data) || [];
  /* THE CHAIR, AND ONLY THE CHAIR. A treasurer who could appoint
     treasurers is a committee that grows itself, and the group never
     decided that. Same pair every officer check in this file reads:
     the role, or the row of whoever opened the group. */
  const g = (ctx && ctx.g) || {};
  const iAmChair = !!(g.i_opened_it || String(g.my_role || '') === 'chairperson');
  return `<div class="sa-section-title mt-16"><i class="fa-solid fa-users"></i> ${_esc(_svT('mem.title', 'Members'))}</div>
    ${_svChairHandoverPanel(rows, gid, iAmChair)}
    ${canLevy ? `<div style="margin-bottom:8px">
      <button class="btn btn--ghost btn--sm" onclick="levyStokvelFine('${_esc(gid)}')">
        <i class="fa-solid fa-gavel"></i> ${_esc(_svT('mem.fine', 'Record a fine'))}
      </button>
      <span style="font-size:0.72rem;color:var(--text-muted);margin-left:6px">
        Under your own rules. It is added to what that member owes.
      </span>
    </div>` : ''}
    <table class="data-table" style="font-size:0.8rem"><tbody>
    ${rows.map(m => `<tr>
      <td>${_esc(m.first_name)} ${_esc(m.last_name || '')}${m.is_me ? ' <span style="color:var(--text-muted)">(you)</span>' : ''}</td>
      <td>${_svRoleCell(m, gid, iAmChair)}</td>
      <td class="text-right">${m.is_signatory
        ? '<span style="display:inline-flex;align-items:center;gap:5px;font-size:0.7rem;font-weight:700;'
          + `padding:2px 9px;border-radius:100px;border:1px solid var(--border);color:${SV_GREY()};`
          + 'white-space:nowrap"><i class="fa-solid fa-pen-nib"></i>Signatory</span>'
        : ''}</td>
      <td class="text-right" style="color:var(--text-muted)">${m.status === 'invited' ? 'Invited' : ''}</td>
    </tr>`).join('')}
    </tbody></table>
    ${_svSignatoryNote(gid, rows, ctx)}
    ${(window.__SVREL || {}).templates ? `<div style="font-size:0.8rem;margin-top:12px;color:var(--text-muted)">
      <i class="fa-solid fa-file-signature" style="color:${SV_GREY()}"></i>
      ${_esc(_svT('mem.templates', 'Templates for your committee:'))}
      <a href="../group-constitution-template.html" target="_blank" rel="noopener">${_esc(_svT('mem.constitution', 'Constitution'))}</a> &middot;
      <a href="../group-investment-policy-template.html" target="_blank" rel="noopener">${_esc(_svT('mem.policy', 'Investment policy'))}</a>
    </div>` : ''}`;
}

/* The office a member holds, and — for the chairperson — the control
   that changes it.

   A SELECT, NOT A MENU OF BUTTONS, because the whole set of offices is
   three and a member holds exactly one: the control should show what
   they are and what else they could be, in one glance, on a phone.

   The chairperson's own row and any other chairperson's row render as
   plain text. The chair owns the group's account as well as the office,
   so changing it moves the account too — the server refuses it, and
   offering a control that is always refused is worse than offering
   none. */
function _svRoleCell(m, gid, iAmChair) {
  const role = String(m.role || 'member');
  const flat = _esc(role.replace(/^\w/, c => c.toUpperCase()));
  if (!iAmChair || role === 'chairperson' || m.is_me || m.status !== 'active') return flat;
  const opts = [['member', 'Member'], ['treasurer', 'Treasurer'], ['secretary', 'Secretary']];
  return `<select class="form-input" style="font-size:0.78rem;padding:3px 6px;width:auto"
      aria-label="Office held by ${_esc(m.first_name)}"
      onchange="svSetMemberRole('${_esc(gid)}','${_esc(m.investor_id)}',this.value,this)">
      ${opts.map(([v, lbl]) => `<option value="${v}"${v === role ? ' selected' : ''}>${lbl}</option>`).join('')}
    </select>`;
}

/* The chair being handed over: the offer, and whatever the person
   looking at it can do about it.

   THREE DIFFERENT PEOPLE READ THIS PANEL and each needs a different
   thing. The chairperson needs to know the offer is outstanding and to
   be able to take it back. The member who has been asked needs to accept
   or decline, and needs to have read what accepting means before they
   do. Everybody else needs to know it is happening, because the group's
   account is about to change hands.

   Shown above the roster rather than on a row: it is about the group,
   not about a member. */
function _svChairHandoverPanel(rows, gid, iAmChair) {
  const offer = (rows || []).find(m => m.chair_nominated_at && m.status === 'active');
  const box = (tone, body) => `<div style="border:1px solid ${tone};border-radius:10px;
      padding:12px 14px;margin-bottom:12px;background:${SV_WASH()};font-size:0.82rem;
      line-height:1.55">${body}</div>`;

  if (!offer) {
    if (!iAmChair) return '';
    return `<div style="margin-bottom:10px">
      <button class="btn btn--ghost btn--sm" onclick="svOfferChair('${_esc(gid)}')">
        <i class="fa-solid fa-user-tie"></i> Hand the chair over
      </button>
      <span style="font-size:0.72rem;color:var(--text-muted);margin-left:6px">
        The group&rsquo;s account moves with the office.
      </span>
    </div>`;
  }

  /* ESCAPED ONCE, HERE, rather than at each place it is printed.
     Building the raw string and trusting every later use to wrap it
     is how one use eventually does not — and this is another
     member's name going into innerHTML. */
  const who = _esc([offer.first_name, offer.last_name].filter(Boolean).join(' '));
  if (offer.is_me) {
    return box(SV_GOLD(),
      `<div style="font-weight:700;margin-bottom:4px">You have been asked to take the chair</div>
       <div style="color:var(--text-muted);margin-bottom:10px">If you accept, this group&rsquo;s
       account moves to you along with the office. You will be able to invite members, record
       fines and plan a payout. It does <strong>not</strong> let you take the group&rsquo;s money
       out on your own &mdash; that is the mandate, and it does not change.</div>
       <button class="btn btn--primary btn--sm" onclick="svAcceptChair('${_esc(gid)}')">
         <i class="fa-solid fa-check"></i> Accept the chair</button>
       <button class="btn btn--ghost btn--sm" onclick="svDeclineChair('${_esc(gid)}')"
         style="margin-left:6px">Not now</button>`);
  }
  if (iAmChair) {
    return box(SV_GOLD(),
      `<div style="font-weight:700;margin-bottom:4px">You have asked ${who} to take the chair</div>
       <div style="color:var(--text-muted);margin-bottom:10px">Nothing moves until they accept.
       You are still the chairperson until then.</div>
       <button class="btn btn--ghost btn--sm" onclick="svWithdrawChairOffer('${_esc(gid)}')">
         <i class="fa-solid fa-xmark"></i> Withdraw the offer</button>`);
  }
  return box(SV_GREY(),
    `<div style="font-weight:700;margin-bottom:4px">The chair has been offered to ${who}</div>
     <div style="color:var(--text-muted)">If they accept, they become the chairperson and the
     group&rsquo;s account moves to them. Everybody&rsquo;s share is unchanged, and who may sign
     for the group&rsquo;s money is unchanged.</div>`);
}

/* ─── Actions ──────────────────────────────────────────────────────── */

/* Handing the chair over. The member is CHOSEN from the roster rather
   than typed, the same way a fine is: this moves the group's account,
   and a name matched by hand is a wrong row waiting to happen. */
async function svOfferChair(groupId) {
  let roster = [];
  try {
    const res = await API._fetch('GET', `stokvels/${groupId}/members`);
    roster = ((res && res.data) || []).filter(m => m.status === 'active' && !m.is_me);
  } catch (err) {
    _svToast((err && err.message) || 'Could not load the members.', 'error');
    return;
  }
  if (!roster.length) {
    _svToast('There is nobody else in the group to hand it to.', 'error');
    return;
  }
  _svFormShell(groupId, {
    icon: 'fa-user-tie',
    title: 'Hand the chair over',
    intro: 'The member you choose becomes the chairperson <strong>only if they accept</strong>. '
         + 'When they do, this group&rsquo;s account moves to them along with the office, and you '
         + 'stay in the group as an ordinary member with your share untouched. '
         + '<strong>Who may sign for the group&rsquo;s money does not change.</strong>',
    fields: `<label for="svChWho" style="display:block;font-size:0.74rem;text-transform:uppercase;
          letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">Who takes the chair</label>
        <select id="svChWho" class="form-input" style="width:100%;margin-bottom:12px">
          ${roster.map(m => `<option value="${_esc(m.investor_id)}">${_esc(m.first_name)} ${_esc(m.last_name || '')}</option>`).join('')}
        </select>`,
    submit: `submitChairOffer('${_esc(groupId)}')`,
    submitIcon: 'fa-paper-plane',
    submitLabel: 'Ask them',
  });
}

async function submitChairOffer(groupId) {
  const investorId = _svVal('svChWho');
  if (!investorId) return _svFormError('Choose a member.');
  try {
    await API._fetch('POST', `stokvels/${groupId}/chair-handover`, { investor_id: investorId });
    _svToast('Asked. They will be told, and so will the group.', 'success');
  } catch (err) {
    return _svFormError((err && err.message) || 'Could not make that offer.');
  }
  /* Re-rendering the hub is what closes the form, the same way every
     other submit in this file ends. */
  await _svRenderHub(groupId, 'members');
}

async function svWithdrawChairOffer(groupId) {
  if (!await _svConfirm('They will not be told again unless you ask somebody.',
      { title: 'Withdraw that offer?', confirmLabel: 'Withdraw' })) return;
  try {
    await API._fetch('DELETE', `stokvels/${groupId}/chair-handover`, {});
    _svToast('Withdrawn.', 'success');
  } catch (err) {
    _svToast((err && err.message) || 'Could not withdraw it.', 'error');
  }
  await _svRenderHub(groupId, 'members');
}

async function svDeclineChair(groupId) {
  if (!await _svConfirm('Your chairperson will be told. They can ask somebody else, or ask you again.',
      { title: 'Turn down the chair?', confirmLabel: 'Turn it down' })) return;
  try {
    await API._fetch('POST', `stokvels/${groupId}/chair-handover/decline`, {});
    _svToast('Declined.', 'success');
  } catch (err) {
    _svToast((err && err.message) || 'Could not decline that.', 'error');
  }
  await _svRenderHub(groupId, 'members');
}

/* ACCEPTING IS THE ONE THAT MOVES SOMETHING, so it is confirmed and the
   confirmation says what it is taking on \u2014 an account holding other
   people's savings, and the duty to run the group. */
async function svAcceptChair(groupId) {
  if (!await _svConfirm(
      'This group\u2019s account moves to you and you become responsible for running it. '
      + 'You will be able to invite members, record fines and plan a payout. It does NOT '
      + 'let you take the group\u2019s money out on your own.',
      { title: 'Take the chair of this group?', confirmLabel: 'Accept the chair',
        confirmClass: 'btn--primary' })) return;
  try {
    await API._fetch('POST', `stokvels/${groupId}/chair-handover/accept`, {});
    _svToast('Done. You are the chairperson, and the group has been told.', 'success');
  } catch (err) {
    _svToast((err && err.message) || 'Could not take the chair.', 'error');
  }
  /* The whole hub, not just the roster: the viewer's standing in this
     group has changed, so every tab that asked "am I the chair" is now
     answering with yesterday's answer. */
  await loadStokvels();
  await _svRenderHub(groupId, 'members');
}

/* An office, given or taken back by the chairperson.

   CONFIRMED FIRST, and the confirmation says what the office carries.
   This is a select on a roster: a mis-tap is one row away from giving
   somebody the standing to fine the others, and the chairperson should
   have read what they are handing over before it happens.

   The select is put back on refusal, so the row never shows an office
   the server did not agree to. */
async function svSetMemberRole(groupId, investorId, role, el) {
  /* The select has already moved to the new value by the time this
     runs, so the roster is re-read whatever happens — cancel and
     refusal included — or the row would show an office the server
     never agreed to. */
  const name = (el && el.getAttribute('aria-label') || '').replace(/^Office held by /, '') || 'this member';
  const what = role === 'member'
    ? `Stand ${name} down to an ordinary member?`
    : `Make ${name} the ${role}?`;
  const why = role === 'member'
    ? 'They keep their share and everything they have paid in. They stop being able to '
      + 'invite members, record fines or plan a payout.'
    : 'They will be able to invite members, record fines and plan a payout. '
      + 'It does NOT let them sign for the group\u2019s money — who signs is the mandate, '
      + 'and that is unchanged.';
  if (!await _svConfirm(why, { title: what,
      confirmLabel: role === 'member' ? 'Stand down' : 'Appoint' })) {
    await _svRenderHub(groupId, 'members');
    return;
  }
  try {
    await API._fetch('PUT', `stokvels/${groupId}/members/${investorId}/role`, { role });
    _svToast('Done. Your group has been told.', 'success');
  } catch (err) {
    _svToast((err && err.message) || 'Could not change that office.', 'error');
  }
  await _svRenderHub(groupId, 'members');
}

/* A fine, under the group's own rules. The committee records it; we do not
   set it, impose it or enforce it, and the message to the member says so. */
/* A fine, under the group's own rules. The member is CHOSEN from the
   roster rather than typed: the first version asked for a name and matched
   it, so two members called Thandi could not be told apart and a typo was a
   silent refusal. */
async function levyStokvelFine(groupId) {
  let roster = [];
  try {
    const res = await API._fetch('GET', `stokvels/${groupId}/members`);
    roster = ((res && res.data) || []).filter(m => m.status === 'active');
  } catch (err) {
    _svToast(err.message || 'Could not load the members.', 'error');
    return;
  }
  if (!roster.length) { _svToast('There is nobody to fine.', 'error'); return; }

  _svFormShell(groupId, {
    icon: 'fa-gavel',
    title: 'Record a fine',
    intro: 'Under your group&rsquo;s own rules. It is added to what that member owes and settles '
         + 'like a contribution \u2014 oldest first when they pay in, or off their share at a payout '
         + 'or when they leave. <strong>SV Capital does not set or enforce a group&rsquo;s '
         + 'penalties.</strong>',
    fields: `<label for="svFnWho" style="display:block;font-size:0.74rem;text-transform:uppercase;
          letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">Which member</label>
        <select id="svFnWho" class="form-input" style="width:100%;margin-bottom:12px">
          ${roster.map(m => `<option value="${_esc(m.investor_id)}">${_esc(m.first_name)} ${_esc(m.last_name || '')}</option>`).join('')}
        </select>`
      + _svField('svFnAmount', 'How much', 'number', '', 'min="0" step="0.01" inputmode="decimal"')
      + _svField('svFnNote', 'What is it for', 'text',
          'Required, and the member sees it. A fine somebody cannot see the reason for is the thing that ends groups.',
          'maxlength="200"'),
    submit: `submitStokvelFine('${_esc(groupId)}')`,
    submitIcon: 'fa-gavel',
    submitLabel: 'Record it',
  });
}

async function submitStokvelFine(groupId) {
  const investorId = _svVal('svFnWho');
  const amount = parseFloat(_svVal('svFnAmount'));
  const note = _svVal('svFnNote').trim();
  if (!investorId)   return _svFormError('Choose a member.');
  if (!(amount > 0)) return _svFormError('Enter an amount.');
  if (!note)         return _svFormError('Say what the fine is for \u2014 the member will see it.');
  try {
    await API._fetch('POST', `stokvels/${groupId}/fines`, { investor_id: investorId, amount, note });
    _svToast('Recorded. They have been told.', 'success');
  } catch (err) {
    return _svFormError(err.message || 'Could not record that fine.');
  }
  await _svRenderHub(groupId, 'members');
}

/* Money a member is short, and the way out of it.
 *
 * THE DEAD END THIS REPLACES. A member behind on her contribution saw
 * "You owe R500,00 · Overdue · Pay R 500,00", tapped it, confirmed, and
 * got "Not enough in your wallet. Available: R60,00" — and nothing else.
 * No amount to aim at, no way forward. To fix it she had to work out the
 * difference herself, find the wallet, top up, come back, find her group,
 * find Money, and tap Pay again. It is the commonest action in a stokvel,
 * by the member most likely to need it, ending in a sentence and a wall.
 *
 * openTopUpModal already takes a shortfall and pre-fills itself — it was
 * built for exactly this on the invest modal. The contribution just never
 * asked it. */
async function _svOfferTopUp(want, wallet, due) {
  const short = Math.round(Math.max(0, want - wallet) * 100) / 100;
  const ok = await _svConfirm(
    `Your wallet holds ${Utils.rand(wallet)}, so you are ${Utils.rand(short)} short. `
    + 'Top up and the contribution is one tap away.',
    { title: `Pay ${due}?`,
      confirmLabel: `Top up ${Utils.rand(short)}`, confirmClass: 'btn--primary' });
  if (!ok) return false;
  if (typeof openTopUpModal === 'function') { openTopUpModal(null, null, short); return true; }
  /* No top-up modal on this surface: the wallet screen is still better
     than an error with nowhere to go. */
  if (typeof navigate === 'function') navigate('wallet', document.querySelector('[data-view="wallet"]'));
  return true;
}

async function payStokvelContribution(groupId, contributionId, amount) {
  /* The amount is in the question. "Pay this contribution from your
     wallet?" asked a member to agree to a figure the dialog did not show
     them, with the button they had just pressed already scrolled away
     behind it. */
  const due = Number(amount) > 0 && typeof Utils !== 'undefined' && Utils.rand
    ? Utils.rand(Number(amount)) : null;

  /* ASKED BEFORE SHE CONFIRMS, not after. The wallet figure is already on
     screen; there is no reason to take her through a confirmation and a
     round trip to tell her what we could have said first. */
  const want   = Number(amount) || 0;
  const wallet = Number((PORTAL.investor || {}).wallet_balance) || 0;
  if (want > 0 && due && wallet + 0.0001 < want) {
    await _svOfferTopUp(want, wallet, due);
    return;
  }
  if (!await _svConfirm(
      due ? `${due} comes out of your own wallet and goes into the group's.`
          : 'It comes out of your own wallet and goes into the group\u2019s.',
      { title: due ? `Pay ${due}?` : 'Pay this contribution?',
        confirmLabel: due ? `Pay ${due}` : 'Pay', confirmClass: 'btn--primary' })) return;
  try {
    const res = await API._fetch('POST', `stokvels/${groupId}/contributions/${contributionId}/pay`, {});
    _svToast(`Paid ${Utils.rand(res.data.paid)}.`, 'success');
    await _svRenderHub(groupId);
    if (typeof loadPortalData === 'function') loadPortalData();
  } catch (err) {
    /* AND IF THE SERVER STILL SAYS SHORT — the wallet figure on screen can
       be a minute old, and something else may have spent it in between.
       Same offer rather than the same wall. */
    const msg = String((err && err.message) || '');
    if (/not enough/i.test(msg) && want > 0 && due) {
      const avail = (() => {
        const m = msg.match(/R\s?([\d  ,.]+)/);
        if (!m) return wallet;
        const n = parseFloat(m[1].replace(/[  ]/g, '').replace(',', '.'));
        return isNaN(n) ? wallet : n;
      })();
      await _svOfferTopUp(want, avail, due);
      return;
    }
    _svToast(msg || 'That payment did not go through.', 'error');
  }
}

function raiseStokvelWithdrawal(groupId) {
  _svFormShell(groupId, {
    icon: 'fa-arrow-up-from-bracket',
    title: 'Request a withdrawal',
    intro: 'This does not move anything yet. It asks the signatories to approve this amount '
         + 'going to this account \u2014 the destination is part of what they agree to, which is '
         + 'why it is asked for here rather than later.',
    fields: _svField('svWdAmount', 'How much', 'number', '', 'min="0" step="0.01" inputmode="decimal"')
          + _svField('svWdBank', 'Which bank', 'text', '', 'maxlength="60"')
          + _svField('svWdAcct', 'Account number', 'text',
              'The signatories approve this account, and nothing can be paid to another one.',
              'inputmode="numeric" maxlength="30"')
          + _svField('svWdReason', 'What is it for? (optional)', 'text', '', 'maxlength="200"'),
    submit: `submitStokvelWithdrawal('${_esc(groupId)}')`,
    submitIcon: 'fa-paper-plane',
    submitLabel: 'Ask the signatories',
  });
}

async function submitStokvelWithdrawal(groupId) {
  const amount = parseFloat(_svVal('svWdAmount'));
  const bank   = _svVal('svWdBank').trim();
  const acct   = _svVal('svWdAcct').trim();
  if (!(amount > 0))  return _svFormError('Enter how much should be withdrawn.');
  if (!bank || !acct) return _svFormError('The bank and account number are part of what is approved.');
  try {
    await API._fetch('POST', `stokvels/${groupId}/withdrawal-requests`, {
      amount, bank_name: bank, bank_account_number: acct, reason: _svVal('svWdReason'),
    });
    _svToast('Request raised. The signatories have been asked to approve it.', 'success');
  } catch (err) {
    return _svFormError(err.message || 'Could not raise that request.');
  }
  await _svRenderHub(groupId, 'approvals');
}

/* ─── Sending an approved withdrawal to the bank ───────────
 *
 * THE SAME PROCESS AS A PERSON'S OWN WITHDRAWAL, deliberately: it posts to
 * withdrawals/request, which writes a PENDING withdrawal transaction, debits
 * the wallet and reconciles the share ledger — so the group's payment lands
 * in the same finance queue, is paid by the same people, in the same window,
 * and is reconciled by the same screens. A second payout path for groups
 * would be a second set of numbers to agree.
 *
 * WHAT MAKES IT A GROUP'S WITHDRAWAL rather than the chairperson's is the
 * authority id. The route matches it on kind, on the amount AND on the
 * destination account — approving a sum and letting whoever presses the
 * button choose where it lands is not a mandate — and consumes it in the
 * same transaction, so one approval cannot fund two payments.
 *
 * THE FIGURES COME OFF THE AUTHORITY, never off this screen. A member does
 * not retype what the signatories agreed to; they press the thing that
 * carries out exactly what is written on the request. */
async function payOutStokvelWithdrawal(groupId, requestId) {
  let r = null;
  try {
    const res = await API._fetch('GET', `stokvels/${groupId}/withdrawal-requests`);
    r = ((res && res.data) || []).find(x => x.id === requestId) || null;
  } catch (err) {
    _svToast(err.message || 'Could not check that approval.', 'error');
    return;
  }
  /* Read again rather than trusted from the render: between the screen
     being drawn and the button being pressed somebody else may have sent
     the same payment, and the authority is then spent. */
  if (!r) { _svToast('That request is no longer there.', 'error'); return; }
  if (!_svAuthorityReady(r)) {
    _svToast(r.status === 'used'
      ? 'That payment has already been sent.'
      : 'The signatories have not approved that yet.', 'error');
    await _svRenderHub(groupId, 'approvals');
    return;
  }

  const where = [r.bank_name, r.bank_account_number].filter(Boolean).join(' · ');
  if (!await _svConfirm(
      `${Utils.rand(r.amount)} leaves the group wallet now and SV Capital pays it over to `
      + `${where || 'the approved account'}, normally within 1–2 business days. `
      + 'The approval is spent — sending it again would need the signatories again.',
      { title: `Send ${Utils.rand(r.amount)} to the bank?`,
        confirmLabel: 'Send it', confirmClass: 'btn--primary' })) return;

  try {
    await API._fetch('POST', 'withdrawals/request', {
      amount: Number(r.amount),
      sub_account_id: groupId,
      bank_account_number: r.bank_account_number || undefined,
      bank_name: r.bank_name || undefined,
      authority_id: r.id,
    });
    _svToast('Sent. It is with our finance team and every member can see it on the group’s statement.', 'success');
  } catch (err) {
    _svToast(err.message || 'Could not send that payment.', 'error');
  }
  await _svRenderHub(groupId, 'approvals');
}

/* ─── Asking for an investment ─────────────────────────────
   A withdrawal can be asked for with three prompts because a bank account is
   three short answers. A pool is not: a member choosing where the group's
   savings go needs to see the rate, the term and the minimum side by side.
   So this renders a form into the hub body rather than firing prompt()
   boxes, and Cancel puts the hub straight back.

   The amount asked for here is the POOL amount — what reaches the pool. The
   1% platform fee is charged on top, so the group wallet pays more than the
   figure the signatories approve; the form says so, because a signatory who
   thinks R10 000 leaves the wallet when R10 100 does has approved the wrong
   number. */
function raiseStokvelInvestment(groupId, poolId) {
  const pools = (PORTAL.pools || []).filter(p => p.status === 'open' && !_poolPastClose(p));
  if (!pools.length) {
    _svToast('There are no open pools to invest in right now.', 'error');
    return;
  }
  /* COMING FROM A NAMED POOL, the one they tapped is the one selected.
     Dropping somebody onto a list they have to find their choice in again
     is how a two-tap decision becomes a three-tap one with a mistake in
     the middle. A pool id that is not on offer is ignored rather than
     obeyed: the list is the authority on what can be asked for. */
  const want = pools.some(p => String(p.id) === String(poolId)) ? String(poolId) : '';
  _svFormShell(groupId, {
    icon: 'fa-seedling',
    title: 'Request an investment',
    intro: `This does not invest anything yet. It asks the signatories to approve
      this amount into this pool; once enough of them have, any member can place it.`,
    fields: `<label for="svInvPool" style="display:block;font-size:0.74rem;text-transform:uppercase;
          letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">Which pool</label>
      <select id="svInvPool" class="form-input" style="width:100%;margin-bottom:12px"
              onchange="_svInvRecalc()">
        ${pools.map(p => `<option value="${_esc(p.id)}"${
                  want && String(p.id) === want ? ' selected' : ''} data-min="${parseFloat(p.min_investment) || 0}"
                  data-term="${parseInt(p.term_months, 10) || 0}"
                  data-maturity="${_esc(String(p.maturity_date || '').slice(0, 10))}">
          ${_esc(p.name)} \u2014 ${(parseFloat(p.annual_rate) * 100).toFixed(1)}% over ${_esc(String(p.term_months))} months \u00b7 from ${Utils.rand(p.min_investment)}
        </option>`).join('')}
      </select>`
      + _svField('svInvAmount', 'How much should reach the pool', 'number', '',
                 'min="0" step="0.01" inputmode="decimal" oninput="_svInvRecalc()"')
      + `<div id="svInvNote" style="font-size:0.76rem;color:var(--text-muted);margin-bottom:12px"></div>`
      + `<div id="svInvLock" data-lock="${_esc(_svLockDate(groupId))}"
            style="font-size:0.76rem;color:#f59e0b;margin-bottom:12px"></div>`
      + _svField('svInvReason', 'What is it for? (optional)', 'text', '', 'maxlength="200"'),
    submit: `submitStokvelInvestment('${_esc(groupId)}')`,
    submitIcon: 'fa-paper-plane',
    submitLabel: 'Ask the signatories',
  });
  _svInvRecalc();
}

/* What the wallet actually pays, said out loud, and the pool's own minimum
   tested against the POOL amount — never against the wallet spend. */
function _svInvRecalc() {
  const sel  = document.getElementById('svInvPool');
  const note = document.getElementById('svInvNote');
  if (!sel || !note) return;
  _svInvLockNote(sel);
  const min = parseFloat(sel.selectedOptions[0] && sel.selectedOptions[0].dataset.min) || 0;
  const amt = parseFloat((document.getElementById('svInvAmount') || {}).value) || 0;
  if (!amt) {
    note.textContent = min > 0 ? `This pool takes ${Utils.rand(min)} or more.` : '';
    note.style.color = 'var(--text-muted)';
    return;
  }
  if (min > 0 && amt < min - 0.005) {
    note.textContent = `This pool takes ${Utils.rand(min)} or more, and ${Utils.rand(amt)} is under that.`;
    note.style.color = '#ef4444';
    return;
  }
  const spend = typeof svcWalletSpend === 'function' ? svcWalletSpend(amt) : amt;
  note.innerHTML = `${Utils.rand(amt)} reaches the pool. With the 1% platform fee on top,
    <strong>${Utils.rand(spend)}</strong> leaves the group wallet.`;
  note.style.color = 'var(--text-muted)';
}

/* A savings club locked until December that invests into an eighteen-month
   pool will not have the money back for its payout. Said before the
   request is raised, not discovered on payout day. The server says it
   again on the request itself, to every signatory. */
function _svLockDate(groupId) {
  const cached = _svCache(groupId) || {};
  const g = (cached.group && cached.group.data) || {};
  return String(g.lock_date || '').slice(0, 10);
}

function _svInvLockNote(sel) {
  const box = document.getElementById('svInvLock');
  if (!box) return;
  const lock = box.getAttribute('data-lock') || '';
  const opt = sel.selectedOptions[0];
  let maturity = (opt && opt.dataset.maturity) || '';
  const term = parseInt(opt && opt.dataset.term, 10) || 0;
  if (!maturity && term) {
    const d = new Date(); d.setMonth(d.getMonth() + term);
    maturity = d.toISOString().slice(0, 10);
  }
  box.innerHTML = (lock && maturity && maturity > lock)
    ? `<i class="fa-solid fa-triangle-exclamation"></i> This pool matures around ${_esc(maturity)},
       after the group&rsquo;s lock date of ${_esc(lock)}. The money will not be back in the
       wallet in time for a payout on that date.`
    : '';
}

async function submitStokvelInvestment(groupId) {
  const sel = document.getElementById('svInvPool');
  const amt = parseFloat(_svVal('svInvAmount'));
  if (!sel || !sel.value) { _svFormError('Choose a pool.'); return; }
  if (!(amt > 0))         { _svFormError('Enter how much should reach the pool.'); return; }
  const min = parseFloat(sel.selectedOptions[0] && sel.selectedOptions[0].dataset.min) || 0;
  if (min > 0 && amt < min - 0.005) {
    /* The live note under the amount already says this as it is typed.
       Repeating it under the form puts the same sentence on the screen
       twice, which reads as two problems. Point at the field instead. */
    const live = document.getElementById('svInvNote');
    _svFormError(live && live.textContent.indexOf(Utils.rand(min)) >= 0
      ? '' : `This pool takes ${Utils.rand(min)} or more.`);
    const el = document.getElementById('svInvAmount');
    if (el && el.focus) el.focus();
    return;
  }
  try {
    await API._fetch('POST', `stokvels/${groupId}/withdrawal-requests`, {
      kind: 'investment',
      amount: amt,
      pool_id: sel.value,
      reason: _svVal('svInvReason'),
    });
  } catch (err) {
    _svFormError(err.message || 'Could not raise that request.');
    return;
  }
  _svToast('Request raised. The signatories have been asked to approve it.', 'success');
  await _svRenderHub(groupId, 'approvals');
}

/* ─── Placing an approved investment ────────────────────────
   The marketplace is the same marketplace for a stokvel as for anybody else,
   so confirmInvestment() has to find the authority the signatories approved
   and send its id with the investment. The server will not take the
   investment without one — see the gate in routes/tables.js — and matches
   the amount and the pool itself, so this only has to pick the right row and
   say plainly what is missing when there is no right row.

   Lives here, in the shared core, because the marketplace exists twice: once
   in portal/js/portal.js and once in mobile/src/js/portal.js. A copy in each
   is a copy that drifts. */
async function stokvelInvestAuthority(subAccountId, poolId, poolAmount) {
  const cents = v => Math.round((parseFloat(v) || 0) * 100);
  const want  = cents(poolAmount);
  let res;
  try {
    res = await API._fetch('GET', `stokvels/${subAccountId}/withdrawal-requests`);
  } catch (err) {
    return { error: 'Could not check this group\u2019s approvals. ' + (err.message || '') };
  }
  /* LIVE, not pending. An authority the signatories have carried reads
     'approved' and is exactly the one that can be spent — see
     _svAuthorityLive. Filtering on 'pending' meant the one authority that
     could place this investment was the one row never considered. */
  const forPool = ((res && res.data) || []).filter(r =>
    r.kind === 'investment' && _svAuthorityLive(r) &&
    String(r.pool_id || '') === String(poolId));

  const exact = forPool.find(r => r.satisfied && cents(r.amount) === want);
  if (exact) return { authority_id: exact.id };

  const ready = forPool.filter(r => r.satisfied);
  if (ready.length) {
    return { error: `The signatories approved ${Utils.rand(ready[0].amount)} into this pool, not `
      + `${Utils.rand(poolAmount)}. Invest the approved amount, or ask them to approve this one.` };
  }
  const waiting = forPool.find(r => cents(r.amount) === want) || forPool[0];
  if (waiting) {
    return { error: `This is still waiting on the signatories — ${waiting.approvals} of `
      + `${waiting.required} have approved it.` };
  }
  return { error: 'A group investment needs the signatories to approve it first. '
    + 'Open the group, request an investment into this pool, and place it once they have.' };
}

/* ─── Changing the mandate ───────────────────────────────────
   Who signs, how many must agree, and the date the money is locked until.
   The group proposes; the signatories approve it to the quorum, exactly as
   they approve money, and it takes effect the moment the last approval
   lands. The roster comes from what the workspace already loaded, so the
   choices are people, never ids to type. */
function raiseStokvelMandateChange(groupId) {
  const cached  = _svCache(groupId) || {};
  const g       = (cached.group && cached.group.data) || {};
  const roster  = ((cached.members && cached.members.data) || []).filter(m => m.status === 'active');
  const name    = m => _esc(`${m.first_name || ''} ${m.last_name || ''}`.trim() || 'A member');
  const sigs    = roster.filter(m => m.is_signatory);
  const others  = roster.filter(m => !m.is_signatory);
  const opt     = (list, none) => `<option value="">${none}</option>`
    + list.map(m => `<option value="${_esc(m.investor_id)}">${name(m)}</option>`).join('');
  const sel = (id, label, list, none) => `<label for="${id}" style="display:block;font-size:0.74rem;
      text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);margin-bottom:4px">${label}</label>
    <select id="${id}" class="form-input" style="width:100%;margin-bottom:12px">${opt(list, none)}</select>`;
  _svFormShell(groupId, {
    icon: 'fa-pen-nib',
    title: 'Change the mandate',
    intro: `This changes nothing yet. It asks the signatories to approve the change, to the same
      ${_esc(String(g.stokvel_quorum || 2))} approvals the group needs to move money, and it takes effect
      as soon as they have. A signatory cannot vote on their own removal.`,
    fields: sel('svMcAdd', 'Make a signatory (optional)', others, 'Nobody')
      + sel('svMcRemove', 'Remove a signatory (optional)', sigs, 'Nobody')
      + _svField('svMcQuorum', `Approvals needed (now ${_esc(String(g.stokvel_quorum || '—'))})`, 'number',
                 'At least 2, and no more than the number of signatories.', 'min="2" step="1" inputmode="numeric"')
      + _svField('svMcLock', `Lock the money until (now ${g.lock_date ? _esc(String(g.lock_date).slice(0, 10)) : 'no date'})`,
                 'date', 'Nothing can be paid out of the group wallet before this date.', '')
      + (g.lock_date ? `<label style="display:flex;gap:8px;align-items:center;font-size:0.82rem;margin-bottom:12px">
          <input type="checkbox" id="svMcClear"> Remove the lock date</label>` : '')
      + _svField('svMcReason', 'Why? (optional)', 'text', '', 'maxlength="200"'),
    submit: `submitStokvelMandateChange('${_esc(groupId)}')`,
    submitIcon: 'fa-paper-plane',
    submitLabel: 'Ask the signatories',
  });
}

async function submitStokvelMandateChange(groupId) {
  const clearEl = document.getElementById('svMcClear');
  const body = {
    kind: 'mandate',
    add_signatory:    _svVal('svMcAdd') || null,
    remove_signatory: _svVal('svMcRemove') || null,
    quorum:           _svVal('svMcQuorum') ? parseInt(_svVal('svMcQuorum'), 10) : null,
    lock_date:        _svVal('svMcLock') || null,
    clear_lock:       !!(clearEl && clearEl.checked),
    reason:           _svVal('svMcReason'),
  };
  if (!body.add_signatory && !body.remove_signatory && body.quorum === null && !body.lock_date && !body.clear_lock) {
    return _svFormError('Choose what should change.');
  }
  try {
    await API._fetch('POST', `stokvels/${groupId}/withdrawal-requests`, body);
    _svToast('Proposed. The signatories have been asked to approve the change.', 'success');
  } catch (err) {
    return _svFormError(err.message || 'Could not propose that change.');
  }
  await _svRenderHub(groupId, 'approvals');
}

async function voteStokvelRequest(groupId, requestId, decision) {
  if (decision === 'reject' && !await _svConfirm('It cannot be out-voted afterwards. The group would have to raise it again.',
      { title: 'Reject this request?', confirmLabel: 'Reject' })) return;
  try {
    const res = await API._fetch('POST',
      `stokvels/${groupId}/withdrawal-requests/${requestId}/vote`, { decision });
    _svToast(res.data.applied
      ? 'Approved — the change to the mandate is now in force.'
      : res.data.satisfied
      ? 'Approved — the mandate is satisfied.'
      : `Recorded. ${res.data.approvals} of ${res.data.required}.`, 'success');
    await _svRenderHub(groupId);
  } catch (err) {
    _svToast(err.message || 'Could not record that vote.', 'error');
  }
}
