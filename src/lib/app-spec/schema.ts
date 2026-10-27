import { z } from "zod";

/**
 * The application specification for a full-stack build.
 *
 * A website build used to be steered by prose - a plan the coding agent read
 * and then interpreted. For a site of pages that is fine. For an application it
 * is how "build a customer manager" ends up as a beautiful table of hard-coded
 * names with an Add button that does nothing: nothing ever said what the data
 * was, where it lived or what "working" meant, so nothing could check it.
 *
 * This is that statement, made structured so it can be validated, shown to the
 * user, turned into a data layer deterministically, and tested against: every
 * entity here gets acceptance checks that create, read, update and delete a
 * real record through the running app.
 */

export const SPEC_VERSION = 1 as const;

export const FIELD_TYPES = [
  "string",
  "text",
  "email",
  "url",
  "phone",
  "int",
  "float",
  "boolean",
  "date",
  "enum",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const OPERATIONS = ["list", "create", "read", "update", "delete", "search"] as const;
export type Operation = (typeof OPERATIONS)[number];

/** Field names the generated data layer owns itself. */
export const RESERVED_FIELDS = new Set(["id", "createdAt", "updatedAt", "ownerId", "owner"]);

/** Model names the generated auth layer owns, or that collide with framework names. */
export const RESERVED_ENTITIES = new Set(["User", "Session", "Account", "Prisma", "Response", "Request"]);

const camel = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]{0,39}$/, "must be camelCase, starting with a letter");

const envName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{1,63}$/, "must be UPPER_SNAKE_CASE");

/*
 * Free text that ends up inside generated source - JSX text, string literals,
 * comments. It may come from a model's <app_spec>, so the characters that
 * could end a string or open an expression are refused here, before any code
 * is generated from it.
 */
const SAFE_TEXT = /^[^"`\\{}<>$\r\n]*$/;
/** Text with the characters SAFE_TEXT refuses removed - for text a person typed. */
export const cleanText = (text: string, max: number) =>
  text
    .replace(/[\r\n]+/g, " ")
    .replace(/["`\\{}<>$]/g, "")
    .trim()
    .slice(0, max);

const safeText = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(SAFE_TEXT, "must be one line without double quotes, backticks, backslashes, braces, angle brackets or $");

export const fieldSchema = z
  .object({
    name: camel,
    label: safeText(1, 60),
    type: z.enum(FIELD_TYPES),
    required: z.boolean().default(false),
    unique: z.boolean().default(false),
    /** Maximum length for text types, maximum value for numbers. */
    max: z.number().int().positive().max(100_000).optional(),
    min: z.number().int().min(0).max(100_000).optional(),
    /** Allowed values, for an enum. */
    options: z.array(z.string().regex(/^[A-Za-z0-9][\w .-]{0,39}$/, "options are plain words")).max(20).optional(),
    /** Included in the list page's search. */
    searchable: z.boolean().default(false),
  })
  .refine((f) => !RESERVED_FIELDS.has(f.name), { message: "is a reserved field name", path: ["name"] })
  .refine((f) => f.type !== "enum" || (f.options?.length ?? 0) >= 2, {
    message: "an enum needs at least two options",
    path: ["options"],
  });

export const entitySchema = z
  .object({
    /** PascalCase singular, e.g. "Customer". Becomes the Prisma model. */
    name: z.string().regex(/^[A-Z][A-Za-z0-9]{0,39}$/, "must be PascalCase"),
    /** URL segment, e.g. "customers". */
    plural: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, "must be a lowercase URL segment"),
    label: safeText(1, 60),
    pluralLabel: safeText(1, 60),
    fields: z.array(fieldSchema).min(1).max(30),
    /** Each record belongs to the signed-in user who created it. */
    ownedByUser: z.boolean().default(false),
    operations: z.array(z.enum(OPERATIONS)).min(1).default([...OPERATIONS]),
  })
  .refine((e) => !RESERVED_ENTITIES.has(e.name), { message: "is a reserved entity name", path: ["name"] })
  .refine((e) => new Set(e.fields.map((f) => f.name)).size === e.fields.length, {
    message: "field names must be unique",
    path: ["fields"],
  });

export const pageSchema = z.object({
  path: z.string().regex(/^\/[a-z0-9\-/[\]]*$/, "must be a URL path"),
  title: safeText(1, 80),
  purpose: safeText(0, 300).default(""),
  access: z.enum(["public", "user", "admin"]).default("public"),
});

export const integrationSchema = z.object({
  name: camel,
  label: safeText(1, 60),
  /** Env var holding the API's base URL - never a literal URL in code. */
  baseUrlEnv: envName,
  /** Env var holding the credential, when the API needs one. */
  apiKeyEnv: envName.optional(),
  authHeader: z.string().regex(/^[A-Za-z-]{1,40}$/).default("Authorization"),
  authScheme: z.string().max(20).default("Bearer"),
  operations: z
    .array(
      z.object({
        name: camel,
        method: z.enum(["GET", "POST"]),
        /** Path appended to the base URL, e.g. "/v1/weather". */
        path: z.string().regex(/^\/[A-Za-z0-9\-._~/{}]*$/, "must be a path"),
        description: safeText(0, 200).default(""),
      }),
    )
    .min(1)
    .max(10),
});

export const envVarSchema = z.object({
  name: envName,
  required: z.boolean().default(true),
  secret: z.boolean().default(false),
  description: safeText(0, 200).default(""),
  /** A placeholder for .env.example - never a real value. */
  example: z.string().max(200).regex(/^[^\r\n]*$/, "must be one line").default(""),
});

export const acceptanceSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  description: safeText(1, 300),
  kind: z.enum(["crud", "validation", "search", "auth", "page", "integration"]),
  entity: z.string().optional(),
});

export const appSpecSchema = z.object({
  version: z.literal(SPEC_VERSION).default(SPEC_VERSION),
  name: safeText(1, 80),
  purpose: safeText(0, 600).default(""),
  /** "static": pages only. "fullstack": a data layer and API are generated. */
  kind: z.enum(["static", "fullstack"]),
  pages: z.array(pageSchema).max(40).default([]),
  entities: z.array(entitySchema).max(12).default([]),
  roles: z.array(z.enum(["member", "admin"])).min(1).default(["member"]),
  auth: z
    .object({
      required: z.boolean().default(false),
      strategy: z.enum(["none", "local-credentials"]).default("none"),
    })
    .default({ required: false, strategy: "none" }),
  integrations: z.array(integrationSchema).max(8).default([]),
  env: z.array(envVarSchema).max(40).default([]),
  acceptance: z.array(acceptanceSchema).max(80).default([]),
});

export type FieldSpec = z.infer<typeof fieldSchema>;
export type EntitySpec = z.infer<typeof entitySchema>;
export type PageSpec = z.infer<typeof pageSchema>;
export type IntegrationSpec = z.infer<typeof integrationSchema>;
export type EnvVarSpec = z.infer<typeof envVarSchema>;
export type AcceptanceCriterion = z.infer<typeof acceptanceSchema>;
export type AppSpec = z.infer<typeof appSpecSchema>;

export type SpecValidation =
  | { ok: true; spec: AppSpec }
  | { ok: false; errors: string[] };

/** Validates a spec from any source - a model's JSON, a stored row, a user edit. */
export function validateAppSpec(raw: unknown): SpecValidation {
  const parsed = appSpecSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map(
        (i) => `${i.path.length ? i.path.join(".") : "spec"}: ${i.message}`,
      ),
    };
  }

  const spec = parsed.data;
  const errors: string[] = [];

  // Cross-field rules zod cannot see from one object.
  const names = spec.entities.map((e) => e.name);
  if (new Set(names).size !== names.length) errors.push("entities: names must be unique");
  const plurals = spec.entities.map((e) => e.plural);
  if (new Set(plurals).size !== plurals.length) errors.push("entities: URL segments must be unique");
  if (spec.kind === "fullstack" && spec.entities.length === 0) {
    errors.push("entities: a full-stack app needs at least one entity");
  }
  if (spec.entities.some((e) => e.ownedByUser) && !spec.auth.required) {
    errors.push("auth: records owned by a user need sign-in (auth.required)");
  }
  if (spec.auth.required && spec.auth.strategy === "none") {
    errors.push("auth: sign-in is required but no strategy was chosen");
  }
  for (const e of spec.entities) {
    if (plurals.includes(e.plural) && ["api", "login", "register", "logout", "_next"].includes(e.plural)) {
      errors.push(`entities.${e.name}: "${e.plural}" is reserved for the app itself`);
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, spec };
}
