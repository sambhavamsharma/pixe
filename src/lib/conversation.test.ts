import type { Message } from "@inngest/agent-kit";
import { describe, expect, it } from "vitest";

import { filesNamedIn } from "@/agent/run-task";
import { conversationMessages } from "./conversation";

/*
 * Two bugs found by reading Pixe Bench traces of repo-mode runs:
 *  - every request reached the model twice, because the history was loaded
 *    after the new message had been saved and then the message was appended;
 *  - the editor was never shown the files its plan named, because the
 *    pattern that finds them had a backspace where "\b" was meant.
 */
const user = (content: string) => ({ type: "text", role: "user", content }) as Message;
const assistant = (content: string) => ({ type: "text", role: "assistant", content }) as Message;

describe("conversationMessages", () => {
  it("puts the new message last, after the earlier turns", () => {
    const out = conversationMessages([user("hi"), assistant("hello")], "fix sum.js");
    expect(out.map((m) => (m as { content: string }).content)).toEqual(["hi", "hello", "fix sum.js"]);
  });

  it("does not send the new message twice when the history already ends with it", () => {
    const out = conversationMessages([user("hi"), assistant("hello"), user("fix sum.js")], "fix sum.js");
    expect(out.map((m) => (m as { content: string }).content)).toEqual(["hi", "hello", "fix sum.js"]);
  });

  it("keeps an earlier identical message that is not the last one", () => {
    const out = conversationMessages([user("again"), assistant("ok")], "again");
    expect(out).toHaveLength(3);
  });
});

describe("filesNamedIn", () => {
  it("finds the files a plan names, once each", () => {
    const plan = "<plan>1. sum.js - fix the operator. 2. Run ./sum.js tests; see src/lib/text.ts and README.md</plan>";
    expect(filesNamedIn(plan)).toEqual(["sum.js", "src/lib/text.ts", "README.md"]);
  });

  it("ignores version numbers and plain sentences", () => {
    expect(filesNamedIn("Use Node 20.1 and version 1.2.3. Done.")).toEqual([]);
  });
});
