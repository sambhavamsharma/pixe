"use client";

import { useState } from "react";
import { CheckCircle2Icon, CopyIcon, GitBranchIcon, XCircleIcon } from "lucide-react";

import { Fragment } from "@/generated/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Hint } from "@/components/ui/hint";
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

export function ChangeView({ data }: Props) {
  const [copied, setCopied] = useState(false);
  const [showChecks, setShowChecks] = useState(false);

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
    </div>
  );
}
