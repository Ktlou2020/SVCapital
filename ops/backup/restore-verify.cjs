#!/usr/bin/env node
'use strict';
/* Restore the latest backup into an empty database and prove it is the
 * database that was backed up.
 *
 *   BACKUP_PASSPHRASE     the passphrase the backup was encrypted with
 *   BACKUP_S3_BUCKET …    or BACKUP_DIR — the same place backup.cjs wrote to
 *   VERIFY_DATABASE_URL   a SCRATCH Postgres server this may create a database
 *                         on and drop it again. Never the live one: see the
 *                         refusal below.
 *   BACKUP_KEY            optional — a specific backup instead of the latest
 *   BACKUP_MAX_AGE_HOURS  optional, default 36 — how old the latest backup may
 *                         be before that is itself the failure
 *   KEEP_RESTORED=1       optional — leave the restored database in place
 *
 * It fails, loudly and with the reason, if:
 *   · there is no backup, or the newest is older than it should be — backups
 *     that have quietly stopped are the commonest way to have none;
 *   · the backup will not decrypt, or the dump is not the file the manifest
 *     describes;
 *   · pg_restore reports any error at all;
 *   · any table restored with a different number of rows, or the same number
 *     and different contents, from what the manifest recorded.
 *
 * Exit 0 means: this backup, restored, is row-for-row what was backed up.
 */
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const L = require('./lib.cjs');

async function main() {
  L.need('BACKUP_PASSPHRASE');
  const target = L.need('VERIFY_DATABASE_URL');
  const st = L.store();
  const maxAgeH = Number(process.env.BACKUP_MAX_AGE_HOURS || 36);

  /* REFUSE TO POINT THIS AT THE DATABASE IT IS CHECKING.
     It creates a database and drops one. Handed the live connection string by
     mistake, the create is harmless and the drop is of its own scratch
     database — but a restore test has no business holding production
     credentials at all, so the mistake is refused rather than reasoned about. */
  if (process.env.DATABASE_URL) {
    const a = L.pgEnv(process.env.DATABASE_URL), b = L.pgEnv(target);
    if (a.PGHOST === b.PGHOST && a.PGPORT === b.PGPORT) {
      L.die('VERIFY_DATABASE_URL points at the same server as DATABASE_URL — a restore test runs against a scratch server, never the live one');
    }
  }

  /* Manifests, newest last. A backup whose upload died half way has a dump
     and no manifest, and is not offered here. */
  const manifests = st.list(L.PREFIX() + '/').filter(k => k.endsWith('.manifest.gpg'));
  let base;
  if (process.env.BACKUP_KEY) {
    base = process.env.BACKUP_KEY.replace(/\.(dump|manifest)\.gpg$/, '');
    if (!manifests.includes(base + '.manifest.gpg')) L.die(`no backup named ${base} in ${st.where}`);
  } else {
    if (!manifests.length) L.die(`there are no backups in ${st.where}`);
    base = manifests[manifests.length - 1].replace(/\.manifest\.gpg$/, '');
  }

  const taken = L.stampToDate(path.basename(base));
  const ageH = taken ? (Date.now() - taken.getTime()) / 3600000 : Infinity;
  L.say(`checking ${base} from ${st.where} — taken ${taken ? taken.toISOString() : 'at an unknown time'}`);
  if (!process.env.BACKUP_KEY && ageH > maxAgeH) {
    L.die(`the newest backup is ${ageH.toFixed(1)} hours old, and the limit is ${maxAgeH} — backups have stopped being taken`);
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-restore-'));
  const scratch = `restore_verify_${Date.now().toString(36)}`;
  const admin = L.client(target);
  let created = false;
  try {
    const encM = path.join(work, 'm.gpg'), encD = path.join(work, 'd.gpg');
    const mFile = path.join(work, 'manifest.json'), dFile = path.join(work, 'backup.dump');

    st.get(base + '.manifest.gpg', encM);
    if (!L.decrypt(encM, mFile)) L.die('the manifest would not decrypt — wrong passphrase, or the file is damaged');
    const manifest = JSON.parse(fs.readFileSync(mFile, 'utf8'));

    st.get(base + '.dump.gpg', encD);
    if (!L.decrypt(encD, dFile)) L.die('the dump would not decrypt — wrong passphrase, or the file is damaged');
    const sum = L.sha256(dFile);
    if (sum !== manifest.dump_sha256) {
      L.die(`the dump is not the file its manifest describes (sha256 ${sum.slice(0, 12)}… where ${String(manifest.dump_sha256).slice(0, 12)}… was recorded)`);
    }

    await admin.connect();
    const { rows: [{ num }] } = await admin.query(`SELECT current_setting('server_version_num') AS num`);
    const major = n => Math.floor(Number(n) / 10000);
    if (major(num) < major(manifest.server_version_num)) {
      L.die(`the scratch server is Postgres ${major(num)} and the backup came from ${major(manifest.server_version_num)} — restore into the same version or newer`);
    }
    await admin.query(`CREATE DATABASE ${scratch}`);
    created = true;

    /* --exit-on-error: one failed statement is a failed restore. The default
       is to carry on and exit 0-ish with a warning count, which is how a
       backup missing a table gets called "restored". */
    L.run('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '--dbname', scratch, dFile],
          L.pgEnv(target, scratch));

    const db = L.client(target, scratch);
    await db.connect();
    let restored;
    try {
      await db.query(`SET TimeZone = 'UTC'`);
      restored = await L.manifestOf(db);
    } finally { await db.end().catch(() => {}); }

    const diffs = L.manifestDiff(manifest, restored);
    const tables = Object.keys(manifest.tables).length;
    const rows = Object.values(manifest.tables).reduce((n, t) => n + Number(t.rows), 0);
    if (diffs.length) {
      L.die(`the restored database is NOT what was backed up — ${diffs.length} difference(s):\n    `
            + diffs.slice(0, 25).join('\n    ') + (diffs.length > 25 ? `\n    … and ${diffs.length - 25} more` : ''));
    }
    L.say(`RESTORE VERIFIED — ${tables} tables, ${rows} rows, every table identical to the backup taken ${manifest.taken_at}`);
    for (const [k, v] of Object.entries(manifest.totals || {})) L.say(`  ${k} = ${v}`);
  } finally {
    if (created && process.env.KEEP_RESTORED !== '1') {
      await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`).catch(() => {});
    }
    await admin.end().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(L.report);
