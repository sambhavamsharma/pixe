import { describe, expect, it } from "vitest";

import { deriveAppSpec } from "./derive";
import { parseSpecFromText } from "./parse";
import { cleanText, validateAppSpec } from "./schema";

/*
 * Spec text ends up inside generated source code. A label or a name from a
 * model or a person must not be able to close a string or open an expression
 * in the app Pixe writes.
 */

const base = {
  name: "Shop",
  kind: "fullstack",
  entities: [{ name: "Item", plural: "items", label: "Item", pluralLabel: "Items", fields: [{ name: "title", label: "Title", type: "string" }] }],
};

describe("spec text safety", () => {
  it("refuses labels that could break out of generated code", () => {
    for (const label of ['Title" onClick={evil()}', "Title`${process.env.SECRET}`", "</Label><script>x</script>", "a\\b", "line\nbreak"]) {
      const spec = { ...base, entities: [{ ...base.entities[0], fields: [{ name: "title", label, type: "string" }] }] };
      expect(validateAppSpec(spec).ok, label).toBe(false);
    }
  });

  it("accepts ordinary labels, apostrophes included", () => {
    const spec = { ...base, entities: [{ ...base.entities[0], fields: [{ name: "title", label: "Customer's name (as written)", type: "string" }] }] };
    expect(validateAppSpec(spec).ok).toBe(true);
  });

  it("refuses enum options that are not plain words", () => {
    const spec = {
      ...base,
      entities: [{ ...base.entities[0], fields: [{ name: "status", label: "Status", type: "enum", options: ["ok", 'x" />'] }] }],
    };
    expect(validateAppSpec(spec).ok).toBe(false);
  });

  it("cleans a model's display text rather than trusting it", () => {
    const { spec, errors } = parseSpecFromText(
      '<app_spec>{"name":"My {App}","kind":"fullstack","entities":[{"name":"Item","label":"It<e>m","fields":[{"name":"title","type":"string","label":"Ti\\"tle"}]}]}</app_spec>',
    );
    expect(errors).toEqual([]);
    expect(spec?.name).toBe("My App");
    expect(spec?.entities[0].label).toBe("Item");
    expect(spec?.entities[0].fields[0].label).toBe("Title");
  });

  it("derives a spec even when the request contains quotes and braces", () => {
    const spec = deriveAppSpec('Build an app to manage our "VIP" customers {fast}', 'Customer "Desk"');
    expect(spec?.name).toBe("Customer Desk");
    expect(spec?.purpose).not.toMatch(/["{}]/);
  });

  it("cleanText keeps one safe line", () => {
    expect(cleanText('a "b"\n{c} <d> `e` $f \\g', 100)).toBe("a b c d e f g");
  });
});
