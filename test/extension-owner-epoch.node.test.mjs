import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
// Exercise the shipped handshake, not a rewritten simulation of its logic.
const start=source.indexOf('  async function confirmLiveRequestOwners(');
const end=source.indexOf('  async function repairFiberReader()',start);
assert.ok(start>=0&&end>start);
function fixture(){
  const replies=[], backoffs=[];
  const ctx=vm.createContext({epoch:1,alive:true,conversationId:'chat-a',CLF_DOM:{conversationId:()=>ctx.conversationId},
    temporaryPlannerPage:()=>false,requestOwnersConfirmed:new Map(),requestOwnersPending:new Set(),requestOwnerRetryAt:new Map(),requestOwnerAttempts:new Map(),pendingStreamOrigins:new Map(),
    desktopProjectInput:null,agent:null,commandAttempt:null,agentCommandId:null,
    traceStage:()=>{},retireBoundProjectInput:()=>{},backOffRequestOwner:k=>backoffs.push(k),
    ask:()=>new Promise((resolve,reject)=>replies.push({resolve,reject}))});
  const confirm=vm.runInContext(source.slice(start,end)+';confirmLiveRequestOwners',ctx);
  const call={requestId:'request-x'};
  const key='chat-a'+String.fromCharCode(0)+'request-x';
  return {ctx,replies,backoffs,key,run:()=>confirm([call],'chat-a'),navigate(){ctx.epoch++;ctx.conversationId='chat-b';ctx.requestOwnersPending.clear();ctx.requestOwnerRetryAt.clear();ctx.requestOwnerAttempts.clear();ctx.requestOwnersConfirmed.clear();ctx.epoch++;ctx.conversationId='chat-a';},ack:{ok:true,data:{conversationId:'chat-a',confirmed:['request-x']}}};
}
test('late success from an old document does not erase the new in-flight proof',async()=>{
  const f=fixture();const old=f.run();f.navigate();const current=f.run();assert.equal(f.replies.length,2);
  f.replies[0].resolve(f.ack);await old;assert.equal(f.ctx.requestOwnersPending.has(f.key),true);assert.equal(f.ctx.requestOwnersConfirmed.size,0);
  f.replies[1].resolve(f.ack);await current;assert.equal(f.ctx.requestOwnersPending.size,0);assert.equal(f.ctx.requestOwnersConfirmed.get('request-x'),'chat-a');
});
test('late rejection cannot arm retry backoff or remove new document pending entry',async()=>{
  const f=fixture();const old=f.run();f.navigate();const current=f.run();f.replies[0].reject(Error('old transport'));await old;
  assert.deepEqual(f.backoffs,[]);assert.equal(f.ctx.requestOwnersPending.has(f.key),true);
  f.replies[1].resolve(f.ack);await current;assert.equal(f.ctx.requestOwnersConfirmed.get('request-x'),'chat-a');
});
test('a current transport rejection retains ordinary retry semantics',async()=>{
  const f=fixture();const pending=f.run();f.replies[0].reject(Error('current transport'));await pending;
  assert.deepEqual(f.backoffs,[f.key]);assert.equal(f.ctx.requestOwnersPending.size,0);assert.equal(f.ctx.requestOwnersConfirmed.size,0);
});
