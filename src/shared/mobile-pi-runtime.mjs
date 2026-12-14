import { Agent } from '@earendil-works/pi-agent-core';
import { AssistantMessageEventStream, createInitialSystemMessage, getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { wireContext } from './pi-wire.mjs';
import { zeroUsage, reportedUsage, contextBudget } from './pi-usage-common.mjs';
import session from './mobile-pi-session.cjs';
import toolModule from './mobile-pi-tools.cjs';
import providers from './providers.cjs';
import config from './provider-config.js';
const { branch, append, initialize, assertWritable, project, repair } = session;
const fields = ['sessions', 'piEntries', 'messages', 'agentRuns'];
const optionsFor = run => ({ sessionId: run.sessionId, fields });
const sessionOf = (b, id) => b.sessions.find(s => s.id === id);
function promptFor(template, book, meta) {
  return template.replace('{{WORK_METADATA}}', () => JSON.stringify({ 作品名: book.title })) +
    (meta.styleGuide ? '\n\n# 文章风格指引（当前会话首次发送时的 style.md 快照）\n\n' + meta.styleGuide : '');
}
// Portable implementation of Pi 1.1.0's text-only chars/4 estimator. A parity
// test compares every supported role against the installed Coding Agent SDK.
export function estimateTokens(m) {
  let chars = 0;
  if (m.role === 'assistant') for (const c of m.content || []) chars += c.type === 'text' ? c.text.length : c.type === 'thinking' ? c.thinking.length : c.type === 'toolCall' ? c.name.length + JSON.stringify(c.arguments).length : 0;
  else chars = typeof m.content === 'string' ? m.content.length : (m.content || []).reduce((n,c) => n + (c.type === 'text' ? c.text.length : 0), 0);
  if (m.role === 'system') { for (const s of Object.values(m.sections || {})) if (s) chars += s.length; if (m.toolsAdded) chars += JSON.stringify(m.toolsAdded).length; }
  return Math.ceil(chars / 4);
}
function estimate(messages) { const system = getCurrentSystemMessage(messages); return (system ? estimateTokens(system) : 0) + messages.filter(m => m.role !== 'system').reduce((n,m) => n + estimateTokens(m), 0); }
function usageOf(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.imagineUsage?.complete && !['error','aborted'].includes(m.stopReason)) return m.usage.totalTokens + messages.slice(i + 1).reduce((n,m) => n + estimateTokens(m),0);
  }
  return estimate(messages);
}
export function statelessBudget(provider,context) { return contextBudget(provider,estimate([createInitialSystemMessage(context.system,context.tools||[]),...context.messages]),modelFor(provider)); }
function modelFor(provider) { return { id: provider.model, name: provider.model, provider: 'imagine-' + provider.id,
  api: provider.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions', baseUrl: provider.baseUrl,
  reasoning: config.thinkingEnabled(provider), input: ['text'], contextWindow: provider.contextTokens || providers.DEFAULT_CONTEXT_TOKENS,
  maxTokens: provider.maxTokens || 8192, cost: zeroUsage().cost }; }
function transcript(book, meta) { return branch(book,meta).filter(e => e.type === 'message' && e.message.role !== 'system').map(e => e.message); }
export async function start(owner, input, provider) {
  let { novelId, sessionId, text, documentId, retryMessageId, editMessageId } = input;
  const b = await owner.repo.get('novels',novelId); sessionId ||= b.activeSessionId;
  assertWritable(await owner.repo.get('sessions',sessionId));
  if (retryMessageId) {
    const old = await owner.repo.get('messages',retryMessageId);
    if (old?.sessionId !== sessionId) throw new Error('找不到重试消息'); text = old.text;
    if ((await owner.repo.get('runs',retryMessageId))?.protocol !== provider.protocol) throw new Error('继续执行需使用相同 API 协议');
  }
  const run = { novelId, sessionId, documentId, id: crypto.randomUUID(), attemptId: crypto.randomUUID(), provider: structuredClone(provider),
    controller: new AbortController(), seq: 0, text: '', reasoning: '', phase: '准备', stopStatus: 'cancelled' };
  run.messageId = await owner.repo.mutate(novelId, s => {
    const book = s.state.novels[0], meta = sessionOf(book,sessionId);
    assertWritable(meta);
    if (meta.piHasConversation && !book.piEntries.length) throw new Error('Pi 会话历史缺失，不能用展示记录代替模型历史');
    session.validateEntries(book.piEntries.map(r=>r.entry));
    const frozenStyle = book.piEntries.find(r=>r.entry.customType==='imagine.style')?.entry.data;
    if (frozenStyle) meta.styleGuide = frozenStyle.text;
    initialize(meta); repair(book,meta);
    if (editMessageId) {
      const entry = branch(book,meta).find(e => e.type === 'custom' && e.customType === 'imagine.turn' && e.data.messageId === editMessageId);
      if (!entry) throw new Error('找不到原消息的 Pi 分支，不能编辑重发');
      meta.piLeafId = entry.parentId;
    }
    const mid = s.startMessage({ novelId,sessionId,text,documentId,retryMessageId,editMessageId,runId: run.id });
    // startMessage replaces the draft at its savepoint; reacquire references.
    const next = s.state.novels[0], saved = sessionOf(next,sessionId), accepted = next.messages.find(m => m.id === mid);
    if (!(next.piEntries || []).some(r => r.sessionId === sessionId && r.entry.customType === 'imagine.style')) append(next,saved,{ type:'custom',customType:'imagine.style',data:{ text:saved.styleGuide ?? null } });
    if (retryMessageId) append(next,saved,{type:'custom',customType:'imagine.attempt',data:{messageId:mid,runId:run.attemptId}});
    else append(next,saved,{type:'custom',customType:'imagine.turn',data:{messageId:mid,runId:run.id,text:accepted.text,context:accepted.context,protocol:provider.protocol}});
    saved.piHasConversation = true; saved.piNeedsRecovery = true; project(next,saved,true);
    return mid;
  },undefined,{sessionId,fields:[...fields,'documents','messageRevisions']});
  run.id = run.messageId;
  owner.active = run;
  if (owner.pendingCancelStatus) { run.stopStatus = owner.pendingCancelStatus; run.controller.abort(); }
  owner.notify(run,'start'); run.promise = execute(owner,run,!!retryMessageId); return run.messageId;
}
async function execute(owner,run,retry) {
  const {signal} = run.controller;
  const timer = setTimeout(() => { run.stopStatus = 'failed'; run.controller.abort(); },owner.limits.totalMs);
  let agent, completed = false, rounds = 0, tools = 0, lastPartial = 0, persist = Promise.resolve(), persistError;
  const check = () => { if (persistError) throw persistError; if (signal.aborted) throw new Error(run.stopStatus === 'failed' ? '请求超时' : '生成已停止'); };
  const save = fn => owner.repo.mutate(run.novelId,s => { const b=s.state.novels[0],meta=sessionOf(b,run.sessionId); fn(b,meta); project(b,meta,true); },undefined,optionsFor(run));
  const checkpoint = () => {
    if (Date.now()-lastPartial<800) return; lastPartial=Date.now();
    const fragment={text:run.text,reasoning:run.reasoning,attemptId:run.attemptId};
    persist=persist.then(()=>owner.repo.set('drafts','partial:'+run.id,fragment)).catch(e=>{persistError=e;run.controller.abort();});
  };
  const abort = () => agent?.abort(); signal.addEventListener('abort',abort,{once:true});
  try {
    check();
    const b=(await owner.repo.load(run.novelId,optionsFor(run))).book, meta=sessionOf(b,run.sessionId);
    const model=modelFor(run.provider), savedMessages=transcript(b,meta);
    const piTools=toolModule.declarations.map(d=>({...d,label:d.name,execute:async(callId,args,toolSignal)=>{
      check(); toolSignal?.throwIfAborted();
      run.phase='执行 '+d.name; owner.notify(run,'tool-start',{callId});
      let result;
      try { result=await owner.repo.invoke(run.novelId,'executePiTool',run.novelId,run.messageId,{id:callId,name:d.name,arguments:args}); }
      catch(e) { persistError=e;run.controller.abort();throw e; }
      owner.notify(run,'tool',{call:{id:callId,name:d.name,arguments:JSON.stringify(args)},receipt:result.details});
      return result;
    }}));
    agent = new Agent({ initialState:{systemPrompt:promptFor(owner.prompt,b,meta),messages:savedMessages,tools:piTools,model},toolExecution:'sequential',
      streamFn(_model,context,options={}) {
        const stream=new AssistantMessageEventStream();
        void (async()=>{
          const m={role:'assistant',api:model.api,provider:model.provider,model:model.id,content:[],usage:zeroUsage(),timestamp:Date.now(),stopReason:'stop'};
          const round=new AbortController(), abortRound=()=>round.abort();
          signal.addEventListener('abort',abortRound,{once:true}); options.signal?.addEventListener('abort',abortRound,{once:true});
          const roundTimer=setTimeout(abortRound,owner.limits.roundMs);let raw={};
          const finishUsage=()=>{ const r=reportedUsage(raw,run.provider.protocol);m.usage=r.complete?r.usage:zeroUsage();m.imagineUsage={complete:r.complete,reported:r.reported,...(!r.complete&&r.reported?{partial:r.usage}:{})};run.contextStreaming=false; };
          try {
            check(); if (options.signal?.aborted) round.abort();
            if (++rounds>owner.limits.maxRounds) throw new Error('达到模型调用轮次上限，可继续执行');
            run.round=rounds;run.phase='模型生成';run.text='';run.reasoning='';run.contextStreaming=true;owner.notify(run,'round');
            const result=await owner.generate(run.provider,null,wireContext(context,run.provider),{
              signal:round.signal,fetchImpl:owner.transport.fetchFor(run.provider,run.attemptId),budget:contextBudget(run.provider,usageOf(context.messages),model),
              onUsage:u=>{raw=u;}, onText:delta=>{if(!signal.aborted){run.text+=delta;owner.notify(run,'delta');checkpoint();}},
              onReasoning:delta=>{if(!signal.aborted){run.reasoning+=delta;owner.notify(run,'delta');checkpoint();}},
            });
            raw=result.usage||raw;check();if(round.signal.aborted)throw new Error('单轮请求超时');
            const seen=new Set(); const calls=(result.calls||[]).map(c=>{
              if (!c.id || seen.has(c.id) || ['__proto__','constructor','prototype'].includes(c.id)) throw new Error('模型返回重复或缺失的工具调用 ID');
              seen.add(c.id);return {type:'toolCall',id:c.id,name:c.name,arguments:JSON.parse(c.arguments)};
            });
            // Count every requested call, including unknown or invalid tools.
            if (tools + calls.length > owner.limits.maxTools) throw new Error('达到工具调用上限，可继续执行');
            tools += calls.length;
            m.content=[...(result.reasoning?[{type:'thinking',thinking:result.reasoning}]:[]),...(result.text?[{type:'text',text:result.text}]:[]),...calls];
            m.stopReason=calls.length?'toolUse':'stop';m.imagineNative={protocol:run.provider.protocol,model:run.provider.model,message:result.assistantMessage};finishUsage();
            stream.push({type:'done',reason:m.stopReason,message:m});stream.end(m);
          } catch(e) {
            if(e.interrupted)run.transportInterrupted=true;
            m.stopReason=signal.aborted?'aborted':'error';m.errorMessage=round.signal.aborted&&!signal.aborted?'单轮请求超时':e.message;
            m.content=[...(run.reasoning?[{type:'thinking',thinking:run.reasoning}]:[]),...(run.text?[{type:'text',text:run.text}]:[])];finishUsage();
            stream.push({type:'error',reason:m.stopReason,error:m});stream.end(m);
          } finally {clearTimeout(roundTimer);signal.removeEventListener('abort',abortRound);options.signal?.removeEventListener('abort',abortRound);}
        })();return stream;
      },
      afterToolCall:async context=>({isError:context.result.isError === true || context.isError}),
      beforeToolCall:async context=>{
        check();
        // Repeated IDs would otherwise accidentally reuse an unrelated receipt.
        const receipts=await owner.repo.driver.query({table:'tool_receipts',id:JSON.stringify([run.id,context.toolCall.id])});
        if (receipts.length) { run.limitError=new Error('模型重复使用了工具调用 ID');run.controller.abort();throw run.limitError; }
        return undefined;
      },
    });
    run.piAgent=agent;
    agent.subscribe(async e=>{
      if (e.type==='message_end') {
        await persist; if (persistError) throw persistError;
        await save((book,s)=>{
          if(e.message.imagineUsage?.partial)append(book,s,{type:'usage',kind:'imagine.partial-response',provider:e.message.provider,model:e.message.model,usage:e.message.imagineUsage.partial,note:'供应商未返回完整用量'});
          append(book,s,{type:'message',message:e.message});
        });
        if(e.message.role==='assistant') {run.text='';run.reasoning='';await owner.repo.remove('drafts','partial:'+run.id);}
        owner.notify(run,'step');
      }
    });
    const accepted=b.messages.find(m=>m.id===run.messageId);
    const currentBranch=branch(b,meta),turnIndex=currentBranch.findLastIndex(e=>e.customType==='imagine.turn');
    const hasUser=currentBranch.slice(turnIndex+1).some(e=>e.message?.role==='user');
    await agent.prompt(retry&&hasUser?'继续完成上一条用户任务。已完成的文件修改保留。先核对未知或失败调用涉及的文件，不要重复已完成修改。':providers.userContent(accepted));
    await agent.waitForIdle();check();
    const last=agent.state.messages.findLast(m=>m.role==='assistant');
    if (!last||last.stopReason!=='stop') throw new Error(last?.errorMessage||'模型未正常完成回复');
    await save((book,s)=>{append(book,s,{type:'custom',customType:'imagine.outcome',data:{status:'done'}});s.piNeedsRecovery=false;});
    await owner.repo.remove('drafts','partial:'+run.id);completed=true;owner.notify(run,'done');
  } catch(error) {
    await persist;
    const status=persistError||run.limitError?'failed':signal.aborted?run.stopStatus:error.interrupted||run.transportInterrupted?'interrupted':'failed';
    const message=(persistError?'本地保存失败：'+persistError.message:(run.limitError||error).message)+'。已完成修改保留，可继续执行或回滚。';
    try {
      await save((book,s)=>{repair(book,s);append(book,s,{type:'custom',customType:'imagine.outcome',data:{status,error:message}});s.piNeedsRecovery=false;});
      await owner.repo.set('drafts','partial:'+run.id,{text:run.text,reasoning:run.reasoning,attemptId:run.attemptId});
    } catch(e) {owner.notify(run,'error',{message:'执行记录保存失败：'+e.message});}
    owner.notify(run,'error',{message});
  } finally {
    clearTimeout(timer);signal.removeEventListener('abort',abort);delete run.piAgent;
    if(owner.active===run)owner.active=null;owner.notify(run,'idle');if(completed&&!signal.aborted)void owner.nameSession(run);
  }
}
export async function contextUsage(owner,input,provider) {
  if(!provider)return null;
  const live=owner.active?.novelId===input.novelId&&owner.active.sessionId===input.sessionId?owner.active:null;
  provider=live?.provider||provider;
  const version=(await owner.repo.driver.query({table:'novels',id:input.novelId}))[0]?.version,key=input.novelId+':'+input.sessionId;
  owner.contextCache??=new Map();let cached=owner.contextCache.get(key);
  if(!cached||cached.version!==version||cached.provider!==provider) {
    const b=(await owner.repo.load(input.novelId,{sessionId:input.sessionId,fields:['sessions','piEntries']})).book,meta=sessionOf(b,input.sessionId);
    if(meta.engine!=='pi')return null;
    const documents=await owner.repo.driver.query({table:'documents',owner:b.id,omit:['content']});
    const frozen=b.piEntries.find(r=>r.entry.customType==='imagine.style')?.entry.data;
    let style=frozen ? frozen.text : meta.styleGuide;
    if(style===undefined){const d=documents.find(r=>r.value.path==='style.md');style=d?(await owner.repo.get('documents',d.id)).content:null;}
    const messages=[createInitialSystemMessage(promptFor(owner.prompt,b,{...meta,styleGuide:style}),toolModule.declarations),...transcript(b,meta)];
    const totals={input:0,output:0,cacheRead:0,cacheWrite:0,total:0};let incompleteResponses=0;
    for(const r of b.piEntries.filter(e=>e.sessionId===meta.id)) {
      const m=r.entry.message;
      if(m?.role==='assistant'){for(const k of ['input','output','cacheRead','cacheWrite'])totals[k]+=m.usage?.[k]||0;if(!m.imagineUsage?.complete)incompleteResponses++;}
      if(r.entry.type==='usage') for(const k of ['input','output','cacheRead','cacheWrite'])totals[k]+=r.entry.usage?.[k]||0;
    }
    totals.total=totals.input+totals.output+totals.cacheRead+totals.cacheWrite;
    cached={version,provider,tokens:usageOf(messages),totals,incompleteResponses,documents:documents.map(r=>r.value)};
    owner.contextCache.set(key,cached);if(owner.contextCache.size>4)owner.contextCache.delete(owner.contextCache.keys().next().value);
  }
  let extra=0;
  if(live?.contextStreaming)extra=estimateTokens({role:'assistant',content:[{type:'text',text:live.text},{type:'thinking',thinking:live.reasoning}]});
  else if(!live&&String(input.draft||'').trim())extra=estimateTokens({role:'user',content:providers.userContent({text:String(input.draft).trim(),context:{当前文件路径:cached.documents.find(d=>d.id===input.documentId)?.path||null}})});
  return {...contextBudget(provider,cached.tokens+extra,modelFor(provider)),totals:cached.totals,incompleteResponses:cached.incompleteResponses,source:'pi-portable'};
}
