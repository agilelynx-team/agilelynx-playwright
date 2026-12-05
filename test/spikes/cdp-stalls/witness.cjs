// Preload for the synthetic CDP suites only. Write protocol structure, never payloads.
const { spawn: spawnOriginal } = require('node:child_process');
const { createHash } = require('node:crypto');
const { openSync, writeSync } = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const { join } = require('node:path');

const output = process.env.AGILELYNX_CDP_WITNESS_DIR;
const modules = process.env.AGILELYNX_CDP_WITNESS_MODULES;
if (output && modules) {
  const core = join(modules, 'playwright-core');
  if (require(join(core, 'package.json')).version !== '1.64.1') throw new Error('Use the locked Playwright peer');
  const { ws } = require(join(core, 'lib', 'utilsBundle.js'));
  const fd = openSync(join(output, `${process.pid}.jsonl`), 'wx', 0o600);
  const name = process.argv[process.argv.indexOf('--project') + 1];
  const project = ['basic', 'crash', 'fresh', 'popups'].includes(name) ? name : undefined;
  let writable = true;
  const record = (event, details = {}) => {
    if (!writable) return;
    try {
      const worker = process.env.TEST_WORKER_INDEX;
      writeSync(fd, JSON.stringify({ ms: Date.now(), pid: process.pid, worker, event, ...details }) + '\n');
    } catch { writable = false; }
  };
  const tag = value => typeof value === 'string' && value.length
    ? createHash('sha256').update(value).digest('hex').slice(0, 16) : undefined;
  const endpoint = value => {
    if (typeof value !== 'string') return undefined;
    try {
      const url = new URL(value);
      if (url.protocol === 'ws:' && url.hostname === '127.0.0.1' && url.pathname.startsWith('/devtools/browser/'))
        return tag(url.port + url.pathname);
    } catch { /* another transport */ }
    return undefined;
  };
  const route = value => {
    if (value === 'about:blank') return 'blank';
    try {
      const url = new URL(value);
      if (['localhost', '127.0.0.1'].includes(url.hostname) && ['/', '/popup', '/target', '/popped'].includes(url.pathname))
        return url.pathname;
    } catch { /* no committed document */ }
    return undefined;
  };
  const lifecycle = new Set(['init', 'DOMContentLoaded', 'load', 'networkIdle', 'networkAlmostIdle']);
  const events = new Set([
    'Page.frameNavigated', 'Page.frameDetached', 'Page.lifecycleEvent', 'Page.domContentEventFired', 'Page.loadEventFired',
    'Runtime.executionContextCreated', 'Runtime.executionContextDestroyed', 'Runtime.executionContextsCleared',
    'Target.attachedToTarget', 'Target.detachedFromTarget', 'Target.targetDestroyed', 'Target.targetCrashed', 'Inspector.targetCrashed',
  ]);
  const sockets = new WeakMap();
  let nextSocket = 0;
  function socketFor(socket) {
    const previous = sockets.get(socket);
    if (previous) return previous;
    const browser = endpoint(socket.url);
    if (!browser) return undefined;
    const value = { browser, socket: ++nextSocket, pending: new Map() };
    sockets.set(socket, value);
    return value;
  }
  function frame(value) {
    if ((typeof value !== 'string' && !Buffer.isBuffer(value)) || value.length > 2 * 1024 * 1024) return undefined;
    try { return JSON.parse(value); } catch { return undefined; }
  }
  function sent(connection, message) {
    if (!Number.isSafeInteger(message?.id) || typeof message.method !== 'string' ||
        !/^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/.test(message.method)) return;
    const args = message.params;
    const checksMedia = /^Runtime\.(evaluate|callFunctionOn)$/.test(message.method) &&
      JSON.stringify(args ?? {}).includes('(prefers-color-scheme: dark)');
    const details = { id: message.id, method: message.method, session: tag(message.sessionId),
      phase: checksMedia ? 'media-check' : undefined };
    connection.pending.set(message.id, details);
    record('send', { socket: connection.socket, ...details });
  }
  function received(connection, message) {
    if (Number.isSafeInteger(message?.id)) {
      const details = connection.pending.get(message.id);
      if (!details) return;
      connection.pending.delete(message.id);
      record('receive', { socket: connection.socket, ...details, error: Boolean(message.error) });
      return;
    }
    if (!events.has(message?.method)) return;
    const p = message.params ?? {};
    const document = p.frame ?? p.context?.auxData ?? {};
    record('lifecycle', { socket: connection.socket, method: message.method,
      session: tag(p.sessionId ?? message.sessionId), parentSession: tag(message.sessionId),
      target: tag(p.targetInfo?.targetId ?? p.targetId), frame: tag(document.frameId ?? document.id ?? p.frameId),
      context: Number.isSafeInteger(p.context?.id ?? p.executionContextId) ? p.context?.id ?? p.executionContextId : undefined,
      defaultContext: p.context?.auxData?.isDefault === true || undefined,
      targetType: ['page', 'iframe', 'tab'].includes(p.targetInfo?.type) ? p.targetInfo.type : undefined,
      waiting: typeof p.waitingForDebugger === 'boolean' ? p.waitingForDebugger : undefined,
      route: route(document.url ?? p.targetInfo?.url), lifecycle: lifecycle.has(p.name) ? p.name : undefined });
  }

  const send = ws.prototype.send;
  ws.prototype.send = function (data, ...args) {
    const connection = socketFor(this);
    if (connection) sent(connection, frame(data));
    return send.call(this, data, ...args);
  };
  const emit = ws.prototype.emit;
  ws.prototype.emit = function (event, ...args) {
    if (['open', 'message', 'close', 'error'].includes(event)) {
      const connection = socketFor(this);
      if (connection) {
        if (event === 'message') received(connection, frame(args[0]));
        else record(`socket-${event}`, { socket: connection.socket, browser: connection.browser,
          code: event === 'close' && Number.isSafeInteger(args[0]) ? args[0] : undefined,
          pending: event === 'close' ? [...connection.pending.values()] : undefined });
      }
    }
    return emit.call(this, event, ...args);
  };

  // A high-level marker separates waiting for an execution context from a sent CDP command.
  const { chromium } = require(join(core, 'index.js'));
  const connect = chromium.connectOverCDP;
  const contexts = new WeakSet();
  const pages = new WeakMap();
  const pagePrototypes = new WeakSet();
  let nextPage = 0;
  function observePage(page) {
    const seen = pages.get(page);
    if (seen !== undefined) return seen;
    const id = ++nextPage;
    pages.set(page, id);
    record('page-observed', { page: id, route: route(page.url()) });
    for (const event of ['load', 'domcontentloaded', 'close', 'crash']) {
      page.on(event, () => record(`page-${event}`, { page: id, route: route(page.url()) }));
    }
    return id;
  }
  function observeEvaluation(page) {
    const prototype = Object.getPrototypeOf(page);
    if (pagePrototypes.has(prototype)) return;
    pagePrototypes.add(prototype);
    const evaluate = prototype.evaluate;
    prototype.evaluate = function (fn, ...args) {
      if ((typeof fn !== 'function' && typeof fn !== 'string') || !String(fn).includes('(prefers-color-scheme: dark)'))
        return evaluate.call(this, fn, ...args);
      const id = observePage(this);
      record('media-evaluate-start', { page: id, route: route(this.url()) });
      const promise = evaluate.call(this, fn, ...args);
      void promise.then(
        () => record('media-evaluate-end', { page: id, ok: true }),
        () => record('media-evaluate-end', { page: id, ok: false }),
      );
      return promise;
    };
  }
  chromium.connectOverCDP = async function (...args) {
    record('connect-cdp-start');
    let browser;
    try {
      browser = await connect.apply(this, args);
      record('connect-cdp-end', { ok: true });
    } catch (error) {
      record('connect-cdp-end', { ok: false });
      throw error;
    }
    for (const context of browser.contexts()) {
      if (contexts.has(context)) continue;
      contexts.add(context);
      for (const page of context.pages()) {
        observePage(page);
        observeEvaluation(page);
      }
      context.on('page', observePage);
    }
    return browser;
  };

  require('node:child_process').spawn = function (command, args, ...options) {
    const child = spawnOriginal.call(this, command, args, ...options);
    if (!Array.isArray(args)) return child;
    const browser = args.includes('--remote-debugging-port=0') && args.some(arg => arg.includes('agilelynx-cdp-'));
    const script = args.find(arg => arg.endsWith('/@playwright/test/cli.js'));
    if (!browser && !script) return child;
    record('spawn', { child: child.pid, kind: browser ? 'chromium' : 'test-child' });
    child.once('exit', (code, signal) => record('child-exit', { child: child.pid, code, signal }));
    if (browser && child.stderr) {
      let buffered = '';
      const onData = data => {
        buffered = (buffered + data.toString()).slice(-1024);
        const browserId = endpoint(/DevTools listening on (ws:\/\/[^\s]+)\s/.exec(buffered)?.[1]);
        if (!browserId) return;
        record('browser-endpoint', { child: child.pid, browser: browserId });
        child.stderr.off('data', onData);
      };
      child.stderr.on('data', onData);
    }
    return child;
  };
  syncBuiltinESMExports();
  record('process-start', { parent: process.ppid, project });
  process.once('exit', code => record('process-exit', { code }));
}
