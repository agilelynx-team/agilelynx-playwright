export function loadWords(file?: string): string[];
export function scanText(path: string, text: string, words: string[]): { hits: string[]; allowed: number };
export function scanPaths(paths?: string[], base?: string, words?: string[]): { hits: string[]; allowed: number; scanned: number };
export const EXTRA_WORDS: string[];
export function loadAllWords(): string[];
