import { describe, expect, it } from "vitest";

import {
  applyMatches,
  editableFiles,
  encodeReplacement,
  findImageReferences,
  findText,
  imageSourceCandidates,
  locateElement,
  pageFileFor,
  pickMatch,
  replaceImageReference,
} from "./source-edit";

/*
 * Edits made on the preview land in source the browser never saw: wrapped
 * lines, entities, strings in data arrays. Each test is a shape generated
 * sites really have.
 */

const edit = (files: Record<string, string>, before: string, after: string, className?: string, landmarks?: string[]) => {
  const picked = pickMatch(findText(files, before), files, { className, landmarks });
  if ("error" in picked) return { error: picked.error };
  const file = picked.matches[0].file;
  return { file, places: picked.matches.length, content: applyMatches(files[file], picked.matches, (m) => encodeReplacement(after, m)) };
};

describe("finding rendered text in source", () => {
  it("finds JSX text that the source wraps across lines", () => {
    const files = {
      "app/page.tsx": `<h1 className="text-5xl">\n        Roasted in small\n        batches\n      </h1>`,
    };
    const r = edit(files, "Roasted in small batches", "Roasted to order");
    expect(r.content).toContain(`<h1 className="text-5xl">\n        Roasted to order\n      </h1>`);
  });

  it("finds text written with an entity and keeps JSX valid when replacing it", () => {
    const files = { "app/about/page.tsx": `<p>We&apos;re two founders</p>` };
    const r = edit(files, "We're two founders", "We are <two> {founders}");
    expect(r.content).toBe(`<p>We are &lt;two&gt; &#123;founders&#125;</p>`);
  });

  it("edits a string in a data array with the string's own escaping", () => {
    const files = { "components/features.tsx": `const items = [{ title: "Single origin", body: 'It\\'s fresh' }];` };
    const r = edit(files, "Single origin", 'The "best" beans');
    expect(r.content).toContain(`title: "The \\"best\\" beans"`);
  });

  it("refuses text that appears in two files rather than guessing", () => {
    const files = { "components/a.tsx": "<p>Contact us</p>", "components/b.tsx": "<span>Contact us</span>" };
    expect(edit(files, "Contact us", "Say hi").error).toMatch(/2 places/);
  });

  it("edits the occurrence whose classes are the clicked element's, not the one on the page", () => {
    // The header link was clicked; the home page has a button with the same words.
    const files = {
      "app/page.tsx": `<Link href="/research" className="px-6 py-3 bg-terra-600 text-white rounded shadow">
  Research
</Link>`,
      "app/site-header.tsx": `<Link href="/research" className="text-sm font-medium hover:text-terra-600">
  Research
</Link>`,
    };
    const r = edit(files, "Research", "Publications", "text-sm font-medium hover:text-terra-600 transition");
    expect(r.file).toBe("app/site-header.tsx");
    expect(r.content).toContain("Publications");
  });

  it("renames a link drawn twice in one file - the desktop and mobile menus - together", () => {
    const files = {
      "app/site-header.tsx": `<Link className="hover:text-terra-600 transition">\n  Research\n</Link>\n<Link\n  className="hover:text-terra-600 transition"\n  onClick={close}\n>\n  Research\n</Link>`,
      "app/page.tsx": `<Link className="px-6 py-3 bg-terra-600 text-white">Research</Link><p>Research projects and papers</p>`,
      "app/data.ts": `const intro = "Research shapes everything she teaches";`,
    };
    const r = edit(files, "Research", "Publications", "hover:text-terra-600 transition");
    expect(r.file).toBe("app/site-header.tsx");
    expect(r.places).toBe(2);
    expect(r.content).not.toContain("Research");
  });

  it("tells a header link from a footer link with the same words and classes by where it sits", () => {
    const files = {
      "app/site-header.tsx": `<header><nav><Link className="hover:text-terra-600 transition">\n  Research\n</Link></nav></header>`,
      "app/site-footer.tsx": `<footer><a className="hover:text-terra-600 transition">\n  Research\n</a></footer>`,
    };
    expect(edit(files, "Research", "Papers", "hover:text-terra-600 transition", ["nav", "header"]).file).toBe("app/site-header.tsx");
    expect(edit(files, "Research", "Papers", "hover:text-terra-600 transition", ["footer"]).file).toBe("app/site-footer.tsx");
    expect(edit(files, "Research", "Papers", "hover:text-terra-600 transition").error).toMatch(/not clear which/);
  });

  it("ignores the same word inside longer text", () => {
    const files = { "app/page.tsx": `<h2>Research</h2><p>Research projects and papers</p>`, "app/data.ts": `const a = "Research shapes it";` };
    expect(edit(files, "Research", "Papers").file).toBe("app/page.tsx");
  });

  it("refuses when the same text in different files cannot be told apart", () => {
    const files = { "components/a.tsx": `<a className="nav">Research</a>`, "components/b.tsx": `<a className="nav">Research</a>` };
    expect(edit(files, "Research", "Papers", "nav").error).toMatch(/not clear which/);
  });

  it("says plainly when the text is not in the source", () => {
    expect(edit({ "app/page.tsx": "<p>{items.length} items</p>" }, "3 items", "4").error).toMatch(/not found/);
  });

  it("maps routes to page files through route groups", () => {
    const files = { "app/(marketing)/pricing/page.tsx": "", "app/page.tsx": "" };
    expect(pageFileFor("/pricing", files)).toBe("app/(marketing)/pricing/page.tsx");
    expect(pageFileFor("/", files)).toBe("app/page.tsx");
  });

  it("never offers generated or vendored files for editing", () => {
    const kept = Object.keys(editableFiles({ "app/page.tsx": "", "lib/generated/prisma/index.ts": "", "lib/utils.ts": "", "package.json": "" }));
    expect(kept).toEqual(["app/page.tsx"]);
  });
});

describe("replacing an image", () => {
  it("unwraps next/image URLs to the path in source", () => {
    expect(imageSourceCandidates("http://localhost:3104/_next/image?url=%2Fassets%2Fhero.webp&w=1920&q=75", "http://localhost:3104")).toContain("/assets/hero.webp");
  });

  it("keeps remote URLs whole", () => {
    expect(imageSourceCandidates("https://picsum.photos/seed/coffee/1200/800", "http://localhost:3104")[0]).toBe("https://picsum.photos/seed/coffee/1200/800");
  });

  it("matches only a whole quoted path, never part of a longer one", () => {
    const files = { "app/page.tsx": `<Image src="/assets/hero.webp" /><Image src="/assets/hero.webp.bak" />` };
    const refs = findImageReferences(files, ["/assets/hero.webp"]);
    expect(refs).toEqual([{ file: "app/page.tsx", needle: "/assets/hero.webp", count: 1 }]);
    expect(replaceImageReference(files["app/page.tsx"], "/assets/hero.webp", "/uploads/new.png")).toBe(
      `<Image src="/uploads/new.png" /><Image src="/assets/hero.webp.bak" />`,
    );
  });

  it("finds a background image set in a style url()", () => {
    const files = { "components/hero.tsx": "style={{ backgroundImage: 'url(/assets/bg.webp)' }}" };
    expect(findImageReferences(files, ["/assets/bg.webp"])[0]?.count).toBe(1);
  });
});

describe("locating a clicked element", () => {
  it("ranks the file holding the element's own text first", () => {
    const files = {
      "app/page.tsx": "<Hero />",
      "components/hero.tsx": `<h1 className="text-6xl font-serif tracking-tight">Ember &amp; Oak</h1>`,
      "components/footer.tsx": `<p className="text-sm">© Ember</p>`,
    };
    expect(locateElement(files, { text: "Ember & Oak", className: "text-6xl font-serif tracking-tight" }, "/")[0]).toBe("components/hero.tsx");
  });
});
