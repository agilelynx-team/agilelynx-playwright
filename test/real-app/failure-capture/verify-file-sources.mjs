import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const zipVersion = `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    headers=[]
    for metadata in archive.infolist():
        if metadata.filename.endswith('.trace'):
            with archive.open(metadata) as stream:
                header=json.loads(stream.readline(65537))
                assert header['type']=='context-options' and header['version']==10
                headers.append(header['playwrightVersion'])
    assert headers and len(set(headers))==1
    print(headers[0])
`;
const suites = (report) => (report.suites ?? []).flatMap(suite => [...suite.specs.flatMap(spec =>
  spec.tests.flatMap(test => test.results.map(result => ({ ...result, specId: spec.id })))), ...suites(suite)]);
const key = ({ run, seq, kind }) => `${run}/${seq}/${kind}`;

export async function verifyFileSources({ api, granted, entries, report, stored, output, expectedTraceVersion }) {
  const probes = entries.filter(row => row.type === 'api3-send' && row.route === 'failure-capture-file-sources');
  const sends = entries.filter(row => row.type === 'file-source-send');
  const replies = entries.filter(row => row.type === 'file-source-reply');
  if (!granted) {
    assert.deepEqual([probes.length, sends.length, replies.length, stored.length], [0, 0, 0, 0]);
    return { probes: 0, sent: 0, stored: 0 };
  }
  assert.equal(probes.length, 1);
  assert(probes[0].scoped === (api === 3) && probes[0].method === 'GET');
  assert(entries.some(row => row.type === 'api3-response' && row.route === 'failure-capture-file-sources' && row.status === 200));
  const finalResults = suites(report);
  assert.equal(finalResults.length, 4);
  const terminal = entries.findIndex(row => row.type === 'run-terminal' && row.status === 'failed');
  assert(terminal >= 0, 'run never reached the terminal status');
  assert.equal(new Set(sends.map(key)).size, 4, 'expected three real traces and one real screenshot');
  assert.equal(stored.length, 4);
  const afterTerminal = new Set();
  const files = [];
  for (const row of stored) {
    const send = sends.find(item => key(item) === key(row));
    assert(send && send.method === 'PUT' && send.scoped === (api === 3) && send.mediaType === 'application/json');
    assert.equal(send.cdpClosed, true, 'browser was still running before metadata registration');
    const matched = sends.filter(item => key(item) === key(row));
    const responses = replies.filter(item => key(item) === key(row));
    assert(matched.length === 1 || matched.length === 2);
    assert.equal(responses.length, matched.length);
    if (matched.length === 2) {
      assert.deepEqual(matched[0].declaration, matched[1].declaration);
      assert.equal(responses[0].status, 404);
      assert.equal(responses[0].error, 'failure_bundle_source_unavailable');
    }
    assert(responses.at(-1).status === 200 || responses.at(-1).status === 201);
    assert.equal(responses.at(-1).acceptedSeq, row.seq);
    assert.equal(responses.at(-1).acceptedKind, row.kind);
    const bound = entries.findIndex(item => item.type === 'bound-source' && item.run === row.run && item.seq === row.seq &&
      item.stageId === row.stage);
    assert(bound >= 0 && bound < entries.indexOf(send));
    if (entries.indexOf(send) > terminal) afterTerminal.add(row.seq + '/' + row.kind);
    assert(row.source_seal > 28 && row.file_seal > 28);
    assert.equal(row.signal_status, 'failed');
    assert.deepEqual(send.bodyKeys, ['bytes', 'captureId', ...(row.kind === 'trace' ? ['playwrightVersion'] : []), 'sha256', 'stageId']);
    assert.equal(send.declaration.captureId, row.capture);
    assert.equal(send.declaration.stageId, row.stage);
    const result = finalResults.find(item => item.workerIndex === row.worker && item.retry === row.retry);
    assert(result && result.status === 'failed' && result.specId === row.test_id && result.parallelIndex === row.slot);
    const artifacts = result.attachments.filter(attachment => attachment.name === row.kind);
    assert.equal(artifacts.length, 1);
    const { path, contentType } = artifacts[0];
    if (!path || !isAbsolute(path)) assert.fail('missing absolute final attachment');
    const rest = relative(output, path);
    assert(rest && !isAbsolute(rest) && !rest.startsWith('..'));
    assert.equal(contentType, row.kind === 'trace' ? 'application/zip' : 'image/png');
    const bytes = await readFile(path);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.equal(bytes.length, send.declaration.bytes);
    assert.equal(sha256, send.declaration.sha256);
    let producer;
    if (row.kind === 'trace') {
      producer = (await exec('python3', ['-B', '-c', zipVersion, path])).stdout.trim();
      assert.equal(producer, expectedTraceVersion);
      assert.equal(producer, send.declaration.playwrightVersion);
    } else assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    files.push({ kind: row.kind, seq: row.seq, slot: row.slot, worker: row.worker, retry: row.retry,
      bytes: bytes.length, sha256, producer, confirmationCount: matched.length, sealed: true });
  }
  assert.equal(files.filter(file => file.kind === 'trace').length, 3);
  assert.equal(files.filter(file => file.kind === 'screenshot').length, 1);
  assert(afterTerminal.size > 0, 'no package registration occurred after the run finished');
  return { probes: probes.length, sent: sends.length, stored: stored.length, afterTerminal: afterTerminal.size,
    afterBrowserStop: files.length, files };
}
