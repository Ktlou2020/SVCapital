/* A WebSocket, for the checks that talk to Chrome over its DevTools port.
 *
 * Five checks measure a real layout by driving the browser directly, and
 * each opened its connection with the global `WebSocket`. Node has one from
 * version 22. The suite was written on 22 and first met Node 20 — the
 * version the production image runs — on GitHub, on 21 December 2026, where
 * all five threw "WebSocket is not defined" and nothing else was wrong.
 *
 * Node 20 does have it, behind a flag: --experimental-websocket. The runner
 * (server/scripts/run-checks.cjs) passes that flag when the global is
 * missing, so the suite runs on the production version of Node rather than
 * being moved to a newer one to suit five checks. This is here so that a
 * check started by hand on Node 20 says what to do instead of naming a
 * missing global.
 */
'use strict';

function getWebSocket() {
  if (typeof WebSocket !== 'undefined') return WebSocket;
  throw new Error(
    'this check drives Chrome over a WebSocket, which Node provides from version 22. '
    + `This is Node ${process.versions.node}: run it with  node --experimental-websocket <check>  `
    + '(server/scripts/run-checks.cjs does that for you).');
}

/* The flags a child `node` needs for the above to succeed. */
function nodeFlags() {
  return typeof WebSocket === 'undefined' ? ['--experimental-websocket'] : [];
}

module.exports = { getWebSocket, nodeFlags };
