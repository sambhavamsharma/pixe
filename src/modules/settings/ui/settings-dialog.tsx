"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, Loader2Icon, SettingsIcon } from "lucide-react";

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
import { Input } from "@/components/ui/input";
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
  apiKey: string;
  reasoningModel: string;
  codingModel: string;
  utilityModel: string;
}

const EMPTY: FormState = {
  provider: "ollama",
  baseUrl: "",
  apiKey: "",
  reasoningModel: "",
  codingModel: "",
  utilityModel: "",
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
        apiKey: "",
        reasoningModel: settings.reasoningModel,
        codingModel: settings.codingModel,
        utilityModel: settings.utilityModel,
      });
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
  const set = (patch: Partial<FormState>) =>
    setForm((prev) => ({ ...prev, ...patch }));

  const onSave = () => {
    update.mutate({
      provider: form.provider,
      baseUrl: form.baseUrl,
      // Omit when untouched so we don't clear a saved key.
      apiKey: form.apiKey.length > 0 ? form.apiKey : undefined,
      reasoningModel: form.reasoningModel,
      codingModel: form.codingModel,
      utilityModel: form.utilityModel,
    });
  };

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
                onValueChange={(value) => set({ provider: value as ProviderId })}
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
                <textarea
                  id="apiKey"
                  rows={3}
                  autoComplete="off"
                  spellCheck={false}
                  value={form.apiKey}
                  onChange={(e) => set({ apiKey: e.target.value })}
                  className="w-full rounded-md border bg-transparent px-3 py-2 text-sm font-mono outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  placeholder={
                    settings?.hasApiKey
                      ? "Leave blank to keep the saved keys"
                      : "One key per line"
                  }
                />
                <p className="text-xs text-muted-foreground">
                  Add several keys, one per line. If one is rate-limited or runs
                  out of credit, Pixe rests it and retries on the next. Stored
                  locally and never sent back to the browser.
                </p>
              </div>
            )}

            {/* Models */}
            <div className="flex flex-col gap-y-3">
              <div className="flex items-center justify-between">
                <Label>Models</Label>
                <span className="text-xs text-muted-foreground">
                  blank = provider default
                </span>
              </div>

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

        <DialogFooter>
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
