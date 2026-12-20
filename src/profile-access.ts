import { AgilelynxError } from './errors.js';

/** API2 additive /profile-access schemaVersion 1. A diagnostic snapshot, not a start permit. */
export type ProfileAccessLimit =
  | { kind: 'limited'; value: number }
  | { kind: 'unlimited' }
  | { kind: 'unknown' };

export interface ProfileAccessItem {
  id: string;
  selected: boolean;
  canStart: boolean;
  reason: string | null;
  occupied: boolean;
}

export interface ProfileAccessFeatures {
  checkpointAutoProtect: boolean;
  failureBundleExport: boolean;
  mcpAdvancedGuardrails: boolean;
}

export interface ProfileAccessStatus {
  schemaVersion: 1;
  scope: 'device_local_library';
  generation: number;
  selectionRevision: number;
  state: 'anonymous' | 'authorized' | 'unavailable' | 'device_ineligible' | 'policy_pending';
  limit: ProfileAccessLimit;
  used: number;
  reserved: number;
  canCreate: boolean;
  selectedProfileIds: string[];
  profiles: ProfileAccessItem[];
  concurrentAutomatedUsed?: number;
  concurrentAutomatedLimit?: number;
  features?: ProfileAccessFeatures;
  billingStatus?: string;
  graceUntil?: number | null;
}

const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const count = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

/** Ignore additive fields, but never interpret an unsupported or malformed snapshot as permission. */
export function parseProfileAccess(x: unknown): ProfileAccessStatus {
  const invalid = (): never => {
    throw new AgilelynxError('internal', '应用返回了无法识别的档案启动资格响应', '更新 Agilelynx 应用或 @agilelynx/playwright 后重试');
  };
  if (!record(x) || x['schemaVersion'] !== 1 || x['scope'] !== 'device_local_library'
    || !['anonymous', 'authorized', 'unavailable', 'device_ineligible', 'policy_pending'].includes(x['state'] as string)
    || !count(x['generation']) || !count(x['selectionRevision'])
    || !count(x['used']) || !count(x['reserved']) || typeof x['canCreate'] !== 'boolean'
    || !Array.isArray(x['selectedProfileIds']) || !x['selectedProfileIds'].every((id: unknown) => typeof id === 'string')
    || !Array.isArray(x['profiles'])) return invalid();
  const limit = x['limit'];
  if (!record(limit) || !['limited', 'unlimited', 'unknown'].includes(limit['kind'] as string)
    || (limit['kind'] === 'limited' && !count(limit['value']))) return invalid();
  for (const item of x['profiles']) {
    if (!record(item) || typeof item['id'] !== 'string' || typeof item['selected'] !== 'boolean'
      || typeof item['canStart'] !== 'boolean' || typeof item['occupied'] !== 'boolean'
      || !(item['reason'] === null || typeof item['reason'] === 'string')) return invalid();
  }
  return x as unknown as ProfileAccessStatus;
}
