'use strict';
/* Shared by backup.cjs and restore-verify.cjs.
 *
 * THE IDEA THIS FOLDER RESTS ON: a backup is only known to be good if it has
 * been restored and the result compared with what was backed up. "The job
 * exited 0" is not that, and neither is "the file is about the usual size".
 *
 * So the backup writes a MANIFEST — for every table, how many rows it holds
 * and a fingerprint of their contents — taken inside the very same database
 * snapshot the dump is taken from. The restore test then restores the dump
 * into an empty database and recomputes the manifest. The two must be
 * IDENTICAL, table for table. Because they describe one instant, there is no
 * "close enough" to argue about: a row that changed during the backup is in
 * both or in neither.
 */
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const { Client } = require(path.join(ROOT, 'server', 'node_modules', 'pg'));

/* Failing THROWS rather than exiting. A dump is the whole database in one
   unencrypted file, sitting in a temp folder until it has been encrypted and
   sent; process.exit() skips the `finally` that deletes it. Each script
   catches this at the very top, after its clean-up has run. */
class Fail extends Error {}
const die = msg => { throw new Fail(msg); };
const report = err => {
  console.error(`[backup] FAILED — ${err && err.message ? err.message : err}`);
  process.exitCode = 1;
};
const say = msg => console.log(`[backup] ${msg}`);

function need(name) {
  const v = process.env[name];
  if (!v) die(`${name} is not set`);
  return v;
}

/* A connection string, taken apart into the PG* variables libpq reads. The
   password goes to pg_dump and pg_restore through the environment and never
   through argv, where every other process on the machine could read it. */
function pgEnv(url, database) {
  const u = new URL(url);
  const local = ['localhost', '127.0.0.1', '::1', ''].includes(u.hostname);
  return {
    PGHOST: u.hostname, PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: database || decodeURIComponent(u.pathname.replace(/^\//, '')),
    /* Encrypted on the wire to anything that is not this machine. The public
       endpoint a hosted database exposes carries a self-signed certificate, so
       `require` — encrypt, do not verify the name — is what can be asked. */
    PGSSLMODE: process.env.PGSSLMODE || (local ? 'prefer' : 'require'),
    PGCONNECT_TIMEOUT: '30',
  };
}

function client(url, database) {
  const e = pgEnv(url, database);
  return new Client({
    host: e.PGHOST, port: Number(e.PGPORT), user: e.PGUSER, password: e.PGPASSWORD,
    database: e.PGDATABASE,
    ssl: e.PGSSLMODE === 'require' ? { rejectUnauthorized: false } : false,
    statement_timeout: 0,
  });
}

/* Run a tool, with secrets in its environment and not in its arguments. */
function run(cmd, args, extraEnv = {}, opts = {}) {
  const r = spawnSync(cmd, args, {
    env: Object.assign({}, process.env, extraEnv),
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts,
  });
  if (r.error) die(`${cmd} could not be started: ${r.error.message}`);
  if (r.status !== 0) {
    const why = String(r.stderr || r.stdout || '').trim().split('\n').slice(-6).join('\n    ');
    if (opts.allowFail) return r;
    die(`${cmd} exited ${r.status}\n    ${why}`);
  }
  return r;
}

/* ─── The manifest ───────────────────────────────────────────────────────── */

/* Money tables, by name, for the people who read the manifest. The per-table
   fingerprints below already cover them; these are the figures somebody would
   want to see with their own eyes after a restore. Each is skipped quietly if
   the table or column is not there. */
const CONTROL_TOTALS = [
  ['investors',    'wallet_balance'],
  ['sub_accounts', 'wallet_balance'],
  ['investments',  'amount'],
  ['transactions', 'amount'],
];

/* Must be run on a connection whose TimeZone is UTC, so that a timestamptz
   renders to the same text on the database that was backed up and on the one
   it was restored into. Both callers set it. */
async function manifestOf(db) {
  const { rows: tables } = await db.query(`
    SELECT n.nspname AS schema, c.relname AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'
       AND NOT c.relispartition
     ORDER BY 1, 2`);

  const out = {};
  for (const t of tables) {
    const q = `"${t.schema.replace(/"/g, '""')}"."${t.name.replace(/"/g, '""')}"`;
    /* Row count, and an order-independent fingerprint of every row's content:
       each row is hashed as text and the hashes are summed. Two tables with
       the same rows in any order give the same sum; one changed digit in one
       cell does not. */
    const { rows: [r] } = await db.query(
      `SELECT count(*)::text AS rows,
              COALESCE(sum(hashtextextended(t::text, 0)::numeric), 0)::text AS fingerprint
         FROM ${q} t`);
    out[`${t.schema}.${t.name}`] = { rows: r.rows, fingerprint: r.fingerprint };
  }

  const totals = {};
  for (const [table, col] of CONTROL_TOTALS) {
    if (!out[`public.${table}`]) continue;
    try {
      const { rows: [r] } = await db.query(`SELECT COALESCE(sum(${col}), 0)::text AS v FROM public.${table}`);
      totals[`${table}.${col}`] = r.v;
    } catch (_) { /* column not present in this schema */ }
  }
  return { tables: out, totals };
}

/* Every difference between two manifests, as sentences. Empty means identical. */
function manifestDiff(expected, actual) {
  const diffs = [];
  const names = new Set([...Object.keys(expected.tables), ...Object.keys(actual.tables)]);
  for (const n of [...names].sort()) {
    const a = expected.tables[n], b = actual.tables[n];
    if (!b) { diffs.push(`${n}: in the backup's manifest but missing from the restored database`); continue; }
    if (!a) { diffs.push(`${n}: in the restored database but not in the backup's manifest`); continue; }
    if (a.rows !== b.rows) diffs.push(`${n}: ${a.rows} rows backed up, ${b.rows} restored`);
    else if (a.fingerprint !== b.fingerprint) diffs.push(`${n}: same ${a.rows} rows, different contents`);
  }
  for (const k of Object.keys(expected.totals || {})) {
    if ((actual.totals || {})[k] !== expected.totals[k]) {
      diffs.push(`${k}: total ${expected.totals[k]} backed up, ${(actual.totals || {})[k]} restored`);
    }
  }
  return diffs;
}

/* ─── Encryption ─────────────────────────────────────────────────────────── */

/* gpg symmetric AES-256. The passphrase reaches gpg through a file only this
   user can read, removed straight after — not through argv. */
function withPassphraseFile(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-bk-'));
  const f = path.join(dir, 'p');
  fs.writeFileSync(f, need('BACKUP_PASSPHRASE'), { mode: 0o600 });
  try { return fn(f); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const GPG = ['--batch', '--yes', '--quiet', '--pinentry-mode', 'loopback'];

function encrypt(src, dest) {
  withPassphraseFile(pf => run('gpg', [...GPG, '--symmetric', '--cipher-algo', 'AES256',
    '--passphrase-file', pf, '--output', dest, src]));
}
/* Returns false, rather than dying, on a wrong passphrase or a damaged file —
   the restore test has to be able to say WHICH backup would not open. */
function decrypt(src, dest) {
  return withPassphraseFile(pf => run('gpg', [...GPG, '--decrypt', '--passphrase-file', pf,
    '--output', dest, src], {}, { allowFail: true }).status === 0);
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(1 << 20);
  for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return h.digest('hex');
}

/* ─── Where backups live ─────────────────────────────────────────────────── */

/* A provider's console shows its endpoint as a bare hostname —
   s3.us-east-005.backblazeb2.com — and that is what gets pasted into the
   secret. The AWS CLI wants a scheme on it and refuses without one. There is
   only one scheme this could sensibly mean, so it is added rather than
   demanded; an address that names http:// or https:// itself is left alone. */
function normaliseEndpoint(raw) {
  const v = String(raw || '').trim().replace(/\/+$/, '');
  if (!v) return '';
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

/* THE BUCKET IS FULL.
   From 30 December 2026 the backup failed three mornings running, and the
   reason was the last line of a six-line error from the storage tool:
   "storage cap exceeded". Twenty-one backups of about 470 MB had used the
   10 GB the provider stores for nothing, and it took nothing more. Nobody
   reading "aws exited 1" would guess that, or that the answer is a setting
   in the provider's console and nothing in this repository. So a refusal
   of that kind is said in those words, with where to go. */
const FULL = /storage cap exceeded|cap exceeded|QuotaExceeded|quota.{0,20}exceeded|InsufficientStorage|not enough (storage|space)|ENOSPC|no space left/i;
const fullMessage = why =>
  'the backup store is FULL, so this backup was NOT stored. The earlier backups are untouched.\n'
  + '    The storage provider has reached the cap set on the account and refuses anything more.\n'
  + '    Nothing here can change that: raise the cap in the provider\u2019s console (Backblaze: Caps & Alerts),\n'
  + '    or keep backups for fewer days there. ops/backup/README.md, "When the bucket is full".\n'
  + `    What the provider said: ${why}`;

/* How much the store holds, for the line each run ends with. Read-only, and
   it never fails a backup that has already been stored: a count that cannot
   be taken is reported as unknown. */
const summarise = sized => {
  const all = sized.filter(x => x && x.key);
  return { backups: all.filter(x => /\.dump\.gpg$/.test(x.key)).length,
           bytes: all.reduce((n, x) => n + (Number(x.size) || 0), 0) };
};
const gb = bytes => (bytes / 1073741824).toFixed(2);

/* One of two places. BACKUP_DIR — a folder, for testing the scripts and for a
   copy on a disk. Otherwise an S3-compatible bucket, which is every provider
   worth using for this: AWS S3, Backblaze B2, Cloudflare R2, Wasabi. The
   provider is chosen by BACKUP_S3_ENDPOINT alone. */
function store() {
  if (process.env.BACKUP_DIR) {
    const base = process.env.BACKUP_DIR;
    return {
      where: `folder ${base}`,
      check() {
        try { fs.mkdirSync(base, { recursive: true }); fs.accessSync(base, fs.constants.W_OK); }
        catch (e) { die(`cannot write to the backup folder ${base}, so no dump was taken — ${e.message}`); }
      },
      put(file, key) {
        const d = path.join(base, key);
        try { fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(file, d); }
        catch (e) { if (FULL.test(String(e.code) + ' ' + e.message)) die(fullMessage(e.message)); throw e; }
      },
      usage(prefix) {
        try { return summarise(this.list(prefix).map(k => ({ key: k, size: fs.statSync(path.join(base, k)).size }))); }
        catch (_) { return null; }
      },
      get(key, file) { fs.copyFileSync(path.join(base, key), file); },
      list(prefix) {
        const out = [];
        const walk = d => { if (!fs.existsSync(d)) return;
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p); else out.push(path.relative(base, p).split(path.sep).join('/'));
          } };
        walk(base);
        return out.filter(k => k.startsWith(prefix)).sort();
      },
    };
  }
  const bucket = need('BACKUP_S3_BUCKET');
  const endpoint = normaliseEndpoint(process.env.BACKUP_S3_ENDPOINT);
  const ep = endpoint ? ['--endpoint-url', endpoint] : [];
  return {
    where: `bucket ${bucket}${endpoint ? ' at ' + endpoint : ''}`,
    /* Asked BEFORE the dump is taken. The first real run pulled a whole
       production dump onto the runner, encrypted it, and only then found the
       bucket's address was unusable — forty seconds of reading the live
       database for a backup that could never have been stored. Listing the
       prefix costs nothing and proves the address, the key and the bucket
       name in one go. */
    check() {
      const r = run('aws', [...ep, 's3api', 'list-objects-v2', '--bucket', bucket, '--prefix', PREFIX() + '/',
                            '--max-items', '1', '--output', 'json'], {}, { allowFail: true });
      if (r.status !== 0) {
        const why = String(r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' ');
        die(`cannot reach the backup bucket, so no dump was taken — check BACKUP_S3_BUCKET, BACKUP_S3_ENDPOINT, BACKUP_S3_REGION and the access key\n    ${why}`);
      }
    },
    put(file, key) {
      const r = run('aws', [...ep, 's3', 'cp', '--only-show-errors', file, `s3://${bucket}/${key}`], {}, { allowFail: true });
      if (r.status === 0) return;
      const said = String(r.stderr || r.stdout || '').trim();
      if (FULL.test(said)) die(fullMessage((said.match(/An error occurred[^\n]*/) || [said.split('\n').pop()])[0].replace(/^.*An error occurred/, 'An error occurred')));
      die(`aws exited ${r.status}\n    ${said.split('\n').slice(-6).join('\n    ')}`);
    },
    usage(prefix) {
      const r = run('aws', [...ep, 's3api', 'list-objects-v2', '--bucket', bucket, '--prefix', prefix,
                            '--query', 'Contents[].[Key,Size]', '--output', 'json'], {}, { allowFail: true });
      if (r.status !== 0) return null;
      try { return summarise((JSON.parse(String(r.stdout).trim() || 'null') || []).map(([key, size]) => ({ key, size }))); }
      catch (_) { return null; }
    },
    get(key, file) { run('aws', [...ep, 's3', 'cp', '--only-show-errors', `s3://${bucket}/${key}`, file]); },
    list(prefix) {
      const r = run('aws', [...ep, 's3api', 'list-objects-v2', '--bucket', bucket, '--prefix', prefix,
                            '--query', 'Contents[].Key', '--output', 'json']);
      const keys = JSON.parse(r.stdout.trim() || 'null') || [];
      return keys.sort();
    },
  };
}

const PREFIX = () => (process.env.BACKUP_S3_PREFIX || 'svcapital').replace(/^\/+|\/+$/g, '');
const stamp  = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');   // 20261208T041700Z
const stampToDate = s => { const m = /(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/.exec(s);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null; };

module.exports = { ROOT, die, report, Fail, say, need, pgEnv, client, run, manifestOf, manifestDiff,
                   encrypt, decrypt, sha256, store, normaliseEndpoint, PREFIX, stamp, stampToDate, gb };
