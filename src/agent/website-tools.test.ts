import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { dirSandbox, tempDir } from "@/test/helpers";

/*
 * The file writer, against a real directory: several files per call, a
 * syntax check on each, and the missing-import warning computed after the
 * whole batch is on disk.
 */

const dir = tempDir("website-tools");
vi.mock("@/inngest/utils", () => ({ getSandbox: async () => dirSandbox(dir) }));
vi.mock("@/inngest/sandbox", () => ({ whenServerReady: async () => undefined }));
vi.mock("@/lib/run-context", () => ({ recordLiveFile: async () => undefined }));

const { createWebsiteTools } = await import("./website-tools");

function tools() {
  const state = { files: {} as Record<string, string> };
  const t = createWebsiteTools<typeof state>({
    projectId: "p",
    sandboxId: "s",
    logActivity: async () => undefined,
    verify: async () => ({ passed: true, report: "OK" }),
  });
  const network = { state: { data: state } };
  const write = (args: unknown) => t.createOrUpdateFilesTool.handler(args as never, { network } as never) as Promise<string>;
  return { write, state };
}

const PAGE = 'import Hero from "./hero";\n\nexport default function Page() {\n  return <Hero />;\n}\n';
const HERO = 'export default function Hero() {\n  return <h1 className="text-4xl">Ember &amp; Oak</h1>;\n}\n';

describe("createOrUpdateFiles", () => {
  it("writes a page and the component it imports in one call, with no missing-import warning between them", async () => {
    const { write, state } = tools();
    const out = await write({ files: [{ path: "app/page.tsx", content: PAGE }, { path: "app/hero.tsx", content: HERO }] });
    expect(out).toBe("OK: wrote app/page.tsx\nOK: wrote app/hero.tsx");
    expect(fs.readFileSync(path.join(dir, "app", "hero.tsx"), "utf8")).toBe(HERO);
    expect(Object.keys(state.files).sort()).toEqual(["app/hero.tsx", "app/page.tsx"]);
  });

  it("refuses a file that does not parse, with its line, and still writes the others", async () => {
    const { write } = tools();
    const out = await write({
      files: [
        { path: "app/about/page.tsx", content: "export default function About() {\n  return <main>About</main>;\n" },
        { path: "app/contact/page.tsx", content: "export default function Contact() {\n  return <main>Contact</main>;\n}\n" },
      ],
    });
    expect(out).toMatch(/^OK: wrote app\/contact\/page\.tsx/);
    expect(out).toMatch(/NOT WRITTEN app\/about\/page\.tsx: it does not parse - line \d+:\d+/);
    expect(fs.existsSync(path.join(dir, "app", "about", "page.tsx"))).toBe(false);
  });

  it("still says which imports are missing, with the path to create", async () => {
    const { write } = tools();
    const out = await write({ files: [{ path: "app/menu/page.tsx", content: 'import Dishes from "../dishes";\nexport default function M() { return <Dishes />; }\n' }] });
    expect(out).toContain('"../dishes" in app/menu/page.tsx (create it at "app/dishes.tsx"');
  });

  it("accepts the old one-file shape from a conversation that began before the change", async () => {
    const { write } = tools();
    expect(await write({ path: "app/legacy.tsx", content: "export const x = 1;\n" })).toBe("OK: wrote app/legacy.tsx");
  });
});
