/**
 * Repairing the JSON arguments of a model's tool call.
 *
 * agent-kit parses each tool call's `arguments` string itself, and when that
 * fails - after one attempt at converting backtick strings - it throws
 * "Failed to parse JSON with backticks". That error is not a provider error,
 * so it ends the whole run: one malformed call from a small model, forty turns
 * in, and the build is gone. It was one of the most common recorded failures.
 *
 * The provider throttle (provider-throttle.ts) sees every response first, so
 * it runs each tool call's arguments through repairJson() and hands agent-kit
 * something it can parse. A call that cannot be repaired is removed from the
 * response and replaced by a note the model reads on its next turn, which
 * turns a dead run into one wasted turn.
 *
 * Every repair here keeps the model's characters; none guesses at content.
 */

export type RepairResult =
  | { ok: true; json: string; repairs: string[] }
  | { ok: false; reason: string };

/** Plain parse, with the reason when it fails. */
function tryParse(text: string): { ok: true; value: unknown } | { ok: false; reason: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** ```json ... ``` around the whole thing. */
function stripFence(text: string): string {
  const m = /^\s*```[a-zA-Z]*\s*\n?([\s\S]*?)\n?\s*```\s*$/.exec(text);
  return m ? m[1] : text;
}

/**
 * The first balanced {...} in the text, ignoring braces inside strings - for
 * arguments with prose before or after them.
 */
function outermostObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

const VALID_ESCAPE = new Set(['"', "\\", "/", "b", "f", "n", "r", "t", "u"]);

/**
 * Fixes what is wrong INSIDE strings, which is where code payloads break:
 *  - raw newlines, tabs and other control characters, which JSON forbids
 *    unescaped - a file's contents with literal line breaks;
 *  - escapes JSON does not have, like \' or \d. The backslash is doubled
 *    rather than dropped, so a regex like /\d+/ in the code keeps its
 *    backslash instead of silently becoming /d+/.
 */
function fixStrings(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!inString) {
      if (c === '"') inString = true;
      out += c;
      continue;
    }
    if (c === "\\") {
      const next = text[i + 1];
      if (next !== undefined && VALID_ESCAPE.has(next)) {
        out += c + next;
        i++;
      } else {
        out += "\\\\";
      }
      continue;
    }
    if (c === '"') {
      inString = false;
      out += c;
      continue;
    }
    const code = c.charCodeAt(0);
    if (code < 0x20) {
      out += c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t" : `\\u${code.toString(16).padStart(4, "0")}`;
      continue;
    }
    out += c;
  }
  return out;
}

/** A comma before a closing bracket, outside strings. */
function dropTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    if (c === ",") {
      const rest = text.slice(i + 1);
      if (/^\s*[}\]]/.test(rest)) continue;
    }
    out += c;
  }
  return out;
}

/** `...` strings, as agent-kit's own fallback converts them. */
function backtickStrings(text: string): string {
  return text.replace(/`([\s\S]*?)`/g, (_m, content: string) => JSON.stringify(content));
}

/**
 * Valid JSON for a tool call's arguments, or the reason there is none.
 *
 * The result is always a JSON object: a tool takes named parameters, so an
 * array or a bare string is not something to pass on even when it parses.
 */
export function repairJson(raw: string): RepairResult {
  const original = raw ?? "";
  if (!original.trim()) return { ok: true, json: "{}", repairs: [] };

  const asObject = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);

  const direct = tryParse(original);
  if (direct.ok) {
    // Double-encoded: a JSON string whose contents are the JSON object.
    if (typeof direct.value === "string") {
      const inner = tryParse(direct.value);
      if (inner.ok && asObject(inner.value)) return { ok: true, json: direct.value, repairs: ["double-encoded"] };
    }
    if (asObject(direct.value)) return { ok: true, json: original, repairs: [] };
    return { ok: false, reason: "the arguments were not a JSON object" };
  }

  /*
   * Applied cumulatively and in this order: each later step assumes the
   * earlier ones have run. Stops at the first version that parses, so the
   * least-changed working text wins.
   */
  const steps: [string, (t: string) => string][] = [
    ["code fence", stripFence],
    ["text around the object", (t) => outermostObject(t) ?? t],
    ["characters inside strings", fixStrings],
    ["trailing commas", dropTrailingCommas],
    ["backtick strings", backtickStrings],
  ];

  let text = original;
  const repairs: string[] = [];
  for (const [name, step] of steps) {
    const next = step(text);
    if (next === text) continue;
    text = next;
    repairs.push(name);
    const parsed = tryParse(text);
    if (parsed.ok && asObject(parsed.value)) return { ok: true, json: text, repairs };
  }

  // A truncated payload - the model ran out of tokens mid-file - cannot be
  // completed without inventing the rest of it.
  const opens = (original.match(/{/g) ?? []).length;
  const closes = (original.match(/}/g) ?? []).length;
  if (opens > closes) {
    return { ok: false, reason: "the arguments were cut off before the end (the call was probably too long)" };
  }
  return { ok: false, reason: direct.reason };
}

interface ChatToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface ChatCompletion {
  choices?: { finish_reason?: string; message?: { content?: string | null; tool_calls?: ChatToolCall[] } }[];
}

export interface ToolCallRepairReport {
  /** Calls whose arguments were rewritten into valid JSON. */
  repaired: { tool: string; repairs: string[] }[];
  /** Calls that could not be repaired and were replaced by a note. */
  dropped: { tool: string; reason: string }[];
}

/**
 * Tool calls a model wrote into its reply as text instead of making them -
 * `{"name": "listFiles", "arguments": {}}`, bare, in a ```json fence, or in
 * <tool_call> tags. qwen2.5-coder does this through Ollama's OpenAI endpoint,
 * and so do other small models whose chat template has no tool-call format;
 * the agent then saw a reply with no call and the turn was lost.
 *
 * Strict on purpose, so a chat answer that merely contains JSON is never
 * turned into an action: the whole reply must be calls and nothing else, and
 * every call must name a tool this request offered.
 */
export function textToolCalls(content: string, allowed: readonly string[]): ChatToolCall[] | null {
  const text = content.trim();
  if (!text) return null;
  let pieces: string[];
  // <tool_call>, or any other single wrapper tag a model picks (<task>,
  // <function_call>...): the body must still be {"name", "arguments"} below.
  const wrapper = /<([A-Za-z_][\w-]*)>([\s\S]*?)<\/\1>/g;
  const tagged = [...text.matchAll(wrapper)];
  if (tagged.length) {
    if (text.replace(wrapper, "").trim()) return null;
    pieces = tagged.map((m) => m[2]);
  } else {
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(text);
    pieces = [fenced ? fenced[1] : text];
  }
  const calls: ChatToolCall[] = [];
  for (const piece of pieces) {
    const body = piece.trim();
    if (!body.startsWith("{") && !body.startsWith("[")) return null;
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      // repairJson mends one object; a list of calls has to parse as it is.
      const fixed = repairJson(body);
      if (!fixed.ok) return null;
      value = JSON.parse(fixed.json);
    }
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!item || typeof item !== "object") return null;
      const { name, arguments: args, parameters } = item as { name?: unknown; arguments?: unknown; parameters?: unknown };
      if (typeof name !== "string" || !allowed.includes(name)) return null;
      const input = args ?? parameters ?? {};
      if (typeof input !== "object" && typeof input !== "string") return null;
      calls.push({
        id: `call_text_${calls.length}_${Math.random().toString(36).slice(2, 10)}`,
        type: "function",
        function: { name, arguments: typeof input === "string" ? input : JSON.stringify(input) },
      } as ChatToolCall);
    }
  }
  return calls.length ? calls : null;
}

/**
 * Calls written as tags named after the tool, the format qwen2.5-coder fell
 * into once it had been asked plainly to edit (Pixe Bench, repo-bugfix):
 *
 *   <editFile>{"path": "sum.js", "oldText": "return a - b;", ...}</editFile>
 *   <runChecks>{"command": "npm test"}</runChecks>
 *   <task_summary>Fixed ...</task_summary>
 *
 * A tag only counts when it names a tool this request offered and holds a
 * JSON object (or nothing), so prose that happens to contain angle brackets
 * is never turned into an action. Text outside the converted tags - here the
 * summary - is kept as the reply's text.
 */
export function taggedToolCalls(
  content: string,
  allowed: readonly string[],
): { calls: ChatToolCall[]; rest: string } | null {
  if (!allowed.length || !content.includes("<")) return null;
  const names = allowed.map((n) => n.replace(/[^A-Za-z0-9_-]/g, "")).filter(Boolean);
  if (!names.length) return null;
  const pattern = new RegExp(`<(${names.join("|")})>\\s*([\\s\\S]*?)\\s*</\\1>`, "g");
  const calls: ChatToolCall[] = [];
  let rest = content;
  for (const m of content.matchAll(pattern)) {
    const [whole, name, body] = m;
    let args = "{}";
    if (body.trim()) {
      if (!body.trim().startsWith("{")) continue;
      let value: unknown;
      try {
        value = JSON.parse(body);
      } catch {
        const fixed = repairJson(body);
        if (!fixed.ok) continue;
        value = JSON.parse(fixed.json);
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      args = JSON.stringify(value);
    }
    calls.push({
      id: `call_tag_${calls.length}_${Math.random().toString(36).slice(2, 10)}`,
      type: "function",
      function: { name, arguments: args },
    } as ChatToolCall);
    rest = rest.replace(whole, "");
  }
  return calls.length ? { calls, rest: rest.trim() } : null;
}

/**
 * Repairs every tool call in an OpenAI-format chat completion body.
 *
 * Returns the body unchanged (and null) when there was nothing to do, so a
 * normal response is passed on byte for byte.
 */
export function repairToolCallsInCompletion(
  body: string,
  /*
   * The tools the request offered. A call to anything else is dropped with a
   * note, because agent-kit throws "Inference requested a non-existent tool"
   * and ends the whole run. That is what used to force every agent to carry
   * tools it never needed (the planner kept terminal and readFile only so a
   * reused call from an earlier phase would not kill the run) - and every tool
   * schema is context a small model pays for on every turn.
   */
  allowed?: readonly string[],
): { body: string; report: ToolCallRepairReport } | null {
  let parsed: ChatCompletion;
  try {
    parsed = JSON.parse(body) as ChatCompletion;
  } catch {
    return null;
  }
  if (!Array.isArray(parsed.choices)) return null;

  const report: ToolCallRepairReport = { repaired: [], dropped: [] };

  for (const choice of parsed.choices) {
    const message = choice.message;
    // A call written out as text becomes the call it was meant to be.
    if (message && allowed?.length && !message.tool_calls?.length && typeof message.content === "string") {
      const calls = textToolCalls(message.content, allowed);
      if (calls) {
        message.tool_calls = calls;
        message.content = "";
        choice.finish_reason = "tool_calls";
        for (const c of calls) report.repaired.push({ tool: c.function!.name!, repairs: ["tool call written as text"] });
        continue;
      }
      const tagged = taggedToolCalls(message.content, allowed);
      if (tagged) {
        message.tool_calls = tagged.calls;
        message.content = tagged.rest;
        choice.finish_reason = "tool_calls";
        for (const c of tagged.calls) report.repaired.push({ tool: c.function!.name!, repairs: ["tool call written as a tag"] });
        continue;
      }
    }
    if (!message || !Array.isArray(message.tool_calls) || !message.tool_calls.length) continue;

    const kept: ChatToolCall[] = [];
    const notes: string[] = [];
    for (const call of message.tool_calls) {
      const name = call.function?.name ?? "a tool";
      if (allowed && call.function?.name && !allowed.includes(call.function.name)) {
        const reason = `${name} is not available in this step`;
        report.dropped.push({ tool: name, reason });
        notes.push(`[Pixe: my call to ${name} was not run - ${reason}. The tools I can use now are: ${allowed.join(", ")}.]`);
        continue;
      }
      const raw = call.function?.arguments ?? "";
      const result = repairJson(raw);
      if (result.ok) {
        if (result.repairs.length || result.json !== raw) {
          call.function = { ...call.function, arguments: result.json };
          report.repaired.push({ tool: name, repairs: result.repairs });
        }
        kept.push(call);
      } else {
        report.dropped.push({ tool: name, reason: result.reason });
        notes.push(
          `[Pixe: my call to ${name} was not run - ${result.reason}. ` +
            `I need to send it again as one valid JSON object` +
            (/cut off/.test(result.reason) ? ", in smaller pieces." : ".") +
            "]",
        );
      }
    }

    message.tool_calls = kept;
    if (notes.length) {
      message.content = [message.content?.trim(), ...notes].filter(Boolean).join("\n\n");
    }
    // An empty tool_calls array is not valid in every client; leave none,
    // and stop saying the turn ended on a tool call it no longer contains.
    if (!kept.length) {
      delete (message as { tool_calls?: unknown }).tool_calls;
      if (choice.finish_reason === "tool_calls") choice.finish_reason = "stop";
    }
  }

  if (!report.repaired.length && !report.dropped.length) return null;
  return { body: JSON.stringify(parsed), report };
}
