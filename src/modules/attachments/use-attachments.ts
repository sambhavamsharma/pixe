"use client";

import { useState } from "react";
import { toast } from "sonner";

/**
 * Attachments for both composers.
 *
 * The landing hero and the in-project message form take the same things -
 * images, files to work on, a fetched page - but look nothing alike, so the
 * behaviour lives here and each one draws its own chips and menu.
 */

export interface Attachment {
  id: string;
  kind: "image" | "page" | "file";
  /** Shown on the chip. */
  label: string;
  /** Where an image is served from; the source address of a fetched page. */
  url: string;
  /** The content itself, for a page or a file. */
  text?: string;
}

/**
 * Extensions we will read as text.
 *
 * Decided by extension rather than the browser's type, which is empty for most
 * of the ones that matter here - .tsx, .prisma, .env all arrive as "".
 */
const TEXT_EXTENSIONS = [
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "jsonc",
  "css", "scss", "sass", "less", "html", "htm", "xml", "svg",
  "md", "mdx", "txt", "csv", "tsv", "yml", "yaml", "toml", "ini",
  "env", "sh", "bash", "zsh", "ps1", "bat",
  "py", "rb", "go", "rs", "java", "kt", "swift", "php", "c", "h",
  "cpp", "hpp", "cs", "sql", "prisma", "graphql", "gql", "vue", "svelte",
  "gitignore", "dockerfile", "lock", "log", "conf", "cfg", "properties",
];

const extensionOf = (name: string): string => {
  const base = name.slice(name.lastIndexOf("/") + 1).toLowerCase();
  // "Dockerfile", ".env" and friends have no extension to speak of.
  if (!base.includes(".")) return base;
  return base.slice(base.lastIndexOf(".") + 1);
};

const isImage = (file: File) => file.type.startsWith("image/");

const isTextFile = (file: File) =>
  file.type.startsWith("text/") ||
  TEXT_EXTENSIONS.includes(extensionOf(file.name));

/**
 * How much of one file travels with the prompt.
 *
 * Generous enough for a real source file, bounded because everything here is
 * resent on every turn - a 500KB lockfile would eat a whole run's budget
 * before the model wrote a line.
 */
const MAX_FILE_CHARS = 60_000;

/**
 * Appends attachments to the prompt.
 *
 * They ride along as text rather than as a separate field so every mode gets
 * them without a schema change: the chat model can read a link, and the repo and
 * website agents can fetch one with their own tools.
 */
export const withAttachments = (
  value: string,
  items: Attachment[],
  origin: string,
): string => {
  if (!items.length) return value;

  const images = items.filter((a) => a.kind === "image");
  const pages = items.filter((a) => a.kind === "page");
  const files = items.filter((a) => a.kind === "file");

  let out = value.trim();

  if (images.length) {
    out += `\n\nAttachments:\n${images
      .map((a) => `- image: ${origin}${a.url} (${a.label})`)
      .join("\n")}`;
  }

  // A fetched page travels as its text, not its address: a local model cannot
  // open a URL, so sending one would attach nothing at all.
  for (const page of pages) {
    out += `\n\n--- Page: ${page.label} (${page.url}) ---\n${page.text ?? ""}`;
  }

  // Fenced top and bottom so a file that itself contains "---" cannot be
  // mistaken for the end of the attachment.
  if (files.length) {
    out +=
      "\n\nThe files below are attached for you to read and work on." +
      " When asked to change one, write the whole updated file.";
    for (const file of files) {
      out +=
        `\n\n--- BEGIN FILE: ${file.label} ---\n${file.text ?? ""}` +
        `\n--- END FILE: ${file.label} ---`;
    }
  }

  return out;
};

export interface UseAttachments {
  attachments: Attachment[];
  /** An upload or a read is in flight. */
  busy: boolean;
  /** A connector fetch is in flight. */
  fetching: boolean;
  /** Images, text files, or a mix - from the picker, a paste or a drop. */
  addFiles: (files: FileList | File[] | null | undefined) => Promise<void>;
  addPage: (url: string) => Promise<boolean>;
  remove: (id: string) => void;
  clear: () => void;
}

export function useAttachments(): UseAttachments {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [fetching, setFetching] = useState(false);

  /**
   * One path for every way a file can arrive, so they cannot drift apart.
   *
   * Images go to the uploads route and travel as a URL. Text files are read
   * here in the browser and travel as their content - there is nothing to
   * store, and the model needs the text rather than a link it cannot open.
   * Anything else is refused by name, since silently dropping a .pdf someone
   * deliberately attached is worse than saying so.
   */
  const addFiles = async (files: FileList | File[] | null | undefined) => {
    const all = Array.from(files ?? []);
    if (!all.length) return;

    const images = all.filter(isImage);
    const texts = all.filter((f) => !isImage(f) && isTextFile(f));
    const rejected = all.filter((f) => !isImage(f) && !isTextFile(f));

    if (rejected.length) {
      toast.error(
        `Cannot read ${rejected.map((f) => f.name).join(", ")}. ` +
          `Attach images or text and code files.`,
      );
    }
    if (!images.length && !texts.length) return;

    setBusy(true);
    try {
      for (const file of images) {
        const body = new FormData();
        body.append("file", file);
        const res = await fetch("/api/uploads", { method: "POST", body });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error ?? "Upload failed.");
        setAttachments((list) => [
          ...list,
          {
            id: data.name,
            kind: "image",
            // A pasted screenshot arrives as "image.png"; the type is more use.
            label: data.originalName || `Pasted ${file.type.split("/")[1]}`,
            url: data.url,
          },
        ]);
      }

      for (const file of texts) {
        const raw = await file.text();
        const trimmed = raw.length > MAX_FILE_CHARS;
        if (trimmed) {
          toast.info(`${file.name} is large — attached the first part of it.`);
        }
        setAttachments((list) => [
          ...list,
          {
            id: `file-${file.name}-${Date.now()}-${list.length}`,
            kind: "file",
            label: file.name,
            url: "",
            text: trimmed ? raw.slice(0, MAX_FILE_CHARS) : raw,
          },
        ]);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not attach that.");
    } finally {
      setBusy(false);
    }
  };

  /**
   * Fetches the page server-side and attaches its text.
   *
   * Attaching the bare URL was pointless: the agent runs on a local model with
   * no way to open it, so the link arrived as a string nobody could follow.
   */
  const addPage = async (url: string): Promise<boolean> => {
    const target = url.trim();
    if (!/^https?:\/\//.test(target)) {
      toast.error("Enter a link starting with http:// or https://");
      return false;
    }

    setFetching(true);
    try {
      const res = await fetch("/api/connectors/fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: target }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Could not fetch that page.");

      setAttachments((list) => [
        ...list,
        {
          id: `page-${Date.now()}`,
          kind: "page",
          label: data.title || data.host,
          url: data.url,
          text: data.text,
        },
      ]);
      if (data.truncated) toast.info("Page attached (trimmed to fit).");
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not fetch that page.");
      return false;
    } finally {
      setFetching(false);
    }
  };

  return {
    attachments,
    busy,
    fetching,
    addFiles,
    addPage,
    remove: (id: string) =>
      setAttachments((list) => list.filter((a) => a.id !== id)),
    clear: () => setAttachments([]),
  };
}
