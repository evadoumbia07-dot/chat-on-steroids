/** Isolated real Electron process / HTTP bridge / on-disk recovery acceptance.
 * Provider maximum-length notice is injected at the recorder boundary, not sent to ChatGPT.
 * No installed profile, external provider, browser credentials or live mission is used. */
import { app } from 'electron';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { initConfigPath, loadConfig, getConfig, saveConfig } from '../../src/main/config.js';
import { initSecretsPath } from '../../src/main/secrets.js';
import { initDurableStore, readDurable, flushDurable } from '../../src/main/durable.js';
import { initSessionStore, getSession, readHandoff, readEvents, flushSessions } from '../../src/main/session/store.js';
import { flushRecorder } from '../../src/main/session/recorder.js';
import { startBridge, shutdownBridge, setBrowserOpener, setSessionAutomation } from '../../src/main/bridge.js';
import { APP_VERSION, BRIDGE_PROTOCOL } from '../../src/main/version.js';
import { GOAL_OBJECTIVES_STATE, GOAL_SWITCHES_STATE, restoreGoalObjectives, restoreGoalSwitches, setGoalObjectiveNow, goalObjectiveFor, goalSwitchFor } from '../../src/main/goal.js';
import { CONTINUATIONS_STATE, restoreContinuations, continuationForSession, claimContinuationNow, commitContinuation } from '../../src/main/session/continuation.js';

const root = path.resolve(process.argv[2]!);
const phase = process.argv[3];
const data = path.join(root, 'runtime');
const objective = 'Finish the isolated QA inventory migration and verify its saved result.';
app.setPath('userData', data);
process.env.CLF_BRIDGE_PORTS = '0';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(fn: () => T | Promise<T>, label: string): Promise<NonNullable<T>> {
  for (let n = 0; n < 100; n++) { const v = await fn(); if (v) return v as NonNullable<T>; await sleep(100); }
  throw new Error(`Timed out: ${label}`);
}
void app.whenReady().then(async () => {
  try {
    initConfigPath(data); initSecretsPath(data); initSessionStore(data); initDurableStore(data);
    await loadConfig();
    if (phase === 'prepare') {
      const cfg = getConfig();
      await saveConfig({ ...cfg, sessions: { ...cfg.sessions, record: true }, compaction: { ...cfg.compaction, auto: true }, ui: { ...cfg.ui, autoContinue: false } });
    } else {
      restoreGoalObjectives(await readDurable(GOAL_OBJECTIVES_STATE));
      restoreGoalSwitches(await readDurable(GOAL_SWITCHES_STATE));
      await restoreContinuations(await readDurable(CONTINUATIONS_STATE));
    }
    // The test transport owns only its ephemeral loopback listener. It never opens ChatGPT.
    setBrowserOpener(async () => {});
    const port = await startBridge(); assert.ok(port);
    const base = `http://127.0.0.1:${port}`;
    let token = '';
    async function request(method: string, route: string, body?: unknown) {
      const response = await fetch(base + route, { method, headers: { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'x-extension-version': APP_VERSION, 'x-extension-protocol': String(BRIDGE_PROTOCOL), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const value = await response.json(); assert.equal(response.status, 200, `${route}: ${JSON.stringify(value)}`); return value;
    }
    if (phase === 'prepare') {
      token = (await request('POST', '/pair')).token; assert.ok(token);
      const conversationId = randomUUID();
      await request('POST', '/events', { conversationId, events: [{ kind: 'user_message', time: Date.now(), messageId: 'original-brief', text: objective }] });
      const sessionId = await until(async () => (await request('GET', `/activity?conversationId=${conversationId}`)).sessionId, 'recorded source');
      assert.ok(!(await getSession(sessionId))?.lastHandoffId, 'source must have no prior summary');
      await setSessionAutomation(sessionId, 'goal');
      await setGoalObjectiveNow(conversationId, objective);
      const events = [{ kind: 'turn_start', time: Date.now(), turnId: 'full-turn' }, { kind: 'turn_end', time: Date.now(), turnId: 'full-turn', outcome: 'failed', detail: 'You’ve reached the maximum length for this conversation, but you can keep talking by starting a new chat.' }];
      await request('POST', '/events', { conversationId, events });
      const ticket = await until(() => continuationForSession(sessionId)?.state === 'awaiting-chat' ? continuationForSession(sessionId) : null, 'local recovery ticket');
      assert.equal(ticket.automatic, true); assert.ok(ticket.handoffId);
      const brief = await readHandoff(sessionId, ticket.handoffId!);
      assert.ok(brief?.text.includes('LOCAL RECOVERY HANDOFF')); assert.ok(brief?.text.includes(objective));
      await request('POST', '/events', { conversationId, events });
      assert.equal(continuationForSession(sessionId)?.token, ticket.token);
      await flushRecorder(); await flushSessions(); await flushDurable();
      const saved = await readDurable<{entries: {token:string}[]}>(CONTINUATIONS_STATE); assert.ok(saved?.entries.some(row => row.token === ticket.token));
      await fs.writeFile(path.join(root, 'checkpoint.json'), JSON.stringify({ pid: process.pid, sessionId, conversationId, handoffId: ticket.handoffId, token: ticket.token, noPriorSummary: true, duplicateEventRejected: true }, null, 2));
      console.log('PREPARE_OK: local handoff saved durably, exact duplicate event did not create another ticket.');
      // Real process exit without the normal shutdown sequence, only after durable checkpoint.
      app.exit(0);
    } else {
      assert.equal(phase, 'resume');
      const old = JSON.parse(await fs.readFile(path.join(root, 'checkpoint.json'), 'utf8'));
      assert.notEqual(process.pid, old.pid);
      const ticket = continuationForSession(old.sessionId);
      assert.equal(ticket?.token, old.token); assert.equal(ticket?.state, 'awaiting-chat');
      assert.equal(goalObjectiveFor(old.conversationId), objective);
      assert.equal((await getSession(old.sessionId))?.conversationId, old.conversationId);
      const successor = randomUUID();
      assert.ok(await claimContinuationNow(old.token, 'isolated-replacement-page'));
      assert.equal(await commitContinuation(old.token, successor), true);
      assert.equal((await getSession(old.sessionId))?.conversationId, successor);
      assert.equal(goalObjectiveFor(successor), objective);
      assert.equal(goalSwitchFor(successor).enabled, true); assert.equal(goalSwitchFor(successor).mode, 'goal');
      assert.equal(continuationForSession(old.sessionId), null);
      assert.equal((await readEvents(old.sessionId, { kinds: ['handoff'] })).length, 1);
      await flushRecorder(); await flushSessions(); await flushDurable();
      const report = { sourcePid: old.pid, resumedPid: process.pid, sameSession: old.sessionId, source: old.conversationId, successor, handoffId: old.handoffId, noPriorSummary: true, recoveredFromDisk: true, objectivePreserved: true, goalPreserved: true, handoffCount: 1, providerNoticeInjected: true, browserDeliverySimulated: true };
      await fs.writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
      console.log('RESUME_OK '+JSON.stringify(report));
      await shutdownBridge(); app.exit(0);
    }
  } catch (error) { console.error(error); app.exit(1); }
});
