#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { AppClient, type ProfileItem, type StorageState } from './client.js';
import { readDiscovery, resolveAppDataDir } from './discovery.js';
import { loadEnvSpec, type EnvSpec } from './env-spec.js';
import { AgilelynxError, hintFor } from './errors.js';
import { connectDefaultContext, startBodyFor, startProfileReady } from './session.js';
import { readLocalStorage, webOrigin, type LocalStorageItem } from './storage.js';
import type { BrowserContext } from '@playwright/test';

export interface CliIO {
  stdin: NodeJS.ReadableStream;
  stdout: { write(s: string): unknown };
  stderr: { write(s: string): unknown };
}

const USAGE = `用法：
  agilelynx baseline save --env <file> --profile <name> [--no-wait]
  agilelynx doctor [--env <file>]
`;

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

class UsageError extends Error {}

function printError(io: CliIO, e: unknown): void {
  if (e instanceof AgilelynxError) {
    io.stderr.write(`[agilelynx] ${e.code}：${e.message}\n  ${e.hint}\n`);
  } else {
    io.stderr.write(`[agilelynx] internal：${errMsg(e)}\n  ${hintFor('internal')}\n`);
  }
}

/** Wait for one line on `stdin`; Ctrl+C or a closed stream aborts. */
function waitForEnter(stdin: NodeJS.ReadableStream): Promise<void> {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: stdin });
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      process.removeListener('SIGINT', onSigint);
      rl.close();
      fn();
    };
    const onSigint = (): void =>
      finish(() => reject(new AgilelynxError('interrupted', '已中断', '重新运行 baseline save')));
    process.once('SIGINT', onSigint);
    rl.once('line', () => finish(resolve));
    rl.once('close', () =>
      finish(() =>
        reject(new AgilelynxError('stdin_closed', '标准输入已关闭，未收到回车', '交互终端里运行，或加 --no-wait 立即采集')),
      ),
    );
  });
}

/**
 * Origins whose localStorage goes into a baseline (ruling R27): those of open pages, those derived
 * from the cookies' domains (https, plus http when the cookie is not `secure`) and the Env Spec
 * `baseUrl`. Over CDP, `storageState()` only sees origins with an open page.
 */
function probeOrigins(ctx: BrowserContext, state: StorageState, baseUrl: string | undefined): Set<string> {
  const urls: string[] = ctx.pages().map((p) => p.url());
  for (const c of state.cookies as { domain?: unknown; secure?: unknown }[]) {
    if (typeof c.domain !== 'string' || c.domain === '') continue;
    const host = c.domain.replace(/^\./, '');
    urls.push(`https://${host}/`);
    if (c.secure !== true) urls.push(`http://${host}/`);
  }
  if (baseUrl) urls.push(baseUrl);
  const out = new Set<string>();
  for (const u of urls) {
    const o = webOrigin(u);
    if (o) out.add(o);
  }
  return out;
}

/** Merge probed localStorage into `state.origins`: entries already there win, missing keys are added. */
export function mergeOrigins(state: StorageState, probed: { origin: string; localStorage: LocalStorageItem[] }[]): void {
  for (const p of probed) {
    const have = state.origins.find((o) => o.origin === p.origin);
    if (!have) {
      state.origins.push({ origin: p.origin, localStorage: p.localStorage });
      continue;
    }
    const keys = new Set((have.localStorage as LocalStorageItem[]).map((i) => i.name));
    for (const item of p.localStorage) if (!keys.has(item.name)) have.localStorage.push(item);
  }
}

async function baselineSave(args: string[], io: CliIO): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        env: { type: 'string' },
        profile: { type: 'string' },
        'no-wait': { type: 'boolean', default: false },
      },
      allowPositionals: false,
    }));
  } catch (e) {
    throw new UsageError(errMsg(e));
  }
  if (!values.env || !values.profile) throw new UsageError('baseline save 需要 --env 与 --profile');

  const client = await AppClient.connect(resolveAppDataDir());
  const { spec } = await loadEnvSpec(values.env, process.cwd());
  const profile = (await client.profiles()).find((p) => p.name === values.profile);
  if (!profile) {
    throw new AgilelynxError('profile_not_found', `应用里没有名为「${values.profile}」的 Profile`, hintFor('profile_not_found'));
  }
  if (profile.kernelMajor !== spec.kernelMajor) {
    throw new AgilelynxError(
      'profile_kernel_mismatch',
      `Profile「${profile.name}」的浏览器内核是 M${profile.kernelMajor}，Env Spec 要求 M${spec.kernelMajor}`,
      hintFor('profile_kernel_mismatch'),
    );
  }

  const stop = async (): Promise<void> => {
    try {
      await client.stop(profile.id);
    } catch (e) {
      io.stderr.write(`[agilelynx] 停止 Profile「${profile.name}」失败：${errMsg(e)}\n`);
    }
  };

  // Same start as a worker session, including the cdpReady:false stop-and-retry.
  let started;
  try {
    started = await startProfileReady(client, profile, startBodyFor(spec, false), spec, stop, {
      warn: (m) => void io.stderr.write(`[agilelynx] ${m}\n`),
    });
  } catch (e) {
    if (e instanceof AgilelynxError && e.code === 'profile_busy') e.hint = '请先关闭该档案的手工窗口';
    throw e;
  }

  // From here on the profile is running: every exit goes through cleanup.
  let browser: { close(): Promise<void> } | undefined;
  const cleanup = async (): Promise<void> => {
    try {
      await browser?.close();
    } catch (e) {
      io.stderr.write(`[agilelynx] 断开 CDP 连接失败：${errMsg(e)}\n`);
    }
    await stop();
  };
  try {
    for (const w of started.warnings ?? []) io.stderr.write(`[agilelynx] ${w}\n`);
    const attached = await connectDefaultContext(started.cdpEndpoint, spec.kernelMajor);
    browser = attached.browser;
    if (!values['no-wait']) {
      io.stdout.write('在打开的窗口里把登录态准备好，然后按回车\n');
      await waitForEnter(io.stdin);
    }
    const state = (await attached.context.storageState()) as StorageState;
    const probed = await readLocalStorage(attached.context, probeOrigins(attached.context, state, spec.baseUrl));
    mergeOrigins(state, probed.origins);
    if (probed.failed.length > 0) {
      io.stderr.write(`[agilelynx] ${probed.failed.length} 个站点的 localStorage 未能读取，未计入基线\n`);
    }
    await client.putBaseline(profile.id, state);
    await cleanup();
    io.stdout.write(`已保存基线：${state.origins.length} 个站点，${state.cookies.length} 个 cookie\n`);
    return 0;
  } catch (e) {
    await cleanup();
    throw e;
  }
}

function fmtTime(sec: number | null | undefined): string {
  return typeof sec === 'number' ? new Date(sec * 1000).toISOString() : '无';
}

async function doctor(args: string[], io: CliIO): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({ args, options: { env: { type: 'string' } }, allowPositionals: false }));
  } catch (e) {
    throw new UsageError(errMsg(e));
  }

  let failed = false;
  const line = (ok: boolean, text: string, hint?: string): void => {
    if (!ok) failed = true;
    io.stdout.write(`${ok ? '✓' : '✗'} ${text}\n`);
    if (!ok && hint) io.stdout.write(`    ${hint}\n`);
  };
  const fail = (label: string, e: unknown): void =>
    e instanceof AgilelynxError ? line(false, `${label}：${e.message}`, e.hint) : line(false, `${label}：${errMsg(e)}`);
  const skip = (label: string, why: string): void => line(false, `${label}：跳过（${why}）`);

  // 1-2: discovery files, apiVersion
  const dir = resolveAppDataDir();
  let client: AppClient | undefined;
  let discovered = false;
  try {
    await readDiscovery(dir);
    discovered = true;
    line(true, '发现文件：api_port 与 api_token 可读');
  } catch (e) {
    fail('发现文件', e);
  }
  if (!discovered) {
    skip('apiVersion', '发现文件检查未通过');
  } else {
    try {
      client = await AppClient.connect(dir);
      const st = await client.status();
      line(true, `apiVersion：${st.apiVersion}（应用 ${st.version}）`);
    } catch (e) {
      fail('apiVersion', e);
    }
  }

  // 3: Env Spec (independent of the app)
  let spec: EnvSpec | undefined;
  if (values.env) {
    try {
      spec = (await loadEnvSpec(values.env, process.cwd())).spec;
      line(true, `Env Spec：${spec.name}（内核 M${spec.kernelMajor}，${spec.profiles.length} 个 Profile）`);
    } catch (e) {
      fail('Env Spec', e);
    }
  }

  // 4: Profiles exist with matching kernel major
  let profiles: ProfileItem[] | undefined;
  if (values.env) {
    if (!client) skip('Profile', '应用不可用');
    else if (!spec) skip('Profile', 'Env Spec 检查未通过');
    else {
      try {
        profiles = await client.profiles();
        const problems: string[] = [];
        for (const name of spec.profiles) {
          const p = profiles.find((x) => x.name === name);
          if (!p) problems.push(`没有名为「${name}」的 Profile`);
          else if (p.kernelMajor !== spec.kernelMajor) {
            problems.push(`Profile「${name}」是 M${p.kernelMajor}，需要 M${spec.kernelMajor}`);
          }
        }
        if (problems.length === 0) line(true, `Profile：${spec.profiles.length} 个都存在，内核大版本 M${spec.kernelMajor}`);
        else line(false, `Profile：${problems.join('；')}`, hintFor('profile_not_found'));
      } catch (e) {
        fail('Profile', e);
      }
    }
  }

  // Diagnostic only: the app decides a new start versus an existing-instance reconnect.
  if (!client) skip('档案启动资格', '应用不可用');
  else {
    try {
      const access = await client.profileAccess();
      const available = (access.state === 'anonymous' || access.state === 'authorized') && access.limit.kind !== 'unknown';
      const deviceZero = access.state === 'device_ineligible' && access.limit.kind === 'limited' && access.limit.value === 0;
      const limit = !available && !deviceZero ? '未知' : access.limit.kind === 'limited' ? String(access.limit.value)
        : access.limit.kind === 'unlimited' ? '不限' : '未知';
      const hint = access.state === 'device_ineligible' ? hintFor('device_ineligible')
        : access.state === 'policy_pending' ? '企业档案策略待确定：请等待应用策略更新，不将未知视为不限'
        : hintFor('entitlement_unavailable');
      line(available, `档案启动资格：${access.state}，已用 ${access.used}，预留 ${access.reserved}，上限 ${limit}，可创建 ${available ? (access.canCreate ? '是' : '否') : deviceZero ? '否' : '未知'}`,
        available ? undefined : hint);
      if (available && spec && profiles) {
        for (const name of spec.profiles) {
          const profile = profiles.find((p) => p.name === name);
          if (!profile) continue; // Already reported by the Profile check.
          const item = access.profiles.find((p) => p.id === profile.id);
          if (!item) {
            line(false, `新启动资格：${name} 缺少档案资格`, hintFor('entitlement_unavailable'));
            continue;
          }
          const ok = item.canStart && item.reason === null;
          line(ok, `新启动资格：${name} ${ok ? '可新启动' : (item.reason ?? '不可新启动')}${item.occupied ? '（已有占位，重连由应用判断）' : ''}`,
            ok ? undefined : hintFor(item.reason ?? 'entitlement_unavailable'));
        }
      }
    } catch (e) {
      fail('档案启动资格', e);
    }
  }

  // 5: kernels installed
  if (!client) skip('内核', '应用不可用');
  else {
    try {
      const kernels = await client.kernels();
      const majors = kernels.map((k) => `M${k.major}`).join('、');
      if (spec) {
        if (kernels.some((k) => k.major === spec.kernelMajor)) line(true, `内核：M${spec.kernelMajor} 已安装（已装 ${majors}）`);
        else line(false, `内核：未安装 M${spec.kernelMajor}（已装 ${majors || '无'}）`, hintFor('kernel_missing', undefined, { kernelMajor: spec.kernelMajor }));
      } else if (kernels.length > 0) line(true, `内核：已安装 ${majors}`);
      else line(false, '内核：尚未安装任何浏览器内核', hintFor('kernel_missing'));
    } catch (e) {
      fail('内核', e);
    }
  }

  // 6: license
  if (!client) skip('授权票', '应用不可用');
  else {
    try {
      const l = await client.license();
      const text = `授权票：mode=${l.mode}，到期 ${fmtTime(l.ticketExp)}，renewAfter ${fmtTime(l.renewAfter)}`;
      if (l.needsRegistration) line(false, text, hintFor('ticket_unavailable', 'registration_required'));
      else line(true, text);
    } catch (e) {
      fail('授权票', e);
    }
  }

  return failed ? 1 : 0;
}

export async function main(argv: string[], io: CliIO): Promise<number> {
  try {
    const [cmd, ...rest] = argv;
    if (cmd === 'doctor') return await doctor(rest, io);
    if (cmd === 'baseline' && rest[0] === 'save') return await baselineSave(rest.slice(1), io);
    throw new UsageError(cmd ? `未知命令：${argv.join(' ')}` : '缺少命令');
  } catch (e) {
    if (e instanceof UsageError) {
      io.stderr.write(`[agilelynx] ${e.message}\n${USAGE}`);
      return 2;
    }
    printError(io, e);
    return 1;
  }
}

function isMain(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return pathToFileURL(realpathSync(arg)).href === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  const code = await main(process.argv.slice(2), { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
  process.exitCode = code;
  // Let buffered output drain, but never hang on a stray handle.
  setTimeout(() => process.exit(code), 2000).unref();
}
