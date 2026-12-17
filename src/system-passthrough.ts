import type { SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";

type AgentMessage = SessionMessageEntry["message"];

// #477: pi 0.86 moved the active toolset onto the session system message —
// provider adapters derive the request `tools` parameter exclusively from
// system messages in the transcript (resolveTranscriptTools → toolsAdded /
// getCurrentTools). ACP rebuilds its outgoing view from persisted session
// entries, which never include the system message, so the rebuild dropped it
// and every request went out with zero tools. Carry the input's system
// messages back onto the rebuilt array:
//   - rebuilt has none  → prepend the input's, verbatim (every host field kept:
//     content, sections, toolsAdded, toolsRemoved, timestamp);
//   - rebuilt has some  → fill each missing host field on the k-th rebuilt
//     system message from the k-th input one, never overwriting existing values.
// Strict no-op (same reference returned) when the input carries no system
// message — Pi < 0.86 has none and sees zero change, keeping those turns
// byte-for-byte identical.
function isSystem(message: unknown): boolean {
  return typeof message === "object" && message !== null && (message as { role?: unknown }).role === "system";
}

export function carryHostSystemMessages(rebuilt: AgentMessage[], input: AgentMessage[]): AgentMessage[] {
  const inputSystems = input.filter(isSystem);
  if (inputSystems.length === 0) return rebuilt;

  const rebuiltSystems = rebuilt.filter(isSystem);
  if (rebuiltSystems.length === 0) return [...inputSystems, ...rebuilt];

  let changed = false;
  let sysIdx = 0;
  const patched = rebuilt.map((message) => {
    if (!isSystem(message)) return message;
    const source = inputSystems[sysIdx++];
    if (!source) return message;
    const out = message as unknown as Record<string, unknown>;
    const src = source as unknown as Record<string, unknown>;
    let next: Record<string, unknown> | null = null;
    for (const key of Object.keys(src)) {
      if (out[key] === undefined && src[key] !== undefined) {
        next ??= { ...out };
        next[key] = src[key];
      }
    }
    if (next !== null) {
      changed = true;
      return next as unknown as AgentMessage;
    }
    return message;
  });
  return changed ? patched : rebuilt;
}

/** Whether a session entry projects to a non-system LLM message in Pi's context view. */
function producesVisibleContext(entry: SessionEntry): boolean {
  switch (entry.type) {
    case "message":
      return !isSystem(entry.message);
    case "custom_message":
    case "compaction":
      return true;
    case "branch_summary":
      return Boolean(entry.summary);
    default:
      return false;
  }
}

/**
 * Put Pi 1.x system messages (leading head + mid-conversation prompt/tool
 * patches) back around a rebuilt conversation without collapsing them into the
 * head. Pi's `context` event strips system messages and rebuilds them into a
 * single head whenever a handler returns a changed list; `context_with_system`
 * receives the full transcript and lets a handler keep them in place.
 *
 * `origins[k]` is the session entry id that produced `rebuilt[k]` (undefined
 * for synthetic/live-only messages). A system message is anchored before the
 * first visible message that preceded it in the original transcript, so it
 * stays in place when entries survive unchanged and moves to the next
 * surviving message when compression removes entries before it.
 */
export function reinsertHostSystemMessages(
  fullInput: AgentMessage[],
  rebuilt: AgentMessage[],
  origins: Array<string | undefined>,
  entries: SessionEntry[],
): AgentMessage[] {
  const visibleEntryOrder: number[] = [];
  const entryOrderById = new Map<string, number>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    entryOrderById.set(entry.id, i);
    if (producesVisibleContext(entry)) visibleEntryOrder.push(i);
  }

  const systems: Array<{ message: AgentMessage; anchorOrder: number }> = [];
  let visibleBefore = 0;
  for (const message of fullInput) {
    if (!isSystem(message)) {
      visibleBefore++;
      continue;
    }
    const anchorOrder = visibleBefore < visibleEntryOrder.length
      ? visibleEntryOrder[visibleBefore]!
      : Number.POSITIVE_INFINITY;
    systems.push({ message, anchorOrder });
  }
  if (systems.length === 0) return rebuilt;

  const out: AgentMessage[] = [];
  let sysIdx = 0;
  for (let i = 0; i < rebuilt.length; i++) {
    const origin = origins[i];
    const anchor = origin !== undefined ? entryOrderById.get(origin) : undefined;
    const messageAnchor = anchor ?? Number.POSITIVE_INFINITY;
    while (sysIdx < systems.length && systems[sysIdx]!.anchorOrder <= messageAnchor) {
      out.push(systems[sysIdx++]!.message);
    }
    out.push(rebuilt[i]!);
  }
  while (sysIdx < systems.length) out.push(systems[sysIdx++]!.message);
  return out;
}
