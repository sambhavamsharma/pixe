"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useTRPC } from "@/trpc/client";

const SCOPE_LABEL: Record<string, string> = { global: "Every run", model: "Model", repo: "Repository", project: "Project" };

/**
 * Lessons the agents are given at the start of every run (src/lib/lessons.ts).
 * Pixe adds some itself from what a run's trace showed; the user can add their
 * own, switch any off, or delete them. Nothing a model writes ends up here.
 */
export function LessonsCard() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const lessons = useQuery(trpc.harness.lessons.queryOptions());
  const refresh = () => queryClient.invalidateQueries(trpc.harness.lessons.queryOptions());
  const [text, setText] = useState("");

  const add = useMutation(
    trpc.harness.addLesson.mutationOptions({
      onSuccess: () => {
        setText("");
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const setActive = useMutation(trpc.harness.setLessonActive.mutationOptions({ onSuccess: refresh, onError: (e) => toast.error(e.message) }));
  const remove = useMutation(trpc.harness.removeLesson.mutationOptions({ onSuccess: refresh, onError: (e) => toast.error(e.message) }));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Lessons</CardTitle>
        <CardDescription>
          Given to the agents at the start of every build. Pixe adds a lesson when a run&apos;s trace shows the same problem - a model
          stuck repeating a call, malformed tool calls, running out of context. Only Pixe and you can add one: nothing a model or a
          repository says is ever saved here.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-y-3">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim().length >= 5) add.mutate({ text: text.trim(), scope: "global", scopeKey: "" });
          }}
        >
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Use pnpm, never npm, in my repositories" maxLength={400} />
          <Button type="submit" variant="outline" disabled={add.isPending || text.trim().length < 5}>
            Add
          </Button>
        </form>
        {lessons.data?.length === 0 && <p className="text-sm text-muted-foreground">No lessons yet.</p>}
        <ul className="flex flex-col gap-2">
          {lessons.data?.map((l) => (
            <li key={l.id} className="flex items-start gap-3 rounded-md border p-2 text-sm">
              <Switch
                checked={l.active}
                onCheckedChange={(active) => setActive.mutate({ id: l.id, active })}
                aria-label={l.active ? "Switch this lesson off" : "Switch this lesson on"}
              />
              <div className="min-w-0 flex-1">
                <p className={l.active ? "" : "text-muted-foreground line-through"}>{l.text}</p>
                <p className="text-xs text-muted-foreground">
                  {SCOPE_LABEL[l.scope] ?? l.scope}
                  {l.scopeKey ? `: ${l.scopeKey}` : ""} · {l.source === "user" ? "added by you" : `seen in ${l.hits} run${l.hits === 1 ? "" : "s"}`}
                  {l.evidence ? ` · ${l.evidence}` : ""}
                </p>
              </div>
              <Button size="icon" variant="ghost" aria-label="Delete this lesson" onClick={() => remove.mutate({ id: l.id })}>
                <Trash2Icon className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
