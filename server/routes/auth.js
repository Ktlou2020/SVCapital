/* ═══════════════════════════════════════════════════════
   Auth Routes
   POST /api/auth/login
   POST /api/auth/register
   POST /api/auth/logout
   GET  /api/auth/me
   PUT  /api/auth/change-password
   POST /api/auth/forgot-password  (placeholder)
   ═══════════════════════════════════════════════════════ */
'use strict';

const router     = require('express').Router();
const bcrypt     = require('bcryptjs');
const jwt        = require('jsonwebtoken');
const crypto     = require('crypto');
const { v4: uuidv4 } = require('uuid');
const rateLimit  = require('express-rate-limit');
const pool       = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const FICA_CONSENT = require('../services/ficaConsent');
const FOREIGN      = require('../services/foreignInvestor');
const emailService = require('../services/email');
const audit        = require('../services/audit');
const staffTotp    = require('../services/staffTotp');
const sessionGuard = require('../services/sessionGuard');
const emailReach   = require('../services/emailReach');
const signupGate   = require('../services/signupGate');
const attackAlerts = require('../services/attackAlerts');

/* Strip HTML tags from user-controlled text fields to prevent stored XSS */
function stripHtml(str) {
  return (str || '').replace(/<[^>]*>/g, '').replace(/[<>]/g, '').trim();
}

const JWT_SECRET     = process.env.JWT_SECRET;
if (!JWT_SECRET) console.error('[auth] CRITICAL: JWT_SECRET env var is not set — token signing will fail');

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Too many login attempts. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const twoFaLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 5,
  message: { error: 'Too many 2FA attempts.' },
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { error: 'Too many registration attempts. Please try again in an hour.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const forgotLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  message: { error: 'Too many password reset requests. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

function generateRecoveryCodes() {
  const codes = [];
  for (let i = 0; i < 8; i++) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase(); // 10 chars
    codes.push(`${raw.slice(0,5)}-${raw.slice(5)}`); // format: XXXXX-XXXXX
  }
  return codes;
}
const JWT_EXPIRES_IN     = process.env.JWT_EXPIRES_IN || '30m';
const IS_PROD            = process.env.NODE_ENV === 'production';
const MAX_LOGIN_ATTEMPTS = 3;
const LOCKOUT_MINUTES    = 30;

if (!process.env.JWT_SECRET) {
  console.error('CRITICAL: JWT_SECRET env var is not set. Set this in Railway environment variables immediately.');
}

/* `req` is the request the session is being issued on. It is what lets the
   token carry an id of its own (so it can be signed out singly) and, where
   this browser has earned it, the binding to its httpOnly cookie — see
   services/sessionGuard. A caller with no request gets a token with an id and
   no binding, which is the safe direction to be wrong in. */
function signToken(user, req) {
  return jwt.sign(
    {
      id:         user.id,
      email:      user.email,
      role:       user.role,
      firstName:  user.first_name,
      lastName:   user.last_name,
      investorId: user.investor_id,
      ifaId:      user.ifa_id,
      ...sessionGuard.sessionClaims(req),
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

/* ─── POST /api/auth/login ─── */
router.post('/login', loginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid email address is required.' });
    }
    if (!password || typeof password !== 'string' || password.length < 1) {
      return res.status(400).json({ error: 'Password is required.' });
    }

    const { rows } = await pool.query(
      'SELECT * FROM users WHERE email = $1 LIMIT 1',
      [email.toLowerCase().trim()]
    );
    const user = rows[0];

    if (!user)
      return res.status(401).json({ error: 'Incorrect email or password.' });

    if (!user.is_active)
      return res.status(403).json({ error: 'Account is deactivated. Contact support.' });

    // Per-account lockout (mirrors staff-token lockout pattern)
    if (user.login_locked_until && new Date(user.login_locked_until) > new Date()) {
      const secsLeft = Math.ceil((new Date(user.login_locked_until) - Date.now()) / 1000);
      return res.status(429).json({
        error: `Account locked after too many failed attempts. Try again in ${Math.ceil(secsLeft / 60)} minute(s).`,
        lockedSecsRemaining: secsLeft,
      });
    }

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      const newAttempts = (user.login_attempts || 0) + 1;
      if (newAttempts >= MAX_LOGIN_ATTEMPTS) {
        await pool.query(
          `UPDATE users SET login_attempts = 0,
             login_locked_until = NOW() + INTERVAL '${LOCKOUT_MINUTES} minutes'
           WHERE id = $1`, [user.id]
        );
        // Audit account lock
        pool.query(
          `INSERT INTO audit_events (id, event_type, actor_id, user_email, description, ip_address, metadata)
           VALUES (gen_random_uuid()::TEXT, 'user.login_locked', $1, $2, $3, $4, $5)`,
          [user.id, user.email, 'Account locked after too many failed login attempts', req.ip || null, JSON.stringify({ attempts: newAttempts })]
        ).catch(() => {});
        return res.status(429).json({
          error: `Too many failed attempts. Account locked for ${LOCKOUT_MINUTES} minutes.`,
          lockedSecsRemaining: LOCKOUT_MINUTES * 60,
        });
      }
      await pool.query('UPDATE users SET login_attempts = $1 WHERE id = $2', [newAttempts, user.id]);
      // Audit failed login
      pool.query(
        `INSERT INTO audit_events (id, event_type, actor_id, user_email, description, ip_address, metadata)
         VALUES (gen_random_uuid()::TEXT, 'user.login_failed', $1, $2, $3, $4, $5)`,
        [user.id, user.email, 'Failed login attempt', req.ip || null, JSON.stringify({ attempts: newAttempts })]
      ).catch(() => {});
      const left = MAX_LOGIN_ATTEMPTS - newAttempts;
      return res.status(401).json({
        error: `Incorrect email or password. ${left} attempt${left !== 1 ? 's' : ''} remaining.`,
        attemptsLeft: left,
      });
    }
    // Clear failed attempts on successful password match
    await pool.query('UPDATE users SET login_attempts = 0, login_locked_until = NULL WHERE id = $1', [user.id]);

    /* A SIGN-UP THAT HAS NOT CONFIRMED ITS ADDRESS DOES NOT SIGN IN.
       Asked only now, after the password: whether an address is waiting on a
       link is not something to tell a person who cannot prove it is theirs.
       The link is sent again, within the limits it has always had, so the
       one thing they need is in their inbox when they go to look. */
    if (user.signup_gated && user.email_confirm_pending) {
      let sent = false;
      try {
        const out = await emailConfirm.issue(pool, user.id);
        if (out.token) {
          await emailService.sendEmailConfirmation(out.email, { firstName: out.firstName, token: out.token });
          sent = true;
        }
      } catch (err) { console.error('[email] confirmation link (at sign-in) failed:', err.message); }
      const to = emailConfirm.maskEmail(user.email);
      return res.status(403).json({
        code: signupGate.CODE,
        emailSentTo: to,
        resent: sent,
        error: sent
          ? `Please confirm your email address before signing in. We have just sent a new link to ${to} — open it and press Confirm. It may be in your spam folder.`
          : `Please confirm your email address before signing in. We sent a link to ${to} — open the latest one and press Confirm. It may be in your spam folder.`,
      });
    }

    // 2FA check: if enabled, issue a short-lived pending token instead of full JWT
    if (user.totp_enabled) {
      const pending2FAToken = jwt.sign(
        { purpose: '2fa_pending', userId: user.id },
        JWT_SECRET,
        { expiresIn: '5m' }
      );
      return res.json({ requires2FA: true, pending2FAToken });
    }

    /* THE OTHER DOOR INTO THE CONSOLE.
       An authenticator is now required on staff accounts, and the staff PIN
       login enforces it — but /admin/ admits anyone whose role is admin or
       director, and those accounts can also arrive here, on this table, with a
       password. Leaving this branch open would have made the whole mandate a
       formality: you would simply sign in the other way.

       ONLY admin and director. An investor's 2FA stays theirs to choose — this
       is about who can reach the console, not about making every client of the
       platform carry an authenticator.

       The password has already been checked above, so it is what proves
       identity for the enrolment that follows; no session is issued until an
       authenticator is attached. */
    if (['admin', 'director'].includes(user.role)) {
      const enrolToken = jwt.sign(
        { purpose: 'user_enrol', userId: user.id },
        JWT_SECRET,
        { expiresIn: '15m' }
      );
      const { generateSecret, otpauthUri } = require('../services/totp');
      const secret = generateSecret();
      return res.json({
        requiresEnrolment: true, enrolToken, secret,
        uri: otpauthUri(secret, user.email),
        error: 'Two-factor authentication is required on staff accounts. Set up your authenticator to continue.',
      });
    }

    // Feature B: login anomaly — track IP and alert on new location
    const newIp = (req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
    if (user.last_login_ip && user.last_login_ip !== newIp && newIp) {
      setImmediate(() => emailService.sendLoginAlert(user, { ip: newIp, time: new Date().toISOString() })
        .catch(err => console.error('[email] loginAlert failed:', err.message)));
    }
    await pool.query(
      'UPDATE users SET last_login = NOW(), last_login_ip = $1, last_login_at = NOW() WHERE id = $2',
      [newIp || null, user.id]
    );

    // Also update linked investor record if present
    if (user.investor_id) {
      const { rows: invRows } = await pool.query(
        'SELECT last_login_ip FROM investors WHERE id = $1', [user.investor_id]
      ).catch(() => ({ rows: [] }));
      const invRow = invRows[0];
      if (invRow && invRow.last_login_ip && invRow.last_login_ip !== newIp && newIp) {
        // investor row alert already covered by user alert above — just update tracking
      }
      await pool.query(
        'UPDATE investors SET last_login_ip = $1, last_login_at = NOW(), last_login = NOW() WHERE id = $2',
        [newIp || null, user.investor_id]
      ).catch(() => {});
    }

    const token = signToken(user, req);

    // Issue refresh token and persist session
    const refreshToken = uuidv4();
    await pool.query(
      'INSERT INTO sessions (user_id, refresh_token, expires_at, ip_address, user_agent) VALUES ($1,$2,NOW()+INTERVAL \'30 days\',$3,$4)',
      [user.id, refreshToken, newIp || null, req.headers['user-agent'] || null]
    );

    res.cookie('svc_token', token, {
      httpOnly: true,
      secure:   IS_PROD,
      sameSite: 'lax',
      maxAge:   30 * 60 * 1000,
    });
    res.cookie('svc_refresh', refreshToken, {
      httpOnly: true,
      secure:   IS_PROD,
      sameSite: 'lax',
      maxAge:   30 * 24 * 60 * 60 * 1000,
      path:     '/api/auth',
    });

    // Determine redirect URL based on role
    const redirectMap = {
      admin:        '/admin/index.html',
      director:     '/admin/index.html',
      investor:     '/portal/',
      ifa:          '/ifa/index.html',
      fund_manager: '/fund/index.html',
      staff:        '/team/hub.html',
    };

    setImmediate(() => audit.log({
      actorId: user.id, actorEmail: user.email, actorRole: user.role, action: 'user.login',
      entityType: 'users', entityId: user.id,
      description: `${user.role} login: ${user.email}`,
      ip: req.ip,
      platform: req.headers['x-platform'] || null,
    }));

    setImmediate(() => pool.query(
      'INSERT INTO user_login_events (user_id, investor_id, ip_address, user_agent) VALUES ($1, $2, $3, $4)',
      [user.id, user.investor_id || null, (req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 45), (req.headers['user-agent'] || '').slice(0, 200)]
    ).catch(e => console.error('[login event]', e.message)));

    res.json({
      token,
      user: {
        id:         user.id,
        email:      user.email,
        role:       user.role,
        firstName:  user.first_name,
        lastName:   user.last_name,
        investorId: user.investor_id,
        ifaId:      user.ifa_id,
      },
      redirect: redirectMap[user.role] || '/portal/',
    });
  } catch (err) {
    console.error('Login error:', err.message);
    const isDbDown = err.message && (
      err.message.includes('connect') ||
      err.message.includes('ECONNREFUSED') ||
      err.message.includes('timeout') ||
      err.message.includes('SSL') ||
      err.message.includes('password authentication') ||
      err.message.includes('does not exist')
    );
    if (isDbDown) {
      return res.status(503).json({ error: 'Database is currently unavailable. Please try again shortly.' });
    }
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── GET /api/auth/check-id?id_number=XXXXX ─── */
/* "Is this ID number a client of yours?" — answered to anybody, because the
   sign-up form asks it before the last step. Thirty an hour from one
   connection is a household of sign-ups with typing mistakes; the site-wide
   two thousand a quarter of an hour was a way to check a list. */
const checkIdLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many checks from this connection. Please try again later.' },
});
router.get('/check-id', checkIdLimiter, async (req, res) => {
  const raw = String(req.query.id_number || '').replace(/\D/g, '').slice(0, 13);
  if (!raw || raw.length !== 13) return res.json({ exists: false });
  try {
    const { rows } = await pool.query(
      'SELECT 1 FROM investors WHERE id_number = $1 LIMIT 1', [raw]
    );
    res.json({ exists: rows.length > 0 });
  } catch {
    res.json({ exists: false });
  }
});

/* ─── POST /api/auth/register ─── */
router.post('/register', registerLimiter, async (req, res) => {
  try {
    const {
      email, password, phone,
      idNumber, province, occupation, role = 'investor', nationality,
      riskProfile = 'moderate', referredBy = '', notes = '',
      /* Not defaulted to true any more. These three are the record that
         somebody agreed to something, and a default of true wrote that
         record for every caller that simply did not mention them — an
         older cached signup page, a direct post, anything. The browser has
         required the ticks for a long time; the server was taking its word
         for it by assuming the answer. */
      termsAccepted = false, ficaConsent = false, popiaAccepted = false,
      streetAddress, suburb, city, postalCode,
      /* The foreign investor funds process. countryOfResidence decides
         whether somebody is a non-resident — nationality does not, and the
         form has always asked for both while storing only the first. */
      countryOfResidence, usPerson,
    } = req.body;
    const firstName = stripHtml(req.body.firstName);
    const lastName  = stripHtml(req.body.lastName);

    /* An address, not "anything with an @ in it". The test used to be
       exactly that, and the value went into two tables and from there on to
       staff screens: <img src=x onerror=…>@a.co registered happily. No
       spaces, brackets, double quotes or backticks, a dot in the domain,
       and a sane length. An apostrophe before the @ is allowed: o'brien@
       is somebody's real address. */
    if (!email || typeof email !== 'string' || email.length > 254
        || !/^[^\s@<>()"`\\,;:]+@[^\s@<>()"'`\\,;:]+\.[^\s@<>()"'`\\,;:]{2,}$/.test(email.trim())) {
      return res.status(400).json({ error: 'Valid email address is required.' });
    }
    if (!password || typeof password !== 'string' || password.length < 1) {
      return res.status(400).json({ error: 'Password is required.' });
    }
    if (!email || !password || !firstName || !lastName)
      return res.status(400).json({ error: 'Email, password, first name and last name are required.' });

    /* Refused here, not only in the browser. A registration without this is
       a client the platform may not run FICA checks on, so it is not a
       client it can take money from. */
    if (!ficaConsent) {
      return res.status(400).json({
        error: 'FICA consent is required before an account can be opened.' });
    }

    /* ── The US person gate ────────────────────────────────────────────
     * Refused HERE, before anything is written, because the process says to
     * decline and declining after the account exists leaves a US person's
     * details on the platform — which is the thing the rule is avoiding.
     * Nothing is stored: not the refusal, not the email.
     *
     * Only asked of a non-resident, and a non-resident who does not answer
     * is refused too. A missing answer is not a no: the declaration IS the
     * control, and an account opened without one has nothing behind it. */
    const _usAnswer = FOREIGN.usPersonAnswer(usPerson);

    /* A YES IS REFUSED WHOEVER SENT IT. The process says "we strictly do not
       accept investments from US citizens or US persons" with no residency
       qualifier, so a US citizen living in Cape Town is refused exactly like
       one living in Boston. The first version of this only asked
       non-residents, which left that person never asked at all. */
    if (_usAnswer === true) {
      return res.status(403).json({ error: FOREIGN.US_PERSON_DECLINE });
    }

    /* AND AN UNANSWERED QUESTION IS REFUSED — but only from a caller that is
       new enough to have been able to ask it.
     *
     * countryOfResidence is the tell: every build of the signup page that
     * asks the US question also sends a country, and no build before it
     * sends either. Requiring the answer unconditionally would therefore
     * lock out everybody still on the installed app, who cannot ask and
     * cannot update until the next release — a far bigger hole than the one
     * it closes. They keep the behaviour they had; a yes is still refused
     * above if their page somehow sends one.
     *
     * This fallback is temporary and should go once 5.3 is out. */
    if (countryOfResidence && _usAnswer !== false) {
      return res.status(400).json({
        error: 'Please answer the US citizen and US person question before continuing.' });
    }

    if (password.length < 10)
      return res.status(400).json({ error: 'Password must be at least 10 characters.' });
    if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password))
      return res.status(400).json({ error: 'Password must contain uppercase, lowercase, and a number.' });

    /* CAN THIS ADDRESS RECEIVE MAIL? Asked before anything is written: an
       address at a domain reserved for examples, a throwaway inbox, or a
       domain with no mail server can never open the link, so it must never
       become a client record. See services/emailReach. */
    const reach = await emailReach.check(email);
    if (!reach.ok) {
      /* A reserved domain is not a typing mistake. Nobody owns a mailbox at
         example.com; the people who sign up under one are testing us. */
      if (reach.reason === 'reserved') attackAlerts.flag(res, 'signup_fake');
      return res.status(400).json({ error: reach.error, code: 'email_unreachable' });
    }

    /* AND HOW MANY FROM HERE ARE STILL WAITING? See services/signupGate. */
    const signupIp = req.ip || null;
    if (await signupGate.waitingFrom(pool, signupIp) >= signupGate.MAX_WAITING_PER_CONNECTION) {
      return res.status(429).json({ error: signupGate.TOO_MANY_WAITING, code: 'signups_waiting' });
    }

    // Only allow self-registration as investor (admins create other roles)
    const allowedSelfRoles = ['investor'];
    const userRole = allowedSelfRoles.includes(role) ? role : 'investor';

    // Check duplicate email
    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email.toLowerCase().trim()]);
    if (existing.rows.length > 0)
      return res.status(409).json({ error: 'An account with this email already exists.' });

    /* Check for a duplicate identity document.
     *
     * THIS ONLY EVER LOOKED FOR DIGITS. It stripped every non-digit from the
     * number and compared that, which is right for a 13-digit SA ID and
     * useless for a passport: "A12345678" was looked up as "12345678" while
     * the row INSERTED below keeps the raw value, so a passport could never
     * match an existing one and the same passport could open any number of
     * accounts. That did not matter while international registration was
     * closed. It matters now.
     *
     * Both forms are compared, and the passport one case-insensitively and
     * ignoring spaces, because a passport is typed by hand and the field's
     * uppercase styling is CSS — it does not change the value sent. */
    if (idNumber) {
      const idDigits = String(idNumber).replace(/\D/g, '').slice(0, 13);
      const idRaw    = String(idNumber).trim();
      const dupId = await pool.query(
        `SELECT 1 FROM investors
          WHERE id_number = $1
             OR UPPER(REPLACE(COALESCE(id_number, ''), ' ', '')) = UPPER(REPLACE($2, ' ', ''))
          LIMIT 1`,
        [idDigits, idRaw]);
      if (dupId.rows.length > 0)
        return res.status(409).json({
          error: 'An account with this ID or passport number already exists. '
               + 'Please log in or reset your password.' });
    }

    const hash = await bcrypt.hash(password, 12);

    // Create user
    /* email_confirm_pending: this is the one door through which an address
       arrives that nobody has shown to be theirs. See services/emailConfirm. */
    const { rows: [newUser] } = await pool.query(`
      INSERT INTO users (email, password_hash, role, first_name, last_name, email_confirm_pending,
                         signup_gated, signup_ip)
      VALUES ($1, $2, $3, $4, $5, true, true, $6)
      RETURNING id, email, role, first_name, last_name
    `, [email.toLowerCase().trim(), hash, userRole, firstName.trim(), lastName.trim(), signupIp]);

    /* The link, sent after the response and never in its way: a sign-up
       must not fail because an email could not be sent. The dashboard
       offers "Send it again". */
    setImmediate(async () => {
      try {
        const out = await emailConfirm.issue(pool, newUser.id);
        if (out.token) await emailService.sendEmailConfirmation(out.email, { firstName: out.firstName, token: out.token });
      } catch (err) { console.error('[email] confirmation link failed:', err.message); }
    });

    // Auto-create investor profile
    if (userRole === 'investor') {
      const _chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      const invId = 'SVC-' + Array.from({length: 6}, () => _chars[Math.floor(Math.random() * _chars.length)]).join('');
      /* Unique by construction and retried against the index, rather than
         5 random characters and hope. See services/referralCode.js. */
      const referralCode = require('../services/referralCode').newCode();

      const { gender, heardAboutUs } = req.body;
      /* Retried on a referral-code collision. The code carries a unique index
         now, so a clash raises 23505 and would otherwise fail the whole
         signup — the one moment where failing is least acceptable. Only the
         code is regenerated; everything else about the row is unchanged. */
      let code = referralCode;
      for (let attempt = 0; ; attempt++) {
        try {
          await pool.query(`
            INSERT INTO investors
              (id, first_name, last_name, email, phone, id_number, province, occupation,
               risk_profile, referred_by, notes, gender, heard_about_us,
               street_address, suburb, address, postal_code, nationality,
               country_of_residence, residency_status,
               us_person, us_person_declared_at, us_person_declaration_version,
               investor_type,
               kyc_status, status, wallet_balance, referral_code, date_joined)
            /* 'individual' is not a default here, it is a fact: this form
               signs up a natural person. An entity reaches the platform as a
               sub-account opened by one. */
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
                    $20, $21, $22, CASE WHEN $22::boolean IS NULL THEN NULL ELSE NOW() END, $23,
                    /* 'unconfirmed', not 'active': it becomes a client's record
                       when the address is confirmed (signupGate.completed).
                       Until then staff lists leave it out. */
                    'individual', 'pending', 'unconfirmed', 0, $19, NOW())
          `, [invId, firstName.trim(), lastName.trim(),
              email.toLowerCase().trim(), phone || null,
              idNumber || null, province || null, occupation || null,
              riskProfile || 'moderate', referredBy || null, notes || null,
              gender || null, heardAboutUs || null,
              streetAddress || null, suburb || null, city || null, postalCode || null,
              /* The signup form asks this of international clients and requires
                 an answer, then buried it in the notes string. Stored properly
                 now, so the nightly FICA sweep reads a column instead of a
                 backfill guessing at one.

                 Spelled out rather than left to the column DEFAULT: an INSERT
                 that names a column and passes NULL stores NULL — the default
                 only fires when the column is omitted from the statement
                 altogether, which this one cannot do because it is positional.
                 An SA registration sends no nationality and gets the same
                 answer its ID number already gives. */
              stripHtml(nationality) || 'South African',
              code,
              /* $20–$23. Residency is recorded for EVERY registration, not
                 only foreign ones: "resident, and here is the country they
                 said" is a fact worth holding, and leaving it blank for South
                 Africans would make the column mean "foreign" rather than
                 "where they live". The US answer is only ever false here —
                 true was refused above, before anything was written. */
              stripHtml(countryOfResidence) || null,
              (countryOfResidence && !FOREIGN.countryIsSA(countryOfResidence))
                ? FOREIGN.NON_RESIDENT : FOREIGN.RESIDENT,
              FOREIGN.usPersonAnswer(usPerson),
              FOREIGN.usPersonAnswer(usPerson) === null ? null : FOREIGN.US_PERSON_VERSION]);
          break;
        } catch (insErr) {
          const clash = insErr.code === '23505' &&
                        /investors_referral_code_uniq/.test(insErr.constraint || insErr.message || '');
          if (!clash || attempt >= 7) throw insErr;
          code = require('../services/referralCode').newCode();
        }
      }

      // Link investor_id on user
      await pool.query('UPDATE users SET investor_id = $1 WHERE id = $2', [invId, newUser.id]);
      newUser.investor_id = invId;

      // Record policy acceptances for compliance audit trail
      const _acceptedAt = new Date().toISOString();
      const _ip  = (req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || null;
      const _ua  = req.headers['user-agent'] || null;
      /* Each acceptance carries its OWN version. The FICA consent is on 2.0
         because its wording widened to name all four checks; the others
         have not changed. A single hardcoded version for the lot is how a
         widened consent gets filed as though it were the old narrow one. */
      const _acceptances = [
        /* 1.1 adds clause 27, non-resident (foreign) investors: no US
           persons, rands only, the Client pays all FX costs and carries the
           rate risk, own account only, exchange control reporting, manual
           verification and payout. The version moves because the wording a
           client accepts has to be the wording recorded against them.
           Clients who accepted 1.0 are not re-prompted: clause 27 applies
           only to non-residents, and a non-resident signs the separate
           declaration that carries the same undertakings. */
        { type: 'terms_of_service', flag: termsAccepted, version: '1.1' },
        { type: 'privacy_policy',   flag: termsAccepted, version: '1.0' },  // bundled in same checkbox
        { type: 'popia_notice',     flag: popiaAccepted, version: '1.0' },
        { type: 'fica_consent',     flag: ficaConsent,   version: FICA_CONSENT.VERSION },
        { type: 'risk_disclaimer',  flag: true,          version: '1.0' },  // implied at registration
      ];
      /* AWAITED, and the failures are not swallowed.
         These five inserts used to be fired without await and with
         `.catch(() => {})`, so the response went out while they were still in
         flight and any that failed left no trace at all. A consent record is
         the thing you have to be able to produce years later to show what a
         person agreed to — losing one silently is the worst available
         outcome, and the FICA row is the one that matters most. It was caught
         exactly that way: a registration returned 200 with the other four
         rows written and fica_consent simply not there yet.
         Still non-fatal: a failure here is logged with the investor and the
         document, so it can be reconstructed, rather than refusing a
         registration the person completed correctly. */
      await Promise.all(_acceptances
        .filter(acc => acc.flag)
        .map(acc => pool.query(
          `INSERT INTO accepted_client_documents (investor_id, document_type, document_version, accepted_at, ip_address, user_agent)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [invId, acc.type, acc.version, _acceptedAt, _ip, _ua]
        ).catch(err => console.error(
          `[register] CONSENT NOT RECORDED investor=${invId} document=${acc.type} v${acc.version}:`,
          err.message))));

      /* THE WELCOME EMAIL AND THE REFERRER'S POINTS ARE NOT SENT FROM HERE
         ANY MORE. Both used to follow at once, for an address nobody had yet
         shown to be anybody's: a welcome to a mailbox that might belong to a
         stranger, and points to a referrer for a "client" who might not
         exist. They follow the confirmation instead — signupGate.completed. */
    }

    const token = signToken({ ...newUser, investor_id: newUser.investor_id }, req);

    // Issue refresh token and persist session
    const refreshToken = uuidv4();
    await pool.query(
      'INSERT INTO sessions (user_id, refresh_token, expires_at, ip_address, user_agent) VALUES ($1,$2,NOW()+INTERVAL \'30 days\',$3,$4)',
      [newUser.id, refreshToken, (req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || null, req.headers['user-agent'] || null]
    );

    res.cookie('svc_token', token, {
      httpOnly: true,
      secure:   IS_PROD,
      sameSite: 'lax',
      maxAge:   30 * 60 * 1000,
    });
    res.cookie('svc_refresh', refreshToken, {
      httpOnly: true,
      secure:   IS_PROD,
      sameSite: 'lax',
      maxAge:   30 * 24 * 60 * 60 * 1000,
      path:     '/api/auth',
    });

    res.status(201).json({
      token,
      user: {
        id:         newUser.id,
        email:      newUser.email,
        role:       newUser.role,
        firstName:  newUser.first_name,
        lastName:   newUser.last_name,
        investorId: newUser.investor_id || null,
      },
      /* Nothing a client has to act on now reads this; the dashboard asks
         /api/email-confirmation. Here so a sign-up screen can say "check
         your inbox". */
      emailConfirmPending: true,
      /* The session above can finish the sign-up — upload the documents
         chosen on the form — and nothing else until the link is opened.
         The page to go to next is the one that says so. */
      confirmBeforeUse: true,
      emailSentTo: emailConfirm.maskEmail(newUser.email),
      redirect: '/login.html',
    });
  } catch (err) {
    console.error('Register error:', err.message);
    const isDbDown = err.message && (
      err.message.includes('connect') ||
      err.message.includes('ECONNREFUSED') ||
      err.message.includes('timeout') ||
      err.message.includes('SSL') ||
      err.message.includes('password authentication') ||
      err.message.includes('does not exist')
    );
    if (isDbDown) {
      return res.status(503).json({ error: 'Database is currently unavailable. Please try again shortly.' });
    }
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── GET /api/auth/me ─── */
router.get('/me', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, email, role, first_name, last_name, investor_id, ifa_id, is_active, last_login, created_at, totp_enabled FROM users WHERE id = $1',
      [req.user.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'User not found.' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/auth/logout ─── */
router.post('/logout', async (req, res) => {
  /* SIGNING OUT ENDS THE SESSION. It used to clear two cookies and leave the
     token itself good for up to eight hours — anybody holding a copy of it
     stayed signed in after its owner had left. The token presented here is
     now recorded as revoked by its own id, so this device's session ends and
     no other device's does.

     Best effort by design: /logout must always succeed in clearing the
     browser, even with a token too old to carry an id or one that has
     already expired. */
  try {
    const h = req.headers['authorization'];
    const presented = (h && h.startsWith('Bearer ') ? h.slice(7) : null) || req.cookies?.svc_token;
    if (presented) {
      const payload = jwt.verify(presented, JWT_SECRET, { algorithms: ['HS256'] });
      await sessionGuard.revokeToken(pool, payload);
    }
  } catch (_) { /* nothing to revoke */ }
  await pool.query('DELETE FROM sessions WHERE refresh_token=$1', [req.cookies?.svc_refresh]).catch(() => {});
  res.clearCookie('svc_token');
  res.clearCookie('svc_refresh', { path: '/api/auth' });
  res.json({ success: true });
});

/* ─── PUT /api/auth/change-password ─── */
router.put('/change-password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword)
      return res.status(400).json({ error: 'currentPassword and newPassword required.' });
    if (newPassword.length < 10)
      return res.status(400).json({ error: 'New password must be at least 10 characters.' });
    if (!/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword))
      return res.status(400).json({ error: 'New password must contain uppercase, lowercase, and a number.' });

    const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'User not found.' });

    const match = await bcrypt.compare(currentPassword, rows[0].password_hash);
    if (!match) return res.status(401).json({ error: 'Current password is incorrect.' });

    const newHash = await bcrypt.hash(newPassword, 12);
    await pool.query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [newHash, req.user.id]);

    /* A changed password is very often changed BECAUSE somebody else has the
       old one, so every other session ends here. This device's refresh token
       is kept and it is handed a fresh access token, so the person who just
       changed their password is not the one thrown out by it. */
    const keep = req.cookies?.svc_refresh || null;
    const { rows: kept } = keep
      ? await pool.query('SELECT * FROM sessions WHERE refresh_token = $1 AND user_id = $2', [keep, req.user.id])
      : { rows: [] };
    await sessionGuard.revokeAccount(pool, { userId: req.user.id });
    if (kept[0]) {
      await pool.query(
        'INSERT INTO sessions (user_id,refresh_token,expires_at,ip_address,user_agent) VALUES ($1,$2,$3,$4,$5)',
        [kept[0].user_id, kept[0].refresh_token, kept[0].expires_at, kept[0].ip_address, kept[0].user_agent]
      ).catch(() => {});
    }
    const { rows: fresh } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const token = fresh[0] ? signToken(fresh[0], req) : null;
    if (token) res.cookie('svc_token', token, { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: 30 * 60 * 1000 });
    res.json({ success: true, token });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/auth/forgot-password ─── */
router.post('/forgot-password', forgotLimiter, async (req, res) => {
  const { email: rawEmail } = req.body;
  if (!rawEmail) return res.status(400).json({ error: 'Email is required.' });
  const emailAddr = rawEmail.toLowerCase().trim();

  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, COALESCE(u.first_name, i.first_name) AS first_name
       FROM users u
       LEFT JOIN investors i ON i.email = u.email
       WHERE u.email = $1`,
      [emailAddr]
    );
    // Always return success to avoid email enumeration
    if (rows.length > 0) {
      const user = rows[0];

      // Per-email cooldown: only block if a SHORT-LIVED token (≤30 min) with >20 min
      // remaining exists — meaning a reset email was sent in the last 10 minutes.
      // 7-day first-time-setup tokens are excluded so users can always request a new link.
      const { rows: recent } = await pool.query(
        `SELECT jti FROM password_reset_tokens
         WHERE user_id=$1 AND used=false
           AND expires_at > NOW() + INTERVAL '20 minutes'
           AND expires_at <= NOW() + INTERVAL '31 minutes'`,
        [user.id]
      );
      if (!recent.length) {
        const jti = crypto.randomBytes(16).toString('hex');
        const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 min
        const token = jwt.sign(
          { sub: user.id, purpose: 'password_reset', jti },
          JWT_SECRET,
          { expiresIn: '30m' }
        );
        // Invalidate any previous unused tokens for this user
        await pool.query('DELETE FROM password_reset_tokens WHERE user_id=$1 AND used=false', [user.id]);
        // Record this token so it can only be used once
        await pool.query(
          'INSERT INTO password_reset_tokens (jti, user_id, expires_at) VALUES ($1, $2, $3)',
          [jti, user.id, expiresAt]
        );
        const resetLink = `${process.env.BASE_URL || 'https://platform.svcapital.co.za'}/reset-password.html?token=${token}`;
        setImmediate(() => emailService.sendPasswordReset(user.email, user.first_name, resetLink)
          .catch(err => console.error('[email] reset failed:', err.message)));
      } else {
        console.warn(`[auth] forgot-password cooldown: skipped resend for ${emailAddr}`);
      }
    } else {
      // No users row yet — search all profile tables so any registered person
      // (investor, IFA, or employee) can set up their login via the reset flow.
      let profile = null;
      let setupRole = 'investor';
      let extraCol = null;   // column name for the profile FK
      let extraVal = null;   // FK value

      // 1. Investors
      const { rows: invRows } = await pool.query(
        `SELECT id, first_name, last_name FROM investors
         WHERE LOWER(email) = $1 AND status = 'active'`,
        [emailAddr]
      );
      if (invRows.length > 0) {
        profile   = invRows[0];
        setupRole = 'investor';
        extraCol  = 'investor_id';
        extraVal  = profile.id;
      }

      // 2. IFAs
      if (!profile) {
        const { rows: ifaRows } = await pool.query(
          `SELECT id, first_name, last_name FROM ifas
           WHERE LOWER(email) = $1 AND status = 'active'`,
          [emailAddr]
        );
        if (ifaRows.length > 0) {
          profile   = ifaRows[0];
          setupRole = 'ifa';
          extraCol  = 'ifa_id';
          extraVal  = profile.id;
        }
      }

      // 3. Employees (admins, fund managers, directors, support staff)
      if (!profile) {
        const { rows: empRows } = await pool.query(
          `SELECT id, first_name, last_name, role FROM employees
           WHERE LOWER(email) = $1 AND status IN ('active','onboarding')`,
          [emailAddr]
        );
        if (empRows.length > 0) {
          profile   = empRows[0];
          const roleMap = { director:'director', admin:'admin', fund_manager:'fund_manager', ifa:'ifa' };
          setupRole = roleMap[profile.role] || 'staff';
          // No FK column — employees link via email
        }
      }

      if (profile) {
        const firstName = profile.first_name || '';
        const lastName  = profile.last_name  || '';
        const tempHash  = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);

        // Build INSERT — conditionally include the profile FK column
        const fkClause  = extraCol ? `, ${extraCol}` : '';
        const fkParam   = extraCol ? ', $6' : '';
        const onConflict = extraCol
          ? `SET ${extraCol} = COALESCE(users.${extraCol}, EXCLUDED.${extraCol})`
          : `SET updated_at = NOW()`;
        const insertParams = extraCol
          ? [emailAddr, tempHash, setupRole, firstName, lastName, extraVal]
          : [emailAddr, tempHash, setupRole, firstName, lastName];

        const { rows: [newUser] } = await pool.query(`
          INSERT INTO users (email, password_hash, role, first_name, last_name${fkClause})
          VALUES ($1, $2, $3, $4, $5${fkParam})
          ON CONFLICT (email) DO UPDATE ${onConflict}
          RETURNING id, email, first_name
        `, insertParams);

        const jti       = crypto.randomBytes(16).toString('hex');
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7-day setup link
        const token     = jwt.sign(
          { sub: newUser.id, purpose: 'password_reset', jti },
          JWT_SECRET,
          { expiresIn: '7d' }
        );
        await pool.query('DELETE FROM password_reset_tokens WHERE user_id=$1 AND used=false', [newUser.id]);
        await pool.query(
          'INSERT INTO password_reset_tokens (jti, user_id, expires_at) VALUES ($1, $2, $3)',
          [jti, newUser.id, expiresAt]
        );
        const setupLink = `${process.env.BASE_URL || 'https://platform.svcapital.co.za'}/reset-password.html?token=${token}`;
        setImmediate(() => emailService.sendAccountSetup(newUser.email, firstName || emailAddr, setupLink)
          .catch(err => console.error('[email] first-time setup failed:', err.message)));
        console.log(`[auth] forgot-password: created login (${setupRole}) + sent setup link to ${emailAddr}`);
      }
    }
    res.json({ success: true, message: 'If this email is registered, a reset link has been sent.' });
  } catch (err) {
    console.error('/forgot-password error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/auth/reset-password ─── */
router.post('/reset-password', async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password) return res.status(400).json({ error: 'Token and new password are required.' });
  /* 10, matching registration (line 310) and the change-password route (534).
     This route alone accepted 8, so a password reset could set a password that
     registration would have refused — the weakest rule in the system was the
     one reachable from an emailed link. Aligning upward: nothing that was
     allowed before is now allowed by a lower bar, and no existing password is
     affected, since login does not re-check length. */
  if (password.length < 10) return res.status(400).json({ error: 'Password must be at least 10 characters.' });

  try {
    const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (payload.purpose !== 'password_reset') return res.status(400).json({ error: 'Invalid reset token.' });

    // Enforce one-time-use: check jti in DB and mark as used atomically
    if (!payload.jti) return res.status(400).json({ error: 'Invalid reset token format.' });
    const { rows: tokenRows } = await pool.query(
      `UPDATE password_reset_tokens SET used=true, used_at=NOW()
       WHERE jti=$1 AND used=false AND expires_at > NOW()
       RETURNING user_id`,
      [payload.jti]
    );
    if (!tokenRows[0]) return res.status(400).json({ error: 'This reset link has already been used or has expired. Please request a new one.' });

    const hash = await bcrypt.hash(password, 12);
    /* Whoever completes a reset has read mail sent to this address, which
       is the same proof the confirmation link asks for. */
    const { rows } = await pool.query(
      `UPDATE users SET password_hash = $1, updated_at = NOW(), ${emailConfirm.confirmedByResetSQL()} WHERE id = $2 RETURNING email`,
      [hash, payload.sub]
    );
    if (!rows[0]) return res.status(404).json({ error: 'User not found.' });

    /* Whoever was signed in with the old password is signed out by the new
       one. A reset that left an intruder's session running would have fixed
       the lock and left them inside. */
    await sessionGuard.revokeAccount(pool, { userId: payload.sub });
    /* And if this was a sign-up still waiting on its link, it is a client's
       account now — the same step the link would have taken. */
    await signupGate.completed(pool, payload.sub, { emailService })
      .catch(err => console.error('[auth] could not complete the sign-up after a reset:', err.message));

    console.log(`[auth] password reset for ${rows[0].email}`);
    res.json({ success: true, message: 'Password updated successfully. You can now log in.' });
  } catch (err) {
    if (err.name === 'TokenExpiredError') return res.status(400).json({ error: 'Reset link has expired. Please request a new one.' });
    if (err.name === 'JsonWebTokenError') return res.status(400).json({ error: 'Invalid reset link.' });
    console.error('/reset-password error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── Shared helpers ─── */
/* The role a member of staff signs in with — derived from their job title and
   level, then raised by the apps they have been granted. Lives in
   services/staffRole so that "who is an admin" has one answer: the sign-in
   path and anything that needs to list the admins (who to email, for one)
   both ask it there. */
const { elevateRoleByApps, empToJwtRole } = require('../services/staffRole');
const emailConfirm = require('../services/emailConfirm');

async function issueStaffJwt(emp, res) {
  const { rows: userRows } = await pool.query(
    'SELECT id FROM users WHERE email = $1 LIMIT 1', [emp.email]
  );
  const apps = (Array.isArray(emp.app_access) && emp.app_access.length) ? emp.app_access : ['employee'];
  // Role is derived from the title and elevated by the granted apps, so a person
  // granted the Admin Console app receives the 'admin' privileges its role-gated
  // APIs require (titles are just labels under per-individual access).
  const jwtRole = elevateRoleByApps(empToJwtRole(emp.role, emp.level), apps);
  const token = jwt.sign({
    id:        userRows[0]?.id || emp.id,
    email:     emp.email,
    role:      jwtRole,
    firstName: emp.first_name,
    lastName:  emp.last_name,
    empId:     emp.id,
    level:     emp.level || null,
    apps,
    ...sessionGuard.sessionClaims(res.req),
  }, JWT_SECRET, { expiresIn: '8h' }); // staff tokens must match cookie duration
  res.cookie('svc_token', token, {
    httpOnly: true, secure: IS_PROD,
    sameSite: 'lax',
    maxAge: 8 * 60 * 60 * 1000,
  });
  return { token, role: jwtRole };
}

/* ─── POST /api/auth/staff-lookup ───────────────────────────────────────────
   Returns employee display fields for the email-lookup step.
   Does NOT return id_number or pin_hash — PIN validation is server-only.
   Returns pin_set so the client knows whether to show "temp PIN" or "your PIN",
   and locked/lockedSecsRemaining so the UI can show a countdown.

   NOBODY IS SIGNED IN WHEN THIS ANSWERS, so it returns what the greeting on
   the next screen shows and nothing else. It used to return the employee's
   id, level, department and the list of tools they have been granted, which
   is a map of who is worth attacking, handed to anyone who typed an address.
   The session a successful sign-in returns carries those; this does not.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/staff-lookup', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email is required.' });

    const { rows } = await pool.query(
      `SELECT first_name, last_name, email, role,
              avatar_initials, avatar_color,
              pin_set, login_locked_until, totp_enabled
       FROM employees
       WHERE email = $1 AND status = 'active'
       LIMIT 1`,
      [email.toLowerCase().trim()]
    );
    if (!rows[0]) return res.status(200).json({ message: 'If an account exists, login instructions have been sent.' });

    const emp = rows[0];
    const locked = !!(emp.login_locked_until && new Date(emp.login_locked_until) > new Date());
    const lockedSecsRemaining = locked
      ? Math.ceil((new Date(emp.login_locked_until) - Date.now()) / 1000) : 0;

    const { login_locked_until: _drop, ...safeEmp } = emp;
    res.json({ employee: safeEmp, locked, lockedSecsRemaining });
  } catch (err) {
    console.error('Staff lookup error:', err.message);
    res.status(500).json({ error: 'Could not connect to the staff directory. Please try again.' });
  }
});

/* ─── THE STAFF DOOR ────────────────────────────────────────────────────────
   The six digits a staff member types here are a Google Authenticator code.
   They are not a PIN, and a PIN will not open this door at all.

   The PIN still exists and is still accepted in exactly two places, NEITHER OF
   WHICH IS A LOGIN. First, enrolment: it proves who is claiming the account
   before an authenticator is attached to it. Second, lost-phone recovery,
   where it sits beside a single-use recovery code, so that losing a phone does
   not reduce the account to one secret. Both are gated so that neither can
   stand in for the code — enrolment is refused the moment totp_enabled is
   true, and recovery spends a code that then never works again.

   The enforcement is this: an employee with no authenticator is issued no
   session, whatever they type. The only thing they can do is enrol. That is
   also why the enrolment path has to exist at all. Nobody was enrolled when
   this shipped, and enrolment used to live inside the console — a mandate
   without a way in would simply have been a locked door with the whole
   company on the outside of it.
   ──────────────────────────────────────────────────────────────────────── */

const STAFF_COLS = `id, first_name, last_name, email, role, level, department,
              status, avatar_initials, avatar_color, xp_points, app_access,
              pin_hash, pin_set, login_attempts, login_locked_until,
              totp_enabled, setup_code_hash, setup_code_expires, setup_code_source,
              setup_code_sent_at`;

async function loadActiveStaff(email) {
  const { rows } = await pool.query(
    `SELECT ${STAFF_COLS} FROM employees
      WHERE email = $1 AND status = 'active' LIMIT 1`,
    [String(email || '').toLowerCase().trim()]
  );
  return rows[0] || null;
}

const staffDomainOk = email =>
  String(email || '').toLowerCase().trim().endsWith('@svcapital.co.za');

/* A live lockout, as a ready response, or null. */
function staffLockout(emp) {
  if (!(emp.login_locked_until && new Date(emp.login_locked_until) > new Date())) return null;
  const secsLeft = Math.ceil((new Date(emp.login_locked_until) - Date.now()) / 1000);
  return { status: 429, body: {
    error: `Account locked after too many failed attempts. Try again in ${Math.ceil(secsLeft / 60)} minute(s).`,
    lockedSecsRemaining: secsLeft } };
}

/* Counts a wrong guess and locks the account at the limit. Every path that
   takes a secret goes through this, so a wrong code costs exactly what a wrong
   PIN costs and neither can be ground down while the other is being watched. */
async function countStaffFailure(emp, what) {
  const newAttempts = (emp.login_attempts || 0) + 1;
  if (newAttempts >= MAX_LOGIN_ATTEMPTS) {
    await pool.query(
      `UPDATE employees SET login_attempts = 0,
         login_locked_until = NOW() + INTERVAL '${LOCKOUT_MINUTES} minutes'
       WHERE id = $1`, [emp.id]);
    return { status: 429, body: {
      error: `Too many failed attempts. Account locked for ${LOCKOUT_MINUTES} minutes.`,
      lockedSecsRemaining: LOCKOUT_MINUTES * 60 } };
  }
  await pool.query('UPDATE employees SET login_attempts = $1 WHERE id = $2', [newAttempts, emp.id]);
  const left = MAX_LOGIN_ATTEMPTS - newAttempts;
  return { status: 401, body: {
    error: `${what}. ${left} attempt${left !== 1 ? 's' : ''} remaining.`,
    attemptsLeft: left } };
}

const clearStaffFailures = emp =>
  pool.query('UPDATE employees SET login_attempts = 0, login_locked_until = NULL WHERE id = $1', [emp.id]);

/* The PIN check, for lost-phone recovery. A PIN somebody chose, and nothing
   else: this used to fall back to the last four digits of id_number for
   anybody who had never set one, which made a number printed on their ID
   document a credential. */
async function pinMatches(emp, pin) {
  return (emp.pin_set && emp.pin_hash) ? bcrypt.compare(String(pin), emp.pin_hash) : false;
}

/* What somebody may prove themselves with in order to BEGIN enrolment, and
   which of the two it was.

     'code' — a one-time setup code: emailed to their work address, issued by
              an administrator, or written by a seed. The only way in for a
              member of staff who has never chosen a PIN, and the way back for
              one who has forgotten theirs.
     'pin'  — the PIN they already had.

   The code is tried first so that an administrator can get somebody past a
   PIN they no longer remember. */
async function proveForEnrolment(emp, secret) {
  if (await staffTotp.setupCodeMatches(emp, secret)) return 'code';
  if (await pinMatches(emp, secret)) return 'pin';
  return null;
}

/* The rules the chosen PIN has to meet. It is no longer a login credential, so
   this is about the recovery path being worth something rather than about the
   front door. */
function pinRuleError(pin) {
  if (!/^\d{6}$/.test(String(pin || ''))) return 'PIN must be exactly 6 digits.';
  if (/^(.)\1{5}$/.test(pin)) return 'PIN cannot be the same digit six times.';
  if (/^(012345|123456|234567|345678|456789|987654|876543|765432|654321|543210)$/.test(pin))
    return 'PIN cannot be a simple sequence.';
  return null;
}

const sixDigits = v => String(v || '').replace(/\s/g, '');

/* What the login page is allowed to know about the employee it just signed in.
   StaffAuth.setSession wants the display fields; pin_hash and id_number are
   not display fields and never leave here. */
const publicStaff = emp => ({
  id: emp.id, email: emp.email, first_name: emp.first_name, last_name: emp.last_name,
  role: emp.role, level: emp.level, department: emp.department,
  avatar_initials: emp.avatar_initials, avatar_color: emp.avatar_color,
  xp_points: emp.xp_points, app_access: emp.app_access,
  pin_set: emp.pin_set, totp_enabled: emp.totp_enabled,
});

/* ─── POST /api/auth/staff-token ────────────────────────────────────────────
   Email + authenticator code -> staff session. This is the whole login.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/staff-token', async (req, res) => {
  try {
    const { email } = req.body;
    const code = sixDigits(req.body.code);
    if (!email || !code) return res.status(400).json({ error: 'Email and authenticator code are required.' });
    if (!/^\d{6}$/.test(code))
      return res.status(400).json({ error: 'Enter the 6-digit code from your authenticator app.' });
    if (!staffDomainOk(email))
      return res.status(403).json({ error: 'Only @svcapital.co.za accounts may sign in here.' });

    const emp = await loadActiveStaff(email);
    if (!emp) return res.status(404).json({ error: 'Employee not found.' });

    const locked = staffLockout(emp);
    if (locked) return res.status(locked.status).json(locked.body);

    /* NO AUTHENTICATOR, NO SESSION — the enforcement, in one branch. There is
       deliberately no fallback to the PIN here: if there were, the PIN would
       still be a way in and this change would mean nothing. */
    if (!emp.totp_enabled) {
      return res.status(409).json({
        requiresEnrolment: true,
        pinSet: !!emp.pin_set,
        error: 'You need Google Authenticator to sign in. Set it up to continue.',
      });
    }

    const r = await staffTotp.verifyLoginCode(pool, emp.id, code);
    if (!r.ok) {
      const f = await countStaffFailure(emp, 'That code is not right');
      return res.status(f.status).json(f.body);
    }
    await clearStaffFailures(emp);
    const { token, role } = await issueStaffJwt(emp, res);
    res.json({ token, role, email: emp.email, employee: publicStaff(emp) });
  } catch (err) {
    console.error('Staff-token error:', err.message);
    res.status(500).json({ error: 'Could not verify your code.' });
  }
});

/* ─── POST /api/auth/staff-enrol/request-code ───────────────────────────────
   Emails a one-time setup code to a member of staff who has never chosen a
   PIN. This is the whole of what replaced "the last four digits of your ID
   number": the code goes to the work mailbox, so getting in takes control of
   that mailbox rather than knowledge of a number on a document.

   ONLY for somebody with no PIN and no authenticator. Anybody with a PIN
   already has a way to begin enrolment, and letting a mailbox alone displace
   it would make every unenrolled account exactly as strong as its email. One
   who has forgotten their PIN asks an administrator for a code instead.

   The answer is the same whether or not the address is a member of staff, so
   this cannot be used to find out who is — beyond what the lookup step already
   says to a browser that is sitting on the sign-in page.
   ──────────────────────────────────────────────────────────────────────── */
const SETUP_CODE_COOLDOWN_MS = 60 * 1000;
router.post('/staff-enrol/request-code', async (req, res) => {
  const SAME = { ok: true, channel: 'email',
                 message: 'If that address can be set up this way, a code is on its way to it.' };
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email is required.' });
    if (!staffDomainOk(email)) return res.json(SAME);

    const emp = await loadActiveStaff(email);
    if (!emp || emp.pin_set || emp.totp_enabled) return res.json(SAME);

    const locked = staffLockout(emp);
    if (locked) return res.status(locked.status).json(locked.body);

    /* A code an administrator issued, or a seed wrote, is not overwritten by
       somebody pressing a button on the sign-in page — otherwise anyone who
       knew the address could keep invalidating the code its owner had just
       been given over the phone. */
    if (staffTotp.hasLiveSetupCode(emp) && emp.setup_code_source !== 'email') {
      return res.json({ ok: true, channel: 'issued',
                        message: 'A setup code has already been issued for this account. Enter the one you were given.' });
    }

    /* One email a minute. The code already sent is still good. */
    if (emp.setup_code_sent_at && staffTotp.hasLiveSetupCode(emp)
        && Date.now() - new Date(emp.setup_code_sent_at).getTime() < SETUP_CODE_COOLDOWN_MS) {
      return res.json(SAME);
    }

    const issued = await staffTotp.issueSetupCode(pool, emp.id, 'email');
    if (!issued.ok) return res.json(SAME);

    let sent = false;
    try {
      sent = await emailService.sendStaffSetupCode(emp.email, emp.first_name, issued.code, issued.expiresInMinutes);
    } catch (err) { console.error('[staff-enrol] setup code email failed:', err.message); }

    if (!sent) {
      /* Say so. A screen that claims a code is on its way when it is not
         leaves a new member of staff waiting on an email that will never
         come, with no reason to think they should ask anybody. */
      await staffTotp.clearSetupCode(pool, emp.id);
      return res.status(503).json({
        error: 'We could not send the code just now. Ask an administrator to issue you a setup code instead.',
      });
    }

    setImmediate(() => audit.log({
      actorId: emp.id, actorEmail: emp.email,
      action: 'employee.setup_code_emailed', entityType: 'employees', entityId: emp.id,
      description: `A setup code was emailed to ${emp.email} from the sign-in page`,
      ip: req.ip,
    }).catch(() => {}));

    res.json(SAME);
  } catch (err) {
    console.error('/staff-enrol/request-code error:', err.message);
    res.status(500).json({ error: 'Could not send a setup code.' });
  }
});

/* ─── POST /api/auth/staff-enrol/begin ──────────────────────────────────────
   The one-time way in for an employee who has no authenticator yet. The PIN
   buys a QR code and nothing else: no session is issued here.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/staff-enrol/begin', async (req, res) => {
  try {
    const { email, pin } = req.body;
    if (!email || !pin) return res.status(400).json({ error: 'Email and PIN are required.' });
    if (!/^\d{4,6}$/.test(String(pin))) return res.status(400).json({ error: 'PIN must be 4–6 digits.' });
    if (!staffDomainOk(email))
      return res.status(403).json({ error: 'Only @svcapital.co.za accounts may sign in here.' });

    const emp = await loadActiveStaff(email);
    if (!emp) return res.status(404).json({ error: 'Employee not found.' });

    const locked = staffLockout(emp);
    if (locked) return res.status(locked.status).json(locked.body);

    /* THE BOOTSTRAP CLOSES THE MOMENT IT IS USED. Once this account has an
       authenticator the PIN buys nothing at all, so the window in which a PIN
       is worth anything is exactly "until this person enrols" — and they are
       being asked to do that right now. */
    if (emp.totp_enabled) {
      return res.status(409).json({
        error: 'This account already has an authenticator. Sign in with your 6-digit code.',
      });
    }

    const how = await proveForEnrolment(emp, String(pin));
    if (!how) {
      const f = await countStaffFailure(emp, emp.pin_set ? 'Incorrect PIN' : 'That setup code is not right');
      return res.status(f.status).json(f.body);
    }
    await clearStaffFailures(emp);

    const begun = await staffTotp.beginEnrol(pool, emp.id);
    if (!begun.ok) return res.status(begun.status).json({ error: begun.error });

    /* Whoever came in on a setup code chooses a PIN on the way through: either
       they never had one, or they are here because they forgot it. The token
       carries that, so /staff-enrol/complete does not have to take the page's
       word for it. */
    const viaCode = how === 'code';
    const enrolToken = jwt.sign(
      { purpose: 'staff_enrol', empId: emp.id, viaCode }, JWT_SECRET, { expiresIn: '15m' }
    );
    res.json({
      enrolToken, secret: begun.secret, uri: begun.uri,
      needsPin: viaCode || !emp.pin_set,
      firstName: emp.first_name, lastName: emp.last_name, email: emp.email,
    });
  } catch (err) {
    console.error('/staff-enrol/begin error:', err.message);
    res.status(500).json({ error: 'Could not start setup.' });
  }
});

/* ─── POST /api/auth/staff-enrol/complete ───────────────────────────────────
   A code from the app proves the phone really holds the secret, and only then
   is a session issued. Where the employee had no PIN, theirs is set here too.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/staff-enrol/complete', async (req, res) => {
  try {
    const { enrolToken, secret, newPin } = req.body;
    const code = sixDigits(req.body.code);
    if (!enrolToken || !secret || !code)
      return res.status(400).json({ error: 'Setup token, secret and code are all required.' });

    let payload;
    try { payload = jwt.verify(enrolToken, JWT_SECRET, { algorithms: ['HS256'] }); }
    catch { return res.status(401).json({ error: 'Setup has expired. Please start again.' }); }
    if (payload.purpose !== 'staff_enrol' || !payload.empId)
      return res.status(401).json({ error: 'Invalid setup token.' });

    const { rows } = await pool.query(
      `SELECT ${STAFF_COLS} FROM employees WHERE id = $1 AND status = 'active' LIMIT 1`,
      [payload.empId]
    );
    const emp = rows[0];
    if (!emp) return res.status(404).json({ error: 'Employee not found.' });
    if (emp.totp_enabled)
      return res.status(409).json({ error: 'This account already has an authenticator. Sign in with your code.' });

    const mustSetPin = !!payload.viaCode || !emp.pin_set;
    if (mustSetPin) {
      const bad = pinRuleError(newPin);
      if (bad) return res.status(400).json({ error: bad });
    }

    /* The code is checked BEFORE the PIN is written, so a rejected code leaves
       the account exactly as it was rather than half-migrated. */
    const r = await staffTotp.completeEnrol(pool, emp.id, secret, code);
    if (!r.ok) return res.status(r.status).json({ error: r.error });

    if (mustSetPin) {
      await pool.query(
        'UPDATE employees SET pin_hash = $1, pin_set = true WHERE id = $2',
        [await bcrypt.hash(String(newPin), 12), emp.id]
      );
    }
    /* The setup code is spent. It could not be used again anyway — begin
       refuses an account with an authenticator — but a hash with nothing left
       to open is not worth keeping. */
    await staffTotp.clearSetupCode(pool, emp.id);

    setImmediate(() => audit.log({
      actorId: emp.id, actorEmail: emp.email,
      action: 'employee.2fa_enrolled', entityType: 'employees', entityId: emp.id,
      description: `${emp.first_name} ${emp.last_name} set up Google Authenticator on the staff login`,
      ip: req.ip,
    }).catch(() => {}));

    const { token, role } = await issueStaffJwt(emp, res);
    res.json({ token, role, email: emp.email, employee: publicStaff(emp), recoveryCodes: r.recoveryCodes });
  } catch (err) {
    console.error('/staff-enrol/complete error:', err.message);
    res.status(500).json({ error: 'Could not finish setup.' });
  }
});

/* ─── POST /api/auth/staff-2fa/recover ──────────────────────────────────────
   The lost-phone route. STILL TWO SECRETS: the PIN and a single-use recovery
   code. A recovery code on its own would make losing a phone a one-secret
   login, which is weaker than the thing it is standing in for.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/staff-2fa/recover', twoFaLimiter, async (req, res) => {
  try {
    const { email, pin, recoveryCode } = req.body;
    if (!email || !pin || !recoveryCode)
      return res.status(400).json({ error: 'Email, PIN and a recovery code are all required.' });
    if (!staffDomainOk(email))
      return res.status(403).json({ error: 'Only @svcapital.co.za accounts may sign in here.' });

    const emp = await loadActiveStaff(email);
    if (!emp) return res.status(404).json({ error: 'Employee not found.' });

    const locked = staffLockout(emp);
    if (locked) return res.status(locked.status).json(locked.body);

    if (!emp.totp_enabled)
      return res.status(400).json({ error: 'There is no authenticator on this account yet. Set one up to sign in.' });

    if (!await pinMatches(emp, pin)) {
      const f = await countStaffFailure(emp, 'Incorrect PIN');
      return res.status(f.status).json(f.body);
    }

    const r = await staffTotp.consumeRecoveryCode(pool, emp.id, recoveryCode);
    if (!r.ok) {
      const f = await countStaffFailure(emp, 'That recovery code is not valid');
      return res.status(f.status).json(f.body);
    }
    await clearStaffFailures(emp);

    setImmediate(() => audit.log({
      actorId: emp.id, actorEmail: emp.email,
      action: 'employee.2fa_recovery_used', entityType: 'employees', entityId: emp.id,
      description: `${emp.first_name} ${emp.last_name} signed in with a recovery code — `
        + `${r.recoveryCodesLeft} left. Their authenticator should be moved to a new phone.`,
      ip: req.ip,
    }).catch(() => {}));

    /* A recovery code means the phone is gone, and nobody can say where. Any
       session opened with it before this moment ends; the one issued on the
       next line is stamped in the same second and survives. */
    await sessionGuard.revokeAccount(pool, { empId: emp.id });

    const { token, role } = await issueStaffJwt(emp, res);
    res.json({ token, role, email: emp.email, employee: publicStaff(emp), recoveryCodesLeft: r.recoveryCodesLeft });
  } catch (err) {
    console.error('/staff-2fa/recover error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* The routes below manage an authenticator from inside the console. They act on
   the signed-in employee only — req.user.empId, never an id from the body — so
   one member of staff cannot touch another's. */
const _empIdOf = req => req.user && req.user.empId;

/* ─── GET /api/auth/staff-2fa/status ─── */
router.get('/staff-2fa/status', requireAuth, async (req, res) => {
  try {
    const empId = _empIdOf(req);
    if (!empId) return res.status(400).json({ error: 'Not a staff session.' });
    const r = await staffTotp.status(pool, empId);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    res.json({ enabled: r.enabled, recoveryCodesLeft: r.recoveryCodesLeft, mandatory: true });
  } catch (err) {
    console.error('/staff-2fa/status error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/auth/staff-2fa/setup ───────────────────────────────────────
   A new secret for moving to a new phone. The old one keeps working until the
   swap completes, so there is no moment where the account cannot be signed into.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/staff-2fa/setup', requireAuth, async (req, res) => {
  try {
    const empId = _empIdOf(req);
    if (!empId) return res.status(400).json({ error: 'Not a staff session.' });
    const r = await staffTotp.beginReplace(pool, empId);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    res.json({ secret: r.secret, uri: r.uri });
  } catch (err) {
    console.error('/staff-2fa/setup error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/auth/staff-2fa/replace ─── */
router.post('/staff-2fa/replace', requireAuth, async (req, res) => {
  try {
    const empId = _empIdOf(req);
    if (!empId) return res.status(400).json({ error: 'Not a staff session.' });
    const r = await staffTotp.replaceAuthenticator(
      pool, empId, sixDigits(req.body.currentCode), req.body.secret, sixDigits(req.body.code)
    );
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    setImmediate(() => audit.log({
      actorId: req.user.id, actorEmail: req.user.email,
      action: 'employee.2fa_replaced', entityType: 'employees', entityId: empId,
      description: 'Moved Google Authenticator to a new device',
      ip: req.ip,
    }).catch(() => {}));
    res.json({ success: true, recoveryCodes: r.recoveryCodes });
  } catch (err) {
    console.error('/staff-2fa/replace error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/auth/staff-2fa/disable ──────────────────────────────────────
   REFUSED, and not merely removed, so that anything still calling it is told
   why. An employee with no authenticator cannot sign in, so switching it off
   is not a setting any more — it is a lockout. Moving to a new phone is
   /staff-2fa/replace; a lost phone with no recovery codes left is an admin
   clearing it, which is audited.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/staff-2fa/disable', requireAuth, (req, res) => {
  res.status(403).json({
    error: 'Google Authenticator is required on staff accounts and cannot be switched off. '
         + 'Use “Move to a new phone” if you are changing devices.',
  });
});

/* /set-pin IS GONE. It wrote a staff PIN in exchange for a 'pin-setup' token
   that /staff-token minted on a correct temp PIN, back when the PIN was how
   staff signed in. The PIN is no longer a login credential, so a step whose
   whole job was choosing one on the way into a session no longer has a place
   to stand: /staff-enrol/complete now writes the PIN, in the same act that
   attaches the authenticator, and is the only writer of pin_hash there is.
   The seed in db/setup.js still depends on pin_set false meaning "rotatable",
   and it still does — the temp PIN opens /staff-enrol/begin exactly as it used
   to open /staff-token. */

/* ─── GET /api/auth/2fa/status ─── */
router.get('/2fa/status', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT totp_enabled, totp_set_at, role FROM users WHERE id = $1', [req.user.id]);
    res.json({ enabled: !!(rows[0]?.totp_enabled), resetDue: totpResetDue(rows[0]) });
  } catch (err) { res.status(500).json({ error: 'Internal server error.' }); }
});

/* IS THIS KEY ONE THAT WAS SENT OUT?
   Until 21 December 2026 the client portal drew the two-factor setup code by
   asking an outside QR service for it, with the secret in the request (see
   scripts/check-2fa-secret-stays-home.cjs). Every client key set up before
   then has been seen by that service. They cannot be recalled, only replaced.

   totp_set_at is written from now on whenever a key is put in place, and
   nothing wrote it before. So a client whose two-factor is ON with NO date is
   holding a key from the old path, and is asked to replace it. It answers
   itself: replacing the key writes the date, and a client who turns
   two-factor on for the first time today is never asked.

   Staff accounts are left out. Their keys were set up on the sign-in pages,
   which always drew the code in the browser. */
function totpResetDue(user) {
  return !!(user && user.totp_enabled && !user.totp_set_at && !['admin', 'director'].includes(user.role));
}

/* A key is base32, and ours are 32 characters of it. */
const looksLikeTotpSecret = s => typeof s === 'string' && /^[A-Z2-7]{16,64}$/.test(s);
const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');

/* THE SETUP ADDRESS GOES ONLY TO A CLIENT THAT DRAWS THE CODE ITSELF.
   The fix to the portal does not reach a phone still running app build 95 or
   earlier: its script is inside the app, and it will go on handing whatever
   `uri` it is given to the outside QR service until the app is updated. A
   client asked to replace their key who did it from that app would send the
   new one out exactly as the old one went.

   So the address is given only to a caller that says it draws the code on
   the device (`localQr: true`, which the fixed script sends and the old one
   cannot). An old app gets the key and no address: what it sends out is the
   word "undefined", the picture it shows scans as nothing, and the client
   types the key in — which the screen has always offered. Nothing here is
   an access check; the caller is already signed in. It only decides whether
   a convenience is safe to hand over. */
function qrAddressFor(req, secret, email) {
  if (!(req.body && req.body.localQr === true)) return {};
  const { otpauthUri } = require('../services/totp');
  return { uri: otpauthUri(secret, email) };
}

/* ─── POST /api/auth/2fa/setup ─── */
// Generates a new secret. Does NOT save it yet — user must verify first.
router.post('/2fa/setup', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT email FROM users WHERE id = $1', [req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'User not found.' });
    const { generateSecret, otpauthUri } = require('../services/totp');
    const secret = generateSecret();
    res.json({ secret, ...qrAddressFor(req, secret, rows[0].email) });
  } catch (err) { console.error('/2fa/setup error:', err.message); res.status(500).json({ error: 'Internal server error.' }); }
});

/* ─── POST /api/auth/2fa/enable ─── */
// Saves the secret and enables 2FA after verifying the TOTP token.
router.post('/2fa/enable', requireAuth, async (req, res) => {
  try {
    const { secret, token } = req.body;
    if (!secret || !token) return res.status(400).json({ error: 'secret and token are required.' });
    /* Refuse to overwrite a secret that is already in use. Enrolling again would
       replace the authenticator guarding this account with a different one, so
       moving to a new phone goes through /2fa/disable, which demands a code from
       the old one. */
    const { rows: cur } = await pool.query('SELECT totp_enabled FROM users WHERE id = $1', [req.user.id]);
    if (cur[0]?.totp_enabled) {
      return res.status(400).json({ error: 'Two-factor authentication is already on. Turn it off first to move to a new phone.' });
    }
    const { verify } = require('../services/totp');
    if (!verify(secret, token)) return res.status(400).json({ error: 'Invalid code — please try again.' });
    await pool.query('UPDATE users SET totp_secret = $1, totp_enabled = true, totp_set_at = NOW() WHERE id = $2', [secret, req.user.id]);
    const codes = generateRecoveryCodes();
    // Delete any old codes for this user
    await pool.query('DELETE FROM totp_recovery_codes WHERE user_id = $1', [req.user.id]);
    // Insert hashed codes
    for (const code of codes) {
      const hash = await bcrypt.hash(code, 10);
      await pool.query(
        'INSERT INTO totp_recovery_codes (user_id, code_hash) VALUES ($1, $2)',
        [req.user.id, hash]
      );
    }
    res.json({ success: true, recoveryCodes: codes }); // send plaintext codes ONCE
  } catch (err) { console.error('/2fa/enable error:', err.message); res.status(500).json({ error: 'Internal server error.' }); }
});

/* ─── POST /api/auth/2fa/disable ─── */
router.post('/2fa/disable', requireAuth, async (req, res) => {
  try {
    /* Staff cannot switch it off, for the same reason /staff-2fa/disable
       refuses: an admin account with no authenticator cannot be signed into,
       so "off" is not a setting, it is a lockout. An investor still may. */
    if (['admin', 'director'].includes(req.user.role)) {
      return res.status(403).json({
        error: 'Two-factor authentication is required on staff accounts and cannot be switched off.',
      });
    }
    const { token } = req.body;
    if (!token) return res.status(400).json({ error: 'Authenticator code required.' });
    const { rows } = await pool.query('SELECT totp_secret, totp_enabled FROM users WHERE id = $1', [req.user.id]);
    if (!rows[0]?.totp_enabled) return res.status(400).json({ error: '2FA is not currently enabled.' });
    const { verify } = require('../services/totp');
    if (!verify(rows[0].totp_secret, token)) return res.status(400).json({ error: 'Invalid code.' });
    await pool.query('UPDATE users SET totp_secret = NULL, totp_enabled = false, totp_set_at = NULL WHERE id = $1', [req.user.id]);
    res.json({ success: true });
  } catch (err) { console.error('/2fa/disable error:', err.message); res.status(500).json({ error: 'Internal server error.' }); }
});

/* ─── POST /api/auth/2fa/replace/begin and /complete ────────────────────────
   A new key in place of the one in use, with two-factor ON throughout.

   Until now the only way to change a key was to turn two-factor off and on
   again, which leaves the account with a password and nothing else in
   between — the wrong thing to ask of clients whose key is being replaced
   BECAUSE it may be known to somebody.

   Two steps, because the two codes come from two entries in the client's
   authenticator app and a code lasts thirty seconds: scanning the new one
   would outlive the code typed from the old one.

   begin     a code from the key in use  →  a new key, and a ticket good for
             ten minutes. Nothing is changed yet.
   complete  the ticket, the new key, and a code FROM the new key  →  the swap.

   The ticket is signed and names the account, the key it was issued for and
   the key it is for (by hash — it holds neither). So it cannot be used on
   another account, cannot install a key other than the one this server
   offered, and is void if the key in use changed in the meantime.

   On success: fresh recovery codes (the old ones were issued under the old
   key), and every OTHER session on the account ends — anybody who was in
   with the old key is out. This device is handed a new token, as with a
   changed password.
   ──────────────────────────────────────────────────────────────────────── */
const TOTP_REPLACE_TICKET_MIN = 10;

router.post('/2fa/replace/begin', requireAuth, twoFaLimiter, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT email, totp_secret, totp_enabled FROM users WHERE id = $1', [req.user.id]);
    const user = rows[0];
    if (!user) return res.status(404).json({ error: 'User not found.' });
    if (!user.totp_enabled || !user.totp_secret)
      return res.status(400).json({ error: 'Two-factor authentication is not on for this account.' });
    const { verify, generateSecret } = require('../services/totp');
    if (!verify(user.totp_secret, sixDigits(req.body.token)))
      return res.status(400).json({ error: 'That code is not right. Use the 6 digits your authenticator app shows for SV Capital now.' });

    const secret = generateSecret();
    const ticket = jwt.sign(
      { purpose: '2fa_replace', userId: req.user.id, was: sha(user.totp_secret), next: sha(secret) },
      JWT_SECRET, { expiresIn: `${TOTP_REPLACE_TICKET_MIN}m` });
    /* The new entry is named with the month, so that in an authenticator app
       now holding two "SV Capital" entries the client can tell which to keep. */
    const label = new Date().toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' });
    res.json({ ticket, secret, label, minutes: TOTP_REPLACE_TICKET_MIN,
               ...qrAddressFor(req, secret, `${user.email} (${label})`) });
  } catch (err) { console.error('/2fa/replace/begin error:', err.message); res.status(500).json({ error: 'Internal server error.' }); }
});

router.post('/2fa/replace/complete', requireAuth, twoFaLimiter, async (req, res) => {
  try {
    const { ticket, secret } = req.body || {};
    const token = sixDigits(req.body && req.body.token);
    if (!ticket || !secret || !token) return res.status(400).json({ error: 'The ticket, the new key and a code are all required.' });

    let t;
    try { t = jwt.verify(ticket, JWT_SECRET, { algorithms: ['HS256'] }); }
    catch { return res.status(401).json({ error: 'That took longer than ten minutes. Please start again.', restart: true }); }
    if (t.purpose !== '2fa_replace' || String(t.userId) !== String(req.user.id))
      return res.status(401).json({ error: 'Please start again.', restart: true });
    if (!looksLikeTotpSecret(secret) || sha(secret) !== t.next)
      return res.status(400).json({ error: 'Please start again.', restart: true });

    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const user = rows[0];
    if (!user) return res.status(404).json({ error: 'User not found.' });
    if (!user.totp_enabled || !user.totp_secret || sha(user.totp_secret) !== t.was)
      return res.status(409).json({ error: 'Two-factor authentication on this account has changed since you started. Please start again.', restart: true });

    const { verify } = require('../services/totp');
    if (!verify(secret, token)) {
      /* The commonest slip by far: the code from the entry they already had. */
      const fromOld = verify(user.totp_secret, token);
      return res.status(400).json({ error: fromOld
        ? 'That code is from your OLD entry. Use the one from the entry you have just added.'
        : 'That code is not right. Use the 6 digits shown for the entry you have just added.' });
    }

    const codes = generateRecoveryCodes();
    const hashes = [];
    for (const c of codes) hashes.push(await bcrypt.hash(c, 10));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      /* Only if the key is still the one the ticket was issued against: two
         of these racing must not both succeed. */
      const { rowCount } = await client.query(
        'UPDATE users SET totp_secret = $1, totp_set_at = NOW() WHERE id = $2 AND totp_enabled = true AND totp_secret = $3',
        [secret, user.id, user.totp_secret]);
      if (!rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Please start again.', restart: true }); }
      await client.query('DELETE FROM totp_recovery_codes WHERE user_id = $1', [user.id]);
      for (const h of hashes) await client.query('INSERT INTO totp_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [user.id, h]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }

    setImmediate(() => audit.log({
      actorId: user.id, actorEmail: user.email,
      action: 'user.2fa_replaced', entityType: 'users', entityId: user.id,
      description: `${user.email} replaced their two-factor key`
        + (totpResetDue(user) ? ' (asked to: the key was set up before 21 December 2026)' : ''),
      ip: req.ip,
    }).catch(() => {}));

    /* Everybody else out; this device kept, exactly as /change-password. */
    const keep = req.cookies?.svc_refresh || null;
    const { rows: kept } = keep
      ? await pool.query('SELECT * FROM sessions WHERE refresh_token = $1 AND user_id = $2', [keep, user.id])
      : { rows: [] };
    await sessionGuard.revokeAccount(pool, { userId: user.id });
    if (kept[0]) {
      await pool.query(
        'INSERT INTO sessions (user_id,refresh_token,expires_at,ip_address,user_agent) VALUES ($1,$2,$3,$4,$5)',
        [kept[0].user_id, kept[0].refresh_token, kept[0].expires_at, kept[0].ip_address, kept[0].user_agent]
      ).catch(() => {});
    }
    const fresh = signToken(user, req);
    res.cookie('svc_token', fresh, { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: 30 * 60 * 1000 });
    res.json({ success: true, recoveryCodes: codes, token: fresh });
  } catch (err) { console.error('/2fa/replace/complete error:', err.message); res.status(500).json({ error: 'Internal server error.' }); }
});

/* ─── POST /api/auth/2fa/enrol-complete ─────────────────────────────────────
   The other half of the mandate on the password door. The password was already
   proved at /login, which is what the enrolToken stands for; this attaches the
   authenticator and only then issues the session.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/2fa/enrol-complete', twoFaLimiter, async (req, res) => {
  try {
    const { enrolToken, secret, token } = req.body;
    if (!enrolToken || !secret || !token)
      return res.status(400).json({ error: 'Setup token, secret and code are all required.' });

    let payload;
    try { payload = jwt.verify(enrolToken, JWT_SECRET, { algorithms: ['HS256'] }); }
    catch { return res.status(401).json({ error: 'Setup has expired. Please sign in again.' }); }
    if (payload.purpose !== 'user_enrol' || !payload.userId)
      return res.status(401).json({ error: 'Invalid setup token.' });

    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [payload.userId]);
    const user = rows[0];
    if (!user) return res.status(404).json({ error: 'User not found.' });
    /* The mandate is on staff roles only, so this route refuses to enrol
       anybody else through it — an investor turning 2FA on does it from their
       own settings, where it is a choice rather than a condition of entry. */
    if (!['admin', 'director'].includes(user.role))
      return res.status(403).json({ error: 'This setup path is for staff accounts.' });
    if (user.totp_enabled)
      return res.status(409).json({ error: 'Two-factor authentication is already on. Sign in with your code.' });

    const { verify } = require('../services/totp');
    if (!verify(secret, String(token).replace(/\s/g, '')))
      return res.status(400).json({ error: 'That code is not right. Check the 6 digits and try again.' });

    await pool.query('UPDATE users SET totp_secret = $1, totp_enabled = true, totp_set_at = NOW() WHERE id = $2', [secret, user.id]);
    const codes = generateRecoveryCodes();
    await pool.query('DELETE FROM totp_recovery_codes WHERE user_id = $1', [user.id]);
    for (const code of codes) {
      await pool.query('INSERT INTO totp_recovery_codes (user_id, code_hash) VALUES ($1, $2)',
                       [user.id, await bcrypt.hash(code, 10)]);
    }

    setImmediate(() => audit.log({
      actorId: user.id, actorEmail: user.email,
      action: 'user.2fa_enrolled', entityType: 'users', entityId: user.id,
      description: `${user.email} set up an authenticator on the staff password login`,
      ip: req.ip,
    }).catch(() => {}));

    const fullToken = signToken(user, req);
    res.cookie('svc_token', fullToken, { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: 30 * 60 * 1000 });
    res.json({
      token: fullToken, recoveryCodes: codes,
      user: { id: user.id, email: user.email, role: user.role,
              firstName: user.first_name, lastName: user.last_name, investorId: user.investor_id },
      redirect: '/admin/index.html',
    });
  } catch (err) {
    console.error('/2fa/enrol-complete error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/auth/2fa/recover ─── */
router.post('/2fa/recover', twoFaLimiter, async (req, res) => {
  try {
    const { pending2FAToken, recoveryCode } = req.body;
    if (!pending2FAToken || !recoveryCode) return res.status(400).json({ error: 'pending2FAToken and recoveryCode are required.' });
    let payload;
    try { payload = jwt.verify(pending2FAToken, JWT_SECRET); } catch { return res.status(401).json({ error: 'Invalid or expired token.' }); }
    if (payload.purpose !== '2fa_pending') return res.status(401).json({ error: 'Invalid token.' });
    const { rows: codes } = await pool.query(
      'SELECT id, code_hash FROM totp_recovery_codes WHERE user_id = $1 AND used = false',
      [payload.userId]
    );
    let matchedId = null;
    for (const row of codes) {
      const ok = await bcrypt.compare(recoveryCode.trim().toUpperCase(), row.code_hash);
      if (ok) { matchedId = row.id; break; }
    }
    if (!matchedId) return res.status(401).json({ error: 'Invalid or already used recovery code.' });
    await pool.query('UPDATE totp_recovery_codes SET used = true, used_at = NOW() WHERE id = $1', [matchedId]);
    const { rows: users } = await pool.query('SELECT * FROM users WHERE id = $1', [payload.userId]);
    if (!users[0]) return res.status(404).json({ error: 'User not found.' });
    const user = users[0];
    const fullToken = signToken(user, req);
    res.json({ token: fullToken, user: { id: user.id, email: user.email, role: user.role, firstName: user.first_name, lastName: user.last_name, investorId: user.investor_id }, remainingCodes: codes.length - 1 });
  } catch (err) { console.error('/2fa/recover error:', err.message); res.status(500).json({ error: 'Internal server error.' }); }
});

/* ─── POST /api/auth/2fa/verify-login ─── */
router.post('/2fa/verify-login', twoFaLimiter, async (req, res) => {
  try {
    const { pending2FAToken, token } = req.body;
    if (!pending2FAToken || !token) return res.status(400).json({ error: 'pending2FAToken and token are required.' });
    let payload;
    try { payload = jwt.verify(pending2FAToken, JWT_SECRET); } catch {
      return res.status(401).json({ error: 'Session expired. Please log in again.' });
    }
    if (payload.purpose !== '2fa_pending') return res.status(401).json({ error: 'Invalid token.' });
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [payload.userId]);
    const user = rows[0];
    if (!user || !user.totp_secret) return res.status(400).json({ error: 'User not found or 2FA not configured.' });
    const { verify } = require('../services/totp');
    if (!verify(user.totp_secret, token)) return res.status(401).json({ error: 'Invalid authenticator code.' });
    const newIp2fa = (req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
    if (user.last_login_ip && user.last_login_ip !== newIp2fa && newIp2fa) {
      setImmediate(() => emailService.sendLoginAlert(user, { ip: newIp2fa, time: new Date().toISOString() })
        .catch(err => console.error('[email] loginAlert (2fa) failed:', err.message)));
    }
    await pool.query(
      'UPDATE users SET last_login = NOW(), last_login_ip = $1, last_login_at = NOW() WHERE id = $2',
      [newIp2fa || null, user.id]
    );
    const fullToken = signToken(user, req);
    res.cookie('svc_token', fullToken, { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: 30 * 60 * 1000 });
    const redirectMap = { admin: '/admin/index.html', director: '/admin/index.html', investor: '/portal/', ifa: '/ifa/index.html', fund_manager: '/fund/index.html', staff: '/team/hub.html' };
    res.json({ token: fullToken, user: { id: user.id, email: user.email, role: user.role, firstName: user.first_name, lastName: user.last_name, investorId: user.investor_id }, redirect: redirectMap[user.role] || '/portal/' });
  } catch (err) { console.error('/2fa/verify-login error:', err.message); res.status(500).json({ error: 'Internal server error.' }); }
});

/* ─── GET /api/auth/login-history ─── */
router.get('/login-history', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT ip_address, user_agent, login_at FROM user_login_events WHERE user_id = $1 ORDER BY login_at DESC LIMIT 20',
      [req.user.id]
    );
    res.json({ events: rows });
  } catch (err) { res.status(500).json({ error: 'Internal server error.' }); }
});

/* POST /api/auth/refresh — rotate refresh token, issue new access token */
router.post('/refresh', async (req, res) => {
  const rt = req.cookies?.svc_refresh;
  if (!rt) return res.status(401).json({ error: 'No refresh token' });
  try {
    const { rows } = await pool.query(
      'SELECT * FROM sessions WHERE refresh_token=$1 AND expires_at > NOW()', [rt]
    );
    if (!rows[0]) { res.clearCookie('svc_refresh', { path: '/api/auth' }); return res.status(401).json({ error: 'Session expired' }); }
    const { rows: users } = await pool.query('SELECT * FROM users WHERE id=$1', [rows[0].user_id]);
    if (!users[0] || !users[0].is_active) return res.status(401).json({ error: 'Account inactive' });
    /* An unconfirmed sign-up is not extended. Its refresh token is left
       where it is: the moment the link is opened, this same browser carries
       on as the client's own. */
    if (users[0].signup_gated && users[0].email_confirm_pending) {
      return res.status(401).json({ error: signupGate.MESSAGE, code: signupGate.CODE });
    }
    const currentIp = (req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
    if (rows[0].ip_address && currentIp && rows[0].ip_address !== currentIp) {
      console.warn(`[auth/refresh] IP change for user ${rows[0].user_id}: ${rows[0].ip_address} → ${currentIp}`);
    }
    const newRt = uuidv4();
    await pool.query('DELETE FROM sessions WHERE id=$1', [rows[0].id]);
    await pool.query(
      'INSERT INTO sessions (user_id,refresh_token,expires_at,ip_address,user_agent) VALUES ($1,$2,NOW()+INTERVAL \'30 days\',$3,$4)',
      [users[0].id, newRt, (req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || null, req.headers['user-agent'] || null]
    );
    const token = signToken(users[0], req);
    res.cookie('svc_token', token, { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: 30 * 60 * 1000 });
    res.cookie('svc_refresh', newRt, { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: 30 * 24 * 60 * 60 * 1000, path: '/api/auth' });
    res.json({ token });
  } catch (e) { res.status(500).json({ error: 'Internal error' }); }
});

/* POST /api/auth/signout-all — revoke all sessions for current user */
router.post('/signout-all', requireAuth, async (req, res) => {
  /* This deleted the refresh tokens and nothing else, so "sign out all
     devices" left every device signed in until its access token ran out —
     thirty minutes for a client and EIGHT HOURS for staff, who have no
     refresh token to delete in the first place. It now moves the account's
     sessions_valid_from, which the middleware asks on every request. */
  try {
    await sessionGuard.revokeAccount(pool, { userId: req.user.id, empId: req.user.empId });
  } catch (err) {
    console.error('/signout-all error:', err.message);
    return res.status(500).json({ error: 'Could not sign out your other devices. Please try again.' });
  }
  res.clearCookie('svc_token');
  res.clearCookie('svc_refresh', { path: '/api/auth' });
  res.json({ success: true });
});

/* ─── POST /api/auth/bulk-invite-investors ──────────────────────────────────
   Admin-only: create login accounts and send setup emails to multiple investors
   in one call. Returns { sent, skipped, failed[] }. */
router.post('/bulk-invite-investors', requireAuth, async (req, res) => {
  if (!['admin', 'director'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  const { investor_ids } = req.body;
  if (!Array.isArray(investor_ids) || !investor_ids.length) {
    return res.status(400).json({ error: 'investor_ids array is required.' });
  }

  const BASE_URL = process.env.BASE_URL || 'https://platform.svcapital.co.za';
  const tempHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
  const results  = { sent: 0, skipped: 0, failed: [] };

  for (const investor_id of investor_ids.slice(0, 500)) {
    try {
      const { rows: invRows } = await pool.query(
        'SELECT id, first_name, last_name, email FROM investors WHERE id = $1',
        [investor_id]
      );
      const inv = invRows[0];
      if (!inv || !inv.email) { results.skipped++; continue; }

      const email = inv.email.toLowerCase().trim();
      const { rows: [newUser] } = await pool.query(`
        INSERT INTO users (email, password_hash, role, first_name, last_name, investor_id)
        VALUES ($1, $2, 'investor', $3, $4, $5)
        ON CONFLICT (email) DO UPDATE
          SET investor_id = COALESCE(users.investor_id, EXCLUDED.investor_id)
        RETURNING id, email, first_name, investor_id
      `, [email, tempHash, inv.first_name || '', inv.last_name || '', investor_id]);

      const jti       = crypto.randomBytes(16).toString('hex');
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const token     = jwt.sign(
        { sub: newUser.id, purpose: 'password_reset', jti }, JWT_SECRET, { expiresIn: '7d' }
      );
      await pool.query('DELETE FROM password_reset_tokens WHERE user_id=$1 AND used=false', [newUser.id]);
      await pool.query(
        'INSERT INTO password_reset_tokens (jti, user_id, expires_at) VALUES ($1,$2,$3)',
        [jti, newUser.id, expiresAt]
      );
      const setupLink = `${BASE_URL}/reset-password.html?token=${token}`;
      await emailService.sendAccountSetup(email, inv.first_name || email, setupLink);
      results.sent++;
    } catch (err) {
      results.failed.push({ investor_id, error: err.message });
    }
  }

  console.log(`[bulk-invite] sent:${results.sent} skipped:${results.skipped} failed:${results.failed.length}`);
  res.json({ ok: true, ...results });
});

/* ─── POST /api/auth/invite-investor ────────────────────────────────────────
   Admin-only: create a login account for an investor who has no users row,
   then send them a setup email with a 7-day password-set link.
   Safe to call multiple times — resends the invite if the account already
   exists but no password has been set (password_reset_tokens present). */
router.post('/invite-investor', requireAuth, async (req, res) => {
  const { requireRole } = require('../middleware/auth');
  // inline role check
  if (!['admin', 'director'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }

  const { investor_id } = req.body;
  if (!investor_id) return res.status(400).json({ error: 'investor_id is required.' });

  try {
    // Fetch investor
    const { rows: invRows } = await pool.query(
      'SELECT id, first_name, last_name, email FROM investors WHERE id = $1',
      [investor_id]
    );
    const inv = invRows[0];
    if (!inv) return res.status(404).json({ error: 'Investor not found.' });
    if (!inv.email) return res.status(400).json({ error: 'Investor has no email address on record.' });

    const email = inv.email.toLowerCase().trim();

    // Create user account if one doesn't exist yet
    const tempHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    const { rows: [newUser] } = await pool.query(`
      INSERT INTO users (email, password_hash, role, first_name, last_name, investor_id)
      VALUES ($1, $2, 'investor', $3, $4, $5)
      ON CONFLICT (email) DO UPDATE
        SET investor_id = COALESCE(users.investor_id, EXCLUDED.investor_id)
      RETURNING id, email, first_name, investor_id
    `, [email, tempHash, inv.first_name || '', inv.last_name || '', investor_id]);

    // Generate a 7-day password-setup token
    const jti       = crypto.randomBytes(16).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const token     = jwt.sign(
      { sub: newUser.id, purpose: 'password_reset', jti },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    // Invalidate any previous unused tokens for this user
    await pool.query('DELETE FROM password_reset_tokens WHERE user_id=$1 AND used=false', [newUser.id]);
    await pool.query(
      'INSERT INTO password_reset_tokens (jti, user_id, expires_at) VALUES ($1, $2, $3)',
      [jti, newUser.id, expiresAt]
    );

    const BASE_URL  = process.env.BASE_URL || 'https://platform.svcapital.co.za';
    const setupLink = `${BASE_URL}/reset-password.html?token=${token}`;
    await emailService.sendAccountSetup(email, inv.first_name || email, setupLink);

    console.log(`[invite-investor] setup invite sent to ${email} (investor ${investor_id})`);
    res.json({ ok: true, message: `Setup email sent to ${email}` });
  } catch (err) {
    console.error('[invite-investor] error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/auth/investor-magic-link  (admin only — generate a short-lived portal login link)
router.post('/investor-magic-link', requireAuth, async (req, res) => {
  if (!['admin', 'director'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  const { investor_id } = req.body;
  if (!investor_id) return res.status(400).json({ error: 'investor_id required' });
  try {
    const r = await pool.query('SELECT id, email, first_name, last_name, status FROM investors WHERE id = $1', [investor_id]);
    if (!r.rows.length) return res.status(404).json({ error: 'Investor not found' });
    const inv = r.rows[0];
    const token = jwt.sign(
      { sub: inv.id, email: inv.email, role: 'investor', purpose: 'admin_view_as',
        investorId: inv.id,
        firstName: inv.first_name || '', lastName: inv.last_name || '' },
      JWT_SECRET,
      { expiresIn: '15m' }
    );
    const baseUrl = process.env.BASE_URL || 'https://platform.svcapital.co.za';
    res.json({ ok: true, url: `${baseUrl}/portal/?viewas=${token}`, expires_in: 900 });
  } catch (e) {
    console.error('[investor-magic-link]', e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
