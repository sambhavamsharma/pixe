"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useClerk, SignedIn } from "@clerk/nextjs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import TextareaAutosize from "react-textarea-autosize";

import { useTRPC } from "@/trpc/client";
import { SettingsDialog } from "@/modules/settings/ui/settings-dialog";
import { PROMPTS, useTypewriter } from "./use-typewriter";

type Mode = "chat" | "website" | "repo";

const MODES: ReadonlyArray<{ value: Mode; label: string }> = [
  { value: "chat", label: "Chat" },
  { value: "website", label: "Build a website" },
  { value: "repo", label: "Edit a repo" },
];

interface Attachment {
  id: string;
  kind: "image" | "page";
  /** Shown on the chip. */
  label: string;
  /** What the agent is given. */
  url: string;
  /** For a fetched page: its readable text, so the model gets the content. */
  text?: string;
}

const isHttpish = (value: string) => {
  const v = value.trim();
  return v.startsWith("http://") || v.startsWith("https://");
};

/**
 * The inline field is narrow and its placeholder omits the scheme, so accept
 * "github.com/owner/repo" and put the https:// back on before submitting.
 */
const normalizeRepoUrl = (value: string) => {
  const v = value.trim();
  if (!v) return "";
  if (/^(https?:\/\/|git@)/.test(v)) return v;
  return `https://${v}`;
};

const isRepoUrl = (value: string) => {
  const v = normalizeRepoUrl(value);
  return v.startsWith("git@") ? v.includes(":") : /^https?:\/\/[^/]+\/.+/.test(v);
};

/**
 * Appends attachments to the prompt.
 *
 * They ride along as text rather than as a separate field so every mode gets
 * them without a schema change: the chat model can read a link, and the repo and
 * website agents can fetch one with their own tools.
 */
const withAttachments = (value: string, items: Attachment[], origin: string) => {
  if (!items.length) return value;

  const images = items.filter((a) => a.kind === "image");
  const pages = items.filter((a) => a.kind === "page");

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

  return out;
};

/**
 * The landing composer.
 *
 * The chips are the three real modes, the input is a real textarea, and the send
 * button creates a project and navigates to it. Layout comes from the hero CSS,
 * where the toolbar is one centred flex row.
 */
export const HeroComposer = () => {
  const router = useRouter();
  const trpc = useTRPC();
  const clerk = useClerk();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<Mode>("chat");
  const [value, setValue] = useState("");
  const [repoUrl, setRepoUrl] = useState("");

  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [showConnectors, setShowConnectors] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // Only signed-in users have settings, so this quietly stays absent otherwise.
  const { data: settings } = useQuery({
    ...trpc.settings.get.queryOptions(),
    retry: false,
  });

  const createProject = useMutation(
    trpc.projects.create.mutationOptions({
      onSuccess: (data) => {
        queryClient.invalidateQueries(trpc.projects.getMany.queryOptions());
        router.push(`/projects/${data.id}`);
      },
      onError: (error) => {
        toast.error(error.message);
        if (error.data?.code === "UNAUTHORIZED") clerk.openSignIn();
      },
    }),
  );

  const isPending = createProject.isPending;
  const repoOk = mode !== "repo" || isRepoUrl(repoUrl);
  const canSubmit = value.trim().length > 0 && repoOk && !isPending;

  const removeAttachment = (id: string) => {
    setAttachments((list) => list.filter((a) => a.id !== id));
    setLightbox((open) => (open?.id === id ? null : open));
  };

  // Ctrl+U matches the shortcut printed in the menu.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "u" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        fileInput.current?.click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Escape closes the expanded image, which is what everyone reaches for first.
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  /**
   * One path for every way an image can arrive - the picker, a paste, or a
   * drop - so they cannot drift apart. Non-images are ignored rather than
   * rejected loudly, since a paste usually carries text alongside the file.
   */
  const uploadImages = async (files: FileList | File[] | null | undefined) => {
    const images = Array.from(files ?? []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (!images.length) return;

    setMenuOpen(false);
    setUploading(true);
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
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  /**
   * Fetches the page server-side and attaches its text.
   *
   * Attaching the bare URL was pointless: the agent runs on a local model with
   * no way to open it, so the link arrived as a string nobody could follow.
   */
  const addPage = async () => {
    const url = linkDraft.trim();
    if (!isHttpish(url)) {
      toast.error("Enter a link starting with http:// or https://");
      return;
    }

    setFetching(true);
    try {
      const res = await fetch("/api/connectors/fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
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
      setLinkDraft("");
      setMenuOpen(false);
      setShowConnectors(false);
      if (data.truncated) toast.info("Page attached (trimmed to fit).");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not fetch that page.");
    } finally {
      setFetching(false);
    }
  };

  const submit = () => {
    if (!canSubmit) {
      if (mode === "repo" && !repoOk) {
        toast.error("Enter an https:// or git@ repository URL");
      }
      return;
    }
    createProject.mutate({
      mode,
      repoUrl: normalizeRepoUrl(repoUrl) || undefined,
      value: withAttachments(value, attachments, window.location.origin),
    });
  };

  const activeModel = settings?.reasoningModel || settings?.codingModel;

  // Only animate while the field is empty - once there is a draft the
  // placeholder is hidden anyway, and the timer would just burn renders.
  const placeholder = useTypewriter(PROMPTS[mode], value.length === 0 && !isPending);

  return (
    <>
    <form
      className={`card${dragging ? " card-drop" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onDragOver={(e) => {
        // Only react to a file drag, not to text being dragged around.
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        // Fires for children too, so ignore anything still inside the card.
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(false);
        uploadImages(e.dataTransfer.files);
      }}
    >
      <div className="composer-body">
        <TextareaAutosize
          className="composer-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={isPending}
          minRows={1}
          maxRows={6}
          placeholder={placeholder}
          onPaste={(e) => {
            // Screenshots paste as files; let text paste through untouched.
            const files = Array.from(e.clipboardData.files);
            if (!files.some((f) => f.type.startsWith("image/"))) return;
            e.preventDefault();
            uploadImages(files);
          }}
          onKeyDown={(e) => {
            // Enter sends, Shift+Enter starts a new line. isComposing guards
            // IME input, where Enter is picking a candidate, not submitting.
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              submit();
            }
          }}
        />

        {attachments.length > 0 && (
          <ul className="attached">
            {attachments.map((a) =>
              a.kind === "image" ? (
                // An image shows itself. A filename chip told you nothing about
                // what you had actually attached.
                <li key={a.id} className="attached-tile">
                  <button
                    type="button"
                    className="attached-open"
                    aria-label={`Expand ${a.label}`}
                    onClick={() => setLightbox(a)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={a.url} alt={a.label} />
                  </button>
                  <button
                    type="button"
                    className="attached-remove"
                    aria-label={`Remove ${a.label}`}
                    onClick={() => removeAttachment(a.id)}
                  >
                    ×
                  </button>
                </li>
              ) : (
                <li key={a.id} className="attached-item" title={a.url}>
                  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <path d="M6.9 9.1a2.9 2.9 0 0 0 4.1 0l2.2-2.2A2.9 2.9 0 0 0 9.1 2.8L7.9 4a.8.8 0 0 0 1.1 1.1l1.2-1.2a1.3 1.3 0 0 1 1.9 1.9L9.9 8a1.3 1.3 0 0 1-1.9 0A.8.8 0 0 0 6.9 9.1Z" />
                    <path d="M9.1 6.9a2.9 2.9 0 0 0-4.1 0L2.8 9.1a2.9 2.9 0 0 0 4.1 4.1L8.1 12A.8.8 0 0 0 7 10.9l-1.2 1.2a1.3 1.3 0 0 1-1.9-1.9L6.1 8a1.3 1.3 0 0 1 1.9 0A.8.8 0 0 0 9.1 6.9Z" />
                  </svg>
                  <span className="attached-name">{a.label}</span>
                  <button
                    type="button"
                    className="attached-x"
                    aria-label={`Remove ${a.label}`}
                    onClick={() => removeAttachment(a.id)}
                  >
                    ×
                  </button>
                </li>
              ),
            )}
          </ul>
        )}
      </div>

      <div className="tools">
        <div className="chips">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              disabled={isPending}
              aria-pressed={mode === m.value}
              className={`chip${mode === m.value ? " chip-on" : ""}`}
              onClick={() => setMode(m.value)}
            >
              <span>{m.label}</span>
            </button>
          ))}
        </div>

        {mode === "repo" && (
          <label className="repo-inline">
            <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M11.5 2a2.5 2.5 0 0 0-.9 4.83A2 2 0 0 1 8.8 8.2h-1.6a3.5 3.5 0 0 0-1.7.44V5.83a2.5 2.5 0 1 0-1.5 0v4.34a2.5 2.5 0 1 0 1.55.1A2 2 0 0 1 7.2 9.7h1.6a3.5 3.5 0 0 0 3.43-2.83A2.5 2.5 0 0 0 11.5 2Zm-7 1a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm0 8a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm7-6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z" />
            </svg>
            <input
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              disabled={isPending}
              spellCheck={false}
              autoComplete="off"
              aria-label="Repository to edit"
              placeholder="github.com/owner/repo"
            />
          </label>
        )}

        <div className="right">
          <SignedIn>
            <SettingsDialog
              trigger={
                <button type="button" className="model" title="Change model">
                  {activeModel ?? "Model"}
                  <svg viewBox="0 0 10 6" fill="currentColor" aria-hidden="true">
                    <path d="M.9.3a.9.9 0 0 1 1.25 0L5 3.02 7.85.3A.9.9 0 1 1 9.1 1.6L5.63 4.93a.9.9 0 0 1-1.26 0L.9 1.6A.9.9 0 0 1 .9.3Z" />
                  </svg>
                </button>
              }
            />
          </SignedIn>

          <div className="attach-wrap">
            <button
              type="button"
              className="attach"
              aria-label="Add files, photos or a link"
              aria-expanded={menuOpen}
              disabled={isPending || uploading}
              onClick={() => setMenuOpen((o) => !o)}
            >
              {uploading ? (
                <svg className="spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle
                    cx="12"
                    cy="12"
                    r="9"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeDasharray="42 14"
                  />
                </svg>
              ) : (
                <svg
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M16.5 9.4 10.1 15.8a3.9 3.9 0 0 1-5.5-5.5l6.9-6.9a2.6 2.6 0 0 1 3.7 3.7l-6.9 6.9a1.3 1.3 0 0 1-1.8-1.8l6.2-6.2" />
                </svg>
              )}
            </button>

            {menuOpen && (
              <div className="attach-menu">
                <button
                  type="button"
                  className="attach-action"
                  onClick={() => fileInput.current?.click()}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M13 7.5 7.9 12.6a3.1 3.1 0 0 1-4.4-4.4l5.5-5.5a2.1 2.1 0 0 1 2.9 2.9l-5.5 5.5a1 1 0 0 1-1.4-1.4l5-5" />
                  </svg>
                  <span>Add files or photos</span>
                  <kbd>Ctrl+U</kbd>
                </button>

                <button
                  type="button"
                  className="attach-action"
                  aria-expanded={showConnectors}
                  onClick={() => setShowConnectors((open) => !open)}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6.5 9.5 4.8 11.2a2.4 2.4 0 0 1-3.4-3.4l1.7-1.7M9.5 6.5l1.7-1.7a2.4 2.4 0 0 1 3.4 3.4l-1.7 1.7M6 10l4-4" />
                  </svg>
                  <span>Connectors</span>
                  <svg className="attach-chevron" viewBox="0 0 6 10" fill="currentColor" aria-hidden="true">
                    <path d="M1 .8 5.2 5 1 9.2" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>

                {showConnectors && (
                  <div className="attach-connectors">
                    <p className="attach-note">Web page — fetched and read for you</p>
                    <div className="attach-link">
                      <input
                        value={linkDraft}
                        disabled={fetching}
                        onChange={(e) => setLinkDraft(e.target.value)}
                        placeholder="https://example.com"
                        spellCheck={false}
                        autoComplete="off"
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addPage();
                          }
                        }}
                      />
                      <button type="button" disabled={fetching} onClick={addPage}>
                        {fetching ? "…" : "Add"}
                      </button>
                    </div>
                  </div>
                )}

                <p className="attach-note">or paste / drop an image</p>
              </div>
            )}

            <input
              ref={fileInput}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
              hidden
              onChange={(e) => uploadImages(e.target.files)}
            />
          </div>

          <button
            type="submit"
            className="send"
            disabled={!canSubmit}
            aria-label={isPending ? "Creating project" : "Build it"}
          >
            {isPending ? (
              <svg className="spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle
                  cx="12"
                  cy="12"
                  r="9"
                  stroke="#fff"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeDasharray="42 14"
                />
              </svg>
            ) : (
              <svg viewBox="0 0 12 14" fill="#fff" aria-hidden="true">
                <path d="M5.2 13V3.9L1.8 7.3A.9.9 0 0 1 .5 6L5.4.6a.8.8 0 0 1 1.2 0L11.5 6a.9.9 0 0 1-1.3 1.3L6.8 3.9V13a.8.8 0 0 1-1.6 0Z" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </form>

    {lightbox && (
      /*
       * Fixed, so it is not a flex item of .hero and cannot disturb the
       * composition behind it. The backdrop closes on click; the image stops
       * the click so hitting the picture itself does not dismiss it.
       */
      <div
        className="lightbox"
        role="dialog"
        aria-modal="true"
        aria-label={lightbox.label}
        onClick={() => setLightbox(null)}
      >
        <button
          type="button"
          className="lightbox-close"
          aria-label="Close"
          onClick={() => setLightbox(null)}
        >
          ×
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={lightbox.url}
          alt={lightbox.label}
          onClick={(e) => e.stopPropagation()}
        />
      </div>
    )}
    </>
  );
};
