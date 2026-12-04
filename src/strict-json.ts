/** For valid JSON, a string followed by a colon is an object member name. */
export function duplicateJsonKey(raw: string): string | undefined {
  const objects: (Set<string> | undefined)[] = [];
  for (const match of raw.matchAll(/"(?:[^"\\]|\\[\s\S])*"(\s*:)?|[{}\[\]]/g)) {
    const token = match[0];
    if (token === '{' || token === '[') objects.push(token === '{' ? new Set<string>() : undefined);
    else if (token === '}' || token === ']') objects.pop();
    else if (match[1]) {
      const key = JSON.parse(token.slice(0, -match[1].length)) as string;
      const keys = objects.at(-1)!;
      if (keys.has(key)) return key;
      keys.add(key);
    }
  }
  return undefined;
}

export function strictJson(raw: string): unknown {
  const parsed: unknown = JSON.parse(raw);
  if (duplicateJsonKey(raw) !== undefined) throw new Error('Duplicate JSON member');
  return parsed;
}
