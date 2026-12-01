"use client";

import { useEffect, useRef } from "react";

/**
 * The dark landing backdrop: a flock of moths drawn entirely in keyboard
 * characters on a near-black grid, flying toward the top-right.
 *
 * Built from the "Glyph Animals" brief, moth species only, with its default
 * tuning baked in. Everything is procedural on one canvas each frame - no
 * images, no sprites. Each moth is an implicit shape probed per grid cell:
 * fully covered cells become a filled block with a glyph on top, partly
 * covered ones a faint stroke glyph, so the outline stays soft. Glyphs are
 * hashed from the moth and the cell's position on its body, so the pattern
 * sticks to the wing as it moves instead of flickering.
 *
 * Click empty space to scatter them. Under reduced motion it draws a single
 * settled frame and never animates.
 */

// ---------------------------------------------------------------- tuning --

/** The moth's defaults from the brief; nothing here is user-adjustable. */
const T = {
  density: 1.05,
  speed: 1.05,
  size: 1.25,
  farthest: 0.18,
  farBias: 1.7,
  grip: 5,
  separation: 700,
  shimmer: 0.3,
  sparkle: 0.12,
  fog: 0.75,
  trail: 1.55,
  trailFade: 0.15,
  grid: 1.05,
  detail: 1.3,
  glide: 2.75,
  flapRate: 1,
};
const SPECIES = { scale: 1, area: 48_000, speed: 90 };
const TRAIL_RGB = [255, 196, 156] as const;
const COURSE = (49 * Math.PI) / 180; // 0 = right, 90 = up
const BG = [6, 7, 12] as const;
const EXTENT = 0.78;
const STEP = 1 / 60;

// Cell kinds.
const PLAIN = 0,
  SHINE = 1,
  DARK = 2,
  LIGHT = 3,
  FUR = 4;

const RAMP = ".:;+=*%#";
const DEFAULT_GLYPHS = ["", "", "#%@", "o*", "8#@"];

// ----------------------------------------------------------------- utils --

const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);

/** A small integer hash, stable across frames - picks glyphs and sparkles. */
function hash(a: number, b: number, c = 0): number {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

// ----------------------------------------------------------------- moth --

interface Moth {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  heading: number; // screen radians, y down
  roll: number;
  depth: number;
  span: number;
  phase: number;
  glide: number;
  gliding: number; // seconds left in the current glide, 0 when flapping
  startled: number;
}

/** Shape probe result, reused to avoid an allocation per probe. */
export const hit = { r: 0, g: 0, b: 0, kind: PLAIN, glyphs: "" };

function set(r: number, g: number, b: number, kind: number, glyphs = "") {
  hit.r = r;
  hit.g = g;
  hit.b = b;
  hit.kind = kind;
  hit.glyphs = glyphs;
  return true;
}

/**
 * Whether local point (u along the heading, v across it, in spans) is inside
 * the moth, and if so its colour and kind. Body first, so it sits on the wings.
 */
/** Exported for moth-field.test.ts, which checks the silhouette. */
export function mothAt(u: number, v: number, open: number): boolean {
  const av = Math.abs(v);

  // Head and thorax: fur.
  const hu = u - 0.15;
  if (hu * hu + v * v < 0.0016) return set(112, 70, 50, FUR, "%#8");
  if (u > -0.04 && u < 0.11 && av < 0.05) return set(112, 70, 50, FUR, "%#8");
  // Abdomen, tapering toward the tail, in bands.
  if (u > -0.34 && u <= -0.04) {
    const half = 0.016 + 0.03 * ((u + 0.34) / 0.3);
    if (av < half) {
      return (Math.floor(u * 22) & 1) === 0 ? set(70, 42, 32, FUR) : set(150, 98, 72, FUR);
    }
  }

  // Wings: polar lobes from a pivot, measured in the unfolded wing.
  const light = 0.6 + 0.4 * open;
  const x = av / Math.max(open, 0.05);

  // Forewing.
  {
    const y = u - 0.05;
    const ang = Math.atan2(y, x);
    if (ang > -0.78 && ang < 0.46) {
      const t = (ang + 0.78) / 1.24;
      const s = t < 0.7 ? t / 0.7 : (1 - t) / 0.3;
      const reach = 0.64 * Math.pow(Math.sin((s * Math.PI) / 2), 0.3);
      const d = Math.hypot(x, y);
      if (d < reach) {
        const r = d / reach;
        if (r > 0.86) {
          // Cream dots along the forewing edge, on the dark rim.
          if (r > 0.9 && (Math.floor(t * 16) & 1) === 0) return set(252 * light, 230 * light, 204 * light, LIGHT);
          return set(84 * light, 46 * light, 32 * light, DARK);
        }
        if (r < 0.1) return set(120 * light, 72 * light, 50 * light, DARK);
        if (Math.abs(r - (0.5 + 0.05 * Math.sin(ang * 9))) < 0.045) return set(150 * light, 88 * light, 60 * light, DARK);
        return set((200 + 48 * r) * light, (132 + 46 * r) * light, (96 + 40 * r) * light, SHINE);
      }
    }
  }

  // Hindwing: rounder, slightly scalloped, with an eyespot.
  {
    const y = u + 0.05;
    const ang = Math.atan2(y, x);
    if (ang > -1.55 && ang < -0.3) {
      const t = (ang + 1.55) / 1.25;
      const s = t < 0.5 ? t / 0.5 : (1 - t) / 0.5;
      const reach = 0.38 * Math.pow(Math.sin((s * Math.PI) / 2), 0.55) * (1 - 0.04 * Math.abs(Math.sin(ang * 14)));
      const d = Math.hypot(x, y);
      if (d < reach) {
        const r = d / reach;
        if (r > 0.86) return set(84 * light, 46 * light, 32 * light, DARK);
        if (r < 0.1) return set(120 * light, 72 * light, 50 * light, DARK);
        const et = t - 0.5;
        const er = r - 0.56;
        if (et * et + er * er < 0.012) return set(64 * light, 36 * light, 26 * light, DARK, "@");
        return set((200 + 48 * r) * light, (132 + 46 * r) * light, (96 + 40 * r) * light, SHINE);
      }
    }
  }
  return false;
}

/** How far open the wings are, from the flap phase and the glide. */
const openness = (m: Moth) => 0.1 + 0.9 * (Math.pow(0.5 + 0.5 * Math.cos(m.phase), 0.8) * (1 - m.glide) + 0.96 * m.glide);

// ------------------------------------------------------------- component --

export function MothField({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let W = 0,
      H = 0,
      dpr = 1,
      cw = 9,
      ch = 13,
      cols = 0,
      rows = 0;
    let family = "monospace";
    let bg: HTMLCanvasElement | null = null;

    // Per-cell buffers, rebuilt on resize.
    let state = new Uint8Array(0); // 0 empty, 1 stroke, 2 solid
    let colour = new Float32Array(0); // fill rgb, glyph rgb
    let glyph = new Uint16Array(0);
    let spark = new Uint8Array(0); // 0 none, 1 full, 3 a third
    let touched = new Int32Array(0);
    let nTouched = 0;
    let energy = new Float32Array(0);
    let energyNext = new Float32Array(0);

    const moths: Moth[] = [];
    let nextId = 1;
    let t = 0;

    const dir = { x: Math.cos(COURSE), y: -Math.sin(COURSE) };

    // ------------------------------------------------------------ layout --

    const baseSize = () => clamp(Math.min(W, H) * 0.2, 80, 190) * SPECIES.scale;

    function makeMoth(anywhere: boolean): Moth {
      const roll = Math.random();
      const depth = T.farthest + (1 - T.farthest) * Math.pow(roll, T.farBias);
      const span = baseSize() * depth * T.size;
      const m: Moth = {
        id: nextId++,
        x: 0,
        y: 0,
        vx: dir.x * SPECIES.speed * 0.5,
        vy: dir.y * SPECIES.speed * 0.5,
        heading: Math.atan2(dir.y, dir.x),
        roll,
        depth,
        span,
        phase: Math.random() * Math.PI * 2,
        glide: 0,
        gliding: 0,
        startled: 0,
      };
      if (anywhere) {
        m.x = Math.random() * W;
        m.y = Math.random() * H;
      } else enterUpwind(m);
      return m;
    }

    /** Back in on the upwind edges, in proportion to how much each faces the course. */
    function enterUpwind(m: Moth) {
      const wLeft = Math.abs(dir.x) * H;
      const wBottom = Math.abs(dir.y) * W;
      if (Math.random() * (wLeft + wBottom) < wLeft) {
        m.x = dir.x > 0 ? -m.span : W + m.span;
        m.y = Math.random() * H;
      } else {
        m.x = Math.random() * W;
        m.y = dir.y < 0 ? H + m.span : -m.span;
      }
    }

    function resize() {
      const rect = canvas!.getBoundingClientRect();
      W = Math.max(1, Math.round(rect.width));
      H = Math.max(1, Math.round(rect.height));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas!.width = Math.round(W * dpr);
      canvas!.height = Math.round(H * dpr);

      cw = clamp(Math.round(W / 124 / T.detail), 5, 24);
      ch = Math.round(cw * 1.45);
      cols = Math.ceil(W / cw);
      rows = Math.ceil(H / ch);
      const n = cols * rows;
      state = new Uint8Array(n);
      colour = new Float32Array(n * 6);
      glyph = new Uint16Array(n);
      spark = new Uint8Array(n);
      touched = new Int32Array(n);
      nTouched = 0;
      energy = new Float32Array(n);
      energyNext = new Float32Array(n);

      family = getComputedStyle(canvas!).fontFamily || "monospace";
      paintBackground();

      // Population for this window size.
      const base = baseSize();
      const target = clamp(
        Math.round(((W * H) / (SPECIES.area * Math.pow(base / SPECIES.scale / 160, 2))) * T.density),
        1,
        200,
      );
      const first = moths.length === 0;
      while (moths.length > target) moths.splice(Math.floor(Math.random() * moths.length), 1);
      while (moths.length < target) moths.push(makeMoth(first || Math.random() < 0.5));
      // Spans depend on the window: keep each moth's depth, rescale.
      for (const m of moths) m.span = base * m.depth * T.size;
      moths.sort((a, b) => a.roll - b.roll);
    }

    /** The grid, cached: repainted only when the size changes. */
    function paintBackground() {
      bg = document.createElement("canvas");
      bg.width = canvas!.width;
      bg.height = canvas!.height;
      const b = bg.getContext("2d")!;
      b.setTransform(dpr, 0, 0, dpr, 0, 0);
      b.fillStyle = `rgb(${BG[0]},${BG[1]},${BG[2]})`;
      b.fillRect(0, 0, W, H);
      b.fillStyle = `rgba(255,255,255,${0.055 * T.grid})`;
      for (let c = 0; c <= cols; c++) b.fillRect(c * cw, 0, 1, H);
      for (let r = 0; r <= rows; r++) b.fillRect(0, r * ch, W, 1);
    }

    // -------------------------------------------------------- simulation --

    function shed(x: number, y: number, amount: number) {
      const c = Math.floor(x / cw),
        r = Math.floor(y / ch);
      if (c < 0 || r < 0 || c >= cols || r >= rows) return;
      const i = r * cols + c;
      energy[i] = Math.min(1.6, energy[i] + amount * T.trail);
    }

    function stamp(x: number, y: number, radius: number, amount: number) {
      const c0 = Math.floor(x / cw),
        r0 = Math.floor(y / ch);
      for (let dr = -radius; dr <= radius; dr++) {
        for (let dc = -radius; dc <= radius; dc++) {
          const d = Math.hypot(dc, dr * 1.4);
          if (d > radius + 0.5) continue;
          const c = c0 + dc,
            r = r0 + dr;
          if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
          const i = r * cols + c;
          energy[i] = Math.min(1.6, energy[i] + amount * (1 - d / (radius + 1)));
        }
      }
    }

    function step(dt: number) {
      t += dt;
      const sepSq = (m: Moth, o: Moth) => (m.span + o.span) * 0.5;

      for (const m of moths) {
        const cruise = SPECIES.speed * (0.55 + 0.45 * m.depth) * T.speed;
        let ax = (dir.x * cruise - m.vx) * T.grip;
        let ay = (dir.y * cruise - m.vy) * T.grip;

        // Keep apart from moths at a similar depth.
        for (const o of moths) {
          if (o === m || Math.abs(o.depth - m.depth) > 0.18) continue;
          const dx = m.x - o.x,
            dy = m.y - o.y;
          const reach = sepSq(m, o);
          const d = Math.hypot(dx, dy);
          if (d > 0 && d < reach) {
            const push = (1 - d / reach) * T.separation;
            ax += (dx / d) * push;
            ay += (dy / d) * push;
          }
        }

        // Each downstroke pushes forward.
        const down = Math.max(0, -Math.sin(m.phase)) * (1 - m.glide);
        ax += Math.cos(m.heading) * down * 1.4 * cruise;
        ay += Math.sin(m.heading) * down * 1.4 * cruise;

        m.vx += ax * dt;
        m.vy += ay * dt;
        const sp = Math.hypot(m.vx, m.vy);
        const cap = cruise * 1.6 + (m.startled > 0 ? 300 : 0);
        if (sp > cap) {
          m.vx *= cap / sp;
          m.vy *= cap / sp;
        }
        m.x += m.vx * dt;
        m.y += m.vy * dt;

        // Turn toward the direction of travel at a limited rate.
        const want = Math.atan2(m.vy, m.vx);
        let dh = want - m.heading;
        while (dh > Math.PI) dh -= 2 * Math.PI;
        while (dh < -Math.PI) dh += 2 * Math.PI;
        const rate = (m.startled > 0 ? 10 : 4) * dt;
        m.heading += clamp(dh, -rate, rate);

        // Glides start at random, last half a second to 1.4 s, and ease in.
        if (m.gliding > 0) m.gliding = Math.max(0, m.gliding - dt);
        else if (m.startled <= 0 && Math.random() < 0.35 * T.glide * dt) m.gliding = 0.5 + 0.9 * Math.random();
        m.glide += ((m.gliding > 0 ? 1 : 0) - m.glide) * Math.min(1, 6 * dt);

        const frac = Math.min(1, Math.hypot(m.vx, m.vy) / cruise);
        m.phase += 2 * Math.PI * 2.6 * T.flapRate * (0.8 + 0.6 * frac) * (1 - 0.9 * m.glide) * dt;
        if (m.startled > 0) m.startled -= dt;

        // Wing tips leave a trail, more on the downstroke.
        const open = openness(m);
        const tipU = 0.05 + 0.64 * Math.sin(0.088),
          tipX = 0.64 * Math.cos(0.088) * open;
        const amt = (0.006 + 0.03 * down) * m.depth;
        for (const side of [-1, 1]) {
          const lv = tipX * side;
          const sx = m.x + (tipU * Math.cos(m.heading) - lv * Math.sin(m.heading)) * m.span;
          const sy = m.y + (tipU * Math.sin(m.heading) + lv * Math.cos(m.heading)) * m.span;
          shed(sx, sy, amt);
        }

        // Past the downwind edge, or far off anywhere: back on the upwind side.
        const s = m.span;
        const out =
          (dir.x > 0 && m.x > W + s) ||
          (dir.x < 0 && m.x < -s) ||
          (dir.y < 0 && m.y < -s) ||
          (dir.y > 0 && m.y > H + s) ||
          m.x < -3 * s ||
          m.x > W + 3 * s ||
          m.y < -3 * s ||
          m.y > H + 3 * s;
        if (out) enterUpwind(m);
      }

      // The trail spreads a little and fades.
      const decay = Math.exp(-dt * T.trailFade);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const up = r > 0 ? energy[i - cols] : energy[i];
          const dn = r < rows - 1 ? energy[i + cols] : energy[i];
          const lf = c > 0 ? energy[i - 1] : energy[i];
          const rt = c < cols - 1 ? energy[i + 1] : energy[i];
          energyNext[i] = ((4 * energy[i] + up + dn + lf + rt) / 8) * decay;
        }
      }
      const swap = energy;
      energy = energyNext;
      energyNext = swap;
    }

    function scatter(x: number, y: number) {
      stamp(x, y, 6, 1.4);
      for (const m of moths) {
        const dx = m.x - x,
          dy = m.y - y;
        const d = Math.hypot(dx, dy);
        if (d > 240) continue;
        const k = 1 - d / 240;
        const ux = d > 0 ? dx / d : Math.cos(Math.random() * 6.28),
          uy = d > 0 ? dy / d : Math.sin(Math.random() * 6.28);
        m.vx += ux * k * 420 * m.depth;
        m.vy += uy * k * 420 * m.depth;
        m.startled = 0.6 + 0.6 * Math.random();
        m.gliding = 0;
        m.glide = 0;
      }
    }

    // ----------------------------------------------------------- drawing --

    function mark(i: number) {
      if (state[i] === 0) touched[nTouched++] = i;
    }

    /** Fog: mix toward the background by the moth's distance. */
    const fogged = (v: number, fog: number, k: number) => v + (BG[k] - v) * fog;

    function rasteriseMoth(m: Moth) {
      const open = openness(m);
      const h = m.heading + 0.06 * Math.sin(m.phase);
      const cos = Math.cos(h),
        sin = Math.sin(h);
      const fog = (1 - m.depth) * T.fog;
      const ext = EXTENT * m.span;
      const c0 = Math.max(0, Math.floor((m.x - ext) / cw)),
        c1 = Math.min(cols - 1, Math.floor((m.x + ext) / cw));
      const r0 = Math.max(0, Math.floor((m.y - ext) / ch)),
        r1 = Math.min(rows - 1, Math.floor((m.y + ext) / ch));
      const inv = 1 / m.span;
      const probes = [0.5, 0.5, 0.25, 0.3, 0.75, 0.3, 0.25, 0.72, 0.75, 0.72];

      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          let hits = 0;
          let centre = false;
          let cr = 0,
            cg = 0,
            cb = 0,
            kind = PLAIN,
            glyphs = "",
            cu = 0,
            cv = 0;
          for (let p = 0; p < 10; p += 2) {
            const px = (c + probes[p]) * cw - m.x;
            const py = (r + probes[p + 1]) * ch - m.y;
            const u = (px * cos + py * sin) * inv;
            const v = (-px * sin + py * cos) * inv;
            if (!mothAt(u, v, open)) continue;
            hits++;
            if (p === 0) {
              centre = true;
              cu = u;
              cv = v;
            }
            if (p === 0 || hits === 1) {
              cr = hit.r;
              cg = hit.g;
              cb = hit.b;
              kind = hit.kind;
              glyphs = hit.glyphs;
            }
          }
          if (!hits) continue;
          const i = r * cols + c;
          const cov = hits / 5;

          if (!centre || cov < 0.6) {
            // Edge: a faint stroke glyph, never over a solid cell.
            if (state[i] === 2) continue;
            mark(i);
            state[i] = 1;
            const f = Math.min(1, fog + 0.55 - 0.45 * cov);
            const o = i * 6;
            colour[o + 3] = fogged(cr, f, 0);
            colour[o + 4] = fogged(cg, f, 1);
            colour[o + 5] = fogged(cb, f, 2);
            const set = cov >= 0.5 ? ":;" : ".',`";
            glyph[i] = set.charCodeAt(Math.floor(hash(m.id, c, r) * set.length) % set.length);
            spark[i] = 0;
            continue;
          }

          // Solid: a filled block with a glyph whose colour depends on the kind.
          if (kind === SHINE) {
            const k = 1 - 0.4 * T.shimmer + T.shimmer * Math.sin(2.2 * t + 9 * cu + 6 * cv + 2 * m.heading);
            cr *= k;
            cg *= k;
            cb *= k;
          }
          const fr = fogged(cr, fog, 0),
            fg = fogged(cg, fog, 1),
            fb = fogged(cb, fog, 2);
          let gr: number, gg: number, gb: number;
          if (kind === DARK) {
            gr = fr * 1.7 + 34;
            gg = fg * 1.7 + 30;
            gb = fb * 1.7 + 30;
          } else if (kind === FUR) {
            gr = fr * 1.6 + 44;
            gg = fg * 1.6 + 40;
            gb = fb * 1.6 + 36;
          } else if (kind === LIGHT) {
            gr = fr * 0.4;
            gg = fg * 0.4;
            gb = fb * 0.4;
          } else {
            gr = fr * 0.42;
            gg = fg * 0.42;
            gb = fb * 0.42;
          }

          // Stable per moth and per place on its body, so it does not flicker.
          const lu = Math.round((cu * m.span) / cw),
            lv = Math.round((cv * m.span) / ch);
          const hv = hash(m.id, lu + 1000, lv + 1000);
          let ch_: number;
          if (kind === PLAIN || kind === SHINE) {
            const lum = (0.299 * fr + 0.587 * fg + 0.114 * fb) / 255;
            const idx = clamp(Math.floor((1 - lum) * (RAMP.length - 1)) + Math.floor(hv * 3) - 1, 0, RAMP.length - 1);
            ch_ = RAMP.charCodeAt(idx);
          } else {
            const g = glyphs || DEFAULT_GLYPHS[kind];
            ch_ = g.charCodeAt(Math.floor(hv * g.length) % g.length);
          }

          mark(i);
          state[i] = 2;
          const o = i * 6;
          colour[o] = fr;
          colour[o + 1] = fg;
          colour[o + 2] = fb;
          colour[o + 3] = gr;
          colour[o + 4] = gg;
          colour[o + 5] = gb;
          glyph[i] = ch_;
          spark[i] = kind === SHINE ? 1 : kind === PLAIN ? 3 : 0;
        }
      }

      // Feathery antennae: lines with a little wobble, and barbs when large.
      const fogA = fog;
      for (const side of [-1, 1]) {
        const wob = 0.01 * Math.sin(t * 3 + m.id);
        const a = [0.17, 0.014 * side],
          b = [0.36, (0.13 + wob) * side];
        line(m, cos, sin, a[0], a[1], b[0], b[1], 214, 170, 130, fogA);
        if (m.span > 70) {
          for (const f of [0.35, 0.6, 0.85]) {
            const pu = a[0] + (b[0] - a[0]) * f,
              pv = a[1] + (b[1] - a[1]) * f;
            line(m, cos, sin, pu, pv, pu - 0.03, pv + 0.035 * side, 214, 170, 130, fogA);
          }
        }
      }
    }

    /** A segment drawn as stroke glyphs that follow its angle on screen. */
    function line(
      m: Moth,
      cos: number,
      sin: number,
      u0: number,
      v0: number,
      u1: number,
      v1: number,
      cr: number,
      cg: number,
      cb: number,
      fog: number,
    ) {
      const x0 = m.x + (u0 * cos - v0 * sin) * m.span,
        y0 = m.y + (u0 * sin + v0 * cos) * m.span;
      const x1 = m.x + (u1 * cos - v1 * sin) * m.span,
        y1 = m.y + (u1 * sin + v1 * cos) * m.span;
      const len = Math.hypot(x1 - x0, y1 - y0);
      const steps = Math.max(1, Math.ceil(len / (Math.min(cw, ch) * 0.5)));
      // Screen angle, folded to 0..180, picks the stroke character.
      let ang = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
      if (ang < 0) ang += 180;
      const g = ang < 22.5 || ang >= 157.5 ? "-" : ang < 67.5 ? "\\" : ang < 112.5 ? "|" : "/";
      const code = g.charCodeAt(0);
      for (let s = 0; s <= steps; s++) {
        const x = x0 + ((x1 - x0) * s) / steps,
          y = y0 + ((y1 - y0) * s) / steps;
        const c = Math.floor(x / cw),
          r = Math.floor(y / ch);
        if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
        const i = r * cols + c;
        if (state[i] === 2) continue;
        mark(i);
        state[i] = 1;
        const o = i * 6;
        colour[o + 3] = fogged(cr, fog, 0);
        colour[o + 4] = fogged(cg, fog, 1);
        colour[o + 5] = fogged(cb, fog, 2);
        glyph[i] = code;
        spark[i] = 0;
      }
    }

    const styles = new Map<number, string>();
    function rgb(r: number, g: number, b: number) {
      const R = clamp(Math.round(r), 0, 255),
        G = clamp(Math.round(g), 0, 255),
        B = clamp(Math.round(b), 0, 255);
      const key = (R << 16) | (G << 8) | B;
      let s = styles.get(key);
      if (!s) {
        s = `rgb(${R},${G},${B})`;
        if (styles.size > 6000) styles.clear();
        styles.set(key, s);
      }
      return s;
    }

    const chars = new Map<number, string>();
    const charOf = (code: number) => {
      let s = chars.get(code);
      if (!s) chars.set(code, (s = String.fromCharCode(code)));
      return s;
    };

    function draw() {
      ctx!.setTransform(1, 0, 0, 1, 0, 0);
      if (bg) ctx!.drawImage(bg, 0, 0);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);

      for (const m of moths) rasteriseMoth(m);

      // Trail: small squares in six alpha steps, under the moths.
      const sq = Math.max(2, Math.round(0.19 * cw));
      for (let i = 0; i < energy.length; i++) {
        const e = energy[i];
        if (e < 0.03 || state[i] === 2) continue;
        const stepN = Math.min(6, Math.ceil(e * 6));
        const tw = 0.75 + 0.25 * Math.sin(5 * t + hash(i, 7) * 40);
        ctx!.fillStyle = `rgba(${TRAIL_RGB[0]},${TRAIL_RGB[1]},${TRAIL_RGB[2]},${((0.85 * stepN) / 6) * tw})`;
        const c = i % cols,
          r = (i / cols) | 0;
        const s = e > 0.6 ? sq + 1 : sq;
        ctx!.fillRect(c * cw + cw * 0.5 - s / 2, r * ch + ch * 0.6 - s / 2, s, s);
      }

      // Cells.
      ctx!.font = `600 ${Math.round(ch * 0.74)}px ${family}`;
      ctx!.textAlign = "center";
      ctx!.textBaseline = "middle";
      const flick = Math.floor(t * 6);
      const sparkTick = Math.floor(t * 2.4);
      for (let n = 0; n < nTouched; n++) {
        const i = touched[n];
        const c = i % cols,
          r = (i / cols) | 0;
        const x = c * cw,
          y = r * ch;
        const o = i * 6;
        const k = 1 + 0.03 * (hash(i, flick, 3) * 2 - 1);
        if (state[i] === 2) {
          ctx!.fillStyle = rgb(colour[o] * k, colour[o + 1] * k, colour[o + 2] * k);
          ctx!.fillRect(x + 1, y + 1, cw - 1, ch - 1);
        }
        let gr = colour[o + 3] * k,
          gg = colour[o + 4] * k,
          gb = colour[o + 5] * k;
        if (spark[i] && hash(i, sparkTick, 11) < T.sparkle / spark[i]) {
          const pick = hash(i, sparkTick, 17);
          if (pick < 0.34) [gr, gg, gb] = [255, 255, 255];
          else if (pick < 0.67) [gr, gg, gb] = [205, 228, 255];
          else [gr, gg, gb] = [190, 250, 255];
        }
        ctx!.fillStyle = rgb(gr, gg, gb);
        ctx!.fillText(charOf(glyph[i]), x + cw / 2, y + ch / 2 + 1);
        state[i] = 0;
      }
      nTouched = 0;
    }

    // -------------------------------------------------------------- loop --

    let raf = 0;
    let last = 0;
    let acc = 0;
    let visible = true;
    let running = false;

    function frame(now: number) {
      raf = 0;
      if (!running) return;
      const dt = Math.min(0.1, last ? (now - last) / 1000 : STEP);
      last = now;
      acc += dt;
      let steps = 0;
      while (acc >= STEP && steps < 4) {
        step(STEP);
        acc -= STEP;
        steps++;
      }
      if (steps === 4) acc = 0;
      draw();
      raf = requestAnimationFrame(frame);
    }

    function start() {
      if (running || reduced.matches || !visible || document.hidden) return;
      running = true;
      last = 0;
      raf = requestAnimationFrame(frame);
    }
    function stop() {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }

    /** Reduced motion: let the flock settle silently, then draw one frame. */
    function still() {
      for (let s = 0; s < 240; s++) step(STEP);
      draw();
    }

    function refresh() {
      if (reduced.matches) {
        stop();
        still();
      } else start();
    }

    resize();
    // The glyph font has to be ready before a still is drawn, or the single
    // frame there will ever be uses the fallback.
    const fontReady = document.fonts?.load ? document.fonts.load(`600 16px ${family}`).catch(() => undefined) : Promise.resolve();
    void fontReady.then(() => {
      family = getComputedStyle(canvas).fontFamily || family;
      refresh();
    });

    const ro = new ResizeObserver(() => {
      resize();
      if (reduced.matches) still();
    });
    ro.observe(canvas);

    // Only an explicit "not intersecting" pauses: some embedded browsers
    // never deliver the first callback at all.
    const io = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]?.isIntersecting ?? true;
      if (visible) start();
      else stop();
    });
    io.observe(canvas);

    const onVisibility = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", onVisibility);
    const onMotion = () => refresh();
    reduced.addEventListener("change", onMotion);

    /*
     * Clicks on empty space scatter the moths. The canvas sits under the
     * page, so the listener is on the window and ignores anything you can
     * actually use - the composer, buttons, links, menus.
     */
    const onPointer = (e: PointerEvent) => {
      if (reduced.matches || e.button !== 0) return;
      const target = e.target as Element | null;
      if (target?.closest("a, button, input, textarea, select, label, form, [role], .card, .nav, .sheet")) return;
      const rect = canvas.getBoundingClientRect();
      scatter(e.clientX - rect.left, e.clientY - rect.top);
    };
    window.addEventListener("pointerdown", onPointer);

    return () => {
      stop();
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      reduced.removeEventListener("change", onMotion);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, []);

  return (
    <>
      <canvas ref={ref} className={className} aria-hidden="true" style={{ fontFamily: 'var(--font-geist-mono), ui-monospace, Menlo, monospace' }} />
      <p className="moth-hint" aria-hidden="true">
        click to scatter
      </p>
    </>
  );
}
