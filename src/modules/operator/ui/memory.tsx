"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useTRPC } from "@/trpc/client";
import { Field, labeledDate, panel, selectClass, StatusBadge } from "./shared";
import type { OperatorDetail } from "./types";

const memoryKinds = { fact: "Verified fact", instruction: "Instruction or preference", decision: "Decision", inference: "Pending validation" } as const;

export function OperatorMemory({ detail }: { detail: OperatorDetail }) {
  const trpc = useTRPC();
  const cache = useQueryClient();
  const [kind, setKind] = useState<keyof typeof memoryKinds>("fact");
  const [content, setContent] = useState("");
  const [source, setSource] = useState("");
  const [expiresIn, setExpiresIn] = useState(90);
  const [sensitivity, setSensitivity] = useState<"internal" | "confidential">("internal");
  const [editing, setEditing] = useState<string>();
  const frozen = ["stopped", "underReview", "retired", "suspended"].includes(detail.status);
  const change = useMutation(trpc.operator.changeMemory.mutationOptions({
    onSuccess: async () => {
      setEditing(undefined);
      setContent("");
      setSource("");
      await cache.invalidateQueries({ queryKey: trpc.operator.pathKey() });
    },
    onError: (error) => toast.error(error.message),
  }));
  return <section className={panel}>
    <h2 className="text-lg font-semibold">Memory</h2>
    <p className="mt-1 text-sm text-muted-foreground">{frozen ? "Memory is frozen while this Operator is stopped or suspended." : "Store internal facts and preferences with a source and expiry."}</p>
    {!frozen && <form className="mt-4 space-y-3 rounded-xl border p-4" onSubmit={(event) => {
      event.preventDefault();
      change.mutate({ id: detail.id, memoryId: editing, action: editing ? "edit" : "add", content, kind,
        workId: source || undefined, expiresIn, sensitivity, internalDataOnly: true });
    }}>
      <h3 className="text-sm font-medium">{editing ? "Edit memory" : "Add a memory"}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {!editing && <Field label="Memory type"><select className={selectClass} value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
          {Object.entries(memoryKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></Field>}
        <Field label="Source work item"><select className={selectClass} value={source} onChange={(event) => setSource(event.target.value)}>
          <option value="">Owner confirmation</option>{detail.work.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></Field>
        <Field label="Sensitivity"><select className={selectClass} value={sensitivity} onChange={(event) => setSensitivity(event.target.value as typeof sensitivity)}>
          <option value="internal">Internal</option><option value="confidential">Confidential</option>
        </select></Field>
        <Field label="Expiry in days"><Input type="number" min={1} max={365} value={expiresIn} onChange={(event) => setExpiresIn(Number(event.target.value))} /></Field>
      </div>
      <Field label="Memory content"><Textarea rows={2} value={content} maxLength={1000} onChange={(event) => setContent(event.target.value)} /></Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={change.isPending || !content.trim() || (!editing && kind === "decision" && !source)}>{editing ? "Save memory" : "Add memory"}</Button>
        {editing && <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(undefined); setContent(""); setSource(""); }}>Cancel edit</Button>}
      </div>
    </form>}
    {!detail.memory.length && <p className="mt-4 text-sm text-muted-foreground">This Operator has no saved memories.</p>}
    <ul className="mt-4 space-y-2">
      {detail.memory.map((item) => {
        const expired = item.expiresAt <= new Date();
        return <li key={item.id} className="rounded-xl border p-4">
          <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{memoryKinds[item.kind as keyof typeof memoryKinds] ?? item.kind}</span><StatusBadge status={expired ? "expired" : item.status} /></div>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm">{item.content}</p>
          <p className="mt-2 break-all text-xs text-muted-foreground">{item.sensitivity} · Confidence {item.confidence}% · Expires {labeledDate(item.expiresAt, detail.spec.timezone)} · {item.provenance}</p>
          {!frozen && <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => {
              setEditing(item.id);
              setContent(item.content);
              setSource(item.provenance.startsWith("work:") ? item.provenance.slice(5) : "");
              setSensitivity(item.sensitivity === "confidential" ? "confidential" : "internal");
              setExpiresIn(Math.max(1, Math.ceil((item.expiresAt.getTime() - Date.now()) / 86_400_000)));
            }}>Edit memory</Button>
            {item.status === "pending" && !expired && <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => change.mutate({ id: detail.id, memoryId: item.id, action: "promote", internalDataOnly: true })}>Verify memory</Button>}
            <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ id: detail.id, memoryId: item.id, action: "forget", internalDataOnly: true })}>Forget memory</Button>
          </div>}
        </li>;
      })}
    </ul>
  </section>;
}
