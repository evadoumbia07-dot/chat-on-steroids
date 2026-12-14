import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInfo, SessionSummary } from '../src/shared/session.js';
import type { SwarmSnapshot } from '../src/main/agents.js';
import type { SurfaceRegistrar } from '../src/main/mcp/kernel.js';

const fixture = vi.hoisted(() => ({
  caller: { setupProfileId: 'default', sessionId: 'caller-session', conversationId: 'caller-chat' } as Record<string, unknown>,
  config: { tunnel: {}, sessions: { record: true }, mcp: { sharedMissionTrackingProfiles: ['default'] }, capabilities: { read: true } },
  sessions: [] as SessionSummary[],
  snapshot: null as SwarmSnapshot | null
}));
vi.mock('../src/main/agents.js', () => ({ snapshotSwarm: () => fixture.snapshot,
  validProviderSessionKey: (key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key) }));
vi.mock('../src/main/goal.js', () => ({ goalObjectiveFor: () => '', goalSwitchFor: () => ({ mode: 'goal', enabled: false, own: false, afterTurn: false }),
  goalOutcomeFor: () => null, goalViewFor: () => null, isGoalDecisionChat: () => false }));
vi.mock('../src/main/config.js', () => ({ getConfig: () => fixture.config, effectiveCapabilities: () => fixture.config.capabilities }));
vi.mock('../src/main/session/store.js', () => ({ indexedSessions: async () => fixture.sessions, readSessionPlan: async () => ({ updatedAt: 100, plan: [{ step: 'Verify tests', status: 'pending' }] }),
  readEvents: async () => [{ seq: 10, time: 100, kind: 'agent_message', from: 'worker-1', to: 'prime', delivery: 'delivered', message: { text: 'private raw message' } }] }));
vi.mock('../src/main/bridge.js', () => ({ sessionActivityExpiresAt: () => null }));
vi.mock('../src/main/session/blocked-chats.js', () => ({ isChatBlocked: () => false }));
vi.mock('../src/main/session/continuation.js', () => ({ snapshotContinuations: () => ({ entries: [] }) }));
vi.mock('../src/main/mcp/call-context.js', () => ({ currentCaller: () => fixture.caller }));
vi.mock('../src/main/mcp/kernel.js', () => ({ fail: (text: string) => ({ isError: true, content: [{ type: 'text', text }] }),
  failIdentity: (text: string) => ({ isError: true, content: [{ type: 'text', text }] }) }));
import { projectMissionTracking, missionTrackingQuery, readMissionTracking, type MissionGoalProjection } from '../src/main/mission-tracking.js';
import { missionOverviewAllowed } from '../src/main/mcp/mission-overview-tool.js';

function session(id: string, chat: string, fields: Partial<SessionSummary> = {}): SessionSummary {
  return { id, title: id, conversationId: chat, chatIds: [chat], startedAt: 10, updatedAt: 100,
    lastToolCallAt: 50, toolCalls: 2, errors: 0, contextTokens: 200, estimatedTokens: 300,
    lastHandoffAt: null, lastTurnOutcome: 'completed', origin: null, ...fields } as SessionSummary;
}
function worker(id: string, chat: string | null, fields: Partial<AgentInfo> = {}): AgentInfo {
  return { id, role: 'worker', conversationId: chat, label: id, task: 'Test and verify', state: 'sleeping',
    result: 'Tests still pending', revivable: true, createdAt: 10, lastSeenAt: 30, finishedAt: null, sleptAt: 40, pending: 0, ...fields } as AgentInfo;
}
const inactive: MissionGoalProjection = { objective: '', mode: 'goal', enabled: false, own: false, afterTurn: false,
  decision: null, error: null, blocked: false, helper: false };
function swarm(): SwarmSnapshot {
  return { version: 8, savedAt: 100, runId: null, primeConversationId: null, startedAt: null, agents: [], activeRuns: [
    { runId: 'run-one', startedAt: 10, primeConversationId: 'chat-one', agents: [{ info: worker('worker-1', 'chat-worker', { workerAllocationRunId: 'allocation-one' }), queue: [] }] },
    { runId: 'run-two', startedAt: 11, primeConversationId: 'chat-two', agents: [{ info: worker('worker-1', null, { state: 'invited', result: null, workerAllocationRunId: 'allocation-two' }), queue: [] }] }
  ], dormantRuns: [] };
}
const reg = { sessionToolsLive: true, ctx: { setupProfileId: 'default' } } as SurfaceRegistrar;
beforeEach(() => {
  fixture.caller = { setupProfileId: 'default', sessionId: 'caller-session', conversationId: 'caller-chat' };
  fixture.config.mcp.sharedMissionTrackingProfiles = ['default']; fixture.config.sessions.record = true;
  fixture.config.capabilities.read = true; fixture.sessions = []; fixture.snapshot = null;
});

describe('shared mission catalog', () => {
  it('joins independent native families without confusing identical worker ids', () => {
    const first = session('session-one', 'chat-one'); const second = session('session-two', 'chat-two');
    const child = session('worker-session', 'chat-worker', { origin: { kind: 'worker', fromSessionId: first.id, agentId: 'worker-1', task: 'Test' } });
    const result = projectMissionTracking([first, second, child], swarm(), id => id === 'chat-one' ? { ...inactive, objective: 'Finish TikTok', enabled: true, own: true, afterTurn: true } : inactive);
    expect(result.agents.map(row => row.key)).toEqual(['allocation-one:worker-1', 'allocation-two:worker-1']);
    expect(result.agents.map(row => row.parent_session_id)).toEqual([first.id, second.id]);
    expect(result.missions.find(row => row.session_id === first.id)).toMatchObject({ goal: { objective: 'Finish TikTok', mode: 'goal', after_turn: true }, worker_counts: { sleeping: 1 } });
    expect(result.missions.find(row => row.session_id === second.id)).toMatchObject({ worker_counts: { invited: 1 } });
  });
  it('keeps one mission identity through a committed conversation replacement', () => {
    const first = session('session-one', 'chat-new', { chatIds: ['chat-one', 'chat-new'], lastCommittedResumeHandoffId: 'handoff-one' });
    const data = projectMissionTracking([first], swarm(), () => inactive, new Set([first.id]));
    expect(data.agents[0]?.parent_session_id).toBe(first.id);
    expect(data.missions[0]).toMatchObject({ session_id: first.id, conversation_count: 2, committed_resume: true, compacting: true });
  });
  it('retains the archived worker state and a bounded report after broker history expires', () => {
    const archived = session('archived-worker', 'chat-archived', { origin: { kind: 'worker', fromSessionId: 'session-one', agentId: 'worker-1', task: 'Check' },
      workerAssignment: { conversationId: 'chat-archived', agentId: 'worker-1', label: 'Check', task: 'Check', recordedAt: 100, nativeState: 'finished', result: 'Verified', finishedAt: 99 } });
    expect(projectMissionTracking([archived], null, () => inactive).agents[0]).toMatchObject({ state: 'finished', source: 'archived_session', report: 'Verified', report_received: true, revivable: null });
  });
  it('never promotes an ordinary completion report or a completed turn into a verified mission', () => {
    const legacy = session('old-worker', 'old-chat', { origin: { kind: 'worker', fromSessionId: 'session-one', agentId: 'worker-1', task: 'Check' }, lastFinishReportAt: 99 });
    const data = projectMissionTracking([legacy], null, () => inactive);
    expect(data.agents[0]).toMatchObject({ state: 'unknown', report_received: true });
    expect(data.missions[0]?.goal.decision).toBeNull();
    expect(data.missions[0]).toMatchObject({ activity: 'completed', mission_progress: 'worker_report_only', completion_verified: false });
  });
  it('distinguishes a completed reply from an active or reported-met goal', () => {
    const first = session('session-one', 'chat-one');
    const goal = { ...inactive, objective: 'Finish the original task', enabled: true, own: true };
    expect(projectMissionTracking([first], null, () => goal).missions[0]).toMatchObject({
      activity: 'completed', mission_progress: 'goal_active_unverified', completion_verified: false });
    expect(projectMissionTracking([first], null, () => ({ ...goal, decision: 'goal_reported_met' })).missions[0]).toMatchObject({
      mission_progress: 'goal_reported_met_unverified', completion_verified: false });
    expect(projectMissionTracking([first], null, () => ({ ...goal, error: 'timeout_or_cancelled' })).missions[0]).toMatchObject({
      mission_progress: 'attention_required', completion_verified: false });
    expect(projectMissionTracking([first], null, () => goal, new Set([first.id])).missions[0]).toMatchObject({
      mission_progress: 'handoff_in_progress', completion_verified: false });
    expect(projectMissionTracking([first], null, () => ({ ...goal, enabled: false })).missions[0]).toMatchObject({
      mission_progress: 'objective_inactive_unverified', completion_verified: false });
  });
  it('excludes helper chats, redacts recognizable credentials and never includes raw queues', () => {
    const secret = 'sk-' + 'a'.repeat(30); const data = swarm();
    data.activeRuns![0]!.agents[0]!.info.result = `Bearer ${secret}`;
    const rows = projectMissionTracking([session('session-one', 'chat-one'), session('helper-session', 'helper', { origin: { kind: 'helper', fromSessionId: 'session-one', agentId: null, task: secret } })], data, () => inactive);
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(JSON.stringify(rows)).not.toContain('"queue"');
    expect(rows.missions.map(row => row.session_id)).not.toContain('helper-session');
  });
  it('paginates global records and reads a plan only for an explicitly selected mission', async () => {
    fixture.sessions = [session('session-one', 'chat-one'), session('session-two', 'chat-two')];
    expect(await readMissionTracking(missionTrackingQuery.parse({ limit: 1 }))).toMatchObject({ total: 2, next_offset: 1, plan: null });
    expect(await readMissionTracking(missionTrackingQuery.parse({ session_id: 'session-one' }))).toMatchObject({ total: 1, plan: { steps: [{ step: 'Verify tests', status: 'pending' }] } });
  });
  it('reads the durable activity timeline with an exact cursor without exposing message content', async () => {
    fixture.sessions = [session('session-one', 'chat-one')];
    const page = await readMissionTracking(missionTrackingQuery.parse({ kind: 'timeline', session_id: 'session-one', from: 0 }));
    expect(page).toMatchObject({ next_from: 11, rows: [{ seq: 10, kind: 'agent_message', delivery: 'delivered' }] });
    expect(JSON.stringify(page)).not.toContain('private raw message');
    expect(missionTrackingQuery.safeParse({ kind: 'timeline' }).success).toBe(false);
  });
});
describe('owner opt-in for cross-conversation tracking', () => {
  it('allows identified callers on the same explicitly shared profile without requiring family ownership', () => {
    expect(missionOverviewAllowed(reg)).toBe(true);
    fixture.caller = { setupProfileId: 'default', providerSessionKey: 'a'.repeat(64) };
    expect(missionOverviewAllowed(reg)).toBe(true);
  });
  it('refuses unidentified, unapproved or different profiles', () => {
    fixture.caller = { setupProfileId: 'default' }; expect(missionOverviewAllowed(reg)).toBe(false);
    fixture.caller = { setupProfileId: 'foreign', sessionId: 'caller-session', conversationId: 'caller-chat' }; expect(missionOverviewAllowed(reg)).toBe(false);
    fixture.caller.setupProfileId = 'default'; fixture.config.mcp.sharedMissionTrackingProfiles = []; expect(missionOverviewAllowed(reg)).toBe(false);
  });
  it('honors read permission and recording disabled without changing them', () => {
    fixture.config.capabilities.read = false; expect(missionOverviewAllowed(reg)).toBe(false);
    fixture.config.capabilities.read = true; fixture.config.sessions.record = false; expect(missionOverviewAllowed(reg)).toBe(false);
  });
});
