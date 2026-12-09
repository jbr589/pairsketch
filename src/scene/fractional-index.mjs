// Fractional indices: order keys for scene elements, base62, as produced by Excalidraw.
//
// A key is an "integer part" followed by an optional fractional part. The first character
// (the head) says how long the integer part is: `a`..`z` mean 2..27 characters, `A`..`Z` mean
// 27..2 characters. Sorting keys as plain strings gives the element order. A fractional part
// never ends in the zero digit, so every key has a single canonical spelling.
//
// The generation algorithm is the public-domain "fractional indexing" scheme, rewritten here.
// Pure module: no I/O, no host globals.

/** The base62 alphabet, in code order (digits, then upper case, then lower case). */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const DIGIT_SET = new Set(DIGITS);
const ZERO = DIGITS[0];
const LAST = DIGITS[DIGITS.length - 1];
/** The smallest possible integer part; no key may be built from it alone. */
const SMALLEST_INTEGER = `A${ZERO.repeat(26)}`;

/**
 * Length of the integer part announced by a head character, or null for a bad head.
 * @param {string} head
 * @returns {number | null}
 */
function integerLength(head) {
  if (head >= 'a' && head <= 'z') return head.charCodeAt(0) - 97 + 2;
  if (head >= 'A' && head <= 'Z') return 90 - head.charCodeAt(0) + 2;
  return null;
}

/**
 * Why a key is not a valid fractional index, or null when it is valid.
 * @param {unknown} key
 * @returns {string | null}
 */
export function fractionalIndexError(key) {
  if (typeof key !== 'string' || key.length === 0) return 'empty or not a string';
  if (key === SMALLEST_INTEGER) return 'reserved smallest integer part';
  const length = integerLength(key[0]);
  if (length === null) return `invalid head ${JSON.stringify(key[0])} (expected a letter)`;
  if (length > key.length) {
    return `truncated integer part (head ${JSON.stringify(key[0])} needs ${length} characters, key has ${key.length})`;
  }
  for (const char of key) {
    if (!DIGIT_SET.has(char)) return `character outside base62: ${JSON.stringify(char)}`;
  }
  if (key.length > length && key[key.length - 1] === ZERO) return 'trailing zero in the fractional part';
  return null;
}

/** @param {string} key */
function integerPart(key) {
  const length = integerLength(key[0]);
  if (length === null || length > key.length) throw new Error(`malformed key: ${key}`);
  return key.slice(0, length);
}

/**
 * Next integer part, or null when the largest one overflows.
 * @param {string} integer
 */
function nextInteger(integer) {
  const [head, ...tail] = integer;
  const digits = tail;
  let carry = true;
  for (let position = digits.length - 1; carry && position >= 0; position -= 1) {
    const value = DIGITS.indexOf(digits[position]) + 1;
    if (value === DIGITS.length) {
      digits[position] = ZERO;
    } else {
      digits[position] = DIGITS[value];
      carry = false;
    }
  }
  if (!carry) return head + digits.join('');
  if (head === 'Z') return `a${ZERO}`;
  if (head === 'z') return null;
  const grown = String.fromCharCode(head.charCodeAt(0) + 1);
  if (grown > 'a') digits.push(ZERO);
  else digits.pop();
  return grown + digits.join('');
}

/**
 * Previous integer part, or null when the smallest one underflows.
 * @param {string} integer
 */
function previousInteger(integer) {
  const [head, ...tail] = integer;
  const digits = tail;
  let borrow = true;
  for (let position = digits.length - 1; borrow && position >= 0; position -= 1) {
    const value = DIGITS.indexOf(digits[position]) - 1;
    if (value === -1) {
      digits[position] = LAST;
    } else {
      digits[position] = DIGITS[value];
      borrow = false;
    }
  }
  if (!borrow) return head + digits.join('');
  if (head === 'a') return `Z${LAST}`;
  if (head === 'A') return null;
  const shrunk = String.fromCharCode(head.charCodeAt(0) - 1);
  if (shrunk < 'Z') digits.push(LAST);
  else digits.pop();
  return shrunk + digits.join('');
}

/**
 * A fractional part strictly between two fractional parts (`high` null = no upper bound).
 * @param {string} low
 * @param {string | null} high
 * @returns {string}
 */
function between(low, high) {
  if (high !== null && low >= high) throw new Error(`${low} >= ${high}`);
  if (low.endsWith(ZERO) || (high !== null && high.endsWith(ZERO))) throw new Error('trailing zero');
  if (high !== null) {
    let common = 0;
    while ((low[common] ?? ZERO) === high[common]) common += 1;
    if (common > 0) return high.slice(0, common) + between(low.slice(common), high.slice(common));
  }
  const lowDigit = low.length > 0 ? DIGITS.indexOf(low[0]) : 0;
  const highDigit = high !== null ? DIGITS.indexOf(high[0]) : DIGITS.length;
  if (highDigit - lowDigit > 1) return DIGITS[Math.round((lowDigit + highDigit) / 2)];
  if (high !== null && high.length > 1) return high.slice(0, 1);
  return DIGITS[lowDigit] + between(low.slice(1), null);
}

/**
 * A key strictly between `low` and `high` (null = unbounded on that side).
 * @param {string | null} low
 * @param {string | null} high
 * @returns {string}
 */
export function generateKeyBetween(low, high) {
  if (low !== null) {
    const reason = fractionalIndexError(low);
    if (reason) throw new Error(`invalid lower key: ${reason}`);
  }
  if (high !== null) {
    const reason = fractionalIndexError(high);
    if (reason) throw new Error(`invalid upper key: ${reason}`);
  }
  if (low !== null && high !== null && low >= high) throw new Error(`${low} >= ${high}`);

  if (low === null) {
    if (high === null) return `a${ZERO}`;
    const integer = integerPart(high);
    const fraction = high.slice(integer.length);
    if (integer === SMALLEST_INTEGER) return integer + between('', fraction);
    if (integer < high) return integer;
    const lower = previousInteger(integer);
    if (lower === null) throw new Error('cannot decrement');
    return lower;
  }
  if (high === null) {
    const integer = integerPart(low);
    const fraction = low.slice(integer.length);
    const upper = nextInteger(integer);
    return upper === null ? integer + between(fraction, null) : upper;
  }
  const lowInteger = integerPart(low);
  const lowFraction = low.slice(lowInteger.length);
  const highInteger = integerPart(high);
  const highFraction = high.slice(highInteger.length);
  if (lowInteger === highInteger) return lowInteger + between(lowFraction, highFraction);
  const upper = nextInteger(lowInteger);
  if (upper === null) throw new Error('cannot increment');
  if (upper < high) return upper;
  return lowInteger + between(lowFraction, null);
}

/**
 * `count` increasing keys strictly between `low` and `high` (null = unbounded).
 * `generateNKeysBetween(null, null, n)` is the dense run `a0, a1, ...`.
 * @param {string | null} low
 * @param {string | null} high
 * @param {number} count
 * @returns {string[]}
 */
export function generateNKeysBetween(low, high, count) {
  if (count <= 0) return [];
  if (count === 1) return [generateKeyBetween(low, high)];
  if (high === null) {
    let key = generateKeyBetween(low, high);
    const out = [key];
    for (let n = 1; n < count; n += 1) {
      key = generateKeyBetween(key, high);
      out.push(key);
    }
    return out;
  }
  if (low === null) {
    let key = generateKeyBetween(low, high);
    const out = [key];
    for (let n = 1; n < count; n += 1) {
      key = generateKeyBetween(low, key);
      out.push(key);
    }
    return out.reverse();
  }
  const half = Math.floor(count / 2);
  const middle = generateKeyBetween(low, high);
  return [
    ...generateNKeysBetween(low, middle, half),
    middle,
    ...generateNKeysBetween(middle, high, count - half - 1),
  ];
}
