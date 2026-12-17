import type { SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";
type AgentMessage = SessionMessageEntry["message"];
export declare function carryHostSystemMessages(rebuilt: AgentMessage[], input: AgentMessage[]): AgentMessage[];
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
export declare function reinsertHostSystemMessages(fullInput: AgentMessage[], rebuilt: AgentMessage[], origins: Array<string | undefined>, entries: SessionEntry[]): AgentMessage[];
export {};
