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
