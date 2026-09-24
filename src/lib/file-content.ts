/**
 * Guards for content the model asks us to write to disk.
 *
 * Small models get file *format* wrong in predictable ways: they wrap code in
 * markdown fences, or answer "build a web page" with a raw HTML document even
 * when the target is a React component. Both produce a file that cannot
 * compile, and the agent then burns its remaining turns confused about why.
 *
 * Catching these at the write and telling the model exactly what to do instead
 * is far more reliable than hoping a longer prompt prevents them.
 */

const CODE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];

/** Top-level folders of the sandbox workspace, for spotting local imports. */
const WORKSPACE_DIRS = ["app", "components", "lib", "hooks", "types"];

/** import/export ... from "<specifier>", plus bare side-effect imports. */
const IMPORT_FROM = /(?:^|[\n;])[ \t]*(?:import|export)\b[^;\n]*?from[ \t]*["']([^"']+)["']/g;
const IMPORT_BARE = /(?:^|[\n;])[ \t]*import[ \t]*["']([^"']+)["']/g;

/**
 * Module specifiers that point at a file in this project rather than a package.
 *
 * Models reliably write a page that imports "./components/Header" - or, just
 * as often, the alias-less "app/components/Header" - and then never create it.
 * Recognising both shapes lets the caller check whether the file is actually
 * there before the agent spends a verification cycle finding out.
 *
 * Returned as { specifier, candidates }: the specifier to quote back, and the
 * workspace-relative paths that would satisfy it.
 */
export function localImportSpecifiers(
  fromPath: string,
  content: string,
): { specifier: string; candidates: string[] }[] {
  const dir = fromPath.includes("/")
    ? fromPath.slice(0, fromPath.lastIndexOf("/"))
    : "";

  const seen = new Set<string>();
  const out: { specifier: string; candidates: string[] }[] = [];

  for (const re of [IMPORT_FROM, IMPORT_BARE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content))) {
      const spec = m[1];
      if (seen.has(spec)) continue;

      let base: string | null = null;
      if (spec.startsWith("@/")) {
        // tsconfig maps "@/*" onto the workspace root.
        base = spec.slice(2);
      } else if (spec.startsWith("./") || spec.startsWith("../")) {
        base = normalise(dir ? `${dir}/${spec}` : spec);
      } else if (WORKSPACE_DIRS.includes(spec.split("/")[0])) {
        base = normalise(spec);
      }
      if (!base) continue;

      seen.add(spec);
      out.push({ specifier: spec, candidates: candidatesFor(base) });
    }
  }

  return out;
}

/** Resolve "." and ".." segments without pulling in node:path. */
function normalise(p: string): string {
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/** The paths a bare specifier could resolve to, in the order a bundler tries. */
function candidatesFor(base: string): string[] {
  // Anything that already names an extension - "./Header.tsx", but equally
  // "./globals.css" - is taken literally. Appending .ts to a stylesheet made
  // an import that resolves perfectly well look missing.
  const last = base.slice(base.lastIndexOf("/") + 1);
  if (last.includes(".")) return [base];

  return [
    ...CODE_EXTENSIONS.map((ext) => base + ext),
    ...CODE_EXTENSIONS.map((ext) => `${base}/index${ext}`),
  ];
}

const isCodeFile = (path: string): boolean =>
  CODE_EXTENSIONS.some((ext) => path.toLowerCase().endsWith(ext));

/**
 * Remove a wrapping markdown code fence, if the whole payload is one.
 * Leaves fences that are genuinely part of the file alone.
 */
export function stripCodeFence(content: string): string {
  const trimmed = content.trim();
  if (!trimmed.startsWith("```")) return content;

  const firstNewline = trimmed.indexOf("\n");
  if (firstNewline === -1) return content;

  const opening = trimmed.slice(0, firstNewline).trim();
  // Only a bare fence or one with a language tag, e.g. ```tsx
  if (!/^`{3,}[a-zA-Z0-9+-]*$/.test(opening)) return content;

  const rest = trimmed.slice(firstNewline + 1);
  const closing = rest.lastIndexOf("```");
  if (closing === -1) return content;

  return rest.slice(0, closing).trimEnd();
}

export interface ContentCheck {
  /** Cleaned content to write, when it is acceptable. */
  content: string;
  /** Set when the content must not be written; explains how to fix it. */
  error?: string;
}

/**
 * Clean and validate content before writing it.
 *
 * Returns an `error` instead of throwing so the tool can hand the model a
 * corrective message and let it try again.
 */
export function checkFileContent(path: string, raw: string): ContentCheck {
  const content = stripCodeFence(raw);

  /*
   * Shadcn's components are already installed under @/components/ui. Writing
   * into app/components/ui/ produces a second, hand-written copy of Button or
   * Input that nothing imports, is styled by hand rather than by the theme,
   * and quietly diverges from the real one. The prompt has forbidden it for
   * some time and agents do it anyway, so it is refused here.
   */
  if (/^(src\/)?app\/components\/ui\//.test(path.replace(/^\/+/, ""))) {
    const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
    return {
      content,
      error:
        `ERROR: do not create files under app/components/ui/. Shadcn UI is ` +
        `already installed - import what you need from "@/components/ui/${name}" ` +
        `instead of writing your own copy. If you need a component that is not ` +
        `there, put it in app/ with a name of its own, e.g. "app/${name}-card.tsx".`,
    };
  }
  const head = content.trimStart().slice(0, 200).toLowerCase();

  if (isCodeFile(path)) {
    // The exact failure seen with small models: a full HTML document written
    // into page.tsx. It renders standalone but cannot compile as a component.
    if (head.startsWith("<!doctype") || head.startsWith("<html")) {
      return {
        content,
        error:
          `ERROR: ${path} must be a React component, not an HTML document. ` +
          `Do not write <!DOCTYPE html>, <html>, <head> or <body>. ` +
          `Write a TSX module instead: start with "use client" if it uses hooks, ` +
          `then "export default function Page() { return ( ...JSX... ); }". ` +
          `Style it with Tailwind classes on the JSX elements.`,
      };
    }

    if (!/\b(export|import|function|const|class)\b/.test(content)) {
      return {
        content,
        error:
          `ERROR: ${path} does not look like TypeScript/JavaScript — it has no ` +
          `import, export, function, const or class. Write real module code.`,
      };
    }
  }

  if (!content.trim()) {
    return { content, error: `ERROR: refusing to write an empty ${path}.` };
  }

  return { content };
}

/**
 * The stylesheet import a Next.js root layout cannot work without.
 *
 * Tailwind reaches the page through exactly one line - `import "./globals.css"`
 * in app/layout.tsx. An agent rewriting the layout to add a header and footer
 * has no reason to think about it, and drops it: every className then does
 * nothing and the site renders as unstyled HTML, serif type and blue
 * underlined links, while still compiling and returning HTTP 200. Verification
 * passes, the preview looks broken, and nothing in the output says why.
 *
 * So it is restored rather than merely asked for. This is not a style choice
 * being overridden - it is a file that cannot do its job without this line.
 */
const GLOBALS_IMPORT = /import\s+["']\.\/globals\.css["']/;

export function ensureLayoutStyles(
  path: string,
  content: string,
): { content: string; repaired: boolean } {
  const isRootLayout = /^(src\/)?app\/layout\.tsx$/.test(path.replace(/^\/+/, ""));
  if (!isRootLayout || GLOBALS_IMPORT.test(content)) {
    return { content, repaired: false };
  }

  // After any "use client" directive, which must stay the first statement.
  const directive = /^\s*["']use client["'];?\s*\n/.exec(content);
  const at = directive ? directive[0].length : 0;

  return {
    content:
      content.slice(0, at) + `import "./globals.css";\n` + content.slice(at),
    repaired: true,
  };
}
