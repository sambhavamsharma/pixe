"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2Icon, CopyIcon, ExternalLinkIcon, GitBranchIcon, GitPullRequestIcon, XCircleIcon } from "lucide-react";
import { toast } from "sonner";

import { Fragment } from "@/generated/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Hint } from "@/components/ui/hint";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useTRPC } from "@/trpc/client";
import { cn } from "@/lib/utils";

interface Props {
  data: Fragment;
}

/** Colour a unified diff line by its leading marker. */
const lineClass = (line: string) => {
  if (line.startsWith("+++") || line.startsWith("---")) {
    return "text-muted-foreground";
  }
  if (line.startsWith("@@")) return "text-sky-500 dark:text-sky-400";
  if (line.startsWith("+")) {
    return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (line.startsWith("-")) {
    return "bg-rose-500/10 text-rose-700 dark:text-rose-300";
  }
  if (line.startsWith("diff --git")) {
    return "text-foreground font-medium mt-4 block";
  }
  return "text-muted-foreground";
};

/** A pull request description from what the change itself recorded. */
function defaultBody(data: Fragment): string {
  const files = Object.keys((data.files ?? {}) as Record<string, string>);
  const checks =
    data.checksPassed === true
      ? "The repository's own checks passed."
      : data.checksPassed === false
        ? "**The repository's own checks did not pass** - see the check output before merging."
        : "The repository's checks were not run.";
  const fileList = files.slice(0, 40).map((f) => "- `" + f + "`");
  return [
    data.title,
    "",
    checks,
    "",
    ...(files.length ? [`Files changed (${files.length}):`, ...fileList, ""] : []),
    "_Opened from Pixe._",
  ].join("\n");
}

export function ChangeView({ data }: Props) {
  const [copied, setCopied] = useState(false);
  const [showChecks, setShowChecks] = useState(false);
  const [prOpen, setPrOpen] = useState(false);
  const [prTitle, setPrTitle] = useState(data.title);
  const [prBody, setPrBody] = useState(() => defaultBody(data));
  // A change whose checks failed goes up as a draft unless the user says otherwise.
  const [prDraft, setPrDraft] = useState(data.checksPassed !== true);
  const [prUrl, setPrUrl] = useState<string | null>(data.pullRequestUrl);

  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const openPr = useMutation(
    trpc.projects.openPullRequest.mutationOptions({
      onSuccess: (result) => {
        setPrUrl(result.url);
        setPrOpen(false);
        toast.success(result.existing ? "That branch already had an open pull request." : "Pull request opened.", {
          action: { label: "Open", onClick: () => window.open(result.url, "_blank") },
        });
        void queryClient.invalidateQueries();
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const diff = data.diff ?? "";
  const lines = diff ? diff.split("\n") : [];

  const handleCopy = () => {
    if (!diff) return;
    navigator.clipboard.writeText(diff);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="flex flex-col w-full h-full min-h-0">
      <div className="p-2 border-b bg-sidebar flex items-center gap-x-2 shrink-0">
        {data.branch && (
          <Badge variant="secondary" className="gap-1 font-mono text-[11px]">
            <GitBranchIcon className="size-3" />
            {data.branch}
          </Badge>
        )}

        {data.checksPassed === true && (
          <Badge variant="outline" className="gap-1 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2Icon className="size-3" />
            Checks passed
          </Badge>
        )}
        {data.checksPassed === false && (
          <Badge variant="outline" className="gap-1 text-rose-600 dark:text-rose-400">
            <XCircleIcon className="size-3" />
            Checks failed
          </Badge>
        )}

        <div className="ml-auto flex items-center gap-x-2">
          {prUrl ? (
            <Button size="sm" variant="outline" asChild>
              <a href={prUrl} target="_blank" rel="noreferrer">
                <GitPullRequestIcon className="size-4" /> Pull request <ExternalLinkIcon className="size-3" />
              </a>
            </Button>
          ) : data.pushedBranch ? (
            <Button size="sm" onClick={() => setPrOpen(true)}>
              <GitPullRequestIcon className="size-4" /> Open pull request
            </Button>
          ) : null}
          {data.checksOutput && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowChecks((v) => !v)}
            >
              {showChecks ? "Hide output" : "Check output"}
            </Button>
          )}
          <Hint text="Copy diff" side="bottom">
            <Button
              size="sm"
              variant="outline"
              onClick={handleCopy}
              disabled={!diff || copied}
            >
              <CopyIcon className="size-4" />
              {copied ? "Copied" : "Copy patch"}
            </Button>
          </Hint>
        </div>
      </div>

      {showChecks && data.checksOutput && (
        <pre className="max-h-64 overflow-auto border-b bg-muted/40 p-3 text-xs font-mono whitespace-pre-wrap shrink-0">
          {data.checksOutput}
        </pre>
      )}

      <div className="flex-1 min-h-0 overflow-auto bg-background">
        {diff ? (
          <pre className="text-xs font-mono leading-relaxed p-3">
            {lines.map((line, i) => (
              <span key={i} className={cn("block px-1", lineClass(line))}>
                {line || " "}
              </span>
            ))}
          </pre>
        ) : (
          <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
            No changes were produced.
          </div>
        )}
      </div>

      <Dialog open={prOpen} onOpenChange={setPrOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Open a pull request</DialogTitle>
            <DialogDescription>
              From <code>{data.pushedBranch}</code>. GitHub will notify the repository&apos;s watchers, and its CI may run.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="pr-title" className="text-xs">Title</Label>
              <Input id="pr-title" value={prTitle} maxLength={250} onChange={(e) => setPrTitle(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pr-body" className="text-xs">Description</Label>
              <Textarea id="pr-body" value={prBody} rows={8} className="font-mono text-xs" onChange={(e) => setPrBody(e.target.value)} />
            </div>
            <label className="flex items-center justify-between gap-3 text-xs">
              <span>
                Open as a draft
                {data.checksPassed !== true && (
                  <span className="block text-muted-foreground">Suggested: the checks did not pass.</span>
                )}
              </span>
              <Switch checked={prDraft} onCheckedChange={setPrDraft} aria-label="Open as a draft" />
            </label>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPrOpen(false)}>Cancel</Button>
            <Button
              disabled={openPr.isPending || !prTitle.trim()}
              onClick={() => openPr.mutate({ fragmentId: data.id, title: prTitle, body: prBody, draft: prDraft })}
            >
              {openPr.isPending ? "Opening…" : prDraft ? "Open draft" : "Open pull request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
