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

     requireApp('x')     staff who have been GRANTED that tool. The staff
                         sign-in puts the person's granted apps in the token;
                         a director has every tool. An admin or director who
                         came in through the main login has no app list and is
                         admitted on the role.

   Both answer 403 and say nothing about what is behind them.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const STAFF_ROLES = new Set(['admin', 'director', 'fund_manager', 'staff', 'ifa']);
const SENIOR      = new Set(['admin', 'director']);

function isStaff(user) {
  if (!user || user.role === 'investor' || !user.role) return false;
  return !!user.empId || STAFF_ROLES.has(user.role);
}

function requireStaff(req, res, next) {
  if (!isStaff(req.user)) return res.status(403).json({ error: 'Forbidden.' });
  next();
}

function hasApp(user, app) {
  if (!isStaff(user)) return false;
  if (user.role === 'director') return true;
  if (Array.isArray(user.apps)) return user.apps.includes(app);
  /* No app list: not the staff sign-in. The main login only ever issues a
     staff role to an admin or a director. */
  return SENIOR.has(user.role);
}

function requireApp(app) {
  return function requireAppGuard(req, res, next) {
    if (!hasApp(req.user, app)) return res.status(403).json({ error: 'Forbidden.' });
    next();
  };
}

/* Who may decide an internal change request: the same people the page
   offers the controls to. */
function isReviewer(user) {
  if (!isStaff(user)) return false;
  return ['admin', 'director', 'fund_manager'].includes(user.role)
      || user.level === 'executive' || user.level === 'lead';
}

module.exports = { requireStaff, requireApp, isStaff, hasApp, isReviewer };
