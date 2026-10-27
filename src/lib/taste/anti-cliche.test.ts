import { describe, expect, it } from "vitest";
import { detectCliches } from "./anti-cliche";

const codes = (files: Record<string, string>) => detectCliches(files).map((f) => f.code);

describe("detectCliches", () => {
  it("flags a purple/violet gradient", () => {
    const files = {
      "app/page.tsx": `<div className="bg-gradient-to-r from-purple-500 to-pink-500">Hi</div>`,
    };
    expect(codes(files)).toContain("GRADIENT_PURPLE");
  });

  it("does not flag a non-purple gradient", () => {
    const files = {
      "app/page.tsx": `<div className="bg-gradient-to-r from-amber-500 to-orange-600">Hi</div>`,
    };
    expect(codes(files)).not.toContain("GRADIENT_PURPLE");
  });

  it("flags two identical grid-cols-3 sections as a repeated pattern", () => {
    const files = {
      "app/page.tsx": `
        <div className="grid grid-cols-3 gap-4">...</div>
        <div className="grid grid-cols-3 gap-4">...</div>
      `,
    };
    expect(codes(files)).toContain("REPEATED_THREE_COL_GRID");
  });

  it("flags literal placeholder copy", () => {
    const files = { "app/page.tsx": `<h2>Feature One</h2><p>Lorem ipsum dolor sit amet</p>` };
    expect(codes(files)).toContain("PLACEHOLDER_COPY");
  });

  it("flags excessive rounded-full/2xl/3xl usage", () => {
    const files = {
      "app/page.tsx": Array.from({ length: 6 }, () => `<div className="rounded-full p-4">x</div>`).join("\n"),
    };
    expect(codes(files)).toContain("EXCESSIVE_ROUNDED");
  });

  it("flags a weak hero when no display-scale heading exists", () => {
    const files = { "app/page.tsx": `<h1 className="text-lg">Welcome</h1>` };
    expect(codes(files)).toContain("WEAK_HERO_HIERARCHY");
  });

  it("does not flag hero hierarchy when a real display heading is present", () => {
    const files = { "app/page.tsx": `<h1 className="text-7xl tracking-tight">Welcome</h1>` };
    expect(codes(files)).not.toContain("WEAK_HERO_HIERARCHY");
  });

  it("a clean, intentional-looking fixture triggers no flags", () => {
    const files = {
      "app/page.tsx": `
        <h1 className="text-7xl tracking-tight leading-none">Studio</h1>
        <div className="grid grid-cols-12 gap-8">
          <div className="col-span-7">Text about the actual business, not placeholder copy.</div>
          <div className="col-span-5 border">Image</div>
        </div>
      `,
    };
    expect(detectCliches(files)).toEqual([]);
  });

  it("returns no flags when there are no tsx/jsx files", () => {
    expect(detectCliches({ "app/globals.css": "body { color: red; }" })).toEqual([]);
  });
});
