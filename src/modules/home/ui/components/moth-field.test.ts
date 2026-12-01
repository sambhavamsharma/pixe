import { describe, expect, it } from "vitest";

import { hit, mothAt } from "./moth-field";

/*
 * The moth's silhouette, sampled the way the renderer samples it: u along the
 * heading (forward is +u), v across it, both in spans.
 */
function mask(open: number) {
  const cells: { u: number; v: number; kind: number }[] = [];
  for (let vi = -24; vi <= 24; vi++) {
    for (let ui = -20; ui <= 20; ui++) {
      const u = ui * 0.022,
        v = vi * 0.03;
      if (mothAt(u, v, open)) cells.push({ u, v, kind: hit.kind });
    }
  }
  return cells;
}

const FUR = 4;

describe("moth silhouette", () => {
  it("is mirror-symmetric across its body", () => {
    for (let vi = 1; vi <= 24; vi++) {
      for (let ui = -20; ui <= 20; ui++) {
        expect(mothAt(ui * 0.022, vi * 0.03, 0.8)).toBe(mothAt(ui * 0.022, -vi * 0.03, 0.8));
      }
    }
  });

  it("has a furry body along its axis, head forward", () => {
    expect(mothAt(0.15, 0, 1) && hit.kind).toBe(FUR);
    expect(mothAt(-0.2, 0, 1) && hit.kind).toBe(FUR);
    expect(mothAt(0.3, 0, 1)).toBe(false);
  });

  it("spreads its wings when open and folds them on the beat", () => {
    const width = (open: number) => Math.max(...mask(open).map((c) => Math.abs(c.v)));
    expect(width(1)).toBeGreaterThan(0.45);
    expect(width(0.35)).toBeLessThan(width(1) * 0.6);
  });

  it("has more wing ahead of the pivot than behind - forewings lead", () => {
    const wing = mask(1).filter((c) => Math.abs(c.v) > 0.08);
    const ahead = wing.filter((c) => c.u > 0.05).length;
    const behind = wing.filter((c) => c.u < -0.1).length;
    expect(ahead).toBeGreaterThan(behind);
  });
});
