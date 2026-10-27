"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2Icon, MousePointerClickIcon, SendIcon, TypeIcon, XIcon } from "lucide-react";

import { useQuotaGuard } from "@/components/quota-guard";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * Editing the preview by pointing at it, through the inspector script every
 * workspace carries (src/lib/preview-inspector.ts):
 *
 *   Select - click an element, say what should change. The follow-up names
 *            the element and the file it most likely lives in, so the agent
 *            reads one file instead of searching the site.
 *   Text   - click text and type. Saved straight into the source, no model.
 *   Drop   - drop an image file on a picture to replace it, no model.
 *
 * Messages are only accepted from the preview frame itself.
 */

export type EditMode = "off" | "select" | "text";

interface SelectedElement {
  tag: string;
  id: string | null;
  className: string | null;
  text: string | null;
  src: string | null;
  html: string;
}

type InspectorMessage =
  | { source: "pixe-inspector"; type: "ready"; route: string }
  | { source: "pixe-inspector"; type: "mode"; mode: EditMode; route: string }
  | { source: "pixe-inspector"; type: "selected"; element: SelectedElement; route: string }
  | { source: "pixe-inspector"; type: "text-edit"; before: string; after: string; className: string | null; landmarks?: string[]; route: string }
  | { source: "pixe-inspector"; type: "image-drop"; src: string; file: File; route: string }
  | { source: "pixe-inspector"; type: "error"; message: string; route: string };

/** The follow-up for a selected element: what it is, where it probably lives, and the ask. */
function followUp(element: SelectedElement, route: string, files: string[], ask: string): string {
  const what = [
    `<${element.tag}${element.id ? ` id="${element.id}"` : ""}${element.className ? ` class="${element.className.slice(0, 200)}"` : ""}>`,
    element.text ? `with the text "${element.text.slice(0, 160)}"` : "",
    element.src ? `showing ${element.src.slice(0, 200)}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return [
    `Change only this element on the ${route === "/" ? "home page" : `${route} page`}: ${what}.`,
    files.length ? `It is most likely in ${files[0]}${files.length > 1 ? ` (or ${files.slice(1).join(", ")})` : ""} - read that file first and change nothing else.` : "",
    `Request: ${ask.trim()}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function usePreviewEditor({
  projectId,
  frame,
  reload,
}: {
  projectId: string;
  frame: RefObject<HTMLIFrameElement | null>;
  /** Put the frame back as the server has it, after an edit that was refused. */
  reload: () => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [mode, setModeState] = useState<EditMode>("off");
  const [ready, setReady] = useState(false);
  const [selected, setSelected] = useState<{ element: SelectedElement; route: string } | null>(null);
  const [ask, setAsk] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const modeRef = useRef<EditMode>("off");
  const { guard, dialog: quotaDialog } = useQuotaGuard();
  const { data: project } = useQuery(trpc.projects.getOne.queryOptions({ id: projectId }));

  const send = useCallback(
    (next: EditMode) => {
      frame.current?.contentWindow?.postMessage({ source: "pixe", type: "mode", mode: next }, "*");
    },
    [frame],
  );

  const setMode = useCallback(
    (next: EditMode) => {
      modeRef.current = next;
      setModeState(next);
      if (next !== "select") setSelected(null);
      send(next);
    },
    [send],
  );

  const refreshAfterEdit = () => {
    queryClient.invalidateQueries(trpc.projects.liveFiles.queryOptions({ projectId }));
    queryClient.invalidateQueries(trpc.quality.latest.queryOptions({ projectId }));
    queryClient.invalidateQueries(trpc.quality.checkpoints.queryOptions({ projectId }));
  };

  const restore = useMutation(trpc.quality.restore.mutationOptions({}));
  const undoToast = (title: string, description: string, checkpointId: string | null) =>
    toast.success(title, {
      description,
      duration: 8000,
      action: checkpointId
        ? {
            label: "Undo",
            onClick: () =>
              restore.mutate(
                { projectId, checkpointId },
                { onSuccess: () => (refreshAfterEdit(), toast.success("Edit undone")), onError: (e) => toast.error(e.message) },
              ),
          }
        : undefined,
    });

  const replaceText = useMutation(trpc.edits.replaceText.mutationOptions({}));
  const replaceImage = useMutation(trpc.edits.replaceImage.mutationOptions({}));
  const locate = useMutation(trpc.edits.locate.mutationOptions({}));
  const createMessage = useMutation(
    trpc.messages.create.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(trpc.messages.getMany.queryOptions({ projectId })),
    }),
  );

  useEffect(() => {
    const onMessage = async (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const data = e.data as InspectorMessage;
      if (!data || data.source !== "pixe-inspector") return;

      if (data.type === "ready") {
        setReady(true);
        // A reload or navigation inside the frame starts a fresh page; tell it the mode again.
        if (modeRef.current !== "off") send(modeRef.current);
        return;
      }
      if (data.type === "mode") return setMode(data.mode);
      if (data.type === "error") return void toast.error(data.message);
      if (data.type === "selected") {
        setSelected({ element: data.element, route: data.route });
        return;
      }
      if (data.type === "text-edit") {
        setSaving("Saving text…");
        try {
          const r = await replaceText.mutateAsync({
            projectId,
            route: data.route,
            before: data.before,
            after: data.after,
            className: data.className ?? null,
            landmarks: (data.landmarks ?? []).filter((l): l is "header" | "footer" | "nav" | "aside" | "main" =>
              ["header", "footer", "nav", "aside", "main"].includes(l),
            ),
          });
          refreshAfterEdit();
          if (r.file) {
            const where = r.places > 1 ? `${r.places} places in ${r.file} (the same text shown twice, e.g. desktop and mobile menus)` : r.file;
            undoToast("Text saved", `In ${where}. The checks are running again.`, r.undoCheckpointId);
          }
        } catch (err) {
          toast.error((err as Error).message);
          reload();
        } finally {
          setSaving(null);
        }
        return;
      }
      if (data.type === "image-drop") {
        setSaving("Uploading image…");
        try {
          const body = new FormData();
          body.append("file", data.file);
          const res = await fetch("/api/uploads", { method: "POST", body });
          const uploaded = (await res.json().catch(() => ({}))) as { name?: string; error?: string };
          if (!res.ok || !uploaded.name) throw new Error(uploaded.error ?? "The image could not be uploaded.");
          setSaving("Replacing image…");
          const r = await replaceImage.mutateAsync({ projectId, src: data.src, upload: uploaded.name });
          refreshAfterEdit();
          undoToast("Image replaced", `${r.places} place(s) in ${r.files.join(", ")}.`, r.undoCheckpointId);
        } catch (err) {
          toast.error((err as Error).message);
          reload();
        } finally {
          setSaving(null);
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // The mutations are stable for this purpose; re-binding on each render would drop messages mid-flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, projectId, send, setMode, reload]);

  const submitAsk = async () => {
    if (!selected || !ask.trim()) return;
    const speed = project?.speed === "fast" ? "fast" : "polished";
    const answer = await guard("website", speed);
    if (answer === "cancel") return;
    try {
      const where = await locate
        .mutateAsync({
          projectId,
          route: selected.route,
          text: selected.element.text,
          className: selected.element.className,
          elementId: selected.element.id,
        })
        .catch(() => ({ files: [] as string[] }));
      await createMessage.mutateAsync({ projectId, value: followUp(selected.element, selected.route, where.files, ask) });
      setAsk("");
      setMode("off");
      toast.success("Sent", { description: "Only that element is being changed." });
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const toolbar = (
    <div className="flex items-center gap-0.5 rounded-lg border p-0.5">
      <Hint text={ready ? "Select an element to change it" : "Waiting for the page to load"} side="bottom">
        <button
          type="button"
          aria-label="Select an element"
          aria-pressed={mode === "select"}
          disabled={!ready}
          onClick={() => setMode(mode === "select" ? "off" : "select")}
          className={cn(
            "inline-flex size-7 items-center justify-center rounded-md transition-colors disabled:opacity-40",
            mode === "select" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <MousePointerClickIcon className="size-4" />
        </button>
      </Hint>
      <Hint text={ready ? "Edit text on the page - no model, instant" : "Waiting for the page to load"} side="bottom">
        <button
          type="button"
          aria-label="Edit text on the page"
          aria-pressed={mode === "text"}
          disabled={!ready}
          onClick={() => setMode(mode === "text" ? "off" : "text")}
          className={cn(
            "inline-flex size-7 items-center justify-center rounded-md transition-colors disabled:opacity-40",
            mode === "text" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <TypeIcon className="size-4" />
        </button>
      </Hint>
    </div>
  );

  const hint =
    mode === "text"
      ? "Click any text to edit it. Enter saves, Escape cancels."
      : mode === "select"
        ? "Click the element you want to change. Escape stops."
        : null;

  const overlay = (
    <>
      {quotaDialog}
      {(hint || saving) && !selected && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border bg-popover/95 px-3 py-1 text-xs shadow">
          {saving ? (
            <span className="inline-flex items-center gap-1.5">
              <Loader2Icon className="size-3 animate-spin" /> {saving}
            </span>
          ) : (
            hint
          )}
        </div>
      )}
      {selected && (
        // Left-aligned and kept clear of the right-hand column, where the dock of
        // running jobs sits on top of everything and once hid the Send button.
        <div
          className="absolute bottom-3 left-3 z-10 rounded-xl border bg-popover/95 p-3 shadow-xl backdrop-blur"
          style={{ width: "min(36rem, max(16rem, calc(100% - 340px)))" }}
        >
          <div className="mb-2 flex items-start gap-2">
            <code className="rounded bg-muted px-1.5 py-0.5 text-[11px]">&lt;{selected.element.tag}&gt;</code>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {selected.element.text || selected.element.src || selected.element.className || "element"}
            </span>
            <button type="button" aria-label="Clear selection" onClick={() => setSelected(null)} className="text-muted-foreground hover:text-foreground">
              <XIcon className="size-3.5" />
            </button>
          </div>
          <div className="flex items-end gap-2">
            <Textarea
              autoFocus
              value={ask}
              onChange={(e) => setAsk(e.target.value)}
              placeholder="What should change? e.g. make this bigger"
              className="min-h-9 resize-none text-sm"
              rows={1}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void submitAsk();
                }
              }}
            />
            <Button size="icon" onClick={() => void submitAsk()} disabled={!ask.trim() || createMessage.isPending || locate.isPending} aria-label="Send">
              {createMessage.isPending || locate.isPending ? <Loader2Icon className="animate-spin" /> : <SendIcon />}
            </Button>
          </div>
        </div>
      )}
    </>
  );

  /*
   * The page announces itself once, as it starts; if that happened before this
   * was listening, the tools would stay disabled. Asking on every load closes
   * that gap. A page without the inspector (one built before it existed)
   * simply never answers.
   */
  const onFrameLoad = () => {
    setReady(false);
    frame.current?.contentWindow?.postMessage({ source: "pixe", type: "hello" }, "*");
  };

  return { toolbar, overlay, mode, onFrameLoad };
}
