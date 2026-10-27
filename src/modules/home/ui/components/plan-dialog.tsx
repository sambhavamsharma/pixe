"use client";

import { useEffect, useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { FIELD_TYPES, RESERVED_FIELDS, type AppSpec, type FieldType } from "@/lib/app-spec/schema";

/**
 * "Here's what I'll build" - shown before a website request that reads as an
 * app is started. The records, their fields and sign-in were guessed from the
 * words by rule (src/lib/app-spec/derive.ts); a wrong guess used to cost a
 * whole build to discover. Here it costs a click: remove a field, add one,
 * turn sign-in off, or say it is just a website after all. The server derives
 * everything else (tests, env) again from what is confirmed.
 */

const TYPE_LABEL: Record<FieldType, string> = {
  string: "Short text",
  text: "Long text",
  email: "Email",
  url: "Link",
  phone: "Phone",
  int: "Whole number",
  float: "Number",
  boolean: "Yes / no",
  date: "Date",
  enum: "Choice",
};

/** "Due date" -> "dueDate", as the spec's field names must be. */
function camelName(label: string): string {
  const words = label.replace(/[^A-Za-z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const name = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join("");
  return /^[a-z]/.test(name) ? name.slice(0, 40) : `field${name}`.slice(0, 40);
}

interface Props {
  spec: AppSpec | null;
  onConfirm: (spec: AppSpec) => void;
  onStatic: () => void;
  onCancel: () => void;
}

export function PlanDialog({ spec, onConfirm, onStatic, onCancel }: Props) {
  const [draft, setDraft] = useState<AppSpec | null>(spec);
  const [adding, setAdding] = useState<Record<string, { label: string; type: FieldType }>>({});

  useEffect(() => {
    setDraft(spec);
    setAdding({});
  }, [spec]);

  if (!draft) return null;

  const updateEntity = (index: number, fields: AppSpec["entities"][number]["fields"]) =>
    setDraft({ ...draft, entities: draft.entities.map((e, i) => (i === index ? { ...e, fields } : e)) });

  const addField = (index: number) => {
    const entity = draft.entities[index];
    const pending = adding[entity.name];
    if (!pending?.label.trim()) return;
    const name = camelName(pending.label);
    if (RESERVED_FIELDS.has(name) || entity.fields.some((f) => f.name === name)) return;
    updateEntity(index, [
      ...entity.fields,
      {
        name,
        label: pending.label.trim().slice(0, 60),
        type: pending.type,
        required: false,
        unique: false,
        searchable: pending.type === "string" || pending.type === "email",
        ...(pending.type === "enum" ? { options: ["Option A", "Option B"] } : {}),
      },
    ]);
    setAdding({ ...adding, [entity.name]: { label: "", type: "string" } });
  };

  const empty = draft.entities.some((e) => e.fields.length === 0);

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Here&apos;s what I&apos;ll build</DialogTitle>
          <DialogDescription>
            An app that stores records, with a real database, forms and pages for each. Check it before the build
            starts - changing it now is free, changing it after costs a rebuild.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {draft.entities.map((entity, index) => {
            const pending = adding[entity.name] ?? { label: "", type: "string" as FieldType };
            return (
              <section key={entity.name} className="rounded-lg border p-3">
                <h3 className="text-sm font-medium">{entity.pluralLabel}</h3>
                <p className="mb-2 text-xs text-muted-foreground">
                  Add, view, edit, delete and search {entity.pluralLabel.toLowerCase()}.
                </p>
                <ul className="flex flex-wrap gap-1.5">
                  {entity.fields.map((field) => (
                    <li key={field.name} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs">
                      <span>{field.label}</span>
                      <span className="text-muted-foreground">· {TYPE_LABEL[field.type]}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${field.label}`}
                        className="ml-0.5 text-muted-foreground hover:text-foreground"
                        onClick={() => updateEntity(index, entity.fields.filter((f) => f.name !== field.name))}
                      >
                        <XIcon className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="mt-2 flex items-center gap-1.5">
                  <Input
                    value={pending.label}
                    placeholder="Add a field, e.g. Due date"
                    aria-label={`New field for ${entity.pluralLabel}`}
                    className="h-7 text-xs"
                    onChange={(e) => setAdding({ ...adding, [entity.name]: { ...pending, label: e.target.value } })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addField(index);
                      }
                    }}
                  />
                  <select
                    aria-label="Field type"
                    className="h-7 rounded-md border bg-background px-1.5 text-xs"
                    value={pending.type}
                    onChange={(e) => setAdding({ ...adding, [entity.name]: { ...pending, type: e.target.value as FieldType } })}
                  >
                    {FIELD_TYPES.filter((t) => t !== "enum").map((t) => (
                      <option key={t} value={t}>
                        {TYPE_LABEL[t]}
                      </option>
                    ))}
                  </select>
                  <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => addField(index)} aria-label="Add field">
                    <PlusIcon className="size-3.5" />
                  </Button>
                </div>
              </section>
            );
          })}

          <label className="flex items-center justify-between rounded-lg border p-3 text-sm">
            <span>
              Sign-in
              <span className="block text-xs text-muted-foreground">
                {draft.auth.required ? "Each person signs in and sees only their own records." : "No accounts; everyone shares the same records."}
              </span>
            </span>
            <Switch
              checked={draft.auth.required}
              onCheckedChange={(on) =>
                setDraft({ ...draft, auth: { required: on, strategy: on ? "local-credentials" : "none" } })
              }
              aria-label="Require sign-in"
            />
          </label>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" variant="ghost" onClick={onStatic}>
            Just a website, no database
          </Button>
          <Button type="button" disabled={empty} onClick={() => onConfirm(draft)}>
            {empty ? "Each list needs a field" : "Build this"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
