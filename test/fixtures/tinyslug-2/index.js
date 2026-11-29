// Test fixture: version 2 of the ESM-only slug library.
// It keeps every export but silently switches the separator to "_".
export const SEPARATOR = '_';

/** Lower-case words of a text. */
export function words(text) {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** "Hello World" -> "hello_world" */
export default function slug(text) {
  return words(text).join(SEPARATOR);
}
