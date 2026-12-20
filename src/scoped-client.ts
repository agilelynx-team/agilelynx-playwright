import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { NewRun, ProfileItem, RunPatch, Signal, StartBody, StartResult, StorageState } from './client.js';
import { isUuid, type EnvSpecV2 } from './env-spec.js';
import { AgilelynxError, errorFromBody, hintFor } from './errors.js';
import { CaptureLaunchNotSent, type CaptureLaunch, type FailureCaptureClient } from './failure-capture.js';
import { CHECKPOINT_VERSION, checkpointError, type CheckpointTransport } from './checkpoint-run.js';
import { parseProfileAccess } from './profile-access.js';
import type { RawTraceSignalBatch } from './raw-trace-client.js';

export interface AccountContext {
  accountContextId: string;
  personalWorkspaceId: string;
  accountId: string | null;
}

interface Claim {
  instanceId: string;
  claimId: string;
}

export interface ScopedStart extends StartResult, Claim {
  cdpEndpoint: string;
  profileId: string;
  profileUsageId: string | null;
  stateRevision: string | null;
}

export interface RunBinding {
  runId: string;
  project: string;
  parallelIndex: number;
}

export interface ScopedProfile extends ProfileItem {
  workspaceId?: string;
  groupId?: string;
  baselineRevision?: string | null;
}

export interface TeamRun extends Omit<NewRun, 'projects'> {
  scenarioId: string | null;
  scenarioRevision: string | null;
  projects: { project: string; kernelMajor: number; envSpec: EnvSpecV2; mode: 'agilelynx' }[];
}

export interface AttachmentDeclaration { attachmentId: string; name: string; mediaType: string }
export interface AttachmentApproval { approvedRootId: string; path: string; kind: 'root' | 'file' }
export interface AttachmentRegistration { attachmentId: string; approvedRootId: string; path: string; signalSeq: number }
export interface RunCreated { id: string; approvedRoots: AttachmentApproval[] }
export interface TeamSignal extends Omit<Signal, 'attachments'> {
  profileUsageId?: string | null;
  attachments?: AttachmentDeclaration[] | null;
}

type Request = <T>(method: string, path: string, body?: unknown, timeoutMs?: number, rawTrace?: RawTraceSignalBatch) => Promise<T>;
type StopReply = { stopped: boolean; operationId: string | null; syncState: string };
type Attempt = { status: 'pending' | 'cancelled' | 'started' | 'failed'; result: unknown; error: unknown; operationId: string | null };
type Operation = { status: 'pending' | 'failed' | 'succeeded'; stopped: boolean; error: unknown };

export function scopeChanged(): AgilelynxError {
  return new AgilelynxError('local_scope_changed', '应用账号上下文已变更，请重新运行', hintFor('local_scope_changed'));
}

function invalidResponse(): AgilelynxError {
  return new AgilelynxError('internal', '应用返回了无效的工作区响应', hintFor('internal'));
}

const isRevision = (value: unknown): value is string => typeof value === 'string' &&
  /^(?:0|[1-9][0-9]{0,18})(?![\s\S])/.test(value) &&
  (value.length < 19 || (value.length === 19 && value <= '9223372036854775807'));

export function parseAccountContext(value: unknown): AccountContext {
  const x = value as Partial<AccountContext> | null | undefined;
  if (!x || !isUuid(x.accountContextId) || !isUuid(x.personalWorkspaceId) ||
      (x.accountId !== null && !isUuid(x.accountId))) throw invalidResponse();
  return { accountContextId: x.accountContextId, personalWorkspaceId: x.personalWorkspaceId, accountId: x.accountId };
}

function checkedStart(raw: unknown, profileId: string): ScopedStart {
  const x = raw as Partial<ScopedStart> | null | undefined;
  if (!x || x.cdpReady !== true || typeof x.cdpEndpoint !== 'string' ||
      !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(x.cdpEndpoint) ||
      x.profileId !== profileId || !isUuid(x.instanceId) || !isUuid(x.claimId) ||
      (x.profileUsageId !== null && !isUuid(x.profileUsageId)) ||
      (x.stateRevision !== null && !isRevision(x.stateRevision)) ||
      !Array.isArray(x.warnings) || !x.warnings.every((warning) => typeof warning === 'string') ||
      !Number.isInteger(x.kernelBuild) || typeof x.chromiumVersion !== 'string') throw invalidResponse();
  return x as ScopedStart;
}

function ordinaryStart(value: ScopedStart): ScopedStart {
  const { failureCapture: _removed, ...ordinary } = value as ScopedStart & { failureCapture?: unknown };
  return ordinary;
}

const claimBody = (claim: Claim): Record<'instanceId' | 'claimId', string> => ({
  instanceId: claim.instanceId, claimId: claim.claimId,
});

export interface TeamBillingStatus {
  workspaceId: string;
  planCode: string | null;
  billingStatus: string;
  quotas: {
    membersLimit: number | null;
    membersSoftCap: number;
    profilesUsed: number;
    profilesLimit: number | null;
    concurrentLeasesUsed: number;
    concurrentLeasesLimit: number | null;
    attachmentBytesUsed: number;
    attachmentBytesReserved: number;
    attachmentBytesLimit: number | null;
    reportRetentionSeconds: number;
  };
}

export class ScopedClient {
  readonly #prefix: string;

  constructor(
    readonly contextId: string,
    readonly workspaceId: string,
    readonly groupId: string | undefined,
    private readonly request: Request,
    private readonly timeoutMs: number,
    private readonly startTimeoutMs: number,
  ) {
    const workspace = `/workspaces/${encodeURIComponent(workspaceId)}`;
    this.#prefix = groupId === undefined ? workspace : `${workspace}/groups/${encodeURIComponent(groupId)}`;
  }

  #profile(id: string): string { return `${this.#prefix}/profiles/${encodeURIComponent(id)}`; }
  #run(id: string): string { return `${this.#prefix}/runs/${encodeURIComponent(id)}`; }

  async profiles(request = this.request): Promise<ScopedProfile[]> {
    const profiles: ScopedProfile[] = [];
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const query = cursor === null ? '' : `?${new URLSearchParams({ cursor })}`;
      const page: { items: ScopedProfile[]; nextCursor: string | null } = await request('GET', `${this.#prefix}/profiles${query}`);
      if (!page || !Array.isArray(page.items) ||
          (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor || cursors.has(page.nextCursor)))) {
        throw invalidResponse();
      }
      for (const item of page.items) {
        if (!item || !isUuid(item.id) || typeof item.name !== 'string' ||
            !Number.isInteger(item.kernelMajor) || typeof item.running !== 'boolean' || typeof item.hasBaseline !== 'boolean' ||
            (this.groupId !== undefined && (item.workspaceId !== this.workspaceId || item.groupId !== this.groupId ||
              (item.baselineRevision !== null && !isRevision(item.baselineRevision))))) {
          throw invalidResponse();
        }
        profiles.push(item);
      }
      cursor = page.nextCursor;
      if (cursor !== null) cursors.add(cursor);
    } while (cursor !== null);
    return profiles;
  }

  async personalAccess() {
    return parseProfileAccess(await this.request('GET', `${this.#prefix}/profile-access`));
  }

  async teamAccess(): Promise<{ policyState: string; canRun: boolean; deviceEligible: boolean | null }> {
    const access = await this.request<{
      workspaceId: string; groupId: string; policyState: string; canRun: boolean; deviceEligible: boolean | null;
    }>('GET', `${this.#prefix}/profile-access`);
    if (!access || access.workspaceId !== this.workspaceId || access.groupId !== this.groupId ||
        !['configured', 'unconfigured'].includes(access.policyState) || typeof access.canRun !== 'boolean' ||
        (access.deviceEligible !== null && typeof access.deviceEligible !== 'boolean')) throw invalidResponse();
    return access;
  }

  async teamBilling(): Promise<TeamBillingStatus | undefined> {
    try {
      const data = await this.request<TeamBillingStatus>('GET', `/workspaces/${encodeURIComponent(this.workspaceId)}/billing`);
      const q = data?.quotas;
      const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
      const isOptNum = (v: unknown) => v === null || isNum(v);
      if (
        !data
        || data.workspaceId !== this.workspaceId
        || typeof data.billingStatus !== 'string'
        || !q
        || typeof q !== 'object'
        || !isNum(q.profilesUsed)
        || !isOptNum(q.profilesLimit)
        || !isNum(q.concurrentLeasesUsed)
        || !isOptNum(q.concurrentLeasesLimit)
        || !isNum(q.attachmentBytesUsed)
        || !isNum(q.attachmentBytesReserved)
        || !isOptNum(q.attachmentBytesLimit)
      ) {
        return undefined;
      }
      return data;
    } catch {
      return undefined;
    }
  }

  async start(id: string, body: StartBody, binding?: RunBinding,
    capture?: { client: FailureCaptureClient; launch: CaptureLaunch; deadline: number },
    checkpoint?: { client: CheckpointTransport; protected: boolean }): Promise<ScopedStart> {
    if (checkpoint?.protected && (!binding || this.groupId !== undefined)) throw checkpointError('checkpoint_run_required');
    const attemptId = capture?.launch.launchId ?? randomUUID();
    const path = this.#profile(id);
    const attempt = `${path}/attempts/${attemptId}`;
    // Leave room for the existing lookup and cancellation of a POST whose result is unknown.
    const operationDeadline = capture?.deadline ?? (checkpoint ? performance.now() + this.startTimeoutMs : undefined);
    const reserve = operationDeadline !== undefined ? Math.min(5_000, Math.max(0, operationDeadline - performance.now()) / 3) : 0;
    let ordinaryRecovery = false;
    const recover = async <T>(method: string): Promise<T> => {
      if (checkpoint) return checkpoint.client.profileRequest<T>(method, attempt, undefined, operationDeadline! - (method === 'GET' ? reserve : 0));
      if (!capture) return this.request<T>(method, attempt);
      const deadline = capture.deadline - (method === 'GET' ? reserve : 0);
      if (capture.client.active()) {
        try {
          return await capture.client.launchRequest<T>(method, attempt, undefined, deadline);
        } catch (error) {
          if (capture.client.active()) throw error;
        }
      }
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) throw new AgilelynxError('app_timeout', '未能确认当前 Profile 的启动结果', hintFor('app_timeout'));
      ordinaryRecovery = true;
      return this.request<T>(method, attempt, undefined, remaining);
    };
    const request = { ...body, attemptId, ...(binding ?? { runId: null, project: null, parallelIndex: null }) };
    let checkpointSentCapture = false;
    let raw: unknown;
    try {
      raw = checkpoint ? await checkpoint.client.profileRequest('POST', `${path}/start`, () => {
        checkpointSentCapture = capture?.client.active() === true;
        return { ...request, ...(checkpoint.protected && { checkpointProtection: CHECKPOINT_VERSION }),
          ...(checkpointSentCapture && { failureCapture: capture!.launch }) };
      }, operationDeadline! - 2 * reserve)
        : capture ? await capture.client.launchRequest('POST', `${path}/start`, { ...request, failureCapture: capture.launch }, capture.deadline - 2 * reserve)
        : await this.request('POST', `${path}/start`, request, this.startTimeoutMs);
    } catch (error) {
      if (error instanceof CaptureLaunchNotSent) return ordinaryStart(await this.start(id, body, binding));
      if (!(error instanceof AgilelynxError) || !['app_timeout', 'app_not_running'].includes(error.code)) throw error;
      let recovered: Attempt;
      try {
        recovered = await recover('GET');
      } catch (lookupError) {
        if (lookupError instanceof AgilelynxError && lookupError.code === 'local_scope_changed') throw lookupError;
        await recover('DELETE').catch(() => {});
        throw error;
      }
      if (recovered?.status === 'failed') throw errorFromBody({ error: recovered.error }, 409);
      if (recovered?.status !== 'started') {
        if (recovered?.status !== 'cancelled') await recover('DELETE').catch(() => {});
        throw error;
      }
      raw = recovered.result;
    }
    try {
      const started = checkedStart(raw, id);
      return ordinaryRecovery || (checkpoint && (!checkpointSentCapture || !capture?.client.active()))
        ? ordinaryStart(started) : started;
    } catch (error) {
      await recover('DELETE').catch(() => {});
      throw error;
    }
  }

  async stop(id: string, claim: Claim, waitForSync = false): Promise<void> {
    const deadline = performance.now() + this.timeoutMs;
    const stop = await this.request<StopReply>('POST', `${this.#profile(id)}/stop`, claimBody(claim));
    if (!stop) throw invalidResponse();
    if (stop.syncState === 'retained' && stop.stopped === false) {
      if (waitForSync) throw new AgilelynxError('team_profile_busy', '其他会话仍在使用团队 Profile', hintFor('team_profile_busy'));
      return;
    }
    if (stop.stopped === true && (stop.syncState === 'ready' || (stop.syncState === 'pending' && !waitForSync))) return;
    if (!isUuid(stop.operationId)) {
      if (stop.stopped === true) {
        throw new AgilelynxError('team_sync_unavailable', '应用尚未确认团队同步已完成', hintFor('team_sync_unavailable'));
      }
      throw invalidResponse();
    }
    const operation = `${this.#prefix}/operations/${encodeURIComponent(stop.operationId)}`;
    for (;;) {
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0) throw new AgilelynxError('app_timeout', '应用仍在停止档案', hintFor('app_timeout'));
      const result = await this.request<Operation>('GET', operation, undefined, remaining);
      if (result?.status === 'failed') throw errorFromBody({ error: result.error }, 409);
      if (result?.stopped === true && (result.status === 'succeeded' || !waitForSync)) return;
      if (result?.status !== 'pending') throw invalidResponse();
      await delay(Math.min(250, remaining));
    }
  }

  async getBaseline(id: string, claim?: Claim): Promise<{ storageState: StorageState; savedAt: number | null }> {
    if (claim === undefined && this.groupId !== undefined) throw invalidResponse();
    const query = claim === undefined ? '' : `?${new URLSearchParams(claimBody(claim))}`;
    const baseline = await this.request<{ storageState: StorageState; savedAt: number | null }>(
      'GET', `${this.#profile(id)}/baseline${query}`);
    const state = baseline?.storageState;
    if (!state || !Array.isArray(state.cookies) || !Array.isArray(state.origins) ||
        (!Number.isInteger(baseline.savedAt) && !(baseline.savedAt === null && this.groupId !== undefined))) {
      throw invalidResponse();
    }
    return baseline;
  }

  async putBaseline(profile: ScopedProfile, state: StorageState): Promise<void> {
    if (this.groupId !== undefined && profile.baselineRevision === undefined) throw invalidResponse();
    await this.request('PUT', `${this.#profile(profile.id)}/baseline`, this.groupId === undefined ? state : {
      storageState: state, expectedBaselineRevision: profile.baselineRevision,
    });
  }

  async registerRun(body: NewRun | TeamRun): Promise<RunCreated> {
    const run = await this.request<RunCreated>('POST', `${this.#prefix}/runs`, body);
    if (!run || !isUuid(run.id) || !Array.isArray(run.approvedRoots)) throw invalidResponse();
    return run;
  }

  async patchRun(id: string, body: RunPatch): Promise<void> { await this.request('PATCH', this.#run(id), body); }
  async postSignals(id: string, signals: (Signal | TeamSignal)[], rawTrace?: RawTraceSignalBatch): Promise<void> {
    await this.request('POST', `${this.#run(id)}/signals`, { signals }, undefined, this.groupId === undefined ? rawTrace : undefined);
  }
  async registerAttachment(id: string, body: AttachmentRegistration): Promise<void> {
    await this.request('POST', `${this.#run(id)}/attachments/register`, body);
  }
}
