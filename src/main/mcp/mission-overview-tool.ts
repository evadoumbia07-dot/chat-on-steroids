import { validProviderSessionKey } from '../agents.js';
import { getConfig, effectiveCapabilities } from '../config.js';
import { missionTrackingQuery, readMissionTracking } from '../mission-tracking.js';
import { currentCaller } from './call-context.js';
import { fail, failIdentity, type SurfaceRegistrar } from './kernel.js';
import { toolDeclaration } from './tool-declarations.js';

export function missionOverviewAllowed(reg: SurfaceRegistrar): boolean {
  const config = getConfig();
  const caller = currentCaller();
  const profile = config.tunnel.profileId ?? 'default';
  return reg.sessionToolsLive && config.sessions.record && effectiveCapabilities(config).read &&
    reg.ctx.setupProfileId === profile && caller.setupProfileId === profile &&
    config.mcp.sharedMissionTrackingProfiles?.includes(profile) === true &&
    (!!(caller.sessionId && caller.conversationId) || validProviderSessionKey(caller.providerSessionKey));
}

export function registerMissionOverviewTool(reg: SurfaceRegistrar): void {
  reg.register('mission_overview', toolDeclaration('mission_overview', () => ({
    title: 'Shared mission and agent tracking',
    description: 'Read the owner-authorized local mission catalog: Goal/Loop, agents, reports, plans and Compact & Resume. Requires a proven caller on an approved Setup profile. Paginated metadata only, no transcripts or ownership changes. Filter by session_id, kind=agents, or kind=timeline with session_id and from cursor.',
    inputSchema: missionTrackingQuery,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  })), async input => reg.guarded('read', 'mission_overview', async () => {
    if (!missionOverviewAllowed(reg)) return failIdentity('Shared tracking is not enabled for this identified caller on the current owner-approved Setup profile. No data was disclosed.');
    const result = await readMissionTracking(input);
    if (!missionOverviewAllowed(reg)) return fail('Shared tracking authorization changed while reading. No data was disclosed.');
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
  }));
}
