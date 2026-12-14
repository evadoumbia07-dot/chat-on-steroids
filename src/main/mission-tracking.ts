import { toolCallSummary, normalizedToolOutcome, type AgentInfo, type SessionSummary, type WorkerAssignmentSummary, type SessionEvent } from '../shared/session.js';
import { snapshotSwarm, type SwarmSnapshot } from './agents.js';
import { goalObjectiveFor, goalSwitchFor, goalOutcomeFor, goalViewFor, isGoalDecisionChat } from './goal.js';
import { redactSecretText, redactPersonalText } from './redaction.js';
import { indexedSessions, readSessionPlan, readEvents } from './session/store.js';
import { sessionActivityExpiresAt } from './bridge.js';
import { isChatBlocked } from './session/blocked-chats.js';
import { snapshotContinuations } from './session/continuation.js';
import { z } from 'zod';

/** This is a read model over native durable owners, not another scheduler or source of truth. */
export const missionTrackingQuery = z.strictObject({
  kind: z.enum(['missions', 'agents', 'timeline']).optional().default('missions'),
  offset: z.number().int().min(0).max(1000000).optional().default(0),
  limit: z.number().int().min(1).max(25).optional().default(10),
  session_id: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/).optional(),
  search: z.string().trim().min(1).max(120).optional(),
  from: z.number().int().min(0).max(10000000).optional()
}).superRefine((query, ctx) => {
  if (query.kind === 'timeline' ? !query.session_id || query.offset !== 0 || query.search !== undefined : query.from !== undefined)
    ctx.addIssue({ code: 'custom', message: 'Timeline needs session_id and optional from cursor, not offset or search.' });
});
export type MissionTrackingQuery = z.output<typeof missionTrackingQuery>;
const clean = (value: string | null | undefined, cap = 600): string | null => typeof value !== 'string' ? null : redactPersonalText(redactSecretText(value)).slice(0, cap);

export interface MissionGoalProjection {
  objective: string; mode: 'goal' | 'loop'; enabled: boolean; own: boolean; afterTurn: boolean;
  decision: string | null; error: string | null; blocked: boolean; helper: boolean;
}
function nativeGoal(id: string): MissionGoalProjection {
  const control = goalSwitchFor(id), draft = goalViewFor(id), outcome = goalOutcomeFor(id);
  return { objective: goalObjectiveFor(id), mode: control.mode, enabled: control.enabled, own: control.own,
    afterTurn: control.afterTurn, decision: outcome ? 'goal_reported_met' : draft?.stage ?? null,
    error: draft?.error ?? null, blocked: isChatBlocked(id), helper: isGoalDecisionChat(id) };
}

interface AgentRow {
  key: string; role: 'prime' | 'worker'; agent_id: string; family_id: string | null;
  session_id: string | null; parent_session_id: string | null; label: string | null;
  task: string | null; state: string; source: 'broker' | 'archived_session';
  revivable: boolean | null; last_seen_at: number | null; finished_at: number | null;
  slept_at: number | null; pending: number | null; report: string | null;
  report_received: boolean; updated_at: number;
}

export function projectMissionTracking(sessions: readonly SessionSummary[], snapshot: SwarmSnapshot | null,
  getGoal: (conversationId: string) => MissionGoalProjection = nativeGoal,
  compacting: ReadonlySet<string> = new Set(), now = Date.now()) {
  const sessionByChat = new Map<string, SessionSummary | null>();
  for (const session of sessions) for (const id of new Set([...session.chatIds, session.conversationId].filter((x): x is string => !!x))) {
    // Never guess which durable session owns an ambiguous historical frontend.
    sessionByChat.set(id, sessionByChat.has(id) && sessionByChat.get(id) !== session ? null : session);
  }
  const groups = [...(snapshot?.activeRuns ?? []), ...(snapshot?.dormantRuns ?? [])];
  const agents: AgentRow[] = [];
  const currentWorkerSessions = new Set<string>();
  const primeSessions = new Set<string>();
  const parentOf = (id: string | null | undefined) => id ? sessionByChat.get(id)?.id ?? null : null;
  const addAgent = (info: AgentInfo, familyId: string, primeId: string | null, created: number) => {
    const session = info.conversationId ? sessionByChat.get(info.conversationId) : null;
    const parent = info.role === 'worker' ? parentOf(primeId) ?? session?.origin?.fromSessionId ?? null : null;
    if (session) (info.role === 'worker' ? currentWorkerSessions : primeSessions).add(session.id);
    agents.push({ key: `${info.workerAllocationRunId ?? familyId}:${info.id}`, role: info.role, agent_id: info.id,
      family_id: familyId, session_id: session?.id ?? null, parent_session_id: parent, label: clean(info.label, 120),
      task: clean(info.task), state: info.state, source: 'broker', revivable: info.revivable,
      last_seen_at: info.lastSeenAt, finished_at: info.finishedAt, slept_at: info.sleptAt, pending: info.pending,
      report: clean(info.result, 1000), report_received: info.result !== null || !!session?.lastFinishReportAt,
      updated_at: Math.max(created, info.lastSeenAt ?? 0, info.finishedAt ?? 0, info.sleptAt ?? 0, session?.updatedAt ?? 0) });
  };
  for (const group of groups) {
    const familyId = 'runId' in group ? group.runId : group.formerRunIds?.at(-1) ?? `parked:${group.primeConversationId ?? 'unbound'}:${group.startedAt}`;
    for (const { info } of group.agents) addAgent(info, familyId, group.primeConversationId, group.startedAt);
  }
  // Old worker sessions outlive the broker's bounded retained families. Preserve their identity
  // and latest accepted state; a mere report is not evidence that the whole mission finished.
  for (const session of sessions) {
    if (currentWorkerSessions.has(session.id) || session.origin?.kind !== 'worker') continue;
    const archived: WorkerAssignmentSummary | undefined = session.workerAssignment;
    const agentId = archived?.agentId ?? session.origin.agentId ?? 'unknown';
    const parent = session.origin.fromSessionId ?? parentOf(archived?.primeConversationId);
    agents.push({ key: `${archived?.allocationRunId ?? session.id}:${agentId}`, role: 'worker', agent_id: agentId,
      family_id: archived?.runId ?? null, session_id: session.id, parent_session_id: parent,
      label: clean(archived?.label ?? session.title, 120), task: clean(archived?.task ?? session.origin.task),
      state: archived?.nativeState && ['invited', 'active', 'detached', 'waking', 'sleeping', 'finished', 'failed'].includes(archived.nativeState) ? archived.nativeState : 'unknown', source: 'archived_session', revivable: null,
      last_seen_at: session.lastToolCallAt, finished_at: archived?.finishedAt ?? null, slept_at: archived?.sleptAt ?? null,
      pending: null, report: clean(archived?.result, 1000), report_received: !!session.lastFinishReportAt || archived?.result != null,
      updated_at: Math.max(session.updatedAt, archived?.recordedAt ?? 0) });
  }
  const workerCounts = new Map<string, Record<string, number>>();
  for (const agent of agents) if (agent.role === 'worker' && agent.parent_session_id) {
    const counts = workerCounts.get(agent.parent_session_id) ?? {};
    counts[agent.state] = (counts[agent.state] ?? 0) + 1; workerCounts.set(agent.parent_session_id, counts);
  }
  const missions = sessions.flatMap(session => {
    if (!session.conversationId || session.origin?.kind === 'helper') return [];
    const goal = getGoal(session.conversationId);
    if (goal.helper) return [];
    if (!goal.objective && !(goal.own && goal.enabled) && !session.projectId && !session.toolCalls &&
        !session.origin?.fromSessionId && !primeSessions.has(session.id) && !currentWorkerSessions.has(session.id) && !workerCounts.has(session.id)) return [];
    const isWorker = currentWorkerSessions.has(session.id) || session.origin?.kind === 'worker';
    const activity = session.activityExpiresAt != null && session.activityExpiresAt > now ? 'observed_active' :
      session.approvalWaitingAt != null ? 'approval_waiting' : session.browserRecoveryDismissedAt != null ? 'recovery_dismissed' :
      session.lastTurnOutcome ?? 'unknown';
    // Turn completion is not mission completion. Preserve the existing activity
    // projection for consumers, but expose a separate conservative goal state.
    // This read model has no authority to attest completion or trigger retries.
    const missionProgress = isWorker ? 'worker_report_only' :
      goal.decision === 'goal_reported_met' ? 'goal_reported_met_unverified' :
      compacting.has(session.id) ? 'handoff_in_progress' :
      goal.blocked || goal.error || activity === 'approval_waiting' || activity === 'recovery_dismissed' || activity === 'failed' ? 'attention_required' :
      goal.enabled && goal.own ? 'goal_active_unverified' :
      goal.objective ? 'objective_inactive_unverified' : 'unknown_unverified';
    return [{ session_id: session.id, role: isWorker ? 'worker' : 'primary', title: clean(session.title, 160),
      project_id: session.projectId ?? null, parent_session_id: session.origin?.fromSessionId ?? null,
      started_at: session.startedAt, updated_at: session.updatedAt, last_tool_at: session.lastToolCallAt,
      last_tool: clean(session.lastToolActivity?.title, 160), activity, last_turn_outcome: session.lastTurnOutcome,
      mission_progress: missionProgress, completion_verified: false as const,
      errors: session.errors, tool_calls: session.toolCalls, context_tokens: session.contextTokens, total_tokens: session.estimatedTokens,
      conversation_count: session.chatIds.length, last_handoff_at: session.lastHandoffAt,
      committed_resume: !!session.lastCommittedResumeHandoffId, compacting: compacting.has(session.id),
      goal: { objective: clean(goal.objective, 1200), mode: isWorker || goal.blocked || !goal.enabled ? 'off' : goal.mode,
        configured_mode: goal.mode, after_turn: goal.afterTurn, decision: goal.decision, blocked: goal.blocked || isWorker,
        error: clean(goal.error, 240) }, worker_counts: workerCounts.get(session.id) ?? {},
      last_finish_report_at: session.lastFinishReportAt ?? null }];
  });
  return { missions, agents };
}

export function projectTrackingEvent(event: SessionEvent) {
  const base = { seq: event.seq, time: event.time, kind: event.kind, agent: clean(event.agent, 80), source: event.source };
  if (event.kind === 'tool_call') return { ...base, tool: clean(event.call.tool, 80), outcome: normalizedToolOutcome(event.call) ?? event.call.outcome,
    summary: clean(toolCallSummary(event.call).title, 160), duration_ms: event.call.durationMs };
  if (event.kind === 'turn_end') return { ...base, outcome: event.outcome, reason: event.reason ?? null };
  if (event.kind === 'chat_error') return { ...base, recoverable: event.recoverable ?? null, blocking: event.blocking ?? null, retry_at: event.retryAt ?? null, reason: event.reason ?? null };
  if (event.kind === 'handoff') return { ...base, reason: clean(event.reason, 120), chars: event.chars };
  if (event.kind === 'agent_message') return { ...base, from: clean(event.from, 80), to: clean(event.to, 80), delivery: event.delivery };
  if (event.kind === 'user_message') return { ...base, automatic: event.automatic === true };
  return base;
}

let readsInFlight = 0;
export async function readMissionTracking(query: MissionTrackingQuery) {
  if (readsInFlight >= 2) throw new Error('Shared mission tracking is busy; retry after current reads finish.');
  readsInFlight++;
  try { return await readTracking(query); } finally { readsInFlight--; }
}
async function readTracking(query: MissionTrackingQuery) {
  const sessions = (await indexedSessions()).map(session => ({ ...session, activityExpiresAt: sessionActivityExpiresAt(session) }));
  const compacting = new Set(snapshotContinuations().entries.filter(entry => entry.state !== 'committed' && entry.state !== 'aborted').map(entry => entry.sessionId));
  const observedAt = Date.now();
  const { missions, agents } = projectMissionTracking(sessions, snapshotSwarm(), nativeGoal, compacting, observedAt);
  if (query.kind === 'timeline') {
    if (!missions.some(m => m.session_id === query.session_id)) return { observed_at: observedAt, kind: 'timeline', rows: [], total: 0, next_from: null, unavailable: 'Mission not found' };
    const events = await readEvents(query.session_id!, { from: query.from ?? 0, limit: query.limit });
    return { observed_at: observedAt, kind: 'timeline', session_id: query.session_id, rows: events.map(projectTrackingEvent),
      total: sessions.find(session => session.id === query.session_id)?.events ?? null,
      next_from: events.length ? Math.max(...events.map(event => event.seq)) + 1 : null,
      limitations: 'Metadata only; raw prompts, messages, tool arguments, results and attachments are not disclosed.' };
  }
  const rows = query.kind === 'agents' ? agents : missions;
  const filter = query.search?.toLocaleLowerCase();
  const selected = rows.filter(row => (!query.session_id || row.session_id === query.session_id || row.parent_session_id === query.session_id) &&
    (!filter || JSON.stringify(row).toLocaleLowerCase().includes(filter)))
    .sort((a, b) => b.updated_at - a.updated_at || (a.session_id ?? '').localeCompare(b.session_id ?? ''));
  const page = selected.slice(query.offset, query.offset + query.limit);
  const plan = query.session_id && missions.some(m => m.session_id === query.session_id) ? await readSessionPlan(query.session_id) : null;
  return { observed_at: observedAt, source: 'native_local_session_and_broker', kind: query.kind,
    mission_count: missions.length, agent_count: agents.length, total: selected.length,
    next_offset: query.offset + page.length < selected.length ? query.offset + page.length : null,
    rows: page, plan: plan ? { updated_at: plan.updatedAt, steps: plan.plan.map(step => ({ step: clean(step.step, 160), status: step.status })) } : null,
    limitations: 'Live metadata from this installation and retained durable records; not all ChatGPT chats. Goal decisions and reports are not independent proof of completion. Archived rows are last-known state.' };
}
