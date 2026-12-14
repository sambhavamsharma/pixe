import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { detectVisualChanges } from "./visual-diff";

describe("preview highlights", () => {
  it("locates a small change without marking the whole page", async () => {
    const background = { r: 249, g: 244, b: 234 };
    const create = { width: 360, height: 240, channels: 3 as const, background };
    const before = await sharp({ create }).png().toBuffer();
    const block = await sharp({ create: { width: 16, height: 10, channels: 3, background: "#213047" } }).png().toBuffer();
    const after = await sharp({ create }).composite([{ input: block, left: 68, top: 110 }]).png().toBuffer();
    const result = await detectVisualChanges(before, after);
    expect(result).toHaveLength(1);
    const [box] = result!;
    expect(box.x).toBeLessThan(68 / 360);
    expect(box.y).toBeLessThan(110 / 240);
    expect(box.x + box.width).toBeGreaterThan(84 / 360);
    expect(box.y + box.height).toBeGreaterThan(120 / 240);
    expect(box.width).toBeLessThan(0.15);
    expect(box.height).toBeLessThan(0.15);
    expect(await detectVisualChanges(before, before)).toEqual([]);
    expect(await detectVisualChanges(before, block)).toBeNull();
  });
});
