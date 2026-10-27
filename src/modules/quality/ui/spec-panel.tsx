"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2Icon, CircleIcon, Loader2Icon, MinusCircleIcon, XCircleIcon } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useTRPC } from "@/trpc/client";

/**
 * The app spec: what this application stores, who may see what, what it needs
 * to run, and what "working" means - with each acceptance criterion's latest
 * result from the automated tests.
 *
 * Editable as JSON, validated on the server; the next build regenerates the
 * data layer from it.
 */

/** Acceptance criterion id ("customers-update") -> the checks that test it ("acceptance:customers:update"). */
const checkIdsFor = (id: string): string[] => {
  const m = /^(.*)-(create|persist|update|delete|search|validation|isolation)$/.exec(id);
  if (m) return [`acceptance:${m[1]}:${m[2]}`];
  if (id === "auth-protected") return ["acceptance:auth:protected"];
  return [];
};

function ResultIcon({ status }: { status?: string }) {
  if (status === "passed") return <CheckCircle2Icon className="size-4 text-emerald-600 dark:text-emerald-400" aria-label="Passed" />;
  if (status === "failed") return <XCircleIcon className="size-4 text-destructive" aria-label="Failed" />;
  if (status === "skipped" || status === "error") return <MinusCircleIcon className="size-4 text-muted-foreground" aria-label="Not checked" />;
  return <CircleIcon className="size-4 text-muted-foreground" aria-label="Not yet tested" />;
}

export function SpecPanel({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery(trpc.quality.spec.queryOptions({ projectId }));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const save = useMutation(
    trpc.quality.updateSpec.mutationOptions({
      onSuccess: () => {
        toast.success("Spec saved", { description: "The next message regenerates the data layer from it." });
        setEditing(false);
        setError(null);
        void queryClient.invalidateQueries(trpc.quality.spec.queryOptions({ projectId }));
      },
      onError: (e) => setError(e.message),
    }),
  );

  if (isLoading) {
    return (
      <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" /> Loading…
      </p>
    );
  }
  const spec = data?.spec;
  if (!spec) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        This project is a site of pages, so it has no data model. Ask for an app that stores records - &ldquo;a customer manager&rdquo;,
        &ldquo;track our inventory&rdquo; - and Pixe generates a database, API and pages for it, described here.
      </p>
    );
  }

  return (
    <div className="h-full space-y-6 overflow-y-auto p-4 text-sm">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold">{spec.name}</h3>
          {spec.purpose && <p className="mt-1 text-muted-foreground">{spec.purpose}</p>}
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setDraft(JSON.stringify(spec, null, 2));
            setEditing((e) => !e);
            setError(null);
          }}
        >
          {editing ? "Cancel" : "Edit spec"}
        </Button>
      </div>

      {editing && (
        <div className="space-y-2">
          <label htmlFor="spec-json" className="text-xs text-muted-foreground">
            The spec as JSON. It is validated before it is saved.
          </label>
          <Textarea id="spec-json" value={draft} onChange={(e) => setDraft(e.target.value)} rows={18} className="font-mono text-xs" />
          {error && (
            <pre role="alert" className="whitespace-pre-wrap rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </pre>
          )}
          <Button
            size="sm"
            disabled={save.isPending}
            onClick={() => {
              try {
                save.mutate({ projectId, spec: JSON.parse(draft) });
              } catch (e) {
                setError(`Not valid JSON: ${(e as Error).message}`);
              }
            }}
          >
            {save.isPending && <Loader2Icon className="animate-spin" />} Save spec
          </Button>
        </div>
      )}

      <section aria-label="Data">
        <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Data</h4>
        <div className="space-y-3">
          {spec.entities.map((e) => (
            <div key={e.name} className="rounded-lg border">
              <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
                <span className="font-medium">{e.pluralLabel}</span>
                <span className="font-mono text-xs text-muted-foreground">/{e.plural}</span>
                {e.ownedByUser && <Badge variant="outline">each user sees only their own</Badge>}
                <span className="ml-auto text-xs text-muted-foreground">{e.operations.join(", ")}</span>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Field</th>
                    <th className="px-3 py-1.5 font-medium">Type</th>
                    <th className="px-3 py-1.5 font-medium">Rules</th>
                  </tr>
                </thead>
                <tbody>
                  {e.fields.map((f) => (
                    <tr key={f.name} className="border-t">
                      <td className="px-3 py-1.5">{f.label}</td>
                      <td className="px-3 py-1.5 font-mono">{f.type}{f.type === "enum" ? `: ${f.options?.join(" | ")}` : ""}</td>
                      <td className="px-3 py-1.5 text-muted-foreground">
                        {[f.required && "required", f.unique && "unique", f.max && `max ${f.max}`, f.min !== undefined && `min ${f.min}`, f.searchable && "searchable"]
                          .filter(Boolean)
                          .join(", ") || "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="Access">
        <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Access</h4>
        <p>
          {spec.auth.required
            ? "Sign-in with email and password, stored in the app's own database (no external account needed). Roles: " + spec.roles.join(", ") + "."
            : "No sign-in: anyone who can open the app can use it."}
        </p>
      </section>

      {spec.integrations.length > 0 && (
        <section aria-label="Integrations">
          <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Integrations</h4>
          <ul className="space-y-1">
            {spec.integrations.map((i) => (
              <li key={i.name}>
                <span className="font-medium">{i.label}</span>{" "}
                <span className="text-muted-foreground">
                  - server-side only, via {i.baseUrlEnv}
                  {i.apiKeyEnv ? ` and ${i.apiKeyEnv}` : ""}: {i.operations.map((o) => `${o.method} ${o.path}`).join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Configuration">
        <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Configuration needed to run it</h4>
        <ul className="space-y-1">
          {spec.env.map((v) => (
            <li key={v.name} className="flex flex-wrap items-baseline gap-2">
              <code className="text-xs">{v.name}</code>
              {v.required && <Badge variant="outline" className="h-5 px-1.5 text-[10px]">required</Badge>}
              {v.secret && <Badge variant="outline" className="h-5 px-1.5 text-[10px]">secret</Badge>}
              <span className="text-xs text-muted-foreground">{v.description}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted-foreground">These are listed in .env.example in the download. Real values are never included.</p>
      </section>

      <section aria-label="Acceptance criteria">
        <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Acceptance criteria</h4>
        <ul className="space-y-1.5">
          {spec.acceptance.map((a) => {
            const result = checkIdsFor(a.id).map((id) => data?.results[id]).find(Boolean);
            return (
              <li key={a.id} className="flex items-start gap-2">
                <ResultIcon status={result?.status} />
                <span>
                  {a.description}
                  {result && result.status !== "passed" && <span className="block text-xs text-muted-foreground">{result.message}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
