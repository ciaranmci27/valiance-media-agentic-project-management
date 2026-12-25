/**
 * The fixed lines the agent runtime sends when a turn broke (runtime/agent_runtime/chat.py),
 * now and in earlier versions still installed. They arrive as an ordinary reply, so anything
 * that takes a reply as proof the agent works asks here first. test:assistant-setup compares
 * the list with the runtime.
 */
const FAILED_REPLIES = [
  "I couldn't finish that request. If you asked me to take an action, please check what changed before trying again.",
  "I was interrupted and can't confirm which actions finished. I haven't repeated them. Please check what changed before trying again.",
  'That message is too old for me to act on now. Please send it again.',
  "Sorry, I couldn't finish that just now.",
  // The opening when its AI account is why (runtime/agent_runtime/trouble.py); the reason follows it.
  "I can't answer right now.",
] as const;

/** True when a reply only says the agent could not finish. */
export function isFailedReply(text: string | null | undefined): boolean {
  const words = text?.trim();
  return !!words && FAILED_REPLIES.some(line => words.startsWith(line));
}
