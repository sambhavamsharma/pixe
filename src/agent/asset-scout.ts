import {
  downloadAndOptimize,
  searchOpenverse,
  searchUnsplash,
  subjectKeywords,
  trackUnsplashDownload,
} from "@/lib/taste/asset-scout";
import type { AssetManifestEntry, AssetRole } from "@/lib/taste/types";

/** Minimal surface asset-scout needs from PixeSandbox - avoids importing the full interface. */
interface WritableSandbox {
  files: { writeBinary(path: string, content: Uint8Array): Promise<unknown> };
}

export interface RunAssetScoutArgs {
  sandbox: WritableSandbox;
  assetPlan: AssetRole[];
  /** The user's request - the fallback source of what the photos should show. */
  prompt: string;
  /**
   * A folder of the project's own under public/assets. The local workspace is
   * shared by every project, role ids repeat ("hero", "about"), and restoring a
   * project puts back its code but not its images - so without this, one
   * build's hero photo silently became every other project's.
   */
  namespace: string;
  /** Roles already covered by the user's own uploaded attachments - skipped so the scout never overrides them. */
  coveredRoles?: Set<string>;
}

export interface RunAssetScoutResult {
  manifest: AssetManifestEntry[];
}

const MAX_SCOUTED_ASSETS = Number(process.env.MAX_SCOUTED_ASSETS ?? 6);
const TARGET_WIDTH = 1600;

/**
 * What to search for, for one role.
 *
 * The taste model writes a search query for each role from the user's prompt,
 * which is the best source there is. Without one (the model call failed, or an
 * older cached plan), the role's own description is used, topped up with the
 * prompt's subject words - "the main hero image" names nothing a photo shows,
 * but the prompt it was planned for does.
 */
function keywordsFor(role: AssetRole, prompt: string): string[] {
  if (role.query?.trim()) {
    return role.query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
  }
  const own = subjectKeywords(role.description, 4);
  return [...new Set([...own, ...subjectKeywords(prompt, 4)])].slice(0, 4);
}

/**
 * Finds, downloads, optimizes and saves photography that actually shows the
 * subject of the site into the sandbox's public/assets/.
 *
 * Openverse needs no key, so this now runs on every build; it used to need an
 * UNSPLASH_ACCESS_KEY nobody had configured, and every site fell back to
 * picsum - random pictures, like a dandelion on an architecture practice's
 * home page. Unsplash is still used when a key is configured. Every per-image
 * failure is caught individually so one bad image never aborts the build or
 * the images around it.
 */
export async function runAssetScout(args: RunAssetScoutArgs): Promise<RunAssetScoutResult> {
  const unsplashKey = process.env.UNSPLASH_ACCESS_KEY?.trim();
  const manifest: AssetManifestEntry[] = [];
  const used = new Set<string>();
  const roles = args.assetPlan
    .filter((r) => !args.coveredRoles?.has(r.role))
    .slice(0, MAX_SCOUTED_ASSETS);

  for (const role of roles) {
    try {
      const keywords = keywordsFor(role, args.prompt);
      if (!keywords.length) continue;
      const file = `assets/${args.namespace}/${role.id}.webp`;
      const path = `public/${file}`;

      if (unsplashKey) {
        const hit = await searchUnsplash(keywords.join(" "), unsplashKey);
        if (!hit || used.has(hit.url)) continue;
        used.add(hit.url);
        const optimized = await downloadAndOptimize(hit.url, TARGET_WIDTH);
        await args.sandbox.files.writeBinary(path, optimized.buffer);
        void trackUnsplashDownload(hit.downloadTrackUrl, unsplashKey);
        manifest.push({
          id: role.id,
          role: role.role,
          path: `/${file}`,
          width: optimized.width,
          height: optimized.height,
          alt: hit.alt || role.description,
          source: "unsplash",
          sourceUrl: hit.url,
          photographer: hit.photographer,
          photographerUrl: hit.photographerUrl,
        });
        continue;
      }

      const hit = await searchOpenverse(keywords, used);
      if (!hit) continue;
      used.add(hit.id);
      const optimized = await downloadAndOptimize(hit.url, TARGET_WIDTH);
      await args.sandbox.files.writeBinary(path, optimized.buffer);
      manifest.push({
        id: role.id,
        role: role.role,
        path: `/${file}`,
        width: optimized.width,
        height: optimized.height,
        alt: hit.title || role.description,
        source: "openverse",
        sourceUrl: hit.landingUrl ?? hit.url,
        photographer: hit.creator ?? undefined,
        photographerUrl: hit.creatorUrl ?? undefined,
        license: hit.license,
        attribution: hit.attribution,
      });
    } catch (e) {
      console.warn(`[asset-scout] ${role.id} failed:`, (e as Error)?.message);
    }
  }

  return { manifest };
}
