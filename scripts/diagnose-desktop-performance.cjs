'use strict';
// Run with: node_modules/.bin/electron scripts/diagnose-desktop-performance.cjs <library.json-or-sqlite> <report.json> [source-root-or-app.asar]
// Reads the source library once. All writes and session changes use a disposable copy.
// Reports contain counts/timings only; manuscript text and provider credentials are not exported.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { pathToFileURL } = require('node:url');
const root = path.resolve(process.argv[4] || path.join(__dirname, '..'));
const { Store } = require(path.join(root, 'src/main/store.cjs'));
const { Service } = require(path.join(root, 'src/main/service.cjs'));
const { ProjectFiles } = require(path.join(root, 'src/main/project-files.cjs'));
const { ProjectWatch } = require(path.join(root, 'src/main/project-watch.cjs'));
const input = process.argv[2], output = process.argv[3];
if (!input || !output) throw new Error('Expected source library.json and output report.json');
if (path.resolve(input) === path.resolve(output)) throw new Error('Output must differ from the source');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-perf-'));
app.setPath('userData', path.join(temp, 'electron'));
protocol.registerSchemesAsPrivileged([{ scheme: 'imagine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const bytes = value => Buffer.byteLength(JSON.stringify(value ?? null));
const round = n => Math.round(n * 10) / 10;
const stats = samples => {
  const sorted = [...samples].sort((a, b) => a - b);
  return { n: samples.length, medianMs: round(sorted[Math.floor(sorted.length / 2)]), p95Ms: round(sorted[Math.ceil(sorted.length * .95) - 1]), minMs: round(sorted[0]), maxMs: round(sorted.at(-1)), samplesMs: samples.map(round) };
};
const measure = (fn, count = 5) => {
  fn(); const samples = [];
  for (let i = 0; i < count; i++) { const start = performance.now(); fn(); samples.push(performance.now() - start); }
  return stats(samples);
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let window, store;
app.whenReady().then(async () => {
  app.setAccessibilitySupportEnabled(true);
  let raw, snapshot;
  if (input.endsWith('.sqlite')) {
    const { StateDatabase } = require('../src/main/state-database.cjs');
    const database = new StateDatabase(path.resolve(input), { readOnly: true });
    try { snapshot = database.load(); raw = JSON.stringify(snapshot); } finally { database.close(); }
  } else { raw = fs.readFileSync(path.resolve(input), 'utf8'); snapshot = JSON.parse(raw); }
  if (!Array.isArray(snapshot?.novels)) throw new Error('Expected full library data; use library.sqlite for a migrated library');
  const sourceFiles = ['package.json', 'src/main/store.cjs', 'src/main/state-database.cjs', 'src/main/service.cjs', 'src/main/project-watch.cjs', 'src/main/project-files.cjs', 'src/shared/clone.cjs', 'src/shared/domain.cjs', 'src/shared/providers.cjs', 'src/renderer/app.js', 'src/renderer/style.css'].filter(file => fs.existsSync(path.join(root, file)));
  const sourceHashes = () => Object.fromEntries(sourceFiles.map(file => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
  const report = { capturedAt: new Date().toISOString(), sourceRoot: root, sourceHashes: sourceHashes(), snapshotHash: createHash('sha256').update(raw).digest('hex'), appVersion: require(path.join(root, 'package.json')).version, electron: process.versions.electron, platform: process.platform, arch: process.arch, libraryBytes: Buffer.byteLength(raw) };
  report.books = snapshot.novels.map((b, index) => ({ index, bytes: bytes(b), sessions: b.sessions.length, messages: b.messages.length, documents: b.documents.length, runs: b.agentRuns?.length || 0, history: b.history.length, fields: Object.fromEntries(['documents', 'messages', 'history', 'agentRuns', 'messageRevisions'].map(k => [k, bytes(b[k])])), runFields: Object.fromEntries(['transcript', 'steps', 'receipts'].map(k => [k, (b.agentRuns || []).reduce((sum, r) => sum + bytes(r[k]), 0)])) }));
  // Bypass startup migration/recovery, which could otherwise write original project paths.
  store = Object.create(Store.prototype);
  store.state = snapshot; store.file = path.join(temp, 'library.json'); store.journal = path.join(temp, 'file-transaction.json');
  store.projects = new ProjectFiles(temp); store.projectErrors = new Map(); store.syncErrors = new Map();
  for (const p of store.state.providers) p.encryptedKey = null;
  for (const b of store.state.novels) {
    for (const m of b.messages) if (m.status === 'running') m.status = 'interrupted';
    const custom = !!b.projectPath;
    delete b.projectPath;
    const localRoot = store.projects.root(b.id);
    if (custom) { b.projectPath = localRoot; store.projects.roots.set(b.id, localRoot); }
    for (const d of b.documents) store.projects.write(b.id, d.path, d.content);
  }
  if (typeof Store.prototype.publicView === 'function') {
    fs.writeFileSync(path.join(temp, 'library.json'), JSON.stringify(store.state), { mode: 0o600 });
    store = new Store(temp);
  } else { store.persist(store.state); store.saveProjectMetadata(); }
  const service = new Service(store, { available: () => true });
  const heavy = store.state.novels.reduce((a, b) => bytes(a) > bytes(b) ? a : b);
  const heavyId = heavy.id;
  const sessions = heavy.sessions.map((s, index) => ({ index, id: s.id, messageCount: heavy.messages.filter(m => m.sessionId === s.id).length }));
  const largestSession = sessions.reduce((a, b) => a.messageCount > b.messageCount ? a : b);
  const activeSession = heavy.activeSessionId;
  const docId = heavy.documents[0]?.id;
  report.main = {};
  report.main.selectedStateBytes = bytes(service.state({ novelId: heavyId, sessionId: largestSession.id, documentId: docId }));
  report.main.cloneHeavyBook = measure(() => store.getBook(heavyId));
  report.main.publicState = measure(() => service.state());
  report.main.selectSession = measure(() => store.selectSession({ novelId: heavyId, sessionId: activeSession }));
  if (sessions.length > 1) {
    let selection = 0;
    report.main.selectSessionChange = measure(() => store.selectSession({ novelId: heavyId, sessionId: sessions[(selection++) % 2].id }));
  }
  report.main.newSessionThenSelect = measure(() => { const sessionId = store.createSession({ novelId: heavyId }); store.selectSession({ novelId: heavyId, sessionId }); }, 3);
  report.main.contextBySession = sessions.map(s => ({ index: s.index, messageCount: s.messageCount, ...measure(() => service.contextUsage({ novelId: heavyId, sessionId: s.id, documentId: docId, draft: '性能诊断草稿' }), 3) }));
  const emptyId = store.createSession({ novelId: heavyId });
  report.main.contextEmptySession = measure(() => service.contextUsage({ novelId: heavyId, sessionId: emptyId, documentId: docId, draft: '性能诊断草稿' }));
  const tiny = store.state.novels.find(b => b.id !== heavyId);
  if (tiny) report.main.selectTinyBook = measure(() => store.selectSession({ novelId: tiny.id, sessionId: tiny.sessions[0].id }));
  // Instrument the unmodified watch.sync path without starting timers or native watchers.
  const watch = Object.create(ProjectWatch.prototype);
  Object.assign(watch, { store, notify: () => {}, errors: new Map() });
  report.main.watchAllProjectsNoChanges = measure(() => { for (const b of store.state.novels.filter(b => !b.deletedAt)) watch.sync(b.id); });
  report.main.syncHeavyProjectNoChanges = measure(() => store.syncProject(heavyId));
  const calls = {};
  for (const name of ['getBook', 'persist', 'saveProjectMetadata']) {
    const original = store[name];
    store[name] = function (...args) { const start = performance.now(); try { return original.apply(this, args); } finally { (calls[name] ??= []).push(performance.now() - start); } };
  }
  let start = performance.now(); store.selectSession({ novelId: heavyId, sessionId: activeSession });
  report.main.selectBreakdown = { totalMs: round(performance.now() - start), parts: Object.fromEntries(Object.entries(calls).map(([k, v]) => [k, stats(v)])) };
  for (const k of Object.keys(calls)) delete calls[k];
  start = performance.now(); watch.sync(heavyId);
  report.main.watchHeavyBreakdown = { totalMs: round(performance.now() - start), parts: Object.fromEntries(Object.entries(calls).map(([k, v]) => [k, stats(v)])) };
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(path.resolve(output), JSON.stringify(report, null, 2) + '\n');
  console.log('Main-process timings:', JSON.stringify(report.main));
  const ipcTimes = {};
  const handlers = { getState: input => service.state(input), contextUsage: input => service.contextUsage(input), selectSession: input => store.selectSession(input), createSession: input => store.createSession(input),
    getRunDetails: input => store.getRunDetails(input), getDocument: input => store.getDocument(input) };
  for (const [name, fn] of Object.entries(handlers)) ipcMain.handle('imagine:' + name, (_event, input) => {
    const start = performance.now();
    try { return { ok: true, value: fn(input) }; } catch (error) { return { ok: false, error: error.message }; }
    finally { (ipcTimes[name] ??= []).push(performance.now() - start); }
  });
  protocol.handle('imagine', request => {
    const name = new URL(request.url).pathname.slice(1) || 'index.html';
    if (!['index.html', 'provider-config.js', 'app.js', 'layout.js', 'appearance.js', 'dropdown.js', 'markdown.js', 'vendor/markdown-it.min.js', 'style.css', 'icon.png'].includes(name)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(path.join(root, name === 'provider-config.js' ? 'src/shared/provider-config.js' : 'src/renderer/' + name)).href);
  });
  window = new BrowserWindow({ show: false, width: 1480, height: 960, webPreferences: { preload: path.join(root, 'src/preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const js = code => window.webContents.executeJavaScript(code);
  await window.loadURL('imagine://app/');
  for (let i = 0; i < 100; i++) { if (await js('!!state')) break; await delay(100); }
  await delay(500);
  await js(`globalThis.perfCounts = {}; for (const name of ['renderBooks','renderMessages','renderDocument','conversationHTML','reconcileMessages','markdown']) { const original = window[name]; window[name] = function (...args) { const start = performance.now(); try { return original.apply(this, args); } finally { const item = perfCounts[name] ||= {calls:0, ms:0}; item.calls++; item.ms += performance.now()-start; } }; } void 0;`);
  report.renderer = { note: 'Hidden isolated Electron window; timings end after JS/DOM update, not guaranteed physical display paint. Original source, real snapshot, no model requests.' };
  const remoteMeasure = async (code, count = 3) => {
    const values = [];
    for (let i = 0; i < count; i++) values.push(await js(`(async () => { const start = performance.now(); ${code}; return performance.now()-start; })()`));
    return stats(values);
  };
  report.renderer.getStateIpc = await remoteMeasure('await api.getState()');
  report.renderer.switchLargest = await remoteMeasure(`await switchSession(${JSON.stringify(heavyId)},${JSON.stringify(largestSession.id)})`);
  report.renderer.largestSession = { index: largestSession.index, messageCount: largestSession.messageCount };
  await js('perfCounts = {}');
  report.renderer.renderLargestAgain = await remoteMeasure('render()');
  report.renderer.renderBreakdown = await js('perfCounts');
  report.renderer.dom = await js(`({totalElements:document.querySelectorAll('*').length, messageElements:$('#messages').querySelectorAll('*').length, collapsedActivity:document.querySelectorAll('.agent-activity:not([open])').length})`);
  report.renderer.switchActive = await remoteMeasure(`await switchSession(${JSON.stringify(heavyId)},${JSON.stringify(activeSession)})`);
  if (sessions.length > 1) {
    const alternateId = sessions.find(s => s.id !== largestSession.id).id;
    report.renderer.switchBetweenSessions = await remoteMeasure(`await switchSession(${JSON.stringify(heavyId)}, activeSessionId === ${JSON.stringify(largestSession.id)} ? ${JSON.stringify(alternateId)} : ${JSON.stringify(largestSession.id)})`, 20);
  }
  report.renderer.newSession = await remoteMeasure(`const id = await api.createSession({novelId:${JSON.stringify(heavyId)}}); await switchSession(${JSON.stringify(heavyId)},id,{selected:true}); $('#prompt').focus()`, 10);
  await js(`switchSession(${JSON.stringify(heavyId)},${JSON.stringify(largestSession.id)})`);
  await delay(600);
  ipcTimes.contextUsage = [];
  report.renderer.typing = await js(`new Promise(resolve => {
    const started=performance.now(), gaps=[], handlerTimes=[]; let last=started, frames=0, inputCount=0, done=false;
    const frame=now=>{ gaps.push(now-last); last=now; frames++; if(!done) requestAnimationFrame(frame); }; requestAnimationFrame(frame);
    const timer=setInterval(()=>{ const t=performance.now(); $('#prompt').value+='测'; $('#prompt').dispatchEvent(new Event('input',{bubbles:true})); handlerTimes.push(performance.now()-t); inputCount++; if(performance.now()-started>=2500){ clearInterval(timer); done=true; resolve({durationMs:performance.now()-started,inputCount,frames,maxFrameGapMs:Math.max(...gaps),maxInputHandlerMs:Math.max(...handlerTimes)}); } },50);
  })`);
  await delay(600);
  report.renderer.typing.contextCalls = ipcTimes.contextUsage.length;
  report.renderer.typing.contextMainMs = round(ipcTimes.contextUsage.reduce((a, b) => a + b, 0));
  report.renderer.typing.note = 'Synthetic DOM input every 50 ms; does not validate native keyboard/Chinese IME latency.';
  // Schedule outside Electron's main thread so blocking work cannot hide input arrival delays.
  // insertText traverses the browser/renderer boundary; it does not emulate an OS IME.
  const inputCase = async (sessionId, counters) => {
    await js(`switchSession(${JSON.stringify(heavyId)},${JSON.stringify(sessionId)})`);
    await delay(500);
    await js(`$('#prompt').value=''; $('#prompt').focus(); globalThis.nativeInputTimes=[];
      globalThis.recordPerfInput=()=>nativeInputTimes.push(Date.now());
      $('#prompt').addEventListener('input',recordPerfInput);
      ${counters ? '' : "$('#prompt').removeEventListener('input',updateContextUsage);"} void 0;`);
    const arrivals = [], injections = [];
    const timer = counters ? setInterval(() => { for (const b of store.state.novels.filter(b => !b.deletedAt)) watch.sync(b.id); }, 3000) : null;
    const beforeCalls = ipcTimes.contextUsage.length;
    await new Promise((resolve, reject) => {
      const worker = new Worker(`const {parentPort}=require('node:worker_threads'); const start=Date.now(); for(let i=0;i<84;i++) setTimeout(()=>parentPort.postMessage({scheduledAt:start+(i+1)*50}), (i+1)*50);`, { eval: true });
      worker.on('message', event => { arrivals.push({ ...event, deliveredAt: Date.now() }); injections.push(window.webContents.insertText('x')); });
      worker.on('error', reject); worker.on('exit', code => code ? reject(new Error('Input scheduler failed')) : resolve());
    });
    await Promise.all(injections); await delay(300);
    if (timer) clearInterval(timer);
    const received = await js(`$('#prompt').removeEventListener('input',recordPerfInput); $('#prompt').addEventListener('input',updateContextUsage); nativeInputTimes`);
    const summarize = values => { const sorted=[...values].sort((a,b)=>a-b); return { count:sorted.length, medianMs:sorted[Math.floor(sorted.length/2)], p95Ms:sorted[Math.floor(sorted.length*.95)], maxMs:sorted.at(-1), over16ms:sorted.filter(n=>n>16).length, over50ms:sorted.filter(n=>n>50).length }; };
    return { scheduledInputs: arrivals.length, receivedInputs: received.length, mainQueueDelay: summarize(arrivals.map(a=>a.deliveredAt-a.scheduledAt)), inputDelay: received.length === arrivals.length ? summarize(received.map((time,i)=>time-arrivals[i].scheduledAt)) : null, contextCalls:ipcTimes.contextUsage.length-beforeCalls };
  };
  report.renderer.browserInput = { note: '84 insertText inputs scheduled by a worker every 50 ms; background scan enabled at 3 s intervals for normal cases. Control removes context input listener and periodic scan only in the disposable harness. No native IME or physical display measurement.' };
  report.renderer.browserInput.activeNormal = await inputCase(activeSession, true);
  report.renderer.browserInput.longNormal = await inputCase(largestSession.id, true);
  report.renderer.browserInput.longControl = await inputCase(largestSession.id, false);
  report.sourceStableDuringRun = JSON.stringify(report.sourceHashes) === JSON.stringify(sourceHashes());
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(path.resolve(output), JSON.stringify(report, null, 2) + '\n');
  console.log('Renderer timings:', JSON.stringify(report.renderer));
  console.log('Saved aggregate report:', path.resolve(output));
}).catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(() => {
  if (window && !window.isDestroyed()) window.destroy();
  store?.close?.();
  fs.rmSync(temp, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
