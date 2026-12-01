import prisma from "@/lib/db";
import { currentProviderOverride, type ProviderOverride } from "@/lib/run-context";

type SettingsRow = NonNullable<Awaited<ReturnType<typeof prisma.settings.findUnique>>>;

/**
 * A Settings row with a one-run provider override applied over it.
 *
 * Every role points at the chosen local model; keys and endpoint are cleared
 * so nothing configured for the cloud provider leaks into a local run. Every
 * other setting - local-only mode, tokens - is kept.
 */
export function withOverride<T extends Partial<SettingsRow> | null>(
  settings: T,
  override: ProviderOverride | undefined,
): T {
  if (!override) return settings;
  return {
    ...(settings ?? {}),
    provider: override.provider,
    baseUrl: null,
    apiKey: null,
    apiKeys: null,
    reasoningModel: override.model,
    codingModel: override.model,
    utilityModel: override.model,
    // A vision model belongs to a provider; the cloud one does not apply here.
    visionModel: null,
  } as T;
}

/**
 * The owner's Settings as THIS run should see them.
 *
 * The one place runners load settings, so a one-run override cannot reach
 * some parts of a run and not others - half a build on the local model and
 * half on the cloud key it was meant to avoid.
 */
export async function settingsForRun(userId: string | null | undefined): Promise<SettingsRow | null> {
  const settings = userId ? await prisma.settings.findUnique({ where: { userId } }) : null;
  return withOverride(settings, currentProviderOverride());
}
