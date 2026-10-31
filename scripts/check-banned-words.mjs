// Banned-wording guard. Case-insensitive substring match per line; a line
// containing `banned-words: allow <reason>` is exempt (counted and printed).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const ALLOW_MARK = 'banned-words: allow';
const SCAN_PATHS = ['src', 'README.md', 'CHANGELOG.md', 'schema'];
// Package-only additions. scripts/banned-words.txt stays a byte-identical copy of the app's list.
export const EXTRA_WORDS = ['agilelogin'];

export function loadWords(file = join(here, 'banned-words.txt')) {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l.length > 0);
}

/** The shared list plus this package's extra words; what the CLI scan uses. */
export function loadAllWords() {
  return [...loadWords(), ...EXTRA_WORDS];
}

/** Returns { hits: ['file:line:word'], allowed: number of exempted lines }. */
export function scanText(path, text, words) {
  const hits = [];
  let allowed = 0;
  text.split(/\r?\n/).forEach((line, i) => {
    const lower = line.toLowerCase();
    const matched = words.filter((w) => lower.includes(w));
    if (matched.length === 0) return;
    if (line.includes(ALLOW_MARK)) {
      allowed += 1;
      return;
    }
    for (const w of matched) hits.push(`${path}:${i + 1}:${w}`);
  });
  return { hits, allowed };
}

function collect(path, out) {
  if (!existsSync(path)) return;
  if (statSync(path).isDirectory()) {
    for (const name of readdirSync(path)) collect(join(path, name), out);
  } else {
    out.push(path);
  }
}

export function scanPaths(paths = SCAN_PATHS, base = root, words = loadAllWords()) {
  const files = [];
  for (const p of paths) collect(join(base, p), files);
  const hits = [];
  let allowed = 0;
  for (const f of files) {
    const rel = relative(base, f).split('\\').join('/');
    const r = scanText(rel, readFileSync(f, 'utf8'), words);
    hits.push(...r.hits);
    allowed += r.allowed;
  }
  return { hits, allowed, scanned: files.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { hits, allowed, scanned } = scanPaths();
  console.log(`banned-words: scanned ${scanned} file(s), ${allowed} exempted line(s)`);
  if (hits.length > 0) {
    console.error(hits.join('\n'));
    process.exit(1);
  }
}
