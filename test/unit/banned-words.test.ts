import { describe, expect, it } from 'vitest';
import { loadWords, scanText } from '../../scripts/check-banned-words.mjs';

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
});
