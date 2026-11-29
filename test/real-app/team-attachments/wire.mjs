import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const packageEntry = import.meta.resolve('@agilelynx/playwright');
const { readDiscovery } = await import(new URL('discovery.js', packageEntry));
const { ScopedClient } = await import(new URL('scoped-client.js', packageEntry));
const { errorFromBody } = await import(new URL('errors.js', packageEntry));

export const partSize = 4 * 1024 * 1024;
export const positiveName = 'approved-binary';
export const negativeName = 'outside-root-binary';
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function fixtureBytes(label) {
  const seed = (index) => createHash('sha256').update(JSON.stringify([label, index])).digest();
  return Buffer.concat([Buffer.alloc(partSize, seed(0)), Buffer.alloc(257, seed(1))]);
}
export const note = (check, data = {}) => console.log(JSON.stringify({ check, ...data }));

export function assertDownloadedBytes(downloaded, expected) {
  assert(Buffer.isBuffer(downloaded) && downloaded.equals(expected) && sha256(downloaded) === sha256(expected),
    'app download differs from the original bytes');
}

export function fixtureInputs() {
  return JSON.parse(process.env.TW1_ATTACHMENT_INPUT);
}

export async function localWire(data) {
  const { port, token } = await readDiscovery(data);
  return async (method, path, { context, body, timeout = 12000, binary = false } = {}) => {
    const headers = { authorization: `Bearer ${token}` };
    if (context) headers['x-agilelynx-context'] = context;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(timeout),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    const value = binary && response.ok ? bytes : bytes.length ? JSON.parse(bytes.toString('utf8')) : undefined;
    return { status: response.status, value, headers: response.headers };
  };
}

export function scopeFor(wire, input, onRegistration) {
  return new ScopedClient(input.context, input.workspaceId, input.groupId, async (method, path, body, timeout) => {
    if (method === 'POST' && path.endsWith('/attachments/register') && onRegistration) {
      await onRegistration(path, body);
    }
    const response = await wire(method, path, { context: input.context, body, timeout });
    if (response.status >= 400) throw errorFromBody(response.value, response.status);
    return response.value;
  }, 12000, 25000);
}

export function expectStatus(response, status, label, code) {
  const observed = response.value?.error?.code;
  assert(response.status === status && (code === undefined || observed === code),
    `${label}: expected ${status}${code ? '/' + code : ''}, observed ${response.status}${typeof observed === 'string' && /^[a-z_]+$/.test(observed) ? '/' + observed : ''}`);
  return response.value;
}

export async function eventually(read, ready, label, limitMs = 30000) {
  const limit = performance.now() + limitMs;
  do {
    const value = await read();
    if (ready(value)) return value;
    await delay(100);
  } while (performance.now() < limit);
  throw Error(label);
}
