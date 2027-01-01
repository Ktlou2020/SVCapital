#!/usr/bin/env node
/* A backup is known to be good only when it has been restored and compared.
 *
 * ASKED FOR: "lets do 8 and 9" — 8 being: keep a backup outside Railway and
 * test a restore. The database's host backs it up daily, into the same account
 * that holds the database; whoever compromises or loses that account has both.
 * And there was no evidence a restore had ever been tried.
 *
 * ops/backup takes an encrypted dump to a bucket somewhere else, and — the
 * part that matters — restores every backup it takes into an empty database
 * and compares it with a manifest recorded IN THE SAME SNAPSHOT as the dump.
 *
 * This check is about whether that comparison can be trusted, so most of it
 * is attempts to get "RESTORE VERIFIED" out of something that should not earn
 * it:
 *
 *   · a backup taken WHILE THE DATABASE IS BEING WRITTEN TO must still verify
 *     exactly — that is what one shared snapshot buys, and a database taking
 *     deposits is the only kind this will ever run against;
 *   · the wrong passphrase, a damaged file, a dump swapped under another
 *     backup's manifest, a table with rows missing, and a table with the
 *     right number of rows and one cell changed must each be refused, and
 *     say which;
 *   · backups that have quietly stopped must be reported as the failure they
 *     are, and a half-uploaded one must not be mistaken for the latest;
 *   · it must refuse to run against the server it is checking;
 *   · and neither script may leave the unencrypted dump lying around.
 *
 * Needs pg_dump, pg_restore and gpg, like the scripts themselves.
 *
 * Run: node server/scripts/check-db-backup.cjs
 */
'use strict';

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { Client } = require('pg');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${String(detail).split('\n').slice(0, 8).join('\n      ')}` : ''}`); }
};
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

const BACKUP  = path.join(ROOT, 'ops/backup/backup.cjs');
const VERIFY  = path.join(ROOT, 'ops/backup/restore-verify.cjs');
const WORKFLOW = read('.github/workflows/db-backup.yml');
const SRC_BACKUP = read('ops/backup/backup.cjs');
const SRC_VERIFY = read('ops/backup/restore-verify.cjs');
const SRC_LIB    = read('ops/backup/lib.cjs');

(async () => {
  const tmpBefore = new Set(fs.readdirSync(os.tmpdir()));
  const stores = [];
  let db;
  try {

  console.log('\n  The workflow that runs it');
  ok('it runs every day, and can be started by hand',
     /schedule:\s*\n\s*- cron: '\d+ \d+ \* \* \*'/.test(WORKFLOW) && /workflow_dispatch:/.test(WORKFLOW));
  ok('the restore test runs after EVERY backup, not once in a while',
     /verify:[\s\S]*?needs: backup/.test(WORKFLOW) && /restore-verify\.cjs/.test(WORKFLOW),
     'a backup that has not been restored is a hope');
  const verifyJob = WORKFLOW.slice(WORKFLOW.indexOf('\n  verify:'));
  ok('  and that job is never handed the production connection string',
     !/BACKUP_DATABASE_URL/.test(verifyJob) && /BACKUP_DATABASE_URL/.test(WORKFLOW),
     'a restore test has no business holding the live credentials');
  ok('  it checks the backup just taken, by name',
     /BACKUP_KEY: \$\{\{ needs\.backup\.outputs\.key \}\}/.test(verifyJob),
     '"the latest" could be yesterday\'s if today\'s upload half failed');
  ok('the client tools are installed to match the server\'s version',
     /server-major\.cjs/.test(WORKFLOW) && /install-pg-client\.sh "\$major"/.test(WORKFLOW)
     && /postgres:\$\{\{ needs\.backup\.outputs\.pg_major \}\}/.test(WORKFLOW),
     'pg_dump refuses a newer server, and a newer dump may not restore into an older one');
  ok('nothing in it can fail quietly',
     !/continue-on-error|\|\| true/.test(WORKFLOW),
     'a red run is the alarm; a step allowed to fail is an alarm with the wire cut');
  ok('no secret is written into the file itself',
     !/postgres(ql)?:\/\/[^$\s"']+:[^$\s"']+@(?!127\.0\.0\.1)/.test(WORKFLOW)
     && (WORKFLOW.match(/\$\{\{ secrets\.[A-Z0-9_]+/g) || []).length >= 6);

  console.log('\n  How the scripts handle what they are trusted with');
  ok('the dump and its manifest share one snapshot',
     /pg_export_snapshot\(\)/.test(SRC_BACKUP) && /`--snapshot=\$\{snap\}`/.test(SRC_BACKUP)
     && SRC_BACKUP.indexOf('pg_export_snapshot') < SRC_BACKUP.indexOf("L.run('pg_dump'")
     && SRC_BACKUP.indexOf("L.run('pg_dump'") < SRC_BACKUP.indexOf('L.manifestOf(db)')
     && SRC_BACKUP.indexOf('L.manifestOf(db)') < SRC_BACKUP.indexOf("db.query('COMMIT')"));
  ok('the database password never appears in a command line',
     !/--dbname[= ]\$?\{?(url|target|DATABASE_URL)/.test(SRC_BACKUP + SRC_VERIFY)
     && /PGPASSWORD: decodeURIComponent\(u\.password\)/.test(SRC_LIB),
     'argv is readable by every other process on the machine');
  ok('nor does the passphrase',
     /'--passphrase-file', pf/.test(SRC_LIB) && !/'--passphrase',/.test(SRC_LIB)
     && /mode: 0o600/.test(SRC_LIB));
  ok('a failed restore statement is a failed restore',
     /'--exit-on-error'/.test(SRC_VERIFY),
     'pg_restore otherwise carries on and reports warnings, which is how a backup missing a table gets called restored');

  /* ─── The real thing ───────────────────────────────────────────────────── */
  for (const tool of ['pg_dump', 'pg_restore', 'gpg']) {
    const r = spawnSync(tool, ['--version'], { encoding: 'utf8' });
    if (r.status !== 0) {
      ok(`${tool} is installed`, false, 'the backup scripts cannot be exercised without it');
      throw new Error(`${tool} not available`);
    }
  }
  if (!process.env.DATABASE_URL) {
    console.log('\n  SKIP  no DATABASE_URL — nothing to back up');
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }

  const SRC = process.env.DATABASE_URL;
  process.env.BACKUP_PASSPHRASE = 'check-only passphrase, with spaces';
  const L = require(path.join(ROOT, 'ops/backup/lib.cjs'));

  db = new Client({ connectionString: SRC });
  await db.connect();
  await db.query(`DELETE FROM transactions WHERE id LIKE 'TX-BKCHK-%'`);
  await db.query(`DELETE FROM investors WHERE id LIKE 'INV-BKCHK-%'`);
  await db.query(
    `INSERT INTO investors (id, first_name, last_name, email, wallet_balance, status)
     SELECT 'INV-BKCHK-' || g, 'Client', 'No ' || g, 'bkchk' || g || '@example.test', (g * 137.25)::numeric(18,2), 'active'
       FROM generate_series(1, 200) g`);
  await db.query(
    `INSERT INTO transactions (id, investor_id, type, amount, status, reference, description, created_at)
     SELECT 'TX-BKCHK-' || g, 'INV-BKCHK-' || (1 + g % 200), 'deposit', (g * 11.5)::numeric(18,2), 'completed',
            'REF-BKCHK-' || g, 'row ' || g, NOW() - (g || ' minutes')::interval
       FROM generate_series(1, 3000) g`);

  const newStore = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-bkchk-store-')); stores.push(d); return d; };
  const baseEnv = () => { const e = Object.assign({}, process.env); delete e.DATABASE_URL; delete e.BACKUP_KEY;
    delete e.BACKUP_S3_BUCKET; delete e.KEEP_RESTORED; delete e.BACKUP_MAX_AGE_HOURS; return e; };
  const backup = (dir, extra = {}) => spawnSync('node', [BACKUP], { encoding: 'utf8',
    env: Object.assign(baseEnv(), { DATABASE_URL: SRC, BACKUP_DIR: dir }, extra) });
  const verify = (dir, extra = {}) => spawnSync('node', [VERIFY], { encoding: 'utf8',
    env: Object.assign(baseEnv(), { VERIFY_DATABASE_URL: SRC, BACKUP_DIR: dir }, extra) });
  const out = r => (r.stdout || '') + (r.stderr || '');
  const filesIn = dir => { const acc = []; const walk = d => fs.readdirSync(d, { withFileTypes: true })
    .forEach(e => e.isDirectory() ? walk(path.join(d, e.name)) : acc.push(path.join(d, e.name))); walk(dir); return acc.sort(); };
  /* Only the ones THIS run made. Counting every restore_verify_% on the
     server blamed this run for whatever an earlier, interrupted one left. */
  const scratchNames = async () => (await db.query(
    `SELECT datname FROM pg_database WHERE datname LIKE 'restore_verify_%'`)).rows.map(x => x.datname);
  const scratchAtStart = new Set(await scratchNames());
  const scratchDbs = async () => (await scratchNames()).filter(n => !scratchAtStart.has(n)).length;

  console.log('\n  A backup, restored, is the database that was backed up');

  const A = newStore();
  let r = backup(A);
  ok('a backup is taken', r.status === 0 && /stored .*\.dump\.gpg/.test(out(r)), out(r));
  const aFiles = filesIn(A);
  ok('two objects are stored, both encrypted',
     aFiles.length === 2 && aFiles.every(f => f.endsWith('.gpg'))
     && aFiles.every(f => !fs.readFileSync(f).subarray(0, 4096).toString('latin1').includes('PGDMP')),
     aFiles.join(' | '));
  ok('  and neither contains a client\'s name or address in the clear',
     aFiles.every(f => { const b = fs.readFileSync(f).toString('latin1'); return !b.includes('bkchk1@example.test') && !b.includes('INV-BKCHK-1'); }));

  r = verify(A);
  ok('restored into an empty database, every table matches', r.status === 0 && /RESTORE VERIFIED/.test(out(r)), out(r));
  ok('  and the money totals are reported for somebody to read',
     /investors\.wallet_balance = [\d.]+/.test(out(r)) && /transactions\.amount = [\d.]+/.test(out(r)), out(r));
  ok('  the scratch database is dropped afterwards', (await scratchDbs()) === 0);

  console.log('\n  …even when the database was being written to throughout');

  /* A writer runs from before the backup starts until after it ends. The
     manifest and the dump must agree with each other regardless — and the
     source must have moved on from both, or this proved nothing. */
  const B = newStore();
  let writing = true, written = 0;
  const writer = (async () => {
    const w = new Client({ connectionString: SRC }); await w.connect();
    while (writing) {
      await w.query(
        `INSERT INTO transactions (id, investor_id, type, amount, status, reference, description)
         VALUES ($1, 'INV-BKCHK-1', 'deposit', 1.00, 'completed', $1, 'written during the backup')`,
        [`TX-BKCHK-LIVE-${Date.now()}-${written++}`]);
      await w.query(`UPDATE investors SET wallet_balance = wallet_balance + 1 WHERE id = 'INV-BKCHK-2'`);
    }
    await w.end();
  })();
  await new Promise(res => setTimeout(res, 150));
  const during = written;
  const live = await new Promise(res => {
    const p = spawn('node', [BACKUP], { env: Object.assign(baseEnv(), { DATABASE_URL: SRC, BACKUP_DIR: B }) });
    let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d);
    p.on('close', code => res({ status: code, o }));
  });
  await new Promise(res => setTimeout(res, 150));
  writing = false; await writer;
  ok('the backup completes under load', live.status === 0, live.o);
  ok('  rows really were being written while it ran', written - during > 5, `only ${written - during} writes overlapped it`);
  r = verify(B);
  ok('  and it still verifies EXACTLY — the dump and its manifest are one instant',
     r.status === 0 && /RESTORE VERIFIED/.test(out(r)),
     'without a shared snapshot the manifest describes a different moment from the dump:\n' + out(r));
  const backedUp = Number((out(r).match(/(\d+) rows, every table identical/) || [])[1]);
  const nowRows = Number((await db.query(
    `SELECT sum(n_live)::bigint AS n FROM (SELECT (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM ' || quote_ident(schemaname) || '.' || quote_ident(tablename), false, true, '')))[1]::text::bigint AS n_live FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')) t`)).rows[0].n);
  ok('  while the live database has since moved on from both',
     nowRows > backedUp, `backed up ${backedUp} rows, live now holds ${nowRows}`);

  console.log('\n  What must NOT verify');

  r = verify(A, { BACKUP_PASSPHRASE: 'not the passphrase' });
  ok('the wrong passphrase', r.status !== 0 && /would not decrypt/.test(out(r)) && !/RESTORE VERIFIED/.test(out(r)), out(r));

  /* Helpers to build a doctored copy of backup A in a store of its own. */
  const dumpA = aFiles.find(f => f.endsWith('.dump.gpg')), maniA = aFiles.find(f => f.endsWith('.manifest.gpg'));
  const rel = f => path.relative(A, f);
  const clone = () => { const d = newStore(); for (const f of aFiles) { const t = path.join(d, rel(f));
    fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(f, t); } return d; };
  const editManifest = (dir, fn) => {
    const enc = path.join(dir, rel(maniA)), plain = enc + '.json';
    if (!L.decrypt(enc, plain)) throw new Error('could not open the manifest to doctor it');
    const m = JSON.parse(fs.readFileSync(plain, 'utf8')); fn(m);
    fs.writeFileSync(plain, JSON.stringify(m)); L.encrypt(plain, enc); fs.rmSync(plain);
  };

  let D = clone();
  const enc = path.join(D, rel(dumpA)); const bytes = fs.readFileSync(enc);
  fs.writeFileSync(enc, bytes.subarray(0, Math.floor(bytes.length / 2)));
  r = verify(D);
  ok('a dump cut off half way', r.status !== 0 && !/RESTORE VERIFIED/.test(out(r)), out(r));

  D = clone();
  fs.copyFileSync(filesIn(B).find(f => f.endsWith('.dump.gpg')), path.join(D, rel(dumpA)));
  r = verify(D);
  ok('another backup\'s dump under this one\'s manifest',
     r.status !== 0 && /not the file its manifest describes/.test(out(r)), out(r));

  D = clone();
  editManifest(D, m => { m.tables['public.transactions'].rows = String(Number(m.tables['public.transactions'].rows) + 7); });
  r = verify(D);
  ok('a table that came back seven rows short — and it says which',
     r.status !== 0 && /public\.transactions: \d+ rows backed up, \d+ restored/.test(out(r)), out(r));

  /* The subtle one: every count right, every total right, ONE CELL different.
     Only the content fingerprint can see it.

     Done with a real difference, not a doctored number. A first version of
     this added 1 to the fingerprint in the manifest and watched it be
     refused — which proves two numbers can be told apart, and nothing about
     whether the fingerprint depends on what is in the rows. It passed with the
     fingerprint replaced by a constant. So: one client's first name is changed
     in the source, a second backup is taken, and that dump is put under the
     FIRST backup's manifest (with the dump checksum corrected, so that the
     checksum is not what catches it). Same tables, same counts, same money. */
  await db.query(`UPDATE investors SET first_name = 'Renamed' WHERE id = 'INV-BKCHK-7'`);
  const C = newStore();
  r = backup(C);
  ok('  (a second backup, after one name is changed)', r.status === 0, out(r));
  D = clone();
  const cDump = filesIn(C).find(f => f.endsWith('.dump.gpg'));
  fs.copyFileSync(cDump, path.join(D, rel(dumpA)));
  const cPlain = path.join(D, 'c.dump');
  if (!L.decrypt(cDump, cPlain)) throw new Error('could not open the second dump');
  const cSum = L.sha256(cPlain); fs.rmSync(cPlain);
  editManifest(D, m => { m.dump_sha256 = cSum; });
  r = verify(D);
  ok('a table with the right number of rows, the right totals, and one cell changed',
     r.status !== 0 && /public\.investors: same \d+ rows, different contents/.test(out(r))
     && !/rows backed up, \d+ restored/.test(out(r).replace(/public\.transactions[^\n]*/g, '')),
     'only the fingerprint can see this one:\n' + out(r));
  await db.query(`UPDATE investors SET first_name = 'Client' WHERE id = 'INV-BKCHK-7'`);

  D = clone();
  editManifest(D, m => { m.totals['investors.wallet_balance'] = '1.00'; });
  r = verify(D);
  ok('a wallet total that does not add up',
     r.status !== 0 && /investors\.wallet_balance: total 1\.00 backed up/.test(out(r)), out(r));

  D = clone();
  editManifest(D, m => { m.tables['public.a_table_that_was_lost'] = { rows: '3', fingerprint: '1' }; });
  r = verify(D);
  ok('a table that is in the manifest and not in the restore',
     r.status !== 0 && /a_table_that_was_lost: in the backup's manifest but missing/.test(out(r)), out(r));

  ok('  and every one of those scratch databases was cleaned up too', (await scratchDbs()) === 0);

  console.log('\n  Backups that have stopped, or half arrived');

  r = verify(A, { BACKUP_MAX_AGE_HOURS: '0.000001' });
  ok('a newest backup older than the limit is itself the failure',
     r.status !== 0 && /backups have stopped being taken/.test(out(r)), out(r));
  r = verify(newStore());
  ok('so is having none at all', r.status !== 0 && /there are no backups/.test(out(r)), out(r));

  /* A later dump with no manifest beside it: an upload that died. It must not
     be taken for the latest, and must not make the real latest unverifiable. */
  D = clone();
  fs.copyFileSync(path.join(D, rel(dumpA)), path.join(D, path.dirname(rel(dumpA)), '29991231T235959Z.dump.gpg'));
  r = verify(D);
  ok('a half-uploaded backup is passed over for the last complete one',
     r.status === 0 && /RESTORE VERIFIED/.test(out(r)) && !/29991231/.test(out(r)), out(r));
  ok('the manifest is uploaded after the dump, which is what makes that safe',
     SRC_BACKUP.indexOf("st.put(dumpFile + '.gpg'") > 0
     && SRC_BACKUP.indexOf("st.put(dumpFile + '.gpg'") < SRC_BACKUP.indexOf("st.put(manifestFile"));

  console.log('\n  What it refuses to do');

  r = verify(A, { DATABASE_URL: SRC });
  ok('run a restore test against the server it is checking',
     r.status !== 0 && /never the live one/.test(out(r)), out(r));
  r = backup(newStore(), { BACKUP_PASSPHRASE: '' });
  ok('take a backup it cannot encrypt', r.status !== 0 && /BACKUP_PASSPHRASE is not set/.test(out(r)), out(r));
  const failedStore = stores[stores.length - 1];
  ok('  and that failed run stored nothing', filesIn(failedStore).length === 0);

  /* A dump of nothing uploads perfectly well and exits 0. It would then be
     "the latest backup" — and verify, too, since nothing equals nothing. */
  const emptyName = `bkchk_empty_${Date.now().toString(36)}`;
  await db.query(`CREATE DATABASE ${emptyName}`);
  try {
    const u = new URL(SRC); u.pathname = '/' + emptyName;
    const emptyStore = newStore();
    r = backup(emptyStore, { DATABASE_URL: u.toString() });
    ok('store a backup of a database with nothing in it',
       r.status !== 0 && /no tables/.test(out(r)) && filesIn(emptyStore).length === 0, out(r));
  } finally { await db.query(`DROP DATABASE IF EXISTS ${emptyName} WITH (FORCE)`); }

  /* THE FIRST REAL RUN FAILED HERE. The endpoint had been saved as the bare
     hostname the provider's console shows, the AWS CLI refused it for want of
     a scheme — and by then the job had already read a whole dump out of
     production. Two things follow, and both are held: the bare hostname is
     accepted, and whether the result can be stored is asked before anything is
     read. */
  console.log('\n  It finds out it cannot store a backup BEFORE it takes one');
  ok('a bare hostname is taken to mean https',
     L.normaliseEndpoint('s3.us-east-005.backblazeb2.com') === 'https://s3.us-east-005.backblazeb2.com');
  ok('  an address with its own scheme is left alone',
     L.normaliseEndpoint('https://s3.example.com') === 'https://s3.example.com'
     && L.normaliseEndpoint('http://127.0.0.1:9000') === 'http://127.0.0.1:9000');
  ok('  and no endpoint at all stays none, which means AWS itself',
     L.normaliseEndpoint('') === '' && L.normaliseEndpoint(undefined) === '');
  ok('the store is checked before the database is touched',
     SRC_BACKUP.indexOf('st.check()') > 0
     && SRC_BACKUP.indexOf('st.check()') < SRC_BACKUP.indexOf('await db.connect()'));

  r = backup('/dev/null/not-a-folder');
  ok('a folder that cannot be written to stops it before the dump',
     r.status !== 0 && /no dump was taken/.test(out(r)) && !/backing up /.test(out(r)), out(r));
  /* A stand-in `aws` that refuses exactly as the real one did on that run. On
     a machine with no AWS CLI at all the script fails earlier, for want of the
     program — which passed this test without ever reaching the code that
     reads the CLI's answer. With the stand-in first on PATH, the refusal is
     the CLI's, and it is the script's handling of it that is under test. */
  const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-bkchk-bin-')); stores.push(fakeBin);
  fs.writeFileSync(path.join(fakeBin, 'aws'),
    '#!/bin/sh\necho "aws: [ERROR]: An error occurred (ParamValidation): Bad value for --endpoint-url" >&2\nexit 252\n',
    { mode: 0o755 });
  r = backup('', { BACKUP_S3_BUCKET: 'no-such-bucket', BACKUP_S3_ENDPOINT: 'https://s3.invalid',
                   AWS_ACCESS_KEY_ID: 'x', AWS_SECRET_ACCESS_KEY: 'x', AWS_DEFAULT_REGION: 'us-east-1',
                   PATH: fakeBin + path.delimiter + process.env.PATH });
  ok('so does a bucket the storage tool refuses',
     r.status !== 0 && /cannot reach the backup bucket, so no dump was taken/.test(out(r))
     && !/backing up /.test(out(r)), out(r));
  ok('  and it passes on what the tool said, so the cause can be read off the log',
     /Bad value for --endpoint-url/.test(out(r)), out(r));

  console.log('\n  A full bucket says it is full');
  /* 30 December 2026, and the two mornings after: the bucket answered the
     check, took the upload, and refused it part-way with the provider's cap.
     The stand-in answers the listing and refuses the copy in the provider's
     own words, so the whole dump is taken and it is the upload that fails. */
  const fullBin = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-bkchk-bin-')); stores.push(fullBin);
  fs.writeFileSync(path.join(fullBin, 'aws'),
    '#!/bin/sh\ncase "$*" in *list-objects-v2*) echo "{}"; exit 0;; esac\n'
    + 'echo "upload failed: /tmp/x.dump.gpg to s3://a-bucket/svcapital/x.dump.gpg An error occurred (AccessDenied) when calling the UploadPart operation: Cannot upload files, storage cap exceeded. See the Caps & Alerts page to increase your cap." >&2\nexit 1\n',
    { mode: 0o755 });
  const s3env = bin => ({ BACKUP_S3_BUCKET: 'a-bucket', BACKUP_S3_ENDPOINT: 'https://s3.invalid',
    AWS_ACCESS_KEY_ID: 'x', AWS_SECRET_ACCESS_KEY: 'x', AWS_DEFAULT_REGION: 'us-east-1',
    PATH: bin + path.delimiter + process.env.PATH });
  r = backup('', s3env(fullBin));
  ok('the run fails', r.status !== 0 && /backing up /.test(out(r)), out(r));
  ok('  in words that say what happened: full, and this backup not stored',
     /the backup store is FULL, so this backup was NOT stored/.test(out(r)), out(r));
  ok('  that the earlier ones are safe', /earlier backups are untouched/.test(out(r)));
  ok('  and where the answer is, which is not here',
     /console \(Backblaze: Caps & Alerts\)/.test(out(r)) && /When the bucket is full/.test(out(r)) && /Nothing here can change that/.test(out(r)));
  ok('  with the provider\u2019s own sentence, and not the bucket\u2019s address',
     /What the provider said: An error occurred \(AccessDenied\)[^\n]*storage cap exceeded/.test(out(r))
     && !/s3:\/\/a-bucket/.test(out(r)), out(r));
  ok('  it does not claim to have stored anything', !/\] stored /.test(out(r)) && !/now holds/.test(out(r)));
  ok('the notes say the same, under the heading the message names',
     /## When the bucket is full/.test(fs.readFileSync(path.join(L.ROOT, 'ops', 'backup', 'README.md'), 'utf8')));

  /* Any other refusal is still passed on as it came. */
  const otherBin = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-bkchk-bin-')); stores.push(otherBin);
  fs.writeFileSync(path.join(otherBin, 'aws'),
    '#!/bin/sh\ncase "$*" in *list-objects-v2*) echo "{}"; exit 0;; esac\necho "upload failed: An error occurred (SlowDown): try later" >&2\nexit 1\n',
    { mode: 0o755 });
  r = backup('', s3env(otherBin));
  ok('a refusal that is not about room is not called a full bucket',
     r.status !== 0 && /aws exited 1/.test(out(r)) && /SlowDown/.test(out(r)) && !/FULL/.test(out(r)), out(r));

  console.log('\n  Each run says how much the store holds');
  {
    const U = newStore();
    const one = backup(U);
    ok('after the first: one backup, and its size',
       one.status === 0 && /the store now holds 1 backup, \d+\.\d\d GB — this one added \d+\.\d\d GB/.test(out(one)), out(one));
    await new Promise(res => setTimeout(res, 1100));
    const two = backup(U);
    ok('after the second: two', two.status === 0 && /the store now holds 2 backups, /.test(out(two)), out(two));
    const want = filesIn(U).reduce((n, f) => n + fs.statSync(f).size, 0);
    const said = Number((/now holds 2 backups, (\d+\.\d\d) GB/.exec(out(two)) || [])[1]);
    ok('and the size is what is really there', Math.abs(said - want / 1073741824) < 0.006, `${said} vs ${want}`);
    /* To the byte, asked of the store itself: a scratch database is too
       small for two decimal places of a gigabyte to tell anything apart. */
    const keep = process.env.BACKUP_DIR; process.env.BACKUP_DIR = U;
    const held = L.store().usage(`${L.PREFIX()}/`);
    if (keep === undefined) delete process.env.BACKUP_DIR; else process.env.BACKUP_DIR = keep;
    ok('  to the byte, dumps and manifests both', !!held && held.backups === 2 && held.bytes === want && filesIn(U).length === 4,
       JSON.stringify({ held, want }));
    /* A bucket that stores the backup and then will not be counted. */
    const countBin = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-bkchk-bin-')); stores.push(countBin);
    fs.writeFileSync(path.join(countBin, 'aws'),
      '#!/bin/sh\ncase "$*" in *Contents*Size*) echo "denied" >&2; exit 1;; esac\necho "{}"\nexit 0\n', { mode: 0o755 });
    const three = backup('', s3env(countBin));
    ok('a store that cannot be measured does not fail a backup that was stored',
       three.status === 0 && /\] stored /.test(out(three)) && /could not measure what the store holds/.test(out(three)), out(three));
  }

  console.log('\n  Nothing is left lying around');
  const strays = fs.readdirSync(os.tmpdir()).filter(n => !tmpBefore.has(n) && /^svc-(backup|restore|bk)-/.test(n));
  ok('no unencrypted dump, manifest or passphrase file survives a run — passed or failed',
     strays.length === 0, `left in ${os.tmpdir()}: ${strays.join(', ')}`);

  await db.query(`DELETE FROM transactions WHERE id LIKE 'TX-BKCHK-%'`);
  await db.query(`DELETE FROM investors WHERE id LIKE 'INV-BKCHK-%'`);

  } catch (e) {
    fail++; console.log(`  ✗ the check could not run\n      ${e.stack || e.message}`);
  } finally {
    if (db) await db.end().catch(() => {});
    for (const d of stores) fs.rmSync(d, { recursive: true, force: true });
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
