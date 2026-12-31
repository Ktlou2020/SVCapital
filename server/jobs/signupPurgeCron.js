'use strict';
/* Removes sign-ups whose address was never confirmed, three days after they
   were made. What it removes and what it will not is in
   services/signupPurge.js. Runs in every environment: it sends nothing. */

const cron = require('./_watched');
const pool = require('../db/pool');
const signupPurge = require('../services/signupPurge');

function startSignupPurgeCron() {
  // Daily at 03:20 South African time.
  cron.schedule('20 3 * * *', async () => {
    try {
      const out = await signupPurge.purge(pool);
      if (out.due) {
        console.log(`[signupPurge] ${out.removed} unconfirmed sign-up(s) removed, ${out.kept} kept, ${out.failed} failed.`);
      }
    } catch (err) {
      console.error('[signupPurge] error:', err.message);
    }
  }, { timezone: 'Africa/Johannesburg' });
  console.log('[signupPurge] scheduled — daily 03:20 SAST');
}

module.exports = { startSignupPurgeCron };
