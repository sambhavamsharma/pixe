import fs from "node:fs";
import path from "node:path";

/**
 * Data files uploaded to a chat - CSV, TSV, JSON, XLSX - kept as files so the
 * data analyst (src/agent/chat/data-analyst.ts) can run code over them.
 *
 * Documents are reduced to text and passages; a table cannot be: "what is the
 * average order value by month" needs every row, exactly. So a data upload is
 * stored whole under `.chat-data/<projectId>/data/` (a git-ignored runtime
 * folder, like `.uploads/`), with a short description indexed alongside the
 * other documents so an ordinary question can still see what is in it.
 *
 * XLSX is read with jszip (already a dependency, for exports) and each sheet
 * becomes its own CSV: no spreadsheet library, and nothing in the file runs.
 */

export const DATA_EXTENSIONS = ["csv", "tsv", "json", "xlsx"] as const;

export const isDataFile = (name: string): boolean =>
  (DATA_EXTENSIONS as readonly string[]).includes(name.slice(name.lastIndexOf(".") + 1).toLowerCase());

export const chatDataRoot = (): string => path.resolve(process.env.PIXE_CHAT_DATA_DIR ?? ".chat-data");

const SAFE_PROJECT = /^[A-Za-z0-9_-]{1,64}$/;

/** A project's data folder. Refuses anything that is not a plain id. */
export function projectDataDir(projectId: string): string {
  if (!SAFE_PROJECT.test(projectId)) throw new Error("bad project id");
  return path.join(chatDataRoot(), projectId);
}

/** A file name that is safe on every platform and inside the folder. */
export function safeFileName(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 80);
  return cleaned || "data.csv";
}

/* ------------------------------------------------------------------ CSV */

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

export function toCsv(rows: readonly (readonly string[])[]): string {
  const esc = (f: string) => (/[",\n\r]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f);
  return rows.map((r) => r.map((f) => esc(String(f ?? ""))).join(",")).join("\n") + "\n";
}

/* ----------------------------------------------------------------- XLSX */

const xmlText = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Column letters to a zero-based index: "A" -> 0, "AB" -> 27. */
const colIndex = (ref: string) => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  return [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
};

/** Every sheet of a workbook as rows of strings. Formulas give their cached value. */
export async function readXlsx(buffer: Uint8Array): Promise<{ name: string; rows: string[][] }[]> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buffer);
  const shared: string[] = [];
  const sst = await zip.file("xl/sharedStrings.xml")?.async("string");
  if (sst) {
    for (const si of sst.match(/<si>[\s\S]*?<\/si>/g) ?? []) {
      shared.push(xmlText((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join("")));
    }
  }
  const workbook = (await zip.file("xl/workbook.xml")?.async("string")) ?? "";
  const rels = (await zip.file("xl/_rels/workbook.xml.rels")?.async("string")) ?? "";
  const sheets: { name: string; rows: string[][] }[] = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"[^>]*\/>/g)) {
    const target = new RegExp(`Id="${m[2]}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] ?? new RegExp(`Target="([^"]+)"[^>]*Id="${m[2]}"`).exec(rels)?.[1];
    if (!target) continue;
    const file = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    const xml = await zip.file(file)?.async("string");
    if (!xml) continue;
    const rows: string[][] = [];
    for (const r of xml.match(/<row\b[\s\S]*?<\/row>/g) ?? []) {
      const row: string[] = [];
      for (const c of r.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
        const ref = /\br="([A-Z]+)\d+"/.exec(c)?.[1] ?? "";
        const type = /\bt="([^"]+)"/.exec(c)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1];
        const inline = /<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/.exec(c)?.[1];
        const value = type === "s" && v != null ? (shared[Number(v)] ?? "") : type === "inlineStr" ? xmlText(inline ?? "") : xmlText(v ?? "");
        const at = ref ? colIndex(ref) : row.length;
        while (row.length < at) row.push("");
        row[at] = value;
      }
      rows.push(row);
    }
    sheets.push({ name: xmlText(m[1]), rows: rows.filter((x) => x.some((f) => f !== "")) });
  }
  return sheets;
}

/* -------------------------------------------------------------- summary */

export interface TableSummary {
  file: string;
  rows: number;
  columns: { name: string; type: "number" | "date" | "text"; example: string }[];
}

const NUMERIC = /^-?[\d,]*\.?\d+(e-?\d+)?%?$/i;
const DATE = /^\d{4}-\d{2}-\d{2}|^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/;

export function summarizeTable(file: string, rows: string[][]): TableSummary {
  const [header = [], ...body] = rows;
  const columns = header.map((name, i) => {
    const values = body.map((r) => (r[i] ?? "").trim()).filter(Boolean).slice(0, 200);
    const type: "number" | "date" | "text" =
      values.length && values.every((v) => NUMERIC.test(v.replace(/[$€£]/g, ""))) ? "number" : values.length && values.every((v) => DATE.test(v)) ? "date" : "text";
    return { name: name.trim() || `column_${i + 1}`, type, example: values[0] ?? "" };
  });
  return { file, rows: body.length, columns };
}

export function describeTable(s: TableSummary, sample: string[][]): string {
  return (
    `Data file ${s.file}: ${s.rows} rows, ${s.columns.length} columns.\n` +
    `Columns: ${s.columns.map((c) => `${c.name} (${c.type}${c.example ? `, e.g. ${c.example.slice(0, 30)}` : ""})`).join("; ")}\n` +
    `First rows:\n${toCsv(sample.slice(0, 11))}`
  );
}

/**
 * Store an uploaded data file. Returns one table per stored CSV (a workbook
 * gives one per sheet), described for retrieval.
 */
export async function storeDataFile(projectId: string, name: string, bytes: Uint8Array): Promise<{ file: string; summary: TableSummary; description: string }[]> {
  const dir = path.join(projectDataDir(projectId), "data");
  fs.mkdirSync(dir, { recursive: true });
  const safe = safeFileName(name);
  const ext = safe.slice(safe.lastIndexOf(".") + 1).toLowerCase();
  const stem = safe.slice(0, safe.lastIndexOf(".")) || "data";
  const tables: { file: string; rows: string[][] }[] = [];

  if (ext === "xlsx") {
    const sheets = await readXlsx(bytes);
    if (!sheets.length) throw new Error("the workbook has no readable sheets");
    for (const s of sheets) tables.push({ file: `${stem}${sheets.length > 1 ? `-${safeFileName(s.name).replace(/\.[^.]*$/, "")}` : ""}.csv`, rows: s.rows });
  } else if (ext === "json") {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    const list = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { data?: unknown })?.data) ? (parsed as { data: unknown[] }).data : null;
    if (list && list.every((x) => x && typeof x === "object" && !Array.isArray(x))) {
      const keys = [...new Set(list.flatMap((x) => Object.keys(x as object)))];
      tables.push({ file: `${stem}.csv`, rows: [keys, ...list.map((x) => keys.map((k) => { const v = (x as Record<string, unknown>)[k]; return v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); }))] });
    }
    // Any JSON is kept as itself too: nested data is for code, not a table.
    fs.writeFileSync(path.join(dir, safe), bytes);
  } else {
    const text = new TextDecoder().decode(bytes);
    tables.push({ file: `${stem}.csv`, rows: parseCsv(text, ext === "tsv" ? "\t" : text.slice(0, 2000).split("\n")[0].includes(";") && !text.slice(0, 2000).split("\n")[0].includes(",") ? ";" : ",") });
  }

  return tables.map((t) => {
    fs.writeFileSync(path.join(dir, t.file), toCsv(t.rows));
    const summary = summarizeTable(t.file, t.rows);
    return { file: t.file, summary, description: describeTable(summary, t.rows) };
  });
}

/** The data files a project has, as stored. */
export function listDataFiles(projectId: string): string[] {
  try {
    return fs.readdirSync(path.join(projectDataDir(projectId), "data")).filter((f) => isDataFile(f)).sort();
  } catch {
    return [];
  }
}
