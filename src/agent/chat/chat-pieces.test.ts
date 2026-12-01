import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { tempDir } from "@/test/helpers";

/*
 * Chat's teams, piece by piece: the router's rules, the claim check, the
 * analyst's placeholders, data files (CSV, JSON, XLSX), the real sandbox, the
 * arXiv reader, the Team view's reading of a trace, and what is read aloud.
 */
process.env.PIXE_CHAT_DATA_DIR = tempDir("chat-data");

const { resolveIntent } = await import("@/lib/chat-intent");
const { checkClaims, markUnverified, splitSentences } = await import("@/lib/claim-check");
const { fillReport, handWrittenNumbers } = await import("./data-analyst");
const dataFiles = await import("@/lib/data-files");
const sandbox = await import("./sandbox");
const { parseArxiv, readSources } = await import("./research");
const { buildTeamStatus } = await import("@/lib/team-status");
const { rosterFor } = await import("@/lib/team-roster");
const { speakableText } = await import("@/lib/speakable");

describe("the router", () => {
  const none = { dataFiles: 0, documents: 0, freshData: false };
  it("honours the person's pick over everything", () => {
    expect(resolveIntent("research", "hello", none)).toBe("research");
    expect(resolveIntent("chat", "analyse my data", { ...none, dataFiles: 2 })).toBe("chat");
  });
  it("on auto: fresh data, data words, document deliverables, research wording, else chat", () => {
    expect(resolveIntent("auto", "here you go", { ...none, dataFiles: 1, freshData: true })).toBe("data");
    expect(resolveIntent("auto", "what is the average order value per month?", { ...none, dataFiles: 1 })).toBe("data");
    // Data words with no data are just a question.
    expect(resolveIntent("auto", "what is the average of 3 and 5?", none)).toBe("chat");
    expect(resolveIntent("auto", "Write a one-pager summarising this for the board", { ...none, documents: 1 })).toBe("docs");
    expect(resolveIntent("auto", "Research how photosynthesis evolved", none)).toBe("research");
    expect(resolveIntent("auto", "What does the literature say about sleep and memory?", none)).toBe("research");
    expect(resolveIntent(undefined, "hi there", none)).toBe("chat");
  });
});

describe("claim check", () => {
  const sources = [
    { id: "S1", text: "Lisbon is the capital and largest city of Portugal, with a population of 545,000 within its city limits." },
    { id: "S2", text: "The 1755 earthquake destroyed much of the city." },
  ];
  it("passes sentences that are in their source, fails changed numbers and unrelated claims", () => {
    const r = checkClaims(
      "Lisbon is the capital of Portugal [S1]. Its population is 545,000 within the city limits [S1]. " +
        "Lisbon has 3 million residents [S1]. An earthquake in 1755 destroyed much of the city [S2]. " +
        "It is famous for custard tarts and trams [S2]. The sources do not cover the climate.",
      sources,
    );
    expect(r.cited).toBe(5);
    expect(r.unsupported.map((s) => s.sentence)).toEqual([
      "Lisbon has 3 million residents [S1].",
      "It is famous for custard tarts and trams [S2].",
    ]);
    // "residents" and "million" are nowhere in S1.
    expect(r.unsupported[0].score).toBeLessThan(0.6);
    // A changed figure fails even when the words match.
    expect(checkClaims("Lisbon has a population of 600,000 within its city limits [S1].", sources).unsupported[0].missingNumbers).toEqual(["600000"]);
    expect(r.uncited).toBe(1);
    expect(markUnverified("Lisbon has 3 million residents [S1].", r)).toBe("Lisbon has 3 million residents [S1]. *(unverified)*");
  });
  it("names a marker with no source", () => {
    expect(checkClaims("Something happened [S9].", sources).unknownMarkers).toEqual(["S9"]);
  });
  it("splits sentences but keeps their markers, and skips headings", () => {
    expect(splitSentences("# Title\nOne thing [D1]. Another thing [D2][D3]. A third.")).toEqual(["One thing [D1].", "Another thing [D2][D3].", "A third."]);
  });
});

describe("the analyst's report", () => {
  it("fills placeholders from the re-run, and refuses hand-written figures", () => {
    const r = fillReport("Revenue was {{revenue}} over {{orders}} orders, up {{growth}}%. In 2024 we had 3 regions.", { revenue: 12345.678, orders: 42, growth: 7.25 });
    expect(r.text).toBe("Revenue was 12,346 over 42 orders, up 7.25%. In 2024 we had 3 regions.");
    expect(r.figures).toBe(3);
    expect(r.unknown).toEqual([]);
    expect(r.handWritten).toEqual([]);
    expect(fillReport("Total {{total}}", {}).unknown).toEqual(["total"]);
    expect(handWrittenNumbers("Average was 41.5 and 1,200 orders, 12% up. 1. First point")).toEqual(["41.5", "1,200", "12%"]);
  });
});

describe("data files", () => {
  it("parses quoted CSV fields, commas and newlines inside quotes", () => {
    expect(dataFiles.parseCsv('name,note\n"Smith, J","said ""hi""\nthen left"\nLee,ok\n')).toEqual([
      ["name", "note"],
      ["Smith, J", 'said "hi"\nthen left'],
      ["Lee", "ok"],
    ]);
  });

  it("reads an XLSX workbook with shared strings, numbers and gaps", async () => {
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    zip.file("xl/workbook.xml", '<workbook><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/></sheets></workbook>');
    zip.file("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
    zip.file("xl/sharedStrings.xml", "<sst><si><t>month</t></si><si><t>total</t></si><si><t>Jan &amp; Feb</t></si></sst>");
    zip.file(
      "xl/worksheets/sheet1.xml",
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>42.5</v></c></row></sheetData></worksheet>',
    );
    const bytes = await zip.generateAsync({ type: "uint8array" });
    expect(await dataFiles.readXlsx(bytes)).toEqual([{ name: "Sales", rows: [["month", "total"], ["Jan & Feb", "", "42.5"]] }]);
  });

  it("stores a JSON array as a table, and describes it", async () => {
    const tables = await dataFiles.storeDataFile("proj-json", "../../evil name.json", new TextEncoder().encode(JSON.stringify([{ a: 1, b: "x" }, { a: 2, c: true }])));
    expect(tables[0].file).toBe("evil_name.csv");
    expect(tables[0].summary).toMatchObject({ rows: 2, columns: [{ name: "a", type: "number" }, { name: "b" }, { name: "c" }] });
    expect(dataFiles.listDataFiles("proj-json")).toEqual(["evil_name.csv", "evil_name.json"]);
    expect(() => dataFiles.projectDataDir("../x")).toThrow();
  });
});

describe("the sandbox", () => {
  it("runs analysis code over the data, draws charts, and reports figures", async () => {
    await dataFiles.storeDataFile("proj-sbx", "sales.csv", new TextEncoder().encode("region,amount\nNorth,100\nSouth,$250\nNorth,50\n"));
    const dirs = sandbox.prepareRunDir("proj-sbx", "run-1");
    const r = await sandbox.runInSandbox(
      dirs,
      `const d = require("./pixe-data.cjs");
       const rows = d.load("sales.csv");
       const by = d.aggregate(rows, "region", (rs) => d.sum(d.pluck(rs, "amount")));
       d.chart({ type: "bar", title: "By region", labels: Object.keys(by), values: Object.values(by) });
       d.result({ total: d.sum(d.pluck(rows, "amount")), north: by.North });`,
      "analysis.cjs",
    );
    expect(r.exitCode).toBe(0);
    expect(r.result).toEqual({ total: 400, north: 150 });
    expect(r.charts).toEqual(["chart-1.svg"]);
    expect(fs.readFileSync(path.join(dirs.outDir, "chart-1.svg"), "utf8")).toMatch(/^<svg [^>]*>[\s\S]*By region/);
  }, 30_000);

  it("cannot reach the network, read outside the project, start processes, or see Pixe's environment", async () => {
    const dirs = sandbox.prepareRunDir("proj-sbx", "run-2");
    const outside = path.join(os.tmpdir(), `pixe-secret-${Date.now()}.txt`);
    fs.writeFileSync(outside, "secret");
    const r = await sandbox.runInSandbox(
      dirs,
      `const fs = require("fs"); const out = {};
       try { fs.readFileSync(${JSON.stringify(outside)}); out.read = "read"; } catch (e) { out.read = e.code; }
       try { require("child_process").execSync("echo hi"); out.child = "ran"; } catch (e) { out.child = e.code; }
       try { fs.writeFileSync(require("path").join(process.env.PIXE_DATA_DIR, "x.csv"), "x"); out.write = "wrote"; } catch (e) { out.write = e.code; }
       out.db = process.env.DATABASE_URL ?? null;
       fetch("https://example.com").then(() => { out.net = "reached"; }, (e) => { out.net = e.message; })
         .finally(() => console.log(JSON.stringify(out)));`,
    );
    const out = JSON.parse(r.stdout.trim().split("\n").at(-1)!);
    expect(out).toEqual({
      read: "ERR_ACCESS_DENIED",
      child: "ERR_ACCESS_DENIED",
      write: "ERR_ACCESS_DENIED",
      db: null,
      net: "network access is disabled in the analysis sandbox",
    });
  }, 30_000);

  it("stops code that runs too long", async () => {
    const dirs = sandbox.prepareRunDir("proj-sbx", "run-3");
    const r = await sandbox.runInSandbox(dirs, "while (true) {}", "loop.cjs", 1_500);
    expect(r.timedOut).toBe(true);
    expect(sandbox.describeRun(r)).toMatch(/ran out of time/);
  }, 30_000);
});

describe("research", () => {
  it("reads arXiv's feed", () => {
    const xml = `<feed><entry><id>http://arxiv.org/abs/2401.00001v1</id><published>2024-01-02T00:00:00Z</published><title>Sleep and
      Memory</title><summary>We find that sleep &amp; rest consolidate memory.</summary></entry></feed>`;
    expect(parseArxiv(xml)).toEqual([
      { title: "Sleep and Memory (arXiv, 2024-01-02)", url: "http://arxiv.org/abs/2401.00001v1", kind: "arxiv", text: "Sleep and Memory. We find that sleep & rest consolidate memory." },
    ]);
  });
  it("keeps only passages that bear on the question, labelled by source", () => {
    const { block, checkable } = readSources(
      [
        { id: "S1", title: "Lisbon", url: "u1", kind: "wikipedia", text: "Lisbon is the capital of Portugal.\n\nIt is known for trams." },
        { id: "S2", title: "Volcanoes", url: "u2", kind: "wikipedia", text: "Volcanoes erupt lava." },
      ],
      ["capital of Portugal"],
    );
    expect(checkable.map((c) => c.id)).toEqual(["S1"]);
    expect(block).toMatch(/^\[S1\] Lisbon\n/);
  });
});

describe("the Team view", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
  const base = { projectId: "p", runId: "r" };
  it("reads a chat run: the branch, who worked, what the checks decided", () => {
    const entries = [
      { ...base, kind: "note", seq: 1, at: at(1), agent: "router", label: "gate: router chose data", detail: "auto" },
      ...[2, 4, 6].map((s, i) => ({ ...base, kind: "model", seq: 2 + i, at: at(s), agent: "data-analyst", endpoint: "x", model: "m", messages: 2, requestChars: 400, estTokens: 100, toolsOffered: [], maxTokens: null, status: 200, ok: true, latencyMs: 1000, attempts: 1, usage: { prompt: 100, completion: 20 }, toolCalls: [], finishReason: "stop", repaired: 0, dropped: [], error: null, replayed: false, response: JSON.stringify({ choices: [{ message: { content: `reply ${s}` } }] }) })),
      { ...base, kind: "tool", seq: 9, at: at(5), agent: "data-analyst", tool: "runCode", args: "{}", latencyMs: 300, resultChars: 50, ok: true, pruned: false, repeat: 1, reminder: false, error: null },
      { ...base, kind: "note", seq: 10, at: at(7), agent: "rerun-check", label: "gate: re-run check passed", detail: "3 figures" },
    ] as never;
    const s = buildTeamStatus(rosterFor("chat"), entries, { running: false, outcome: "RESULT" });
    expect(s.branchUsed).toBe("data");
    expect(s.members["data-analyst"]).toMatchObject({ state: "done", calls: 3, requests: 3, tokensIn: 300, last: "reply 6" });
    expect(s.members["data-analyst"].tools).toEqual([{ name: "runCode", count: 1, errors: 0 }]);
    expect(s.members["rerun-check"]).toMatchObject({ state: "passed", last: "re-run check passed - 3 figures" });
    expect(s.members["chat-agent"].state).toBe("idle");
    // Three calls in a row by one agent are one segment of the timeline.
    expect(s.timeline).toHaveLength(1);
    expect(s.timeline[0]).toMatchObject({ id: "data-analyst", calls: 3 });
    expect(s.active).toBeNull();
  });
  it("marks the member working now, while the run is going", () => {
    const entries = [{ ...base, kind: "note", seq: 1, at: at(1), agent: "router", label: "gate: router chose research" }] as never;
    expect(buildTeamStatus(rosterFor("chat"), entries, { running: true, outcome: null }).active).toBe("router");
  });
});

describe("read aloud", () => {
  it("reads the prose, not markers, links or footers", () => {
    expect(
      speakableText("# Findings\nSales rose [S1] *(unverified)*. See https://x.y/z.\n[[chart:r/out/c.svg]]\n\nSources:\n[S1] A - https://a"),
    ).toBe("Findings Sales rose . See");
  });
});
