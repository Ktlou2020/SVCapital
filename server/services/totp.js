'use strict';
const crypto = require('crypto');
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function b32Encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

function b32Decode(str) {
  str = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const ch of str) {
    const idx = B32.indexOf(ch); if (idx < 0) continue;
    val = (val << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

function hotp(key, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[19] & 0xf;
  return String(((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}

function generateSecret() { return b32Encode(crypto.randomBytes(20)); }

/* Returns the 30-second counter the code matched at, or null if it matched none.
   `after` is the last counter this secret already spent: a code that matches at
   or below it is a REPLAY and is refused even though the maths checks out, which
   is what stops one code being reused for the rest of its ~90s window. Pass -1
   (the default) to accept any window — correct only where no counter is kept,
   such as proving possession during enrolment, where there is no session to
   steal yet and the next call is the one that starts recording counters. */
function verifyAt(secret, token, after = -1) {
  const key = b32Decode(secret);
  const t = Math.floor(Date.now() / 30000);
  const actual = Buffer.from(String(token).trim().padStart(6, '0'));
  for (const w of [-1, 0, 1]) {
    const counter = t + w;
    const expected = Buffer.from(String(hotp(key, counter)).padStart(6, '0'));
    if (expected.length === actual.length && crypto.timingSafeEqual(expected, actual)) {
      /* Matched, so the code is genuine. Return it only if it is also unspent,
         and return HERE rather than carrying on round the loop: a genuine code
         matches exactly one counter, so the other windows cannot match anyway,
         and falling through would hand a replay a second chance to pass. */
      return counter > after ? counter : null;
    }
  }
  return null;
}

function verify(secret, token) {
  return verifyAt(secret, token) !== null;
}

function otpauthUri(secret, email, issuer = 'SV Capital') {
  return `otpauth://totp/${encodeURIComponent(issuer + ':' + email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
}

module.exports = { generateSecret, verify, verifyAt, otpauthUri };
