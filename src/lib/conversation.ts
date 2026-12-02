import type { Message } from "@inngest/agent-kit";

/**
 * Handing a conversation to an agent in the right order.
 *
 * agent-kit assembles its request as `prompt.concat(history)`, where `prompt`
 * is the system message plus whatever was passed to `run()`, and `history` is
 * the state's messages. For an agent looping inside a network that is correct -
 * "history" there means the results of this run so far, which belong after the
 * instruction.
 *
 * For a conversation it is exactly backwards. Passing the new message to
 * `run()` and the previous turns as state produced:
 *
 *   0. system
 *   1. user       <- what was just typed
 *   2. user       first turn
 *   3. assistant  first reply
 *   4. user       second turn
 *   5. assistant  second reply
 *
 * The last thing the model sees is the *previous* reply, so it answers the
 * previous message. In practice every response was one turn behind: "ireland
 * maybe?" got a generic answer, and the question after it was met with
 * "Ireland's a great choice!".
 *
 * agentPrompt only appends the run input when it is non-empty, so passing an
 * empty string and putting the whole conversation - including the new message,
 * last - into the state gives the right order:
 *
 *   0. system
 *   1. user       first turn
 *   ...
 *   5. user       <- what was just typed
 *
 * Hence the rule: build the messages with this function, and call
 * `run(CONVERSATION_INPUT, { state })`. The two belong together, which is why
 * they live together here.
 */

/** Pass this as the run input when the conversation is carried in state. */
export const CONVERSATION_INPUT = "";

/**
 * The full conversation, oldest first, with the new message last.
 *
 * agent-kit sends the state verbatim, so a duplicate would be shown to the
 * model twice. A caller that loads the history after the new message was
 * saved has it as the last entry already (repo mode did - every request went
 * to the model twice); that copy is dropped here rather than trusted to every
 * caller.
 */
export function conversationMessages(
  prior: Message[],
  current: string,
): Message[] {
  const last = prior[prior.length - 1];
  const alreadyThere =
    last?.type === "text" && last.role === "user" && typeof last.content === "string" && last.content.trim() === current.trim();
  return [
    ...(alreadyThere ? prior.slice(0, -1) : prior),
    { type: "text", role: "user", content: current } as Message,
  ];
}
