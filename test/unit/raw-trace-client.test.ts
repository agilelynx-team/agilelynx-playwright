import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppClient } from '../../src/client.js';
import { rawTraceForClient, RawTraceClient, type RawTraceAttempt } from '../../src/raw-trace-client.js';
import vectors from '../vectors/raw-trace-sources.vectors.json';

const origin = 'http://127.0.0.1:18763';
const port = 18763;
const { bearer: token, run, workspace, context, signal } = vectors.fixture;
const { api2Probe, api2Register, api3Probe, api3Register } = vectors.templates;
const account = { accountId: null, accountContextId: context, personalWorkspaceId: workspace };
const { seq, ...signalAttempt } = signal;
const attempt = signalAttempt as RawTraceAttempt;
const { bytes, sha256, playwrightVersion } = JSON.parse(api2Register.body) as {
  bytes: number; sha256: string; playwrightVersion: string;
};
const fingerprint = { bytes, sha256, playwrightVersion };
const capability = vectors.capabilityResponses.find(({ id }) => id === 'exact_version')!;
const receipt = JSON.stringify({ signalSeq: seq });
const contextPath = '/api/v1/context';

interface RequestRecord {
  url: string;
  path: string;
  method: string;
  headers: Headers;
  body: BodyInit | null | undefined;
}
let dir: string;
let requests: RequestRecord[];
let actor: typeof account;
let apiVersion: number;
let handle: (request: RequestRecord) => Promise<Response> | Response;

function reply(status: number, body: string | null): Response {
  return new Response(body, { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

function streamedReply(status: number, body: string, reading: () => void): Response {
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      reading();
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  }, { highWaterMark: 0 }), { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json' } });
}

function replaceTokenWithIdenticalContents() {
  writeFileSync(join(dir, 'replacement'), token);
  renameSync(join(dir, 'replacement'), join(dir, 'api_token'));
}
const problem = (status: number, code: string) => reply(status, JSON.stringify({ error: { code, message: 'fixture' } }));
const disconnect = () => new TypeError('fetch failed', { cause: Object.assign(new Error('socket closed'), { code: 'UND_ERR_SOCKET' }) });
const puts = () => requests.filter(({ method }) => method === 'PUT');
const probes = () => requests.filter(({ path }) => path === api2Probe.path || path === api3Probe.path);
const client = (scoped = false) => new RawTraceClient(dir, { port, token }, run, scoped ? account : undefined);
const cancellation = () => new AbortController().signal;
const probe = (value: RawTraceClient) => value.probe(cancellation());
const put = (value: RawTraceClient, deadline = performance.now() + 1000, cancel = cancellation()) =>
  value.register(attempt, seq, fingerprint, deadline, cancel);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agilelynx-raw-trace-test-'));
  writeFileSync(join(dir, 'api_port'), String(port));
  writeFileSync(join(dir, 'api_token'), token);
  actor = account;
  apiVersion = 3;
  requests = [];
  handle = ({ method }) => method === 'GET' ? reply(capability.status, capability.body) : reply(201, receipt);
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    const entry = { url: url.href, path: url.pathname, method: init?.method ?? 'GET',
      headers: new Headers(init?.headers), body: init?.body };
    requests.push(entry);
    if (entry.path === contextPath) return reply(200, JSON.stringify(actor));
    if (entry.path === '/api/v1/status') return reply(200, JSON.stringify({ apiVersion, version: 'test' }));
    return handle(entry);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function matchesTemplate(request: RequestRecord, template: typeof api2Probe | typeof api2Register) {
  expect(request.url).toBe(origin + template.path);
  expect(request.method).toBe(template.method);
  expect(Object.fromEntries(request.headers)).toEqual(Object.fromEntries(new Headers(template.headers)));
  if (template.body === null) expect(request.body == null).toBe(true);
  else expect(JSON.parse(request.body as string)).toEqual(JSON.parse(template.body));
}

it.each(vectors.capabilityResponses)('admits only the exact capability ($id)', async (item) => {
  handle = () => reply(item.status, item.body);
  const transport = client();
  expect(transport.ready).toBe(false);
  expect(await probe(transport)).toBe(item.allowsExtension);
  expect(transport.ready).toBe(item.allowsExtension);
  expect(probes()).toHaveLength(1);
  matchesTemplate(probes()[0]!, api2Probe);
  if (!item.allowsExtension) {
    expect(await put(transport)).toBe(false);
    expect(puts()).toHaveLength(0);
  }
});

it('suppresses registration before negotiation and after the reporter closes', async () => {
  const transport = client();
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(0);
  expect(await probe(transport)).toBe(true);
  transport.close();
  expect(transport.ready).toBe(false);
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(0);
});

it('does not enable the extension when the capability body misses the 500 ms probe budget', async () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  handle = () => streamedReply(capability.status, capability.body!, () => { now = vectors.budgetMs.probe; });
  const transport = client();
  expect(await probe(transport)).toBe(false);
  expect(transport.ready).toBe(false);
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(0);
});

it.each([
  { label: 'API2 unavailable', scoped: false, unknown: false, probeTemplate: api2Probe, putTemplate: api2Register },
  { label: 'API3 disconnect', scoped: true, unknown: true, probeTemplate: api3Probe, putTemplate: api3Register },
])('confirms one byte-identical original PUT after $label', async ({ scoped, unknown, probeTemplate, putTemplate }) => {
  let count = 0;
  handle = ({ method }) => {
    if (method === 'GET') return reply(capability.status, capability.body);
    if (++count !== 1) return reply(200, receipt);
    if (unknown) throw disconnect();
    return problem(503, 'raw_trace_source_unavailable');
  };
  const transport = client(scoped);
  expect(await probe(transport)).toBe(true);
  expect(await put(transport)).toBe(true);
  expect(probes()).toHaveLength(1);
  matchesTemplate(probes()[0]!, probeTemplate);
  expect(puts()).toHaveLength(2);
  for (const request of puts()) matchesTemplate(request, putTemplate);
  expect(puts()[0]!.body).toBe(puts()[1]!.body);
  if (scoped) {
    const proof = requests.slice(requests.indexOf(puts()[0]!) + 1, requests.indexOf(puts()[1]!))
      .find(({ path }) => path === contextPath);
    expect(proof?.url).toBe(origin + contextPath);
    expect(proof?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(proof?.method).toBe('GET');
    expect(proof?.body == null).toBe(true);
  }
  expect(requests.every(({ method }) => method === 'GET' || method === 'PUT')).toBe(true);
});

it('does not confirm a second unknown outcome', async () => {
  const transport = client();
  expect(await probe(transport)).toBe(true);
  handle = () => { throw disconnect(); };
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(2);
  expect(puts()[0]!.body).toBe(puts()[1]!.body);
});

it.each([
  [401, 'unauthorized', false],
  [403, 'local_scope_changed', true],
  [503, 'shutting_down', false],
] as const)('invalidates the run after %i %s without rediscovery or additional PUTs', async (status, code, scoped) => {
  const transport = client(scoped);
  expect(await probe(transport)).toBe(true);
  handle = () => problem(status, code);
  expect(await put(transport)).toBe(false);
  expect(transport.ready).toBe(false);
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(1);
  expect(probes()).toHaveLength(1);
});

it.each([
  [409, 'raw_trace_source_conflict'],
  [409, 'raw_trace_signal_changed'],
  [404, 'raw_trace_signal_missing'],
] as const)('does not confirm a definitive declaration failure (%i %s)', async (status, code) => {
  const transport = client();
  expect(await probe(transport)).toBe(true);
  handle = () => problem(status, code);
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(1);
  expect(transport.ready).toBe(true);
});

it.each([
  ['wrong sequence', 201, '{"signalSeq":8}'],
  ['extra property', 200, '{"signalSeq":7,"kind":"trace"}'],
  ['duplicate sequence', 200, '{"signalSeq":7,"signalSeq":7}'],
  ['wrong success status', 202, '{"signalSeq":7}'],
] as const)('rejects a noncontract receipt (%s) without replaying it', async (_name, status, body) => {
  const transport = client();
  expect(await probe(transport)).toBe(true);
  handle = () => reply(status, body);
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(1);
});

it('does not repin discovery replaced with the same text before confirmation', async () => {
  const transport = client();
  expect(await probe(transport)).toBe(true);
  handle = () => {
    replaceTokenWithIdenticalContents();
    return problem(503, 'raw_trace_source_unavailable');
  };
  expect(await put(transport)).toBe(false);
  expect(transport.ready).toBe(false);
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(1);
});

it('does not repin a previously negotiated run on a second probe', async () => {
  const transport = client();
  expect(await probe(transport)).toBe(true);
  replaceTokenWithIdenticalContents();
  expect(await probe(transport)).toBe(false);
  expect(transport.ready).toBe(false);
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(0);
});

it.each([2, 3])('keeps API%i signals ordinary when the negotiated discovery file was replaced before POST', async mode => {
  apiVersion = mode;
  const reporting = await AppClient.connect(dir);
  const scope = await reporting.workspace();
  const raw = (await reporting[rawTraceForClient](run, scope))!;
  expect(await probe(raw)).toBe(true);
  replaceTokenWithIdenticalContents();
  const { workerIndex, ...ordinary } = signal;
  const batch = { trace: raw, workers: new Map([[seq, workerIndex]]), sent: new Set<number>() };
  handle = () => reply(204, null);
  await (scope ?? reporting).postSignals(run, [ordinary], batch);
  expect(requests.filter(request => request.method === 'POST').map(request => JSON.parse(request.body as string)))
    .toEqual([{ signals: [ordinary] }]);
  expect(raw.ready).toBe(false);
  expect(batch.sent.size).toBe(0);
  expect(await put(raw)).toBe(false);
  expect(puts()).toHaveLength(0);
});

it('retries the legacy ordinary signal after 401 without copying its extension across reload', async () => {
  apiVersion = 2;
  const reporting = await AppClient.connect(dir);
  const raw = (await reporting[rawTraceForClient](run))!;
  expect(await probe(raw)).toBe(true);
  let calls = 0;
  handle = () => {
    if (++calls > 1) return reply(204, null);
    replaceTokenWithIdenticalContents();
    return problem(401, 'unauthorized');
  };
  const { workerIndex, ...ordinary } = signal;
  const batch = { trace: raw, workers: new Map([[seq, workerIndex]]), sent: new Set<number>() };
  await reporting.postSignals(run, [ordinary], batch);
  expect(requests.filter(request => request.method === 'POST').map(request => JSON.parse(request.body as string)))
    .toEqual([{ signals: [signal] }, { signals: [ordinary] }]);
  expect(raw.ready).toBe(false);
  expect(batch.sent.size).toBe(0);
  expect(puts()).toHaveLength(0);
});

it('permanently stops the old extension when an ordinary PATCH rediscovers even the identical writer', async () => {
  apiVersion = 2;
  const reporting = await AppClient.connect(dir);
  const raw = (await reporting[rawTraceForClient](run))!;
  expect(await probe(raw)).toBe(true);
  let patches = 0;
  handle = ({ method }) => method === 'PATCH' && ++patches === 1 ? problem(401, 'unauthorized') : reply(204, null);
  await reporting.patchRun(run, { status: 'failed' });
  expect(patches).toBe(2);
  const { workerIndex, ...ordinary } = signal;
  const batch = { trace: raw, workers: new Map([[seq, workerIndex]]), sent: new Set<number>() };
  await reporting.postSignals(run, [ordinary], batch);
  expect(requests.filter(request => request.method === 'POST').map(request => JSON.parse(request.body as string)))
    .toEqual([{ signals: [ordinary] }]);
  expect(raw.ready).toBe(false);
  expect(batch.sent.size).toBe(0);
  expect(await put(raw)).toBe(false);
  expect(puts()).toHaveLength(0);
});

it('treats a changed discovery port before PUT as loss of the original writer', async () => {
  const transport = client(true);
  expect(await probe(transport)).toBe(true);
  writeFileSync(join(dir, 'api_port'), String(port + 1));
  expect(await put(transport)).toBe(false);
  expect(transport.ready).toBe(false);
  expect(puts()).toHaveLength(0);
  expect(requests.every(({ url }) => new URL(url).origin === origin)).toBe(true);
});

it('does not confirm a scoped PUT after the original account context changes', async () => {
  const transport = client(true);
  expect(await probe(transport)).toBe(true);
  handle = () => {
    actor = { ...account, accountContextId: 'efba6a23-f79a-48a6-97b0-778fd60726d4' };
    return problem(503, 'raw_trace_source_unavailable');
  };
  expect(await put(transport)).toBe(false);
  expect(transport.ready).toBe(false);
  expect(await put(transport)).toBe(false);
  expect(puts()).toHaveLength(1);
  matchesTemplate(puts()[0]!, api3Register);
  expect(requests.slice(requests.indexOf(puts()[0]!) + 1).some(({ path }) => path === contextPath)).toBe(true);
});

it('shares the supplied absolute deadline across replay and a late receipt body', async () => {
  const timeline = vectors.clientTimelines.find(({ id }) => id === 'both_attempts_share_file_budget')!;
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const transport = client();
  expect(await probe(transport)).toBe(true);
  const eventTime = (event: string) => timeline.events.find(({ event: name }) => name === event)!.atMs;
  now = eventTime('hash_done');
  const deadline = Math.min(timeline.reporterDeadlineMs, timeline.traceStartMs + vectors.budgetMs.file);
  let startedBody = false;
  handle = () => {
    if (puts().length === 1) {
      now = eventTime('outcome_unknown');
      throw disconnect();
    }
    return streamedReply(200, receipt, () => { startedBody = true; now = eventTime('success'); });
  };
  expect(await put(transport, deadline)).toBe(timeline.expected.accepted);
  expect(puts()).toHaveLength(timeline.expected.sent);
  expect(startedBody).toBe(true);
  expect(transport.ready).toBe(false);
});

it.each(['null_worker', 'invalid_semver', 'uppercase_digest', 'file_too_large'])(
  'does not send requests for unsafe declaration input (%s)', async (id) => {
    const { request } = vectors.httpCases.find((item) => item.id === id)!;
    const { producer, bytes, sha256, playwrightVersion, ...invalidAttempt } = JSON.parse(request!.body!) as
      RawTraceAttempt & typeof fingerprint & { producer: string };
    const transport = client();
    expect(await probe(transport)).toBe(true);
    expect(await transport.register(invalidAttempt, seq, { bytes, sha256, playwrightVersion },
      performance.now() + 1000, cancellation())).toBe(false);
    expect(puts()).toHaveLength(0);
  },
);

it('preserves an unnamed project, sequence zero and the actual valid production version', async () => {
  const { request } = vectors.httpCases.find(({ id }) => id === 'empty_project_and_seq_zero')!;
  const wanted = JSON.parse(request!.body!) as RawTraceAttempt & typeof fingerprint & { producer: string };
  const actualVersion = '1.64.0-rc.1+fixture';
  const transport = client();
  expect(await probe(transport)).toBe(true);
  handle = () => reply(201, '{"signalSeq":0}');
  expect(await transport.register({ ...attempt, project: wanted.project }, 0,
    { ...fingerprint, playwrightVersion: actualVersion }, performance.now() + 1000, cancellation())).toBe(true);
  expect(puts()).toHaveLength(1);
  matchesTemplate(puts()[0]!, { ...api2Register, path: request!.path!,
    body: JSON.stringify({ ...wanted, playwrightVersion: actualVersion }) });
});

it('does not confirm or accept an in-flight receipt cancelled by the reporter', async () => {
  const transport = client();
  const cancel = new AbortController();
  expect(await probe(transport)).toBe(true);
  handle = () => streamedReply(201, receipt, () => cancel.abort());
  expect(await put(transport, performance.now() + 1000, cancel.signal)).toBe(false);
  expect(puts()).toHaveLength(1);
});

it('does not send a trace if the reporter deadline is exhausted or its signal is cancelled', async () => {
  const transport = client(true);
  expect(await probe(transport)).toBe(true);
  expect(await put(transport, performance.now())).toBe(false);
  const stop = new AbortController();
  stop.abort();
  expect(await put(transport, performance.now() + 1000, stop.signal)).toBe(false);
  expect(puts()).toHaveLength(0);
});
