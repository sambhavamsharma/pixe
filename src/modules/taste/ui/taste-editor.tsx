"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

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
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * Choosing a website's look: up to two styles, how they blend, four dials and
 * a note in the user's own words.
 *
 * The Taste Engine always took all of this (TasteInput in
 * src/lib/taste/types.ts) and `projects.updateTaste` always saved it, but no
 * screen ever called it - every site got the default style, whatever anyone
 * wanted.
 *
 * Saving changes nothing on its own: the build compares the saved taste with
 * the one its design was made from, and on the next message re-runs the design
 * and visual review - without replanning or rebuilding the pages. So the
 * dialog offers to send that message, rather than leaving the user to guess
 * that one is needed.
 */

type Sliders = { boldness: number; minimalism: number; experimentation: number; motion: number };

const DIALS: { key: keyof Sliders; label: string; low: string; high: string }[] = [
  { key: "boldness", label: "Boldness", low: "Safe", high: "Attention-grabbing" },
  { key: "minimalism", label: "Space", low: "Dense", high: "Airy" },
  { key: "experimentation", label: "Layout", low: "Conventional", high: "Unusual" },
  { key: "motion", label: "Motion", low: "Still", high: "Expressive" },
];

const NEUTRAL: Sliders = { boldness: 50, minimalism: 50, experimentation: 50, motion: 50 };

interface Props {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function TasteEditor({ projectId, open, onOpenChange }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const { data: styles } = useQuery({ ...trpc.taste.listStyles.queryOptions(), enabled: open });
  const { data: current } = useQuery({ ...trpc.projects.getTaste.queryOptions({ projectId }), enabled: open });

  const [picked, setPicked] = useState<string[]>([]);
  // Weight of the first picked style, when there are two.
  const [lead, setLead] = useState(60);
  const [sliders, setSliders] = useState<Sliders>(NEUTRAL);
  const [freeText, setFreeText] = useState("");
  const [industry, setIndustry] = useState("");
  const [audience, setAudience] = useState("");
  const [saved, setSaved] = useState(false);

  // Seed from what is saved, each time the dialog opens.
  useEffect(() => {
    if (!open || !current) return;
    const t = (current.taste ?? {}) as {
      styleKeys?: string[];
      blend?: Record<string, number>;
      sliders?: Partial<Sliders>;
      freeText?: string;
      industry?: string;
      audience?: string;
    };
    const keys = t.styleKeys ?? [];
    setPicked(keys);
    if (keys.length === 2 && t.blend) {
      const a = t.blend[keys[0]] ?? 0.5;
      const b = t.blend[keys[1]] ?? 0.5;
      setLead(Math.round((a / (a + b || 1)) * 100));
    } else {
      setLead(60);
    }
    setSliders({ ...NEUTRAL, ...t.sliders });
    setFreeText(t.freeText ?? "");
    setIndustry(t.industry ?? "");
    setAudience(t.audience ?? "");
    setSaved(false);
  }, [open, current]);

  const restyle = useMutation(
    trpc.messages.create.mutationOptions({
      onSuccess: () => {
        toast.success("Restyling - the pages and their content stay as they are.");
        queryClient.invalidateQueries(trpc.messages.getMany.queryOptions({ projectId }));
        onOpenChange(false);
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const save = useMutation(
    trpc.projects.updateTaste.mutationOptions({
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries(trpc.projects.getTaste.queryOptions({ projectId }));
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const toggle = (key: string) => {
    setSaved(false);
    setPicked((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : prev.length >= 2 ? [prev[1], key] : [...prev, key],
    );
  };

  const submit = () => {
    const blend =
      picked.length === 2 ? { [picked[0]]: lead / 100, [picked[1]]: (100 - lead) / 100 } : undefined;
    save.mutate({
      projectId,
      taste: {
        styleKeys: picked.length ? picked : undefined,
        blend,
        sliders,
        freeText: freeText.trim() || undefined,
        industry: industry.trim() || undefined,
        audience: audience.trim() || undefined,
      },
    });
  };

  const direction = (current?.direction ?? null) as { narrative?: string } | null;
  const label = (key: string) => styles?.find((s) => s.key === key)?.label ?? key;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Design style</DialogTitle>
          <DialogDescription>
            How this site should look. Changing it restyles the pages you have; it does not rebuild them.
          </DialogDescription>
        </DialogHeader>

        {direction?.narrative && (
          <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Now: </span>
            {direction.narrative}
          </p>
        )}

        <div className="space-y-2">
          <Label className="text-xs">Style - pick one, or two to blend</Label>
          <div className="grid gap-2 sm:grid-cols-2">
            {(styles ?? []).map((s) => {
              const on = picked.includes(s.key);
              return (
                <button
                  key={s.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(s.key)}
                  className={cn(
                    "rounded-md border p-2 text-left transition-colors",
                    on ? "border-foreground bg-accent" : "hover:bg-accent/50",
                  )}
                >
                  <span className="text-sm font-medium">{s.label}</span>
                  <span className="mt-0.5 line-clamp-2 block text-[11px] text-muted-foreground">{s.summary}</span>
                </button>
              );
            })}
          </div>
          {!picked.length && (
            <p className="text-[11px] text-muted-foreground">None picked: Pixe chooses from your request.</p>
          )}
        </div>

        {picked.length === 2 && (
          <div className="space-y-2">
            <div className="flex justify-between text-xs">
              <span>
                {label(picked[0])} {lead}%
              </span>
              <span>
                {label(picked[1])} {100 - lead}%
              </span>
            </div>
            <Slider
              value={[lead]}
              min={10}
              max={90}
              step={5}
              onValueChange={([v]) => {
                setSaved(false);
                setLead(v);
              }}
              aria-label="Blend between the two styles"
            />
          </div>
        )}

        <div className="space-y-3">
          {DIALS.map((d) => (
            <div key={d.key} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">{d.label}</span>
                <span className="text-muted-foreground">
                  {d.low} - {d.high}
                </span>
              </div>
              <Slider
                value={[sliders[d.key]]}
                min={0}
                max={100}
                step={5}
                onValueChange={([v]) => {
                  setSaved(false);
                  setSliders((prev) => ({ ...prev, [d.key]: v }));
                }}
                aria-label={d.label}
              />
            </div>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="taste-industry" className="text-xs">
              Industry
            </Label>
            <Input
              id="taste-industry"
              value={industry}
              maxLength={80}
              placeholder="e.g. coffee roaster"
              onChange={(e) => {
                setSaved(false);
                setIndustry(e.target.value);
              }}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="taste-audience" className="text-xs">
              Audience
            </Label>
            <Input
              id="taste-audience"
              value={audience}
              maxLength={200}
              placeholder="e.g. students and researchers"
              onChange={(e) => {
                setSaved(false);
                setAudience(e.target.value);
              }}
            />
          </div>
        </div>

        <div className="space-y-1">
          <Label htmlFor="taste-note" className="text-xs">
            Anything else
          </Label>
          <Textarea
            id="taste-note"
            value={freeText}
            maxLength={500}
            rows={2}
            placeholder="e.g. more like a quiet bookshop than a startup"
            onChange={(e) => {
              setSaved(false);
              setFreeText(e.target.value);
            }}
          />
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {saved ? (
            <>
              <p className="self-center text-xs text-muted-foreground">Saved. It applies on your next message.</p>
              <Button
                disabled={restyle.isPending}
                onClick={() =>
                  restyle.mutate({
                    projectId,
                    value:
                      "Restyle the site to the updated design style. Keep every page, its content and its structure.",
                  })
                }
              >
                {restyle.isPending ? "Starting…" : "Restyle now"}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button disabled={save.isPending} onClick={submit}>
                {save.isPending ? "Saving…" : "Save style"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
