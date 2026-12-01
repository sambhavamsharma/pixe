"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useOpenSignIn, WhenSignedIn } from "@/lib/auth-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import TextareaAutosize from "react-textarea-autosize";

import { useTRPC } from "@/trpc/client";
import { useSpeechToText } from "@/hooks/use-speech-to-text";
import {
  useAttachments,
  withAttachments,
  type Attachment,
} from "@/modules/attachments/use-attachments";
import { PROMPTS, useTypewriter } from "./use-typewriter";
import { PlanDialog } from "./plan-dialog";
import { QuotaBadge, useQuotaGuard, type Speed } from "@/components/quota-guard";
import type { AppSpec } from "@/lib/app-spec/schema";

type Mode = "chat" | "website" | "repo";

const MODES: ReadonlyArray<{ value: Mode; label: string }> = [
  { value: "chat", label: "Chat" },
  { value: "website", label: "Build a website" },
  { value: "repo", label: "Edit a repo" },
];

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
 * The landing composer.
 *
 * The chips are the three real modes, the input is a real textarea, and the send
 * button creates a project and navigates to it. Layout comes from the hero CSS,
 * where the toolbar is one centred flex row.
 */
export const HeroComposer = () => {
  const router = useRouter();
  const trpc = useTRPC();
  const openSignIn = useOpenSignIn();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<Mode>("chat");
  const [value, setValue] = useState("");
  const [repoUrl, setRepoUrl] = useState("");

  /*
   * A starter: saved components to build the new site around, arriving from
   * the gallery as ?starter=id,id. Read once from the address rather than with
   * useSearchParams, which would need a Suspense boundary on a page that is
   * prerendered. The server checks every id is the user's own.
   */
  const [starterIds, setStarterIds] = useState<string[]>([]);
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("starter");
    const ids = (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 6);
    if (ids.length) {
      setStarterIds(ids);
      setMode("website");
    }
  }, []);
  const { data: savedComponents } = useQuery({
    ...trpc.components.list.queryOptions(undefined),
    enabled: starterIds.length > 0,
  });
  const starters = (savedComponents ?? []).filter((c) => starterIds.includes(c.id));

  const speech = useSpeechToText({ onChange: setValue });

  /*
   * This page is prerendered with no session cookie, so the server cannot
   * resolve <SignedIn> either way and emits nothing here. Rendering it
   * immediately on the client - which does know the session - made that
   * first client pass disagree with the server's empty output, and React
   * threw a hydration mismatch on the settings link. Held back a frame, like
   * HeroNavActions does for the same reason, so the first client render
   * matches the server's before the real markup appears.
   */
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const [menuOpen, setMenuOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [showConnectors, setShowConnectors] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const {
    attachments,
    busy: uploading,
    fetching,
    addFiles,
    addPage: fetchPage,
    remove,
    flushDocuments,
  } = useAttachments();

  // Only signed-in users have settings, so this quietly stays absent otherwise.
  const { data: settings } = useQuery({
    ...trpc.settings.get.queryOptions(),
    retry: false,
  });

  const createProject = useMutation(
    trpc.projects.create.mutationOptions({
      onSuccess: async (data) => {
        queryClient.invalidateQueries(trpc.projects.getMany.queryOptions());

        /*
         * Documents chosen here had no project to belong to yet, so they are
         * uploaded now and the run is started afterwards.
         *
         * Order matters and is easy to get wrong: creating a project normally
         * starts the agent immediately, which would answer the opening
         * question a moment before the document it is about finished
         * uploading. So the run was deferred, and is set going here once the
         * document is actually searchable.
         */
        if (hasPendingDocuments) {
          await flushDocuments(data.id);
          await startRun.mutateAsync({ projectId: data.id });
        }

        router.push(`/projects/${data.id}`);
      },
      onError: (error) => {
        toast.error(error.message);
        if (error.data?.code === "UNAUTHORIZED") openSignIn();
      },
    }),
  );

  /**
   * Starts a run that creation deliberately did not.
   *
   * `resume` is the same operation - take the newest user message and set it
   * going - so it is reused rather than adding a second procedure that does
   * exactly this.
   */
  const startRun = useMutation(trpc.projects.resume.mutationOptions({}));

  const hasPendingDocuments = attachments.some((a) => a.pending);

  const isPending = createProject.isPending;
  const repoOk = mode !== "repo" || isRepoUrl(repoUrl);
  const canSubmit = value.trim().length > 0 && repoOk && !isPending;

  const removeAttachment = (id: string) => {
    remove(id);
    setLightbox((open) => (open?.id === id ? null : open));
  };

  /** Everything the picker, a paste and a drop have in common. */
  const pickFiles = async (files: FileList | File[] | null | undefined) => {
    setMenuOpen(false);
    await addFiles(files);
    // Without this, choosing the same file twice in a row fires no change.
    if (fileInput.current) fileInput.current.value = "";
  };

  const addPage = async () => {
    if (!(await fetchPage(linkDraft))) return;
    setLinkDraft("");
    setMenuOpen(false);
    setShowConnectors(false);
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

  /*
   * Website builds: Fast or Polished, and - for a request that reads as an
   * app - the plan, confirmed before anything is built.
   */
  const [speed, setSpeed] = useState<Speed>("polished");
  const [planSpec, setPlanSpec] = useState<AppSpec | null>(null);
  const [planning, setPlanning] = useState(false);
  const { guard, dialog: quotaDialog } = useQuotaGuard();

  const start = async (plan?: { kind: "app"; spec: AppSpec } | { kind: "static" }) => {
    setPlanSpec(null);
    // A build the day's free requests cannot finish is warned about first.
    const answer = await guard(mode, speed);
    if (answer === "cancel") return;
    const chosenSpeed = answer === "fast" ? "fast" : speed;
    if (answer === "fast") setSpeed("fast");
    createProject.mutate({
      mode,
      repoUrl: normalizeRepoUrl(repoUrl) || undefined,
      value: withAttachments(value, attachments, window.location.origin),
      // Held documents have to be uploaded before the agent reads the question.
      deferRun: hasPendingDocuments,
      // No style picker here on purpose - the Taste Engine decides the
      // visual direction itself from the prompt (see computeDesignDirection
      // in src/agent/taste-agent.ts). taste stays undefined so it always does.
      ...(mode === "website"
        ? { speed: chosenSpeed, plan, ...(starters.length ? { starterComponentIds: starters.map((c) => c.id) } : {}) }
        : {}),
    });
  };

  const submit = async () => {
    if (!canSubmit || planning) {
      if (mode === "repo" && !repoOk) {
        toast.error("Enter an https:// or git@ repository URL");
      }
      return;
    }
    if (mode !== "website") return void start();
    // Decided by rule, instantly: does this request read as an app with records?
    setPlanning(true);
    const preview = await queryClient
      .fetchQuery(trpc.projects.planPreview.queryOptions({ value }))
      .catch(() => null);
    setPlanning(false);
    if (preview?.spec) setPlanSpec(preview.spec);
    else void start();
  };

  const activeModel = settings?.reasoningModel || settings?.codingModel;

  // Only animate while the field is empty - once there is a draft the
  // placeholder is hidden anyway, and the timer would just burn renders.
  const placeholder = useTypewriter(PROMPTS[mode], value.length === 0 && !isPending);

  return (
    <>
    {quotaDialog}
    <PlanDialog
      spec={planSpec}
      onCancel={() => setPlanSpec(null)}
      onStatic={() => void start({ kind: "static" })}
      onConfirm={(spec) => void start({ kind: "app", spec })}
    />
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
        pickFiles(e.dataTransfer.files);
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
            // A pasted file is an attachment; pasted text is just text.
            const files = Array.from(e.clipboardData.files);
            if (!files.length) return;
            e.preventDefault();
            pickFiles(files);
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

        {mode === "website" && starters.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 px-1 text-xs">
            <span className="text-muted-foreground">Building around:</span>
            {starters.map((c) => (
              <span key={c.id} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5">
                {c.name}
                <button
                  type="button"
                  aria-label={`Don't use ${c.name}`}
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setStarterIds((ids) => ids.filter((id) => id !== c.id))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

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
                <li key={a.id} className="attached-item" title={a.url || a.label}>
                  {a.kind === "document" || a.kind === "file" ? (
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M9 1.5H4.5A1.5 1.5 0 0 0 3 3v10a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 13 13V5.5L9 1.5Z" />
                      <path d="M9 1.5V5.5H13" />
                    </svg>
                  ) : (
                  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <path d="M6.9 9.1a2.9 2.9 0 0 0 4.1 0l2.2-2.2A2.9 2.9 0 0 0 9.1 2.8L7.9 4a.8.8 0 0 0 1.1 1.1l1.2-1.2a1.3 1.3 0 0 1 1.9 1.9L9.9 8a1.3 1.3 0 0 1-1.9 0A.8.8 0 0 0 6.9 9.1Z" />
                    <path d="M9.1 6.9a2.9 2.9 0 0 0-4.1 0L2.8 9.1a2.9 2.9 0 0 0 4.1 4.1L8.1 12A.8.8 0 0 0 7 10.9l-1.2 1.2a1.3 1.3 0 0 1-1.9-1.9L6.1 8a1.3 1.3 0 0 1 1.9 0A.8.8 0 0 0 9.1 6.9Z" />
                  </svg>
                  )}
                  <span className="attached-name">{a.label}</span>
                  {a.kind === "document" && (
                    // Says what will happen to it: not pasted into the prompt,
                    // looked up a passage at a time once the project exists.
                    <span className="attached-tag">searchable</span>
                  )}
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

        {mode === "website" && (
          <div className="chips speed" role="radiogroup" aria-label="Build speed">
            {(["fast", "polished"] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={speed === s}
                disabled={isPending}
                className={`chip${speed === s ? " chip-on" : ""}`}
                title={
                  s === "fast"
                    ? "No design pass, one visual review, model-free repairs - about half the model calls"
                    : "A design pass, up to two visual reviews and model repairs"
                }
                onClick={() => setSpeed(s)}
              >
                <span>{s === "fast" ? "Fast" : "Polished"}</span>
              </button>
            ))}
          </div>
        )}

        <div className="right">
          {mounted && <WhenSignedIn><QuotaBadge className="quota" /></WhenSignedIn>}
          {mounted && (
            <WhenSignedIn>
              <Link href="/settings" className="model" title="Change model">
                {activeModel ?? "Model"}
                <svg viewBox="0 0 10 6" fill="currentColor" aria-hidden="true">
                  <path d="M.9.3a.9.9 0 0 1 1.25 0L5 3.02 7.85.3A.9.9 0 1 1 9.1 1.6L5.63 4.93a.9.9 0 0 1-1.26 0L.9 1.6A.9.9 0 0 1 .9.3Z" />
                </svg>
              </Link>
            </WhenSignedIn>
          )}

          {speech.supported && (
            <button
              type="button"
              className={`mic${speech.listening ? " mic-on" : ""}`}
              aria-label={speech.listening ? "Stop voice input" : "Speak your prompt"}
              aria-pressed={speech.listening}
              title={speech.listening ? "Stop voice input" : "Speak your prompt"}
              disabled={isPending}
              onClick={() => speech.toggle(value)}
            >
              <svg
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="7" y="2.5" width="6" height="10" rx="3" />
                <path d="M4.5 9.5a5.5 5.5 0 0 0 11 0" />
                <path d="M10 15v2.5" />
                <path d="M7 17.5h6" />
              </svg>
            </button>
          )}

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
              hidden
              onChange={(e) => pickFiles(e.target.files)}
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
