'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { fixture, start } = require('./contracts/mobile-fixture.cjs');
const { Repository } = require('../src/shared/repository.cjs');
const { MobileAgent } = require('../src/shared/mobile-agent.cjs');
const { contextFor, requestBody, contextUsage } = require('../src/shared/providers.cjs');
const prompt = 'Imagine {{WORK_METADATA}}';
const provider = { id:'p',name:'test',protocol:'openai',baseUrl:'https://example.com',model:'test',maxTokens:1024,contextTokens:512000 };
const result = text => ({text,reasoning:'',calls:[],assistantMessage:{role:'assistant',content:text}});
const transport = { fetchFor: () => null };
const delay = () => new Promise(r => setTimeout(r,0));
async function turn(agent,id,sessionId,text,extra={}) {
  const mid = await agent.start({novelId:id,sessionId,text,...extra},provider);
  await agent.active.promise; return mid;
}
test('mobile light operations avoid all manuscript/history/run reads and do not rewrite payloads', async () => {
  const {repo,driver,id,book}=await fixture();
  await start(repo,id,book);
  const reads=[], commits=[]; const query=driver.query.bind(driver),commit=driver.commit.bind(driver);
  driver.query=async q=>{reads.push(q);return query(q);};driver.commit=async c=>{commits.push(c);return commit(c);};
  const sid=await repo.invoke(id,'createSession',{novelId:id});
  await repo.invoke(id,'renameSession',{novelId:id,sessionId:sid,title:'新名'});
  await repo.invoke(id,'selectSession',{novelId:id,sessionId:sid});
  await repo.invoke(id,'renameNovel',{novelId:id,title:'作品新名'});
  assert.ok(reads.every(q=>['novels','sessions','ui_state'].includes(q.table)),JSON.stringify(reads));
  assert.ok(commits.every(c=>c.ops.length<=2));
  assert.ok(commits.every(c=>c.ops.every(r=>['novels','sessions','ui_state'].includes(r.table))));
  assert.equal((await repo.view(id,null,null,false)).activeSessionId,sid);
});
test('scoped edits keep unrelated sessions; branch archives and transcripts persist separately after reopening', async () => {
  const {repo,driver,id,book}=await fixture();
  const agent=new MobileAgent(repo,transport,prompt,()=>{},{generate:async()=>result('回复'),generateTitle:async()=>result('标题')});
  const first=book.activeSessionId;
  const original=await turn(agent,id,first,'旧问题');
  const other=await repo.invoke(id,'createSession',{novelId:id,title:'另一个'});
  await turn(agent,id,other,'其他对话');
  const replacement=await turn(agent,id,first,'改写的问题',{editMessageId:original});
  const reopened=new Repository(driver);await reopened.open();
  const b=(await reopened.book(id)).book;
  assert.ok(b.messages.some(m=>m.sessionId===other&&m.text==='其他对话'));
  assert.ok(!b.messages.some(m=>m.id===original));
  assert.ok(b.messages.some(m=>m.id===replacement));
  assert.equal(b.messageRevisions.length,1);
  assert.equal(b.messageRevisions[0].messages[0].text,'旧问题');
  assert.equal((await reopened.get('novels',id)).messageRevisions,undefined);
  const run=b.agentRuns.find(r=>r.messageId===replacement);
  assert.ok(!JSON.stringify(run.transcript).includes('旧问题'));
  assert.ok(!JSON.stringify(run.transcript).includes('其他对话'));
  assert.equal((await reopened.get('runs',run.id)).transcript,undefined);
  const branch=require('../src/shared/mobile-pi-session.cjs').branch(b,b.sessions.find(s=>s.id===first));
  assert.ok(branch.some(e=>e.message?.role==='user'));
  assert.doesNotMatch(JSON.stringify(branch),/旧问题|其他对话/);
  assert.match(JSON.stringify(b.piEntries),/旧问题/);
  await reopened.set('drafts','session:'+first,{content:'草稿'});
  const beforeDocs=b.documents;
  await reopened.invoke(id,'deleteSession',{novelId:id,sessionId:first});
  const after=(await reopened.book(id)).book;
  assert.deepEqual(after.documents,beforeDocs);
  assert.ok(after.messages.every(m=>m.sessionId===other));
  assert.equal(after.messageRevisions.length,0);
  assert.equal(await reopened.get('drafts','session:'+first),undefined);
  const transcriptRows=await driver.query({table:'run_transcripts',owner:id});
  assert.ok(transcriptRows.every(row=>after.agentRuns.some(r=>r.id===row.value.runId)));
});
test('v1 embedded transcripts and branches migrate atomically and survive a failed commit', async()=>{
  const {repo,driver,id,book}=await fixture();
  const mid=await start(repo,id,book);
  const r=await repo.get('runs',mid), meta=(await driver.query({table:'novels',id}))[0];
  const legacy={...r,transcript:[{role:'user',content:'旧版原始上下文'}]};
  await driver.commit({guard:{id,version:meta.version},ops:[
    {table:'runs',id:mid,owner:id,position:0,value:legacy},
    {table:'novels',id,owner:'',position:0,value:{...meta.value,messageRevisions:[{sessionId:book.activeSessionId,editedMessageId:'old',timestamp:'time',messages:[],agentRuns:[]}]}}
  ]});
  await repo.remove("ui_state", "storage:" + id);
  driver.fail=true; await assert.rejects(new Repository(driver).open(),/磁盘满/);driver.fail=false;
  assert.equal((await repo.get('runs',mid)).transcript[0].content,'旧版原始上下文');
  const next=new Repository(driver);await next.open();await next.open();
  const b=(await next.book(id)).book;
  assert.equal(b.agentRuns[0].transcript[0].content,'旧版原始上下文');
  assert.equal(b.messageRevisions.length,1);assert.equal(b.messages[0].status,'interrupted');
});
test('mobile Pi context cache uses portable SDK accounting and avoids history reads per keystroke',async()=>{
  const {repo,driver,id,book}=await fixture();
  const agent=new MobileAgent(repo,transport,prompt,()=>{},{generate:async()=>result('回答')});
  await turn(agent,id,book.activeSessionId,'过去的输入');
  for(const protocol of ['openai','anthropic']){
    const p={...provider,protocol}; const documentId=book.documents[0].id;
    const actual=await agent.contextUsage({novelId:id,sessionId:book.activeSessionId,documentId,draft:'新的问题😀'},p);
    assert.equal(actual.source,'pi-portable');assert.ok(actual.inputTokens>0);assert.equal(actual.incompleteResponses,1);
    const reads=[];const query=driver.query.bind(driver);driver.query=async q=>{reads.push(q);return query(q);};
    const larger=await agent.contextUsage({novelId:id,sessionId:book.activeSessionId,documentId,draft:'再输入'.repeat(100)},p);
    driver.query=query;assert.ok(reads.every(q=>q.table==='novels'));assert.ok(larger.inputTokens>actual.inputTokens);
  }
});
test('new sessions auto-name, manual rename wins over delayed title, and style.md freezes on first send',async()=>{
  const {repo,id}=await fixture();
  const sid=await repo.invoke(id,'createSession',{novelId:id});
  const docId=await repo.invoke(id,'createFile',{novelId:id,path:'style.md',content:'简洁文风'});
  let resolveTitle,seenContext;
  const agent=new MobileAgent(repo,transport,prompt,()=>{},{generate:async(p,k,c)=>{seenContext=c;return result('完成');},generateTitle:()=>new Promise(r=>resolveTitle=r)});
  await turn(agent,id,sid,'请写');
  while(!resolveTitle)await delay();
  assert.match(seenContext.system,/简洁文风/);
  await repo.invoke(id,'renameSession',{novelId:id,sessionId:sid,title:'手动名称'});
  const doc=await repo.get('documents',docId);
  await repo.invoke(id,'editDocument',{novelId:id,documentId:docId,expectedRevision:doc.revision,content:'华丽文风'});
  resolveTitle(result('自动标题'));while(agent.titleJobs.size)await delay();
  assert.equal((await repo.get('sessions',sid)).title,'手动名称');
  await turn(agent,id,sid,'接着写');assert.match(seenContext.system,/简洁文风/);assert.doesNotMatch(seenContext.system,/华丽文风/);
  const sid2=await repo.invoke(id,'createSession',{novelId:id});agent.generateTitle=async()=>result('新的标题');
  await turn(agent,id,sid2,'另一段');
  for(let i=0;i<100&&(await repo.get('sessions',sid2)).titleSource!=='generated';i++)await delay();
  assert.equal((await repo.get('sessions',sid2)).title,'新的标题');assert.match(seenContext.system,/华丽文风/);
});
test('context replay omits duplicate transcripts and document observations, while full recovery retains them',async()=>{
  const {repo,driver,id,book}=await fixture();
  const mid=await start(repo,id,book);
  const observed=book.documents.map(d=>({...d,content:'大文稿'.repeat(10000)}));
  await repo.invoke(id,'saveAssistantStep',id,mid,result('历史回复'),observed);
  await repo.invoke(id,'finishRun',id,mid,'历史回复');
  const reads=[];const query=driver.query.bind(driver);driver.query=async q=>{reads.push(q);return query(q);};
  const replay=(await repo.contextBook(id,book.activeSessionId)).book;
  assert.equal(replay.agentRuns[0].transcript,undefined);
  assert.equal(replay.agentRuns[0].steps[0].observed,undefined);
  assert.ok(!reads.some(q=>q.table==='run_transcripts'));
  assert.equal((await repo.run(mid)).steps[0].observed[0].content,observed[0].content);
  reads.length=0;await new Repository(driver).open();
  assert.ok(!reads.some(q=>['runs','run_steps','run_transcripts','tool_receipts'].includes(q.table)));
});
test('background interruption during startup cancels before any model request',async()=>{
  const {repo,id,book}=await fixture();
  const mutate=repo.mutate.bind(repo);let release,entered;
  const started=new Promise(r=>entered=r);
  repo.mutate=async(...args)=>{entered();await new Promise(r=>release=r);return mutate(...args);};
  let requests=0;
  const agent=new MobileAgent(repo,transport,prompt,()=>{},{generate:async()=>{requests++;return result('不可发出');}});
  const starting=agent.start({novelId:id,sessionId:book.activeSessionId,text:'开始'},provider);
  await started;void agent.cancel('interrupted');repo.mutate=mutate;release();
  await starting;await agent.active.promise;
  assert.equal(requests,0);
  assert.equal((await repo.book(id)).book.messages[0].status,'interrupted');
});
test('a failed tool validation rolls back its savepoint before storing the failure receipt',async()=>{
  const {repo,id,book}=await fixture();
  const doc=book.documents[0],mid=await start(repo,id,book);
  const before=(await repo.book(id)).book;
  const receipt=await repo.invoke(id,'executeTool',id,mid,{id:'collision',name:'Write',arguments:JSON.stringify({file_path:doc.path.replace('.md','.MD'),content:'冲突内容'})},book.documents);
  assert.equal(receipt.success,false);assert.match(receipt.error,/大小写冲突/);
  const after=(await repo.book(id)).book;
  assert.deepEqual(after.documents,before.documents);assert.deepEqual(after.history,before.history);
  assert.equal(after.agentRuns[0].receipts.collision.success,false);
});
