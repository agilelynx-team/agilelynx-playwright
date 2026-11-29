import assert from 'node:assert/strict';
import { rename, writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { dirname, join, relative } from 'node:path';
import AgilelynxReporter from '@agilelynx/playwright/reporter';
import { expectStatus, fixtureInputs, localWire, scopeFor } from './wire.mjs';

// The fixed preview advertises API2. Bind only the genuine REST run into the installed
// reporter so the unmodified signal, approval, registration and onEnd code can be exercised.
async function bindFixtureRun(reporter, project, registration) {
  const key = '__agilelynxAttachmentFixtureBinding';
  assert(!Object.hasOwn(globalThis, key));
  const session = new Session();
  Object.defineProperty(globalThis, key, { value: { reporter, project, registration }, configurable: true });
  try {
    session.connect();
    const fixture = `globalThis.${key}`;
    const registered = `${fixture}.reporter.#registered`;
    const outcome = await session.post('Runtime.evaluate', {
      expression: `${registered}.size === 0 && (${registered}.set(${fixture}.project, ${fixture}.registration), true)`,
      replMode: true, returnByValue: true, silent: true,
    });
    assert(outcome.result?.value === true && !outcome.exceptionDetails, 'preview reporter binding failed');
  } finally {
    session.disconnect();
    delete globalThis[key];
  }
}

export default class PreviewAttachmentReporter extends AgilelynxReporter {
  registrations = [];

  async onBegin(config, suite) {
    const input = fixtureInputs();
    await super.onBegin(config, suite);
    const wire = await localWire(input.data);
    const scope = scopeFor(wire, input, async (path, body) => {
      assert(relative(input.approved, body.path).startsWith('results/'), 'reporter tried registering a path outside its fixture results');
      const wrong = await wire('POST', path, {
        context: input.context, body: { ...body, approvedRootId: this.otherApproval },
      });
      expectStatus(wrong, 403, 'another run approval', 'team_permission_denied');
      this.registrations.push({ attachmentId: body.attachmentId, signalSeq: body.signalSeq, approvedRootId: body.approvedRootId,
        wrongRunApprovalRejected: true });
    });
    const body = {
      workers: config.workers, playwrightVersion: config.version, packageVersion: '0.1.0',
      scenarioId: null, scenarioRevision: null,
      projects: [{ project: input.project, kernelMajor: 152, mode: 'agilelynx', envSpec: input.spec }],
    };
    const control = await scope.registerRun(body);
    const primary = await scope.registerRun(body);
    for (const created of [control, primary]) {
      assert(created.approvedRoots.length === 1 && created.approvedRoots[0].kind === 'root' &&
        created.approvedRoots[0].path === input.approved, 'fixture must approve exactly the dedicated synthetic root');
    }
    assert(control.id !== primary.id && control.approvedRoots[0].approvedRootId !== primary.approvedRoots[0].approvedRootId,
      'fixture approvals are not run-specific');
    this.otherApproval = control.approvedRoots[0].approvedRootId;
    await bindFixtureRun(this, input.project, { client: scope, scope, id: primary.id, team: true,
      approvals: primary.approvedRoots, nextSeq: 0, accepting: true });
    const target = join(dirname(input.runFile), 'run.tmp');
    await writeFile(target, JSON.stringify(primary), { flag: 'wx', mode: 0o600 });
    await rename(target, input.runFile);
  }

  async onEnd(result) {
    const start = performance.now();
    const value = await super.onEnd(result);
    const reporterEndMs = performance.now() - start;
    await writeFile(fixtureInputs().reporterFile, JSON.stringify({ reporterEndMs, registrations: this.registrations }),
      { mode: 0o600, flag: 'wx' });
    return value;
  }
}
