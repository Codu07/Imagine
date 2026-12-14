'use strict';
// Measures serialized driver traffic, not Android CPU / disk / physical input.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {novel}=require('../src/shared/domain.cjs');
class Driver {
  constructor(){this.rows=new Map();this.reset();}
  reset(){this.stats={queries:0,readBytes:0,commitBytes:0,changedRows:0};}
  async open(){}
  async query(q){
    this.stats.queries++;
    let rows=[...this.rows.values()].filter(r=>r.table===q.table&&(q.id===undefined||r.id===q.id)&&(q.owner===undefined||r.owner===q.owner)&&(q.sessionId===undefined||r.value.sessionId===q.sessionId)&&(q.status===undefined||r.value.status===q.status)&&(q.prefix===undefined||r.id.startsWith(q.prefix))&&(q.before===undefined||r.position<q.before)).sort((a,b)=>a.position-b.position);
    if(q.descending)rows.reverse();if(q.limit)rows=rows.slice(0,q.limit);
    const values=rows.map(r=>{const value={...r.value};for(const key of q.omit||[]){if(key==='content')value.contentLength=value.content?.length||0;if(key.includes('.')){const [p,f]=key.split('.');value[p]={...value[p]};delete value[p][f];}else delete value[key];}return {...r,value};});
    const json=JSON.stringify(values);this.stats.readBytes+=Buffer.byteLength(json);return JSON.parse(json);
  }
  async commit({guard,ops}){
    const row=guard&&this.rows.get('novels:'+guard.id),version=row?.version||0;
    if(guard&&version!==guard.version)throw Error('CAS conflict');
    this.stats.commitBytes+=Buffer.byteLength(JSON.stringify(ops));this.stats.changedRows+=ops.length;
    for(const op of ops){const key=op.table+':'+op.id;if(op.delete)this.rows.delete(key);else this.rows.set(key,JSON.parse(JSON.stringify({...op,version:op.table==='novels'?version+1:1})));}
    if(guard&&!ops.some(o=>o.table==='novels'&&o.id===guard.id))this.rows.set('novels:'+guard.id,{...row,version:version+1});
  }
}
function sample(){
  const b=novel('固定性能样本','');b.id='work';b.createdAt='2026-10-02T00:00:00Z';b.sessions=[];b.messages=[];b.agentRuns=[];b.history=[];
  b.documents=Array.from({length:100},(_,i)=>({id:'doc'+i,path:`正文/${i}.md`,kind:'manuscript',title:'章节'+i,content:'风穿过树林。'.repeat(200),revision:1}));
  for(let i=0;i<12;i++){
    const sid='session'+i,mid='message'+i;
    b.sessions.push({id:sid,title:'会话'+i,createdAt:'2026-10-02T00:00:00Z'});
    b.messages.push({id:mid,sessionId:sid,role:'user',text:'写作'+i,status:'done'});
    b.agentRuns.push({id:mid,messageId:mid,sessionId:sid,protocol:'openai',rounds:1,transcript:[{role:'user',content:'写作'+i},{role:'assistant',content:'已完成'}],steps:[{text:'已完成',calls:[],observed:b.documents,assistantMessage:{role:'assistant',content:'已完成'}}],observed:b.documents,receipts:{}});
  }
  b.activeSessionId=b.sessions[0].id;return b;
}
async function measure(root,book){
  const {Repository}=require(path.join(root,'src/shared/repository.cjs'));const driver=new Driver(),repo=new Repository(driver);await repo.open();await repo.importBook(book);const report={};
  for(const [name,method,args] of [
    ['renameSession','renameSession',{novelId:book.id,sessionId:'session0',title:'新的名称'}],
    ['createSession','createSession',{novelId:book.id,title:'新建'}],
    ['selectSession','selectSession',{novelId:book.id,sessionId:'session1'}],
  ]){driver.reset();const start=performance.now();await repo.invoke(book.id,method,args);report[name]={...driver.stats,elapsedMs:+(performance.now()-start).toFixed(2)};}
  const after=(await repo.book(book.id)).book;
  if(JSON.stringify(after.documents)!==JSON.stringify(book.documents)||JSON.stringify(after.messages)!==JSON.stringify(book.messages))throw Error('Data changed during lightweight operations');
  return report;
}
(async()=>{
  const root=path.resolve(__dirname,'..'),book=sample(),baseline=process.argv[2];
  const report={date:'2026-10-02',data:{sessions:12,documents:100,charactersPerDocument:book.documents[0].content.length,sha256:crypto.createHash('sha256').update(JSON.stringify(book)).digest('hex')},nativeDevice:false,note:'Generated fixture; in-memory row driver records serialized bridge traffic. Timings are host JavaScript only, not Android latency.',before:baseline?await measure(path.resolve(baseline),structuredClone(book)):null,after:await measure(root,structuredClone(book))};
  fs.writeFileSync(path.join(root,'spec/validation/android-alignment-traffic.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
