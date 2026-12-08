#!/usr/bin/env node
'use strict';
/* Prints the major version of the Postgres server at DATABASE_URL — "16",
 * "17" — and nothing else. The workflow installs the client tools of that
 * version: pg_dump refuses a server newer than itself, and a dump made by a
 * NEWER pg_dump can carry statements an older server will not restore. Same
 * version on both sides is the only combination with nothing to reason about.
 */
const L = require('./lib.cjs');
(async () => {
  const db = L.client(L.need('DATABASE_URL'));
  try {
    await db.connect();
    const { rows: [{ num }] } = await db.query(`SELECT current_setting('server_version_num') AS num`);
    process.stdout.write(String(Math.floor(Number(num) / 10000)) + '\n');
  } finally { await db.end().catch(() => {}); }
})().catch(L.report);
