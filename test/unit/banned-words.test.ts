import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadAllWords,
  loadWords,
  scanBrandPaths,
  scanBrandText,
  scanText,
} from '../../scripts/check-banned-words.mjs';

const words = loadWords();

describe('banned-words guard', () => {
  it('loads the 15-word list', () => {
    expect(words).toHaveLength(15);
  });

  it('detects a planted word', () => {
    const { hits, allowed } = scanText('planted.txt', 'stealth mode', words);
    expect(hits).toEqual(['planted.txt:1:stealth']);
    expect(allowed).toBe(0);
  });

  it('matches case-insensitively', () => {
    expect(scanText('p.txt', 'Stealth Mode', words).hits).toHaveLength(1);
  });

  it('passes clean text, including end-to-end testing', () => {
    expect(scanText('c.txt', 'run end-to-end testing with Playwright', words).hits).toEqual([]);
  });

  it('honours the line-level exemption mark', () => {
    const r = scanText('p.txt', 'Stealth mode // banned-words: allow test data', words);
    expect(r.hits).toEqual([]);
    expect(r.allowed).toBe(1);
  });

  it('keeps banned-words.txt at 15 words and adds agilelogin through the guard\'s own list', () => {
    expect(words).not.toContain('agilelogin');
    const all = loadAllWords();
    expect(all).toContain('agilelogin');
    expect(scanText('p.md', 'see AgileLogin docs', all).hits).toEqual(['p.md:1:agilelogin']);
    expect(scanText('p.md', 'see Agilelynx docs', all).hits).toEqual([]);
  });
});

describe('brand-name guard (docs/ and README.md)', () => {
  function tree(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'brand-scan-'));
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    return dir;
  }

  it('detects each brand name, case-insensitively', () => {
    expect(scanBrandText('d.md', 'see AgileLogin')).toEqual(['d.md:1:agilelogin']);
    expect(scanBrandText('d.md', 'ok\nPolyChrome and BrowserInsight')).toEqual([
      'd.md:2:polychrome',
      'd.md:2:browserinsight',
    ]);
  });

  it('finds a hit in a nested docs/ file', () => {
    const dir = tree({ 'docs/specs/a.md': 'clean\nfrom polychrome\n', 'README.md': '# Agilelynx\n' });
    try {
      expect(scanBrandPaths(undefined, dir)).toEqual({ hits: ['docs/specs/a.md:2:polychrome'], scanned: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes a clean tree', () => {
    const dir = tree({ 'docs/plans/p.md': 'Agilelynx browser kernel M152\n', 'README.md': '# Agilelynx\n' });
    try {
      expect(scanBrandPaths(undefined, dir)).toEqual({ hits: [], scanned: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not honour the allow mark', () => {
    expect(scanBrandText('d.md', 'agilelogin <!-- banned-words: allow history -->')).toEqual([
      'd.md:1:agilelogin',
    ]);
  });
});
