import { createHash } from "node:crypto";

import prisma from "@/lib/db";
import { keyLabel, poolStatus, setCooldownListener, type PoolStatus } from "@/lib/key-pool";

/**
 * Key cooldowns, shared between processes.
 *
 * The key pool (key-pool.ts) keeps cooldowns in memory, which is what picking
 * a key needs: synchronous, and cheap enough to ask on every request. But
 * builds run in a separate worker process (src/worker), and the Settings page
 * is served by the web server - which never saw a single cooldown. It showed
 * "0 resting" while the worker was skipping every spent key.
 *
 * So each cooldown the worker starts or ends is also written to the database,
 * and the Settings page reads it back. Rows hold a hash of the key, never the
 * key: Settings already stores keys, and there is no reason to copy them into
 * a second table where they would be easier to overlook.
 *
 * Display only. Which key a run picks is still decided by the in-memory pool,
 * which a restart clears on purpose (see key-pool.ts).
 */

const PREFIX = "keyrest:";

/** Not secret, not reversible, and the same in every process. */
const rowKey = (key: string) =>
  PREFIX + createHash("sha256").update(key).digest("hex").slice(0, 24);

let installed = false;

/** Start recording cooldowns. Safe to call more than once. */
export function installCooldownSharing(): void {
  if (installed) return;
  installed = true;

  setCooldownListener((key, until, status) => {
    // Never awaited, never thrown: a display hint must not fail a build.
    void (async () => {
      try {
        if (until === null) {
          await prisma.usage.deleteMany({ where: { key: rowKey(key) } });
          return;
        }
        const data = { points: Number(status) || 0, expire: new Date(until) };
        await prisma.usage.upsert({
          where: { key: rowKey(key) },
          update: data,
          create: { key: rowKey(key), ...data },
        });
      } catch (e) {
        console.warn("[keys] could not share a cooldown:", (e as Error)?.message);
      }
    })();
  });
}

/**
 * The pool as every process sees it: this process's cooldowns merged with any
 * another process recorded, the later end winning.
 */
export async function sharedPoolStatus(keys: string[]): Promise<PoolStatus> {
  const local = poolStatus(keys);
  if (!keys.length) return local;

  let rows: { key: string; expire: Date | null }[] = [];
  try {
    rows = await prisma.usage.findMany({
      where: { key: { in: keys.map(rowKey) } },
      select: { key: true, expire: true },
    });
  } catch {
    return local;
  }

  const now = Date.now();
  const shared = new Map(rows.map((r) => [r.key, r.expire?.getTime() ?? 0]));
  const localByLabel = new Map(local.resting.map((r) => [r.label, r.secondsLeft]));

  const resting: PoolStatus["resting"] = [];
  for (const key of keys) {
    const label = keyLabel(key);
    const localLeft = localByLabel.get(label) ?? 0;
    const sharedLeft = Math.max(0, Math.ceil(((shared.get(rowKey(key)) ?? 0) - now) / 1000));
    const secondsLeft = Math.max(localLeft, sharedLeft);
    if (secondsLeft > 0) resting.push({ label, secondsLeft });
  }

  return { total: keys.length, available: keys.length - resting.length, resting };
}
