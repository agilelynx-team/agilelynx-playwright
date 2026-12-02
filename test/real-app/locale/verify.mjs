import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { AgilelynxError, AppClient, chromium } from '@agilelynx/playwright';
import { launchdHasExited, witnessLaunchd } from '../macos-launchd-witness.mjs';

const load = (name) => import(new URL(name, import.meta.resolve('@agilelynx/playwright')));
const { loadEnvSpec } = await load('env-spec.js');
const { startBodyFor } = await load('session.js');
const { ScopedClient } = await load('scoped-client.js');
const { errorFromBody } = await load('errors.js');
const { applyContextLayer, installPageReplay } = await load('layers.js');
const { readDiscovery } = await load('discovery.js');
const exec = promisify(execFile);
const config = fileURLToPath(new URL('./personal.config.ts', import.meta.url));
const note = (check, fields) => console.log(JSON.stringify({ check, ...fields }));
const alive = (child) => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
const launch = (bin, args, options) => {
  const child = spawn(bin, args, options);
  const exit = new Promise((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', (code) => resolve(code));
  });
  return { child, exit };
};

async function eventually(read, label, ms = 5000) {
  const end = performance.now() + ms;
  do {
    const value = await read();
    if (value) return value;
    await delay(80);
  } while (performance.now() < end);
  throw Error(label);
}

async function stop(process_, { signal = true } = {}) {
  if (!process_) return null;
  if (signal && alive(process_.child)) process_.child.kill('SIGTERM');
  const code = await Promise.race([process_.exit, delay(9000, undefined, { ref: false })]);
  if (code !== undefined) return code;
  if (alive(process_.child)) process_.child.kill('SIGKILL');
  return process_.exit;
}

function cdpOrigin(endpoint) {
  assert(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(endpoint), 'invalid owned CDP endpoint');
  return endpoint;
}

async function closed(origin) {
  try {
    const response = await fetch(origin, { signal: AbortSignal.timeout(1800), redirect: 'error' });
    await response.body?.cancel();
    return false;
  } catch (error) { return error.cause?.code === 'ECONNREFUSED'; }
}

const expected = (language, second) => ({
  languages: second ? [language, second] : [language],
  header: second ? `${language},${second};q=0.9` : language,
});

async function scenario(scratch, label, locale, fields) {
  const path = join(scratch, `case-${label}.env.json`);
  await writeFile(path, JSON.stringify({ ...fields, name: label, kernelMajor: 152,
    ...(locale === undefined ? {} : { locale }) }), { mode: 0o600 });
  return { path, locale };
}

function siteFixture() {
  const requests = new Map();
  const site = createServer((request, response) => {
    const entries = requests.get(request.url);
    if (!entries || request.method !== 'GET') return response.writeHead(404).end();
    entries.push(request.headers['accept-language']);
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
      .end('<!doctype html><title>Locale response</title>');
  });
  return {
    site,
    page(origin) {
      const path = '/locale/' + randomUUID();
      requests.set(path, []);
      return { url: origin + path, headers: () => requests.get(path) };
    },
  };
}

async function readPrefs(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function seedPrefs(root, id, selected) {
  assert(/^[0-9a-f-]{36}$/i.test(id), 'unexpected app profile ID');
  const profile = join(root, 'desktop', 'local', 'profiles', id);
  assert.equal(await realpath(profile), profile, 'fixture profile must stay inside the private root');
  const directory = join(profile, 'Default');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  assert.equal(await realpath(directory), directory);
  const path = join(directory, 'Preferences');
  await writeFile(path, JSON.stringify({ intl: { accept_languages: 'en-GB,en',
    ...(selected ? { selected_languages: 'en-GB,en' } : {}) } }), { flag: 'wx', mode: 0o600 });
  const saved = (await readPrefs(path)).intl;
  assert.equal(Object.hasOwn(saved, 'selected_languages'), selected);
  return path;
}

async function personal(options, host, data, root, appOrigin, siteOrigin, site, env) {
  const client = await AppClient.connect(data);
  assert.equal(client.apiVersion, 2);
  const profiles = await client.profiles();
  const seen = new Set();
  for (const [label, selected] of [['selected', true], ['no-selection', false]]) {
    const profile = profiles.find((p) => p.name === 'Locale ' + label);
    assert(profile?.kernelMajor === 152 && !profile.running);
    const prefs = await seedPrefs(root, profile.id, selected);
    const step = async (suffix, locale, wanted) => {
      const phase = label + '-' + suffix;
      const spec = await scenario(root, phase, locale, { version: 1, profiles: [profile.name] });
      const sample = join(root, phase + '.json');
      const page = site.page(siteOrigin);
      const child = launch(options.node, [options['playwright-cli'], 'test', '-c', config], {
        env: { ...env, AGILELYNX_APP_DATA_DIR: data, AGILELYNX_ENV: spec.path,
          LOCALE_APP_ORIGIN: appOrigin, LOCALE_PROFILE_ID: profile.id, LOCALE_WITNESS: options.witness,
          LOCALE_KERNEL: options.kernel, LOCALE_HOST_PID: String(host.pid), LOCALE_PAGE_URL: page.url,
          LOCALE_TEST_OUTPUT: join(root, 'pw-' + phase), LOCALE_SAMPLE: sample,
          LOCALE_EXPECTED: JSON.stringify({ languages: wanted.languages, locale }) },
        stdio: 'ignore',
      });
      const exit = await stop(child, { signal: false });
      assert.equal(exit, 0, `installed API2 Playwright phase ${phase} failed`);
      const observed = JSON.parse(await readFile(sample, 'utf8'));
      assert.equal(observed.language, wanted.languages[0]);
      assert.deepEqual(observed.languages, wanted.languages);
      assert.deepEqual(page.headers(), [wanted.header], 'wrong header on the first document request');
      assert(!seen.has(observed.pid), 'expected a new browser for each personal launch');
      seen.add(observed.pid);
      await eventually(() => closed(cdpOrigin(observed.endpoint)), 'personal CDP remained open');
      assert((await client.profiles()).some((p) => p.id === profile.id && !p.running));
      note('personal-locale', { initialSelected: selected, phase: suffix, wireLocale: locale ?? null,
        language: observed.language, languages: observed.languages, firstHeader: wanted.header,
        requestCount: 1, cdpClosed: true, exit });
    };
    await step('ja', 'ja-JP', expected('ja-JP', 'ja'));
    await step('fr', 'fr', expected('fr'));
    await step('omitted', undefined, expected('en-GB', 'en'));
    const restored = (await readPrefs(prefs)).intl;
    assert.equal(restored.accept_languages, 'en-GB,en');
    // M152 can create the selected preference again from the restored accept preference.
    if (selected || Object.hasOwn(restored, 'selected_languages')) assert.equal(restored.selected_languages, 'en-GB,en');
    note('personal-preferences-restored', { initialSelected: selected,
      restoredLanguage: 'en-GB,en', selectedAfterBrowser: Object.hasOwn(restored, 'selected_languages') });
    if (selected) {
      await step('ja-before-edit', 'ja-JP', expected('ja-JP', 'ja'));
      const edited = await readPrefs(prefs);
      assert.equal(edited.intl.accept_languages, 'ja-JP,ja');
      edited.intl.selected_languages = 'de-DE,de';
      assert((await lstat(prefs)).isFile(), 'synthetic preference must be a plain file');
      await writeFile(prefs, JSON.stringify(edited));
      await step('omitted-after-edit', undefined, expected('de-DE', 'de'));
      assert.equal((await readPrefs(prefs)).intl.selected_languages, 'de-DE,de');
      note('personal-selection-edit-preserved', { language: 'de-DE,de' });
    }
  }
}

async function team(options, host, data, root, siteOrigin, site, appBinary) {
  const client = await AppClient.connect(data);
  const status = await client.status();
  assert(status.apiVersion === 2 && !status.capabilities?.includes('team-workspaces-v1'));
  const { port, token } = await readDiscovery(data);
  let context;
  const request = async (method, path, body, timeout = 25000) => {
    const headers = { authorization: 'Bearer ' + token, ...(context ? { 'x-agilelynx-context': context } : {}) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(timeout),
    });
    if (response.status === 204) return undefined;
    const value = await response.json();
    if (!response.ok) throw errorFromBody(value, response.status);
    return value;
  };
  const account = await request('GET', '/context');
  context = account.accountContextId;
  const workspace = (await request('GET', '/workspaces')).find(({ name }) => name === 'TW1 Fixture Team');
  const ws = '/workspaces/' + workspace.id;
  const group = (await request('GET', ws + '/groups')).items.find(({ name }) => name === 'Project A');
  const prefix = ws + '/groups/' + group.id;
  const profile = (await request('GET', prefix + '/profiles')).items.find(({ name }) => name === 'Team Locale');
  assert(profile?.kernelMajor === 152 && !profile.running && profile.stateRevision === null && profile.baselineRevision === null);
  const fields = { version: 2, workspaceId: workspace.id, groupId: group.id, profiles: [{ id: profile.id }] };
  const path = prefix + '/profiles/' + profile.id;
  const without = await scenario(root, 'negotiation', undefined, fields);
  const { spec: normalSpec } = await loadEnvSpec(without.path, root);
  await assert.rejects(() => client.workspace(normalSpec), (e) => e instanceof AgilelynxError && e.code === 'app_too_old');
  note('team-real-negotiation', { apiVersion: status.apiVersion, capabilityPresent: false, normalTeamRejected: true });

  const scope = new ScopedClient(context, workspace.id, group.id, request, 50000, 75000);
  const seen = new Set();
  const claims = new Set();
  let defaultLocale;
  for (const [label, locale] of [['default-before', undefined], ['ja', 'ja-JP'], ['fr', 'fr'], ['omitted', undefined]]) {
    const fixture = await scenario(root, 'team-' + label, locale, fields);
    const { spec } = await loadEnvSpec(fixture.path, root);
    const start = startBodyFor(spec, true);
    assert.equal(Object.hasOwn(start.runtime, 'locale'), locale !== undefined);
    assert.equal(start.runtime.locale, locale);
    const started = await scope.start(profile.id, start);
    assert(started.kernelBuild === 0 && started.chromiumVersion === '152.0.7977.140');
    assert(!seen.has(started.instanceId) && !claims.has(started.claimId) && started.stateRevision === null);
    seen.add(started.instanceId);
    claims.add(started.claimId);
    const endpoint = cdpOrigin(started.cdpEndpoint);
    const browser = await chromium.connectOverCDP(endpoint, { timeout: 9000 });
    let custody;
    let observation;
    const pageSite = site.page(siteOrigin);
    try {
      assert.equal(browser.version(), '152.0.7977.140');
      const cdp = await browser.newBrowserCDPSession();
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
      const leaders = processInfo.filter(({ type }) => type === 'browser');
      assert.equal(leaders.length, 1);
      custody = await witnessLaunchd({ witness: options.witness, app: appBinary, host: host.pid,
        browser: leaders[0].id, members: processInfo.map(({ id }) => id), kernel: options.kernel });
      await cdp.detach();
      const [browserContext, extra] = browser.contexts();
      assert(browserContext && !extra);
      await applyContextLayer(browserContext, spec);
      const replay = installPageReplay(browserContext, spec);
      const page = await browserContext.newPage();
      await replay(page);
      await page.goto(pageSite.url, { timeout: 10000 });
      assert.equal(await page.title(), 'Locale response');
      observation = await page.evaluate(() => ({ language: navigator.language, languages: [...navigator.languages] }));
      const [header, extraRequest] = pageSite.headers();
      assert(header && !extraRequest && pageSite.headers().length === 1);
      observation.header = header;
    } finally {
      await browser.close();
      const response = await request('POST', path + '/stop', { instanceId: started.instanceId, claimId: started.claimId });
      assert(response.operationId, 'expected a stop operation for this preview claim');
      const result = await eventually(async () => {
        const item = await request('GET', prefix + '/operations/' + response.operationId);
        return item.status === 'pending' ? false : item;
      }, 'Team stop operation did not complete', 15000);
      assert(result.stopped === true && result.error?.code === 'team_state_unsupported');
      await eventually(() => closed(endpoint), 'Team CDP remained open');
      if (custody) await eventually(() => launchdHasExited(options.witness, custody), 'Team launchd group did not drain');
    }
    assert(custody && observation);
    if (label === 'default-before') defaultLocale = expected('zh-CN', 'zh');
    const wanted = locale === 'ja-JP' ? expected('ja-JP','ja') : locale === 'fr' ? expected('fr') : defaultLocale;
    assert.deepEqual(observation, { language: wanted.languages[0], languages: wanted.languages, header: wanted.header });
    note('team-scoped-locale', { phase: label, wireLocale: locale ?? null, language: observation.language,
      languages: observation.languages, firstHeader: observation.header, requestCount: 1,
      newInstanceAndClaim: true, launchdJobDrained: true, cdpClosed: true, stopCode: 'team_state_unsupported' });
  }
  assert.equal(seen.size, 4);
  assert.equal(claims.size, 4);
}

async function main(options) {
  assert(process.platform === 'darwin', 'expected macOS launchd');
  const kernel = await realpath(options.kernel);
  const kernelHash = createHash('sha256').update(await readFile(kernel)).digest('hex');
  assert.equal(kernelHash, '20382e34dd1c3dd40235e803c0543c61360172b68d5eb117836e11e3424ed7d8');
  const probe = new Set((await exec(kernel, ['--polychrome-probe'], { timeout: 10000 })).stdout.trim().split(/\s+/));
  for (const field of ['brand=agilelynx','issuer-tier=dev','chrome-major=152','kernel-build=0']) assert(probe.has(field));
  const env = { ...process.env, no_proxy: '127.0.0.1,localhost', NO_PROXY: '127.0.0.1,localhost' };
  for (const key of Object.keys(env)) {
    if (key.startsWith('AGILELYNX_TEST_') || ['AGILELYNX_TEAM_LOCAL','AGILELYNX_TEAM_FIXTURE_ROOT','AGILELYNX_API_BASE',
      'AGILELYNX_APP_DATA_DIR','AGILELYNX_ENV','NODE_OPTIONS','PWDEBUG','DEBUG'].includes(key)) delete env[key];
  }
  const system = await mkdtemp(join(await realpath(tmpdir()), 'agilelynx-locale-'));
  const localApp = join(system, 'agilelynx-headless');
  const executable = await readFile(options['app-bin']);
  await writeFile(localApp, executable, { flag: 'wx', mode: 0o700 });
  assert((await readFile(localApp)).equals(executable));
  const location = siteFixture();
  let issuer;
  let graceful = false;
  const fixture = launch(process.execPath, ['--import','tsx','scripts/binding-http-fixture.ts',
    '--team-workspaces','1','--port','0','--ttl-ms','600000'], {
    cwd: options['server-dir'], env, stdio: ['ignore','pipe','ignore'],
  });
  createInterface({ input: fixture.child.stdout }).on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.fixture_version !== 'tw1-http-v1') return;
    if (event.phase === 'ready' && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(event.origin)) issuer = event.origin;
    if (event.phase === 'closed' && event.reason === 'shutdown') graceful = true;
  });

  let siteOrigin;
  try {
    await eventually(() => {
      assert(alive(fixture.child), 'fixed server exited before discovery');
      return issuer;
    }, 'no ready loopback server', 20000);
    const ready = once(location.site, 'listening');
    location.site.listen(0, '127.0.0.1');
    await ready;
    siteOrigin = 'http://127.0.0.1:' + location.site.address().port;
    for (const scope of ['personal', 'team']) {
      const root = await mkdtemp(join(system, scope + '-'));
      const data = join(root, 'desktop', 'data');
      const args = scope === 'personal'
        ? ['--profile','Locale selected','--profile','Locale no-selection']
        : ['--fixture-email','locale-consumer@example.test','--team-profile','Team Locale'];
      const app = launch(localApp, ['serve-fixture','--kernel',kernel,...args], {
        env: { ...env, AGILELYNX_TEAM_LOCAL: '1', AGILELYNX_TEAM_FIXTURE_ROOT: root, AGILELYNX_API_BASE: issuer,
          AGILELYNX_APP_DATA_DIR: data }, stdio: 'ignore',
      });
      let appOrigin;
      try {
        appOrigin = await eventually(async () => {
          assert(alive(app.child), 'fixed app exited before discovery');
          const found = await readDiscovery(data).catch((e) => {
            if (e.code === 'app_not_running') return undefined;
            throw e;
          });
          return found && `http://127.0.0.1:${found.port}`;
        }, 'no fixed app discovery', 10000);
        if (scope === 'personal') await personal(options, app.child, data, root, appOrigin, siteOrigin, location, env);
        else await team(options, app.child, data, root, siteOrigin, location, localApp);
      } finally {
        const exit = await stop(app);
        const listenerClosed = appOrigin ? await closed(appOrigin) : false;
        assert(exit === 0 && listenerClosed, 'app fixture failed to exit cleanly');
        await rm(root, { recursive: true, force: true });
        note('locale-app-cleanup', { scope, exit, listenerClosed, scratchRemoved: true });
      }
    }
  } finally {
    if (location.site.listening) await new Promise((resolve) => {
      location.site.close(resolve);
      location.site.closeAllConnections();
    });
    let accepted = false;
    if (issuer && alive(fixture.child)) {
      const response = await fetch(issuer + '/__fixture/shutdown', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(3000), redirect: 'error' })
        .catch(() => undefined);
      accepted = response?.ok === true;
      await response?.body?.cancel();
    }
    const exit = await stop(fixture, { signal: !accepted });
    const listenerClosed = issuer ? await closed(issuer) : false;
    const siteClosed = siteOrigin ? await closed(siteOrigin) : false;
    await rm(system, { recursive: true, force: true });
    note('locale-fixture-cleanup', { exit, listenerClosed, siteClosed, graceful, scratchRemoved: true });
    assert(exit === 0 && graceful && listenerClosed && siteClosed, 'locale fixture failed to shut down');
  }
  note('t5-locale-consumption-complete', { api2Cases: 8, teamScopedCases: 4, macDev: true, kernelHash });
}

const paths = ['app-bin','server-dir','kernel','witness','node','playwright-cli'];
const { values } = parseArgs({ options: Object.fromEntries(paths.map((name) => [name, { type: 'string' }])) });
assert(paths.every((key) => values[key] && isAbsolute(values[key])), 'all fixture paths must be absolute');
try { await main(values); }
catch (error) {
  console.error(error.message.split('\n')[0]);
  process.exitCode = 1;
}
