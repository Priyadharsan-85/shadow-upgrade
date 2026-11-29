/**
 * Reads the changelog a package ships in its own folder, so a report can show
 * what the authors said changed between two versions. Nothing is fetched:
 * only the files of the version already installed for replay are read.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface ChangelogEntry {
  version: string;
  /** The entry's text, without its heading. */
  text: string;
}

export interface Changelog {
  /** File name inside the package, e.g. `CHANGELOG.md`. */
  file: string;
  /** Entries after the old version, up to and including the new one, newest first. */
  entries: ChangelogEntry[];
}

/** A changelog line that mentions a changed function or value. */
export interface RelatedLine {
  version: string;
  line: string;
}

const FILE_NAMES = /^(changelog|changes|history|releases|news)(\.(md|markdown|txt))?$/i;
const SEMVER = String.raw`(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)`;
/** `## 2.1.0`, `## [2.1.0] - 2026-01-01`, `# v2.1.0 (2026-01-01)`, `### Version 2.1.0` */
const MARKDOWN_HEADING = new RegExp(String.raw`^#{1,4}\s*(?:version\s+)?\[?v?${SEMVER}\]?(?=[\s:(/\-–—]|$)`, 'i');
/** `2.1.0 / 2026-01-01` (History.md), or a version alone on a line above `===` / `---`. */
const PLAIN_HEADING = new RegExp(String.raw`^v?${SEMVER}(?:\s*/\s*\d{4}-\d{2}-\d{2}.*)?\s*$`);
const UNDERLINE = /^(=+|-+)\s*$/;
/**
 * Control characters (including the ESC of terminal escape codes) and
 * bidirectional overrides: a changelog is written by the package's authors and
 * must not be able to restyle a terminal or disguise what a line says.
 */
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

/** Removes characters that could restyle a terminal or disguise text. */
export function sanitize(text: string): string {
  return text.replace(UNSAFE, '');
}

/** The changelog file in a package folder, if it ships one. */
export function findChangelog(packageRoot: string): string | undefined {
  let names: string[];
  try {
    names = fs.readdirSync(packageRoot);
  } catch {
    return undefined;
  }
  const name = names.filter((file) => FILE_NAMES.test(file)).sort((a, b) => a.length - b.length)[0];
  return name === undefined ? undefined : path.join(packageRoot, name);
}

/** Splits a changelog into one entry per version heading, in file order. */
export function parseChangelog(text: string): ChangelogEntry[] {
  const lines = text.split(/\r?\n/).map(sanitize);
  const entries: { version: string; lines: string[] }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    const next = (lines[i + 1] ?? '').trim();
    const markdown = MARKDOWN_HEADING.exec(line);
    const plain = markdown ? undefined : PLAIN_HEADING.exec(line);
    // A bare version only counts as a heading when it is underlined or dated (History.md).
    const version = markdown?.[1] ?? (plain && (line.includes('/') || UNDERLINE.test(next)) ? plain[1] : undefined);
    if (version !== undefined) {
      entries.push({ version, lines: [] });
      if (!markdown && UNDERLINE.test(next)) i++;
      continue;
    }
    entries[entries.length - 1]?.lines.push(lines[i] ?? '');
  }
  return entries.map((entry) => ({ version: entry.version, text: entry.lines.join('\n').trim() }));
}

/** Compares two semver versions; prereleases sort before their release. */
export function compareVersions(a: string, b: string): number {
  const [coreA = '', preA] = a.split('-', 2);
  const [coreB = '', preB] = b.split('-', 2);
  const partsA = coreA.split('.').map(Number);
  const partsB = coreB.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (preA === preB) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  return preA.localeCompare(preB, undefined, { numeric: true });
}

/** Entries after `from`, up to and including `to`, newest first. */
export function entriesBetween(entries: readonly ChangelogEntry[], from: string, to: string): ChangelogEntry[] {
  return entries
    .filter((entry) => compareVersions(entry.version, from) > 0 && compareVersions(entry.version, to) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version));
}

/** Reads the changelog of the package in `packageRoot`, limited to `from` → `to`. */
export function readChangelog(packageRoot: string, from: string, to: string): Changelog | undefined {
  const file = findChangelog(packageRoot);
  if (!file) return undefined;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const entries = entriesBetween(parseChangelog(text), from, to);
  return entries.length > 0 ? { file: path.basename(file), entries } : undefined;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Changelog lines that mention one of the names as a whole word, newest first. */
export function relatedLines(changelog: Changelog | undefined, names: readonly string[], max = 3): RelatedLine[] {
  if (!changelog || names.length === 0) return [];
  const pattern = new RegExp(`(^|[^\\w$])(${names.map(escapeRegExp).join('|')})(?![\\w$])`);
  const found: RelatedLine[] = [];
  for (const entry of changelog.entries) {
    for (const raw of entry.text.split('\n')) {
      const line = raw.replace(/^\s*[-*+]\s+/, '').trim();
      if (line && pattern.test(line)) found.push({ version: entry.version, line });
      if (found.length >= max) return found;
    }
  }
  return found;
}

/**
 * The name a change group is about, to look for in the changelog:
 * `format` for `easydate().add().format()`, `DEFAULT_FORMAT` for a read,
 * nothing for the package itself (`tinyslug()`, `decimal.js()`).
 */
export function memberName(label: string, pkg: string): string | undefined {
  const bare = label.replace(/^new\s+\(?/, '');
  const rest = bare.startsWith(pkg) ? bare.slice(pkg.length) : bare;
  return /\.([A-Za-z_$][\w$]*)\)?(?:\(\))?$/.exec(rest)?.[1];
}
