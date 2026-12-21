/**
 * SV Capital — Capacitor native bridge
 * Uses window.Capacitor global API (no bundler needed).
 * Loaded only when window.__SVC_NATIVE__ === true.
 */
(function () {
  if (!window.__SVC_NATIVE__) return;

  /* ── Prevent Android WebView scroll-position restoration ──────────
     Android WebView saves and restores the page scroll position across
     WebView navigations. On the native app this makes the page start
     scrolled down (top content invisible = blank white area). Setting
     scrollRestoration to 'manual' hands full control back to portal.js
     which calls window.scrollTo(0,0) after every navigate(). */
  if (history.scrollRestoration) history.scrollRestoration = 'manual';

  /* ── Kill any service worker (native app must never use one) ──────
     A previously-registered service worker (from /portal/sw.js) caches
     JS/CSS with a cache-first strategy. In the native app this serves
     STALE assets — code/style updates never take effect — and the
     cache-vs-network race makes content flash then disappear. Unregister
     every SW and delete all caches so the app always runs the freshly
     bundled assets. Runs before the Capacitor guard so it executes even
     if a plugin is unavailable. */
  try {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations()
        .then(regs => regs.forEach(r => r.unregister()))
        .catch(() => {});
    }
    if (window.caches && caches.keys) {
      caches.keys().then(keys => keys.forEach(k => caches.delete(k))).catch(() => {});
    }
  } catch (_) {}

  /* ── A copy of the session that should not be there ───────────────
     Builds up to 95 wrote the session token and the user's details into
     `svc_bio_token` at sign-in, for a biometric sign-in that was never
     built. Nothing read it and signing out left it behind. The sign-in page
     no longer writes it; this removes the copy an earlier build left on a
     phone that has since been updated. */
  try { localStorage.removeItem('svc_bio_token'); } catch (_) {}

  /* ── Links to pages the bundle does not carry ─────────────────────
     The app ships five pages: the portal, sign-in, sign-up, password reset
     and a redirect. Everything else on the site — the terms, the POPIA and
     PAIA pages, the group constitution and investment policy templates, the
     notice fund's explainer — lives on the web only, and the shared portal
     code links to them the way a web page does: href="../terms.html".

     Inside the app that resolves against https://localhost (Android) or
     capacitor://localhost (iOS), to a file that is not there. The link opens
     nothing, and says nothing. Sign-up's "I agree to the terms" was one of
     them.

     Fixed HERE rather than at each link, because the links are written by
     people working on the web portal who have no reason to think about the
     app, and the next one will be written the same way. Any same-origin link
     to an .html page that is not one of the bundled ones is sent to the
     public site instead, at the moment it is tapped.

     BUNDLED_PAGES must match what build.js actually puts in www/ — a page
     added to the bundle but not to this list would be sent to the web when
     it is sitting right here. check-app-external-links holds the two
     together. */
  const BUNDLED_PAGES = ['/', '/index.html', '/login.html', '/signup.html',
                         '/reset-password.html', '/portal/', '/portal/index.html'];
  const PUBLIC_SITE = 'https://platform.svcapital.co.za';

  function publicUrlFor(rawHref, base) {
    const raw = String(rawHref || '').trim();
    if (!raw) return null;
    let u;
    try { u = new URL(raw, base); } catch (_) { return null; }
    let here;
    try { here = new URL(base); } catch (_) { return null; }
    /* Already going somewhere else — Paystack, WhatsApp, a mailto: or tel:
       link, the public site itself. Not this function's business, and this
       one comparison is what turns all of them away: there is no separate
       list of schemes to keep up to date.

       Compared by scheme and host, NOT by .origin: on iOS the app is served
       from capacitor://localhost, and the origin of every non-http scheme is
       the string "null" — so whatsapp://send and capacitor://localhost would
       have compared equal and a deep link into another app been "rescued". */
    if (u.protocol !== here.protocol || u.host !== here.host) return null;
    if (!/\.html?$/i.test(u.pathname)) return null;
    if (BUNDLED_PAGES.indexOf(u.pathname) !== -1) return null;
    return PUBLIC_SITE + u.pathname + u.search + u.hash;
  }

  document.addEventListener('click', function (e) {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    const out = publicUrlFor(a.getAttribute('href'), window.location.href);
    if (!out) return;
    /* Rewritten on the element, in the capture phase, so the tap that is
       already under way follows the new address. _blank hands it to the
       device's browser where the WebView does that, which keeps the app
       where it was for when they come back. */
    a.setAttribute('href', out);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener');
  }, true);

  if (!window.Capacitor) return;

  const P = window.Capacitor.Plugins;

  /* ── Status bar ─────────────────────────────────── */
  async function initStatusBar() {
    if (!P.StatusBar) return;
    const isDark = !!(document.body && document.body.classList.contains('dark-mode'));
    await P.StatusBar.setStyle({ style: isDark ? 'DARK' : 'LIGHT' });
    // overlay:true = WebView extends behind status bar (edge-to-edge).
    // Android 15 enforces edge-to-edge regardless of overlay:false, so using
    // true makes our intent explicit. The topbar CSS uses env(safe-area-inset-top)
    // for padding; we probe below in case Capacitor doesn't propagate the inset.
    await P.StatusBar.setOverlaysWebView({ overlay: true }).catch(() => {});
    // Probe: measure if env(safe-area-inset-top) is reporting the real inset.
    // On some Capacitor/Android builds it returns 0 even when the WebView is behind
    // the status bar. In that case we fall back to a hardcoded 28px via CSS var.
    requestAnimationFrame(() => {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;top:env(safe-area-inset-top,0px);left:0;width:0;height:0;pointer-events:none;visibility:hidden;z-index:-9999';
      document.documentElement.appendChild(probe);
      const envInset = probe.getBoundingClientRect().top;
      probe.remove();
      // If env() returned a real inset, clear the fallback variable.
      // If env() returned 0 (broken), set 28px fallback (typical Android status bar).
      document.documentElement.style.setProperty(
        '--native-sb-h',
        envInset > 1 ? '0px' : '28px'
      );
    });
  }

  function syncStatusBar() {
    if (!P.StatusBar) return;
    const isDark = !!(document.body && document.body.classList.contains('dark-mode'));
    P.StatusBar.setStyle({ style: isDark ? 'DARK' : 'LIGHT' }).catch(() => {});
    P.StatusBar.setBackgroundColor({ color: isDark ? '#0f1623' : '#ffffff' }).catch(() => {});
  }

  /* ── Splash screen ──────────────────────────────── */
  async function hideSplash() {
    if (!P.SplashScreen) return;
    await P.SplashScreen.hide({ fadeOutDuration: 300 });
  }

  /* ── Network monitoring ─────────────────────────── */
  async function initNetwork() {
    if (!P.Network) return;
    const status = await P.Network.getStatus();
    if (!status.connected) showOfflineBanner();
    P.Network.addListener('networkStatusChange', s => {
      if (!s.connected) showOfflineBanner();
      else hideOfflineBanner();
    });
  }

  function showOfflineBanner() {
    let el = document.getElementById('_nativeOfflineBanner');
    if (!el) {
      el = document.createElement('div');
      el.id = '_nativeOfflineBanner';
      el.style.cssText = [
        'position:fixed', 'top:0', 'left:0', 'right:0', 'z-index:9999',
        'background:#ef4444', 'color:#fff', 'font-size:13px', 'font-weight:600',
        'text-align:center', 'padding:8px', 'letter-spacing:0.02em',
      ].join(';');
      el.textContent = 'No internet connection';
      document.body.prepend(el);
    }
    el.style.display = 'block';
  }

  function hideOfflineBanner() {
    const el = document.getElementById('_nativeOfflineBanner');
    if (el) el.style.display = 'none';
  }

  /* ── Push Notifications ─────────────────────────── */
  async function initPush() {
    if (!P.PushNotifications) return;
    // Guard: only register push from the main portal page (index.html).
    // native.js is also loaded on login.html / signup.html so the API base
    // URL is available there, but calling register() on those pages and then
    // resolving the Android permission dialog before the portal WebView is
    // fully initialised causes a native crash. #view-overview only exists
    // in index.html, so this check is a reliable portal-page guard.
    if (!document.getElementById('view-overview')) return;

    // De-duplicate: native.js is re-executed on every WebView navigation
    // (login → portal redirect → index.html). Only register once per process.
    if (window.__SVC_PUSH_REGISTERED__) return;
    window.__SVC_PUSH_REGISTERED__ = true;

    try {
      let perm = await P.PushNotifications.checkPermissions();
      if (perm.receive === 'prompt') {
        perm = await P.PushNotifications.requestPermissions();
      }
      if (perm.receive !== 'granted') return;

      await P.PushNotifications.register();

      P.PushNotifications.addListener('registration', async token => {
        try {
          const apiBase = window.__SVC_API_BASE__ || '/api/';
          const authToken = localStorage.getItem('svc_token');
          if (!authToken) return;
          await fetch(`${apiBase}investors/push-token`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${authToken}`,
            },
            body: JSON.stringify({ token: token.value, platform: window.Capacitor.getPlatform() }),
          });
        } catch (_) {}
      });

      P.PushNotifications.addListener('registrationError', err => {
        console.warn('[push] Registration error:', err.error);
        // Reset flag so registration can be retried next session
        window.__SVC_PUSH_REGISTERED__ = false;
      });

      P.PushNotifications.addListener('pushNotificationReceived', notification => {
        if (window.Toast) {
          window.Toast.info(notification.title || notification.body || 'New notification');
        }
      });

      P.PushNotifications.addListener('pushNotificationActionPerformed', action => {
        const data = action.notification?.data || {};

        /* THE URL IS THE CARRIER, on this channel as on the web. FCM puts
           what the server sent in data.url, so the app parses the same
           string the browser does rather than needing a field of its own —
           one place decides where a notification points.

           Given 500ms for the same reason the view branch below is: a tap
           can arrive before the portal has finished booting. */
        if (data.url && String(data.url).includes('?')) {
          setTimeout(() => {
            if (typeof window.svcOpenDeepLink === 'function') {
              window.svcOpenDeepLink(data.url);
            }
          }, 500);
          return;
        }

        const view = data.view || data.section || data.tab;
        if (view && window.navigate) {
          setTimeout(() => { if (window.navigate) navigate(view); }, 500);
        }
      });
    } catch (e) {
      // Firebase / FCM not configured or not available on this device/emulator.
      // Reset so it can be retried after google-services.json is added.
      window.__SVC_PUSH_REGISTERED__ = false;
      console.warn('[push] Push notifications unavailable (is google-services.json present?):', e.message || e);
    }
  }

  /* ── Haptic feedback ────────────────────────────── */
  function initHaptics() {
    if (!P.Haptics) return;

    // Selection-style feedback for navigation, filters, toggles & choices —
    // a light "tick" that feels like moving between options.
    const SELECTION = '.mbn-item, .tab-btn, .txn-pill, .survey-opt, .gift-preset, ' +
                      '.sa-type-btn, .faq-quick-q, .level-step, #marketRiskSelect';
    // Impact-style feedback for actionable buttons — a firmer confirmation tap.
    const IMPACT = '.btn--primary, .btn--gold, .btn--success, .btn--secondary, ' +
                   '.sad-action-btn, .sad-upload-btn, .doc-card__btn, .support-quick, ' +
                   '.quest-claim-btn, .survey-submit-btn, .sa-card__actions .btn, ' +
                   '.support-hero__actions a, .maturity-card .btn';

    document.addEventListener('click', e => {
      const t = e.target;
      if (t.closest(SELECTION)) {
        P.Haptics.selectionStart().catch(() =>
          P.Haptics.impact({ style: 'LIGHT' }).catch(() => {})
        );
        return;
      }
      if (t.closest(IMPACT)) {
        P.Haptics.impact({ style: 'LIGHT' }).catch(() => {});
      }
    }, true);
  }

  /* ── Back-button (Android) ──────────────────────── */
  function initBackButton() {
    if (!P.App) return;
    P.App.addListener('backButton', ({ canGoBack }) => {
      // Dismiss tour overlay — Android back is the natural dismiss gesture.
      const tour = document.getElementById('tourOverlay');
      if (tour && tour.style.display === 'block') {
        if (window.skipTour) window.skipTour();
        return;
      }
      const modal = document.querySelector('.modal--open, .modal[style*="flex"]');
      if (modal) {
        if (window.Modal) Modal.closeAll();
        return;
      }
      if (!canGoBack) P.App.exitApp();
    });
  }

  /* ── App lifecycle ──────────────────────────────── */
  function initAppLifecycle() {
    if (!P.App) return;
    P.App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        // Silently refresh data when the app comes back from background.
        // _refreshWalletUI is synchronous (no .catch needed); call it only after
        // loadPortalData has fresh data — so only loadPortalData is called here.
        if (window.loadPortalData) loadPortalData().catch(() => {});
      }
    });

    P.App.addListener('appUrlOpen', data => {
      const url = new URL(data.url);
      const view = url.pathname.replace(/^\/+/, '').split('/')[0];
      if (view && window.navigate) navigate(view);
    });
  }

  /* ── Dark-mode status bar sync ──────────────────── */
  function initDarkModeSync() {
    if (!document.body) return;
    // Observe body class changes triggered by toggleDarkMode()
    const observer = new MutationObserver(() => syncStatusBar());
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  /* ── Scroll-to-top when tapping already-active tab ── */
  function initNavScrollToTop() {
    document.addEventListener('click', e => {
      const item = e.target.closest('.mbn-item');
      if (!item || !item.classList.contains('active')) return;
      const content = document.querySelector('.page-content');
      if (content) content.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  /* ── Loading cover ──────────────────────────────── */
  // In native mode the Capacitor SplashScreen (a true native overlay, not a
  // WebView div) covers the app while data loads. We hide it here after data
  // is ready. Using a native overlay avoids the Android WebView GPU compositing
  // bug where removing a position:fixed WebView element leaves content blank.

  // Force Android WebView to re-composite the MAIN (non-fixed) content layer.
  // ROOT CAUSE of the persistent white-content bug: the splash is configured
  // immersive/fullscreen, so while it is up Android does not draw the occluded
  // WebView surface. When the splash is removed, the compositor repaints the
  // fixed-position layers (topbar, bottom nav, drawer) — each on its own
  // compositing surface — but can leave the main scrolling content layer at the
  // window clear colour (solid white). Setting display:block on an already-block
  // view (what the old watchdog did) is a no-op and never invalidates that layer.
  // Toggling the scroller's display off→on forces a real relayout + repaint, so
  // the content layer is rebuilt and actually painted to screen.
  function _forceContentRepaint() {
    const pc = document.querySelector('.page-content');
    if (!pc) return;
    pc.style.display = 'none';
    // Read a layout property to force a synchronous reflow between the two writes.
    void pc.offsetHeight;
    pc.style.display = '';   // restore CSS default (<main> → block)
  }

  function _hideCover() {
    // Reset viewport scroll to top before revealing content.
    // window.scrollTo is the correct API — body.scrollTop is a no-op when body
    // is not the scroll container. Double-call: once now, once after next frame
    // in case Android WebView restores scroll position asynchronously.
    window.scrollTo(0, 0);
    requestAnimationFrame(() => { window.scrollTo(0, 0); });
    // Hide the native splash screen — this is the primary loading cover.
    hideSplash().catch(() => {});
    // Re-composite the content layer once the splash surface is removed. The
    // splash fades over ~300ms (fadeOutDuration), so repaint on the next frame
    // and again after the fade completes to defeat the blank-white content bug.
    requestAnimationFrame(_forceContentRepaint);
    setTimeout(_forceContentRepaint, 350);
    setTimeout(_forceContentRepaint, 650);
    // Also clear any legacy _nativeCover div (no-op when div is already hidden).
    const cover = document.getElementById('_nativeCover');
    if (cover) { cover.style.display = 'none'; setTimeout(() => { try { cover.remove(); } catch (_) {} }, 50); }
  }

  /* Expose globally so portal.js calls this after loadPortalData() resolves */
  window.__SVC_HIDE_COVER = _hideCover;

  /* Safety fallback: if portal.js never calls __SVC_HIDE_COVER (e.g. auth
     redirect, load failure), hide the splash after 12 s so the app isn't
     stuck on a splash screen forever. Railway cold-starts can take 5-8 s. */
  setTimeout(_hideCover, 12000);

  /* ── Keyboard-aware chrome (iOS + Android) ──────────
     When the soft keyboard opens, the visual viewport shrinks. A fixed
     bottom nav would otherwise float directly above the keyboard, which
     looks broken. We detect the shrink via the visualViewport API (no
     native plugin required — works on both platforms) and toggle a
     body class so CSS can slide the bottom nav out of the way and free
     up vertical space for the focused field. */
  function initKeyboardAware() {
    const vv = window.visualViewport;
    if (!vv) return;
    let baseline = vv.height;
    const onResize = () => {
      // A drop of >150px from the tallest seen height means the keyboard is up.
      baseline = Math.max(baseline, vv.height);
      const keyboardOpen = (baseline - vv.height) > 150;
      document.body.classList.toggle('keyboard-open', keyboardOpen);
    };
    vv.addEventListener('resize', onResize);
    // Reset baseline on orientation change so the threshold stays accurate.
    window.addEventListener('orientationchange', () => {
      setTimeout(() => { baseline = vv.height; document.body.classList.remove('keyboard-open'); }, 300);
    });
  }

  /* ── Init ───────────────────────────────────────── */
  async function init() {
    // Each plugin is wrapped independently — one failure must not block others.
    await initStatusBar().catch(e => console.warn('[native] StatusBar init failed:', e));
    await initNetwork().catch(e => console.warn('[native] Network init failed:', e));
    try { initHaptics();        } catch (e) { console.warn('[native] Haptics init failed:', e); }
    try { initKeyboardAware();  } catch (e) { console.warn('[native] KeyboardAware init failed:', e); }
    try { initDarkModeSync();   } catch (e) { console.warn('[native] DarkModeSync init failed:', e); }
    try { initNavScrollToTop(); } catch (e) { console.warn('[native] NavScrollToTop init failed:', e); }
    try { initBackButton();     } catch (e) { console.warn('[native] BackButton init failed:', e); }
    try { initAppLifecycle();   } catch (e) { console.warn('[native] AppLifecycle init failed:', e); }
    await initPush().catch(e => console.warn('[native] Push init failed:', e));

    // NOTE: hideSplash() is intentionally NOT called here.
    // The native SplashScreen stays visible until portal.js calls
    // window.__SVC_HIDE_COVER() after loadPortalData() resolves.
    // This ensures the WebView has fully rendered before the splash fades,
    // preventing the blank-screen compositing bug on Android.

    console.log('[native] SV Capital native bridge initialised');
  }

  // Run init only once the DOM (document.body) exists. native.js may be loaded
  // from <head>, in which case document.body is still null on first execution —
  // reading document.body.classList there throws and aborts status-bar / safe-area
  // setup, leaving the topbar clipped behind the system status bar.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
