"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ExternalLinkIcon, GithubIcon, Loader2Icon, RocketIcon } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Hint } from "@/components/ui/hint";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { GateState } from "@/lib/export-gate";
import { useTRPC } from "@/trpc/client";

/**
 * Where a finished site can go: Vercel directly (with a token), or a GitHub
 * repository of the user's own, from which Netlify, Cloudflare Pages or
 * Vercel deploy it. Every route is gated server-side like the download; this
 * menu only says what the gate will ask.
 */

export function gateSummary(gate: GateState): string {
  const counts = gate.summary
    ? `${gate.summary.passed} checks passed, ${gate.summary.failed} failed, ${gate.summary.errored} could not run.`
    : "";
  if (gate.outcome === "unverified") return "This build has never been verified.";
  if (gate.stale) return `The project changed after it was last verified. ${counts}`;
  if (gate.requires === "warnings") return `It passed every required check, with warnings. ${counts}`;
  return `It has known blocking problems or checks that could not run. ${counts}`;
}

const acceptLabel = (gate: GateState | null, verb: string) =>
  !gate ? "Checking…" : gate.requires === "none" ? verb : gate.requires === "warnings" ? `Accept warnings and ${verb.toLowerCase()}` : `${verb} with known problems`;

interface Props {
  projectId: string;
  /** Nothing built yet, or the checks are still running. */
  disabled: boolean;
  disabledReason?: string;
}

export function PublishMenu({ projectId, disabled, disabledReason }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<"vercel" | "github" | null>(null);
  const [repoName, setRepoName] = useState("");
  const [isPrivate, setIsPrivate] = useState(true);

  const { data: status } = useQuery({ ...trpc.publish.status.queryOptions({ projectId }), retry: false });
  const { data: quality } = useQuery({ ...trpc.quality.latest.queryOptions({ projectId }), enabled: target !== null });
  const gate = quality?.gate ?? null;

  const deploy = useMutation(
    trpc.projects.deploy.mutationOptions({
      onSuccess: (result) => {
        toast.success("Deployed", {
          description: "Vercel is building it now.",
          action: { label: "Open", onClick: () => window.open(result.url, "_blank") },
          duration: 10_000,
        });
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  const github = useMutation(
    trpc.publish.github.mutationOptions({
      onSuccess: (result) => {
        queryClient.invalidateQueries(trpc.publish.status.queryOptions({ projectId }));
        toast.success(result.created ? "Repository created" : "Repository updated", {
          description: `${result.fullName} - deploy it on Netlify or Cloudflare from the Publish menu.`,
          action: { label: "Open", onClick: () => window.open(result.url, "_blank") },
          duration: 12_000,
        });
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  const busy = deploy.isPending || github.isPending;

  return (
    <>
      <DropdownMenu>
        <Hint text={disabled && disabledReason ? disabledReason : "Publish"} side="bottom" align="start">
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" disabled={disabled || busy} aria-label="Publish">
              {busy ? <Loader2Icon className="animate-spin" /> : <RocketIcon />}
            </Button>
          </DropdownMenuTrigger>
        </Hint>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Publish this site</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => setTarget("vercel")} disabled={!status?.hasVercelToken}>
            <RocketIcon className="size-4" /> Deploy to Vercel
            {!status?.hasVercelToken && <span className="ml-auto text-[10px] text-muted-foreground">needs token</span>}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setRepoName(status?.suggestedRepoName ?? "");
              setTarget("github");
            }}
            disabled={!status?.hasGithubToken}
          >
            <GithubIcon className="size-4" /> {status?.repoUrl ? "Update GitHub repo" : "Push to GitHub"}
            {!status?.hasGithubToken && <span className="ml-auto text-[10px] text-muted-foreground">needs token</span>}
          </DropdownMenuItem>
          {status?.links && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">Deploy from the GitHub repo</DropdownMenuLabel>
              <DropdownMenuItem asChild>
                <a href={status.links.netlify} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon className="size-4" /> Netlify
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={status.links.cloudflare} target="_blank" rel="noreferrer" title="Best for sites without server routes">
                  <ExternalLinkIcon className="size-4" /> Cloudflare Pages
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={status.links.vercel} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon className="size-4" /> Vercel (import)
                </a>
              </DropdownMenuItem>
            </>
          )}
          {(!status?.hasGithubToken || !status?.hasVercelToken) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href="/settings">Add tokens in Settings</Link>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={target === "vercel"} onOpenChange={(open) => !open && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Deploy this site?</AlertDialogTitle>
            <AlertDialogDescription>
              This uploads the code to your own Vercel account and publishes it at a public URL that anyone with the
              link can open. You can delete it again from your Vercel dashboard.
              {gate && gate.requires !== "none" ? ` ${gateSummary(gate)}` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={!gate} onClick={() => deploy.mutate({ projectId, acknowledge: gate?.requires ?? "none" })}>
              {acceptLabel(gate, "Deploy")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={target === "github"} onOpenChange={(open) => !open && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{status?.repoUrl ? "Update the GitHub repository" : "Push to a new GitHub repository"}</AlertDialogTitle>
            <AlertDialogDescription>
              Creates the repository on your GitHub account if it does not exist, and commits the site&apos;s code to it.
              Netlify, Cloudflare Pages and Vercel can then deploy it from there.
              {gate && gate.requires !== "none" ? ` ${gateSummary(gate)}` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3">
            <Input value={repoName} onChange={(e) => setRepoName(e.target.value)} aria-label="Repository name" placeholder="repository-name" />
            <label className="flex items-center justify-between text-sm">
              Private repository
              <Switch checked={isPrivate} onCheckedChange={setIsPrivate} aria-label="Private repository" />
            </label>
            {!isPrivate && <p className="text-xs text-muted-foreground">A public repository can be read by anyone.</p>}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!gate || !repoName.trim()}
              onClick={() => github.mutate({ projectId, repoName: repoName.trim(), private: isPrivate, acknowledge: gate?.requires ?? "none" })}
            >
              {acceptLabel(gate, "Push")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
