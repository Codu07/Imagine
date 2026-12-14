'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');
const { requestBody } = require('../src/shared/providers.cjs');
const answer = text => ({ text, calls: [], assistantMessage: { role: 'assistant', content: text } });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-naming-'));
  const store = new Store(dir), events = [];
  const service = new Service(store, { available: () => true }, e => events.push(e), { generate: async () => answer('围绕灯塔与失踪信件展开悬疑情节。'), ...options });
  service.saveProvider({ name: 'mock', protocol: 'openai', model: 'writer', baseUrl: 'http://127.0.0.1:4189', maxTokens: 4096 });
  const novelId = store.state.novels[0].id, sessionId = store.createSession({ novelId });
  t.after(() => { service.cancelAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { store, service, events, dir, novelId, sessionId };
}
async function until(check) {
  for (let n = 0; n < 400; n++) { if (check()) return; await new Promise(r => setTimeout(r, 5)); }
  assert.fail('Timed out waiting for background work');
}
async function turn(f, extra = {}) {
  f.service.start({ novelId: f.novelId, sessionId: f.sessionId, text: '讨论灯塔下失踪的信件', ...extra });
  await until(() => !f.service.runs.size);
}
const session = f => f.store.getBook(f.novelId).sessions.find(s => s.id === f.sessionId);

test('Unnamed sessions open immediately; one successful turn names only its origin without blocking writing', async t => {
  const pending = deferred(); let input, calls = 0;
  const f = fixture(t, { generateTitle: async (p, key, context) => { calls++; input = { p, context }; return pending.promise; } });
  assert.equal(session(f).title, '新会话');
  await turn(f);
  assert.equal(f.service.runs.size, 0); assert.equal(f.service.titleJobs.size, 1);
  const other = f.store.createSession({ novelId: f.novelId, title: '手动命名' });
  const before = structuredClone(f.store.getBook(f.novelId).messages);
  pending.resolve(answer('“灯塔失踪信件”')); await until(() => !f.service.titleJobs.size);
  assert.equal(session(f).title, '灯塔失踪信件'); assert.equal(session(f).titleSource, 'generated');
  assert.equal(new Store(f.dir).getBook(f.novelId).sessions.find(s => s.id === f.sessionId).title, '灯塔失踪信件');
  assert.equal(f.store.getBook(f.novelId).activeSessionId, other);
  assert.deepEqual(f.store.getBook(f.novelId).messages, before);
  assert.equal(f.events.find(e => e.type === 'session-renamed').sessionId, f.sessionId);
  assert.equal(input.p.thinkingEnabled, false); assert.equal(input.p.model, 'writer');
  assert.deepEqual(input.context.tools, []); assert(!JSON.stringify(input.context).includes('雾并非天气'));
  await turn(f); assert.equal(calls, 1);
  await turn(f, { sessionId: other }); assert.equal(calls, 1);
});

test('Manual rename, including the literal default name, wins over a late generated title', async t => {
  const pending = deferred(); const f = fixture(t, { generateTitle: () => pending.promise });
  await turn(f);
  f.store.renameSession({ novelId: f.novelId, sessionId: f.sessionId, title: '新会话' });
  pending.resolve(answer('自动标题')); await until(() => !f.service.titleJobs.size);
  assert.equal(session(f).title, '新会话'); assert.equal(session(f).titleSource, 'manual');
  assert(!f.events.some(e => e.type === 'session-renamed'));
});

test('Failed naming stays silent and retries only on a later successful turn, at most twice across restart', async t => {
  let attempts = 0;
  const f = fixture(t, { generateTitle: async () => { attempts++; throw Error('offline'); } });
  await turn(f); await until(() => !f.service.titleJobs.size);
  assert.equal(session(f).title, '新会话'); assert.equal(attempts, 1);
  assert(!f.events.some(e => e.type === 'error'));
  f.service.store = f.store = new Store(f.dir);
  await turn(f); await until(() => !f.service.titleJobs.size);
  await turn(f); assert.equal(attempts, 2); assert.equal(session(f).autoTitleAttempts, 2);
});

test('Failed writing does not name a session; a later successful turn can retry an invalid title', async t => {
  let fail = true, count = 0;
  const f = fixture(t, { generate: async () => { if (fail) throw Error('offline'); return answer('故事回复'); }, generateTitle: async () => ++count === 1 ? answer('不合规\n解释') : answer('重返灯塔') });
  await turn(f); assert.equal(count, 0);
  fail = false; await turn(f); await until(() => !f.service.titleJobs.size); assert.equal(session(f).title, '新会话');
  await turn(f); await until(() => !f.service.titleJobs.size); assert.equal(session(f).title, '重返灯塔');
});

test('Edited branches and deleted projects cannot receive stale titles; shutdown aborts naming', async t => {
  const pending = deferred(); const f = fixture(t, { generateTitle: () => pending.promise });
  await turn(f);
  const user = f.store.getBook(f.novelId).messages.find(m => m.sessionId === f.sessionId && m.role === 'user');
  const edited = f.store.startMessage({ novelId: f.novelId, sessionId: f.sessionId, editMessageId: user.id, text: '改成沙漠冒险', runId: 'edited' });
  f.store.failMessage(f.novelId, edited, 'cancelled', '测试取消');
  pending.resolve(answer('旧灯塔标题')); await until(() => !f.service.titleJobs.size);
  assert.equal(session(f).title, '新会话');
  let signal; const pending2 = deferred();
  f.service.generateTitle = (_p, _k, _c, options) => { signal = options.signal; return pending2.promise; };
  await turn(f); f.service.deleteNovel(f.novelId); assert(signal.aborted);
  pending2.resolve(answer('不应写入')); await until(() => !f.service.titleJobs.size);
  assert.equal(f.store.state.novels[0].sessions.find(s => s.id === f.sessionId).title, '新会话');
  const g = fixture(t, { generateTitle: (_p,_k,_c,{signal}) => new Promise((_resolve,reject) => signal.addEventListener('abort',()=>reject(signal.reason),{once:true})) });
  await turn(g); g.service.cancelAll(); await until(() => !g.service.titleJobs.size); assert.equal(session(g).title,'新会话');
});

test('Title payload has no tools for either protocol; normal Agent requests retain tools', () => {
  for (const protocol of ['openai','anthropic']) {
    const p = { protocol, model:'writer', baseUrl:'http://localhost:1234' }, context = { system:'Name conversation', messages:[{role:'user',content:'story'}] };
    assert(requestBody(p,context).tools.length);
    const body = requestBody(p,{...context,tools:[]}); assert(!('tools' in body)); assert(!('tool_choice' in body));
  }
});

test('Actual HTTP title request uses selected model and leaves conversations and project files untouched', async t => {
  const requests=[];
  const server=http.createServer((req,res)=>{let text='';req.on('data',d=>text+=d);req.on('end',()=>{const body=JSON.parse(text);requests.push(body);res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:body.tools?'我们讨论了灯塔下的秘密。':'灯塔下的秘密'}}]}));});});
  await new Promise(r=>server.listen(0,'127.0.0.1',r)); t.after(()=>server.close());
  const {generate}=require('../src/shared/providers.cjs');const f=fixture(t,{generate,generateTitle:generate});
  f.service.saveProvider({name:'local',protocol:'openai',model:'actual-writer',baseUrl:'http://127.0.0.1:'+server.address().port,maxTokens:4096});
  const docs=structuredClone(f.store.getBook(f.novelId).documents);
  await turn(f); await until(()=>!f.service.titleJobs.size);
  assert.equal(session(f).title,'灯塔下的秘密');assert.equal(requests.length,2);
  assert.equal(requests[1].model,'actual-writer');assert(!requests[1].tools);
  assert.deepEqual(f.store.getBook(f.novelId).documents,docs);
  assert.equal(f.store.getBook(f.novelId).messages.filter(m=>m.sessionId===f.sessionId).length,2);
});
