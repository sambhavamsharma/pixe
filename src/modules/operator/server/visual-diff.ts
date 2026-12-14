import sharp from "sharp";
import { readQualityScreenshot } from "@/lib/quality-artifacts";
import type { ComparisonDevice } from "./comparison";
import type { WorkReceipt } from "./receipt";

export interface HighlightBox { x: number; y: number; width: number; height: number }

const MAX_WIDTH = 1440;
const MAX_HIGHLIGHTS = 6;

export async function detectVisualChanges(before: Buffer, after: Buffer): Promise<HighlightBox[] | null> {
  const images = [sharp(before), sharp(after)];
  const [left, right] = await Promise.all(images.map((image) => image.metadata()));
  if (!left.width || !left.height || left.width !== right.width || left.height !== right.height) return null;
  const width = Math.min(left.width, MAX_WIDTH);
  const height = Math.max(1, Math.round(left.height * width / left.width));
  const cellSize = Math.max(6, Math.round(width / 120));
  const paddingX = Math.max(5, Math.round(width * 0.02));
  const paddingY = Math.max(5, Math.round(height * 0.012));
  const [original, updated] = await Promise.all(images.map((image) => image.resize(width, height, { fit: "fill" }).flatten({ background: "white" }).toColourspace("srgb").raw().toBuffer()));
  const columns = Math.ceil(width / cellSize);
  const rows = Math.ceil(height / cellSize);
  const counts = new Uint16Array(columns * rows);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const delta = Math.max(Math.abs(original[i] - updated[i]), Math.abs(original[i + 1] - updated[i + 1]), Math.abs(original[i + 2] - updated[i + 2]));
      if (delta >= 26) counts[Math.floor(y / cellSize) * columns + Math.floor(x / cellSize)]++;
    }
  }

  const regions: { box: HighlightBox; pixels: number }[] = [];
  const visited = new Uint8Array(counts.length);
  for (let index = 0; index < counts.length; index++) {
    if (visited[index] || counts[index] < 2) continue;
    const queue = [index];
    visited[index] = 1;
    let minX = columns, minY = rows, maxX = 0, maxY = 0, pixels = 0;
    for (let next = 0; next < queue.length; next++) {
      const cell = queue[next];
      const x = cell % columns, y = Math.floor(cell / columns);
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      pixels += counts[cell];
      for (let row = Math.max(0, y - 2); row <= Math.min(rows - 1, y + 2); row++) {
        for (let col = Math.max(0, x - 2); col <= Math.min(columns - 1, x + 2); col++) {
          const neighbor = row * columns + col;
          if (visited[neighbor] || counts[neighbor] < 2 || Math.abs(y - row) + Math.abs(x - col) > 3) continue;
          visited[neighbor] = 1;
          queue.push(neighbor);
        }
      }
    }
    if (pixels < 5) continue;
    const left = Math.max(0, minX * cellSize - paddingX), top = Math.max(0, minY * cellSize - paddingY);
    const right = Math.min(width, (maxX + 1) * cellSize + paddingX), bottom = Math.min(height, (maxY + 1) * cellSize + paddingY);
    regions.push({ box: { x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height }, pixels });
  }
  return regions.sort((a, b) => b.pixels - a.pixels).slice(0, MAX_HIGHLIGHTS).map(({ box }) => box).sort((a, b) => a.y - b.y || a.x - b.x);
}

export async function comparisonEvidence(comparison: WorkReceipt["comparison"], path: string, device: ComparisonDevice) {
  const route = comparison?.routes.find((item) => item.path === path);
  const before = route?.before?.[device], after = route?.after?.[device];
  if (!before || !after) return null;
  const [original, updated] = await Promise.all([readQualityScreenshot(before.name), readQualityScreenshot(after.name)]);
  const boxes = before.hash === after.hash ? [] : await detectVisualChanges(original, updated);
  return { original, updated, boxes };
}
