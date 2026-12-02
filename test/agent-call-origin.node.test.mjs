import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';
const source = await readFile(new URL('../src/main/mcp/agent-call-origin.ts', import.meta.url), 'utf8');
const compiled = await transform(source, { loader: 'ts', format: 'esm' });
const { resolveAgentCallOrigin: resolve } = await import('data:text/javascript;base64,' + Buffer.from(compiled.code).toString('base64'));
const input = overrides => ({ conversationId: null, requestId: 'request-new', allowRequest: true,
  exactCorrelation: () => null, ownsExistingFamily: () => false, awaitExactEvidence: async () => null, ...overrides });
test('new unattributed request waits for exact delayed evidence even with request-owned operations enabled', async () => {
  let release, waits=0; const pending=resolve(input({awaitExactEvidence:()=>{waits++;return new Promise(r=>release=r);}}));
  assert.equal(waits,1); release('chat-proven'); assert.equal(await pending,'chat-proven');
});
test('existing request-owned family is reachable without manufacturing chat ownership', async () => {
  assert.equal(await resolve(input({ownsExistingFamily:()=>true,awaitExactEvidence:()=>{throw Error('must not wait');}})),null);
});
test('already-proven conversation bypasses lookup and wait', async () => {
  assert.equal(await resolve(input({conversationId:'chat-proven',exactCorrelation:()=>{throw Error('unnecessary');}})),'chat-proven');
});
test('exact persisted request proof outranks provisional request ownership', async () => {
  assert.equal(await resolve(input({exactCorrelation:id=>id==='request-new'?'chat-restored':null,ownsExistingFamily:()=>true})),'chat-restored');
});
test('request ownership disabled never bypasses evidence wait', async () => {
  let calls=0; assert.equal(await resolve(input({allowRequest:false,ownsExistingFamily:()=>true,awaitExactEvidence:async()=>{calls++;return 'chat';}})),'chat');assert.equal(calls,1);
});
test('no proof stays unattributed and cannot borrow another request family', async () => {
  assert.equal(await resolve(input({requestId:null,ownsExistingFamily:()=>true})),null);
  assert.equal(await resolve(input({exactCorrelation:id=>id==='other-request'?'other-chat':null})),null);
});
