import { defaultAcceptance, defaultEnv } from "./derive";
import { cleanText, validateAppSpec, type AppSpec, type EntitySpec, type FieldSpec } from "./schema";

/**
 * Specs from the planning agent and from stored rows, and keeping a spec in
 * step with follow-ups and with the code.
 */

const SPEC_TAG = /<app_spec>([\s\S]*?)<\/app_spec>/i;

/** Plural URL segment for an entity name: "Customer" -> "customers". */
export function pluralSegment(name: string): string {
  const kebab = name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  if (/(s|x|ch|sh)$/.test(kebab)) return `${kebab}es`;
  if (/[^aeiou]y$/.test(kebab)) return `${kebab.slice(0, -1)}ies`;
  return `${kebab}s`;
}

const titleCase = (s: string) => s.replace(/(^|[\s-])\w/g, (c) => c.toUpperCase());

/** Fills the fields a model usually leaves out, before validation. */
function normalise(raw: Record<string, unknown>): Record<string, unknown> {
  const entities = Array.isArray(raw.entities) ? (raw.entities as Record<string, unknown>[]) : [];
  // Display text from a model is cleaned, not trusted: it ends up in generated source.
  const text = (v: unknown, max: number) => (typeof v === "string" ? cleanText(v, max) : v);
  return {
    ...raw,
    name: text(raw.name, 80),
    purpose: text(raw.purpose, 600),
    kind: raw.kind ?? (entities.length ? "fullstack" : "static"),
    entities: entities.map((e) => {
      const name = String(e.name ?? "").replace(/[^A-Za-z0-9]/g, "");
      const pascal = name ? name.charAt(0).toUpperCase() + name.slice(1) : name;
      const label = cleanText(String(e.label ?? titleCase(pascal.replace(/([a-z])([A-Z])/g, "$1 $2"))), 60);
      const fields = Array.isArray(e.fields) ? (e.fields as Record<string, unknown>[]) : [];
      return {
        ...e,
        name: pascal,
        plural: e.plural ?? pluralSegment(pascal),
        label,
        pluralLabel: cleanText(String(e.pluralLabel ?? (label.endsWith("y") ? `${label.slice(0, -1)}ies` : `${label}s`)), 60),
        fields: fields.map((fld) => ({
          ...fld,
          label: cleanText(String(fld.label ?? titleCase(String(fld.name ?? "").replace(/([a-z])([A-Z])/g, "$1 $2"))), 60),
        })),
      };
    }),
  };
}

/** A validated spec from text containing <app_spec>{...}</app_spec>, or the errors. */
export function parseSpecFromText(text: string): { spec: AppSpec | null; errors: string[] } {
  const m = SPEC_TAG.exec(text);
  if (!m) return { spec: null, errors: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(m[1].trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch (e) {
    return { spec: null, errors: [`app_spec is not valid JSON: ${(e as Error).message}`] };
  }
  if (!raw || typeof raw !== "object") return { spec: null, errors: ["app_spec is not an object"] };
  const normalised = normalise(raw as Record<string, unknown>);
  const first = validateAppSpec(normalised);
  if (!first.ok) return { spec: null, errors: first.errors };
  return { spec: complete(first.spec), errors: [] };
}

/** Adds the env and acceptance entries that follow from the rest of the spec. */
export function complete(spec: AppSpec): AppSpec {
  const env = new Map(defaultEnv(spec).map((v) => [v.name, v]));
  for (const v of spec.env) env.set(v.name, v);
  const acceptance = new Map(defaultAcceptance(spec).map((a) => [a.id, a]));
  for (const a of spec.acceptance) acceptance.set(a.id, a);
  return { ...spec, env: [...env.values()], acceptance: [...acceptance.values()] };
}

/** A stored spec, or null when absent or no longer valid. */
export function readStoredSpec(raw: string | null | undefined): AppSpec | null {
  if (!raw) return null;
  try {
    const checked = validateAppSpec(JSON.parse(raw));
    return checked.ok ? checked.spec : null;
  } catch {
    return null;
  }
}

/**
 * Merge a newer spec into an existing one without losing anything.
 *
 * Entities, pages, integrations and env vars are matched by their identity
 * (name, path, var name). What the update mentions is updated; what it does
 * not mention is kept - a follow-up that adds a field to customers must not
 * drop the orders entity it never talked about.
 */
export function mergeAppSpec(base: AppSpec, update: AppSpec): AppSpec {
  const byKey = <T>(items: T[], key: (t: T) => string, more: T[]) => {
    const map = new Map(items.map((i) => [key(i), i]));
    for (const i of more) map.set(key(i), { ...(map.get(key(i)) ?? {}), ...i } as T);
    return [...map.values()];
  };
  const entities = byKey(base.entities, (e) => e.name, []).map((e) => e);
  for (const u of update.entities) {
    const existing = entities.find((e) => e.name === u.name);
    if (!existing) {
      entities.push(u);
      continue;
    }
    const fields = [...existing.fields];
    for (const fu of u.fields) {
      const i = fields.findIndex((x) => x.name === fu.name);
      if (i >= 0) fields[i] = { ...fields[i], ...fu };
      else fields.push(fu);
    }
    Object.assign(existing, { ...existing, ...u, fields });
  }
  return complete({
    ...base,
    purpose: update.purpose || base.purpose,
    kind: base.kind === "fullstack" || update.kind === "fullstack" ? "fullstack" : "static",
    pages: byKey(base.pages, (p) => p.path, update.pages),
    entities,
    roles: [...new Set([...base.roles, ...update.roles])],
    auth: update.auth.required ? update.auth : base.auth,
    integrations: byKey(base.integrations, (i) => i.name, update.integrations),
    env: byKey(base.env, (v) => v.name, update.env),
    acceptance: [],
  });
}

const PRISMA_TYPE: Record<string, FieldSpec["type"]> = {
  String: "string",
  Int: "int",
  Float: "float",
  Boolean: "boolean",
  DateTime: "date",
};

/**
 * Bring the spec's fields in line with the data model the code actually has.
 *
 * A follow-up handled by the coding agent may add a column to the Prisma
 * schema. The spec learns about it here, so it stays a description of the app
 * rather than of its first draft. Nothing is ever removed: an entity the spec
 * declares and the code lacks stays declared, and the consistency check
 * reports it as missing.
 */
export function syncSpecWithCode(spec: AppSpec, files: Record<string, string>): AppSpec {
  const schema = files["prisma/schema.prisma"];
  if (!schema) return spec;
  const entities = spec.entities.map((entity): EntitySpec => {
    const block = new RegExp(`model\\s+${entity.name}\\s*\\{([\\s\\S]*?)\\n\\}`, "m").exec(schema)?.[1];
    if (!block) return entity;
    const fields = [...entity.fields];
    for (const line of block.split("\n")) {
      const m = /^\s*([a-z][A-Za-z0-9]*)\s+(String|Int|Float|Boolean|DateTime)(\?)?/.exec(line);
      if (!m || ["id", "createdAt", "updatedAt", "ownerId"].includes(m[1])) continue;
      if (fields.some((x) => x.name === m[1])) continue;
      fields.push({
        name: m[1],
        label: titleCase(m[1].replace(/([a-z])([A-Z])/g, "$1 $2")),
        type: PRISMA_TYPE[m[2]],
        required: !m[3],
        unique: /@unique/.test(line),
        searchable: false,
      });
    }
    return fields.length === entity.fields.length ? entity : { ...entity, fields };
  });
  return { ...spec, entities };
}

/** A stable fingerprint of what the data layer is generated from. */
export function specFingerprint(spec: AppSpec): string {
  const relevant = JSON.stringify({ e: spec.entities, a: spec.auth, i: spec.integrations });
  let h = 0;
  for (let i = 0; i < relevant.length; i++) h = (Math.imul(31, h) + relevant.charCodeAt(i)) | 0;
  return h.toString(36);
}
