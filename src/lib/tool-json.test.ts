import { describe, expect, it } from "vitest";

import { repairJson, repairToolCallsInCompletion, taggedToolCalls, textToolCalls } from "./tool-json";

/** agent-kit's own parser, copied verbatim, so the tests prove the hand-off. */
const agentKitParse = (str: string) => {
  const trimmed = str.replace(/^["']|["']$/g, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    const withQuotes = trimmed.replace(/`([\s\S]*?)`/g, (_: string, c: string) => JSON.stringify(c));
    return JSON.parse(withQuotes);
  }
};

const value = (raw: string) => {
  const r = repairJson(raw);
  if (!r.ok) throw new Error(`not repaired: ${r.reason}`);
  return JSON.parse(r.json) as Record<string, unknown>;
};

describe("repairJson", () => {
  it("passes valid JSON through untouched", () => {
    const raw = '{"path":"app/page.tsx","content":"x"}';
    expect(repairJson(raw)).toEqual({ ok: true, json: raw, repairs: [] });
  });

  /*
   * The case behind "Failed to parse JSON with backticks": a file's contents
   * sent with real line breaks inside the string. agent-kit's parser cannot
   * read it at all.
   */
  it("escapes raw newlines inside a string - the common failure", () => {
    const raw = '{"path":"app/page.tsx","content":"export default function Page() {\n  return <h1>Hi</h1>;\n}"}';
    expect(() => agentKitParse(raw)).toThrow();
    const v = value(raw);
    expect(v.content).toBe("export default function Page() {\n  return <h1>Hi</h1>;\n}");
    // And agent-kit can now read what is handed to it.
    expect(() => agentKitParse(repairJson(raw).ok ? (repairJson(raw) as { json: string }).json : "")).not.toThrow();
  });

  it("keeps a backslash that JSON does not recognise as an escape", () => {
    // A regex in the code: \d must survive as a backslash-d, not become d.
    const raw = '{"content":"const re = /\\d+/;"}';
    expect(value(raw).content).toBe("const re = /\\d+/;");
  });

  it("strips a code fence around the arguments", () => {
    expect(value('```json\n{"path":"a.ts"}\n```')).toEqual({ path: "a.ts" });
  });

  it("drops prose around the object", () => {
    expect(value('Here you go: {"path":"a.ts"} Hope that helps')).toEqual({ path: "a.ts" });
  });

  it("ignores braces inside strings when finding the object", () => {
    expect(value('note {"content":"function f() { return 1 }"} trailing')).toEqual({
      content: "function f() { return 1 }",
    });
  });

  it("removes trailing commas", () => {
    expect(value('{"a":1,"b":[1,2,],}')).toEqual({ a: 1, b: [1, 2] });
  });

  it("keeps a comma that is inside a string", () => {
    expect(value('{"a":"x,}","b":1,}')).toEqual({ a: "x,}", b: 1 });
  });

  it("unwraps double-encoded arguments", () => {
    expect(value(JSON.stringify('{"path":"a.ts"}'))).toEqual({ path: "a.ts" });
  });

  it("reads an empty argument string as no arguments", () => {
    expect(value("")).toEqual({});
  });

  it("refuses to invent the rest of a truncated call", () => {
    const r = repairJson('{"path":"app/page.tsx","content":"export default function Page() {');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/cut off/);
  });

  it("refuses arguments that are not an object", () => {
    expect(repairJson("[1,2,3]").ok).toBe(false);
    expect(repairJson('"hello"').ok).toBe(false);
  });
});

const completion = (calls: { name: string; args: string }[], content: string | null = null) =>
  JSON.stringify({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content,
          tool_calls: calls.map((c, i) => ({ id: `call_${i}`, type: "function", function: { name: c.name, arguments: c.args } })),
        },
      },
    ],
  });

describe("repairToolCallsInCompletion", () => {
  it("leaves a healthy response alone", () => {
    expect(repairToolCallsInCompletion(completion([{ name: "readFile", args: '{"path":"a"}' }]))).toBeNull();
  });

  it("rewrites a malformed call so agent-kit can parse it", () => {
    const out = repairToolCallsInCompletion(
      completion([{ name: "createOrUpdateFiles", args: '{"path":"a.tsx","content":"line1\nline2"}' }]),
    );
    expect(out?.report.repaired).toEqual([{ tool: "createOrUpdateFiles", repairs: ["characters inside strings"] }]);
    const args = JSON.parse(out!.body).choices[0].message.tool_calls[0].function.arguments;
    expect(agentKitParse(args)).toEqual({ path: "a.tsx", content: "line1\nline2" });
  });

  /*
   * What used to end the run. Now the call is taken out and the model reads,
   * on its next turn, that it was not run and why.
   */
  it("replaces an unrepairable call with a note instead of failing the run", () => {
    const out = repairToolCallsInCompletion(
      completion([
        { name: "readFile", args: '{"path":"ok.ts"}' },
        { name: "createOrUpdateFiles", args: '{"path":"a.tsx","content":"export default' },
      ]),
    );
    const message = JSON.parse(out!.body).choices[0].message;
    expect(message.tool_calls.map((c: { function: { name: string } }) => c.function.name)).toEqual(["readFile"]);
    expect(message.content).toMatch(/createOrUpdateFiles was not run/);
    expect(message.content).toMatch(/smaller pieces/);
    expect(out?.report.dropped[0].tool).toBe("createOrUpdateFiles");
  });

  it("ends the turn normally when every call had to be dropped", () => {
    const out = repairToolCallsInCompletion(completion([{ name: "x", args: '{"a":' }]));
    const choice = JSON.parse(out!.body).choices[0];
    expect(choice.message.tool_calls).toBeUndefined();
    expect(choice.finish_reason).toBe("stop");
  });

  it("ignores a body that is not a chat completion", () => {
    expect(repairToolCallsInCompletion("not json")).toBeNull();
    expect(repairToolCallsInCompletion('{"error":"x"}')).toBeNull();
  });
});

/*
 * qwen2.5-coder through Ollama wrote its first call as text - the reply was
 * `{"name": "listFiles", "arguments": {}}` and no tool call (Pixe Bench trace).
 */
describe("tool calls written as text", () => {
  const offered = ["listFiles", "readFiles", "editFile"];
  const completion = (content: string) =>
    JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] });

  it("turns the reply the 7B model actually sent into the call it meant", () => {
    const out = repairToolCallsInCompletion(completion('{"name": "listFiles", "arguments": {}}'), offered)!;
    const choice = JSON.parse(out.body).choices[0];
    expect(choice.finish_reason).toBe("tool_calls");
    expect(choice.message.content).toBe("");
    expect(choice.message.tool_calls).toHaveLength(1);
    expect(choice.message.tool_calls[0].function).toEqual({ name: "listFiles", arguments: "{}" });
    expect(out.report.repaired).toEqual([{ tool: "listFiles", repairs: ["tool call written as text"] }]);
  });

  it("reads fenced, tagged and listed calls, and 'parameters' for 'arguments'", () => {
    expect(textToolCalls('```json\n{"name":"readFiles","arguments":{"files":["a.js"]}}\n```', offered)![0].function!.arguments).toBe('{"files":["a.js"]}');
    const tagged = textToolCalls('<tool_call>{"name":"readFiles","arguments":{"files":["a"]}}</tool_call>\n<tool_call>{"name":"listFiles","parameters":{}}</tool_call>', offered)!;
    expect(tagged.map((c) => c.function!.name)).toEqual(["readFiles", "listFiles"]);
    expect(textToolCalls('[{"name":"listFiles","arguments":{}},{"name":"readFiles","arguments":{"files":[]}}]', offered)).toHaveLength(2);
  });

  it("never turns an answer into an action", () => {
    // Prose around the JSON: an answer that shows a call, not a call.
    expect(textToolCalls('Call it like this: {"name": "listFiles", "arguments": {}}', offered)).toBeNull();
    // A tool this request did not offer.
    expect(textToolCalls('{"name": "deleteEverything", "arguments": {}}', offered)).toBeNull();
    // JSON that is simply the answer.
    expect(textToolCalls('{"name": "Ada", "age": 36}', offered)).toBeNull();
    // Without offered tools - a plain chat - nothing is converted at all.
    expect(repairToolCallsInCompletion(completion('{"name": "listFiles", "arguments": {}}'))).toBeNull();
  });
});

/*
 * The reply qwen2.5-coder:7b actually sent once told to edit (Pixe Bench,
 * repo-bugfix, 2026-12-02) - the right fix, written as tool-named tags.
 */
describe("tool calls written as tags named after the tool", () => {
  const offered = ["readFiles", "editFile", "runChecks"];
  const reply =
    '<editFile>\n{\n  "path": "sum.js",\n  "oldText": "return a - b;",\n  "newText": "return a + b;"\n}\n</editFile>\n\n' +
    '<runChecks>\n{\n  "command": "npm test"\n}\n</runChecks>\n\n' +
    "<task_summary>\nFixed the bug in sum.js.\n</task_summary>";

  it("turns each tag into the call it names, in order, and keeps the other text", () => {
    const out = taggedToolCalls(reply, offered)!;
    expect(out.calls.map((c) => c.function!.name)).toEqual(["editFile", "runChecks"]);
    expect(JSON.parse(out.calls[0].function!.arguments!)).toEqual({ path: "sum.js", oldText: "return a - b;", newText: "return a + b;" });
    expect(out.rest).toBe("<task_summary>\nFixed the bug in sum.js.\n</task_summary>");
  });

  it("is applied to a completion that has no real tool call", () => {
    const body = JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: reply } }] });
    const out = repairToolCallsInCompletion(body, offered)!;
    const choice = JSON.parse(out.body).choices[0];
    expect(choice.finish_reason).toBe("tool_calls");
    expect(choice.message.tool_calls).toHaveLength(2);
    expect(choice.message.content).toContain("<task_summary>");
  });

  it("ignores tags for tools that were not offered, and tags that hold prose", () => {
    expect(taggedToolCalls('<deleteRepo>{"all": true}</deleteRepo>', offered)).toBeNull();
    expect(taggedToolCalls("<editFile>change the sum function</editFile>", offered)).toBeNull();
    expect(taggedToolCalls("Use <b>bold</b> here.", offered)).toBeNull();
  });
});

describe("calls wrapped in a tag of the model's choosing", () => {
  it("reads <task>{name, arguments}</task> (the integration agent's reply, Pixe Bench)", () => {
    const calls = textToolCalls('<task> {"name": "editFile", "arguments": {"path": "text.js", "oldText": "a", "newText": "b"}} </task>', ["editFile"])!;
    expect(calls.map((c) => c.function!.name)).toEqual(["editFile"]);
  });

  it("still refuses a tag around prose, or a tag around a tool that was not offered", () => {
    expect(textToolCalls("<task>Fix the bug in sum.js</task>", ["editFile"])).toBeNull();
    expect(textToolCalls('<task>{"name": "dropDatabase", "arguments": {}}</task>', ["editFile"])).toBeNull();
  });
});
