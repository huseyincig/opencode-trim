import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../index.ts';
import { processToolEvent, setupTrim } from '../src/plugin.ts';
import { parseOptions } from '../src/config.ts';
import { PRUNED } from '../src/prune.ts';
function harness(options={}) {
 let toolCb,contextCb,compactionCb;const disposed=[];
 const ctx={options,tool:{hook:async (name,fn)=>{
   assert.equal(name,'execute.after');toolCb=fn;
   return {dispose:async()=>{disposed.push(name)}};
 }},session:{hook:async(name,fn)=>{
   if(name==='context') contextCb=fn;
   else if(name==='compaction') compactionCb=fn;
   else assert.fail(`unexpected session hook ${name}`);
   return {dispose:async()=>{disposed.push(name)}};
 }}};
 return {ctx, callbacks:()=>({toolCb,contextCb,compactionCb}), disposed};
}
function sampleEvent(content) { return {status:'completed',tool:'shell',input:{command:'npm test'},result:{content,metadata:{exitCode:0,unique:'keep-me'}}}; }
test('V2 loader contract',()=>{assert.equal(plugin.id,'opencode-trim');assert.equal(typeof plugin.setup,'function')});
test('hook registration, compression, teardown',async()=>{
 const h=harness({minOutputChars:200,maxOutputLines:25,maxOutputChars:2500,minSavingsRatio:0.05});
 const stop=await plugin.setup(h.ctx);
 const {toolCb,contextCb}=h.callbacks();assert.equal(typeof toolCb,'function');assert.equal(typeof contextCb,'function');
 const e=sampleEvent([...Array.from({length:180},(_,i)=>`status ${i}`),'Tests: 180 passed'].join('\n'));
 await toolCb(e);assert.match(e.result.content,/lines omitted/);assert.equal(e.result.metadata.unique,'keep-me');
 await stop();await stop();assert.deepEqual(h.disposed,['context','execute.after']);
});
test('array content preserves attachments and metadata',()=>{
 const e=sampleEvent([{type:'text',text:'ok\n'.repeat(200)}]);
 assert.equal(processToolEvent(e,parseOptions({minOutputChars:200,maxOutputLines:25,maxOutputChars:2500,minSavingsRatio:0.05})),true);
 assert.equal(e.result.content[0].type,'text');
});
test('does not mutate tool errors/cancellations',()=>{
 const e=sampleEvent('FAIL\n'.repeat(300));e.status='error';
 const old=structuredClone(e);assert.equal(processToolEvent(e,parseOptions()),false);assert.deepEqual(e,old);
});
test('does not mutate tool output from MCP or unknown tool',()=>{
 const e=sampleEvent('ok\n'.repeat(1000));e.tool='custom-mcp-tool';
 assert.equal(processToolEvent(e,parseOptions()),false);
});
test('does not change git diffs',()=>{
 const e=sampleEvent('diff --git a b\n'.repeat(300));e.input.command='git diff';
 assert.equal(processToolEvent(e,parseOptions()),false);
});
test('no command metadata leaves untouched',()=>{
 const e=sampleEvent('ok\n'.repeat(1000));delete e.input.command;
 assert.equal(processToolEvent(e,parseOptions()),false);
});
test('mixed media remains untouched',()=>{
 const e=sampleEvent([{type:'text',text:'ok\n'.repeat(1000)},{type:'image',data:'...'}]);
 assert.equal(processToolEvent(e,parseOptions()),false);
});
test('disabled plugin registers nothing',async()=>{
 const h=harness({enabled:false});const stop=await setupTrim(h.ctx);assert.equal(h.callbacks().toolCb,undefined);
 await stop();assert.deepEqual(h.disposed,[]);
});
test('missing host hook fails without silencing it',async()=>{
 await assert.rejects(setupTrim({options:{},tool:{hook:async()=>{}},session:{}}),/requires OpenCode V2/);
});
test('partial registration rollback',async()=>{
 let dispose=0;const ctx={options:{},tool:{hook:async()=>({dispose:async()=>dispose++})},session:{hook:async()=>{throw new Error('unavailable')}}};
 await assert.rejects(setupTrim(ctx),/unavailable/);assert.equal(dispose,1);
});
test('context event output is not persisted or sent to any MCP tool',async()=>{
 const h=harness({protectRecentMessages:4,pruneAfterToolChars:10000});h.ctx.session.get=async({sessionID})=>({id:sessionID});await plugin.setup(h.ctx);
 const messages=[];
 for(let i=0;i<20;i++){
   messages.push({role:'assistant',content:[{type:'tool-call',id:`id${i}`,name:'shell',input:{command:'npm test'}}]});
   messages.push({role:'tool',content:[{type:'tool-result',id:`id${i}`,name:'shell',result:{value:'x'.repeat(1100)}}]});
 }
 const stored=structuredClone(messages);
 const outgoing=structuredClone(messages);
 await h.callbacks().contextCb({sessionID:'s1',model:{providerID:'test',id:'model'},messages:outgoing,tools:{},system:[],options:{}});
 assert.equal(outgoing[1].content[0].result.value,PRUNED);
 assert.equal(stored[1].content[0].result.value,'x'.repeat(1100));
});

// Regression: session lookup failure must fail closed (treated as child) in the context pruning path.
async function runLookupScenario(getImpl, pruneSubagents='never') {
  let contextCb;
  const session={
    hook:async(name,fn)=>{if(name==='context')contextCb=fn;return {dispose:async()=>{}}},
    context:async()=>[{id:'m-end',type:'assistant',tokens:{input:2000,output:100,reasoning:0,cache:{read:238000,write:0}}}],
  };
  if(getImpl)session.get=getImpl;
  const ctx={options:{maxTokens:'250k',pruneSubagents,protectRecentMessages:4,protectRecentTokens:1024,keepRecentToolResults:1,pruneAfterToolChars:10000,pruneMinResultChars:200,prunePreviewLines:0,tui:{enabled:false},memory:{enabled:false}},
    model:{list:async()=>({data:[{providerID:'p',id:'m',limit:{context:1000000,output:16000}}]})},
    tool:{hook:async()=>({dispose:async()=>{}})},session};
  const stop=await setupTrim(ctx);
  const msgs=[];
  for(let i=0;i<6;i++){
    msgs.push({id:`mc-${i}`,role:'assistant',content:[{type:'tool-call',id:`c-${i}`,name:'read',input:{filePath:`src/w${i}.ts`,startLine:1,endLine:100}}]});
    msgs.push({id:`mr-${i}`,role:'tool',content:[{type:'tool-result',id:`c-${i}`,name:'read',result:{type:'text',value:`// file ${i}\n`+'z'.repeat(12000)}}]});
  }
  for(let i=0;i<4;i++)msgs.push({id:`tail-${i}`,role:i%2===0?'user':'assistant',content:[{type:'text',text:`continue ${i}`}]});
  msgs.push({id:'m-end',role:'assistant',content:[{type:'text',text:'done'}]});
  await contextCb({sessionID:'ses_lookup_1',model:{providerID:'p',id:'m'},tools:{},system:[],messages:msgs});
  await stop();
  return msgs.filter(m=>m.role==='tool'&&String(m.content[0]?.result?.value??'').includes('[opencode-trim:')).length;
}
test('context pruning fails closed when session.get is missing (pruneSubagents never)',async()=>{
  assert.equal(await runLookupScenario(undefined),0);
});
test('context pruning fails closed when session.get throws (pruneSubagents never)',async()=>{
  assert.equal(await runLookupScenario(async()=>{throw new Error('lookup failed')}),0);
});
test('context pruning fails closed when session.get returns non-object',async()=>{
  assert.equal(await runLookupScenario(async()=>undefined),0);
});
test('control: confirmed root session still prunes at critical pressure',async()=>{
  assert.ok(await runLookupScenario(async({sessionID})=>({id:sessionID}))>0);
});
test('control: pruneSubagents always prunes regardless of lookup failure',async()=>{
  assert.ok(await runLookupScenario(undefined,'always')>0);
});

// Regression: compaction cleanup must clear `nativeSeeded` too, otherwise the
// next turn skips the one-shot reseed (`!nativeBySession.has && !nativeSeeded.has`)
// and loses real provider tokens until a step.ended arrives.
function compactionChannel() {
  const queue: any[] = [];
  const waiters: Array<(result: any) => void> = [];
  const state = { nextCalls: 0 };
  const stream = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          state.nextCalls += 1;
          if (queue.length > 0) return Promise.resolve({ value: queue.shift(), done: false });
          return new Promise((resolve) => waiters.push(resolve));
        },
        return() { return Promise.resolve({ value: undefined, done: true }); },
      };
    },
  };
  return {
    state,
    subscribe() { return stream; },
    push(event: any) {
      const waiter = waiters.shift();
      if (waiter) waiter({ value: event, done: false });
      else queue.push(event);
    },
  };
}
function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting for the event pump'));
      setTimeout(tick, 5);
    };
    tick();
  });
}
test('post-compaction native reseed fires on the first turn after compaction',async()=>{
  const channel = compactionChannel();
  let contextCb: any;
  let contextReads = 0;
  const ctx: any = {
    options: { maxTokens:'250k', pruneSubagents:'never', protectRecentMessages:4, protectRecentTokens:1024, keepRecentToolResults:1, pruneAfterToolChars:10000, pruneMinResultChars:200, prunePreviewLines:0, tui:{enabled:false}, memory:{enabled:false} },
    model: { list: async () => ({ data: [] }) },
    tool: { hook: async () => ({ dispose: async () => {} }) },
    session: {
      hook: async (name: string, fn: any) => { if (name === 'context') contextCb = fn; return { dispose: async () => {} }; },
      get: async ({ sessionID }: any) => ({ id: sessionID }),
      context: async () => {
        contextReads += 1;
        return [{ id:'m-end', type:'assistant', tokens:{ input:1200, cache:{ read:64000, write:0 } } }];
      },
    },
    event: { subscribe: () => channel.subscribe() },
  };
  const stop = await setupTrim(ctx);
  const model = { providerID:'p', id:'m' };
  const messages = [{ id:'u1', role:'user', content:[{ type:'text', text:'hello' }] }];
  await contextCb({ sessionID:'ses_reseed', model, tools:{}, system:[], messages });
  assert.equal(contextReads, 1, 'first turn seeds native tokens from session.context');
  await waitFor(() => channel.state.nextCalls >= 1);
  channel.push({ type:'session.compaction.ended', data:{ sessionID:'ses_reseed' } });
  await waitFor(() => channel.state.nextCalls >= 2);
  await contextCb({ sessionID:'ses_reseed', model, tools:{}, system:[], messages });
  assert.equal(contextReads, 2, 'native tokens must reseed again after compaction');
  await stop();
});
