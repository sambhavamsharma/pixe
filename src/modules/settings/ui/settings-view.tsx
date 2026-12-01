"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  Loader2Icon,
  PlugZapIcon,
  PlusIcon,
  TriangleAlertIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { LessonsCard } from "@/modules/harness/ui/lessons-card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useTRPC } from "@/trpc/client";
import { PROVIDER_INFO, PROVIDERS, type ProviderId } from "@/lib/providers";

interface FormState {
  provider: ProviderId;
  baseUrl: string;
  /** One row per key. Empty rows are ignored on save. */
  apiKeys: string[];
  reasoningModel: string;
  codingModel: string;
  utilityModel: string;
  /** Overrides which model the Visual Critique Loop uses. Blank = auto-detect. */
  visionModel: string;
  /** Blank means "leave whatever is stored alone". */
  githubToken: string;
  vercelToken: string;
  /** Never send project data to a cloud provider or online service. */
  localOnly: boolean;
}

const EMPTY: FormState = {
  provider: "ollama",
  baseUrl: "",
  apiKeys: [""],
  reasoningModel: "",
  codingModel: "",
  utilityModel: "",
  visionModel: "",
  githubToken: "",
  vercelToken: "",
  localOnly: false,
};

/**
 * Model settings, as a full page.
 *
 * Used to be a dialog hung off the gear icon; it grew past what a floating
 * panel should hold - provider, a key pool, a GitHub token, three model slots
 * and a connection test, all in one scrolling box. A page gives each section
 * room instead of stacking them into one long scroll behind a small window.
 */
export const SettingsView = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [sameModel, setSameModel] = useState(true);

  const { data: settings, isLoading } = useQuery(trpc.settings.get.queryOptions());

  // Seed the form once settings load.
  useEffect(() => {
    if (settings) {
      setForm({
        provider: settings.provider as ProviderId,
        baseUrl: settings.baseUrl,
        // Saved keys are never sent back to the browser, so the rows start
        // empty and the saved ones are listed above them instead.
        apiKeys: [""],
        reasoningModel: settings.reasoningModel,
        codingModel: settings.codingModel,
        utilityModel: settings.utilityModel,
        visionModel: settings.visionModel,
        // Not sent back either, for the same reason as the keys.
        githubToken: "",
        vercelToken: "",
        localOnly: settings.localOnly,
      });
      setSameModel(
        settings.reasoningModel === settings.codingModel &&
          settings.codingModel === settings.utilityModel
      );
    }
  }, [settings]);

  const update = useMutation(
    trpc.settings.update.mutationOptions({
      onSuccess: (result) => {
        queryClient.invalidateQueries(trpc.settings.get.queryOptions());
        queryClient.invalidateQueries(trpc.settings.keyHealth.queryOptions({ force: false }));
        // The key is checked as it is saved, so a bad one is said here, not by a failed build.
        const health = result.keyHealth;
        if (health && (health.status === "rejected" || health.status === "no-key" || health.status === "unreachable")) {
          toast.warning("Saved, but the key does not work", { description: health.message, duration: 10_000 });
        } else if (health?.status === "ok" && health.rejectedKeys.length) {
          toast.warning("Saved - some keys were rejected", { description: health.message, duration: 10_000 });
        } else {
          toast.success("Settings saved", health?.status === "ok" ? { description: health.message } : undefined);
        }
      },
      onError: (error) => toast.error(error.message),
    })
  );

  const info = PROVIDER_INFO[form.provider];
  /**
   * Checks what is on screen rather than what is stored, so a setting can be
   * validated before it is committed.
   */
  const test = useMutation(trpc.settings.test.mutationOptions({}));

  const enteredKeys = form.apiKeys.map((k) => k.trim()).filter(Boolean);
  const maxKeys = settings?.maxKeys ?? 7;

  const setKeyAt = (index: number, value: string) =>
    set({ apiKeys: form.apiKeys.map((k, i) => (i === index ? value : k)) });

  const addKeyRow = () =>
    set({ apiKeys: [...form.apiKeys, ""].slice(0, maxKeys) });

  const removeKeyRow = (index: number) => {
    const next = form.apiKeys.filter((_, i) => i !== index);
    set({ apiKeys: next.length ? next : [""] });
  };

  const set = (patch: Partial<FormState>) => {
    // Any edit invalidates the previous result.
    test.reset();
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const currentInput = () => ({
    provider: form.provider,
    baseUrl: form.baseUrl,
    // Undefined keeps whatever is stored; a non-empty list replaces it.
    apiKey: enteredKeys.length > 0 ? enteredKeys.join("\n") : undefined,
    reasoningModel: form.reasoningModel,
    codingModel: form.codingModel,
    utilityModel: form.utilityModel,
    visionModel: form.visionModel,
    // Same contract as the keys: the form never holds the stored token, so
    // sending nothing keeps it and sending "" is how you clear it.
    githubToken: form.githubToken.trim() ? form.githubToken.trim() : undefined,
    vercelToken: form.vercelToken.trim() ? form.vercelToken.trim() : undefined,
    localOnly: form.localOnly,
  });

  const onSave = () => update.mutate(currentInput());

  /*
   * What the saved models can actually do, asked of the provider. On demand
   * rather than on load: against a cloud provider it is a network request.
   */
  const capabilities = useQuery({ ...trpc.settings.capabilities.queryOptions(), enabled: false });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-24 text-muted-foreground">
        <Loader2Icon className="size-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Provider */}
      <Card>
        <CardHeader>
          <CardTitle>Provider</CardTitle>
          <CardDescription>
            Choose which AI provider builds your sites. Settings apply to your
            next generation.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-y-5">
          <div className="flex flex-col gap-y-2">
            <Label htmlFor="provider">Provider</Label>
            <Select
              value={form.provider}
              onValueChange={(value) => {
                const next = value as ProviderId;
                /*
                 * Fill in that provider's endpoint rather than leaving the
                 * previous one in place. Carrying it over meant picking
                 * Ollama and keeping a cloud URL, which then failed against
                 * a model id belonging to the other provider.
                 *
                 * It stays editable - self-hosted and proxied setups need
                 * their own address - the default is just a sane start.
                 */
                set({
                  provider: next,
                  baseUrl: PROVIDER_INFO[next].defaultBaseUrl,
                });
              }}
            >
              <SelectTrigger id="provider" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROVIDERS.map((id) => (
                  <SelectItem key={id} value={id}>
                    <span className="flex items-center gap-2">
                      {PROVIDER_INFO[id].label}
                      <Badge
                        variant={PROVIDER_INFO[id].local ? "secondary" : "outline"}
                        className="text-[10px] px-1.5 py-0"
                      >
                        {PROVIDER_INFO[id].local ? "Local" : "Cloud"}
                      </Badge>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{info.description}</p>
          </div>

          <div className="flex flex-col gap-y-2">
            <Label htmlFor="baseUrl">Endpoint</Label>
            <Input
              id="baseUrl"
              value={form.baseUrl}
              onChange={(e) => set({ baseUrl: e.target.value })}
              placeholder={info.defaultBaseUrl}
            />
          </div>
        </CardContent>
      </Card>

      {/* Privacy */}
      <Card>
        <CardHeader>
          <CardTitle>Local-only mode</CardTitle>
          <CardDescription>
            Keep everything on this machine. Runs use only a local model provider (Ollama or Foundry Local), and the
            optional online services - component search and photo search - are skipped. Pixe never switches provider for
            you: with a cloud provider selected, a run is refused with an explanation instead.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-y-3">
          <div className="flex items-center gap-3">
            <Switch
              id="localOnly"
              checked={form.localOnly}
              onCheckedChange={(checked) => set({ localOnly: checked })}
            />
            <Label htmlFor="localOnly">Local-only mode</Label>
          </div>
          {form.localOnly && !info.local && (
            <p role="alert" className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
              <TriangleAlertIcon className="mt-0.5 size-4 flex-none" />
              {info.label} runs in the cloud. With local-only mode on, runs will be refused until you choose a local
              provider.
            </p>
          )}
          {!form.localOnly && !info.local && (
            <p className="text-xs text-muted-foreground">
              With {info.label} selected, prompts and project files are sent to {info.label} to generate code.
            </p>
          )}
        </CardContent>
      </Card>

      {/* API key (only when the provider needs one) */}
      {info.needsApiKey && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              API keys
              {settings?.hasApiKey && (
                <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                  <CheckIcon className="size-3" />
                  {settings.keyPool.total} saved
                  {settings.keyPool.resting.length > 0 &&
                    ` · ${settings.keyPool.resting.length} resting`}
                </span>
              )}
            </CardTitle>
            <CardDescription>
              Keys are tried in order. If one is rate-limited or runs out of
              credit, Pixe rests it and retries the request on the next.
              Stored locally and never sent back to the browser.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-y-3">
            {/* What is already stored. The values themselves never come back
                to the browser, so only their labels and state can be shown -
                enough to tell which one is currently rested. */}
            {settings?.hasApiKey && settings.keyPool.resting.length > 0 && (
              <ul className="flex flex-col gap-1">
                {settings.keyPool.resting.map((r) => (
                  <li
                    key={r.label}
                    className="flex items-center gap-2 text-xs text-muted-foreground"
                  >
                    <span className="font-mono">{r.label}</span>
                    <span className="text-amber-500">
                      resting {r.secondsLeft}s
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex flex-col gap-2">
              {form.apiKeys.map((key, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    id={i === 0 ? "apiKey" : undefined}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={key}
                    onChange={(e) => setKeyAt(i, e.target.value)}
                    className="font-mono"
                    placeholder={
                      i === 0 && settings?.hasApiKey
                        ? "Leave blank to keep the saved keys"
                        : `Key ${i + 1}`
                    }
                  />
                  {form.apiKeys.length > 1 && (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove key ${i + 1}`}
                      onClick={() => removeKeyRow(i)}
                    >
                      <XIcon className="size-4" />
                    </Button>
                  )}
                </div>
              ))}
            </div>

            <div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={addKeyRow}
                disabled={form.apiKeys.length >= maxKeys}
              >
                <PlusIcon className="size-4" />
                Add another key
              </Button>
              {form.apiKeys.length >= maxKeys && (
                <span className="ml-2 text-xs text-muted-foreground">
                  {maxKeys} is the maximum.
                </span>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Models */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            Models
            <span className="text-xs font-normal text-muted-foreground">
              blank = provider default
            </span>
          </CardTitle>
          <CardDescription>{info.hint}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-y-3">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              checked={sameModel}
              onCheckedChange={(checked) => {
                const unify = checked === true;
                setSameModel(unify);
                if (unify) {
                  const shared =
                    form.codingModel || form.reasoningModel || form.utilityModel;
                  set({
                    codingModel: shared,
                    reasoningModel: shared,
                    utilityModel: shared,
                  });
                }
              }}
            />
            Use the same model for all tasks
          </label>

          {sameModel ? (
            <div className="flex flex-col gap-y-2">
              <Label
                htmlFor="sharedModel"
                className="text-xs font-normal text-muted-foreground"
              >
                Model — used for coding, reasoning, and utility
              </Label>
              <Input
                id="sharedModel"
                value={form.codingModel}
                onChange={(e) =>
                  set({
                    codingModel: e.target.value,
                    reasoningModel: e.target.value,
                    utilityModel: e.target.value,
                  })
                }
                placeholder={info.defaults.coding}
              />
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-y-2">
                <Label
                  htmlFor="codingModel"
                  className="text-xs font-normal text-muted-foreground"
                >
                  Coding — writes the site&apos;s files
                </Label>
                <Input
                  id="codingModel"
                  value={form.codingModel}
                  onChange={(e) => set({ codingModel: e.target.value })}
                  placeholder={info.defaults.coding}
                />
              </div>

              <div className="flex flex-col gap-y-2">
                <Label
                  htmlFor="reasoningModel"
                  className="text-xs font-normal text-muted-foreground"
                >
                  Reasoning — planning and design
                </Label>
                <Input
                  id="reasoningModel"
                  value={form.reasoningModel}
                  onChange={(e) => set({ reasoningModel: e.target.value })}
                  placeholder={info.defaults.reasoning}
                />
              </div>

              <div className="flex flex-col gap-y-2">
                <Label
                  htmlFor="utilityModel"
                  className="text-xs font-normal text-muted-foreground"
                >
                  Utility — titles and replies
                </Label>
                <Input
                  id="utilityModel"
                  value={form.utilityModel}
                  onChange={(e) => set({ utilityModel: e.target.value })}
                  placeholder={info.defaults.utility}
                />
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Visual critique */}
      <Card>
        <CardHeader>
          <CardTitle>Visual review model</CardTitle>
          <CardDescription>
            After a build, a screenshot of the result can be reviewed by a
            vision-capable model for concrete layout/spacing fixes. Leave this
            blank to auto-detect from the coding or reasoning model above —
            only set it if neither of those supports images.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-y-2">
          <Label htmlFor="visionModel" className="text-xs font-normal text-muted-foreground">
            Vision model — blank = auto-detect
          </Label>
          <Input
            id="visionModel"
            value={form.visionModel}
            onChange={(e) => set({ visionModel: e.target.value })}
            placeholder="e.g. gpt-4o, claude-sonnet-5, gemini-2.0-flash"
          />

          {settings?.vision?.model ? (
            <p className="text-xs text-muted-foreground">
              Resolves to <span className="font-medium">{settings.vision.model}</span> — visual
              review is active
              {settings.vision.source === "explicit"
                ? " (your explicit choice)."
                : settings.vision.source === "catalogue"
                  ? ` (${settings.provider} reports it accepts images).`
                  : " (matched by name)."}
            </p>
          ) : (
            /*
             * An amber block rather than another line of muted grey. This is
             * a whole feature being off, and the previous one-liner read like
             * a footnote - so a user could have every build skip its design
             * review without ever registering it.
             */
            <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2.5">
              <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                Visual review is off
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {settings?.vision?.reason ??
                  "No configured model accepts image input, so builds will skip the screenshot review."}
              </p>
              {!!settings?.vision?.suggestions?.length && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Try:</span>
                  {settings.vision.suggestions.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => set({ visionModel: id })}
                      className="rounded border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      {id}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* GitHub */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            GitHub token
            {settings?.hasGithubToken && (
              <span className="text-xs font-normal text-muted-foreground">
                {settings.githubTokenFromEnv ? "from environment" : "saved"}
              </span>
            )}
          </CardTitle>
          <CardDescription>
            Used only to push the branch Pixe creates back to your own
            repository, once a change is verified. It never pushes to your
            base branch and never force-pushes. Needs write access to the
            repositories you point it at. Stored locally and never sent back
            to the browser.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Input
            id="githubToken"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={form.githubToken}
            onChange={(e) => set({ githubToken: e.target.value })}
            placeholder={
              settings?.hasGithubToken
                ? "Saved — type to replace"
                : "ghp_… or a fine-grained token"
            }
          />
        </CardContent>
      </Card>

      {/* Vercel */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            Vercel token
            {settings?.hasVercelToken && (
              <span className="text-xs font-normal text-muted-foreground">
                {settings.vercelTokenFromEnv ? "from environment" : "saved"}
              </span>
            )}
          </CardTitle>
          <CardDescription>
            Used only to deploy a site you built to your own Vercel account,
            when you press Deploy. Create one at vercel.com/account/tokens.
            Stored locally and never sent back to the browser.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Input
            id="vercelToken"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={form.vercelToken}
            onChange={(e) => set({ vercelToken: e.target.value })}
            placeholder={
              settings?.hasVercelToken ? "Saved — type to replace" : "A Vercel access token"
            }
          />
        </CardContent>
      </Card>

      {test.data && (
        <div
          className={cn(
            "flex items-start gap-2 rounded-lg border p-3 text-sm",
            test.data.ok
              ? test.data.toolCalling
                ? "border-emerald-600/40 bg-emerald-600/10"
                : "border-amber-600/40 bg-amber-600/10"
              : "border-destructive/40 bg-destructive/10",
          )}
        >
          {test.data.ok ? (
            test.data.toolCalling ? (
              <CheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-500" />
            ) : (
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-500" />
            )
          ) : (
            <XIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
          )}
          <div className="min-w-0 space-y-1">
            <p className="font-medium">{test.data.summary}</p>
            {test.data.detail && (
              <p className="text-muted-foreground break-words">{test.data.detail}</p>
            )}
            {test.data.fix && (
              <p className="flex gap-1.5 pt-0.5">
                <WrenchIcon className="mt-0.5 size-3.5 shrink-0 opacity-70" />
                <span>{test.data.fix}</span>
              </p>
            )}
          </div>
        </div>
      )}

      {test.isError && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          <XIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
          <p className="min-w-0">{test.error.message}</p>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 pb-6">
        <Button
          type="button"
          variant="outline"
          onClick={() => test.mutate(currentInput())}
          disabled={test.isPending || update.isPending}
        >
          {test.isPending ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : (
            <PlugZapIcon className="size-4" />
          )}
          {test.isPending ? "Checking…" : "Test connection"}
        </Button>
        <Button onClick={onSave} disabled={update.isPending}>
          {update.isPending && <Loader2Icon className="size-4 animate-spin" />}
          Save
        </Button>
      </div>
      {/* What the saved models can do */}
      <Card>
        <CardHeader>
          <CardTitle>Model capabilities</CardTitle>
          <CardDescription>
            Checks the saved models with the provider itself: installed, able to call tools, enough context for the build
            prompts. Builds run the same check first and stop with this explanation instead of failing slowly.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-y-3">
          <div>
            <Button size="sm" variant="outline" onClick={() => capabilities.refetch()} disabled={capabilities.isFetching}>
              {capabilities.isFetching ? <Loader2Icon className="animate-spin" /> : <WrenchIcon />} Check saved models
            </Button>
          </div>
          {capabilities.data?.violation && (
            <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">
              {capabilities.data.violation}
            </p>
          )}
          {capabilities.data?.roles.map((r) => (
            <div key={r.role} className="flex items-start gap-2 text-sm">
              {r.ok ? (
                <CheckIcon className="mt-0.5 size-4 flex-none text-emerald-600 dark:text-emerald-400" />
              ) : (
                <XIcon className="mt-0.5 size-4 flex-none text-destructive" />
              )}
              <div>
                <span className="font-medium capitalize">{r.role}</span>{" "}
                <span className="font-mono text-xs">{r.model || "(none)"}</span>
                {r.contextWindow ? <span className="text-xs text-muted-foreground"> · {r.contextWindow.toLocaleString()} tokens</span> : null}
                {r.source === "assumed" && r.ok && (
                  <span className="text-xs text-muted-foreground"> · this provider publishes no capability data</span>
                )}
                {!r.ok && (
                  <p className="text-xs text-muted-foreground">
                    {r.reason} {r.remedy}
                  </p>
                )}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
      <LessonsCard />
    </div>
  );
};
