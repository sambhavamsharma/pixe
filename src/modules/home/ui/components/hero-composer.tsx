"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useClerk, SignedIn } from "@clerk/nextjs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import TextareaAutosize from "react-textarea-autosize";

import { useTRPC } from "@/trpc/client";
import { SettingsDialog } from "@/modules/settings/ui/settings-dialog";

type Mode = "chat" | "website" | "repo";

const MODES: ReadonlyArray<{ value: Mode; label: string }> = [
  { value: "chat", label: "Chat" },
  { value: "website", label: "Build a website" },
  { value: "repo", label: "Edit a repo" },
];

const PLACEHOLDER: Record<Mode, string> = {
  chat: "Ask me anything...",
  website: "Build a fintech tracking app with bank level privacy and...",
  repo: "What should the agent change in this repo?",
};

const isRepoUrl = (value: string) => {
  const v = value.trim();
  return v.startsWith("http") || v.startsWith("git@");
};

/**
 * The landing composer.
 *
 * Replaces the mock card the hero shipped with: the chips are the three real
 * modes, the placeholder is a real textarea, and the send button creates a
 * project and navigates to it. Geometry is unchanged - the chip row and the
 * right cluster keep the measured positions from the hero CSS.
 */
export const HeroComposer = () => {
  const router = useRouter();
  const trpc = useTRPC();
  const clerk = useClerk();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<Mode>("chat");
  const [value, setValue] = useState("");
  const [repoUrl, setRepoUrl] = useState("");

  // Only signed-in users have settings, so this quietly stays absent otherwise.
  const { data: settings } = useQuery({
    ...trpc.settings.get.queryOptions(),
    retry: false,
  });

  const createProject = useMutation(
    trpc.projects.create.mutationOptions({
      onSuccess: (data) => {
        queryClient.invalidateQueries(trpc.projects.getMany.queryOptions());
        queryClient.invalidateQueries(trpc.usage.status.queryOptions());
        router.push(`/projects/${data.id}`);
      },
      onError: (error) => {
        toast.error(error.message);
        if (error.data?.code === "UNAUTHORIZED") clerk.openSignIn();
        if (error.data?.code === "TOO_MANY_REQUESTS") router.push("/pricing");
      },
    }),
  );

  const isPending = createProject.isPending;
  const repoOk = mode !== "repo" || isRepoUrl(repoUrl);
  const canSubmit = value.trim().length > 0 && repoOk && !isPending;

  const submit = () => {
    if (!canSubmit) {
      if (mode === "repo" && !repoOk) {
        toast.error("Enter an https:// or git@ repository URL");
      }
      return;
    }
    createProject.mutate({ mode, repoUrl: repoUrl.trim() || undefined, value });
  };

  const activeModel = settings?.reasoningModel || settings?.codingModel;

  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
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
          placeholder={PLACEHOLDER[mode]}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              submit();
            }
          }}
        />

        {mode === "repo" && (
          <input
            className="composer-repo"
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            disabled={isPending}
            spellCheck={false}
            autoComplete="off"
            placeholder="https://github.com/owner/repo"
          />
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
  );
};
