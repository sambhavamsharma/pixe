"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  Loader2Icon,
  PlugZapIcon,
  PlusIcon,
  SettingsIcon,
  TriangleAlertIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Hint } from "@/components/ui/hint";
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
  /** Blank means "leave whatever is stored alone". */
  githubToken: string;
}

const EMPTY: FormState = {
  provider: "ollama",
  baseUrl: "",
  apiKeys: [""],
  reasoningModel: "",
  codingModel: "",
  utilityModel: "",
  githubToken: "",
};

interface SettingsDialogProps {
  /**
   * Replaces the default gear button. The landing page hangs the dialog off its
   * model label, which is the control that actually reads as "change the model".
   */
  trigger?: React.ReactNode;
}

export const SettingsDialog = ({ trigger }: SettingsDialogProps = {}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [sameModel, setSameModel] = useState(true);

  const { data: settings, isLoading } = useQuery({
    ...trpc.settings.get.queryOptions(),
    enabled: open,
  });

  // Seed the form from the server once the dialog opens.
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
        // Not sent back either, for the same reason as the keys.
        githubToken: "",
      });
      setSameModel(
        settings.reasoningModel === settings.codingModel &&
          settings.codingModel === settings.utilityModel
      );
    }
  }, [settings]);

  const update = useMutation(
    trpc.settings.update.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries(trpc.settings.get.queryOptions());
        toast.success("Settings saved");
        setOpen(false);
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
    // Same contract as the keys: the dialog never holds the stored token, so
    // sending nothing keeps it and sending "" is how you clear it.
    githubToken: form.githubToken.trim() ? form.githubToken.trim() : undefined,
  });

  const onSave = () => update.mutate(currentInput());

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger ? (
        <DialogTrigger asChild>{trigger}</DialogTrigger>
      ) : (
        <Hint text="Model settings" side="bottom">
          <DialogTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Model settings">
              <SettingsIcon className="size-4" />
            </Button>
          </DialogTrigger>
        </Hint>
      )}

      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Model settings</DialogTitle>
          <DialogDescription>
            Choose which AI provider builds your sites. Settings apply to your
            next generation.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex items-center justify-center py-10 text-muted-foreground">
            <Loader2Icon className="size-5 animate-spin" />
          </div>
        ) : (
          <div className="flex flex-col gap-y-5 py-2">
            {/* Provider */}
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

            {/* API key (only when the provider needs one) */}
            {info.needsApiKey && (
              <div className="flex flex-col gap-y-2">
                <Label htmlFor="apiKey">
                  API keys
                  {settings?.hasApiKey && (
                    <span className="ml-2 inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                      <CheckIcon className="size-3" />
                      {settings.keyPool.total} saved
                      {settings.keyPool.resting.length > 0 &&
                        ` · ${settings.keyPool.resting.length} resting`}
                    </span>
                  )}
                </Label>
                {/* What is already stored. The values themselves never come
                    back to the browser, so only their labels and state can be
                    shown - enough to tell which one is currently rested. */}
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

                <p className="text-xs text-muted-foreground">
                  Keys are tried in order. If one is rate-limited or runs out of
                  credit, Pixe rests it and retries the request on the next.
                  Stored locally and never sent back to the browser.
                </p>
              </div>
            )}

            {/* GitHub */}
            <div className="flex flex-col gap-y-3">
              <div className="flex items-center justify-between">
                <Label htmlFor="githubToken">GitHub token</Label>
                {settings?.hasGithubToken && (
                  <span className="text-xs text-muted-foreground">
                    {settings.githubTokenFromEnv ? "from environment" : "saved"}
                  </span>
                )}
              </div>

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

              <p className="text-xs text-muted-foreground">
                Used only to push the branch Pixe creates back to your own
                repository, once a change is verified. It never pushes to your
                base branch and never force-pushes. Needs write access to the
                repositories you point it at. Stored locally and never sent back
                to the browser.
              </p>
            </div>

            {/* Models */}
            <div className="flex flex-col gap-y-3">
              <div className="flex items-center justify-between">
                <Label>Models</Label>
                <span className="text-xs text-muted-foreground">
                  blank = provider default
                </span>
              </div>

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

              <p className="text-xs text-muted-foreground">{info.hint}</p>
            </div>

            {/* Endpoint */}
            <div className="flex flex-col gap-y-2">
              <Label htmlFor="baseUrl">Endpoint</Label>
              <Input
                id="baseUrl"
                value={form.baseUrl}
                onChange={(e) => set({ baseUrl: e.target.value })}
                placeholder={info.defaultBaseUrl}
              />
            </div>
          </div>
        )}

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

        <DialogFooter>
          <Button
            variant="outline"
            className="sm:mr-auto"
            onClick={() => test.mutate(currentInput())}
            disabled={test.isPending || update.isPending || isLoading}
          >
            {test.isPending ? (
              <Loader2Icon className="size-4 animate-spin" />
            ) : (
              <PlugZapIcon className="size-4" />
            )}
            {test.isPending ? "Checking…" : "Test connection"}
          </Button>
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={update.isPending}
          >
            Cancel
          </Button>
          <Button onClick={onSave} disabled={update.isPending || isLoading}>
            {update.isPending && (
              <Loader2Icon className="size-4 animate-spin" />
            )}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
