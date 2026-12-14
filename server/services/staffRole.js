/* ═══════════════════════════════════════════════════════════
   What role a member of staff has.

   It is not stored. `employees` holds a job title, a level and the list of
   apps the person has been granted; the role their session carries is worked
   out from those three at sign-in. These two functions are that working out.

   They lived inside routes/auth.js, where only the sign-in path could reach
   them. So every other place that needed to know who the admins were — who to
   email, most of all — asked the `users` table instead, which holds
   investors, and got nobody (see services/staffRecipients.js for what that
   cost). One definition, here, so a list of admins and the door that lets
   admins in cannot disagree about who they are.
   ═══════════════════════════════════════════════════════════ */
'use strict';

/* Elevate a base (title-derived) role using the apps granted to the person, so
   per-individual app access also grants the role-gated API privileges. */
function elevateRoleByApps(baseRole, appAccess) {
  const apps = Array.isArray(appAccess) ? appAccess : [];
  const RANK = { staff: 0, ifa: 1, fund_manager: 1, admin: 2, director: 3 };
  let appRole = null;
  if (apps.includes('director'))   appRole = 'director';
  else if (apps.includes('admin')) appRole = 'admin';
  else if (apps.includes('fund'))  appRole = 'fund_manager';
  else if (apps.includes('ifa'))   appRole = 'ifa';
  if (appRole && (RANK[appRole] || 0) > (RANK[baseRole] || 0)) return appRole;
  return baseRole;
}

/* The three-letter titles are matched as WORDS. They were matched as
   letters anywhere in the title, so a Coordinator, a Contractor and a Doctor
   all signed in as a director: "coo" is in the first, "cto" in the other
   two. "ifa" likewise, for an adviser's role. The longer keywords stay as
   they were; none of them is hiding inside another job. */
const ACRONYM = { director: /\b(ceo|coo|cto)\b/, ifa: /\bifa\b/ };

function empToJwtRole(role, level) {
  if (level === 'executive') return 'director';
  if (!role) return 'staff';
  const r = String(role).toLowerCase();
  if (ACRONYM.director.test(r) || r.includes('director')) return 'director';
  if (r.includes('admin') || r.includes('compliance') || r.includes('finance') ||
      r.includes('operations') || r.includes('tech lead')) return 'admin';
  if (ACRONYM.ifa.test(r) || r.includes('adviser') || r.includes('advisor')) return 'ifa';
  return 'staff';
}

/* The role an `employees` row signs in with: title and level first, then
   raised by whatever apps they hold. Exactly what issueStaffJwt puts in the
   token — somebody granted the Admin Console app is an admin whatever their
   title says. */
function effectiveRole(emp) {
  if (!emp) return 'staff';
  return elevateRoleByApps(empToJwtRole(emp.role, emp.level), emp.app_access);
}

/* The roles the Admin Console's own APIs accept as an administrator. */
const ADMIN_ROLES = ['admin', 'director'];
const isAdmin = emp => ADMIN_ROLES.includes(effectiveRole(emp));

module.exports = { elevateRoleByApps, empToJwtRole, effectiveRole, isAdmin, ADMIN_ROLES };
