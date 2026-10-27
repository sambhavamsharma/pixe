import { describe, expect, it } from "vitest";

import {
  backgroundSettled,
  claimFromBackground,
  hasClaimableBackgroundWork,
  isRunActive,
  markRunActive,
  markRunFinished,
  requestCancel,
  clearCancel,
  runInBackground,
} from "./run-context";

/*
 * A build's full checks now run after its result is shown. The project must
 * still count as busy (a restore would race them), a new message must be able
 * to take over without waiting minutes for a refusal to clear, and two
 * messages must never both take over.
 */

const id = (n: string) => `bg-test-${n}-${Math.random().toString(36).slice(2)}`;

/** Background work that runs until it is told to stop, polling like the real checks do between stages. */
const untilStopped = (seen: { stopped?: boolean }) => async (isStopped: () => boolean) => {
  while (!isStopped()) await new Promise((r) => setTimeout(r, 5));
  seen.stopped = true;
};

describe("background work after a result is shown", () => {
  it("keeps the project busy while it runs, and frees it when it ends", async () => {
    const p = id("busy");
    let finish!: () => void;
    runInBackground(p, () => new Promise<void>((r) => (finish = r)));
    expect(isRunActive(p)).toBe(true);
    finish();
    await backgroundSettled(p);
    expect(isRunActive(p)).toBe(false);
  });

  it("lets a new message take over: the work is stopped and the claim resolves once it has", async () => {
    const p = id("claim");
    const seen: { stopped?: boolean } = {};
    runInBackground(p, untilStopped(seen));

    const takeover = claimFromBackground(p);
    expect(takeover).not.toBe(false);
    // Still busy until the work has actually stopped, so nothing else starts in between.
    expect(isRunActive(p)).toBe(true);
    await expect(takeover).resolves.toBe(true);
    expect(seen.stopped).toBe(true);
    expect(isRunActive(p)).toBe(false);
  });

  it("gives the project to one message only", async () => {
    const p = id("double");
    runInBackground(p, untilStopped({}));
    const first = claimFromBackground(p);
    const second = claimFromBackground(p);
    expect(first).not.toBe(false);
    expect(second).toBe(false);
    // The second sender sees a busy project and is refused.
    expect(isRunActive(p)).toBe(true);
    await first;
  });

  it("is not claimable while a foreground run is going", async () => {
    const p = id("foreground");
    markRunActive(p);
    runInBackground(p, untilStopped({}));
    expect(hasClaimableBackgroundWork(p)).toBe(false);
    expect(claimFromBackground(p)).toBe(false);
    markRunFinished(p);
    requestCancel(p);
    await backgroundSettled(p);
    clearCancel(p);
  });

  it("stops when the user presses Stop", async () => {
    const p = id("stop");
    const seen: { stopped?: boolean } = {};
    runInBackground(p, untilStopped(seen));
    requestCancel(p);
    await backgroundSettled(p);
    expect(seen.stopped).toBe(true);
    clearCancel(p);
  });

  it("frees the project even when the work throws", async () => {
    const p = id("throws");
    runInBackground(p, async () => {
      throw new Error("verification crashed");
    });
    await backgroundSettled(p);
    expect(isRunActive(p)).toBe(false);
  });
});
