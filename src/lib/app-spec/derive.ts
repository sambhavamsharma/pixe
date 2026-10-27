import {
  appSpecSchema,
  cleanText,
  SPEC_VERSION,
  validateAppSpec,
  type AcceptanceCriterion,
  type AppSpec,
  type EntitySpec,
  type EnvVarSpec,
  type FieldSpec,
} from "./schema";

/**
 * Turning a request into an application spec without a model.
 *
 * The planning agent is asked for a spec too (see parse.ts), but a small local
 * model may not produce one, and a full-stack build must not depend on that.
 * So the obvious cases are recognised here by rule: a request to manage, track
 * or store some kind of record gets an entity for it, with fields drawn from a
 * small library of common records or, failing that, a sensible minimum. A
 * request for a landing page or portfolio is not an application and gets no
 * spec at all - it stays a site of pages, exactly as before.
 */

type Draft = Pick<EntitySpec, "name" | "plural" | "label" | "pluralLabel"> & { fields: Partial<FieldSpec>[] };

const f = (name: string, label: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): Partial<FieldSpec> => ({
  name,
  label,
  type,
  ...extra,
});

/** Records common enough to know their fields. */
const LIBRARY: { match: RegExp; entity: Draft }[] = [
  {
    match: /\b(customers?|clients?|crm)\b/i,
    entity: {
      name: "Customer",
      plural: "customers",
      label: "Customer",
      pluralLabel: "Customers",
      fields: [
        f("name", "Name", "string", { required: true, max: 120, searchable: true }),
        f("email", "Email", "email", { required: true, max: 200, searchable: true }),
        f("phone", "Phone", "phone", { max: 40 }),
        f("company", "Company", "string", { max: 120, searchable: true }),
        f("status", "Status", "enum", { required: true, options: ["lead", "active", "inactive"] }),
        f("notes", "Notes", "text", { max: 2000 }),
      ],
    },
  },
  {
    match: /\b(tasks?|to-?dos?)\b/i,
    entity: {
      name: "Task",
      plural: "tasks",
      label: "Task",
      pluralLabel: "Tasks",
      fields: [
        f("title", "Title", "string", { required: true, max: 160, searchable: true }),
        f("description", "Description", "text", { max: 2000, searchable: true }),
        f("status", "Status", "enum", { required: true, options: ["todo", "doing", "done"] }),
        f("priority", "Priority", "enum", { required: true, options: ["low", "medium", "high"] }),
        f("dueDate", "Due date", "date"),
      ],
    },
  },
  {
    match: /\b(contacts?|address book)\b/i,
    entity: {
      name: "Contact",
      plural: "contacts",
      label: "Contact",
      pluralLabel: "Contacts",
      fields: [
        f("name", "Name", "string", { required: true, max: 120, searchable: true }),
        f("email", "Email", "email", { max: 200, searchable: true }),
        f("phone", "Phone", "phone", { max: 40 }),
        f("notes", "Notes", "text", { max: 2000 }),
      ],
    },
  },
  {
    match: /\b(products?|inventory|stock|catalog(ue)?)\b/i,
    entity: {
      name: "Product",
      plural: "products",
      label: "Product",
      pluralLabel: "Products",
      fields: [
        f("name", "Name", "string", { required: true, max: 160, searchable: true }),
        f("sku", "SKU", "string", { required: true, max: 60, searchable: true }),
        f("price", "Price", "float", { required: true, min: 0 }),
        f("stock", "Stock", "int", { required: true, min: 0 }),
        f("description", "Description", "text", { max: 2000 }),
      ],
    },
  },
  {
    match: /\b(notes?|journal)\b/i,
    entity: {
      name: "Note",
      plural: "notes",
      label: "Note",
      pluralLabel: "Notes",
      fields: [
        f("title", "Title", "string", { required: true, max: 160, searchable: true }),
        f("body", "Body", "text", { required: true, max: 10000, searchable: true }),
      ],
    },
  },
  {
    match: /\b(employees?|staff|team members?)\b/i,
    entity: {
      name: "Employee",
      plural: "employees",
      label: "Employee",
      pluralLabel: "Employees",
      fields: [
        f("name", "Name", "string", { required: true, max: 120, searchable: true }),
        f("email", "Email", "email", { required: true, max: 200, searchable: true }),
        f("role", "Role", "string", { max: 80, searchable: true }),
        f("department", "Department", "string", { max: 80 }),
      ],
    },
  },
];

/** Wording that asks for an application with data, not a page about something. */
const DATA_INTENT =
  /\b(manage|management|manager|track|tracker|tracking|crud|database|persist|store|records?|admin|dashboard|inventory|crm|add,? edit|create,? (read|edit|update)|edit and delete|list of|keep a list)\b/i;

/** Wording that asks for pages, where a data layer would be unwanted machinery. */
const STATIC_INTENT = /\b(landing (site|page)|portfolio|marketing (site|page)|brochure|one-pager|blog post)\b/i;

const AUTH_INTENT =
  /\b(log ?in|sign ?in|sign ?up|register|accounts?|authentication|auth\b|private|per[- ]user|their own|my own|each user|multi-?user|roles?)\b/i;

/** A generic record from "manage my <things>" when nothing in the library matches. */
function genericEntity(prompt: string): Draft | null {
  const m = /\b(?:manage|track|store|catalog(?:ue)?|organi[sz]e|keep track of)\s+(?:my |our |all |the )?([a-z][a-z-]{2,30})\b/i.exec(prompt);
  if (!m) return null;
  let word = m[1].toLowerCase().replace(/-+/g, "-");
  if (["it", "them", "things", "stuff", "data", "everything", "work", "time", "my", "our"].includes(word)) return null;
  const plural = word.endsWith("s") ? word : `${word}s`;
  word = word.endsWith("ies") ? `${word.slice(0, -3)}y` : word.endsWith("s") ? word.slice(0, -1) : word;
  const name = word.replace(/(^|-)([a-z])/g, (_x, _d, c: string) => c.toUpperCase());
  const label = word.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return {
    name,
    plural,
    label,
    pluralLabel: `${label}s`.replace(/ys$/, "ies").replace(/ss$/, "s"),
    fields: [
      f("name", "Name", "string", { required: true, max: 160, searchable: true }),
      f("description", "Description", "text", { max: 2000, searchable: true }),
    ],
  };
}

/** The env every full-stack app needs, plus one per integration. */
export function defaultEnv(spec: Pick<AppSpec, "auth" | "integrations">): EnvVarSpec[] {
  const env: EnvVarSpec[] = [
    {
      name: "DATABASE_URL",
      required: true,
      secret: false,
      description: "SQLite database file, relative to prisma/",
      example: "file:./dev.db",
    },
  ];
  if (spec.auth.required) {
    env.push(
      {
        name: "SESSION_SECRET",
        required: true,
        secret: true,
        description: "Signs session cookies. Any long random string - generate one with: openssl rand -hex 32",
        example: "",
      },
      {
        name: "ADMIN_EMAILS",
        required: false,
        secret: false,
        description: "Comma-separated emails that get the admin role when they register (optional)",
        example: "",
      },
      {
        name: "COOKIE_SECURE",
        required: false,
        secret: false,
        description: "Set to false only to try a production build over plain http on localhost",
        example: "",
      },
    );
  }
  for (const i of spec.integrations) {
    env.push({ name: i.baseUrlEnv, required: true, secret: false, description: `${i.label} API base URL`, example: "https://api.example.com" });
    if (i.apiKeyEnv) env.push({ name: i.apiKeyEnv, required: true, secret: true, description: `${i.label} API key`, example: "" });
  }
  if (spec.integrations.length) {
    env.push(
      { name: "INTEGRATIONS_ALLOW_LOCAL", required: false, secret: false, description: "true only for a local mock server in development or tests", example: "" },
      { name: "INTEGRATION_TIMEOUT_MS", required: false, secret: false, description: "Per-request timeout for integrations (default 10000)", example: "" },
      { name: "INTEGRATION_MAX_BYTES", required: false, secret: false, description: "Largest integration response accepted (default 1000000)", example: "" },
    );
  }
  return env;
}

/** Acceptance criteria that follow from the spec, one set per entity. */
export function defaultAcceptance(spec: Pick<AppSpec, "entities" | "auth" | "integrations">): AcceptanceCriterion[] {
  const out: AcceptanceCriterion[] = [];
  for (const e of spec.entities) {
    const l = e.label.toLowerCase();
    if (e.operations.includes("create")) out.push({ id: `${e.plural}-create`, kind: "crud", entity: e.name, description: `A ${l} can be created through the form and is saved` });
    if (e.operations.includes("list")) out.push({ id: `${e.plural}-persist`, kind: "crud", entity: e.name, description: `A saved ${l} is still listed after a page refresh` });
    if (e.operations.includes("update")) out.push({ id: `${e.plural}-update`, kind: "crud", entity: e.name, description: `Editing a ${l} saves the change` });
    if (e.operations.includes("delete")) out.push({ id: `${e.plural}-delete`, kind: "crud", entity: e.name, description: `Deleting a ${l} removes it everywhere` });
    if (e.operations.includes("search") && e.fields.some((x) => x.searchable)) out.push({ id: `${e.plural}-search`, kind: "search", entity: e.name, description: `${e.pluralLabel} can be searched` });
    out.push({ id: `${e.plural}-validation`, kind: "validation", entity: e.name, description: `Invalid or missing ${l} fields are rejected by the server` });
    if (e.ownedByUser) out.push({ id: `${e.plural}-isolation`, kind: "auth", entity: e.name, description: `One user cannot see another user's ${e.pluralLabel.toLowerCase()}` });
  }
  if (spec.auth.required) out.push({ id: "auth-protected", kind: "auth", description: "Signed-out visitors are refused and sent to sign in" });
  for (const i of spec.integrations) out.push({ id: `integration-${i.name.toLowerCase()}`, kind: "integration", description: `${i.label} calls go through the server with validated, time-limited requests` });
  return out;
}

/**
 * A full-stack spec for the request, or null when it is a site of pages.
 *
 * Conservative on purpose: it needs both a recognisable kind of record and
 * wording that asks to manage it. "A landing site for a coffee roaster" is a
 * site; "an app to manage our customers" is an application.
 */
export function deriveAppSpec(prompt: string, name = "App"): AppSpec | null {
  const text = prompt.slice(0, 8_000);
  if (STATIC_INTENT.test(text) && !/\b(crud|database|manage|track)\b/i.test(text)) return null;
  if (!DATA_INTENT.test(text)) return null;

  const drafts: Draft[] = [];
  for (const { match, entity } of LIBRARY) if (match.test(text)) drafts.push(entity);
  if (!drafts.length) {
    const generic = genericEntity(text);
    if (generic) drafts.push(generic);
  }
  if (!drafts.length) return null;

  const auth = AUTH_INTENT.test(text);
  const entities = drafts.slice(0, 4).map((d) => ({
    ...d,
    ownedByUser: auth,
    operations: ["list", "create", "read", "update", "delete", "search"],
  }));

  const raw = {
    version: SPEC_VERSION,
    // A person's words, headed into generated source: cleaned, not trusted.
    name: cleanText(name, 80) || "App",
    purpose: cleanText(text.split(/\n/)[0], 300),
    kind: "fullstack" as const,
    pages: [{ path: "/", title: "Home", purpose: "Entry point linking to each section", access: "public" as const }],
    entities,
    roles: ["member"],
    auth: { required: auth, strategy: auth ? ("local-credentials" as const) : ("none" as const) },
    integrations: [],
  };
  const env = defaultEnv({ auth: raw.auth, integrations: [] });
  const checked = validateAppSpec({ ...raw, env });
  if (!checked.ok) return null;
  return { ...checked.spec, acceptance: defaultAcceptance(checked.spec) };
}

/**
 * A plan the user edited before the build ("Here's what I'll build"): the
 * records, fields and sign-in are theirs, and everything that follows from
 * them - who owns a record, the env vars sign-in needs, the acceptance tests -
 * is derived again, so an edit can never leave a test for a field that is
 * gone. Returns the validation errors rather than a half-valid spec.
 */
export function finalizeEditedSpec(raw: unknown): { ok: true; spec: AppSpec } | { ok: false; errors: string[] } {
  // Shape first; the cross-field rules are checked after ownership follows the sign-in choice.
  const shaped = appSpecSchema.safeParse(raw);
  if (!shaped.success) {
    return { ok: false, errors: shaped.error.issues.map((i) => `${i.path.length ? i.path.join(".") : "spec"}: ${i.message}`) };
  }
  const parsed = { spec: shaped.data };
  const auth = parsed.spec.auth.required
    ? { required: true, strategy: "local-credentials" as const }
    : { required: false, strategy: "none" as const };
  const entities = parsed.spec.entities.map((e) => ({ ...e, ownedByUser: auth.required }));
  const draft = { ...parsed.spec, auth, entities, env: defaultEnv({ auth, integrations: parsed.spec.integrations }) };
  const checked = validateAppSpec(draft);
  if (!checked.ok) return checked;
  return { ok: true, spec: { ...checked.spec, acceptance: defaultAcceptance(checked.spec) } };
}

/** "Just a website": pages only, no generated database or API. */
export function staticSpec(name: string, prompt: string): AppSpec {
  return appSpecSchema.parse({
    version: SPEC_VERSION,
    name: cleanText(name, 80) || "Site",
    purpose: cleanText(prompt.split(/\n/)[0] ?? "", 300),
    kind: "static",
  });
}
