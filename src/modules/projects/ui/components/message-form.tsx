"use client";

import { z } from "zod";
import { toast } from "sonner";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import TextareaAutosize from "react-textarea-autosize";
import {
    ArrowUpIcon,
    SquareIcon,
    FileTextIcon,
    LinkIcon,
    Loader2Icon,
    MicIcon,
    PaperclipIcon,
    BookOpenIcon,
    XIcon,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { cn } from "@/lib/utils";
import { MAX_PROMPT_CHARS } from "@/lib/limits";
import { useTRPC } from "@/trpc/client";
import { useSpeechToText } from "@/hooks/use-speech-to-text";
import { Button } from "@/components/ui/button";
import { Form, FormField } from "@/components/ui/form"
import { QuotaBadge, SpeedToggle, useQuotaGuard, type RunKind, type Speed } from "@/components/quota-guard";
import {
    useAttachments,
    withAttachments,
    type Attachment,
} from "@/modules/attachments/use-attachments";
import { CHAT_INTENTS, INTENT_LABEL, type ChatIntent } from "@/lib/chat-intent";
import { useHandsFree, useVoiceSettings, VoiceToggles } from "./voice";


interface Props {
    projectId: string;
    /** Drives the placeholder, so chat does not ask what you want to build. */
    mode?: string;
    /** A run is in flight, so the send button becomes a stop button. */
    isRunning?: boolean;
}

const formSchema = z.object({
    value: z.string()
        .min(1, { message: "Value is required" })
        .max(MAX_PROMPT_CHARS, { message: "Value is too long" }),

});

export const MessageForm = ({ projectId, mode, isRunning }: Props) => {
    const trpc = useTRPC();
    const queryClient = useQueryClient();

    const form = useForm<z.infer<typeof formSchema>> ({
        resolver: zodResolver(formSchema),
        defaultValues: {
            value: "",
        }
    })

    const speech = useSpeechToText({
        onChange: (text) =>
            form.setValue("value", text, { shouldValidate: true, shouldDirty: true }),
    });

    const {
        attachments,
        busy,
        fetching,
        addFiles,
        addPage,
        remove,
        clear,
        // Documents belong to this project: they are stored and searched per
        // question rather than pasted into the prompt.
    } = useAttachments({ projectId, dataAsDocuments: mode === "chat" });

    const [menuOpen, setMenuOpen] = useState(false);
    const [showConnectors, setShowConnectors] = useState(false);
    const [linkDraft, setLinkDraft] = useState("");
    const [dragging, setDragging] = useState(false);
    const [lightbox, setLightbox] = useState<Attachment | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    /*
     * Chat's teams (src/lib/chat-intent.ts): "Auto" lets rules in code pick,
     * the others force one. Kept per project for this page only.
     */
    const [intent, setIntent] = useState<ChatIntent>("auto");

    const createMessage = useMutation(trpc.messages.create.mutationOptions({
        onSuccess: () => {
            form.reset();
            clear();
            queryClient.invalidateQueries(
                trpc.messages.getMany.queryOptions({ projectId }),
            )
        },
        onError: (error) => {
            toast.error(error.message);
        },
    }));

    /*
     * Stopping is a request, not a kill: the run reads it between turns and
     * ends after the current one, so the button stays disabled from the click
     * until the run actually stops rather than pretending it was instant.
     */
    const cancelRun = useMutation(
        trpc.projects.cancel.mutationOptions({
            onSuccess: () => {
                setStopping(true);
                queryClient.invalidateQueries(
                    trpc.projects.activity.queryOptions({ projectId }),
                );
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const [stopping, setStopping] = useState(false);

    // A new run clears the stopped state, so the button works again next time.
    useEffect(() => {
        if (!isRunning) setStopping(false);
    }, [isRunning]);

    // Fast or polished, per project; only website builds have the choice.
    const isWebsite = mode === "website";
    const { data: project } = useQuery({ ...trpc.projects.getOne.queryOptions({ id: projectId }), enabled: isWebsite });
    const speed: Speed = project?.speed === "fast" ? "fast" : "polished";
    const setSpeed = useMutation(
        trpc.projects.setSpeed.mutationOptions({
            onSuccess: () => queryClient.invalidateQueries(trpc.projects.getOne.queryOptions({ id: projectId })),
            onError: (error) => toast.error(error.message),
        }),
    );
    const { guard, dialog: quotaDialog } = useQuotaGuard();

    const onSubmit = async (values: z.infer<typeof formSchema>) => {
        // A run the day's free requests cannot finish is warned about first.
        const kind: RunKind = mode === "website" || mode === "repo" ? mode : "chat";
        const answer = await guard(kind, speed);
        if (answer === "cancel") return;
        if (answer === "fast") await setSpeed.mutateAsync({ projectId, speed: "fast" });
        await createMessage.mutateAsync({
            // Attachments ride along inside the prompt, so an image the agent
            // should copy or a file it should edit arrives with the ask.
            value: withAttachments(
                values.value,
                attachments,
                window.location.origin,
            ),
            projectId,
            ...(mode === "chat" && intent !== "auto" ? { intent } : {}),
        });
    };

    /*
     * Hands-free (voice.tsx): the mic stays on, a pause sends, listening
     * resumes once the reply has been read. Only while nothing is running.
     */
    const [voice] = useVoiceSettings();
    const watchedValue = form.watch("value");
    useHandsFree({
        enabled: voice.handsFree,
        supported: speech.supported,
        listening: speech.listening,
        value: watchedValue ?? "",
        start: () => speech.start(form.getValues("value")),
        stop: speech.stop,
        submit: () => void form.handleSubmit(onSubmit)(),
        busy: Boolean(isRunning) || createMessage.isPending,
    });

    /** Everything the picker, a paste and a drop have in common. */
    const pickFiles = async (files: FileList | File[] | null | undefined) => {
        setMenuOpen(false);
        await addFiles(files);
        // Without this, choosing the same file twice in a row fires no change.
        if (fileInput.current) fileInput.current.value = "";
    };

    const attachPage = async () => {
        if (!(await addPage(linkDraft))) return;
        setLinkDraft("");
        setMenuOpen(false);
        setShowConnectors(false);
    };

    const removeAttachment = (id: string) => {
        remove(id);
        setLightbox((open) => (open?.id === id ? null : open));
    };

    // Escape closes whatever is open; a click outside closes the menu.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            if (lightbox) setLightbox(null);
            else setMenuOpen(false);
        };
        const onClick = (e: MouseEvent) => {
            if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
        };
        window.addEventListener("keydown", onKey);
        window.addEventListener("mousedown", onClick);
        return () => {
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("mousedown", onClick);
        };
    }, [lightbox]);

    const [isFocused, setIsFocused] = useState(false);
    const isPending = createMessage.isPending;
    const isButtonDisabled = isPending || !form.formState.isValid;

    return (
        <Form {...form}>
            <form
                onSubmit={form.handleSubmit(onSubmit)}
                onDragOver={(e) => {
                    // Only react to a file drag, not to text being dragged around.
                    if (!e.dataTransfer.types.includes("Files")) return;
                    e.preventDefault();
                    setDragging(true);
                }}
                onDragLeave={(e) => {
                    // Fires for children too, so ignore anything still inside.
                    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                    setDragging(false);
                }}
                onDrop={(e) => {
                    if (!e.dataTransfer.types.includes("Files")) return;
                    e.preventDefault();
                    setDragging(false);
                    pickFiles(e.dataTransfer.files);
                }}
                className={cn(
                    "relative border p-4 pt-1 rounded-3xl bg-sidebar dark:bg-sidebar transition-all",
                    isFocused && "shadow-xs",
                    dragging && "border-primary/60 bg-primary/5",
                )}
            >
                <FormField
                    control={form.control}
                    name="value"
                    render={({ field }) => (
                        <TextareaAutosize
                            {...field}
                            disabled={isPending}
                            onFocus={() => setIsFocused(true)}
                            onBlur={() => setIsFocused(false)}
                            minRows={2}
                            maxRows={8}
                            className="pt-4 resize-none border-none w-full outline-none bg-transparent text-[15px] leading-7"
                            placeholder={
                                mode === "repo"
                                    ? "What should the agent change in this repo?"
                                    : mode === "website"
                                      ? "What would you like to build?"
                                      : "Reply to Pixe..."
                            }
                            onPaste={(e) => {
                                // A pasted file is an attachment; pasted text
                                // is just text.
                                const files = Array.from(e.clipboardData.files);
                                if (!files.length) return;
                                e.preventDefault();
                                pickFiles(files);
                            }}
                            onKeyDown={(e) => {
                                // Enter sends, Shift+Enter starts a new line.
                                // isComposing guards IME input, where Enter is
                                // picking a candidate rather than submitting.
                                if (
                                    e.key === "Enter" &&
                                    !e.shiftKey &&
                                    !e.nativeEvent.isComposing
                                ) {
                                    e.preventDefault();
                                    form.handleSubmit(onSubmit)(e);
                                }
                            }}
                        />
                    )}
                />

                {attachments.length > 0 && (
                    <ul className="flex flex-wrap gap-2 pt-2">
                        {attachments.map((a) =>
                            a.kind === "image" ? (
                                // An image shows itself. A filename chip told
                                // you nothing about what you had attached.
                                <li key={a.id} className="relative group">
                                    <button
                                        type="button"
                                        aria-label={`Expand ${a.label}`}
                                        onClick={() => setLightbox(a)}
                                        className="block size-14 overflow-hidden rounded-lg border bg-background"
                                    >
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                            src={a.url}
                                            alt={a.label}
                                            className="size-full object-cover"
                                        />
                                    </button>
                                    <button
                                        type="button"
                                        aria-label={`Remove ${a.label}`}
                                        onClick={() => removeAttachment(a.id)}
                                        className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full border bg-background text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                                    >
                                        <XIcon className="size-3" />
                                    </button>
                                </li>
                            ) : (
                                <li
                                    key={a.id}
                                    title={a.url || a.label}
                                    className="flex h-8 max-w-[220px] items-center gap-1.5 rounded-lg border bg-background px-2 text-xs text-muted-foreground"
                                >
                                    {a.kind === "page" ? (
                                        <LinkIcon className="size-3.5 shrink-0" />
                                    ) : a.kind === "document" ? (
                                        <BookOpenIcon className="size-3.5 shrink-0 text-primary" />
                                    ) : (
                                        <FileTextIcon className="size-3.5 shrink-0" />
                                    )}
                                    <span className="truncate">{a.label}</span>
                                    {a.kind === "document" && (
                                        <span className="shrink-0 text-[10px] text-muted-foreground/70">
                                            searchable
                                        </span>
                                    )}
                                    <button
                                        type="button"
                                        aria-label={`Remove ${a.label}`}
                                        onClick={() => removeAttachment(a.id)}
                                        className="shrink-0 hover:text-foreground"
                                    >
                                        <XIcon className="size-3.5" />
                                    </button>
                                </li>
                            ),
                        )}
                    </ul>
                )}

                <div className="flex gap-x-2 items-end justify-between pt-2">
                    <div className="flex items-center gap-x-2">
                        <div className="relative" ref={menuRef}>
                            <button
                                type="button"
                                aria-label="Add files, photos or a link"
                                aria-expanded={menuOpen}
                                disabled={isPending || busy}
                                onClick={() => setMenuOpen((o) => !o)}
                                className="grid size-7 place-items-center rounded-lg border text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                            >
                                {busy ? (
                                    <Loader2Icon className="size-3.5 animate-spin" />
                                ) : (
                                    <PaperclipIcon className="size-3.5" />
                                )}
                            </button>

                            {menuOpen && (
                                <div className="absolute bottom-9 left-0 z-20 w-64 rounded-xl border bg-popover p-1 shadow-md">
                                    <button
                                        type="button"
                                        onClick={() => fileInput.current?.click()}
                                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-accent"
                                    >
                                        <PaperclipIcon className="size-4 text-muted-foreground" />
                                        <span>
                                            {mode === "chat"
                                                ? "Add files, photos or a document"
                                                : "Add files or photos"}
                                        </span>
                                    </button>

                                    <button
                                        type="button"
                                        aria-expanded={showConnectors}
                                        onClick={() => setShowConnectors((o) => !o)}
                                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-accent"
                                    >
                                        <LinkIcon className="size-4 text-muted-foreground" />
                                        <span>Connectors</span>
                                    </button>

                                    {showConnectors && (
                                        <div className="px-2 pb-1.5 pt-1">
                                            <p className="pb-1.5 text-[11px] text-muted-foreground">
                                                Web page — fetched and read for you
                                            </p>
                                            <div className="flex gap-1.5">
                                                <input
                                                    value={linkDraft}
                                                    disabled={fetching}
                                                    onChange={(e) => setLinkDraft(e.target.value)}
                                                    placeholder="https://example.com"
                                                    spellCheck={false}
                                                    autoComplete="off"
                                                    className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-xs outline-none"
                                                    onKeyDown={(e) => {
                                                        if (e.key !== "Enter") return;
                                                        e.preventDefault();
                                                        attachPage();
                                                    }}
                                                />
                                                <button
                                                    type="button"
                                                    disabled={fetching}
                                                    onClick={attachPage}
                                                    className="rounded-md border px-2 text-xs hover:bg-accent disabled:opacity-50"
                                                >
                                                    {fetching ? "…" : "Add"}
                                                </button>
                                            </div>
                                        </div>
                                    )}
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

                        {speech.supported && (
                            <button
                                type="button"
                                aria-label={speech.listening ? "Stop voice input" : "Speak your prompt"}
                                aria-pressed={speech.listening}
                                title={speech.listening ? "Stop voice input" : "Speak your prompt"}
                                disabled={isPending}
                                onClick={() => speech.toggle(form.getValues("value"))}
                                className={cn(
                                    "grid size-7 place-items-center rounded-lg border text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50",
                                    speech.listening && "border-primary text-primary animate-pulse",
                                )}
                            >
                                <MicIcon className="size-3.5" />
                            </button>
                        )}

                        <VoiceToggles micSupported={speech.supported} />

                        {mode === "chat" && (
                            <select
                                aria-label="Which team answers"
                                title="Which team answers: Auto picks from your message and attachments"
                                value={intent}
                                onChange={(e) => setIntent(e.target.value as ChatIntent)}
                                className="h-7 rounded-lg border bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
                            >
                                {CHAT_INTENTS.map((i) => (
                                    <option key={i} value={i}>{INTENT_LABEL[i]}</option>
                                ))}
                            </select>
                        )}

                        {isWebsite && (
                            <SpeedToggle
                                value={speed}
                                disabled={setSpeed.isPending}
                                onChange={(next) => setSpeed.mutate({ projectId, speed: next })}
                            />
                        )}
                        <QuotaBadge />

                        <div className="hidden text-[10px] text-muted-foreground font-mono xl:block">
                            <kbd className="ml-auto pointer-events-none inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
                                Enter
                            </kbd>
                            &nbsp;to send, &nbsp;
                            <kbd className="pointer-events-none inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
                                Shift+Enter
                            </kbd>
                            &nbsp;for a new line
                        </div>
                    </div>
                    {isRunning ? (
                        <Button
                            type="button"
                            variant="destructive"
                            aria-label="Stop the run"
                            title={stopping ? "Stopping…" : "Stop"}
                            disabled={stopping || cancelRun.isPending}
                            onClick={() => cancelRun.mutate({ projectId })}
                            className="size-8 rounded-full"
                        >
                            {stopping || cancelRun.isPending ? (
                                <Loader2Icon className="size-4 animate-spin" />
                            ) : (
                                <SquareIcon className="size-3 fill-current" />
                            )}
                        </Button>
                    ) : (
                        <Button
                            disabled={isButtonDisabled}
                            className={cn(
                                "size-8 rounded-full",
                                isButtonDisabled && "bg-muted-foreground border"
                            )}
                        >
                            {isPending ? (
                                <Loader2Icon className="size-4 animate-spin" />
                            ) : (
                                <ArrowUpIcon />
                            )}
                        </Button>
                    )}
                </div>
            </form>

            {quotaDialog}

            {lightbox && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label={lightbox.label}
                    onClick={() => setLightbox(null)}
                    className="fixed inset-0 z-50 grid place-items-center bg-black/80 p-8"
                >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src={lightbox.url}
                        alt={lightbox.label}
                        className="max-h-full max-w-full rounded-lg object-contain"
                    />
                </div>
            )}
        </Form>
    )
}
