import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { NewRun, RunPatch } from './client.js';
import { isUuid } from './env-spec.js';
import { AgilelynxError, errorFromBody, hintFor } from './errors.js';
import { readPinnedDiscovery, type Discovery } from './discovery.js';
import { strictJson } from './strict-json.js';
import type { AccountContext } from './scoped-client.js';

export const CHECKPOINT_VERSION = 'checkpoint-run-v1';
export const CHECKPOINT_ENV = 'AGILELYNX_CHECKPOINT_RUN';
export const CHECKPOINT_WAIT_MS = 60_000;
const END_RESERVE_MS = 2_000;
const DESKTOP_HEADER = 'x-agilelynx-checkpoint-interaction';
const DESKTOP_VERSION = 'desktop-v1';
const MAX_BODY = 2 * 1024 * 1024;
const CAPABILITY_PATH = '/run-checkpoint-protection';
export const checkpointForClient = Symbol('checkpoint runner pinned transport');

export type CheckpointStart = { kind: 'current' } | { kind: 'named'; name: string } |
  { kind: 'generation'; generationId: string };
type Protected = { kind: 'protected'; desktop: boolean; starts: Map<string, CheckpointStart> };
type Ordinary = { kind: 'ordinary'; desktop: boolean; after: 'protection' | 'namedStart' };
export type CheckpointChoice = Protected | Ordinary | { kind: 'cancelled' | 'dismissed' };
export type CheckpointTarget = { profileId: string; start: CheckpointStart };
type ProfileView = { profileId: string; source: CheckpointStart['kind']; generationId?: string; automaticUntil?: number };
export interface CheckpointReady { runId: string; decision: 'protected' | 'ordinaryConfirmed'; profiles: ProfileView[] }
export interface CheckpointBinding {
  decision: 'protected' | 'ordinaryConfirmed';
  discoveryStamp: string;
  profileIds: string[];
}
type Reply = { status: number; body?: unknown; headers: Headers };
type Observe = (reply: Reply) => void;
export type CheckpointRequest = (method: string, path: string, body: unknown, desktop: boolean, deadline: number,
  observe?: Observe) => Promise<Reply>;

type Dict = Record<string, unknown>;
const dictionary = (value: unknown): value is Dict => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value: Dict, keys: string[]): boolean => Object.keys(value).every((key) => keys.includes(key));
const errorCode = (value: unknown): string | undefined => dictionary(value) && dictionary(value.error) &&
  typeof value.error.code === 'string' && /^checkpoint_[a-z_]+$|^local_scope_changed$|^invalid_request$|^unauthorized$/.test(value.error.code)
  ? value.error.code : undefined;

export function checkpointError(code: string, message = '本次运行未取得可用的存档保护决定'): AgilelynxError {
  return new AgilelynxError(code, message, hintFor(code));
}

function decodeStart(value: unknown): CheckpointStart | undefined {
  if (!dictionary(value)) return undefined;
  if (value.kind === 'current' && only(value, ['kind'])) return { kind: 'current' };
  if (value.kind === 'generation' && only(value, ['kind', 'generationId']) && isUuid(value.generationId))
    return { kind: 'generation', generationId: value.generationId };
  if (value.kind === 'named' && only(value, ['kind', 'name']) && typeof value.name === 'string') {
    const name = value.name.trim();
    if (name && [...name].length <= 80 && !/\p{Cc}/u.test(name)) return { kind: 'named', name };
  }
  return undefined;
}

export function readCheckpointChoice(text: string | undefined): CheckpointChoice | undefined {
  if (text === undefined) return undefined;
  let choice: unknown;
  try { if (Buffer.byteLength(text) <= 32_768) choice = strictJson(text); } catch { /* fixed local error */ }
  if (!dictionary(choice) || (choice.interaction !== undefined && choice.interaction !== 'desktop'))
    throw checkpointError('checkpoint_run_authorization', '存档保护选择无效');
  const desktop = choice.interaction === 'desktop';
  if ((choice.kind === 'cancelled' || choice.kind === 'dismissed') && only(choice, ['kind'])) return { kind: choice.kind };
  if (choice.kind === 'ordinary' && only(choice, ['kind', 'confirmation', 'after', 'interaction']) &&
      (desktop ? choice.confirmation === undefined : choice.confirmation === 'continueWithoutProtection') &&
      (choice.after === 'protection' || choice.after === 'namedStart')) return { kind: 'ordinary', desktop, after: choice.after };
  if (choice.kind === 'protected' && only(choice, ['kind', 'authorization', 'interaction', 'starts']) &&
      (desktop ? choice.authorization === undefined : choice.authorization === 'fullProfile') &&
      (choice.starts === undefined || Array.isArray(choice.starts))) {
    const starts = new Map<string, CheckpointStart>();
    for (const item of choice.starts ?? []) {
      if (!dictionary(item) || !only(item, ['profile', 'start']) || typeof item.profile !== 'string' ||
          !item.profile.trim() || starts.has(item.profile)) throw checkpointError('checkpoint_run_profiles');
      const start = decodeStart(item.start);
      if (!start) throw checkpointError('checkpoint_run_profiles');
      starts.set(item.profile, start);
    }
    return { kind: 'protected', desktop, starts };
  }
  throw checkpointError('checkpoint_run_authorization', '存档保护选择无效');
}

export function validateCheckpointBinding(value: unknown): value is CheckpointBinding {
  return dictionary(value) && only(value, ['decision', 'discoveryStamp', 'profileIds']) &&
    (value.decision === 'protected' || value.decision === 'ordinaryConfirmed') &&
    typeof value.discoveryStamp === 'string' && value.discoveryStamp.length > 0 && Array.isArray(value.profileIds) &&
    value.profileIds.every(isUuid) && (value.decision !== 'protected' || value.profileIds.length > 0);
}

function readView(reply: Reply, runId: string | undefined, decision: CheckpointReady['decision'],
  targets: CheckpointTarget[], generations: Map<string, string>): CheckpointReady & { status: 'preparing' | 'ready' } {
  const v = reply.body;
  if (reply.status !== 200 && reply.status !== 202) throw checkpointError(errorCode(v) ?? 'checkpoint_unavailable');
  if (!dictionary(v) || !isUuid(v.runId) || (runId !== undefined && v.runId !== runId) || v.decision !== decision)
    throw checkpointError('checkpoint_run_conflict');
  if (v.status === 'rejected' || v.status === 'finished') throw checkpointError(errorCode(v) ?? 'checkpoint_run_required');
  if ((reply.status === 202 ? v.status !== 'preparing' : v.status !== 'ready') || v.error !== undefined || v.terminal !== undefined ||
      !Array.isArray(v.profiles) || v.profiles.length !== targets.length) throw checkpointError('checkpoint_run_conflict');
  const items = new Map<string, ProfileView>();
  for (const item of v.profiles) {
    const target = dictionary(item) && targets.find((t) => t.profileId === item.profileId);
    if (!target || !dictionary(item) || items.has(target.profileId) || item.source !== target.start.kind)
      throw checkpointError('checkpoint_run_profiles');
    const generation = item.generationId;
    const pinned = generations.get(target.profileId);
    if ((v.status === 'ready' || item.source !== 'current' || generation !== undefined) && !isUuid(generation) ||
        (pinned !== undefined && pinned !== generation) || (target.start.kind === 'generation' && target.start.generationId !== generation))
      throw checkpointError('checkpoint_generation_changed');
    if (item.automaticUntil !== undefined && !(typeof item.automaticUntil === 'number' && Number.isSafeInteger(item.automaticUntil) && item.automaticUntil > 0) ||
        (item.source === 'current' && v.status === 'ready' && item.automaticUntil === undefined))
      throw checkpointError('checkpoint_run_conflict');
    if (isUuid(generation)) generations.set(target.profileId, generation);
    items.set(target.profileId, { profileId: target.profileId, source: target.start.kind,
      ...(isUuid(generation) && { generationId: generation }),
      ...(typeof item.automaticUntil === 'number' && { automaticUntil: item.automaticUntil }) });
  }
  return { runId: v.runId, decision, profiles: [...items.values()], status: v.status as 'ready' | 'preparing' };
}

export async function prepareCheckpointRun({ request, choice, profiles, run, deadline, accepted, signal }: {
  request?: CheckpointRequest; choice: CheckpointChoice; profiles: CheckpointTarget[] | (() => Promise<CheckpointTarget[]>);
  run: NewRun; deadline: number;
  accepted?: (runId: string) => void; signal?: AbortSignal;
}): Promise<CheckpointReady | undefined> {
  if (choice.kind !== 'protected' && choice.kind !== 'ordinary') throw checkpointError(`checkpoint_run_${choice.kind}`);
  const check = () => {
    if (signal?.aborted) throw checkpointError('checkpoint_run_cancelled');
    if (performance.now() >= deadline) throw checkpointError('app_timeout');
  };
  check();
  const capability = await request?.('GET', CAPABILITY_PATH, undefined, false, deadline);
  check();
  const version = dictionary(capability?.body) && only(capability.body, ['version']) && capability.body.version;
  if (capability?.status !== 200 || version !== CHECKPOINT_VERSION) {
    const unavailable = !capability || capability.status === 404 || capability.status === 200;
    if (unavailable && choice.kind === 'ordinary' && !choice.desktop) return undefined;
    throw checkpointError(errorCode(capability?.body) ?? 'checkpoint_unavailable');
  }
  if (choice.desktop && capability.headers.get(DESKTOP_HEADER) !== DESKTOP_VERSION)
    throw checkpointError('checkpoint_run_desktop_unavailable');
  const targets = typeof profiles === 'function' ? await profiles() : profiles;
  check();
  const requestId = randomUUID();
  const input = { version: CHECKPOINT_VERSION, requestId, run, ...(choice.kind === 'protected'
    ? { kind: choice.kind, authorization: 'fullProfile', profiles: targets }
    : { kind: choice.kind, confirmation: 'continueWithoutProtection', after: choice.after }) };
  let reply: Reply;
  const decision = choice.kind === 'protected' ? 'protected' : 'ordinaryConfirmed';
  let runId: string | undefined;
  const remember: Observe = (response) => {
    if (!runId && (response.status === 200 || response.status === 202) && dictionary(response.body) &&
        isUuid(response.body.runId) && response.body.decision === decision) {
      runId = response.body.runId;
      accepted?.(runId);
    }
  };
  const replayReserve = Math.min(4_000, (deadline - performance.now()) / 4);
  try {
    reply = await request!('POST', CAPABILITY_PATH, input, choice.desktop, deadline - replayReserve, remember);
  } catch (error) {
    if (!(error instanceof TypeError) && !(error instanceof AgilelynxError && error.code === 'app_timeout')) throw error;
    check();
    reply = runId ? await request!('GET', `/runs/${runId}/checkpoint-protection`, undefined, false, deadline)
      : await request!('POST', CAPABILITY_PATH, input, choice.desktop, deadline, remember);
  }
  const generations = new Map<string, string>();
  for (;;) {
    remember(reply);
    check();
    const view = readView(reply, runId, decision, targets, generations);
    if (view.status === 'ready') return view;
    await delay(Math.min(100, Math.max(0, deadline - performance.now())), undefined, { signal });
    check();
    reply = await request!('GET', `/runs/${view.runId}/checkpoint-protection`, undefined, false, deadline);
  }
}

export class CheckpointTransport {
  readonly #dir: string;
  readonly #initial: Discovery;
  readonly #context?: AccountContext;

  private constructor(dir: string, initial: Discovery, context?: AccountContext) {
    this.#dir = dir;
    this.#initial = initial;
    this.#context = context;
  }

  static async open(dir: string, locator: { port: number; token: string }, context: AccountContext | undefined,
    deadline: number, expectedStamp?: string): Promise<CheckpointTransport> {
    const signal = CheckpointTransport.signal(deadline);
    const original = await readPinnedDiscovery(dir, signal).catch(() => {
      throw checkpointError(signal.aborted ? 'app_timeout' : 'local_scope_changed');
    });
    if (locator.port !== original.port || locator.token !== original.token ||
        (expectedStamp !== undefined && original.stamp !== expectedStamp)) throw checkpointError('local_scope_changed');
    return new CheckpointTransport(dir, original, context);
  }

  get discoveryStamp(): string { return this.#initial.stamp; }
  #prefix(): string { return this.#context ? `/workspaces/${this.#context.personalWorkspaceId}` : ''; }

  static signal(deadline: number): AbortSignal {
    const remaining = Math.floor(deadline - performance.now());
    if (!Number.isFinite(remaining) || remaining <= 0) throw checkpointError('app_timeout');
    return AbortSignal.timeout(remaining);
  }

  async #checkDiscovery(signal: AbortSignal): Promise<void> {
    let current: Discovery;
    try { current = await readPinnedDiscovery(this.#dir, signal); } catch {
      if (signal.aborted) throw checkpointError('app_timeout');
      throw checkpointError('local_scope_changed');
    }
    if (current.stamp !== this.#initial.stamp || current.port !== this.#initial.port || current.token !== this.#initial.token)
      throw checkpointError('local_scope_changed');
  }

  async #check(signal: AbortSignal): Promise<void> {
    await this.#checkDiscovery(signal);
    const context = this.#context;
    if (context) {
      const proof = await this.#fetch('GET', '/context', undefined, false, signal, false);
      const body = proof.body;
      if (proof.status !== 200 || !dictionary(body) || body.accountId !== context.accountId ||
          body.accountContextId !== context.accountContextId || body.personalWorkspaceId !== context.personalWorkspaceId)
        throw checkpointError('local_scope_changed');
      await this.#checkDiscovery(signal);
    }
  }

  async #fetch(method: string, path: string, body: unknown, desktop: boolean, signal: AbortSignal,
    scoped = true, authenticate = true): Promise<Reply> {
    const headers = new Headers();
    if (authenticate) headers.set('authorization', `Bearer ${this.#initial.token}`);
    if (scoped && this.#context) headers.set('x-agilelynx-context', this.#context.accountContextId);
    if (desktop) headers.set(DESKTOP_HEADER, DESKTOP_VERSION);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) {
      if (Buffer.byteLength(payload) > MAX_BODY) throw checkpointError('invalid_request');
      headers.set('content-type', 'application/json');
    }
    const response = await fetch(`http://127.0.0.1:${this.#initial.port}/api/v1${path}`,
      { method, headers, body: payload, redirect: 'error', signal });
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_BODY) throw checkpointError('invalid_request');
    let value: unknown;
    if (text) {
      try { value = strictJson(text); } catch {
        if (method !== 'GET' || !path.endsWith(CAPABILITY_PATH))
          throw checkpointError('invalid_request');
      }
    }
    return { status: response.status, body: value, headers: response.headers };
  }

  readonly request = async (method: string, path: string, body: unknown, desktop: boolean, deadline: number,
    { cancel, authenticate = true, observe }: { cancel?: AbortSignal; authenticate?: boolean; observe?: Observe } = {}): Promise<Reply> => {
    const budget = CheckpointTransport.signal(deadline);
    const signal = cancel ? AbortSignal.any([budget, cancel]) : budget;
    try {
      await this.#check(signal);
      const payload: unknown = typeof body === 'function' ? body() : body;
      const reply = await this.#fetch(method, `${this.#prefix()}${path}`, payload, desktop, signal, true, authenticate);
      // Preserve a received run ID for cleanup while withholding readiness until the postflight proof succeeds.
      observe?.(reply);
      await this.#check(signal);
      if (performance.now() >= deadline) throw checkpointError('app_timeout');
      return reply;
    } catch (error) {
      if (cancel?.aborted) throw checkpointError('checkpoint_run_cancelled');
      if (signal.aborted) throw checkpointError('app_timeout');
      throw error;
    }
  };

  async patch(runId: string, body: RunPatch, outerDeadline: number): Promise<void> {
    const deadline = Math.min(outerDeadline, performance.now() + END_RESERVE_MS);
    const reply = await this.request('PATCH', `/runs/${runId}`, body, false, deadline);
    if (reply.status !== 204) throw checkpointError(errorCode(reply.body) ?? 'checkpoint_run_required');
  }

  async profileRequest<T>(method: string, path: string, body: unknown, deadline: number, cancel?: AbortSignal): Promise<T> {
    const route = `${this.#prefix()}/profiles`;
    if (path !== route && !path.startsWith(`${route}/`) && !path.startsWith(`${route}?`)) throw checkpointError('checkpoint_run_required');
    const reply = await this.request(method, path.slice(this.#prefix().length), body, false, deadline, { cancel }).catch((error: unknown) => {
      if (error instanceof TypeError) throw checkpointError('app_timeout');
      throw error;
    });
    if (reply.status >= 200 && reply.status < 300) return reply.body as T;
    if (reply.status === 401) throw checkpointError('unauthorized');
    throw errorFromBody(reply.body, reply.status);
  }
}
