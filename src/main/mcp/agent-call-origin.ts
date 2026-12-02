/** Resolve an agent caller from exact evidence, never from a recent tab or a model-selected family. */
export async function resolveAgentCallOrigin(input: {
  conversationId: string | null;
  requestId: string | null;
  allowRequest: boolean;
  exactCorrelation(requestId: string | null): string | null;
  ownsExistingFamily(): boolean;
  awaitExactEvidence(): Promise<string | null>;
}): Promise<string | null> {
  if (input.conversationId) return input.conversationId;
  const proof = input.exactCorrelation(input.requestId);
  if (proof) return proof;
  // Only an already-owned request family can skip the proof wait. A new request
  // must wait for the extension even when unattributed local operations are allowed.
  if (input.requestId && input.allowRequest && input.ownsExistingFamily()) return null;
  return input.awaitExactEvidence();
}
