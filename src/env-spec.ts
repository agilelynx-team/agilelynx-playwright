import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AgilelynxError } from './errors.js';

export interface EnvSpec {
  version: 1;
  name: string;
  kernelMajor: number;
  profiles: string[];
  timezoneId?: string;
  locale?: string;
  viewport?: { width: number; height: number };
  colorScheme?: 'light' | 'dark';
  reducedMotion?: 'reduce' | 'no-preference';
  geolocation?: { latitude: number; longitude: number; accuracy?: number };
  baseUrl?: string;
  permissions?: string[];
  offline?: boolean;
  extraHttpHeaders?: Record<string, string>;
}

export interface EnvSpecV2 extends Omit<EnvSpec, 'version' | 'profiles'> {
  version: 2;
  workspaceId: string;
  groupId: string;
  profiles: { id: string }[];
}

export type ScenarioSpec = EnvSpec | EnvSpecV2;
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export type EnvSpecErrorKind = 'json' | 'rejected' | 'unknown' | 'missing' | 'type' | 'version' | 'range' | 'read';

/** Known keys; must equal the schema's `properties` (checked by tests). */
export const ENV_SPEC_KEYS: readonly string[] = [
  '$schema', 'version', 'name', 'kernelMajor', 'profiles', 'timezoneId', 'locale', 'viewport',
  'colorScheme', 'reducedMotion', 'geolocation', 'baseUrl', 'permissions', 'offline',
  'extraHttpHeaders',
];
export const VIEWPORT_KEYS: readonly string[] = ['width', 'height'];
export const GEOLOCATION_KEYS: readonly string[] = ['latitude', 'longitude', 'accuracy'];

/** Explicitly rejected keys and their pointers; any other unknown key is just "unknown". */
export const REJECTED: Readonly<Record<string, string>> = {
  userAgent: 'UA 由钉住的内核大版本决定',
  executablePath: '按 kernelMajor 选内核',
  channel: '按 kernelMajor 选内核',
  storageState: 'Profile 即应用里的档案；要回到干净状态请用基线与 freshStorage',
  proxy: '代理在 Profile 上设置',
  httpCredentials: '凭据不写进 Env Spec 文件',
};

type Obj = Record<string, unknown>;

function fail(kind: EnvSpecErrorKind, message: string, key?: string): never {
  const hint = key
    ? `检查 Env Spec 文件中的键 "${key}"，参考 schema/env-spec.schema.json`
    : '检查 Env Spec 文件内容，参考 schema/env-spec.schema.json';
  throw new AgilelynxError('env_spec_invalid', message, hint, {
    details: key === undefined ? { kind } : { key, kind },
  });
}
const typeErr = (key: string, want: string): never => fail('type', `"${key}" 应为${want}`, key);
const rangeErr = (key: string, why: string): never => fail('range', `"${key}" ${why}`, key);

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: Obj, k: string): boolean => Object.hasOwn(o, k) && o[k] !== undefined;
const nameOk = (s: string): boolean => {
  const n = [...s].length; // Unicode scalar values
  return n >= 1 && n <= 64;
};
const validTz = (s: string): boolean => /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(s);
const validLocale = (l: string): boolean => /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l);
/** Rust `as_u64`: a non-negative integer. */
const isU64 = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

function strOf(o: Obj, k: string): string | undefined {
  if (!has(o, k)) return undefined;
  const v = o[k];
  if (typeof v !== 'string') return typeErr(k, '字符串');
  return v;
}

function noExtraKeys(o: Obj, parent: string, allowed: readonly string[]): void {
  const k = Object.keys(o).sort().find((x) => !allowed.includes(x));
  if (k !== undefined) fail('unknown', `未知键 "${k}"`, parent);
}

function dim(o: Obj, k: string, parent: string): void {
  const n = o[k];
  if (!isU64(n)) typeErr(parent, '{width,height} 正整数');
  if ((n as number) < 1 || (n as number) > 10000) rangeErr(parent, '宽高须在 1–10000');
}

function numIn(o: Obj, k: string, lo: number, hi: number): void {
  const n = o[k];
  if (typeof n !== 'number' || !Number.isFinite(n)) typeErr('geolocation', '{latitude,longitude} 数字');
  if ((n as number) < lo || (n as number) > hi) rangeErr('geolocation', `${k} 须在 ${lo}..${hi}`);
}

/**
 * Validate an Env Spec. `input` is a parsed value, or a JSON text (string).
 * Mirrors the app's validator: same rules, kinds, keys and message texts.
 */
export function validateEnvSpec(input: unknown): EnvSpec {
  let root = input;
  if (typeof input === 'string') {
    try {
      root = JSON.parse(input);
    } catch (e) {
      return fail('json', `不是合法 JSON：${(e as Error).message}`);
    }
  }
  if (!isObj(root)) return fail('type', '顶层应为对象');
  const o = root;

  // Key checks come first so the error can point at the key.
  for (const k of Object.keys(o).sort()) {
    if (Object.hasOwn(REJECTED, k)) fail('rejected', `"${k}" 不被接受：${REJECTED[k]}`, k);
    if (!ENV_SPEC_KEYS.includes(k)) fail('unknown', `未知键 "${k}"`, k);
  }
  for (const k of ['version', 'name', 'kernelMajor', 'profiles']) {
    if (!has(o, k)) fail('missing', `缺少必填键 "${k}"`, k);
  }
  if (o.version !== 1) fail('version', 'version 必须为 1', 'version');
  const name = strOf(o, 'name');
  if (name === undefined) typeErr('name', '字符串');
  if (!nameOk(name as string)) rangeErr('name', '须为 1–64 个字符');

  // Non-integer (string, float) = type; integer outside 1..=u32::MAX = range.
  const km = o.kernelMajor;
  if (typeof km !== 'number' || !Number.isInteger(km)) typeErr('kernelMajor', '整数');
  if ((km as number) < 1 || (km as number) > 0xffffffff) rangeErr('kernelMajor', '须为正整数');

  if (!Array.isArray(o.profiles)) typeErr('profiles', '字符串数组');
  const profiles = o.profiles as unknown[];
  if (profiles.length === 0) rangeErr('profiles', '至少一项');
  const seen = new Set<string>();
  for (const p of profiles) {
    if (typeof p !== 'string') typeErr('profiles', '字符串数组');
    const s = p as string;
    if (!nameOk(s)) rangeErr('profiles', '每项须为 1–64 个字符');
    if (seen.has(s)) rangeErr('profiles', `重复的 Profile "${s}"`);
    seen.add(s);
  }
  strOf(o, '$schema');
  const tz = strOf(o, 'timezoneId');
  if (tz !== undefined && !validTz(tz)) rangeErr('timezoneId', '格式无效');
  const loc = strOf(o, 'locale');
  if (loc !== undefined && !validLocale(loc)) rangeErr('locale', '格式无效');

  if (has(o, 'viewport')) {
    const vo = o.viewport;
    if (!isObj(vo)) return typeErr('viewport', '{width,height} 对象');
    noExtraKeys(vo, 'viewport', VIEWPORT_KEYS);
    dim(vo, 'width', 'viewport');
    dim(vo, 'height', 'viewport');
  }
  if (has(o, 'colorScheme') && o.colorScheme !== 'light' && o.colorScheme !== 'dark') {
    typeErr('colorScheme', 'light 或 dark');
  }
  if (has(o, 'reducedMotion') && o.reducedMotion !== 'reduce' && o.reducedMotion !== 'no-preference') {
    typeErr('reducedMotion', 'reduce 或 no-preference');
  }
  if (has(o, 'geolocation')) {
    const go = o.geolocation;
    if (!isObj(go)) return typeErr('geolocation', '{latitude,longitude} 对象');
    noExtraKeys(go, 'geolocation', GEOLOCATION_KEYS);
    numIn(go, 'latitude', -90, 90);
    numIn(go, 'longitude', -180, 180);
    if (has(go, 'accuracy')) {
      const a = go.accuracy;
      if (typeof a !== 'number' || !Number.isFinite(a)) typeErr('geolocation', 'accuracy 数字');
      if ((a as number) < 0) rangeErr('geolocation', 'accuracy 须 >= 0');
    }
  }
  const base = strOf(o, 'baseUrl');
  if (base !== undefined && !(base.startsWith('http://') || base.startsWith('https://'))) {
    rangeErr('baseUrl', '须以 http:// 或 https:// 开头');
  }
  if (has(o, 'permissions')) {
    const p = o.permissions;
    if (!Array.isArray(p) || !p.every((x) => typeof x === 'string')) typeErr('permissions', '字符串数组');
  }
  if (has(o, 'offline') && typeof o.offline !== 'boolean') typeErr('offline', '布尔值');
  if (has(o, 'extraHttpHeaders')) {
    const h = o.extraHttpHeaders;
    if (!isObj(h) || !Object.values(h).every((x) => typeof x === 'string')) {
      typeErr('extraHttpHeaders', '字符串到字符串的对象');
    }
  }
  return o as unknown as EnvSpec;
}

/** JSON.parse discards duplicate keys. For valid JSON, a string followed by a colon is an object key. */
function rejectDuplicateKeys(text: string): void {
  const containers: (Set<string> | null)[] = [];
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/g)) {
    const token = match[0];
    if (token === '{') containers.push(new Set());
    else if (token === '[') containers.push(null);
    else if (token === '}' || token === ']') containers.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      const keys = containers.at(-1)!;
      if (keys.has(key)) fail('json', `重复的 Env Spec 键 "${key}"`, key);
      keys.add(key);
    }
  }
}

function validateTeamSpec(root: Obj, text: string): EnvSpecV2 {
  rejectDuplicateKeys(text);
  const { workspaceId, groupId, profiles, ...shared } = root;
  if (!isUuid(workspaceId)) rangeErr('workspaceId', '须为标准小写 UUID');
  if (!isUuid(groupId)) rangeErr('groupId', '须为标准小写 UUID');
  if (!Array.isArray(profiles)) return typeErr('profiles', 'Profile UUID 对象数组');
  const ids = profiles.map((reference: unknown) => {
    if (!isObj(reference)) return typeErr('profiles', '{id} 对象');
    noExtraKeys(reference, 'profiles', ['id']);
    if (!isUuid(reference.id)) return rangeErr('profiles', '每项须包含标准小写 UUID');
    return reference.id;
  });
  validateEnvSpec({ ...shared, version: 1, profiles: ids });
  return root as unknown as EnvSpecV2;
}

export async function loadEnvSpec(
  path: string,
  baseDir: string,
): Promise<{ spec: ScenarioSpec; absPath: string; text: string }> {
  const absPath = resolve(baseDir, path);
  let text: string;
  try {
    text = await readFile(absPath, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return fail('missing', `找不到 Env Spec 文件：${absPath}`);
    }
    if (code === 'EISDIR') {
      // The demo kept an Env Spec as a directory; it is one JSON file now.
      throw new AgilelynxError('env_spec_invalid', `Env Spec 路径是目录，不是文件：${absPath}`,
        'Env Spec 现在是单个 JSON 文件：把 envSpec 指向 .json 文件（参考 schema/env-spec.schema.json）', {
          details: { kind: 'read' },
        });
    }
    throw new AgilelynxError('env_spec_invalid', `无法读取 Env Spec 文件：${absPath}（${code ?? (e instanceof Error ? e.message : String(e))}）`,
      '检查该文件的读取权限', { details: { kind: 'read' } });
  }
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (e) {
    return fail('json', `不是合法 JSON：${(e as Error).message}`);
  }
  const spec = isObj(root) && root.version === 2 ? validateTeamSpec(root, text) : validateEnvSpec(root);
  return { spec, absPath, text };
}
