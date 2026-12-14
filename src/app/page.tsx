import Image from "next/image";
import Link from "next/link";
import type { Metadata, Viewport } from "next";

import { HeroComposer } from "@/modules/home/ui/components/hero-composer";
import { HeroShaders } from "@/modules/home/ui/components/hero-shaders";
import { HeroNavActions } from "@/modules/home/ui/components/hero-nav-actions";
import { OperatorHomeActivity } from "@/modules/operator/ui/home-activity";

/**
 * Pixe landing hero.
 *
 * A single full-viewport composition scaled from a measured 1560x1008 frame via
 * a --u unit. The CSS lives next to the numbers it was measured against on
 * purpose: the toolbar geometry depends on exact sub-pixel offsets, and it is
 * far too easy to change one of them without seeing what it was derived from.
 *
 * Three distinct responsive architectures, not one fluid layout:
 *   desktop  - unit-scaled frame, toolbar's right cluster positioned absolutely
 *   tablet   - fluid, --u drops to 1px, right cluster becomes a single flex row
 *   compact  - toolbar stacks, nav collapses to a CSS-only burger
 *
 * The interactive parts (auth buttons, composer) are client components so this
 * can stay a server component and keep its metadata.
 */

export const metadata: Metadata = {
  title: "Pixe — Describe it. Pixe builds it.",
  description:
    "Pixe turns a description into a working app, a website, or a commit on your own repo — running on your own models.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

/**
 * Adds the entrance class before first paint, then tears it down so the
 * animations can never re-run. Rendered as a real <script> element (not via
 * innerHTML, where it would never execute) so it runs during parse.
 */
const BOOT_JS = `
(function () {
  /*
   * The light/dark choice (src/modules/home/ui/landing-theme.ts), applied here
   * during parse so a dark page never paints white first.
   */
  try {
    if (localStorage.getItem("pixe:landing-theme") === "dark") {
      document.documentElement.setAttribute("data-landing-theme", "dark");
    }
  } catch (e) {}
  /*
   * Only Chromium can run an SVG filter inside backdrop-filter, which is
   * what bends the moths behind the dark theme's glass. Elsewhere the glass
   * is plain frosted blur.
   */
  if (navigator.userAgent.indexOf("Chrome/") !== -1) {
    document.documentElement.classList.add("liquid");
  }
  try {
    if (!matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
    var root = document.documentElement;
    root.classList.add("anim");
    var done = function () { root.classList.remove("anim"); };
    var timer = setTimeout(done, 2600);
    document.addEventListener("animationend", function (e) {
      if (e.target instanceof Element && e.target.hasAttribute("data-last")) {
        clearTimeout(timer);
        done();
      }
    }, true);
  } catch (e) {}
})();
`;

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,100..900&display=block');

/*
 * Scoped to .stage deliberately. This used to be a bare "*" reset, which also
 * applied to everything Radix and Clerk portal into <body> - the model settings
 * dialog lost its borders, backgrounds and button padding, because
 * "button { background: none; border: 0 }" hit it too.
 *
 * Wrapped in :where() so the scoping costs no specificity. Plain ".stage button"
 * would score higher than ".chip" and strip the pills off the mode buttons.
 */
:where(.stage, .stage *, .stage *::before, .stage *::after) {
  box-sizing: border-box; margin: 0; padding: 0;
}
:where(.stage) :where(button, input, textarea) {
  font: inherit; color: inherit; background: none; border: 0;
}
:where(.stage) :where(img, svg) { display: block }

:root {
  --u: min(0.06410256vw, 0.12400794vh);
  --vu: 0.09920635vh;
  --inset-top: 41;
  --inset-bottom: 106;

  --font-text: Inter, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --font-display: Inter, var(--font-text);

  --mark: 34; --brand-gap: 12; --brand-fs: 18.49;
  --cta-y: 42; --cta-w: 140; --cta-h: 43; --cta-r: 12; --cta-fs: 15.70; --cta-dy: 2;

  --hero-gap: 51;
  --h1-fs: 36.25; --display-ls: 0.0018em;
  --nav-ls: -0.0115em; --brand-ls: -0.0154em; --cta-ls: -0.0127em; --body-ls: 0.007em;
  --label-ls: normal; --model-ls: normal; --proof-ls: 0.0065em;

  --w-regular: 400; --w-display-wght: 410; --w-medium: 500; --w-semibold: 600;
  --w-display: var(--w-display-wght); --w-nav: 400; --w-brand: 500; --w-cta: 520;
  --w-body: var(--w-regular); --w-label: var(--w-medium);
  --w-model: var(--w-regular); --w-proof: 480;

  --card-w: 708; --card-h: 112; --card-r: 22;
  --ph-fs: 13.5;
  --chip-h: 25; --chip-r: 7; --chip-fs: 8.8;
  --son-fs: 9.8; --chev-gap: 5.4;
  --send-d: 29;

  --by-fs: 14.01; --logo-fs: 17; --logo-gap: 48;

  /*
   * The shader backdrop is near-white, so the hero runs dark-on-light. The
   * composer stays dark on purpose: it is the one thing you act on, and a dark
   * panel on light grey reads as the focal point rather than as a leftover.
   */
  --stage-bg: #EFEFEF;
  --ink: #111827;
  --ink-soft: #4b5563;

  --e-primary: cubic-bezier(.16, 1, .3, 1);
  --e-soft: cubic-bezier(.22, 1, .36, 1);
}

@supports (height: 100dvh) {
  :root {
    --u: min(0.06410256vw, 0.12400794dvh);
    --vu: 0.09920635dvh;
  }
}

@media (min-width: 1561px) {
  :root { --inset-top: 27; --inset-bottom: 74 }
}

.stage :focus-visible { outline: 2px solid #F8B285; outline-offset: 3px; border-radius: 4px }

/* ---------------------------------------------------------------- stage -- */

/*
 * Everything this page needs lives here, never on html or body.
 *
 * Two reasons, both found the hard way. Radix and Clerk portal their dialogs
 * onto <body>, so "body { color: var(--ink) }" - near-black, meant for this
 * light hero - out-cascaded the app's dark "text-foreground" and made the
 * Settings dialog unreadable. And a <style> rendered by a page outlives that
 * page across a client-side navigation, so "body { background: #EFEFEF }"
 * followed you into a project and left the whole dark app on a light ground.
 *
 * body needs no overflow:hidden either: .stage is fixed and holds the entire
 * page, so there is nothing in flow to scroll.
 */
.stage {
  position: fixed; inset: 0; overflow: hidden; background: var(--stage-bg);
  color: var(--ink);
  font-family: var(--font-text);
  font-synthesis: none;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: geometricPrecision;
}

.stage-shader {
  position: absolute; inset: 0;
  width: 100%; height: 100%;
  z-index: 0;
  pointer-events: none;
}

.frame {
  position: absolute; inset: 0; z-index: 1;
  display: flex; flex-direction: column;
  padding: calc(var(--inset-top) * var(--vu)) calc(225 * var(--u)) calc(var(--inset-bottom) * var(--vu));
}

#menu { display: none }

/* ------------------------------------------------------------------ nav -- */

.nav {
  position: relative;
  flex: none;
  height: calc(43 * var(--u));
  display: flex; align-items: center; justify-content: space-between;
}

.brand {
  display: inline-flex; align-items: center;
  gap: calc(var(--brand-gap) * var(--u));
  text-decoration: none; color: var(--ink);
}

.brand .mark {
  width: calc(var(--mark) * var(--u));
  height: calc(var(--mark) * var(--u));
}

.brand .word {
  font-family: var(--font-display);
  font-size: calc(var(--brand-fs) * var(--u));
  font-weight: var(--w-brand);
  letter-spacing: var(--brand-ls);
  font-variation-settings: "opsz" 32;
  transform: translateY(calc(1 * var(--u)));
  white-space: nowrap;
}


.nav-actions {
  align-self: flex-start;
  margin-top: calc((var(--cta-y) - var(--inset-top)) * var(--u));
  display: inline-flex; align-items: center;
  gap: calc(10 * var(--u));
}

/* Holds the nav's height for the frame before the auth buttons mount. */
.nav-actions-hold {
  display: block;
  height: calc(var(--cta-h) * var(--u));
}

.cta, .ghost-btn {
  height: calc(var(--cta-h) * var(--u));
  border-radius: calc(var(--cta-r) * var(--u));
  padding: 0 calc(20 * var(--u));
  font-family: var(--font-text);
  font-size: calc(var(--cta-fs) * var(--u));
  font-weight: var(--w-cta);
  letter-spacing: var(--cta-ls);
  color: #fff;
  display: inline-flex; align-items: center; justify-content: center;
  white-space: nowrap;
  cursor: pointer;
  transition: filter .18s ease, background .18s ease;
}

.cta {
  min-width: calc(var(--cta-w) * var(--u));
  background: linear-gradient(180deg, #3d3d3f 0%, #1d1d20 100%);
  box-shadow: inset 0 calc(1 * var(--u)) 0 rgba(255, 255, 255, .10),
              0 calc(2 * var(--u)) calc(14 * var(--u)) rgba(0, 0, 0, .28);
}

/* White pill on the light backdrop; the solid .cta beside it stays dark. */
.ghost-btn {
  color: var(--ink);
  background: #ffffff;
  box-shadow: 0 calc(2 * var(--u)) calc(8 * var(--u)) rgba(0, 0, 0, .08);
}

/*
 * Settings sits next to the avatar, so it is a round icon at the avatar's
 * size. A pill reading "Settings" was wider than everything else in the nav
 * and pulled the eye to the least important control there.
 */
.icon-btn {
  display: grid; place-items: center;
  width: calc(34 * var(--u)); height: calc(34 * var(--u));
  border: 0; border-radius: 50%; padding: 0;
  cursor: pointer;
  color: var(--ink);
  background: #ffffff;
  box-shadow: 0 calc(2 * var(--u)) calc(8 * var(--u)) rgba(0, 0, 0, .08);
  transition: box-shadow .15s ease, transform .15s ease;
}
.icon-btn svg {
  width: calc(17 * var(--u)); height: calc(17 * var(--u));
  display: block;
}
.icon-btn:hover { box-shadow: 0 calc(4 * var(--u)) calc(16 * var(--u)) rgba(0, 0, 0, .14) }
.icon-btn:active { transform: translateY(1px) }
.icon-btn:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px }

.cta span, .ghost-btn span { transform: translateY(calc(var(--cta-dy) * var(--u))) }

.cta:hover { filter: brightness(1.16) }
.ghost-btn:hover { box-shadow: 0 calc(4 * var(--u)) calc(16 * var(--u)) rgba(0, 0, 0, .12) }
.cta:active, .ghost-btn:active { transform: translateY(1px) }

/* ----------------------------------------------------------------- hero -- */

.hero {
  flex: 1;
  display: flex; flex-direction: column;
  align-items: center; justify-content: center;
  gap: calc(var(--hero-gap) * var(--vu));
  padding-bottom: calc(4 * var(--vu));
}
.hero:has([aria-label="Operator activity"]) { gap: clamp(14px, 3.5vh, 38px); }

.h1 {
  font-family: var(--font-display);
  font-size: calc(var(--h1-fs) * var(--u));
  font-weight: var(--w-display);
  line-height: 1.10;
  letter-spacing: var(--display-ls);
  color: var(--ink);
  text-align: center;
  font-variation-settings: "opsz" 32;
}

/* ------------------------------------------------------------- composer -- */

/*
 * A flex column so the card can grow for repo mode and attachment chips.
 * Horizontal padding is uniform, so the text and the mode row share one left
 * edge - the reference had them 8u apart, which just read as a misalignment.
 */
.card {
  position: relative;
  display: flex; flex-direction: column;
  gap: calc(10 * var(--u));
  width: calc(var(--card-w) * var(--u));
  min-height: calc(var(--card-h) * var(--u));
  padding: calc(20 * var(--u)) calc(18 * var(--u)) calc(14 * var(--u));
  border-radius: calc(var(--card-r) * var(--u));
  margin-right: calc(3 * var(--u));
  background: rgba(41, 41, 43, .955);
  -webkit-backdrop-filter: blur(calc(26 * var(--u))) saturate(112%);
  backdrop-filter: blur(calc(26 * var(--u))) saturate(112%);
  box-shadow: inset 0 0 0 1px rgba(214, 228, 255, .14),
              0 calc(22 * var(--u)) calc(60 * var(--u)) rgba(0, 0, 0, .30);
  transition: box-shadow .18s ease;
}

.card:focus-within {
  box-shadow: inset 0 0 0 1px rgba(214, 228, 255, .26),
              0 calc(22 * var(--u)) calc(60 * var(--u)) rgba(0, 0, 0, .34);
}

.composer-body {
  flex: 1;
  display: flex; flex-direction: column;
  gap: calc(8 * var(--u));
}

.composer-input {
  width: 100%;
  resize: none;
  outline: none;
  color: #fff;
  font-family: var(--font-text);
  font-size: calc(var(--ph-fs) * var(--u));
  font-weight: var(--w-body);
  line-height: 1.45;
  letter-spacing: var(--body-ls);
}

.composer-input::placeholder { color: #8B8C8E }
.composer-input:disabled { opacity: .6 }

/*
 * The generic focus ring drew a hard orange box around the whole textarea, and
 * the textarea kept a scrollbar - visible as up/down arrows - even when the
 * text fit. Focus is shown on the card instead, which is what the control
 * actually is; the arrows go with the scrollbar.
 */
.composer-input:focus,
.composer-input:focus-visible,
.repo-inline input:focus,
.repo-inline input:focus-visible { outline: none }

.composer-input { scrollbar-width: none }
.composer-input::-webkit-scrollbar { width: 0; height: 0; display: none }

/*
 * The repo URL used to be a second full-width line under the prompt, which read
 * as two input boxes stacked in one card. It lives in the toolbar now, so the
 * prompt area is a single field.
 */
.repo-inline {
  display: inline-flex; align-items: center;
  gap: calc(5 * var(--u));
  flex: 0 1 calc(215 * var(--u));
  min-width: calc(90 * var(--u));
  color: #8B8C8E;
  transition: color .16s ease;
}

.repo-inline:hover, .repo-inline:focus-within { color: #c8c8cb }
.repo-inline svg { width: calc(11 * var(--u)); height: auto; flex: none }

.repo-inline input {
  flex: 1; min-width: 0;
  outline: none;
  color: #c8c8cb;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: calc(10 * var(--u));
  line-height: 1;
  text-overflow: ellipsis;
}

.repo-inline input::placeholder { color: #75767A }
.repo-inline input:disabled { opacity: .6 }

.attached {
  display: flex; flex-wrap: wrap; align-items: center;
  gap: calc(7 * var(--u));
  list-style: none;
}

/* A preview big enough to recognise, rather than a filename. */
.attached-tile {
  position: relative;
  width: calc(64 * var(--u));
  height: calc(64 * var(--u));
  flex: none;
}

.attached-open {
  display: block;
  width: 100%; height: 100%;
  padding: 0;
  border-radius: calc(10 * var(--u));
  overflow: hidden;
  cursor: zoom-in;
  background: rgba(255, 255, 255, .06);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .14);
  transition: box-shadow .16s ease;
}

.attached-open:hover { box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .34) }
.attached-open img { width: 100%; height: 100%; object-fit: cover }

.attached-remove {
  position: absolute;
  top: calc(-5 * var(--u));
  right: calc(-5 * var(--u));
  width: calc(17 * var(--u));
  height: calc(17 * var(--u));
  border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: calc(12 * var(--u));
  line-height: 1;
  color: #e8e8ea;
  background: #3a3a3d;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, .5);
  cursor: pointer;
  opacity: 0;
  transition: opacity .16s ease, background .16s ease;
}

.attached-tile:hover .attached-remove,
.attached-remove:focus-visible { opacity: 1 }
.attached-remove:hover { background: #55555a }

.lightbox {
  position: fixed; inset: 0;
  z-index: 50;
  display: flex; align-items: center; justify-content: center;
  padding: calc(40 * var(--u));
  background: rgba(0, 0, 0, .82);
  -webkit-backdrop-filter: blur(calc(8 * var(--u)));
  backdrop-filter: blur(calc(8 * var(--u)));
  cursor: zoom-out;
  animation: lightbox-in .16s ease both;
}

.lightbox img {
  max-width: 92%;
  max-height: 88%;
  object-fit: contain;
  border-radius: calc(12 * var(--u));
  box-shadow: 0 calc(24 * var(--u)) calc(70 * var(--u)) rgba(0, 0, 0, .55);
  cursor: default;
}

.lightbox-close {
  position: absolute;
  top: calc(18 * var(--u));
  right: calc(22 * var(--u));
  width: calc(32 * var(--u));
  height: calc(32 * var(--u));
  border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: calc(20 * var(--u));
  line-height: 1;
  color: #e8e8ea;
  background: rgba(255, 255, 255, .10);
  cursor: pointer;
  transition: background .16s ease;
}

.lightbox-close:hover { background: rgba(255, 255, 255, .20) }

@keyframes lightbox-in {
  from { opacity: 0 }
  to { opacity: 1 }
}

.attached-item {
  display: inline-flex; align-items: center;
  gap: calc(5 * var(--u));
  max-width: calc(190 * var(--u));
  height: calc(20 * var(--u));
  padding: 0 calc(4 * var(--u)) 0 calc(6 * var(--u));
  border-radius: calc(6 * var(--u));
  background: rgba(255, 255, 255, .07);
  font-size: calc(8.2 * var(--u));
  color: #b9babd;
}

.attached-item > svg { width: calc(9.5 * var(--u)); height: auto; flex: none; opacity: .8 }

.attached-thumb {
  width: calc(13 * var(--u)); height: calc(13 * var(--u));
  border-radius: calc(3 * var(--u));
  object-fit: cover;
  flex: none;
}

.attached-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }

/* Marks a document as searched rather than pasted, so the difference is
   visible at the point of attaching it. */
.attached-tag {
  flex: none;
  font-size: calc(9 * var(--u));
  letter-spacing: .04em;
  text-transform: uppercase;
  opacity: .5;
}

.attached-x {
  flex: none;
  width: calc(13 * var(--u)); height: calc(13 * var(--u));
  border-radius: calc(4 * var(--u));
  display: inline-flex; align-items: center; justify-content: center;
  font-size: calc(11 * var(--u));
  line-height: 1;
  color: #8B8C8E;
  cursor: pointer;
}

.attached-x:hover { color: #fff; background: rgba(255, 255, 255, .12) }

/*
 * One flex row, everything on a shared centre line. The reference pinned these
 * absolutely and let the send circle hang below the chip row, which up close
 * read as three controls that had missed each other.
 */
.tools {
  position: relative;
  flex: none;
  display: flex; align-items: center;
  gap: calc(12 * var(--u));
}

.chips { display: flex; align-items: center; gap: calc(2 * var(--u)) }

/* Text, not buttons: no border, no gradient, and a tint only when selected. */
.chip {
  height: calc(var(--chip-h) * var(--u));
  padding: 0 calc(10 * var(--u));
  border-radius: calc(var(--chip-r) * var(--u));
  font-family: var(--font-text);
  font-size: calc(var(--chip-fs) * var(--u));
  font-weight: var(--w-label);
  letter-spacing: var(--label-ls);
  line-height: 1;
  color: #8B8C8E;
  display: inline-flex; align-items: center;
  white-space: nowrap;
  cursor: pointer;
  background: none;
  transition: color .16s ease, background .16s ease;
}

.chip:hover { color: #d4d5d8; background: rgba(255, 255, 255, .06) }
.chip-on, .chip-on:hover { color: #fff; background: rgba(255, 255, 255, .11) }
.chip:disabled { opacity: .55; cursor: default }

/* Fast / Polished: a second group, set apart from the modes by a hairline. */
.chips.speed { padding-left: calc(12 * var(--u)); border-left: 1px solid rgba(255, 255, 255, .08) }
.quota { font-size: calc(10.5 * var(--u)); color: #8B8C8E; white-space: nowrap }
@media (max-width: 640px) { .quota { display: none } }

.right {
  margin-left: auto;
  display: flex; align-items: center;
  gap: calc(12 * var(--u));
}

.model {
  font-family: var(--font-text);
  font-size: calc(var(--son-fs) * var(--u));
  font-weight: var(--w-model);
  letter-spacing: var(--model-ls);
  line-height: 1;
  color: #98999C;
  display: inline-flex; align-items: center;
  gap: calc(var(--chev-gap) * var(--u));
  max-width: calc(130 * var(--u));
  overflow: hidden;
  white-space: nowrap;
  cursor: pointer;
  transition: color .16s ease;
}

.model:hover { color: #fff }
.model svg { width: calc(6.8 * var(--u)); height: auto; flex: none }

.attach-wrap { position: relative; display: flex; align-items: center }

.attach {
  display: flex; align-items: center; justify-content: center;
  color: #A9AAAD;
  cursor: pointer;
  transition: color .16s ease;
}

.attach:hover:not(:disabled) { color: #fff }
.attach:disabled { opacity: .5; cursor: default }
.attach svg { width: calc(16 * var(--u)); height: auto }
.attach .spin { width: calc(15 * var(--u)); animation: spin .8s linear infinite }

.mic {
  display: flex; align-items: center; justify-content: center;
  color: #A9AAAD;
  cursor: pointer;
  transition: color .16s ease;
}

.mic:hover:not(:disabled) { color: #fff }
.mic:disabled { opacity: .5; cursor: default }
.mic svg { width: calc(16 * var(--u)); height: auto }

.mic-on {
  color: #F49D70;
  animation: mic-pulse 1.4s ease-in-out infinite;
}

@keyframes mic-pulse {
  0%, 100% { opacity: 1 }
  50% { opacity: .45 }
}

/* Opens upward: the card sits low enough that a downward menu leaves the frame. */
.attach-menu {
  position: absolute;
  bottom: calc(28 * var(--u));
  right: 0;
  z-index: 3;
  width: calc(208 * var(--u));
  padding: calc(6 * var(--u));
  display: flex; flex-direction: column; gap: calc(4 * var(--u));
  border-radius: calc(10 * var(--u));
  background: rgba(30, 30, 33, .97);
  border: 1px solid rgba(255, 255, 255, .12);
  box-shadow: 0 calc(10 * var(--u)) calc(30 * var(--u)) rgba(0, 0, 0, .45);
}

.attach-action {
  display: flex; align-items: center;
  gap: calc(8 * var(--u));
  height: calc(26 * var(--u));
  padding: 0 calc(8 * var(--u));
  border-radius: calc(6 * var(--u));
  font-size: calc(9.4 * var(--u));
  color: #d4d5d8;
  text-align: left;
  cursor: pointer;
}

.attach-action:hover { background: rgba(255, 255, 255, .10); color: #fff }
.attach-action > svg { width: calc(12 * var(--u)); height: auto; flex: none; opacity: .85 }
.attach-action > span { flex: 1; min-width: 0 }

.attach-action kbd {
  font-family: var(--font-text);
  font-size: calc(8 * var(--u));
  color: #75767A;
}

.attach-chevron { width: calc(5 * var(--u)) !important; opacity: .7 }

.attach-connectors {
  display: flex; flex-direction: column;
  gap: calc(4 * var(--u));
  padding: calc(4 * var(--u)) 0 calc(2 * var(--u));
  margin: 0 calc(2 * var(--u));
  border-top: 1px solid rgba(255, 255, 255, .08);
}

.attach-note {
  padding: 0 calc(8 * var(--u)) calc(2 * var(--u));
  font-size: calc(8.2 * var(--u));
  color: #75767A;
}

/* While a file is over the card, so the drop target is obvious. */
.card-drop {
  box-shadow: inset 0 0 0 1px rgba(244, 157, 112, .55),
              0 calc(22 * var(--u)) calc(60 * var(--u)) rgba(0, 0, 0, .34);
}

.attach-link { display: flex; gap: calc(4 * var(--u)) }

.attach-link input {
  flex: 1; min-width: 0;
  height: calc(24 * var(--u));
  padding: 0 calc(8 * var(--u));
  border-radius: calc(6 * var(--u));
  background: rgba(255, 255, 255, .07);
  border: 1px solid rgba(255, 255, 255, .10);
  font-size: calc(9 * var(--u));
  color: #fff;
  outline: none;
}

.attach-link input::placeholder { color: #75767A }

.attach-link button {
  flex: none;
  padding: 0 calc(9 * var(--u));
  border-radius: calc(6 * var(--u));
  background: rgba(255, 255, 255, .14);
  font-size: calc(9 * var(--u));
  color: #fff;
  cursor: pointer;
}

.attach-link button:hover { background: rgba(255, 255, 255, .22) }

.send {
  flex: none;
  width: calc(var(--send-d) * var(--u));
  height: calc(var(--send-d) * var(--u));
  border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  background: linear-gradient(163deg, #FBBC94 0%, #F49D70 46%, #E88654 100%);
  box-shadow: 0 calc(3 * var(--u)) calc(12 * var(--u)) rgba(210, 110, 60, .34);
  cursor: pointer;
  transition: filter .18s ease, transform .12s ease, opacity .18s ease;
}

.send svg { width: calc(10.5 * var(--u)); height: auto }
.send:hover:not(:disabled) { filter: brightness(1.07) }
.send:active:not(:disabled) { transform: scale(.95) }

.send:disabled {
  cursor: default;
  opacity: .45;
  background: linear-gradient(163deg, #6a6a6d 0%, #58585b 100%);
  box-shadow: none;
}

.send .spin { width: calc(15 * var(--u)); animation: spin .8s linear infinite }
@keyframes spin { to { transform: rotate(360deg) } }

/* ---------------------------------------------------------------- proof -- */

.proof {
  flex: none;
  display: flex; flex-direction: column; align-items: center;
  gap: calc(52.3 * var(--vu));
}

.by {
  font-family: var(--font-display);
  font-size: calc(var(--by-fs) * var(--u));
  font-weight: var(--w-proof);
  letter-spacing: var(--proof-ls);
  color: var(--ink-soft);
  font-variation-settings: "opsz" 32;
  white-space: nowrap;
  /* 14.01 * 1.12 = 15.7u tall, so the box bottom plus the 52.3u gap lands the
     logo row on its measured top. The default line-height overshoots by ~5u. */
  line-height: 1.12;
}

.logos { display: flex; align-items: center; gap: calc(var(--logo-gap) * var(--u)) }

.logos span {
  font-family: var(--font-display);
  font-size: calc(var(--logo-fs) * var(--u));
  font-weight: var(--w-medium);
  letter-spacing: -0.02em;
  line-height: 1.2;
  color: var(--ink);
  white-space: nowrap;
  font-variation-settings: "opsz" 32;
}

/* ---------------------------------------------------------- dark theme -- */

/*
 * The same page, dark: set by the sun/moon toggle in the nav, through
 * data-landing-theme on <html>. The ink variables carry most of it; what
 * remains are the light surfaces - the round nav buttons, the sign-up pill,
 * the mobile menu - which become dark panels with a hairline edge, and the
 * solid sign-in button, which inverts so it still stands out. The composer
 * was dark already; on a dark ground it only needs a firmer edge.
 */
:root[data-landing-theme="dark"] .stage {
  /*
   * The moth field (moth-field.tsx): a near-black grid the moths fly across,
   * with every floating surface made of frosted glass so they show through,
   * blurred. Edge strength .55, as in the brief the look came from.
   */
  --stage-bg: #06070c;
  --ink: #e8ebf7;
  --ink-soft: rgba(232, 235, 247, .72);
  --glass-edge: rgba(255, 255, 255, .077);
  --glass-rim: rgba(255, 255, 255, .176);
  --glass-rim-low: rgba(255, 255, 255, .044);
  --glass-glow: rgba(140, 170, 255, .07);
  --glass-shadow: 0 16px 48px rgba(0, 0, 0, .55), 0 2px 8px rgba(0, 0, 0, .4);
  color-scheme: dark;
}

/*
 * The glass. Mostly clear, so the moths show through blurred; a faint dark
 * base under it keeps the composer's text readable when a bright wing passes
 * right behind it, which a fully clear pane did not.
 */
:root[data-landing-theme="dark"] .icon-btn,
:root[data-landing-theme="dark"] .ghost-btn,
:root[data-landing-theme="dark"] .burger,
:root[data-landing-theme="dark"] .sheet .panel,
:root[data-landing-theme="dark"] .card {
  color: var(--ink);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, .05), transparent 48%),
    linear-gradient(135deg, rgba(255, 255, 255, .05), rgba(255, 255, 255, .015)),
    rgba(8, 10, 18, .38);
  box-shadow: inset 0 0 0 1px var(--glass-edge),
              inset 1px 1px 0 var(--glass-rim),
              inset -1px -1px 0 var(--glass-rim-low),
              inset 0 0 24px var(--glass-glow),
              var(--glass-shadow);
  -webkit-backdrop-filter: blur(7px) saturate(180%);
  backdrop-filter: blur(7px) saturate(180%);
  transition: background .4s, box-shadow .4s;
}
/* Chromium bends what is behind it, too. */
:root.liquid[data-landing-theme="dark"] .card {
  backdrop-filter: url(#liquid-glass) blur(7px) saturate(180%);
}
:root[data-landing-theme="dark"] .icon-btn:hover,
:root[data-landing-theme="dark"] .ghost-btn:hover {
  background:
    linear-gradient(180deg, rgba(255, 255, 255, .08), transparent 48%),
    rgba(255, 255, 255, .08);
}

/* Moths flying behind the headline never cost it legibility. */
:root[data-landing-theme="dark"] .h1 {
  text-shadow: 0 0 6px #06070c, 0 0 24px #06070c;
}

.moth-hint {
  position: fixed; left: 14px; bottom: 12px; z-index: 2;
  font: 600 11px/1 var(--font-geist-mono), ui-monospace, Menlo, monospace;
  letter-spacing: .02em;
  color: rgba(232, 235, 247, .4);
  user-select: none; pointer-events: none;
}
@media (max-width: 720px) {
  .moth-hint { bottom: max(22px, calc(env(safe-area-inset-bottom) + 10px)) }
}

:root[data-landing-theme="dark"] .cta {
  color: #111113;
  background: linear-gradient(180deg, #f4f4f6 0%, #d8d8dd 100%);
  box-shadow: 0 calc(2 * var(--u)) calc(14 * var(--u)) rgba(0, 0, 0, .5);
}

:root[data-landing-theme="dark"] .card:focus-within {
  box-shadow: inset 0 0 0 1px rgba(122, 162, 255, .165),
              0 0 0 3px rgba(122, 162, 255, .066),
              inset 1px 1px 0 var(--glass-rim),
              inset 0 0 24px var(--glass-glow),
              var(--glass-shadow);
}

/* A file dragged over the composer still lights its edge orange. */
:root[data-landing-theme="dark"] .card.card-drop {
  box-shadow: inset 0 0 0 1px rgba(244, 157, 112, .6),
              0 calc(22 * var(--u)) calc(60 * var(--u)) rgba(0, 0, 0, .6);
}

/* The toggle's icons: the moon offers dark, the sun offers light. */
.theme-toggle .sun { display: none }
:root[data-landing-theme="dark"] .theme-toggle .sun { display: block }
:root[data-landing-theme="dark"] .theme-toggle .moon { display: none }

/* --------------------------------------------------------- mobile menu -- */

.burger, .sheet { display: none }

.burger {
  width: 38px; height: 38px;
  border-radius: 11px;
  color: var(--ink);
  background: #ffffff;
  box-shadow: 0 2px 8px rgba(0, 0, 0, .08);
  align-items: center; justify-content: center;
  cursor: pointer;
  flex: none;
}

.sheet {
  grid-template-rows: 0fr;
  transition: grid-template-rows .32s cubic-bezier(.4, 0, .2, 1);
}

#menu:checked ~ .sheet { grid-template-rows: 1fr }
.sheet > .clip { overflow: hidden; min-height: 0 }

.sheet .panel {
  margin-top: 12px;
  padding: 14px;
  display: flex; flex-direction: column; gap: 12px;
  background: #ffffff;
  border-radius: 16px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, .14);
}

.sheet .panel a {
  font-size: 15px;
  color: var(--ink);
  text-decoration: none;
  letter-spacing: var(--nav-ls);
}

.sheet .panel .nav-actions {
  display: flex;
  align-self: stretch;
  margin-top: 2px;
  gap: 10px;
}

.sheet .panel .cta,
.sheet .panel .ghost-btn {
  flex: 1;
  min-width: 0;
  height: 40px;
  border-radius: 11px;
  font-size: 15px;
}

/* ------------------------------------------------------------- entrance -- */

@keyframes e-settle-down {
  from { opacity: 0; transform: translateY(calc(-5 * var(--u))) }
  to { opacity: 1; transform: none }
}
@keyframes e-settle-up {
  from { opacity: 0; transform: translateY(calc(6 * var(--u))) }
  to { opacity: 1; transform: none }
}
@keyframes e-mark {
  from { transform: scale(.9) }
  to { transform: none }
}
@keyframes e-focus {
  from { opacity: 0; transform: translateY(calc(14 * var(--u))); filter: blur(calc(6 * var(--u))) }
  to { opacity: 1; transform: none; filter: blur(0) }
}
@keyframes e-panel {
  from { opacity: 0; transform: translateY(calc(18 * var(--u))) scale(.985) }
  to { opacity: 1; transform: none }
}
@keyframes e-populate {
  from { opacity: 0; transform: translateY(calc(4 * var(--u))) }
  to { opacity: 1; transform: none }
}
@keyframes e-send {
  from { transform: scale(.82) }
  to { transform: none }
}

@media (prefers-reduced-motion: no-preference) {
  .anim .brand { animation: e-settle-down .58s var(--e-soft) .06s both }
  .anim .brand .mark { animation: e-mark .62s var(--e-primary) .06s both }


  .anim .nav > .nav-actions { animation: e-settle-down .55s var(--e-soft) .34s both }

  .anim .h1 { animation: e-focus 1s var(--e-primary) .30s both; will-change: transform, opacity }
  .anim .card { animation: e-panel .90s var(--e-primary) .62s both; will-change: transform, opacity }

  .anim .composer-body { animation: e-populate .50s var(--e-soft) .88s both }
  .anim .chips { animation: e-populate .50s var(--e-soft) .94s both }
  .anim .right { animation: e-populate .50s var(--e-soft) 1s both }
  .anim .send { animation: e-send .50s var(--e-primary) 1s both }

  .anim .by { animation: e-settle-up .55s var(--e-soft) 1.08s both }
  .anim .logos > *:nth-child(1) { animation: e-settle-up .55s var(--e-soft) 1.16s both }
  .anim .logos > *:nth-child(2) { animation: e-settle-up .55s var(--e-soft) 1.22s both }
  .anim .logos > *:nth-child(3) { animation: e-settle-up .55s var(--e-soft) 1.28s both }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: .01ms !important;
    animation-delay: 0s !important;
    transition-duration: .01ms !important;
  }
}

/* --------------------------------------------------------------- tablet -- */

@media (min-width: 600px) and (max-width: 1180px) and (min-height: 600px) {
  :root { --u: 1px }

  .frame { padding: clamp(24px, 3.4vh, 44px) clamp(28px, 4.2vw, 60px) clamp(26px, 4.4vh, 56px) }

  .nav { height: auto; gap: clamp(10px, 2vw, 24px) }
  .brand .word { font-size: clamp(15px, 1.9vw, 19px) }
  .brand .mark { width: clamp(26px, 3.4vw, 34px); height: clamp(26px, 3.4vw, 34px) }

  .nav-actions { margin-top: 0; gap: clamp(6px, 1vw, 10px) }

  .cta, .ghost-btn {
    height: clamp(36px, 4.6vh, 43px);
    padding: 0 clamp(11px, 1.5vw, 20px);
    font-size: clamp(12px, 1.4vw, 15.7px);
  }
  .cta { min-width: 0 }
  .icon-btn { width: clamp(28px, 3.4vh, 32px); height: clamp(28px, 3.4vh, 32px) }
  .icon-btn svg { width: 15px; height: 15px }

  .h1 { font-size: clamp(27px, 4.3vw, 44px); line-height: 1.12 }

  .card {
    width: min(100%, clamp(516px, 74vw, 760px));
    min-height: 0;
    margin-right: 0;
    padding: clamp(13px, 1.7vw, 20px) clamp(13px, 1.5vw, 18px) clamp(11px, 1.3vw, 14px);
    border-radius: clamp(15px, 1.9vw, 22px);
    gap: clamp(9px, 1.4vh, 14px);
  }

  .composer-input { font-size: clamp(13px, 1.6vw, 16px) }

  .tools { gap: clamp(8px, 1.1vw, 14px) }
  .chip { height: clamp(26px, 3vh, 30px); padding: 0 clamp(7px, 1vw, 11px); font-size: clamp(9.6px, 1.12vw, 12px) }
  .model { font-size: clamp(9.8px, 1.12vw, 12px); max-width: clamp(90px, 14vw, 150px) }

  .repo-inline { flex: 0 1 clamp(140px, 22vw, 215px) }
  .repo-inline input { font-size: clamp(9.5px, 1.1vw, 12px) }

  .right { gap: clamp(9px, 1.2vw, 14px) }
  .attach svg { width: clamp(15px, 1.8vw, 18px) }
  .attach-menu { bottom: 150%; right: 0; width: 200px }
  .send { width: clamp(28px, 3.1vw, 33px); height: clamp(28px, 3.1vw, 33px) }

  .proof { gap: clamp(15px, 2.5vh, 30px) }
}

/* -------------------------------------------------------------- compact -- */

@media (max-width: 599px), (max-height: 599px) and (max-width: 1180px) {
  :root { --u: 1px }

  .frame {
    padding:
      max(18px, env(safe-area-inset-top))
      max(clamp(18px, 5.2vw, 40px), env(safe-area-inset-right))
      max(20px, env(safe-area-inset-bottom))
      max(clamp(18px, 5.2vw, 40px), env(safe-area-inset-left));
  }

  .nav { height: auto }
  .nav > .nav-actions { display: none }
  .burger { display: inline-flex }
  .sheet { display: grid }

  .brand .mark { width: 30px; height: 30px }
  .brand .word { font-size: 17px }

  .h1 {
    width: 100%;
    max-width: 15ch;
    font-size: clamp(29px, 7.6vw, 50px);
    line-height: 1.14;
    letter-spacing: -.012em;
  }

  .card {
    width: 100%;
    max-width: 600px;
    min-height: 0;
    margin-right: 0;
    gap: clamp(10px, 2.2vh, 16px);
    padding: clamp(12px, 3.2vw, 16px);
  }

  .composer-input { font-size: clamp(14px, 4vw, 16px) }
  .repo-inline { flex: 1 1 auto; width: 100% }
  .repo-inline input { font-size: clamp(10px, 2.7vw, 12.5px) }

  /* Stacks: modes on their own row, then the controls. */
  .tools { flex-direction: column; align-items: stretch; gap: 10px }
  .chips { flex-wrap: wrap; gap: 4px }
  .chip { height: 28px; padding: 0 10px; font-size: 11px }

  /* Model stays left; attach and send hug the right on the same row. */
  .right { margin-left: 0; justify-content: flex-start; gap: 12px }
  .model { max-width: 46vw }
  .attach-wrap { margin-left: auto }
  .attach svg { width: 18px }
  .attach-menu { bottom: 150%; width: 200px }
  .send { width: 34px; height: 34px }
  .attached-item { height: 24px; font-size: 11px; max-width: 100% }
  .attached-tile { width: 60px; height: 60px }
  .attached-remove { opacity: 1 }
  .lightbox { padding: 20px }

  .logos { gap: clamp(20px, 6vw, 46px) }
  .proof { gap: clamp(14px, 3vh, 26px) }
}

@media (max-width: 1180px) and (max-height: 560px) {
  .hero { gap: 16px }
  .h1 { font-size: clamp(24px, 5.4vh, 34px) }
  .proof { gap: 10px }
  .frame { padding-top: 10px }
}
`;

export default function Page() {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <script dangerouslySetInnerHTML={{ __html: BOOT_JS }} />

      <div className="stage">
        {/* The dark theme's liquid glass: turbulence that displaces what is behind it. */}
        <svg aria-hidden="true" width="0" height="0" style={{ position: "absolute", width: 0, height: 0 }}>
          <filter id="liquid-glass" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
            <feTurbulence type="fractalNoise" baseFrequency="0.007 0.011" numOctaves={2} seed={11} result="noise" />
            <feGaussianBlur in="noise" stdDeviation="2" result="map" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale="40" xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </svg>
        <HeroShaders />

        <div className="frame">
          <input type="checkbox" id="menu" aria-label="Toggle menu" />

          <header className="nav">
            <Link className="brand" href="/" aria-label="Pixe home">
              <Image
                className="mark"
                src="/logo.png"
                alt=""
                width={34}
                height={34}
                priority
              />
              <span className="word">Pixe</span>
            </Link>

            <HeroNavActions />

            <label className="burger" htmlFor="menu" aria-label="Open menu">
              <svg width="17" height="12" viewBox="0 0 17 12" fill="currentColor" aria-hidden="true">
                <rect width="17" height="2" rx="1" />
                <rect y="10" width="17" height="2" rx="1" />
              </svg>
            </label>
          </header>

          <div className="sheet">
            <div className="clip">
              <div className="panel">
                <HeroNavActions />
              </div>
            </div>
          </div>

          <main className="hero">
            <h1 className="h1">Describe it. Pixe builds it.</h1>
            <HeroComposer />
            <OperatorHomeActivity />
          </main>

          <footer className="proof">
            <p className="by">Runs on your own models</p>
            <div className="logos">
              <span>Ollama</span>
              <span>OpenRouter</span>
              <span data-last="">Foundry Local</span>
            </div>
          </footer>
        </div>
      </div>
    </>
  );
}
