import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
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

describe('repo entry and path hygiene', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

  function collectMarkdown(dir: string, out: string[]): void {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        collectMarkdown(full, out);
      } else if (name.endsWith('.md')) {
        out.push(full);
      }
    }
  }

  it('keeps root AGENTS.md within 200 lines and 24000 bytes', () => {
    const agentsPath = join(repoRoot, 'AGENTS.md');
    expect(existsSync(agentsPath)).toBe(true);
    const content = readFileSync(agentsPath, 'utf8');
    const lines = content.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    expect(lines.length).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(content, 'utf8')).toBeLessThanOrEqual(24000);
  });

  it('keeps root CLAUDE.md as a regular @AGENTS.md pointer file', () => {
    const claudePath = join(repoRoot, 'CLAUDE.md');
    expect(existsSync(claudePath)).toBe(true);
    expect(lstatSync(claudePath).isSymbolicLink()).toBe(false);
    expect(readFileSync(claudePath, 'utf8')).toBe('@AGENTS.md\n');
  });

  it('has zero local-machine paths or external workspace references in repo docs', () => {
    const forbidden = [
      new RegExp('/Vol' + 'umes/'),
      new RegExp('/Us' + 'ers/'),
      new RegExp('agilelynx-' + 'workspace'),
      new RegExp('AGILELYNX-' + 'ROADMAP'),
      new RegExp('AGILELYNX-' + 'PLAYBOOK'),
      new RegExp('\\.\\./' + '\\.handoff'),
    ];
    const files = [
      join(repoRoot, 'AGENTS.md'),
      join(repoRoot, 'CLAUDE.md'),
      join(repoRoot, 'README.md'),
      join(repoRoot, 'CHANGELOG.md'),
    ];
    collectMarkdown(join(repoRoot, 'docs'), files);

    const hits: string[] = [];
    for (const file of files) {
      const rel = relative(repoRoot, file).split('\\').join('/');
      const text = readFileSync(file, 'utf8');
      text.split(/\r?\n/).forEach((line, idx) => {
        for (const re of forbidden) {
          if (re.test(line)) hits.push(`${rel}:${idx + 1}:${re.source}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });
});
