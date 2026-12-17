/* ═══════════════════════════════════════════════
   SV CAPITAL — Main JavaScript
   ═══════════════════════════════════════════════ */

'use strict';

/* ─── The retired root service worker leaves quietly ────────────────────
   The root sw.js cached every document cache-first, including the admin
   shell — a browser could be served week-old portal HTML with no
   revalidation — and nothing registered it any more. A worker already
   installed on somebody's phone does not vanish because the file is gone
   from the repository: it keeps serving its cache until its scope is
   unregistered. This shim, on every page that loads main.js, finds a
   controlling worker whose script was the root /sw.js and unregisters it.
   The portal's and the fund console's own workers (/portal/sw.js,
   /fund/sw.js) are push workers and are left alone. */
if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
  navigator.serviceWorker.getRegistrations().then(regs => {
    for (const r of regs) {
      const u = String((r.active && r.active.scriptURL) || '');
      if (u.endsWith('/sw.js') && !u.includes('/portal/') && !u.includes('/fund/')) {
        r.unregister().catch(() => {});
      }
    }
  }).catch(() => {});
}

/* ─── Investment Products Data ─── */
const PRODUCTS = {
  cattle: {
    name: 'Cattle Investment',
    rate: 0.1483,
    minInvest: 500,
    term: 12,
    termUnit: 'months',
    termYears: 1,
    icon: 'fa-cow',
    color: '#fec24f',
    partner: 'Beefcor',
    infoItems: [
      { label: 'Partner', value: 'Beefcor Feedlot' },
      { label: 'Sector', value: 'Agriculture' },
      { label: 'Benchmark', value: '13.00% p.a.' },
      { label: 'Perf. Fee', value: '20% above benchmark' },
      { label: 'Pool Type', value: 'Time-based pool' },
    ]
  },
  solar7: {
    name: 'Solar Investment (7yr)',
    rate: 0.2140,
    minInvest: 10000,
    term: 84,
    termUnit: 'months',
    termYears: 7,
    icon: 'fa-solar-panel',
    color: '#4CAF50',
    partner: 'The Solar Experts',
    infoItems: [
      { label: 'Partner', value: 'The Solar Experts' },
      { label: 'Sector', value: 'Energy' },
      { label: 'Location', value: 'Cape Town, SA' },
      { label: 'Returns', value: 'Annual payouts' },
      { label: 'Capital', value: 'End of term' },
    ]
  },
  solar5: {
    name: 'Solar Investment (5yr)',
    rate: 0.0641,
    minInvest: 10000,
    term: 60,
    termUnit: 'months',
    termYears: 5,
    icon: 'fa-solar-panel',
    color: '#4CAF50',
    partner: 'The Solar Experts',
    infoItems: [
      { label: 'Partner', value: 'The Solar Experts' },
      { label: 'Sector', value: 'Energy' },
      { label: 'Location', value: 'Cape Town, SA' },
      { label: 'Returns', value: 'Annual payouts' },
      { label: 'Capital', value: 'End of term' },
    ]
  },
  solar6: {
    name: 'Solar Investment (6yr)',
    rate: 0.1390,
    minInvest: 10000,
    term: 72,
    termUnit: 'months',
    termYears: 6,
    icon: 'fa-solar-panel',
    color: '#4CAF50',
    partner: 'The Solar Experts',
    infoItems: [
      { label: 'Partner', value: 'The Solar Experts' },
      { label: 'Sector', value: 'Energy' },
      { label: 'Location', value: 'Cape Town, SA' },
      { label: 'Returns', value: 'Annual payouts' },
      { label: 'Capital', value: 'End of term' },
    ]
  },
  short: {
    name: 'Short-Term Investment',
    rate: 0.1392,
    minInvest: 1000,
    term: 5,
    termUnit: 'months',
    termYears: 5/12,
    icon: 'fa-bolt',
    color: '#656565',
    partner: 'MoolaLend',
    infoItems: [
      { label: 'Partner', value: 'MoolaLend Pty Ltd' },
      { label: 'Sector', value: 'Credit' },
      { label: 'Focus', value: 'SMME Finance' },
      { label: 'Benchmark', value: '12.00% p.a.' },
      { label: 'Pool Type', value: 'Time-based pool' },
    ]
  },
};

/* ─── Partner info profiles ─── */
const _pipEsc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const _pipSafeUrl = u => (typeof u === 'string' && /^https?:\/\//i.test(u)) ? u : '#';
const PARTNER_PROFILES = {
  'Beefcor': {
    tagline: 'Producers of quality cattle since 1973',
    profile: 'Beefcor is a vertically integrated South African cattle feedlot founded in 1973, marketing over 70,000 cattle per year. They manage the full value chain from livestock procurement to branded beef in retail stores. Beefcor hosts SA\'s first commercially viable biogas plant at their Bronkhorstspruit facility.',
    website: 'https://www.beefcor.com',
    youtubeId: 'mTIcSDeggtQ',
  },
  'MoolaLend': {
    tagline: "SA's receivables finance platform for registered businesses",
    profile: 'MoolaLend is a South African receivables finance platform for registered businesses. Apply online and our automated risk engine vets your invoice instantly — strong applications are pre-approved on the spot, our team confirms funding shortly after, and the balance is released once your customer settles the invoice.',
    website: 'https://portal.moolalend.co.za/',
  },
  'The Solar Experts': {
    tagline: 'Cape Town\'s trusted solar design & installation specialists',
    profile: 'The Solar Experts is a Somerset West-based solar energy company with over 612 completed installations across the Western Cape since 2019. They serve residential and commercial clients with systems from 5 kW to 250 kW, handled entirely by in-house electrical staff.',
    website: 'https://thesolarexperts.co.za',
  },
  'OnFleet': {
    tagline: 'Rent to Own. Ride. Earn. Own.',
    profile: 'OnFleet Africa runs South Africa\'s leading rent-to-own delivery motorcycle programme. Riders with no deposit access a bike for R650–R850/week and own it outright after 18 months — with free monthly servicing included. Around 60% of riders re-enter a new contract at the 18-month mark, renting out their first bike for additional income.',
    website: 'https://portal.onfleet.africa',
  },
};

function _showPartnerModal(name) {
  const p = PARTNER_PROFILES[name];
  if (!p) return;
  document.getElementById('pip-modal')?.remove();
  const vid = p.youtubeId ? `<a href="https://www.youtube.com/watch?v=${p.youtubeId}" target="_blank" rel="noopener" style="display:block;position:relative;border-radius:10px;overflow:hidden;margin-bottom:14px;text-decoration:none"><img src="https://img.youtube.com/vi/${p.youtubeId}/mqdefault.jpg" style="width:100%;display:block" loading="lazy"><span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.4)"><i class="fa-solid fa-play" style="font-size:2rem;color:#fff"></i></span></a>` : '';
  const el = document.createElement('div');
  el.id = 'pip-modal';
  el.innerHTML = `<div id="pip-modal-bd" style="position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:99998;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(6px)"><div style="background:#1c1c1e;border:1px solid rgba(255,255,255,.15);border-radius:18px;padding:24px 22px;max-width:360px;width:100%;position:relative;max-height:88vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,.8)"><button onclick="document.getElementById('pip-modal').remove()" style="position:absolute;top:14px;right:14px;background:rgba(255,255,255,.1);border:none;border-radius:50%;width:30px;height:30px;cursor:pointer;color:rgba(255,255,255,.8);display:flex;align-items:center;justify-content:center;font-size:.9rem;line-height:1"><i class="fa-solid fa-xmark"></i></button><div style="font-weight:700;font-size:1.05rem;color:#fff;margin-bottom:3px;padding-right:36px">${_pipEsc(name)}</div><div style="font-size:.75rem;color:#eda5ff;margin-bottom:14px;line-height:1.45">${_pipEsc(p.tagline)}</div>${vid}<p style="font-size:.8rem;color:rgba(255,255,255,.8);line-height:1.65;margin:0 0 16px">${_pipEsc(p.profile)}</p><a href="${_pipSafeUrl(p.website)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:7px;font-size:.8rem;color:#eda5ff;text-decoration:none;border:1px solid rgba(237,165,255,.3);border-radius:20px;padding:7px 16px"><i class="fa-solid fa-arrow-up-right-from-square"></i> Visit website</a></div></div>`;
  document.body.appendChild(el);
  document.getElementById('pip-modal-bd').addEventListener('click', e => { if (e.target === e.currentTarget) el.remove(); });
  const _onKey = e => { if (e.key === 'Escape') { el.remove(); document.removeEventListener('keydown', _onKey); } };
  document.addEventListener('keydown', _onKey);
}

function _partnerInfoBtn(name) {
  if (!PARTNER_PROFILES[name]) return '';
  return `<button type="button" onclick="_showPartnerModal('${_pipEsc(name)}')" aria-label="About ${_pipEsc(name)}" style="background:none;border:none;cursor:pointer;padding:0 4px;color:inherit;opacity:.55;font-size:.85em;vertical-align:middle;line-height:1;transition:color .15s,opacity .15s" onmouseenter="this.style.color='#eda5ff';this.style.opacity='1'" onmouseleave="this.style.color='';this.style.opacity='.55'"><i class="fa-solid fa-circle-info"></i></button>`;
}

function _partnerNameLink(name, display) {
  if (!PARTNER_PROFILES[name]) return _pipEsc(display || name);
  return `<span onclick="_showPartnerModal('${_pipEsc(name)}')" style="cursor:pointer;text-decoration:underline;text-decoration-style:dotted;text-underline-offset:2px" onmouseenter="this.style.color='#eda5ff'" onmouseleave="this.style.color=''">${_pipEsc(display || name)}</span>`;
}

/* ─── FAQ Data ─── */
const FAQ_DATA = {
  general: [
    {
      q: 'Who owns and runs SV Capital?',
      a: 'SV Capital is a South African alternative investment platform founded by experienced finance professionals with deep expertise in chartered accounting and financial strategy. Our mission is simple: democratise access to real, asset-backed investments for every South African, from R500.'
    },
    {
      q: 'How do I get started?',
      a: 'Sign up on the SV Capital app (available on Apple App Store and Google Play), complete your FICA verification (takes under 5 minutes), fund your wallet via EFT or instant payment, and choose an open investment pool. That\'s it.'
    },
    {
      q: 'Do you have a mobile app?',
      a: 'Yes! The SV Capital app is available on both the Apple App Store and Google Play Store. It gives you real-time visibility into your portfolio, pool progress, and payout tracking — all from your phone.'
    },
    {
      q: 'What fees does SV Capital charge?',
      a: 'A platform fee of 1% of your investment amount is charged once, at the time you invest. It covers running the platform — account administration, payment processing, reporting and support. The amount you enter when investing is the total that leaves your wallet: if you apply R1 010, then R1 000 goes into the pool and R10 is the platform fee. It shows as a separate fee line on your transaction history. No platform fee is charged when a matured investment is reinvested — the full matured amount rolls over. Each product also carries its own fees, set out in clause 9 of the Terms of Use.'
    },
    {
      q: 'Can I withdraw my funds early?',
      a: 'Early withdrawals are not permitted. Your funds are locked in until the end of the investment term. If you\'re unsure about committing, you can store funds in your wallet until you\'re ready. At maturity, you have multiple payout options including reinvest, partial payout, or full withdrawal.'
    }
  ],
  products: [
    {
      q: 'What investment products are available?',
      a: 'SV Capital currently offers three investment products: Cattle Investment (12 months, min R500), Solar Investment (5, 6, or 7-year terms, min R10,000), and Short-Term Investment (5 months, min R1,000).'
    },
    {
      q: 'Do I own the cattle or solar panels?',
      a: 'No — you own a percentage stake in an investment pool, not the physical asset directly. For cattle, you share ownership of a herd with other investors proportional to your investment. For solar, ownership of the panels transfers to the property at end of term. This structure allows diversified, professionally managed investments from accessible minimums.'
    },
    {
      q: 'What happens when my investment matures?',
      a: 'Before 5:00 PM on the last day of your investment term, you must submit a maturity instruction via the SV Capital platform. Options are: Reinvest (same product), Switch Products (another open pool), Payout Custom (partial withdrawal + reinvest), Payout Return (only returns paid out), or Payout All (full capital + returns withdrawn). If no instruction is received, funds are automatically reinvested.'
    },
    {
      q: 'What is the cattle 99% guarantee?',
      a: 'Our partner Beefcor guarantees 99% of the cattle herd. This means if one cow in a herd of 100 dies, it\'s considered industry norm and absorbed. Any losses above 1% are reimbursed by Beefcor — a testament to their experience and confidence in their feedlot operations.'
    },
    {
      q: 'Can I switch pools after investing?',
      a: 'No — once you have invested in a pool, switching to another pool is not possible. We recommend taking your time and keeping funds in your wallet until you\'re confident about your product selection.'
    }
  ],
  compliance: [
    {
      q: 'Is SV Capital regulated?',
      a: 'Yes. All fund collections and disbursements are handled by SmartVest Financial Services, a licensed Financial Services Provider authorised by the Financial Sector Conduct Authority (FSCA), formerly known as the FSB, under FSP license number 52449.'
    },
    {
      q: 'Is my money safe?',
      a: 'SV Capital conducts rigorous due diligence on all investment partners before entering any agreements. Partners like Beefcor, The Solar Experts, MoolaLend, and OnFleet all have proven track records in their respective industries. That said, all investments carry risk and returns are not guaranteed.'
    },
    {
      q: 'What due diligence does SV Capital perform?',
      a: 'Before any partnership, SV Capital performs comprehensive due diligence including financial analysis, operational reviews, track record verification, legal compliance checks, and ongoing monitoring throughout the investment lifecycle. We only partner with companies that meet our stringent standards.'
    }
  ],
  returns: [
    {
      q: 'Are returns guaranteed?',
      a: 'No. As with all investments, returns are not guaranteed. Returns depend on the performance of the underlying assets and market conditions. SV Capital carefully selects and manages investment products to reduce risk, but we encourage all investors to understand the risks before committing capital.'
    },
    {
      q: 'How do I declare tax on my returns?',
      a: 'SV Capital does not issue tax certificates, and returns are not automatically reported to SARS. We recommend consulting a qualified tax practitioner for guidance on the correct classification of these returns in your tax submission. You can also contact SARS directly for guidance.'
    },
    {
      q: 'What is the difference between Average Return and Benchmark?',
      a: 'The Average Return shows the historical performance of the investment — what investors have actually earned on average. The Benchmark is SV Capital\'s target rate — the performance standard we aim to achieve. For cattle, if returns exceed the 13% benchmark, the excess is split 80% to investors and 20% to SV Capital (the performance fee).'
    },
    {
      q: 'How does the cattle performance fee work?',
      a: 'The performance fee applies only if returns exceed the benchmark rate of 13% p.a. At maturity (12 months), any returns above the 13% benchmark are split 80% to the investor and 20% to SV Capital. If returns are 13% or below, no performance fee is charged.'
    }
  ]
};

/* ─── Modal Content Templates ─── */
const MODAL_DATA = {
  cattle: {
    eyebrow: 'Cattle Investment',
    title: 'Grow with the herd.',
    desc: 'Partner with Beefcor, one of South Africa\'s most respected feedlots, and watch your returns grow alongside the cattle. Each investment pool funds a herd of cattle that enters at 200–230kg and is raised to 450–500kg before sale to an abattoir.',
    stats: [
      { label: 'Avg. Return', val: '14.83% p.a.' },
      { label: 'Minimum', val: 'R500' },
      { label: 'Term', val: '12 Months' }
    ],
    points: [
      'Cattle enter feedlot at 200–230kg and are raised to 450–500kg',
      'Returns are determined by weight gain and market price per kilogram',
      'Beefcor guarantees 99% cattle survival rate',
      '9 consecutive years of delivering consistent returns',
      'Supports South Africa\'s agricultural economy',
      'Performance fee: 20% on returns above 13% benchmark'
    ]
  },
  solar: {
    eyebrow: 'Solar Investment',
    title: 'Power the future. Earn from it.',
    desc: 'Your capital funds solar panel installations across Cape Town, generating clean electricity sold through long-term contracts. Annual returns are distributed throughout the term, with your full capital returned at the end.',
    stats: [
      { label: 'Avg. Return', val: '21.40% p.a.' },
      { label: 'Minimum', val: 'R10,000' },
      { label: 'Terms', val: '5 / 6 / 7 yrs' }
    ],
    points: [
      'Partner: The Solar Experts, based in Cape Town',
      'Three term options: 5yr (6.41%), 6yr (15.53%), 7yr (21.40% p.a.)',
      'Annual returns distributed every 12 months',
      'Full capital returned at end of term',
      'You do not own the panels — they transfer to the property at term end',
      'Contributes to South Africa\'s renewable energy transition'
    ]
  },
  short: {
    eyebrow: 'Short-Term Investment',
    title: 'Fast capital. Real returns.',
    desc: 'A 5-month investment vehicle that funds SMME purchase order finance through MoolaLend. Quick turnaround, strong annualised returns, and direct impact on South African small businesses.',
    stats: [
      /* Not "p.a.": the live figure that replaces this is the return
         achieved over the pool's own five-month period. */
      { label: 'Avg. Return', val: '13.92%' },
      { label: 'Minimum', val: 'R1,000' },
      { label: 'Term', val: '5 Months' }
    ],
    points: [
      'Powered by MoolaLend Pty Ltd, SMME finance specialists',
      'Funds purchase order finance for South African small businesses',
      'Annualised return: 13.92% — pro-rated to 5 months',
      'Rigorous due diligence on each financed project',
      'Supports job creation in the SMME sector',
      'Auto-reinvest option available at maturity'
    ]
  },

  /* Ethical and Interest-Free. Keyed by product_type rather than by a home key,
     because each is a single product rather than a family the way solar is —
     which also means _applyLiveProductAverages() finds them by direct lookup
     and overwrites this copy with whatever the admin console holds. What is
     written here is the fallback for a first paint or a failed fetch. */
  eif_murabaha: {
    eyebrow: 'Murabaha Trade Finance',
    title: 'A known mark-up on real goods.',
    desc: 'SV Capital buys goods a business needs — stock, equipment, raw materials — and sells them on at a mark-up agreed and disclosed in full before the sale. The business pays in instalments. Your return is your share of that mark-up: a trading profit on an asset that was actually bought and actually sold, not a charge for the use of money.',
    stats: [
      { label: 'Target Profit Share', val: '11.50% p.a.' },
      { label: 'Minimum', val: 'R500' },
      { label: 'Term', val: '6 Months' }
    ],
    points: [
      'SV Capital takes ownership of the goods before selling them on',
      'The mark-up is fixed and disclosed in the contract — it never increases',
      'No penalty interest: a late payer owes the same amount they always owed',
      'Backed by the goods and by the buyer\'s trade receivables',
      'Shorter term than most products on the platform'
    ]
  },
  eif_ijara: {
    eyebrow: 'Ijara Asset Leasing',
    title: 'Rent from something you own.',
    desc: 'The pool buys an income-producing asset — solar plant, delivery vehicles, plant and machinery — and leases it to an operator. Your return is rent. Because the pool owns the asset, it carries the ownership risks: if the asset cannot be used, the rent stops. That is what makes the income rent rather than interest.',
    stats: [
      { label: 'Target Profit Share', val: '12.50% p.a.' },
      { label: 'Minimum', val: 'R1,000' },
      { label: 'Term', val: '36 Months' }
    ],
    points: [
      'The pool holds title to the asset for the life of the lease',
      'Return is contracted rental income, paid over the lease term',
      'Ownership risk sits with the pool — rent stops if the asset cannot be used',
      'Major maintenance and insurance are the owner\'s cost, not the lessee\'s',
      'Option to transfer the asset to the lessee at the end of the term'
    ]
  },
  eif_mudarabah: {
    eyebrow: 'Mudarabah Enterprise',
    title: 'A share of the profit, and of the risk.',
    desc: 'You provide the capital; a vetted operating partner provides the work. Profit is divided on a ratio agreed before a rand is deployed. If the venture loses money, the loss falls on the capital rather than on the partner — they lose their effort instead. Nothing is promised in advance, because a promised return on a partnership would be the thing this structure exists to avoid.',
    stats: [
      { label: 'Target Profit Share', val: '14.50% p.a.' },
      { label: 'Minimum', val: 'R2,500' },
      { label: 'Term', val: '12 Months' }
    ],
    points: [
      'Profit split on a ratio fixed in advance — 80% investors, 20% manager',
      'The figure shown is a target drawn from the venture\'s own projections, not a promise',
      'Losses are borne by the capital; the operating partner forfeits their share of profit',
      'Quarterly reporting on the underlying venture',
      'Highest risk of the three EIF structures, and the highest potential share'
    ]
  },
};

/* The product_types that make up the Ethical and Interest-Free offering.
   Named once: the section's visibility, its nav link and its cards all key
   off this list. */
const EIF_TYPES = ['eif_murabaha', 'eif_ijara', 'eif_mudarabah'];

/* ═══════════════════════════════════════════════
   INITIALISATION
   ═══════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  initNavbar();
  initDeferredVisuals();
  initFAQ();
  initScrollAnimations();
  initMobileNav();
  initCountUps();
});

/* ═══════════════════════════════════════════════
   NAVBAR
   ═══════════════════════════════════════════════ */
function initNavbar() {
  const navbar = document.getElementById('navbar');
  const scrollThreshold = 60;

  const handleScroll = () => {
    if (window.scrollY > scrollThreshold) {
      navbar.classList.add('scrolled');
    } else {
      navbar.classList.remove('scrolled');
    }
  };

  window.addEventListener('scroll', handleScroll, { passive: true });
  handleScroll();
}

/* ═══════════════════════════════════════════════
   MOBILE NAV
   ═══════════════════════════════════════════════ */
function initMobileNav() {
  const toggle = document.getElementById('mobileToggle');
  const navLinks = document.getElementById('navLinks');
  const overlay = document.getElementById('navOverlay');

  if (!toggle || !navLinks) return;

  const closeMenu = () => {
    navLinks.classList.remove('open');
    document.body.classList.remove('no-scroll');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Open menu');
  };

  const openMenu = () => {
    navLinks.classList.add('open');
    document.body.classList.add('no-scroll');
    toggle.setAttribute('aria-expanded', 'true');
    toggle.setAttribute('aria-label', 'Close menu');
    const firstLink = navLinks.querySelector('a');
    setTimeout(() => firstLink?.focus(), 30);
  };

  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'navLinks');

  toggle.addEventListener('click', () => {
    if (navLinks.classList.contains('open')) closeMenu();
    else openMenu();
  });

  navLinks.querySelectorAll('a').forEach(link => {
    link.addEventListener('click', closeMenu);
  });

  overlay?.addEventListener('click', closeMenu);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && navLinks.classList.contains('open')) closeMenu();
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 768) closeMenu();
  });
}

function initDeferredVisuals() {
  const runHeroChart = () => {
    if (document.getElementById('heroChart')) initHeroChart();
  };

  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(runHeroChart, { timeout: 1200 });
  } else {
    setTimeout(runHeroChart, 120);
  }

  const calcSection = document.getElementById('calculator');
  let calculatorReady = false;
  const runCalculator = () => {
    if (calculatorReady) return;
    calculatorReady = true;
    initCalculator();
  };

  if (calcSection && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          runCalculator();
          observer.disconnect();
        }
      });
    }, { rootMargin: '160px 0px' });

    observer.observe(calcSection);
  } else {
    runCalculator();
  }
}

/* ═══════════════════════════════════════════════
   HERO CHART
   ═══════════════════════════════════════════════ */
function initHeroChart() {
  const canvas = document.getElementById('heroChart');
  if (!canvas || typeof Chart === 'undefined') return;

  // Generate a nice upward-trending portfolio line
  const labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const baseValue = 100000;
  const data = labels.map((_, i) => {
    const growth = baseValue * Math.pow(1 + 0.1483/12, i);
    const noise = (Math.random() - 0.4) * 800;
    return Math.round(growth + noise);
  });

  new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        data,
        borderColor: '#fec24f',
        borderWidth: 2,
        fill: true,
        backgroundColor: (ctx) => {
          const gradient = ctx.chart.ctx.createLinearGradient(0, 0, 0, 80);
          gradient.addColorStop(0, 'rgba(254,194,79,0.25)');
          gradient.addColorStop(1, 'rgba(254,194,79,0)');
          return gradient;
        },
        tension: 0.4,
        pointRadius: 0,
        pointHoverRadius: 0,
      }]
    },
    options: {
      responsive: true,
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      scales: {
        x: { display: false },
        y: { display: false }
      },
      animation: {
        duration: 2000,
        easing: 'easeInOutQuart'
      }
    }
  });
}

/* ═══════════════════════════════════════════════
   INVESTMENT CALCULATOR
   ═══════════════════════════════════════════════ */
let calcChart = null;
let currentCalcProduct = 'cattle';

function initCalculator() {
  const tabs = document.querySelectorAll('.calc-tab');
  const slider = document.getElementById('calcAmountSlider');
  const amountDisplay = document.getElementById('calcAmountDisplay');

  if (!slider) return;

  const solarTerms = document.getElementById('calcSolarTerms');

  // Tab switching
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const calc = tab.dataset.calc;
      const isSolar = String(calc).startsWith('solar');
      // Show the 5/6/7-year term selector only for Solar; default to the
      // currently-selected solar term (or 7yr).
      if (solarTerms) solarTerms.style.display = isSolar ? 'flex' : 'none';
      currentCalcProduct = isSolar
        ? (String(currentCalcProduct).startsWith('solar') ? currentCalcProduct : 'solar7')
        : calc;
      updateCalculator();
    });
  });

  // Solar term selector (5 / 6 / 7 years)
  if (solarTerms) {
    solarTerms.querySelectorAll('.calc-term-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        solarTerms.querySelectorAll('.calc-term-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentCalcProduct = btn.dataset.solar;   // solar5 | solar6 | solar7
        updateCalculator();
      });
    });
  }

  // Slider input
  slider.addEventListener('input', () => {
    const val = parseInt(slider.value);
    amountDisplay.textContent = formatRand(val);
    updateCalculator();
  });

  updateCalculator();
}

function updateCalculator() {
  const product = PRODUCTS[currentCalcProduct];
  const slider = document.getElementById('calcAmountSlider');
  if (!slider) return;

  let amount = parseInt(slider.value);

  // Enforce minimum
  if (amount < product.minInvest) {
    amount = product.minInvest;
    slider.value = amount;
  }

  // Update display
  document.getElementById('calcAmountDisplay').textContent = formatRand(amount);

  // Calculate returns
  const ratePerYear = product.rate;
  const years = product.termYears;
  let returnsEarned, totalPayout;

  if (String(currentCalcProduct).startsWith('solar')) {
    // Solar: annual returns + capital at end
    returnsEarned = amount * ratePerYear * years;
    totalPayout = amount + returnsEarned;
  } else {
    // Others: lump sum at maturity
    returnsEarned = amount * ratePerYear * years;
    totalPayout = amount + returnsEarned;
  }

  // Update result display
  document.getElementById('calcProductName').textContent = product.name;
  document.getElementById('calcTerm').textContent =
    product.term + ' ' + product.termUnit;
  document.getElementById('calcTotal').textContent = formatRand(Math.round(totalPayout));
  document.getElementById('calcReturns').textContent = '+' + formatRand(Math.round(returnsEarned));
  /* "Effective Rate" sits beside the TERM, next to the rand figure above it,
     so it is the return over that term — returns ÷ capital — and it
     reconciles with what the calculator just said was earned. Showing the
     per-annum rate here instead would print 13.80% beside R575 on R10,000
     and leave a reader unable to square the two.

     It therefore says "p.a." only on a twelve-month term, where the rate for
     the period and the rate per annum are the same number. The input is per
     annum for every product; this is the output. */
  const effective = amount > 0 ? returnsEarned / amount : 0;
  const perAnnum  = Math.abs(product.termYears - 1) < 0.001;
  document.getElementById('calcRate').textContent =
    (effective * 100).toFixed(2) + '%' + (perAnnum ? ' p.a.' : '');

  // Info grid
  const infoGrid = document.getElementById('calcInfoGrid');
  if (infoGrid) {
    infoGrid.innerHTML = product.infoItems.map(item => `
      <div class="calc-info-item">
        <span class="calc-info-item__label">${item.label}</span>
        <span class="calc-info-item__val">${item.value}${item.label === 'Partner' ? _partnerInfoBtn(product.partner) : ''}</span>
      </div>
    `).join('');
  }

  // Update slider gradient
  const sliderEl = document.getElementById('calcAmountSlider');
  const min = parseInt(sliderEl.min);
  const max = parseInt(sliderEl.max);
  const val = parseInt(sliderEl.value);
  const pct = ((val - min) / (max - min)) * 100;
  sliderEl.style.background = `linear-gradient(to right, #fec24f 0%, #fec24f ${pct}%, #243040 ${pct}%, #243040 100%)`;

  // Update chart
  updateCalcChart(amount, returnsEarned, product);
}

function updateCalcChart(amount, totalReturns, product) {
  const canvas = document.getElementById('calcChart');
  if (!canvas || typeof Chart === 'undefined') return;

  const years = Math.max(1, Math.round(product.termYears));
  const labels = [];
  const principalData = [];
  const returnsData = [];

  for (let y = 0; y <= years; y++) {
    labels.push(y === 0 ? 'Start' : `Year ${y}`);
    principalData.push(amount);
    const yearFraction = y / years;
    returnsData.push(Math.round(totalReturns * yearFraction));
  }

  const ctx = canvas.getContext('2d');

  if (calcChart) {
    calcChart.destroy();
  }

  calcChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Principal',
          data: principalData,
          backgroundColor: 'rgba(255,255,255,0.08)',
          borderColor: 'rgba(255,255,255,0.15)',
          borderWidth: 1,
          borderRadius: 4,
        },
        {
          label: 'Returns',
          data: returnsData,
          backgroundColor: '#fec24f',
          borderColor: '#fec24f',
          borderWidth: 1,
          borderRadius: 4,
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: {
            color: '#656565',
            font: { size: 11 },
            boxWidth: 12,
            boxHeight: 12,
          }
        },
        tooltip: {
          backgroundColor: 'rgba(13,17,23,0.95)',
          titleColor: '#f0f4f8',
          bodyColor: '#656565',
          borderColor: 'rgba(254,194,79,0.3)',
          borderWidth: 1,
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}: ${formatRand(ctx.parsed.y)}`
          }
        }
      },
      scales: {
        x: {
          stacked: true,
          grid: { color: 'rgba(255,255,255,0.04)' },
          ticks: { color: '#656565', font: { size: 10 } }
        },
        y: {
          stacked: true,
          grid: { color: 'rgba(255,255,255,0.04)' },
          ticks: {
            color: '#656565',
            font: { size: 10 },
            callback: (val) => 'R' + (val >= 1000 ? (val/1000).toFixed(0) + 'k' : val)
          }
        }
      }
    }
  });
}

/* ═══════════════════════════════════════════════
   FAQ
   ═══════════════════════════════════════════════ */
function initFAQ() {
  const cats = document.querySelectorAll('.faq-cat');
  const faqList = document.getElementById('faqList');

  if (!faqList) return;

  function renderFAQs(category) {
    const items = FAQ_DATA[category] || [];
    faqList.innerHTML = items.map((item, i) => `
      <div class="faq-item fade-up" style="animation-delay:${i * 0.05}s">
        <button class="faq-question" onclick="toggleFAQ(this)">
          <span>${item.q}</span>
          <i class="fa-solid fa-chevron-down"></i>
        </button>
        <div class="faq-answer">${item.a}</div>
      </div>
    `).join('');

    // Trigger fade-up animation
    setTimeout(() => {
      faqList.querySelectorAll('.fade-up').forEach(el => el.classList.add('visible'));
    }, 50);
  }

  cats.forEach(cat => {
    cat.addEventListener('click', () => {
      cats.forEach(c => c.classList.remove('active'));
      cat.classList.add('active');
      renderFAQs(cat.dataset.cat);
    });
  });

  renderFAQs('general');
}

window.toggleFAQ = function(btn) {
  const item = btn.closest('.faq-item');
  const wasOpen = item.classList.contains('open');

  // Close all
  document.querySelectorAll('.faq-item.open').forEach(i => i.classList.remove('open'));

  // Open clicked if it was closed
  if (!wasOpen) {
    item.classList.add('open');
  }
};

/* ═══════════════════════════════════════════════
   MODALS
   ═══════════════════════════════════════════════ */
window.openModal = function(productKey) {
  const data = MODAL_DATA[productKey];
  if (!data) return;

  const content = document.getElementById('modalContent');
  content.innerHTML = `
    <span class="modal-eyebrow">${data.eyebrow}</span>
    <h2>${data.title}</h2>
    <p>${data.desc}</p>
    <div class="modal-stats">
      ${data.stats.map(s => `
        <div class="modal-stat">
          <span class="modal-stat__label">${s.label}</span>
          <span class="modal-stat__val">${s.val}</span>
        </div>
      `).join('')}
    </div>
    ${data.herdHtml || ''}
    ${data.trackHtml || ''}
    <h4 style="color:var(--white); margin-bottom:12px; font-size:0.9rem; text-transform:uppercase; letter-spacing:0.08em;">Key Details</h4>
    <ul>
      ${data.points.map(p => `<li>${p}</li>`).join('')}
    </ul>
    <a href="signup.html" class="btn btn--gold btn--full" style="margin-top:8px;">
      Start Investing <i class="fa-solid fa-arrow-right"></i>
    </a>
    <p style="font-size:0.72rem; color:var(--text-dim); margin-top:12px; text-align:center;">
      Past performance is not a guarantee of future returns. All investments carry risk.
    </p>
  `;

  document.getElementById('modalOverlay').classList.add('open');
  document.body.style.overflow = 'hidden';
};

window.closeModal = function() {
  document.getElementById('modalOverlay').classList.remove('open');
  document.body.style.overflow = '';
};

// Close modal on Escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal();
});

/* ═══════════════════════════════════════════════
   SCROLL ANIMATIONS
   ═══════════════════════════════════════════════ */
function initScrollAnimations() {
  // Legacy fade-up classes
  const targets = [
    '.product-card',
    '.step',
    '.stat-card',
    '.award-card',
    '.compliance-item',
    '.compare-callout',
    '.app-cta',
    '.calc-controls',
    '.calc-results',
    '.sdg-badge',
  ];

  targets.forEach(selector => {
    document.querySelectorAll(selector).forEach(el => {
      if (!el.classList.contains('fade-up') && !el.dataset.reveal) {
        el.classList.add('fade-up');
      }
    });
  });

  const fadeObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const delay = entry.target.closest('.products-grid, .stats-grid, .sdg-badges')
            ? Array.from(entry.target.parentElement.children).indexOf(entry.target) * 80
            : 0;
          setTimeout(() => entry.target.classList.add('visible'), delay);
          fadeObserver.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.08, rootMargin: '0px 0px -30px 0px' }
  );

  document.querySelectorAll('.fade-up').forEach(el => fadeObserver.observe(el));

  // Data-reveal system — exposed globally so dynamically injected elements
  // (e.g. testimonials loaded after DOMContentLoaded) can be observed.
  window._revealObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('in-view');
          window._revealObserver.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.1, rootMargin: '0px 0px -30px 0px' }
  );

  document.querySelectorAll('[data-reveal]').forEach(el => window._revealObserver.observe(el));
}

/* ═══════════════════════════════════════════════
   COUNTUP ANIMATIONS
   ═══════════════════════════════════════════════ */
function initCountUps() {
  const countTargets = [
    { id: 'stat1', end: 3000, suffix: '+' },
    { id: 'stat2', end: 200, suffix: 'M+' },
    { id: 'stat3', end: 700, suffix: '+' },
    { id: 'stat4', end: 30, suffix: 'M+' },
    { id: 'stat5', end: 9, suffix: '' },
  ];

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const target = countTargets.find(t => t.id === entry.target.id);
          if (!target) return;

          // CountUp library check (handles both module and global patterns)
          const CU = (typeof CountUp !== 'undefined' && CountUp.CountUp)
            ? CountUp.CountUp
            : (typeof CountUp !== 'undefined' ? CountUp : null);

          if (CU) {
            try {
              const cu = new CU(entry.target, target.end, {
                duration: 2.5,
                useEasing: true,
                separator: ',',
              });
              if (!cu.error) cu.start();
            } catch(e) {
              // Fallback: just set the number
              entry.target.textContent = target.end.toLocaleString('en-ZA');
            }
          } else {
            entry.target.textContent = target.end.toLocaleString('en-ZA');
          }

          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.5 }
  );

  countTargets.forEach(({ id }) => {
    const el = document.getElementById(id);
    if (el) observer.observe(el);
  });
}

/* ═══════════════════════════════════════════════
   UTILITY FUNCTIONS
   ═══════════════════════════════════════════════ */
function formatRand(amount) {
  return 'R' + amount.toLocaleString('en-ZA');
}

/* ─── Solar Tier Tabs ─── */
document.querySelectorAll('.tier').forEach(tier => {
  tier.addEventListener('click', function() {
    const tiers = this.closest('.product-card__tiers').querySelectorAll('.tier');
    tiers.forEach(t => t.classList.remove('tier--active'));
    this.classList.add('tier--active');
  });
});

/* ═══════════════════════════════════════════════
   PRODUCTS SUBMENU

   Products is the heading for the two items under it, not a third link beside
   them. CSS opens the submenu on hover and on keyboard focus; neither of those
   exists on a phone, where the nav is a slide-in panel, so the click is what
   makes it reachable at all — and it is what a heading with a chevron looks
   like it should do anyway.

   The toggle is a <button>, which is also what keeps the panel open long
   enough to use: every <a> inside the panel closes it, so while Products was a
   link, tapping it shut the menu and jumped to the section before either
   sub-item could be seen.
   ═══════════════════════════════════════════════ */
function initProductsSubmenu() {
  const li     = document.querySelector('.nav-has-sub');
  const toggle = document.getElementById('navProductsToggle');
  const sub    = document.getElementById('navProductsSub');
  if (!li || !toggle || !sub) return;

  const setOpen = (open) => {
    li.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  toggle.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(!li.classList.contains('open'));
  });

  /* Choosing something closes it, so coming back to the panel does not find it
     already open on a heading nobody pressed. */
  sub.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setOpen(false)));

  document.addEventListener('click', (e) => {
    if (!li.contains(e.target)) setOpen(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !li.classList.contains('open')) return;
    setOpen(false);
    toggle.focus();
  });

  /* Crossing the breakpoint swaps a floating card for an inline list. Leaving
     it open across that means arriving at the other layout with a menu open
     that nothing on screen explains. */
  window.addEventListener('resize', () => setOpen(false));
}

document.addEventListener('DOMContentLoaded', initProductsSubmenu);

/* ─── Active Nav Link Highlighting ─── */
function initActiveNav() {
  const sections = document.querySelectorAll('section[id]');
  const navLinks = document.querySelectorAll('.nav-link');

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          navLinks.forEach(link => {
            link.classList.remove('active');
            if (link.getAttribute('href') === '#' + entry.target.id) {
              link.classList.add('active');
            }
          });
        }
      });
    },
    { threshold: 0.4 }
  );

  sections.forEach(section => observer.observe(section));
}

document.addEventListener('DOMContentLoaded', initActiveNav);

/* ─── Smooth anchor scroll offset for fixed nav ─── */
document.querySelectorAll('a[href^="#"]').forEach(anchor => {
  anchor.addEventListener('click', function(e) {
    const target = document.querySelector(this.getAttribute('href'));
    if (!target) return;
    e.preventDefault();
    const offset = 80;
    const top = target.getBoundingClientRect().top + window.scrollY - offset;
    window.scrollTo({ top, behavior: 'smooth' });
  });
});

/* ─── Live average returns (auto-calculated from matured pools) ───────────
   Pulls the public products feed and overrides the displayed average return
   on the product cards, the detail modal, and the calculator with the real
   achieved average across each product's matured pools. Falls back silently
   to the static copy when there is no matured-pool data yet. */
async function _applyLiveProductAverages() {
  // Hide all product cards immediately so nothing flashes while the API fetch
  // is in-flight. Cards are selectively un-hidden after the response arrives.
  // Using visibility:hidden (not display:none) preserves grid layout during load.
  const _allCards = document.querySelectorAll('.product-card[data-product]');
  _allCards.forEach(c => { c.style.visibility = 'hidden'; });

  let products = [], fetchOk = false;
  try {
    const r = await fetch('/api/products?_=' + Date.now());
    if (r.ok) { const d = await r.json(); products = d.data || []; fetchOk = true; }
  } catch (_) {}

  // If the fetch failed entirely, restore cards so a network error doesn't
  // produce a blank product section. The admin's hide setting will apply on
  // the next successful load.
  if (!fetchOk) { _allCards.forEach(c => { c.style.visibility = ''; }); return; }

  // Populate the shared Utils cache so productInfo() returns API colors everywhere
  if (typeof Utils !== 'undefined') Utils.setProductCache(products);

  /* TWO averages, for two different jobs, and mixing them up is the whole
     reason this code has comments.

       avg_actual_rate   what a pool returned over ITS OWN term. What the card
                         shows, because it is what an investor was paid.
       avg_annual_rate   the same figure × 12 / term_months. What the
                         CALCULATOR needs, because it multiplies by the term
                         in years: handing it a period rate prorates an
                         already-prorated number.

     On a twelve-month product they are the same number, which is why cattle
     was right and hid this. A five-month short-term rate fed to the
     calculator came out at 5/12 of what the product pays; a seven-year solar
     rate came out at seven TIMES it. */
  const avgByType = {}, annualByType = {}, prodByType = {};
  /* THE TARGET, kept apart from the hurdle, because they are not the
     same number and the card was showing one under the other's name.

       open_target_rate  the annual_rate of a pool you can invest in
                         today: what it AIMS to return. The admin console
                         holds it per pool.
       benchmark_rate    the hurdle. Anything a pool earns ABOVE it is
                         split 80 to the client, 20 to SV Capital. Not a
                         return, not a target, and not a promise.

     The solar card read "Avg. Return 12.00%" with no matured pool
     anywhere behind it — 12% being the hurdle, the only figure the page
     could reach. Two maps rather than one so a family never averages a
     pool's target together with a product's hurdle: pools first, and
     the hurdle only where the family has no open pool at all. */
  const poolTargetByType = {}, benchByType = {};
  products.forEach(p => {
    prodByType[p.product_type] = p;
    const o = parseFloat(p.open_target_rate);
    if (Number.isFinite(o) && o > 0) poolTargetByType[p.product_type] = o;
    const b = parseFloat(p.benchmark_rate);
    if (Number.isFinite(b) && b > 0) benchByType[p.product_type] = b;
    const c = parseInt(p.matured_pool_count) || 0;
    if (!(c > 0)) return;
    const a = p.avg_actual_rate != null ? parseFloat(p.avg_actual_rate) : null;
    if (a != null && !isNaN(a)) avgByType[p.product_type] = a;
    const y = p.avg_annual_rate != null ? parseFloat(p.avg_annual_rate) : null;
    if (y != null && !isNaN(y)) annualByType[p.product_type] = y;
  });

  /* The product types a home-page key stands for.

     NOT JUST THE DECLARED LIST. The lists below name the types that
     existed when they were written, so a product added since — one typed
     simply `solar` rather than `solar_7yr` — belonged to no family: its
     "Show on home page" switched nothing, and its colour and copy were
     read from a product that may not even be there. A type that IS the
     key, or begins with the key and an underscore, is part of that
     family too. The declared list stays, because 'smme' is in the short
     family and no name match would find it.

     READ FROM homeMap, NOT calcKeyMap. The two name the same families,
     and calcKeyMap is a `const` declared further down for the calculator
     tabs — so reaching for it here runs in its temporal dead zone, where
     even `typeof` throws rather than answering "undefined". That would
     have taken the whole home page down on load. homeMap is initialised
     just below and before anything calls this. */
  const _declaredTypes = k => (homeMap[k] && homeMap[k].types) || [];
  const familyTypes = homeKey => {
    const byName = Object.keys(prodByType)
      .filter(t => t === homeKey || t.startsWith(homeKey + '_'));
    return Array.from(new Set(_declaredTypes(homeKey).concat(byName)));
  };

  /* WHICH PRODUCT'S COLOUR AND COPY THE CARD WEARS. `primary` names one
     type, and a family whose primary is not in the API — because the
     product was replaced by one with a different type — left the card
     with the page's hand-written defaults and none of the admin's
     colour. The declared primary still wins when it exists, so nothing
     moves for a family that has one; otherwise the first product in the
     family that is actually there speaks for it. */
  const primaryFor = key => {
    const declared = homeMap[key] && homeMap[key].primary;
    if (declared && prodByType[declared]) return declared;
    return familyTypes(key).find(t => prodByType[t]) || declared;
  };

  // Map each home-page product key → the product_type(s) it represents.
  // `primary` is the single product whose admin-managed copy backs the modal.
  const homeMap = {
    cattle:   { types: ['cattle'], primary: 'cattle' },
    solar:    { types: ['solar_7yr', 'solar_6yr', 'solar_5yr'], primary: 'solar_7yr' },
    short:    { types: ['short_term', 'smme'], primary: 'short_term' },
    /* Each EIF product is one product rather than a family the way solar is,
       so its home key and its product_type are the same string. Being in here
       is what gives these cards the same treatment as every other one: the
       achieved average once pools mature, the admin's colour, and the admin's
       copy in the View Details modal. */
    eif_murabaha:  { types: ['eif_murabaha'],  primary: 'eif_murabaha' },
    eif_ijara:     { types: ['eif_ijara'],     primary: 'eif_ijara' },
    eif_mudarabah: { types: ['eif_mudarabah'], primary: 'eif_mudarabah' },
  };

  const fmtR = n => 'R' + Number(n || 0).toLocaleString('en-ZA');

  /* One selection rule, applied to whichever of the two averages is being
     asked for, so the figure the card shows and the figure the calculator
     works from describe the same pools. */
  /* familyTypes, NOT homeMap[key].types. The declared list names the
     types that existed when it was written, and the one product that
     replaced solar_7yr/6yr/5yr is typed simply `solar` — so its figures
     were in none of the lists this selected over, and the card averaged
     an empty set. The family rule already decides what the card shows
     and hides; it decides what the card counts too. */
  const forHome = (key, src) => {
    const vals = familyTypes(key).map(t => src[t]).filter(v => v != null);
    if (!vals.length) return null;
    if (key === 'solar') return Math.max(...vals);           // headline shows best
    return vals.reduce((s, v) => s + v, 0) / vals.length;
  };
  const avgForHome    = key => forHome(key, avgByType);
  const annualForHome = key => forHome(key, annualByType);
  /* Pools the family is raising now, else the family's hurdle. Never a
     mixture of the two. */
  const targetForHome = key => {
    const fromPools = forHome(key, poolTargetByType);
    return fromPools != null ? fromPools : forHome(key, benchByType);
  };

  /* 96 months is eight years, and the tile has room for the shorter of
     the two readings. Months below two years, because "1 yrs" reads
     worse than "12 mo" and a five-month pool has no years to state. */
  const _termYears = months => {
    const m = parseInt(months, 10);
    return (Number.isFinite(m) && m >= 24 && m % 12 === 0) ? m / 12 : null;
  };
  const fmtTermShort = months => {
    const y = _termYears(months);
    if (y != null) return `${y} yrs`;
    const m = parseInt(months, 10);
    return (Number.isFinite(m) && m > 0) ? `${m} mo` : null;
  };
  const fmtTermLong = months => {
    const y = _termYears(months);
    if (y != null) return `${y} Years (${parseInt(months, 10)} Months)`;
    const m = parseInt(months, 10);
    return (Number.isFinite(m) && m > 0) ? `${m} Months` : null;
  };

  Object.keys(homeMap).forEach(key => {
    const rate = avgForHome(key);
    const prod = prodByType[primaryFor(key)];

    // 1) Average return (auto-calculated) — card + modal + calculator
    if (rate != null) {
      const pct = (rate * 100).toFixed(2) + '%';
      const card = document.querySelector(`.product-card[data-product="${key}"]`);
      const goldEl = card && card.querySelector('.stat__value--gold');
      if (goldEl) goldEl.textContent = pct;
      if (typeof MODAL_DATA !== 'undefined' && MODAL_DATA[key] && Array.isArray(MODAL_DATA[key].stats)) {
        const st = MODAL_DATA[key].stats.find(s => /return/i.test(s.label));
        /* avg_actual_rate is the return achieved over each pool's OWN period,
           not per annum. On a twelve-month product the two coincide, which is
           why this went unnoticed; short-term pools run five months, so this
           was putting a five-month return under "p.a." and understating it by
           more than half. The qualifier is dropped for short-term rather than
           the number annualised: the figure shown is what was earned, and the
           term is on the card beside it. */
        if (st) st.val = pct + (key === 'short' ? '' : ' p.a.');
      }
      /* NOT `rate`. PRODUCTS[].rate is the calculator's input and it is
         multiplied by termYears, so it has to be per annum. The static values
         it starts from are annual; overwriting them with a period figure was
         prorating a number that had already been prorated. Left at the static
         annual value when the API has no annualised figure for the product,
         rather than falling back to one that is not annual. */
      const annual = annualForHome(key);
      if (annual != null && typeof PRODUCTS !== 'undefined' && PRODUCTS[key]) {
        PRODUCTS[key].rate = annual;
      }
    }

    /* 1b) The CARD itself, from the product record.

       The modal below has read label, description, minimum and term off the
       product for a long time; the card in front of it never did. Every
       figure on it was written into index.html by hand, so a product edited
       in the admin console changed its own detail view and left the card
       beside it saying something else — the EIF cards still offered a
       R500 minimum months after all three moved to R100 000, and nothing on
       the page was wrong enough to notice.

       Only ever overwrites what the API actually carries. A product that is
       inactive, hidden or simply absent leaves the markup exactly as it was,
       which is what keeps the page readable when the API is unreachable. */
    if (prod) {
      const card = document.querySelector(`.product-card[data-product="${key}"]`);
      if (card) {
        const titleEl = card.querySelector('.product-card__title');
        if (titleEl && prod.label) titleEl.textContent = prod.label.replace(/\s*\(\d+yr\)/gi, '').trim();
        /* The description is NOT written to the card. It belongs to the
           product record, which is long-form copy for a detail view: putting
           it on the card ran the cattle one to several hundred words, pushed
           the figures below the fold and left the card beside it empty. It is
           the first thing View Details shows instead — same text, same source,
           somewhere it can be read. */

        const statVal = re => {
          const st = [...card.querySelectorAll('.stat')]
            .find(s => re.test((s.querySelector('.stat__label') || {}).textContent || ''));
          return st ? st.querySelector('.stat__value') : null;
        };
        const minEl = statVal(/min/i);
        if (minEl && prod.min_investment != null) minEl.textContent = fmtR(prod.min_investment);
        /* THE TERM. Solar was excepted here because one card stood for
           three products and said "5\u20137 yrs" for all of them. One
           product replaced the three, so the exception stopped
           protecting a range and started hiding the only term there is.
           It is gone; the tier row below is what goes instead when a
           family has one product. */
        const termEl = statVal(/term/i);
        const termTxt = fmtTermShort(prod.term_months);
        if (termEl && termTxt) termEl.textContent = termTxt;

        /* THE FIGURE, and what the card calls it. Three numbers were
           being used interchangeably under one label:

             achieved   avg_actual_rate, over pools that have ENDED.
                        A real average, and the only thing "Avg. Return"
                        can honestly sit above.
             target     the open pool's annual_rate. What it aims at.
             hurdle     benchmark_rate. Where the 80/20 split starts.

           The achieved average wherever there is one. Otherwise the
           target, with the label corrected to say so — a card that
           calls a target an average is claiming investors were paid it. */
        const rateEl = card.querySelector('.stat__value--gold');
        const rateStat = rateEl && rateEl.closest('.stat');
        if (rateEl && rate == null) {
          const target = targetForHome(key);
          if (target != null) {
            rateEl.textContent = (target * 100).toFixed(2) + '%';
            const lblEl = rateStat && rateStat.querySelector('.stat__label');
            if (lblEl && /avg/i.test(lblEl.textContent || '')) {
              lblEl.textContent = 'Target Return';
            }
          }
        }
        /* "p.a. (7yr)" names a term no product on this card has any
           more. The term is in the tile beside it, so the qualifier goes
           rather than be given a fresh number to go stale. */
        const unitEl = rateStat && rateStat.querySelector('.stat__unit');
        if (unitEl && /\(\s*\d+\s*yr/i.test(unitEl.textContent || '')) {
          unitEl.textContent = 'p.a.';
        }

        /* THE TIER ROW: "5 Years 6.41% / 6 Years 15.53% / 7 Years
           21.40%", hand-written, for three products that are no longer
           sold. A family with one product has one term and one target,
           both already in the tiles above; the rows beneath were
           quoting pools that closed. Shown only where there really is
           more than one product to compare. */
        const tiersEl = card.querySelector('.product-card__tiers');
        if (tiersEl && familyTypes(key).filter(t => prodByType[t]).length < 2) {
          tiersEl.hidden = true;
          tiersEl.style.display = 'none';
        }

        /* THE PARTNER, from the product record. The name AND the click
           together: the button's handler looks the partner up by the
           name passed to it, so renaming the label alone would open the
           previous partner's profile. A name with no profile behind it
           opens nothing at all, so the button stops pretending to be
           one and the icon goes with it. */
        const partnerBtn = card.querySelector('.product-card__partner');
        const partnerEl  = partnerBtn && partnerBtn.querySelector('.pcp-name');
        if (partnerEl && prod.partner_name
            && prod.partner_name !== partnerEl.textContent.trim()) {
          const name = prod.partner_name;
          partnerEl.textContent = name;
          const hasProfile = typeof PARTNER_PROFILES !== 'undefined'
            && !!PARTNER_PROFILES[name];
          partnerBtn.removeAttribute('onclick');
          const icon = partnerBtn.querySelector('i');
          if (hasProfile) {
            partnerBtn.onclick = () => _showPartnerModal(name);
            partnerBtn.setAttribute('aria-label', `About ${name}`);
          } else {
            partnerBtn.onclick = null;
            partnerBtn.style.cursor = 'default';
            if (icon) icon.style.display = 'none';
          }
        }
      }
    }

    // 2) Apply API color to product card elements on the homepage
    const primaryType = primaryFor(key);
    const apiColor = prodByType[primaryType]?.color;
    if (apiColor) {
      const card = document.querySelector(`.product-card[data-product="${key}"]`);
      if (card) {
        const bg   = card.querySelector('.product-card__bg');
        const icon = card.querySelector('.product-card__icon');
        const gold = card.querySelector('.stat__value--gold');
        if (bg)   bg.style.background = `radial-gradient(circle at top right, ${apiColor}18, transparent)`;
        if (icon) icon.style.color = apiColor;
        if (gold) gold.style.color = apiColor;
      }
    }

    // 3) Admin-managed product detail copy → "View Details" modal
    if (prod && typeof MODAL_DATA !== 'undefined' && MODAL_DATA[key]) {
      const m = MODAL_DATA[key];
      if (prod.label)       m.eyebrow = prod.label.replace(/\s*\(\d+yr\)/gi, '').trim();
      if (prod.headline)    m.title   = prod.headline;
      if (prod.description) m.desc    = prod.description;
      if (prod.key_details) {
        const pts = prod.key_details.split('\n').map(s => s.trim()).filter(Boolean);
        if (pts.length) m.points = pts;
      }
      if (Array.isArray(m.stats)) {
        const minSt  = m.stats.find(s => /min/i.test(s.label));
        if (minSt && prod.min_investment != null)  minSt.val  = fmtR(prod.min_investment);
        const famCount = familyTypes(key).filter(t => prodByType[t]).length;
        const termSt = m.stats.find(s => /term/i.test(s.label));
        const termLong = fmtTermLong(prod.term_months);
        if (termSt && termLong) {
          termSt.val = termLong;
          /* "Terms: 8 Years" \u2014 the plural was for the three solar
             products the one product replaced. */
          if (famCount < 2 && /^terms$/i.test(termSt.label)) termSt.label = 'Term';
        }
        /* THE MODAL IS ONE CLICK FROM THE CARD AND MUST NOT CONTRADICT
           IT. The achieved average is written in further up wherever
           there is one. Where there is not, the card now shows the
           target, so this shows the same target under the same name
           rather than the figure somebody typed into the page \u2014 which
           is how the modal came to offer 21.40% beside a card the admin
           console had moved to 15%. */
        const retSt = m.stats.find(s => /return|share/i.test(s.label));
        if (retSt && avgForHome(key) == null) {
          const target = targetForHome(key);
          if (target != null) {
            retSt.val = (target * 100).toFixed(2) + '%' + (key === 'short' ? '' : ' p.a.');
            if (/avg/i.test(retSt.label)) retSt.label = 'Target Return';
          }
        }
      }
    }
  });

  // 3) Show/hide product cards and calculator tabs based on display_on_homepage
  const calcKeyMap = {
    cattle:   ['cattle'],
    solar:    ['solar_7yr', 'solar_6yr', 'solar_5yr'],
    short:    ['short_term', 'smme'],
  };
  const calcTabMap = { // calc tab data-calc values → product home key
    cattle:   'cattle',
    solar7:   'solar',
    solar6:   'solar',
    solar5:   'solar',
    short:    'short',
  };

  /* A home key is visible when at least one product in its family asks to
     be on the home page.

     THE FAMILY IS NOT JUST THE HARDCODED LIST. calcKeyMap names the
     product types that existed when it was written — solar_7yr, solar_6yr,
     solar_5yr — so a solar product added since could set "Show on home
     page" and change nothing: there is no card bound to it, and the Solar
     card only listens to those three. The toggle was a control with no
     effect, which is the hardest kind of bug to see from the console.

     Any type that IS the key, or begins with the key and an underscore,
     now counts as part of that family. It can only ever make a card
     visible that a product asked to show, so it cannot reveal something
     nobody opted into. The listed types stay, because 'smme' belongs to
     the short family and no prefix would find it. */
  const homeVisible = {};
  Object.keys(calcKeyMap).forEach(homeKey => {
    homeVisible[homeKey] = familyTypes(homeKey).some(t => {
      const p = prodByType[t];
      return p && !!p.display_on_homepage;
    });
  });

  // Resolve visibility for any key — homeMap group first, then direct product_type lookup
  const resolveVisible = key => {
    if (key in homeVisible) return homeVisible[key];
    const p = prodByType[key]; // card data-product matches product_type directly
    return p ? !!p.display_on_homepage : false; // not in API (inactive) → hide
  };

  // Hide/show product cards — use a class so the risk filter cannot accidentally
  // restore cards that are hidden by display_on_homepage.
  document.querySelectorAll('.product-card[data-product]').forEach(card => {
    const visible = resolveVisible(card.dataset.product);
    card.style.visibility = '';
    card.style.display    = '';
    card.classList.toggle('product-card--hp-hidden', !visible);
  });

  /* ── A switch with nowhere to act says so ─────────────────────────
     The cards on this page are hand-written markup, each with its own
     copy, figures and calculator; this script only shows and hides
     them. So a product whose type belongs to no card can set "Show on
     home page" and nothing happens anywhere — no error, no log, and
     the setting reads as applied in the console. That is how a Solar
     product came to be reported as missing from the home page.

     Matching by family fixed the case where a card existed and was
     listening for the wrong names. It cannot fix a product that has no
     card at all: that needs somebody to write one. The least this can
     do is say which product, and why nothing happened, rather than
     leave it to be discovered. */
  try {
    const cardKeys = Array.from(document.querySelectorAll('.product-card[data-product]'))
      .map(c => c.dataset.product);
    const placed = type => cardKeys.some(k =>
      (k in homeVisible) ? familyTypes(k).includes(type) : k === type);
    const orphans = products
      .filter(p => p && p.display_on_homepage && !placed(p.product_type))
      .map(p => `${p.label || p.product_type} (${p.product_type})`);
    if (orphans.length) {
      console.warn(
        `[home] ${orphans.length} product(s) are set to show on the home page but have no `
        + `card to appear in, so the setting does nothing: ${orphans.join(', ')}. `
        + `The cards on this page are static markup — one has to be added for a new `
        + `product type, or the type has to belong to an existing family `
        + `(${Object.keys(homeVisible).join(', ')}).`);
    }
  } catch (err) {
    /* A diagnostic must never be the thing that breaks the page it is
       diagnosing. */
    console.warn('[home] could not check product placement:', err && err.message);
  }

  /* The EIF section as a whole. Its cards are governed above like any other,
     but a section left standing with three hidden cards inside it is a header,
     four principles and a governance note about an offering that is not there.
     So the section, and its nav link, follow the cards. */
  const eifVisible = EIF_TYPES.some(resolveVisible);
  const eifSection = document.getElementById('eif');
  if (eifSection) eifSection.style.display = eifVisible ? '' : 'none';
  const eifNav = document.getElementById('navEifLink');
  if (eifNav) eifNav.style.display = eifVisible ? '' : 'none';
  if (eifVisible) _loadEifFaqs();

  // Hide/show footer product links
  document.querySelectorAll('[data-footer-product]').forEach(li => {
    li.style.display = resolveVisible(li.dataset.footerProduct) ? '' : 'none';
  });

  // Update "X+ Products" stat in the deposit prompt modal
  const visibleCount = Object.values(homeVisible).filter(Boolean).length;
  document.querySelectorAll('.dp-stat__val').forEach(el => {
    if (el.textContent.includes('+') && !isNaN(parseInt(el.textContent))) {
      el.textContent = visibleCount + '+';
    }
  });

  // Hide/show calculator tabs; if active tab hidden, activate first visible one
  const allTabs = document.querySelectorAll('.calc-tab[data-calc]');
  allTabs.forEach(tab => {
    const homeKey = calcTabMap[tab.dataset.calc];
    const visible = homeKey ? homeVisible[homeKey] : true;
    tab.style.display = visible ? '' : 'none';
    if (!visible && tab.classList.contains('active')) {
      const first = Array.from(allTabs).find(t => {
        const hk = calcTabMap[t.dataset.calc];
        return hk ? homeVisible[hk] : true;
      });
      if (first) { first.classList.add('active'); currentCalcProduct = first.dataset.calc; updateCalculator(); }
      tab.classList.remove('active');
    }
  });

  // Next pool closing — soonest open-pool closing date across all products
  _showNextPoolClosing(products);
}

// ── Testimonials (dynamic) ────────────────────────────────────────────────
(async function loadTestimonials() {
  const grid = document.getElementById('testimonialsGrid');
  if (!grid) return;

  const FALLBACKS = [
    { rating: 5, body: 'Platform is easy to use. Returns out perform all banks for all investments. Thanks for listening to us and introducing minor accounts. Real growth and nice diversification portfolios.', display_name: 'Sello Moja', initials: 'SM', featured: true },
    { rating: 5, body: "The organisation really projected their company's value proposition fully towards me as their new client and my money is in safe hands.", display_name: 'Kabelo Rakgantso', initials: 'KR', featured: false },
    { rating: 5, body: 'The entire process was quite seamless. Very impressed with your App. I absolutely have no complaints.', display_name: 'Nhlakanipho Mzobe', initials: 'NM', featured: false },
    { rating: 5, body: 'For someone who is new to investing, it is very helpful with guiding you to investments that suit your needs and pocket.', display_name: 'Russel Chiume', initials: 'RC', featured: false },
    { rating: 5, body: 'A professional service and great investment return.', display_name: 'William Keenan', initials: 'WK', featured: false },
    { rating: 5, body: "I'm very happy with my experience and have no complaints.", display_name: 'Roland Hepson', initials: 'RH', featured: false },
    { rating: 5, body: 'Customer service yase SV Capital is beautiful.', display_name: 'Nolukholo Gamede', initials: 'NG', featured: false },
    { rating: 5, body: 'Great app for investing. I love it!', display_name: 'Travis Dikoko', initials: 'TD', featured: false },
  ];

  /* What a client wrote, printed on the public home page. Approved by
     staff first, but approval is a judgement about the words and not a
     scan for markup — so the page escapes them itself. */
  const _h = x => String(x == null ? '' : x).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const renderCards = (items) => {
    grid.innerHTML = items.map((t, i) => `
      <div class="testimonial-card${t.featured ? ' testimonial-card--featured' : ''}" data-reveal="up" data-reveal-delay="${(i + 1) * 100}">
        <div class="testimonial-stars">${'★'.repeat(t.rating || 5)}</div>
        <p>"${_h(t.body)}"</p>
        <div class="testimonial-author">
          <div class="author-avatar">${_h(t.initials)}</div>
          <div>
            <strong>${_h(t.display_name)}</strong>
            <div class="testimonial-verified">Verified Investor${t.product_label ? ' · ' + _h(t.product_label) : ''}</div>
          </div>
        </div>
      </div>`).join('');
    // Cards are injected after initScrollAnimations() already ran, so the
    // IntersectionObserver never saw them. Re-observe new cards or mark
    // them in-view immediately if the section is already visible.
    const section = grid.closest('section');
    const sectionTop = section ? section.getBoundingClientRect().top : Infinity;
    grid.querySelectorAll('[data-reveal]').forEach((el, i) => {
      if (sectionTop < window.innerHeight) {
        // Section already in viewport — reveal with stagger, no observer needed
        const delay = parseInt(el.dataset.revealDelay || '0', 10);
        setTimeout(() => el.classList.add('in-view'), delay);
      } else if (window._revealObserver) {
        window._revealObserver.observe(el);
      } else {
        el.classList.add('in-view');
      }
    });
  };

  try {
    const apiBase = (typeof window.__SVC_API_BASE__ !== 'undefined' ? window.__SVC_API_BASE__ : '/api/');
    const res = await fetch(apiBase + 'testimonials/public');
    if (res.ok) {
      const data = await res.json();
      const items = Array.isArray(data) ? data : (data.testimonials || []);
      renderCards(items.length > 0 ? items : FALLBACKS);
    } else {
      renderCards(FALLBACKS);
    }
  } catch (_) {
    renderCards(FALLBACKS);
  }
})();

function _showNextPoolClosing(products) {
  let soonest = null, soonestProduct = null;
  (products || []).forEach(p => {
    if (!p.next_closing_date) return;
    const d = new Date(p.next_closing_date);
    if (isNaN(d)) return;
    if (!soonest || d < soonest) { soonest = d; soonestProduct = p; }
  });
  if (!soonest) return;

  const days = Math.max(0, Math.ceil((soonest - Date.now()) / 86400000));
  const dateStr = soonest.toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' });
  const header = document.querySelector('#products .section-header');
  if (!header || document.getElementById('nextPoolClosing')) return;

  const el = document.createElement('div');
  el.id = 'nextPoolClosing';
  el.style.cssText = 'display:inline-flex;align-items:center;gap:10px;margin-top:16px;padding:9px 18px;border-radius:999px;background:rgba(254,194,79,0.12);border:1px solid rgba(254,194,79,0.3);color:#b8702a;font-weight:700;font-size:0.86rem;white-space:nowrap;max-width:calc(100vw - 48px);overflow-x:auto';
  el.innerHTML = `<i class="fa-solid fa-clock"></i> Next pool closes ${dateStr}${days <= 60 ? ` — <span style="color:#e0571a">${days} day${days === 1 ? '' : 's'} left</span>` : ''}${soonestProduct && soonestProduct.label ? ` · ${soonestProduct.label}` : ''}`;
  header.appendChild(el);
}

document.addEventListener('DOMContentLoaded', _applyLiveProductAverages);

/* ─── Live cattle herd status on the Cattle Investment product ─────────────
   Pulls aggregated herd data (purchased to date, breeds, average weight) from
   the fund-management herd and surfaces it on the home page cattle card and
   its "View Details" modal. */
async function _applyCattleHerdStatus() {
  let s;
  try {
    const r = await fetch('/api/products/cattle-stats');
    if (!r.ok) return;
    s = await r.json();
  } catch (_) { return; }
  if (!s || !s.total_purchased) return;

  const num    = n => Number(n || 0).toLocaleString('en-ZA');
  const esc    = x => String(x == null ? '' : x).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
  const weight = s.avg_current_weight || s.avg_entry_weight;

  // Rich "Live Herd Status" block injected into the cattle "View Details" modal
  if (typeof MODAL_DATA !== 'undefined' && MODAL_DATA.cattle) {
    const genders = (s.by_gender || []).filter(g => g.count > 0 && (g.label || '').toLowerCase() !== 'unspecified');
    const breeds  = (s.by_breed  || []).filter(b => b.count > 0 && (b.label || '').toLowerCase() !== 'unspecified');
    const totalG  = genders.reduce((a, g) => a + g.count, 0) || 1;
    const chip = txt => `<span style="font-size:0.78rem;background:rgba(255,255,255,0.08);color:#fff;border-radius:20px;padding:3px 11px">${txt}</span>`;

    const mortRate = s.total_purchased ? (s.mortality_count || 0) / s.total_purchased * 100 : 0;
    const mortLine = `<div style="font-size:0.76rem;color:var(--text-dim);margin-top:10px"><i class="fa-solid fa-heart-pulse" style="color:#22c55e"></i> Survival rate <strong style="color:#fff">${(100 - mortRate).toFixed(1)}%</strong></div>`;

    MODAL_DATA.cattle.herdHtml = `
      <div style="background:rgba(254,194,79,0.08);border:1px solid rgba(254,194,79,0.28);border-radius:14px;padding:16px 18px;margin:6px 0 18px">
        <div style="font-size:0.78rem;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#fec24f;margin-bottom:12px"><i class="fa-solid fa-cow"></i> Live Herd Status</div>
        <div style="display:flex;flex-wrap:wrap;gap:24px;margin-bottom:14px">
          <div><div style="font-size:1.3rem;font-weight:800;color:#fff">${num(s.total_purchased)}</div><div style="font-size:0.72rem;color:var(--text-dim)">purchased to date</div></div>
          ${weight ? `<div><div style="font-size:1.3rem;font-weight:800;color:#fff">${weight}<span style="font-size:0.85rem"> kg</span></div><div style="font-size:0.72rem;color:var(--text-dim)">average weight</div></div>` : ''}
        </div>
        ${genders.length ? `<div style="margin-bottom:${breeds.length ? '12px' : '0'}"><div style="font-size:0.72rem;color:var(--text-dim);margin-bottom:6px">Gender</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">${genders.map(g => chip(`${esc(g.label)}: <strong>${g.count}</strong> (${Math.round(g.count / totalG * 100)}%)`)).join('')}</div></div>` : ''}
        ${breeds.length ? `<div><div style="font-size:0.72rem;color:var(--text-dim);margin-bottom:6px">Breeds</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">${breeds.slice(0, 3).map(b => chip(`${esc(b.label)}: <strong>${Math.round(b.count / (breeds.reduce((a,x)=>a+x.count,0)||1) * 100)}%</strong>`)).join('')}</div></div>` : ''}
        ${mortLine}
      </div>`;
  }

  // Compact live-herd line on the cattle product card
  const detail = document.querySelector('.product-card[data-product="cattle"] .product-card__detail');
  if (detail && !detail.querySelector('[data-herd-row]')) {
    const row = document.createElement('div');
    row.className = 'detail-row';
    row.setAttribute('data-herd-row', '1');
    row.innerHTML = `<i class="fa-solid fa-cow"></i><span>${num(s.total_purchased)} cattle to date${weight ? ` · avg ${weight}kg` : ''}</span>`;
    detail.insertBefore(row, detail.firstChild);
  }
}

document.addEventListener('DOMContentLoaded', _applyCattleHerdStatus);

/* ─── Track record on the "View Details" modal (matured pools) ─────────────
   Shows pools matured, average achieved return, total paid back, and a bar
   per matured pool — the verifiable performance behind each product. */
async function _applyTrackRecord() {
  let data;
  try {
    const r = await fetch('/api/products/track-record');
    if (!r.ok) return;
    data = (await r.json()).data || {};
  } catch (_) { return; }

  /* THE SAME FAMILY RULE THE CARDS USE, for the same reason: these
     lists name the product types that existed when they were written,
     so the product typed simply `solar` that replaced solar_7yr/6yr/5yr
     belonged to no family here either, and its track record was dropped
     on the floor. A type that IS the key, or begins with the key and an
     underscore, is in that family too. */
  const _famDeclared = {
    cattle: ['cattle'],
    solar:  ['solar_7yr', 'solar_6yr', 'solar_5yr'],
    short:  ['short_term', 'smme'],
  };
  const fam = {};
  Object.keys(_famDeclared).forEach(k => {
    fam[k] = Array.from(new Set(_famDeclared[k].concat(
      Object.keys(data).filter(t => t === k || t.startsWith(k + '_')))));
  });
  const rand = n => 'R' + Number(n || 0).toLocaleString('en-ZA');

  Object.keys(fam).forEach(key => {
    if (typeof MODAL_DATA === 'undefined' || !MODAL_DATA[key]) return;
    let pools = [], paid = 0, sumA = 0, n = 0;
    fam[key].forEach(t => {
      const d = data[t]; if (!d) return;
      pools = pools.concat(d.pools || []);
      paid += d.total_paid_back || 0;
      sumA += (d.avg_actual_rate || 0) * (d.matured_count || 0);
      n += d.matured_count || 0;
    });
    if (!n) return;

    // Show the average delivered return only (no per-pool bar graph).
    MODAL_DATA[key].trackHtml = `
      <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:14px;padding:16px 18px;margin:6px 0 18px">
        <div style="font-size:0.78rem;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#fec24f;margin-bottom:12px"><i class="fa-solid fa-award"></i> Track Record</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">
          <div><div style="font-size:1.5rem;font-weight:800;color:#fec24f">${(sumA / n * 100).toFixed(2)}%</div><div style="font-size:0.72rem;color:var(--text-dim)">avg return achieved p.a.</div></div>
          <div><div style="font-size:1.5rem;font-weight:800;color:#fff">${n}</div><div style="font-size:0.72rem;color:var(--text-dim)">pool${n === 1 ? '' : 's'} matured</div></div>
          <div><div style="font-size:1.5rem;font-weight:800;color:#fff">${rand(paid)}</div><div style="font-size:0.72rem;color:var(--text-dim)">paid back</div></div>
        </div>
      </div>`;
  });
}

document.addEventListener('DOMContentLoaded', _applyTrackRecord);

/* ─── Live solar telematics (FoxESS / FoxCloud) on the Solar product ───────
   All three solar terms share one physical installation, so a single live
   feed (generation now, today, this month, total, CO₂ avoided) is surfaced
   on the home page solar card and its "View Details" modal. */
async function _applySolarTelemetry() {
  let s;
  try {
    const r = await fetch('/api/products/solar-stats');
    if (!r.ok) return;
    s = await r.json();
  } catch (_) { return; }
  if (!s || s.unavailable || (!s.total_kwh && !s.today_kwh && !s.current_power_kw)) return;

  const kwh = v => Number(v || 0).toLocaleString('en-ZA');
  const total = s.total_kwh >= 1000 ? `${(s.total_kwh / 1000).toFixed(1)} MWh` : `${kwh(s.total_kwh)} kWh`;
  const live = (s.current_power_kw || 0) > 0;
  const stat = (val, lbl) => `<div><div style="font-size:1.3rem;font-weight:800;color:#fff">${val}</div><div style="font-size:0.72rem;color:var(--text-dim)">${lbl}</div></div>`;

  if (typeof MODAL_DATA !== 'undefined' && MODAL_DATA.solar) {
    MODAL_DATA.solar.herdHtml = `
      <div style="background:rgba(34,197,94,0.09);border:1px solid rgba(34,197,94,0.3);border-radius:14px;padding:16px 18px;margin:6px 0 18px">
        <div style="display:flex;align-items:center;gap:8px;font-size:0.78rem;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#34d27f;margin-bottom:12px">
          <i class="fa-solid fa-solar-panel"></i> Live Solar Generation
          ${live ? '<span style="display:inline-flex;align-items:center;gap:5px;margin-left:auto;font-size:0.7rem;color:#22c55e;text-transform:none;letter-spacing:0"><span style="width:7px;height:7px;border-radius:50%;background:#22c55e;display:inline-block"></span> generating now</span>' : ''}
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">
          ${stat(`${(s.current_power_kw || 0).toLocaleString('en-ZA')}<span style="font-size:0.85rem"> kW</span>`, 'generating now')}
          ${stat(`${kwh(s.today_kwh)}<span style="font-size:0.85rem"> kWh</span>`, 'today')}
          ${stat(`${kwh(s.month_kwh)}<span style="font-size:0.85rem"> kWh</span>`, 'this month')}
          ${stat(total, 'total generated')}
          ${s.co2_avoided_kg ? stat(`${(s.co2_avoided_kg / 1000).toFixed(1)}<span style="font-size:0.85rem"> t</span>`, 'CO₂ avoided') : ''}
          ${s.device_count ? stat(s.device_count, `inverter${s.device_count === 1 ? '' : 's'}`) : ''}
        </div>
      </div>`;
  }

  // Live-generation line on the solar product card
  const card = document.querySelector('.product-card[data-product="solar"]');
  const descEl = card && card.querySelector('.product-card__desc');
  if (descEl && !card.querySelector('[data-solar-row]')) {
    const row = document.createElement('div');
    row.setAttribute('data-solar-row', '1');
    row.style.cssText = 'display:inline-flex;align-items:center;gap:7px;margin-top:10px;padding:5px 12px;border-radius:999px;background:rgba(34,197,94,0.12);border:1px solid rgba(34,197,94,0.3);color:#1f9d57;font-weight:700;font-size:0.78rem';
    row.innerHTML = `<i class="fa-solid fa-solar-panel"></i> ${live ? `Generating ${(s.current_power_kw || 0).toLocaleString('en-ZA')} kW now` : `${total} generated to date`}`;
    descEl.insertAdjacentElement('afterend', row);
  }
}

document.addEventListener('DOMContentLoaded', _applySolarTelemetry);

/* ─── Public product page: filter by risk band ───────────────────────── */
/* The offering's FAQs, from the same product_faqs rows the portal reads.
 *
 * Not written into index.html. These answers describe how a structure avoids
 * riba, and a second copy in static markup is a second thing to correct when
 * the wording changes — which it will, at least once, when the Sharia review
 * concludes. One source, corrected in the admin console.
 *
 * A failure leaves the section without its FAQ rather than without its
 * products: the wrap starts hidden and is only revealed once rows arrive. */
async function _loadEifFaqs() {
  const wrap = document.getElementById('eifFaqWrap');
  const list = document.getElementById('eifFaqList');
  if (!wrap || !list || wrap.dataset.loaded) return;
  wrap.dataset.loaded = '1';
  let faqs = [];
  try {
    const r = await fetch('/api/products/faqs?category=eif');
    if (r.ok) { const d = await r.json(); faqs = d.data || []; }
  } catch (_) { /* section renders without it */ }
  if (!faqs.length) return;
  const esc = t => String(t == null ? '' : t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  list.innerHTML = faqs.map(f => `
    <div class="eif-faq-item">
      <button class="eif-faq-q" type="button" onclick="toggleEifFaqItem(this)">
        <span>${esc(f.question)}</span><i class="fa-solid fa-chevron-down"></i>
      </button>
      <div class="eif-faq-a">${esc(f.answer)}</div>
    </div>`).join('');
  wrap.style.display = '';
}

function toggleEifFaqItem(btn) {
  const item = btn.closest('.eif-faq-item');
  if (!item) return;
  const wasOpen = item.classList.contains('open');
  item.parentElement.querySelectorAll('.eif-faq-item.open').forEach(i => i.classList.remove('open'));
  if (!wasOpen) item.classList.add('open');
}
window.toggleEifFaqItem = toggleEifFaqItem;

function filterProductsByRisk(risk, btn) {
  document.querySelectorAll('.product-risk-filter .prf-pill').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  let shown = 0;
  /* Scoped to #products. The EIF cards sit in their own .products-grid inside
     their own section, and an unscoped selector let the main section's risk
     pills empty a section they do not belong to — choosing "Low" hid two of
     the three EIF products with nothing on screen explaining why. */
  document.querySelectorAll('#products .products-grid .product-card').forEach(card => {
    if (card.classList.contains('product-card--hp-hidden')) return; // never reveal homepage-hidden products
    const match = risk === 'all' || card.getAttribute('data-risk') === risk;
    card.style.display = match ? '' : 'none';
    if (match) shown++;
  });
  const empty = document.getElementById('prfEmpty');
  if (empty) empty.style.display = shown === 0 ? 'block' : 'none';
}
window.filterProductsByRisk = filterProductsByRisk;
