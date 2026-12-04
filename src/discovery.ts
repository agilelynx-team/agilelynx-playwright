import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AgilelynxError, hintFor } from './errors.js';

const APP_ID = 'dev.agilelynx.desktop';

let platformOverride: NodeJS.Platform | undefined;

/**
 * Test seam for this package's own tests only (a platform without a default app data directory
 * cannot be had otherwise on a macOS or Windows dev machine). Not exported from the package entry
 * points, so `@agilelynx/playwright` users cannot reach it; `undefined` restores the real platform.
 */
export function setPlatformForTesting(p: NodeJS.Platform | undefined): void {
  platformOverride = p;
}

/** App data directory: option > env AGILELYNX_APP_DATA_DIR > per-platform default. */
export function resolveAppDataDir(opt?: string): string {
  if (opt) return opt;
  const env = process.env['AGILELYNX_APP_DATA_DIR'];
  if (env) return env;
  const platform = platformOverride ?? process.platform;
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', APP_ID);
  if (platform === 'win32') {
    const appdata = process.env['APPDATA'];
    if (appdata) return join(appdata, APP_ID);
  }
  throw new AgilelynxError(
    'unsupported_platform',
    `当前平台（${platform}）没有默认的应用数据目录`,
    hintFor('unsupported_platform'),
  );
}

const notRunning = (why: string): AgilelynxError =>
  new AgilelynxError('app_not_running', `未找到运行中的 Agilelynx 应用（${why}）`, hintFor('app_not_running'));

/** Read api_port / api_token; any missing or invalid file -> app_not_running. */
export async function readDiscovery(dir: string, signal?: AbortSignal): Promise<{ port: number; token: string }> {
  let portText: string;
  let token: string;
  try {
    portText = (await readFile(join(dir, 'api_port'), { encoding: 'utf8', signal })).trim();
    token = (await readFile(join(dir, 'api_token'), { encoding: 'utf8', signal })).trim();
  } catch {
    throw notRunning('发现文件不存在');
  }
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) throw notRunning('api_port 无效');
  if (token.length === 0) throw notRunning('api_token 为空');
  return { port, token };
}

export interface Discovery { port: number; token: string; stamp: string }

async function readDiscoveryWithStamp(dir: string, signal: AbortSignal): Promise<Discovery> {
  async function stamp(): Promise<string> {
    const stats = await Promise.all(['api_port', 'api_token'].map((name) => stat(join(dir, name), { bigint: true })));
    return stats.map((s) => `${s.dev}:${s.ino}:${s.birthtimeNs}:${s.ctimeNs}:${s.mtimeNs}:${s.size}`).join('/');
  }
  const before = await stamp();
  const locator = await readDiscovery(dir, signal);
  if (before !== await stamp()) throw new Error('App discovery changed');
  signal.throwIfAborted();
  return { ...locator, stamp: before };
}

export async function readPinnedDiscovery(dir: string, signal: AbortSignal): Promise<Discovery> {
  signal.throwIfAborted();
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([readDiscoveryWithStamp(dir, signal), new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}
