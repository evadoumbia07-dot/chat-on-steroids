import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {forwardNativeCosDelegationResult} from '../scripts/ecom-cos-native-delegation-return.mjs';
const owner='11111111-1111-4111-8111-111111111111',family='22222222-2222-4222-8222-222222222222',
 childRun='33333333-3333-4333-8333-333333333333',wakeRun='44444444-4444-4444-8444-444444444444';
const token='fixture-token-for-child-return';
const report={id:'result-1',runId:childRun,from:'worker-2',text:'[worker-2 reported] RESULT: 42.'};
function fixture({foreign=false,wrongRun=false,losePost=false,deny=false,loseReceipt=false,rotate=false,reportOverride={}}={}){
 let posted=false,changed=false;
 const calls=[],receipts=[],reservations=new Set();
 const broker=(runId)=>({source:'chat-on-steroids-native-broker',localOwnerId:owner,runId,missionAck:false});
 return {calls,receipts,options:{
 delegationReceipt:{state:'DISPATCHED',canonicalMissionAck:false,originalMissionId:'umi-'+'a'.repeat(24),
 leaseId:'fixture-lease',canonicalRevision:'fixture-revision',reservationId:'child-reservation',localOwnerId:owner,
 familyId:family,runId:childRun,parentWorkerId:'worker-1',childWorkerId:'worker-2'},
 childReportId:report.id,userDataPath:path.resolve('fixture'),
 readFile:file=>file.endsWith('endpoint.json')?JSON.stringify({protocol:1,pid:42,port:4242}):changed?'rotated-fixture-token-after-restart':token,
 async request(url,opts){
   calls.push({url,method:opts.method});
   assert.equal(opts.headers.Authorization,'Bearer '+token);
   if(opts.method==='POST'){
      const body=JSON.parse(opts.body);
      assert.equal(body.runId,family);assert.equal(body.messages.length,1);assert.equal(body.messages[0].to,'worker-1');
      assert.match(body.messages[0].text,/RESULT: 42/);posted=true;
      if(losePost)throw Error('unknown');
      return {status:202,json:async()=>({runId:wakeRun,queued:[{id:'abcdef12',to:'worker-1'}],waking:['worker-1']})};
   }
   if(url.includes('/reports?')){
      if(rotate)changed=true;
      return {status:200,json:async()=>({nativeBroker:{...broker(posted?wakeRun:family),localOwnerId:foreign?family:owner},
        messages:[{...report,...(wrongRun?{runId:owner}:{}),...reportOverride}]})};
   }
   const runId=posted?wakeRun:childRun;
   return {status:200,json:async()=>({nativeBroker:broker(posted?wakeRun:family),runId:posted?wakeRun:null,
     retainedHistory:!posted,freeWorkerSlots:2,admissibleWorkerSlots:1,
     familyDirectory:{selectedFamilyId:family,selectionRequired:false,families:[{familyId:family,runId,running:posted}]},
     workers:[{id:'worker-1',state:posted?'waking':'sleeping',runId},{id:'worker-2',state:'sleeping',runId}]})};
 },
 async reserveCanonicalReturn(scope){
   if(reservations.has(scope.idempotencyKey))return {state:'DENIED'};
   reservations.add(scope.idempotencyKey);
   return {state:'RESERVED',reservationId:'return-reservation',idempotencyKey:scope.idempotencyKey,reportDigest:scope.reportDigest};
 },
 async assertCanonicalReturn(scope){assert.equal(scope.childWorkerId,'worker-2');return !deny;},
 async recordCanonicalReturn(receipt){receipts.push(receipt);return !loseReceipt;}
 }};
}
test('return exact child result to parent, preserving stable family after run rotation',async()=>{
 const x=fixture();const receipt=await forwardNativeCosDelegationResult(x.options);
 assert.equal(receipt.parentWorkerId,'worker-1');assert.equal(receipt.nativeMessageId,'abcdef12');
 assert.equal(receipt.runId,wakeRun);assert.equal(receipt.parentAck,false);assert.equal(receipt.canonicalMissionAck,false);
 assert.equal(x.receipts.length,1);
 await assert.rejects(forwardNativeCosDelegationResult(x.options),/RESERVATION_REQUIRED_OR_ALREADY_USED/);
 assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
});
test('foreign report, wrong incarnation, wrong child, nonterminal message, and rotated token cannot send',async()=>{
 for(const args of [{foreign:true},{wrongRun:true},{reportOverride:{from:'worker-9'}},{reportOverride:{text:'arbitrary message'}},{rotate:true}]){
   const x=fixture(args);await assert.rejects(forwardNativeCosDelegationResult(x.options));
   assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }
});
test('revocation prevents POST; lost POST or lost canonical receipt cannot replay',async()=>{
 const denied=fixture({deny:true});await assert.rejects(forwardNativeCosDelegationResult(denied.options),/RECONCILIATION_REQUIRED/);
 assert.equal(denied.calls.filter(c=>c.method==='POST').length,0);
 for(const args of [{losePost:true},{loseReceipt:true}]){
   const x=fixture(args);await assert.rejects(forwardNativeCosDelegationResult(x.options),/RECONCILIATION_REQUIRED/);
   await assert.rejects(forwardNativeCosDelegationResult(x.options),/RESERVATION_REQUIRED_OR_ALREADY_USED/);
   assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
 }
});
