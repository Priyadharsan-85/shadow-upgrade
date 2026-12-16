import type { Redactor } from './serialize';

/** Single words that mark an object key as sensitive (matched after splitting camelCase/snake_case). */
const SENSITIVE_WORDS = new Set([
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'secret',
  'token',
  'cookie',
  'cookies',
  'authorization',
  'auth',
  'credential',
  'credentials',
  'otp',
  'cvv',
  'cvc',
  'ssn',
  'pin',
]);

/** Word pairs that mark a key as sensitive when they appear next to each other. */
const SENSITIVE_PAIRS = ['api key', 'access key', 'private key', 'secret key', 'session id', 'client secret', 'card number'];

/** Patterns of well-known credential formats. They are searched anywhere in a string. */
const SECRET_PATTERNS: RegExp[] = [
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/, // JSON Web Token
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, // GitHub token
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/, // GitHub fine-grained token
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, // Slack token
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}\b/, // Stripe key
  /\bsk-[A-Za-z0-9_-]{20,}/, // Common "sk-" API keys
  /\bAIza[0-9A-Za-z_-]{35}\b/, // Google API key
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, // PEM private key
  /\bBearer\s+[A-Za-z0-9._~+/-]{10,}=*/i, // Bearer token
  /:\/\/[^/\s:@]+:[^/\s@]+@/, // Credentials inside a URL
];

/**
 * 13 to 19 digits, maybe with spaces or dashes, that are not part of a longer
 * word: in `19422271-e706-461a-9b49-61573359238b` the digits around the dashes
 * belong to a hex ID, not a card.
 */
const CARD_CANDIDATE = /(?<![A-Za-z0-9])\d(?:[ -]?\d){12,18}(?![A-Za-z0-9])/g;

/** Whether digits are grouped as cards are written: 4111111111111111, 4111 1111 1111 1111, 3782 822463 10005. */
function cardGrouping(text: string): boolean {
  const lengths = text.split(/[ -]/).map((group) => group.length);
  if (lengths.length === 1) return true;
  const last = lengths[lengths.length - 1] as number;
  if (lengths.slice(0, -1).every((length) => length === 4) && last >= 1 && last <= 4) return true;
  return lengths.length === 3 && lengths[0] === 4 && lengths[1] === 6 && (last === 4 || last === 5);
}

/** Splits `apiKey`, `api_key`, `API-KEY` into `["api", "key"]`. */
export function splitWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isSensitiveKey(
  key: string,
  extraWords: ReadonlySet<string> = new Set(),
  extraPhrases: readonly string[] = [],
): boolean {
  const words = splitWords(key);
  if (words.some((word) => SENSITIVE_WORDS.has(word) || extraWords.has(word))) return true;
  // Pad with spaces so phrases only match whole words ("rapi key" must not match "api key").
  const padded = ` ${words.join(' ')} `;
  return [...SENSITIVE_PAIRS, ...extraPhrases].some((phrase) => padded.includes(` ${phrase} `));
}

/** Luhn checksum used by payment card numbers. */
export function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function containsCardNumber(text: string): boolean {
  for (const match of text.matchAll(CARD_CANDIDATE)) {
    if (!cardGrouping(match[0])) continue;
    const digits = match[0].replace(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) return true;
  }
  return false;
}

export function looksLikeSecret(text: string, extraPatterns: readonly RegExp[] = []): boolean {
  if (text.length < 8) return false;
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return true;
  if (extraPatterns.some((pattern) => pattern.test(text))) return true;
  return /\d/.test(text) && containsCardNumber(text);
}

export interface RedactorOptions {
  /** Turn redaction off completely (not recommended outside tests). */
  disabled?: boolean;
  /** Extra key words to treat as sensitive, e.g. `["aadhaar", "pan"]`. */
  extraKeys?: readonly string[];
  /** Extra value patterns to treat as secrets. */
  extraPatterns?: readonly RegExp[];
}

export function createRedactor(options: RedactorOptions = {}): Redactor | undefined {
  if (options.disabled) return undefined;
  const extraWords = new Set<string>();
  const extraPhrases: string[] = [];
  for (const key of options.extraKeys ?? []) {
    const words = splitWords(key);
    if (words.length === 1) extraWords.add(words[0] as string);
    else if (words.length > 1) extraPhrases.push(words.join(' '));
  }
  const extraPatterns = options.extraPatterns ?? [];
  return {
    key: (name) => isSensitiveKey(name, extraWords, extraPhrases),
    value: (text) => looksLikeSecret(text, extraPatterns),
  };
}
