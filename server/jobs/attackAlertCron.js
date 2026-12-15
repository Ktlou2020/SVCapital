'use strict';
/* ─────────────────────────────────────────────────────────────────────────
   Every minute: is there an attempted hack somebody should be told about?

   services/attackAlerts counts refused requests as they happen and decides
   nothing on the request's own time. This is the other half — it reads what
   has been counted and, when one source has done enough, sends ONE email to
   the directors describing everything that is due.

   Every minute rather than on the request, for three reasons. A scan is a
   burst, and an email about its first request says "1 time" about something
   that turns out to be a thousand. A decision made here is made once, under
   a lock, however many instances are serving. And a send that fails is
   simply tried again at the next minute instead of being lost with the
   request that noticed.

   The sweep is quick and almost always finds nothing; a minute is the
   longest a director waits beyond the sixty seconds the evidence is
   gathered for.
   ───────────────────────────────────────────────────────────────────────── */

const cron         = require('./_watched');
const attackAlerts = require('../services/attackAlerts');

async function runAttackAlertSweep(opts) {
  return attackAlerts.sweep(opts);
}

function startAttackAlertCron() {
  cron.schedule('* * * * *', async () => {
    await runAttackAlertSweep();
  }, { job: 'attackAlertCron', timezone: 'UTC', maxSilenceMinutes: 30 });
  console.log(attackAlerts.emailsFromHere()
    ? `⏰ Attempted-hack alerts: checked every minute, emailed to ${attackAlerts.recipient()}`
    : `⏰ Attempted-hack alerts: counted and recorded every minute, NOT emailed — this is `
      + `${attackAlerts.environmentName()}, and only production emails the directors`);
}

module.exports = { startAttackAlertCron, runAttackAlertSweep };
