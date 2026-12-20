export class AgilelynxError extends Error {
  code: string;
  reason?: string;
  hint: string;
  retryAfter?: number;
  details?: unknown;

  constructor(
    code: string,
    message: string,
    hint: string,
    extra?: { reason?: string; retryAfter?: number; details?: unknown },
  ) {
    super(message);
    this.name = 'AgilelynxError';
    this.code = code;
    this.hint = hint;
    if (extra?.reason !== undefined) this.reason = extra.reason;
    if (extra?.retryAfter !== undefined) this.retryAfter = extra.retryAfter;
    if (extra?.details !== undefined) this.details = extra.details;
  }
}

export interface HintExtra {
  retryAfter?: number | undefined;
  minKernelBuild?: number | undefined;
  kernelMajor?: number | undefined;
}

const DEFAULT_HINT = '详情见应用日志';

/** Next-step hint for an error code (and `reason` for ticket_unavailable). */
export function hintFor(code: string, reason?: string, extra: HintExtra = {}): string {
  switch (code) {
    case 'app_not_running':
      return "打开 Agilelynx 应用；或设 fallback: 'playwright'";
    case 'app_timeout':
      return '应用无响应：详情见应用日志';
    case 'unauthorized':
      return '应用已重启？重跑测试';
    case 'app_too_old':
      return '更新 Agilelynx 应用';
    case 'local_scope_changed':
      return '确认 Agilelynx 应用中的账号和工作区后重新运行';
    case 'team_permission_denied':
      return '在 Agilelynx 应用中检查项目组权限或附件授权';
    case 'team_session_required':
      return '在 Agilelynx 应用中重新登录后运行';
    case 'team_disabled':
      return '等待 Agilelynx 应用启用团队工作区能力';
    case 'team_profile_busy':
      return '在 Agilelynx 应用中查看当前使用状态，待 Profile 释放后重试';
    case 'team_instance_changed':
      return '在 Agilelynx 应用中查看当前实例；重新运行前确认旧实例已收尾';
    case 'team_sync_unavailable':
      return '在 Agilelynx 应用中检查团队同步状态';
    case 'env_spec_invalid':
      return '检查 Env Spec 文件内容，参考 schema/env-spec.schema.json';
    case 'profile_not_found':
    case 'profile_kernel_mismatch':
      return '在 Agilelynx 应用「档案」页新建或修改 Profile';
    case 'kernel_missing':
      return extra.kernelMajor === undefined
        ? '在 Agilelynx 应用「测试场景」页的「浏览器版本」标签安装所需的浏览器内核'
        : `在 Agilelynx 应用「测试场景」页的「浏览器版本」标签安装浏览器内核 M${extra.kernelMajor}`;
    case 'keychain_timeout':
      return '应用在等系统钥匙串授权：在系统授权框里点「允许」或「始终允许」';
    case 'profile_busy':
      return '关掉该 Profile 的手工窗口';
    case 'profile_locked':
      return '此档案暂不可新启动：在 Agilelynx 应用中检查可用档案与订阅状态';
    case 'device_ineligible':
      return '当前设备不具备档案启动资格：在 Agilelynx 应用中检查设备与订阅状态';
    case 'entitlement_unavailable':
      return '无法确认档案权益：在 Agilelynx 应用中检查并刷新账号状态后重试';
    case 'entitlement_changed':
      return '档案权益已变化：刷新应用中的档案启动资格后重新运行';
    case 'concurrency_limit_reached':
      return '本机自动化并发实例已达套餐上限：先停止空闲实例或在 Agilelynx 应用中升级方案';
    case 'feature_requires_upgrade':
      return '此功能需要个人版（Personal）订阅：请在 Agilelynx 应用「账号与授权」中升级';
    case 'team_subscription_required':
      return '需要有效的团队订阅：请在 Agilelynx 应用中续费或联系团队所有者';
    case 'team_lease_quota_exceeded':
      return '团队并发活跃租约已达上限：释放闲置档案后重试';
    case 'team_storage_quota_exceeded':
      return '团队报告附件云空间已满（不影响档案状态同步）：清理旧附件或联系团队所有者';
    case 'baseline_missing':
      return '运行 npx agilelynx baseline save --env … --profile …';
    case 'unsupported_platform':
      return '设置环境变量 AGILELYNX_APP_DATA_DIR 或选项 appDataDir 指向应用数据目录';
    case 'ticket_unavailable':
      switch (reason) {
        case 'registration_required':
          return '打开 Agilelynx 应用侧栏底部的账号注册以继续';
        case 'unauthorized':
          return '打开 Agilelynx 应用侧栏底部的账号重新登录';
        case 'payment_required':
          return '账号设备数已满：在 Agilelynx 应用侧栏底部的账号里移除一台设备';
        case 'rate_limited':
        case 'service_unavailable':
          return extra.retryAfter === undefined ? '稍后重试' : `${extra.retryAfter} 秒后重试`;
        case 'generation_retired':
          return extra.minKernelBuild === undefined
            ? '请升级浏览器内核：在 Agilelynx 应用「测试场景」页的「浏览器版本」标签重新安装该大版本'
            : `请升级浏览器内核（最低构建 ${extra.minKernelBuild}）：在 Agilelynx 应用「测试场景」页的「浏览器版本」标签重新安装该大版本`;
        case 'ticket_file_expired':
          return '向管理员索取新票文件并在 Agilelynx 应用侧栏底部的账号里导入';
        default:
          return DEFAULT_HINT;
      }
    default:
      return DEFAULT_HINT;
  }
}

/** Build an AgilelynxError from a parsed local-API error body; branches on code only. */
export function errorFromBody(body: unknown, httpStatus: number): AgilelynxError {
  const e = (body as { error?: Record<string, unknown> } | null)?.error;
  if (e === null || typeof e !== 'object' || typeof e['code'] !== 'string') {
    return new AgilelynxError('internal', `应用返回了无法解析的响应（HTTP ${httpStatus}）`, hintFor('internal'));
  }
  const num = (k: string): number | undefined => (typeof e[k] === 'number' ? (e[k] as number) : undefined);
  const str = (k: string): string | undefined => (typeof e[k] === 'string' ? (e[k] as string) : undefined);
  const code = e['code'] as string;
  const reason = typeof e['reason'] === 'string' ? e['reason'] : undefined;
  const message = typeof e['message'] === 'string' ? e['message'] : code;
  const retryAfter = num('retryAfter');
  const minKernelBuild = num('minKernelBuild');
  const deviceLimit = num('deviceLimit');
  const devicesBound = num('devicesBound');
  const details: Record<string, number | string> = {};
  if (minKernelBuild !== undefined) details['minKernelBuild'] = minKernelBuild;
  if (deviceLimit !== undefined) details['deviceLimit'] = deviceLimit;
  if (devicesBound !== undefined) details['devicesBound'] = devicesBound;
  const active = num('active');
  const limit = num('limit');
  const feature = str('feature');
  const requiredTier = str('requiredTier') ?? str('required_tier');
  const activeLeases = num('activeLeases') ?? num('active_leases');
  const maxConcurrentLeases = num('maxConcurrentLeases') ?? num('max_concurrent_leases');
  const usedBytes = num('usedBytes') ?? num('used_bytes');
  const reservedBytes = num('reservedBytes') ?? num('reserved_bytes');
  const limitBytes = num('limitBytes') ?? num('limit_bytes');
  if (active !== undefined) details['active'] = active;
  if (limit !== undefined) details['limit'] = limit;
  if (feature !== undefined) details['feature'] = feature;
  if (requiredTier !== undefined) details['requiredTier'] = requiredTier;
  if (activeLeases !== undefined) details['activeLeases'] = activeLeases;
  if (maxConcurrentLeases !== undefined) details['maxConcurrentLeases'] = maxConcurrentLeases;
  if (usedBytes !== undefined) details['usedBytes'] = usedBytes;
  if (reservedBytes !== undefined) details['reservedBytes'] = reservedBytes;
  if (limitBytes !== undefined) details['limitBytes'] = limitBytes;
  return new AgilelynxError(code, message, hintFor(code, reason, { retryAfter, minKernelBuild }), {
    ...(reason !== undefined ? { reason } : {}),
    ...(retryAfter !== undefined ? { retryAfter } : {}),
    ...(Object.keys(details).length > 0 ? { details } : {}),
  });
}
