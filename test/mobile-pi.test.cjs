'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {fixture}=require('./contracts/mobile-fixture.cjs');
const {Repository}=require('../src/shared/repository.cjs');
const {MobileAgent}=require('../src/shared/mobile-agent.cjs');
const pi=require('../src/shared/mobile-pi-session.cjs');
const {unzipSync}=require('fflate');
const prompt=fs.readFileSync(path.join(__dirname,'../prompts/writing-agent.md'),'utf8');
const provider={id:'p',name:'test',protocol:'openai',baseUrl:'https://example.com',model:'test',maxTokens:1024,contextTokens:512000};
const call=(id,name,args)=>({id,name,arguments:JSON.stringify(args)});
function result(calls=[],text='完成',usage={prompt_tokens:1000,completion_tokens:100,prompt_tokens_details:{cached_tokens:200}}){return {text,reasoning:'中文思考',calls,usage,assistantMessage:{role:'assistant',content:text,...(calls.length?{tool_calls:calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:c.arguments}}))}:{})}};}
function agentFor(f,generate,options={},emit=()=>{}){return new MobileAgent(f.repo,{fetchFor:()=>null},prompt,emit,{generate,generateTitle:async()=>result([],'标题'),...options});}
async function run(f,agent,input={}){const mid=await agent.start({novelId:f.id,sessionId:f.book.activeSessionId,text:'请写作',...input},provider);await agent.active.promise;const b=(await f.repo.book(f.id)).book;return {mid,b,user:b.messages.find(m=>m.id===mid)};}
test('Pi executes six tools with atomic multi-edit, exact tool history and text-only prompt',async()=>{
 const f=await fixture();let n=0,context;
 const a=agentFor(f,async(p,k,c)=>{context=c;assert.match(c.system,/小说创作助理/);assert.deepEqual(c.tools.map(t=>t.name).sort(),['edit','find','grep','ls','read','write']);
  if(++n===1)return result([call('w','write',{path:'正文/新章.md',content:'甲在海边。乙在山中。'})]);
  if(n===2)return result([call('e','edit',{path:'正文/新章.md',edits:[{oldText:'甲',newText:'林舟'},{oldText:'乙',newText:'沈照'}]})]);
  if(n===3)return result([call('r','read',{path:'正文/新章.md'}),call('l','ls',{path:'正文'}),call('f','find',{pattern:'**/*.md'}),call('g','grep',{pattern:'林舟',literal:true})]);
  return result();});
 const {b,user}=await run(f,a);assert.equal(user.status,'done',user.error);assert.equal(n,4);assert.equal(b.documents.at(-1).content,'林舟在海边。沈照在山中。');assert.equal(b.history.length,2);assert.equal(context.messages.filter(m=>m.role==='tool').length,6);
 assert.ok(b.piEntries.some(r=>r.entry.message?.role==='toolResult'));assert.ok(b.agentRuns[0].steps.every(s=>!s.observed));
 const usage=await a.contextUsage({novelId:f.id,sessionId:f.book.activeSessionId},provider);assert.deepEqual(usage.totals,{input:3200,output:400,cacheRead:800,cacheWrite:0,total:4400});
});
test('edit collisions and unsafe paths return errors without changing any document or version',async()=>{
 const f=await fixture();let n=0;
 const a=agentFor(f,async()=>++n===1?result([call('w','write',{path:'资料/a.md',content:'一二三'})]):n===2?result([
  call('e','edit',{path:'资料/a.md',edits:[{oldText:'一二',newText:'甲'},{oldText:'二三',newText:'乙'}]}),call('hidden','write',{path:'.git/x.md',content:'x'}),call('escape','write',{path:'../x.md',content:'x'})]):result());
 const {b,user}=await run(f,a);assert.equal(user.status,'done');assert.equal(b.history.length,1);assert.equal(b.documents.at(-1).content,'一二三');
 for(const id of ['e','hidden','escape'])assert.equal(b.piEntries.find(r=>r.entry.message?.toolCallId===id).entry.message.isError,true);
});
test('write receipt recovers after missing Pi result; unknown sibling call is never replayed',async()=>{
 const f=await fixture();let n=0;const a=agentFor(f,async()=>++n===1?result([call('w','write',{path:'正文/a.md',content:'一次写入'}),call('unexecuted','write',{path:'正文/b.md',content:'不可重放'})]):result(),{},e=>{if(e.type==='tool')a.cancel('interrupted');});
 const first=await run(f,a);assert.equal(first.b.history.length,1);
 // Simulate termination after SQLite write+receipt but before canonical result.
 await f.repo.mutate(f.id,s=>{const b=s.state.novels[0],meta=b.sessions[0],rows=b.piEntries;const assistant=rows.findLast(r=>r.entry.message?.role==='assistant');b.piEntries=rows.slice(0,rows.indexOf(assistant)+1);meta.piLeafId=assistant.entry.id;meta.piNeedsRecovery=true;},undefined,{sessionId:f.book.activeSessionId,fields:['sessions','piEntries']});
 const reopened=new Repository(f.driver);await reopened.open();f.repo=reopened;
 const recovered=(await reopened.book(f.id)).book;const tools=recovered.piEntries.filter(r=>r.entry.message?.role==='toolResult').map(r=>r.entry.message);
 assert.equal(tools.find(t=>t.toolCallId==='w').isError,false);assert.equal(tools.find(t=>t.toolCallId==='unexecuted').isError,true);
 const next=agentFor(f,async(p,k,c)=>{assert.match(JSON.stringify(c.messages),/没有自动重放/);return result();});
 const done=await run(f,next,{retryMessageId:first.mid});assert.equal(done.user.status,'done');assert.equal(done.b.history.length,1);assert.ok(!done.b.documents.some(d=>d.path==='正文/b.md'));
});
test('storage failure stops the Pi tool batch before later writes',async()=>{
 const f=await fixture();const commit=f.driver.commit.bind(f.driver);f.driver.commit=async data=>{if(data.ops.some(o=>o.table==='documents'&&o.value?.path==='正文/a.md'))throw new Error('模拟磁盘满');return commit(data);};
 const a=agentFor(f,async()=>result([call('w','write',{path:'正文/a.md',content:'a'}),call('w2','write',{path:'正文/b.md',content:'b'})]));
 const {b,user}=await run(f,a);assert.equal(user.status,'failed');assert.match(user.error,/磁盘满/);assert.equal(b.history.length,0);assert.ok(!b.documents.some(d=>d.path==='正文/b.md'));
});
test('failed/truncated response never executes tools, while reported failure usage survives',async()=>{
 const f=await fixture();const a=agentFor(f,async(p,k,c,o)=>{o.onText('不完整');o.onUsage({prompt_tokens:300,completion_tokens:20});throw new Error('finish_reason=length');});
 const {b,user}=await run(f,a);assert.equal(user.status,'failed');assert.equal(b.history.length,0);assert.match(user.error,/length/);
 const usage=await a.contextUsage({novelId:f.id,sessionId:f.book.activeSessionId},provider);assert.equal(usage.totals.total,320);
});
test('round and tool budgets stop actual Pi scheduling',async()=>{
 for(const limits of [{maxRounds:1},{maxTools:1}]){const f=await fixture();let n=0;const a=agentFor(f,async()=>result([call('w'+ ++n,'write',{path:'正文/'+n+'.md',content:'有限写入'})]),limits);const {b,user}=await run(f,a);assert.equal(user.status,'failed');assert.match(user.error,/上限/);assert.equal(b.history.length,1);}
});
test('legacy sessions archive durably and reject send, rename and retry before network',async()=>{
 const f=await fixture();await f.repo.mutate(f.id,s=>{delete s.state.novels[0].sessions[0].engine;},undefined,{fields:['sessions']});
 const repo=new Repository(f.driver);await repo.open();f.repo=repo;const before=(await repo.book(f.id)).book;assert.equal(before.sessions[0].readOnly,true);
 const a=agentFor(f,async()=>{throw new Error('must not request');});await assert.rejects(run(f,a),/封存/);
 await assert.rejects(repo.invoke(f.id,'renameSession',{novelId:f.id,sessionId:f.book.activeSessionId,title:'x'}),/封存/);
 const sid=await repo.invoke(f.id,'createSession',{novelId:f.id});assert.equal((await repo.get('sessions',sid)).engine,'pi');assert.deepEqual((await repo.book(f.id)).book.documents,before.documents);
});
test('portable token estimator matches installed SDK for every supported text role',async()=>{
 const {estimateTokens:portable}=await import('../src/shared/mobile-pi-runtime.mjs'),{estimateTokens:sdk}=await import('@earendil-works/pi-coding-agent');
 for(const m of [{role:'system',content:'中文 prompt',sections:{cwd:'.'},toolsAdded:[{name:'read',parameters:{type:'object'}}]},{role:'user',content:'中文😀'},{role:'assistant',content:[{type:'text',text:'答案'},{type:'thinking',thinking:'推理😀'},{type:'toolCall',name:'write',arguments:{path:'正文/a.md',content:'正文'}}]},{role:'toolResult',content:[{type:'text',text:'已完成'}]}])assert.equal(portable(m),sdk(m));
});
test('Pi ZIP branches continue in desktop SDK and return to Android with remapped IDs',async t=>{
 const f=await fixture();let n=0;const a=agentFor(f,async()=>++n===1?result([call('w','write',{path:'正文/跨端.md',content:'手机写入'})]):result());
 const first=await run(f,a,{text:'旧问题'});await run(f,a,{text:'新问题',editMessageId:first.mid});
 const {exportProject,importProject}=await import('../src/mobile/exchange.js');const original=(await f.repo.book(f.id)).book;
 const bytes=await exportProject(original);const imported=await importProject(bytes);assert.notEqual(imported.id,original.id);assert.match(JSON.stringify(imported.piEntries),/旧问题/);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'imagine-mobile-pi-roundtrip-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const folder=path.join(dir,'project');for(const [name,data]of Object.entries(unzipSync(bytes))){const file=path.join(folder,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,data);}
 const {Store}=require('../src/main/store.cjs'),{Service}=require('../src/main/service.cjs'),{projectBackup}=require('../src/main/project-backup.cjs');const store=new Store(path.join(dir,'data'));t.after(()=>store.close());
 let seen;const service=new Service(store,{available:()=>true,encrypt:s=>s,decrypt:s=>s},()=>{},{generate:async(p,k,c)=>{seen=c;return result([],'桌面续写回复');}});
 service.saveProvider({...provider,baseUrl:'http://localhost',apiKey:'test'});const id=store.openProject(folder);await service.initialize();
 const sid=store.getBook(id).activeSessionId;await new Promise(resolve=>{service.emit=e=>{if(e.type==='idle')resolve();};service.start({novelId:id,sessionId:sid,text:'桌面接着讨论'});});
 assert.ok(seen);assert.match(JSON.stringify(seen.messages),/新问题/);assert.doesNotMatch(JSON.stringify(seen.messages),/旧问题/);
 const back=await importProject(projectBackup(service,id));assert.match(JSON.stringify(back.piEntries),/桌面续写回复/);assert.equal(back.documents.find(d=>d.path==='正文/跨端.md').content,'手机写入');
 await f.repo.importBook(back);const next={...f,id:back.id,book:back};let mobileContext;const a2=agentFor(next,async(p,k,c)=>{mobileContext=c;return result();});const done=await run(next,a2);assert.equal(done.user.status,'done',done.user.error);assert.match(JSON.stringify(mobileContext.messages),/桌面接着讨论/);
});
test('startup cancellation resumes with the original task and clean starts skip completed Pi history',async()=>{
 const f=await fixture();let release,entered;const started=new Promise(r=>entered=r),mutate=f.repo.mutate.bind(f.repo);
 f.repo.mutate=async(...args)=>{entered();await new Promise(r=>release=r);return mutate(...args);};
 const a=agentFor(f,async()=>result());const pending=a.start({novelId:f.id,sessionId:f.book.activeSessionId,text:'原始任务不能丢'},provider);
 await started;a.cancel('interrupted');f.repo.mutate=mutate;release();const mid=await pending;await a.active.promise;
 let seen;const next=agentFor(f,async(p,k,c)=>{seen=c;return result();});const done=await run(f,next,{retryMessageId:mid});assert.equal(done.user.status,'done');assert.match(JSON.stringify(seen.messages),/原始任务不能丢/);
 const reads=[],query=f.driver.query.bind(f.driver);f.driver.query=async q=>{reads.push(q);return query(q);};await new Repository(f.driver).open();assert.ok(!reads.some(q=>['pi_entries','run_steps','tool_receipts'].includes(q.table)));
});
for(const protocol of ['openai','anthropic']) test(`Android Pi ${protocol} transport preserves native reasoning history and exact usage`,async()=>{
 const f=await fixture();let n=0,first;
 const {generate}=require('../src/shared/providers.cjs');
 const p={...provider,protocol};
 const transport={fetchFor:()=>async(url,options)=>{
   const body=JSON.parse(options.body);assert.deepEqual(body.tools.map(t=>t.name||t.function.name).sort(),['edit','find','grep','ls','read','write']);
   if(++n===1){first=body;return new Response(JSON.stringify(protocol==='anthropic'?{content:[{type:'thinking',thinking:'私有推理',signature:'signed-block'},{type:'tool_use',id:'native-r',name:'read',input:{path:f.book.documents[0].path}}],stop_reason:'tool_use',usage:{input_tokens:100,output_tokens:20,cache_read_input_tokens:50,cache_creation_input_tokens:10}}:{choices:[{message:{role:'assistant',content:'读取',reasoning_content:'私有推理',tool_calls:[{id:'native-r',type:'function',function:{name:'read',arguments:JSON.stringify({path:f.book.documents[0].path})}}]},finish_reason:'tool_calls'}],usage:{prompt_tokens:100,completion_tokens:20,prompt_tokens_details:{cached_tokens:30}}}),{headers:{'content-type':'application/json'}});}
   if(protocol==='anthropic')assert.match(JSON.stringify(body.messages),/signed-block/);else assert.match(JSON.stringify(body.messages),/native-r/);
   return new Response(JSON.stringify(protocol==='anthropic'?{content:[{type:'text',text:'完成'}],stop_reason:'end_turn',usage:{input_tokens:200,output_tokens:30}}:{choices:[{message:{role:'assistant',content:'完成'},finish_reason:'stop'}],usage:{prompt_tokens:200,completion_tokens:30}}),{headers:{'content-type':'application/json'}});
 }};
 const a=new MobileAgent(f.repo,transport,prompt,()=>{},{generate});await a.start({novelId:f.id,sessionId:f.book.activeSessionId,text:'读取'},p);await a.active.promise;
 const b=(await f.repo.book(f.id)).book;assert.equal(b.messages[0].status,'done',b.messages[0].error);assert.equal(n,2);const usage=await a.contextUsage({novelId:f.id,sessionId:f.book.activeSessionId},p);assert.equal(usage.totals.total,protocol==='anthropic'?410:350);assert.equal(usage.incompleteResponses,0);assert.ok(first.max_tokens===1024||first.max_completion_tokens===1024);
});
test('canonical style remains authoritative and partial usage is an SDK-compatible separate entry',async()=>{
 const f=await fixture();const doc=await f.repo.invoke(f.id,'createFile',{novelId:f.id,path:'style.md',content:'原始风格'});let seen;
 const a=agentFor(f,async(p,k,c)=>{seen=c;return result([],'完成',{prompt_tokens:123});});await run(f,a);
 const stored=await f.repo.get('documents',doc);await f.repo.invoke(f.id,'editDocument',{novelId:f.id,documentId:doc,expectedRevision:stored.revision,content:'后来风格'});
 await f.repo.mutate(f.id,s=>{delete s.state.novels[0].sessions[0].styleGuide;},undefined,{fields:['sessions']});
 const {b,user}=await run(f,a);assert.equal(user.status,'done');assert.match(seen.system,/原始风格/);assert.doesNotMatch(seen.system,/后来风格/);
 assert.equal(b.piEntries.filter(r=>r.entry.type==='usage').length,2);assert.ok(b.piEntries.filter(r=>r.entry.message?.role==='assistant').every(r=>r.entry.message.usage.totalTokens===0));
 const usage=await a.contextUsage({novelId:f.id,sessionId:f.book.activeSessionId},provider);assert.equal(usage.totals.total,246);assert.equal(usage.incompleteResponses,2);
});
test('Pi UI projection can rebuild from canonical entries without changing manuscripts',async()=>{
 const f=await fixture();const a=agentFor(f,async()=>result());const original=await run(f,a,{text:'权威历史中的问题'});
 await f.repo.mutate(f.id,s=>{s.state.novels[0].messages=[];s.state.novels[0].agentRuns=[];},undefined,{sessionId:f.book.activeSessionId,fields:['messages','agentRuns']});
 await f.repo.recoverPi(true);const b=(await f.repo.book(f.id)).book;assert.equal(b.messages.find(m=>m.role==='user').text,'权威历史中的问题');assert.deepEqual(b.documents,original.b.documents);assert.equal(b.messages[0].status,'done');
});
