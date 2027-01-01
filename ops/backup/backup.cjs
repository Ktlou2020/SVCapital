#!/usr/bin/env node
'use strict';
/* Take one backup of a Postgres database and put it somewhere that is not the
 * place the database lives.
 *
 *   DATABASE_URL        the database to back up
 *   BACKUP_PASSPHRASE   what the dump is encrypted with — without it a backup
 *                       is a locked box, so it must be kept somewhere that
 *                       survives losing everything else
 *   BACKUP_S3_BUCKET    + AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, and
 *   BACKUP_S3_ENDPOINT    for any provider other than AWS itself
 *     — or —
 *   BACKUP_DIR          a folder, instead of a bucket
 *
 * Writes two objects per backup, both encrypted:
 *   <prefix>/YYYY/MM/<stamp>.dump.gpg       pg_dump, custom format
 *   <prefix>/YYYY/MM/<stamp>.manifest.gpg   what the dump should contain
 *
 * See lib.cjs for why the manifest exists, and restore-verify.cjs for what
 * reads it.
 */
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const L = require('./lib.cjs');

async function main() {
  const url = L.need('DATABASE_URL');
  L.need('BACKUP_PASSPHRASE');
  const st = L.store();
  /* Before anything is read from the database: can the result be stored? */
  st.check();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-backup-'));
  const started = new Date();
  const name = L.stamp(started);
  const dumpFile = path.join(work, `${name}.dump`);

  const db = L.client(url);
  try {
    await db.connect();
    await db.query(`SET TimeZone = 'UTC'`);

    /* ONE SNAPSHOT FOR THE DUMP AND FOR ITS DESCRIPTION.
       This transaction exports its snapshot and stays open; pg_dump is told to
       use that same snapshot; and the manifest is computed in this transaction
       too. So the row counts and fingerprints describe exactly the rows that
       are in the dump — on a database that is taking deposits while this
       runs, that is the only way "restored matches backed up" can be an
       equality rather than an estimate. */
    await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const { rows: [{ snap }] } = await db.query('SELECT pg_export_snapshot() AS snap');
    const { rows: [{ v, num, size }] } = await db.query(
      `SELECT version() AS v, current_setting('server_version_num') AS num,
              pg_database_size(current_database())::text AS size`);

    L.say(`backing up ${L.pgEnv(url).PGDATABASE} (server ${num}) to ${st.where}`);

    /* --no-owner / --no-privileges: the dump is restored into a database with
       different roles, here in the restore test and on the day it is needed.
       Ownership is not what is being protected. */
    L.run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--snapshot=${snap}`,
                      '--file', dumpFile], L.pgEnv(url));

    const m = await L.manifestOf(db);
    await db.query('COMMIT');

    const tableCount = Object.keys(m.tables).length;
    const dumpBytes = fs.statSync(dumpFile).size;
    /* A dump of nothing uploads perfectly well and exits 0. Refuse it here
       rather than discover it on the day the backup is wanted. */
    if (tableCount === 0) L.die('the database has no tables — refusing to store an empty backup');
    if (dumpBytes < 1024) L.die(`the dump is only ${dumpBytes} bytes — refusing to store it`);

    const manifest = {
      format: 1,
      taken_at: started.toISOString(),
      database: L.pgEnv(url).PGDATABASE,
      server_version: v, server_version_num: Number(num),
      database_bytes: size,
      dump_bytes: dumpBytes,
      dump_sha256: L.sha256(dumpFile),
      commit: process.env.GITHUB_SHA || null,
      tables: m.tables, totals: m.totals,
    };
    const manifestFile = path.join(work, `${name}.manifest.json`);
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 1));

    L.encrypt(dumpFile, dumpFile + '.gpg');
    L.encrypt(manifestFile, manifestFile.replace(/\.json$/, '') + '.gpg');

    const dir = `${L.PREFIX()}/${name.slice(0, 4)}/${name.slice(4, 6)}`;
    /* The manifest goes up LAST. restore-verify looks for manifests, so a
       backup that died half way through its upload is one it never sees,
       instead of one it finds and cannot open. */
    st.put(dumpFile + '.gpg', `${dir}/${name}.dump.gpg`);
    st.put(manifestFile.replace(/\.json$/, '') + '.gpg', `${dir}/${name}.manifest.gpg`);

    const rows = Object.values(m.tables).reduce((n, t) => n + Number(t.rows), 0);
    L.say(`stored ${dir}/${name}.dump.gpg — ${tableCount} tables, ${rows} rows, ${(dumpBytes / 1048576).toFixed(1)} MB before encryption`);

    /* What the store holds now, every day, where the run is read. The bucket
       filled over three weeks with nothing on any page saying how full it
       was; the first anybody heard was the morning it took no more. */
    const held = st.usage(`${L.PREFIX()}/`);
    const holds = held
      ? `the store now holds ${held.backups} backup${held.backups === 1 ? '' : 's'}, ${L.gb(held.bytes)} GB — this one added ${L.gb(fs.statSync(dumpFile + '.gpg').size)} GB`
      : 'could not measure what the store holds (the backup itself is stored)';
    L.say(holds);
    if (process.env.GITHUB_STEP_SUMMARY) {
      try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Backup stored. ${holds[0].toUpperCase()}${holds.slice(1)}.\n`); } catch (_) {}
    }
    if (process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(process.env.GITHUB_OUTPUT,
        `key=${dir}/${name}\npg_major=${Math.floor(Number(num) / 10000)}\n`);
    }
  } finally {
    await db.end().catch(() => {});
    /* The unencrypted dump does not outlive the run, whether it worked or not. */
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(L.report);
