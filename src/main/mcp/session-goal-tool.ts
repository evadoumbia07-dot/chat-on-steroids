import { z } from 'zod';
import { compactSession, goalWorkerChat, sessionControlsFor, setSessionAutomation, setSessionObjective, type SessionControlsView } from '../bridge.js';
import { getConfig } from '../config.js';
import { goalBackendFor } from '../goal.js';
import { currentCaller } from './call-context.js';
import { fail, failIdentity, guard, type SurfaceRegistrar, type ToolResult } from './kernel.js';
import { toolDeclaration } from './tool-declarations.js';

const schema = z.strictObject({
  action: z.enum(['status', 'configure', 'pause', 'compact']),
  objective: z.string().trim().min(1).max(16000).optional(),
  mode: z.enum(['goal', 'loop']).optional(), after_turn: z.boolean().optional()
}).superRefine((input, ctx) => {
  const configure = input.action === 'configure';
  if (configure ? !input.objective || !input.mode : input.objective !== undefined || input.mode !== undefined || input.after_turn !== undefined)
    ctx.addIssue({ code: 'custom', message: 'Configure requires objective and mode. Other actions accept only action.' });
});

// Only the native session owner can control its own conversation. Never accept a
// model-provided session id, nor promote provider-only or worker identities.
function result(view: SessionControlsView): ToolResult {
  const state = { session_id: view.sessionId, conversation_id: view.conversationId,
    automation: view.automation, objective: view.objective, after_turn: !!view.loopAfterTurn,
    blocked: view.blocked, objective_save_pending: !!view.objectiveSavePending,
    goal_stage: view.goalDraft?.stage ?? null, goal_error: view.goalDraft?.error ?? null,
    compaction_pending: !!view.job, saved_summary_available: !!view.lastSummary,
    automatic_compaction: getConfig().compaction.auto,
    automatic_compaction_tokens: getConfig().compaction.autoTokens,
    goal_backend: goalBackendFor('goal'), loop_backend: goalBackendFor('loop') };
  return { content: [{ type: 'text', text: JSON.stringify(state) }], structuredContent: state };
}

export function registerSessionGoalTool(reg: SurfaceRegistrar): void {
  reg.register('session_goal', toolDeclaration('session_goal', () => ({
    title: 'Native session Goal and Loop',
    description: 'Read this exact recorded primary chat’s native Goal/Loop status. Only on explicit user request, configure or pause its persistent objective, or request native Compact & Resume for context length. No other session can be targeted. Uses existing native recovery, settings and consent; refuses worker/blocked chats, unidentified requests and API-backed activation. A request accepted is not proof of completion. Never use to evade provider limits.',
    inputSchema: schema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  })), async input => guard('session_goal', async () => {
    if (!reg.sessionToolsLive || !getConfig().sessions.record) return reg.featureDisabled('Session recording', 'Settings → Chat');
    const { sessionId, conversationId } = currentCaller();
    if (!sessionId || !conversationId) return failIdentity('Exact recorded session and conversation identity required. No state was changed.');
    const current = await sessionControlsFor(sessionId, conversationId);
    if (input.action === 'status') return result(current);
    if (reg.ctx.readOnly || getConfig().readOnly || !reg.caps.command || !getConfig().capabilities.command)
      return fail('TOOL_DISABLED: Native session changes require enabled command permission and Read-only mode off.');
    if (current.blocked || goalWorkerChat(conversationId)) return fail('Native Goal/Loop controls are not available in worker, reviewer or blocked chats.');
    if (input.action === 'pause') return result(await setSessionAutomation(sessionId, 'off', undefined, 'the MCP owner', conversationId));
    if (input.action === 'compact') return result(await compactSession(sessionId, undefined, conversationId));
    if (!input.mode || !input.objective) return fail('Configure requires objective and mode.');
    if (goalBackendFor(input.mode) === 'api') return fail('API-backed Goal/Loop activation requires the user’s native app controls. No API request was made.');
    const afterTurn = input.after_turn ?? (input.mode === 'loop');
    if (current.automation === input.mode && current.objective === input.objective && !!current.loopAfterTurn === afterTurn)
      return result(current);
    const saved = await setSessionObjective(sessionId, input.objective, input.mode, conversationId, afterTurn);
    if (saved.blocked || saved.automation !== input.mode || saved.objective !== input.objective || saved.objectiveSavePending || !!saved.loopAfterTurn !== afterTurn)
      return fail('The native objective was not confirmed. Inspect status; do not blindly retry.');
    return result(saved);
  }));
}
