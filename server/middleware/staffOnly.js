/* ═══════════════════════════════════════════════════════════
   "Signed in" is not "staff".

   requireAuth accepts any valid token, and anybody on the internet can have
   one: registering as a client returns it. The attack of 13 December 2026
   was a client's token used on routes that asked for nothing more. The
   review that followed found the same on the staff tools — the private-equity
   monitor, the course generator, the internal change requests — each of
   them `requireAuth` and a handler that assumed only staff would ever call:

     - any client could read the PE portfolio's financials and download its
       documents, archive a company, or DELETE one with its history;
     - any client could read every internal change request and its
       attachments, and set one to "approved";
     - any client could start as many AI generations as they liked, on the
       company's account.

   Two guards, used after requireAuth:

     requireStaff        a member of staff: the token came from the staff
                         sign-in (it carries the employee id) or carries a
                         staff role. Never a client.

     requireApp('x')     staff who have been GRANTED that tool — decided the
                         way the staff pages decide which tiles to show, and
                         from the staff record rather than the token, so a
                         tool taken away is gone on the next request and not
                         eight hours later:

                           - a person with their own allocation has exactly
                             that;
                           - a person with none yet (everybody added since
                             the first allocation) has what their job title
                             is given in the Director Panel's matrix, and an
                             executive has everything;
                           - a director has every tool;
                           - an admin or director who came in through the
                             main login has no staff record and is admitted
                             on the role.

                         The first version of this read the list in the
                         token. The token says ['employee'] for somebody with
                         no allocation, so it would have shut the PE monitor
                         to exactly the analysts who use it.

   Both answer 403 and say nothing about what is behind them.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const pool = require('../db/pool');

const STAFF_ROLES = new Set(['admin', 'director', 'fund_manager', 'staff', 'ifa']);
const SENIOR      = new Set(['admin', 'director']);

function isStaff(user) {
  if (!user || user.role === 'investor' || !user.role) return false;
  return !!user.empId || STAFF_ROLES.has(user.role);
}

/* Read by services/attackAlerts: a CLIENT turned away by one of these guards
   was reaching for something that is not for clients. Marking it must never
   be able to break the refusal itself. */
function markStaffOnly(res) {
  if (res && res.locals) res.locals.staffOnly = true;
}

function requireStaff(req, res, next) {
  if (!isStaff(req.user)) { markStaffOnly(res); return res.status(403).json({ error: 'Forbidden.' }); }
  next();
}

/* The Director Panel's matrix of job title -> tools, or the built-in one. */
async function roleMatrix() {
  const settings = require('../routes/settings');
  try {
    const { rows } = await pool.query('SELECT value FROM platform_settings WHERE key = $1', [settings.RBAC_KEY]);
    if (rows[0]) {
      const m = typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value;
      if (m && typeof m === 'object' && !Array.isArray(m)) return m;
    }
  } catch (_) { /* fall through to the built-in matrix */ }
  return settings.DEFAULT_RBAC;
}

async function hasApp(user, app) {
  if (!isStaff(user)) return false;
  if (user.role === 'director') return true;
  /* No staff record: not the staff sign-in. The main login only ever issues
     a staff role to an admin or a director. */
  if (!user.empId) return SENIOR.has(user.role);

  const { rows: [emp] } = await pool.query(
    `SELECT role, level, app_access FROM employees WHERE id = $1 AND status = 'active'`, [user.empId]);
  if (!emp) return false;
  if (Array.isArray(emp.app_access)) return emp.app_access.includes(app);
  if (emp.level === 'executive') return true;
  const matrix = await roleMatrix();
  return Array.isArray(matrix[emp.role]) && matrix[emp.role].includes(app);
}

function requireApp(app) {
  return async function requireAppGuard(req, res, next) {
    let allowed = false;
    try { allowed = await hasApp(req.user, app); }
    catch (err) { console.error(`[staffOnly] could not decide ${app}:`, err.message); }
    /* Undecided is refused. */
    if (!allowed) { markStaffOnly(res); return res.status(403).json({ error: 'Forbidden.' }); }
    next();
  };
}

/* The Admin Console's own reports — the dashboards, the personas, the
   referral list, the sign-up and investment funnels — name clients and
   total their money. They were open to the role 'staff', which is every
   employee, including one who has never been given the console.

   An admin or a director, as before; otherwise somebody who HOLDS the tool,
   decided the same way as requireApp. Nobody who can open the console loses
   anything by this. */
function requireRoleOrApp(roles, app) {
  return async function requireRoleOrAppGuard(req, res, next) {
    if (req.user && roles.includes(req.user.role)) return next();
    let allowed = false;
    try { allowed = await hasApp(req.user, app); }
    catch (err) { console.error(`[staffOnly] could not decide ${app}:`, err.message); }
    if (!allowed) { markStaffOnly(res); return res.status(403).json({ error: 'Forbidden.' }); }
    next();
  };
}
const requireConsole = requireRoleOrApp(['admin', 'director'], 'admin');

/* Who may decide an internal change request: the same people the page
   offers the controls to. */
function isReviewer(user) {
  if (!isStaff(user)) return false;
  return ['admin', 'director', 'fund_manager'].includes(user.role)
      || user.level === 'executive' || user.level === 'lead';
}

module.exports = { requireStaff, requireApp, requireRoleOrApp, requireConsole, isStaff, hasApp, isReviewer };
