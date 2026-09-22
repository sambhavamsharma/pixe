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
