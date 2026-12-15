# ECOM OS / CoS native capability audit — 2026-12-15

Scope: official 2.1.60 foundation and ECOM OS integration, local Windows installation. Preserve native implementations; do not install a second Goal, Loop, worker, recovery or handoff engine.

## Native contract

Source of truth: `README.md`, `CHANGELOG.md` (2.1.59 and 2.1.60), `docs/setup.md`, `docs/tool-surface.md`, `docs/compact-resume.md`, `docs/recovery-inventory.md` (historical inventory; consult current implementation), `AGENTS.md` and corresponding tests.

| Capability | Existing native mechanism | Acceptance evidence needed |
| --- | --- | --- |
| Goal / Loop / reviewer | Native objective, Goal/Loop backend and session controls | Saved objective, real follow-up, Goal completion or Loop pause; no API spend without approval |
| Continuity | Compact & Resume, checkpoints, persistent session and worker history | Durable handoff, exact successor session, restart and no duplicate send |
| Worker collaboration | Native agents broker, retained families, worker reports | Real worker task result, wake and read-back by the owning prime |
| Identity | Native request correlation; 2.1.59 provider-session principal, persistent proven binding | Same-chat proof, repeat call, restart, reject unrelated / blocked / superseded chat |
| Recovery | Native bounded browser recovery and automatic Continue | Genuine recoverable interruption, exact recorded retry and result; respect stop/approval/limit holds |
| Plans and finish | `update_plan`, native session finish boundary and queued user instructions | Plan read-back, pending steps not represented as completion |
| Workspace / Core | Projects, related approved folders, terminal and file tools | Exact project and approved scope; no cross-project writes |
| Browser and desktop | Native companion, built-in browser, separate Desktop connector | Real paired page and supported capability checks; preserve separate permissions |
| Local control | Read-only loopback health, sessions, events, outbox, diagnostics; separate optional actions switch | Authenticated bounded status; no remote privilege expansion |
| External local agents | Documented local workers API with durable owner ID and report ACK | Explicitly authorized owner, received result, no duplicate spawn |
| Extensions | Native skills and Plugins, model catalog, automatic plugin refresh | Discover available tools; respect configured providers and permissions |
| Scheduling and notifications | Native scheduled UI, ntfy/Telegram status and limited commands | Existing setup reviewed before any enabling; no new paid service or remote approvals |
| Upgrades | Official release plus owner fork integration, smoke tests and rollback | Exact signed/checksummed artifact as applicable, test receipt, idle deployment, health and retained history |

## Observed local state (not proof of mission completion)

Owner-authorized `mission_overview` read 40 recorded sessions, 28 primary and 12 worker, and reported 18 agents in its catalog. Modes: 19 Loop, 3 Goal, 18 Off; only one recorded explicit objective. Activity: 19 completed turns, 7 stalled, 4 recovery dismissed, 9 unknown, 1 awaiting approval. Eleven rows had worker finish reports. No independently verified mission completion or committed handoff was returned by this read. These are retained local metadata, not an inventory of all ChatGPT chats.

The provider-owned `agents` status and creation of a bounded QA family succeeded, but its single worker failed at startup and did not report a task result. Do not respawn that test blindly. `session_goal status` still refused the current caller because no exact recorded conversation was established. No state was changed by that call. The pending Windows package for f8104476 has no verified receipt. Current source includes 674204c2 (bounded revival Send receipt) and f8104476 (exact identity wait); source is not proof of installation.

## Identity boundary and acceptance

The 2.1.59 release notes describe provider-session ownership of an agents family even without a browser page. `src/main/session/correlation.ts` already implements `providerSessionOwner`, `observeProviderSessionRequest`, durable bindings and conflict detection. `src/main/mcp/server.ts` admits host metadata through this registry and the kernel consumes its exact request proof. A provider-only principal is not the local session ID or transcript mapping; the native Goal engine requires the actual recorded conversation. No second identity ledger or model-selected target is needed.

For a real acceptance test, the owner opens the intended existing conversation in the native CoS interface or paired browser. Establish native evidence via an ordinary supported interaction and inspect `session_goal status`; only an exact proven current session may be controlled. A subsequent call from a client carrying the same proven provider binding can use the existing registry. If evidence is absent or conflicting, refuse without changing a session. Do not assign arbitrary IDs, select a recent chat as a fallback, remove block checks, auto-activate API backends or use a different tool to bypass a refusal.

Validate bounded Goal/Loop and pause with the owner's explicit objective, observe a real result, then verify restart/handoff and worker reporting. Keep all existing mission state intact until those checks pass. No broad deployment or all-green declaration on unit tests alone.
