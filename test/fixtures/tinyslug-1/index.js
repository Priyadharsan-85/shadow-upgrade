// Test fixture: version 1 of an ESM-only slug library.
export const SEPARATOR = '-';

/** Lower-case words of a text. */
export function words(text) {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** "Hello World" -> "hello-world" */
export default function slug(text) {
  return words(text).join(SEPARATOR);
}
