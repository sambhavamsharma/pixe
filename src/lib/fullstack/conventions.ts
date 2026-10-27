import type { EntitySpec, FieldSpec } from "@/lib/app-spec/schema";

/**
 * The contract between the code the backend builder generates and the checks
 * that test it.
 *
 * One module, imported by both sides, so a generated page and the acceptance
 * test that drives it cannot drift apart - the test finds a field by the same
 * label the form renders, and a row by the same test id the list emits.
 */

export const camelCase = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);

export function entityPaths(entity: Pick<EntitySpec, "plural">) {
  const p = entity.plural;
  return {
    list: `/${p}`,
    create: `/${p}/new`,
    detail: (id: string) => `/${p}/${id}`,
    api: `/api/${p}`,
    apiItem: (id: string) => `/api/${p}/${id}`,
    files: {
      listPage: `app/${p}/page.tsx`,
      newPage: `app/${p}/new/page.tsx`,
      detailPage: `app/${p}/[id]/page.tsx`,
      form: `app/${p}/${p}-form.tsx`,
      apiCollection: `app/api/${p}/route.ts`,
      apiItem: `app/api/${p}/[id]/route.ts`,
      validation: `lib/validation/${p}.ts`,
    },
  };
}

/** data-testid on each row of an entity's list. */
export const rowTestId = (entity: Pick<EntitySpec, "plural">) => `${entity.plural}-row`;

/** The accessible name of the list page's search box. */
export const searchLabel = (entity: Pick<EntitySpec, "pluralLabel">) => `Search ${entity.pluralLabel.toLowerCase()}`;

export const createButtonLabel = (entity: Pick<EntitySpec, "label">) => `Create ${entity.label.toLowerCase()}`;
export const saveButtonLabel = "Save changes";
export const deleteButtonLabel = "Delete";
export const confirmDeleteButtonLabel = "Confirm delete";

/** The field whose value identifies a record in a list - its first string-like field. */
export function displayField(entity: Pick<EntitySpec, "fields">): FieldSpec | null {
  return (
    entity.fields.find((f) => f.type === "string" && f.required) ??
    entity.fields.find((f) => f.type === "string") ??
    entity.fields.find((f) => f.type === "email") ??
    entity.fields.find((f) => f.type === "text") ??
    null
  );
}

/** A valid value for a field, unique where it needs to be. */
export function sampleFieldValue(field: FieldSpec, tag: string): string {
  switch (field.type) {
    case "email":
      return `pixe.${tag}@example.com`;
    case "url":
      return `https://example.com/${tag}`;
    case "phone":
      return "+1 555 0100";
    case "int":
      return String(Math.max(field.min ?? 1, 7));
    case "float":
      return String(Math.max(field.min ?? 1, 3.5));
    case "date":
      return "2026-01-15";
    case "boolean":
      return "true";
    case "enum":
      return field.options?.[1] ?? field.options?.[0] ?? "";
    case "text":
      return `Notes for ${tag}`;
    default: {
      const value = `Pixe ${field.label} ${tag}`;
      return field.max ? value.slice(0, field.max) : value;
    }
  }
}

/** A value the server must reject for this field, or null when none is obvious. */
export function invalidFieldValue(field: FieldSpec): string | null {
  switch (field.type) {
    case "email":
      return "not-an-email";
    case "url":
      return "not a url";
    case "int":
    case "float":
      return "not-a-number";
    default:
      return field.max ? "x".repeat(field.max + 1) : null;
  }
}
