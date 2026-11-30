import test from 'node:test';
import assert from 'node:assert/strict';
import { pruneContext, PRUNED } from '../src/prune.ts';
import { parseOptions } from '../src/config.ts';
import { ContextCache } from '../src/cache.ts';
const opts=parseOptions({protectRecentMessages:4,keepRecentToolResults:1,pruneAfterToolChars:10000,pruneMinResultChars:100});
function context(n=15, size=1000) {
 const messages=[];
 for (let i=0;i<n;i++) {
   messages.push({role:'assistant',content:[{type:'tool-call',id:`call-${i}`,name:'shell',input:{command:'echo hello'}}]});
   messages.push({role:'tool',content:[{type:'tool-result',id:`call-${i}`,name:'shell',result:{type:'text',value:`ok ${i}: `+'x'.repeat(size)}}]});
 }
 return {messages};
}
test('does not prune under budget',()=>{
  const event=context(4,1000);const before=structuredClone(event);
  assert.equal(pruneContext(event,opts).pruned,0);assert.deepEqual(event,before);
});
test('prunes oldest results; protects live tail and newest result',()=>{
  const event=context(20,1100);const last=event.messages.at(-1).content[0].result.value;
  const result=pruneContext(event,opts);
  assert.ok(result.pruned>=1);assert.equal(event.messages[1].content[0].result.value,PRUNED);
  assert.equal(event.messages.at(-1).content[0].result.value,last);
  assert.equal(event.messages[0].content[0].input.command,'echo hello');
});
test('idempotent projection',()=>{
 const event=context(20,1100);pruneContext(event,opts);
 const once=structuredClone(event);pruneContext(event,opts);assert.deepEqual(event,once);
});
test('error tool results never pruned',()=>{
 const event=context(20,1100);
 event.messages[1].content[0].result={type:'error',value:'fail: '+'x'.repeat(1100)};
 pruneContext(event,opts);assert.notEqual(event.messages[1].content[0].result.value,PRUNED);
});
test('failed diagnostics remain visible',()=>{
 const event=context(20,1100);
 event.messages[1].content[0].result.value='ERROR: cannot compile ' + 'x'.repeat(1200);
 pruneContext(event,opts);assert.match(event.messages[1].content[0].result.value,/ERROR/);
});
test('question, todo and memory tools are protected',()=>{
 const event=context(20,1100);
 for(const [i,name] of [[0,'question'],[2,'todowrite'],[4,'custom-mcp-tool']]) {
  event.messages[i].content[0].name=name;
  event.messages[i+1].content[0].name=name;
 }
 pruneContext(event,opts);
 for(const i of [1,3,5]) assert.notEqual(event.messages[i].content[0].result.value,PRUNED);
});
test('unknown tool results untouched',()=>{
 const event=context(20,1100);event.messages[1].content[0].name='remote_action';
 pruneContext(event,opts);assert.notEqual(event.messages[1].content[0].result.value,PRUNED);
});
test('write/edit tool results untouched even if allowlisted',()=>{
 const event=context(20,1100);event.messages[1].content[0].name='write';
 pruneContext(event,parseOptions({...opts,pruneEligibleTools:['shell','write']}));
 assert.notEqual(event.messages[1].content[0].result.value,PRUNED);
});
test('non-text/multimodal untouched',()=>{
 const event=context(20,1100);event.messages[1].content[0].result={type:'file',value:{url:'file:abc'}};
 pruneContext(event,opts);assert.equal(event.messages[1].content[0].result.type,'file');
});
test('unknown/shuffled messages do not throw',()=>{
 const event={messages:[null,{role:'assistant',content:'bad'},{role:'tool',content:[null,{type:'tool-result',result:{value:'hello'}}]},...context(20,1000).messages]};
 assert.doesNotThrow(()=>pruneContext(event,opts));
});
test('planned-drop replay keeps committed preview bytes after adaptive tier latches up',()=>{
  const popts=parseOptions({protectRecentMessages:4,keepRecentToolResults:1,pruneAfterToolChars:10000,pruneMinResultChars:100,prunePreviewLines:2});
  const body=(i:number)=>Array.from({length:40},(_,l)=>`result ${i} line ${l} `+'y'.repeat(40)).join('\n');
  const build=()=>{
    const messages:any[]=[];
    for(let i=0;i<15;i++){
      messages.push({role:'assistant',content:[{type:'tool-call',id:`call-${i}`,name:'shell',input:{command:'echo hello'}}]});
      messages.push({role:'tool',content:[{type:'tool-result',id:`call-${i}`,name:'shell',result:{type:'text',value:body(i)}}]});
    }
    return {sessionID:'s-preview',messages};
  };
  const values=(e:any,ids:number[])=>ids.map(i=>e.messages[i*2+1].content[0].result.value);
  const cache=new ContextCache();
  const e1=build();
  const g1=cache.begin(e1,popts,{ratio:0.70});
  assert.equal(g1.adaptiveTier,0);
  const r1=pruneContext(e1,popts,{pressure:{ratio:0.70},...g1});g1.finish(r1.plannedIds);
  const prunedIdx=[...Array(15).keys()].filter(i=>e1.messages[i*2+1].content[0].result.value!==body(i));
  assert.ok(prunedIdx.length>0);
  const committed=values(e1,prunedIdx);
  assert.ok(committed.every(v=>v.split('\n').length>1),'committed notices carry a preview at tier 0');
  const e2=build();const g2=cache.begin(e2,popts,{ratio:0.97});
  assert.equal(g2.adaptiveTier,2);
  pruneContext(e2,popts,{pressure:{ratio:0.97},...g2});
  const e3=build();const g3=cache.begin(e3,popts,{ratio:0.72});
  assert.equal(g3.adaptiveTier,2);assert.equal(g3.allowNewDrops,false);
  pruneContext(e3,popts,{pressure:{ratio:0.72},...g3});
  assert.deepEqual(values(e3,prunedIdx),committed);
  assert.deepEqual(values(e2,prunedIdx),committed);
});
test('committed planned drops count notice-sized live chars so dueToSize can fire (F3)',()=>{
  const o=parseOptions({protectRecentMessages:4,keepRecentToolResults:1,pruneAfterToolChars:30000,pruneMinResultChars:100});
  const first=context(300,600);
  const planned=new Set<string>(pruneContext(first,o,{allowNewDrops:true}).plannedIds);
  assert.ok(planned.size>=20);
  const replay=context(300,600);
  const r=pruneContext(replay,o,{plannedDrops:planned,allowNewDrops:false});
  // Each committed drop still occupies a ~180-char notice; PRUNED.length alone undercounts it.
  assert.ok(r.eligibleChars!>=planned.size*150,`eligibleChars=${r.eligibleChars}`);
  assert.ok(r.eligibleChars!>30000*1.25,'dueToSize threshold must be exceeded by planned notices + live tail');
});
test('new (non-planned) drops still count their full length',()=>{
  const o=parseOptions({protectRecentMessages:4,keepRecentToolResults:1,pruneAfterToolChars:30000,pruneMinResultChars:100});
  const ev=context(300,600);
  const sum=ev.messages.filter(m=>m.role==='tool').reduce((n,m)=>n+(m.content[0] as any).result.value.length,0);
  const r=pruneContext(ev,o,{plannedDrops:new Set<string>(),allowNewDrops:false});
  assert.equal(r.eligibleChars,sum);
});
