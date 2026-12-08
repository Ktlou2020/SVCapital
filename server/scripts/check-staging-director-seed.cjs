#!/usr/bin/env node
/* The staging director seed — it must let exactly one person in, on exactly
 * one environment.
 *
 * Staging has its own database, so nobody who administers production has a row
 * there and the login page answers "if an account exists" to everything. The
 * seed exists to break that deadlock. The whole risk of it is the other
 * direction: a step that mints a full-access director is a back door if it
 * ever fires on production, so the host guard is what this check spends most
 * of its assertions on.
 *
 * Run: DATABASE_URL=… DATABASE_SSL=false node server/scripts/check-staging-director-seed.cjs
 */
'use strict';

if (!process.env.DATABASE_URL) {
  console.log('  SKIP  DATABASE_URL not set — see the header of this file');
  process.exit(0);
}

const fs     = require('fs');
const path   = require('path');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const ROOT = path.join(__dirname, '..', '..');
const SSL  = process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false };
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: SSL });

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const SEED_EMAIL = 'kagiso@svcapital.co.za';

/* setup.js is required once and re-invoked; the env is what changes between
   runs, exactly as it would between deployments of different services. */
const runSetup = async (env) => {
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k];
    if (env[k] === null) delete process.env[k]; else process.env[k] = env[k]; }
  try {
    await require(path.join(ROOT, 'server', 'db', 'setup.js'))();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
};

const seedRow = async () => (await pool.query(
  `SELECT id, email, role, level, status, app_access, id_number, pin_hash, pin_set,
          login_attempts, login_locked_until
     FROM employees WHERE email = $1`, [SEED_EMAIL]
)).rows[0] || null;

const dropSeed = () => pool.query('DELETE FROM employees WHERE email = $1', [SEED_EMAIL]);

(async () => {
  try {
    /* Quiet the setup's own console — it is long, and this check reads the
       database rather than the log for everything except the PIN. */
    const realLog = console.log;
    let captured = '';
    const quiet = async (fn) => {
      console.log = (...a) => { captured += a.join(' ') + '\n'; };
      try { return await fn(); } finally { console.log = realLog; }
    };

    console.log('\nit refuses to run on production');
    {
      await quiet(() => runSetup({
        RAILWAY_PUBLIC_DOMAIN: 'platform.svcapital.co.za',
        STAGING_SEED_DIRECTOR: null, STAGING_DIRECTOR_PIN: null,
      }));
      ok('the production host creates no director', (await seedRow()) === null,
         'a seed that fires on production is a back door, not a convenience');

      /* The flag is the escape hatch for a staging service on an unrecognised
         hostname. It must not be a way to reach production. */
      await quiet(() => runSetup({
        RAILWAY_PUBLIC_DOMAIN: 'platform.svcapital.co.za',
        STAGING_SEED_DIRECTOR: '1', STAGING_DIRECTOR_PIN: null,
      }));
      ok('and the override does not unlock it there', (await seedRow()) === null,
         'STAGING_SEED_DIRECTOR=1 must lose to a production hostname');

      for (const h of ['svcapital.co.za', 'www.svcapital.co.za']) {
        await quiet(() => runSetup({
          RAILWAY_PUBLIC_DOMAIN: h, STAGING_SEED_DIRECTOR: '1', STAGING_DIRECTOR_PIN: null,
        }));
        ok(`nor on ${h}`, (await seedRow()) === null);
      }
    }

    console.log('\nit does nothing on a host it does not recognise');
    {
      await quiet(() => runSetup({
        RAILWAY_PUBLIC_DOMAIN: 'some-other-service.up.railway.app',
        STAGING_SEED_DIRECTOR: null, STAGING_DIRECTOR_PIN: null,
      }));
      ok('no director appears', (await seedRow()) === null);
      ok('and the log says which flag would enable it',
         /STAGING_SEED_DIRECTOR=1/.test(captured),
         'skipping in silence leaves nobody able to log in and no clue why');
    }

    console.log('\non staging it provisions an account that can actually log in');
    {
      captured = '';
      await quiet(() => runSetup({
        RAILWAY_PUBLIC_DOMAIN: 'svcapital-staging.up.railway.app',
        STAGING_SEED_DIRECTOR: null, STAGING_DIRECTOR_PIN: null,
      }));
      const row = await seedRow();
      ok('the account exists', !!row, 'nothing was created on the staging host');
      ok('and is active, which staff-lookup requires',
         row && row.status === 'active', row && row.status);
      ok('it is executive level, which is what grants the Director panel',
         row && row.level === 'executive', row && row.level);

      /* app_access is authoritative over the role fallback wherever it is set,
         so an incomplete list here is a locked door, not a smaller menu. */
      const apps = (row && row.app_access) || [];
      for (const a of ['employee', 'team', 'admin', 'director', 'staging', 'staging_admin']) {
        ok(`app_access carries ${a}`, apps.includes(a), JSON.stringify(apps));
      }

      /* THE credential has to be rotatable, and only one state allows that.
         This used to read: /set-pin is the sole writer of a staff PIN and
         /staff-token mints its token when pin_set is false. The staff login is
         Google Authenticator now, so the route names have moved — but the seed
         still depends on exactly the same fact. pin_set false means the
         one-time setup code the seed writes opens /staff-enrol/begin, which is
         the way an unenrolled account gets in; the PIN is then chosen on the
         way through. Seed pin_set true and the account is stuck for good on
         whatever the build log printed, with no authenticator either. */
      ok('pin_set is false, which is what makes the PIN replaceable',
         row && row.pin_set === false, row && String(row.pin_set));
      ok('and no hash is stored, so nothing but the temp PIN can open it',
         row && row.pin_hash === null, row && String(row.pin_hash));

      const temp = (captured.match(/Setup code: (\d{4})/) || [])[1];
      ok('the setup code is reported, since nothing else knows it', !!temp,
         captured.slice(-300));
      /* First sign-in compares the submission against the account's setup code,
         held as a hash. It USED to compare against the last four digits of
         id_number, and this assertion used to hold the two equal — but an ID
         number is not a secret, and for a real member of staff that rule made
         one a password. A printed code that is not the one hashed on the row is
         a dead end, exactly as a printed PIN that was not the id tail was. */
      const codeRow = (await pool.query(
        `SELECT setup_code_hash, setup_code_expires, setup_code_source
           FROM employees WHERE email = $1`, [SEED_EMAIL])).rows[0];
      ok('and it is the code hashed on the row, which is what sign-in compares',
         !!(temp && codeRow && codeRow.setup_code_hash
            && await bcrypt.compare(temp, codeRow.setup_code_hash)),
         `printed ${temp}, hash ${codeRow && codeRow.setup_code_hash}`);
      ok('  stored as a hash and never in the clear',
         !!(codeRow && /^\$2[aby]\$/.test(codeRow.setup_code_hash || '')),
         'the code is in the build log already; it need not also be in a column');
      ok('  with an expiry in the future, and marked as a seed\'s',
         !!(codeRow && new Date(codeRow.setup_code_expires) > new Date()
            && codeRow.setup_code_source === 'seed'),
         JSON.stringify(codeRow && { e: codeRow.setup_code_expires, s: codeRow.setup_code_source }));
      ok('id_number still carries the seed\'s filler, which its own keepPin test reads',
         !!(temp && row && (row.id_number || '').replace(/\D/g, '').slice(-4) === temp),
         `printed ${temp}, stored ${row && row.id_number}`);
      ok('the stored id_number is long enough to have a last four',
         !!(row && (row.id_number || '').replace(/\D/g, '').length >= 4),
         row && row.id_number);
    }

    console.log('\nthe rotation path it depends on is really there');
    {
      /* Asserted against the shipped routes, because the seed's whole PIN
         design rests on these two facts about them. */
      const auth = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'auth.js'), 'utf8');
      ok('the setup code is what an unenrolled account is checked against',
         /async function proveForEnrolment\(emp, secret\) \{\s*if \(await staffTotp\.setupCodeMatches\(emp, secret\)\) return 'code';/.test(auth),
         'if this changes, the code the seed writes is no longer what opens the account');
      ok('and the ID number is not — it opens nothing any more',
         !/id_number[\s\S]{0,120}?slice\(-4\)/.test(auth),
         'a number printed on a document is not a credential');
      ok('and only an account with no authenticator may use it',
         /router\.post\('\/staff-enrol\/begin'[\s\S]{0,1600}?if \(emp\.totp_enabled\)[\s\S]{0,500}?proveForEnrolment/.test(auth),
         'the temp PIN must stop working the moment the director enrols');
      ok('and enrolment is what writes the PIN, gated on its own token',
         /router\.post\('\/staff-enrol\/complete'[\s\S]{0,1200}?payload\.purpose !== 'staff_enrol'[\s\S]{0,1600}?SET pin_hash/.test(auth),
         'no other endpoint writes pin_hash, so no other route can rotate it');
      ok('and nothing else writes pin_hash at all',
         (auth.match(/SET pin_hash/g) || []).length === 1,
         'a second writer is a second way to rotate the seeded credential');
    }

    console.log('\nit does not reset a PIN the person has already chosen');
    {
      /* Every deploy re-runs setup. Re-seeding here would log them out and
         print the new PIN to the build log. */
      const chosen = await bcrypt.hash('4821', 12);
      await pool.query(
        'UPDATE employees SET pin_hash = $1, pin_set = true WHERE email = $2',
        [chosen, SEED_EMAIL]
      );
      const idBefore = (await seedRow()).id_number;
      const codeBefore = (await pool.query(
        'SELECT setup_code_hash FROM employees WHERE email = $1', [SEED_EMAIL])).rows[0].setup_code_hash;
      captured = '';
      await quiet(() => runSetup({
        RAILWAY_PUBLIC_DOMAIN: 'svcapital-staging.up.railway.app',
        STAGING_SEED_DIRECTOR: null, STAGING_DIRECTOR_PIN: null,
      }));
      const row = await seedRow();
      ok('the chosen PIN still works after a redeploy',
         !!(row && row.pin_hash && await bcrypt.compare('4821', row.pin_hash)),
         'setup overwrote a PIN its owner had set');
      ok('pin_set stays true, so they are not sent back to the temp branch',
         !!(row && row.pin_set === true), row && String(row.pin_set));
      ok('no fresh temp PIN is minted behind their back',
         !!(row && row.id_number === idBefore),
         `id_number went ${idBefore} -> ${row && row.id_number}`);
      /* Matches the line the seed prints TODAY. It read /Temporary PIN:/, and
         when the seed's wording moved to "Setup code:" this went on passing
         without being able to fail — an assertion guarding a string nothing
         prints any more. */
      ok('and none is printed to the log',
         !/Setup code: \d|Temporary PIN:/.test(captured), captured.slice(-200));
      const kept = (await pool.query(
        'SELECT setup_code_hash FROM employees WHERE email = $1', [SEED_EMAIL])).rows[0];
      ok('and no setup code is written over a PIN they chose',
         !!(kept && kept.setup_code_hash === codeBefore),
         'a code here would be a second way into an account that already has its own');
    }

    console.log('\nit repairs an account an earlier version left unrotatable');
    {
      /* The shipped-then-fixed state: a hash written straight in, pin_set
         true, id_number never set. It reads as "PIN already chosen" but the
         owner cannot have chosen it — with pin_set true no setup token is
         ever issued, and /set-pin is the only writer. Left alone it stays on
         a PIN that is in a build log forever. */
      await pool.query(
        `UPDATE employees SET pin_hash = $1, pin_set = true, id_number = NULL
          WHERE email = $2`,
        [await bcrypt.hash('668992', 12), SEED_EMAIL]
      );
      captured = '';
      await quiet(() => runSetup({
        RAILWAY_PUBLIC_DOMAIN: 'svcapital-staging.up.railway.app',
        STAGING_SEED_DIRECTOR: null, STAGING_DIRECTOR_PIN: null,
      }));
      const row = await seedRow();
      ok('it is put back into the state that can rotate',
         !!(row && row.pin_set === false && row.pin_hash === null),
         row && `pin_set ${row.pin_set}, hash ${row.pin_hash ? 'present' : 'null'}`);
      ok('the stranded PIN stops working',
         !!(row && row.pin_hash === null),
         'the old hash still opens the account');
      const temp = (captured.match(/Setup code: (\d{4})/) || [])[1];
      ok('a fresh setup code is issued and reported', !!temp, captured.slice(-300));
      /* Against the hash on the row, which is what sign-in reads — not against
         the tail of id_number, which it stopped reading. */
      const repaired = (await pool.query(
        'SELECT setup_code_hash FROM employees WHERE email = $1', [SEED_EMAIL])).rows[0];
      ok('and sign-in will compare against it',
         !!(temp && repaired && repaired.setup_code_hash
            && await bcrypt.compare(temp, repaired.setup_code_hash)),
         `printed ${temp}, hash ${repaired && repaired.setup_code_hash}`);
      ok('the repair says why it happened',
         /could never change/.test(captured), captured.slice(-300));
    }

    console.log('\na temp PIN supplied by the operator stays out of the log');
    {
      await dropSeed();
      captured = '';
      await quiet(() => runSetup({
        RAILWAY_PUBLIC_DOMAIN: 'svcapital-staging.up.railway.app',
        STAGING_SEED_DIRECTOR: null, STAGING_DIRECTOR_PIN: '1357',
      }));
      const row = await seedRow();
      const supplied = (await pool.query(
        'SELECT setup_code_hash FROM employees WHERE email = $1', [SEED_EMAIL])).rows[0];
      ok('the supplied digits are what sign-in will compare against',
         !!(supplied && supplied.setup_code_hash
            && await bcrypt.compare('1357', supplied.setup_code_hash)),
         supplied && supplied.setup_code_hash);
      ok('and they are never written to the log',
         !/1357/.test(captured), captured.slice(-200));
      ok('it is still a temporary PIN, not a permanent one',
         !!(row && row.pin_set === false && row.pin_hash === null),
         'an operator-supplied PIN must rotate on first login too');
    }

    console.log('\nit clears a lockout earned before the account existed');
    {
      /* Failed attempts against an email with no row still record against it
         once the row appears; a 15-minute lock inherited at creation reads as
         the seed not having worked. */
      await pool.query(
        `UPDATE employees SET login_attempts = 5,
           login_locked_until = NOW() + INTERVAL '15 minutes' WHERE email = $1`,
        [SEED_EMAIL]
      );
      await quiet(() => runSetup({
        RAILWAY_PUBLIC_DOMAIN: 'svcapital-staging.up.railway.app',
        STAGING_SEED_DIRECTOR: null, STAGING_DIRECTOR_PIN: '135791',
      }));
      const row = await seedRow();
      ok('the lock is lifted', !!row && row.login_locked_until === null,
         row && String(row.login_locked_until));
      ok('and the attempt counter is back to zero', !!row && row.login_attempts === 0,
         row && String(row.login_attempts));
    }

    console.log('\nit will not seed an address PIN login cannot serve');
    {
      await dropSeed();
      await quiet(() => runSetup({
        RAILWAY_PUBLIC_DOMAIN: 'svcapital-staging.up.railway.app',
        STAGING_DIRECTOR_EMAIL: 'someone@gmail.com',
        STAGING_SEED_DIRECTOR: null, STAGING_DIRECTOR_PIN: null,
      }));
      const { rows } = await pool.query(
        'SELECT 1 FROM employees WHERE email = $1', ['someone@gmail.com']
      );
      ok('a non-svcapital address is refused, because /staff-token refuses it too',
         rows.length === 0,
         'seeding it creates an account that exists and can never authenticate');
    }

    console.log('\nthe guard is in the source, not only in behaviour');
    {
      const src = fs.readFileSync(path.join(ROOT, 'server', 'db', 'setup.js'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      ok('production hosts are named explicitly',
         /PRODUCTION_HOSTS\s*=\s*\[[^\]]*platform\.svcapital\.co\.za/.test(src));
      ok('and checked before the override is consulted',
         src.indexOf('PRODUCTION_HOSTS.includes(host)') <
         src.indexOf("STAGING_SEED_DIRECTOR === '1'"),
         'an override read first would let the flag reach production');
    }

    console.log(`\n${pass} passed, ${fail} failed`);
  } catch (err) {
    console.error('\n  ✗ threw:', err.stack || err.message);
    fail++;
  } finally {
    await pool.end().catch(() => {});
    process.exit(fail ? 1 : 0);
  }
})();
