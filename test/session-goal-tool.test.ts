import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SurfaceRegistrar, ToolResult } from '../src/main/mcp/kernel.js';

const fixtures = vi.hoisted(() => ({
  caller: { sessionId: 'session-one', conversationId: 'chat-one' } as { sessionId?: string; conversationId?: string; providerSessionKey?: string },
  config: { sessions: { record: true }, compaction: { auto: true, autoTokens: 400000 }, readOnly: false, capabilities: { command: true } },
  backend: 'chatgpt', worker: false,
  current: { sessionId: 'session-one', conversationId: 'chat-one', automation: 'off', objective: '', loopAfterTurn: false, blocked: '', job: null },
  controls: vi.fn(), objective: vi.fn(), automation: vi.fn(), compact: vi.fn()
}));
vi.mock('../src/main/bridge.js', () => ({ sessionControlsFor: fixtures.controls, setSessionObjective: fixtures.objective,
  setSessionAutomation: fixtures.automation, compactSession: fixtures.compact, goalWorkerChat: () => fixtures.worker }));
vi.mock('../src/main/config.js', () => ({ getConfig: () => fixtures.config }));
vi.mock('../src/main/goal.js', () => ({ goalBackendFor: () => fixtures.backend }));
vi.mock('../src/main/mcp/call-context.js', () => ({ currentCaller: () => fixtures.caller }));
vi.mock('../src/main/mcp/kernel.js', () => ({
  fail: (text: string) => ({ isError: true, content: [{ type: 'text', text }] }),
  failIdentity: (text: string) => ({ isError: true, content: [{ type: 'text', text }] }),
  guard: async (_name: string, fn: () => Promise<ToolResult>) => {
    try { return await fn(); } catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] }; }
  }
}));
import { registerSessionGoalTool } from '../src/main/mcp/session-goal-tool.js';

let invoke: (input: unknown) => Promise<ToolResult>;
let live: { sessionToolsLive: boolean; ctx: { readOnly: boolean }; caps: { command: boolean } };
beforeEach(() => {
  vi.resetAllMocks();
  fixtures.caller = { sessionId: 'session-one', conversationId: 'chat-one' };
  fixtures.config.sessions.record = true; fixtures.config.readOnly = false; fixtures.config.capabilities.command = true;
  fixtures.backend = 'chatgpt'; fixtures.worker = false;
  fixtures.current = { sessionId: 'session-one', conversationId: 'chat-one', automation: 'off', objective: '', loopAfterTurn: false, blocked: '', job: null };
  fixtures.controls.mockImplementation(async () => fixtures.current);
  fixtures.objective.mockImplementation(async (_id, objective, automation, _conversation, loopAfterTurn) => ({ ...fixtures.current, objective, automation, loopAfterTurn }));
  fixtures.automation.mockImplementation(async () => ({ ...fixtures.current, automation: 'off' }));
  fixtures.compact.mockImplementation(async () => ({ ...fixtures.current, job: { busy: true } }));
  live = { sessionToolsLive: true, ctx: { readOnly: false }, caps: { command: true } };
  registerSessionGoalTool(Object.assign(live, {
    featureDisabled: () => ({ isError: true, content: [{ type: 'text', text: 'disabled' }] }),
    register: (_name: string, config: { inputSchema: { safeParse: (input: unknown) => { success: boolean; data?: unknown } } }, handler: (input: unknown) => Promise<ToolResult>) => {
      invoke = async input => { const parsed = config.inputSchema.safeParse(input); return parsed.success ? handler(parsed.data) : { isError: true, content: [{ type: 'text', text: 'invalid' }] }; };
    }
  }) as unknown as SurfaceRegistrar);
});

const request = { action: 'configure', objective: 'Finish TikTok autopilot with verified tests', mode: 'loop' };
describe('native Goal MCP ownership and controls', () => {
  it('uses the exact proven session and conversation and saves the objective plus after-turn in one native call', async () => {
    const r = await invoke(request);
    expect(r.structuredContent).toMatchObject({ automation: 'loop', after_turn: true, objective: request.objective });
    expect(fixtures.controls).toHaveBeenCalledWith('session-one', 'chat-one');
    expect(fixtures.objective).toHaveBeenCalledExactlyOnceWith('session-one', request.objective, 'loop', 'chat-one', true);
    expect(fixtures.automation).not.toHaveBeenCalled();
  });
  it('preserves independent Goal mode and explicit after-turn preference', async () => {
    const r = await invoke({ ...request, mode: 'goal', after_turn: false });
    expect(r.structuredContent).toMatchObject({ automation: 'goal', after_turn: false });
    expect(fixtures.objective).toHaveBeenCalledWith('session-one', request.objective, 'goal', 'chat-one', false);
  });
  it('never accepts a caller-selected target', async () => {
    expect((await invoke({ ...request, session_id: 'another' })).isError).toBe(true);
    expect(fixtures.controls).not.toHaveBeenCalled();
  });
  it('refuses provider-only and unknown identities before touching a session', async () => {
    fixtures.caller = { sessionId: 'session-one' };
    expect((await invoke(request)).isError).toBe(true);
    expect(fixtures.controls).not.toHaveBeenCalled();
  });
  it('distinguishes an unattached provider session without reading or mutating any conversation', async () => {
    fixtures.caller = { providerSessionKey: 'a'.repeat(64) };
    for (const action of [{ action: 'status' }, request, { action: 'pause' }, { action: 'compact' }]) {
      const reply = await invoke(action);
      expect(reply.isError).toBe(true);
      expect(JSON.stringify(reply.content)).toContain('PROVIDER_SESSION_NOT_ATTACHED');
      expect(JSON.stringify(reply.content)).not.toContain(fixtures.caller.providerSessionKey);
    }
    expect(fixtures.controls).not.toHaveBeenCalled();
    expect(fixtures.objective).not.toHaveBeenCalled();
    expect(fixtures.automation).not.toHaveBeenCalled();
    expect(fixtures.compact).not.toHaveBeenCalled();
  });
  it('refuses a stale or rotated session', async () => {
    fixtures.controls.mockRejectedValueOnce(new Error('conversation_changed'));
    expect((await invoke(request)).isError).toBe(true);
    expect(fixtures.objective).not.toHaveBeenCalled();
  });
  it.each(['worker', 'blocked'])('keeps the native %s restriction', async blocked => {
    fixtures.current.blocked = blocked;
    expect((await invoke(request)).isError).toBe(true);
    expect((await invoke({ action: 'compact' })).isError).toBe(true);
    expect(fixtures.objective).not.toHaveBeenCalled(); expect(fixtures.compact).not.toHaveBeenCalled();
  });
  it('also recognizes retired workers through the native role check', async () => {
    fixtures.worker = true;
    expect((await invoke(request)).isError).toBe(true);
    expect(fixtures.objective).not.toHaveBeenCalled();
  });
  it('honors read-only and command permission without changing them', async () => {
    fixtures.config.readOnly = true;
    expect((await invoke(request)).isError).toBe(true);
    fixtures.config.readOnly = false; live.caps.command = false;
    expect((await invoke(request)).isError).toBe(true);
    expect(fixtures.objective).not.toHaveBeenCalled();
  });
  it('does not activate an API backend or switch providers', async () => {
    fixtures.backend = 'api';
    expect((await invoke(request)).isError).toBe(true);
    expect(fixtures.objective).not.toHaveBeenCalled();
  });
  it('does not repeat an already configured native objective', async () => {
    Object.assign(fixtures.current, { automation: 'loop', objective: request.objective, loopAfterTurn: true });
    expect((await invoke(request)).isError).not.toBe(true);
    expect(fixtures.objective).not.toHaveBeenCalled();
  });
  it('requests native compaction without claiming it completed', async () => {
    expect((await invoke({ action: 'compact' })).structuredContent).toMatchObject({ compaction_pending: true });
    expect(fixtures.compact).toHaveBeenCalledExactlyOnceWith('session-one', undefined, 'chat-one');
  });
  it('pauses through the native switch without replacing the objective', async () => {
    expect((await invoke({ action: 'pause' })).structuredContent).toMatchObject({ automation: 'off' });
    expect(fixtures.automation).toHaveBeenCalledExactlyOnceWith('session-one', 'off', undefined, 'the MCP owner', 'chat-one');
    expect(fixtures.objective).not.toHaveBeenCalled();
  });
  it('reports the native status and threshold even with write permissions off', async () => {
    fixtures.config.readOnly = true;
    expect((await invoke({ action: 'status' })).structuredContent).toMatchObject({ automatic_compaction: true, automatic_compaction_tokens: 400000 });
  });
  it('does not report a partially saved objective as success', async () => {
    fixtures.objective.mockResolvedValueOnce({ ...fixtures.current, objectiveSavePending: true });
    expect((await invoke(request)).isError).toBe(true);
  });
  it('refuses when session recording is switched off', async () => {
    fixtures.config.sessions.record = false;
    expect((await invoke(request)).isError).toBe(true);
    expect(fixtures.controls).not.toHaveBeenCalled();
  });
});
