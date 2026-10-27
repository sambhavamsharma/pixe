/**
 * Longest message a user can send, in characters.
 *
 * Shared by the composer's validation and the procedures that store the
 * message, so the two cannot drift. 10,000 turned away exactly the prompts that
 * most need a builder: a full specification with exact CSS, markup and asset
 * URLs, or a component pasted in to integrate, routinely runs 15-20k. The cap
 * still exists so one paste cannot put megabytes into every agent turn.
 */
export const MAX_PROMPT_CHARS = 60_000;
