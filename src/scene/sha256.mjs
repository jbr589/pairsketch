// SHA-256 of bytes, for names made from a content. Pure module: no I/O, no host globals.
// `crypto.subtle` is missing from a page that is not served from a secure origin, hence this one.

/** First 32 bits of the fractional part of the `root`-th root of a prime. @param {number} prime @param {number} root */
const fraction = (prime, root) => {
  const value = prime ** (1 / root);
  return Math.floor((value - Math.floor(value)) * 2 ** 32);
};

/** @type {number[]} */
const PRIMES = [];
for (let candidate = 2; PRIMES.length < 64; candidate += 1) {
  if (PRIMES.every((prime) => candidate % prime !== 0)) PRIMES.push(candidate);
}
const ROUND_KEYS = Uint32Array.from(PRIMES, (prime) => fraction(prime, 3));
const INITIAL = Uint32Array.from(PRIMES.slice(0, 8), (prime) => fraction(prime, 2));

/** @param {number} value @param {number} by */
const rotate = (value, by) => (value >>> by) | (value << (32 - by));

/**
 * @param {Uint8Array} bytes
 * @returns {string} 64 hexadecimal digits
 */
export function sha256Hex(bytes) {
  const state = Uint32Array.from(INITIAL);
  const words = new Uint32Array(64);

  /** @param {Uint8Array} block @param {number} at */
  const mix = (block, at) => {
    for (let i = 0; i < 16; i += 1) {
      const from = at + i * 4;
      words[i] = (block[from] << 24) | (block[from + 1] << 16) | (block[from + 2] << 8) | block[from + 3];
    }
    for (let i = 16; i < 64; i += 1) {
      const early = words[i - 15];
      const late = words[i - 2];
      words[i] = words[i - 16] + words[i - 7]
        + (rotate(early, 7) ^ rotate(early, 18) ^ (early >>> 3))
        + (rotate(late, 17) ^ rotate(late, 19) ^ (late >>> 10));
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i += 1) {
      const first = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + ROUND_KEYS[i] + words[i]) | 0;
      const second = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + first) | 0;
      d = c;
      c = b;
      b = a;
      a = (first + second) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => { state[i] += value; });
  };

  const whole = bytes.length - (bytes.length % 64);
  for (let at = 0; at < whole; at += 64) mix(bytes, at);
  // The rest, a 1 bit, zeros, then the length in bits on 64 bits.
  const rest = bytes.length - whole;
  const tail = new Uint8Array(rest < 56 ? 64 : 128);
  tail.set(bytes.subarray(whole));
  tail[rest] = 0x80;
  const size = new DataView(tail.buffer);
  size.setUint32(tail.length - 8, Math.floor(bytes.length / 2 ** 29));
  size.setUint32(tail.length - 4, (bytes.length * 8) % 2 ** 32);
  for (let at = 0; at < tail.length; at += 64) mix(tail, at);
  return Array.from(state, (word) => word.toString(16).padStart(8, '0')).join('');
}
