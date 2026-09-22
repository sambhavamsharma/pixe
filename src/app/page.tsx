import Image from "next/image";
import Link from "next/link";
import type { Metadata, Viewport } from "next";

import { HeroComposer } from "@/modules/home/ui/components/hero-composer";
import { HeroNavActions } from "@/modules/home/ui/components/hero-nav-actions";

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

const VIDEO_SRC =
  "https://d8j0ntlcm91z4.cloudfront.net/user_example/hf_20260826_124724_bc041163-d651-425f-aea3-2acc1efc2c96.mp4";

/**
 * Adds the entrance class before first paint, then tears it down so the
 * animations can never re-run. Rendered as a real <script> element (not via
 * innerHTML, where it would never execute) so it runs during parse.
 */
const BOOT_JS = `
(function () {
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

  --mark: 34; --brand-gap: 12; --brand-fs: 18.49; --avatar-d: 34;
  --cta-y: 42; --cta-w: 140; --cta-h: 43; --cta-r: 12; --cta-fs: 15.70; --cta-dy: 2;

  --hero-gap: 51;
  --h1-fs: 36.25; --display-ls: 0.0018em;
  --nav-ls: -0.0115em; --brand-ls: -0.0154em; --cta-ls: -0.0127em; --body-ls: 0.007em;
  --label-ls: normal; --model-ls: normal; --proof-ls: 0.0065em;

  --w-regular: 400; --w-display-wght: 410; --w-medium: 500; --w-semibold: 600;
  --w-display: var(--w-display-wght); --w-nav: 400; --w-brand: 500; --w-cta: 520;
  --w-body: var(--w-regular); --w-label: var(--w-medium);
  --w-model: var(--w-regular); --w-proof: 480;

  --card-x: 425; --card-y: 413; --card-w: 708; --card-h: 143; --card-r: 26;
  --ph-fs: 9.97;
  --chips-x: 444; --chip-h: 30; --chip-r: 9; --chip-fs: 9.0; --chip-gap: 5.5;
  --son-fs: 10.4; --son-top: 15.5; --chev-gap: 6.2;
  --att-x: 1043.2; --att-y: 515.1;
  --send-x: 1084; --send-d: 35;

  --by-fs: 14.01; --logo-fs: 17; --logo-gap: 48;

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

html, body { height: 100% }

body {
  overflow: hidden;
  background: #0a0d12;
  color: #fff;
  font-family: var(--font-text);
  font-synthesis: none;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: geometricPrecision;
}

.stage :focus-visible { outline: 2px solid #F8B285; outline-offset: 3px; border-radius: 4px }

/* ---------------------------------------------------------------- stage -- */

.stage { position: fixed; inset: 0; overflow: hidden; background: #0a0d12 }

.stage-video {
  position: absolute; inset: 0;
  width: 100%; height: 100%;
  object-fit: cover;
  z-index: 0;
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
  text-decoration: none; color: #fff;
}

.brand .mark {
  width: calc(var(--mark) * var(--u));
  height: calc(var(--mark) * var(--u));
  filter: drop-shadow(0 calc(1 * var(--u)) calc(10 * var(--u)) rgba(0, 0, 0, .35));
}

.brand .word {
  font-family: var(--font-display);
  font-size: calc(var(--brand-fs) * var(--u));
  font-weight: var(--w-brand);
  letter-spacing: var(--brand-ls);
  font-variation-settings: "opsz" 32;
  transform: translateY(calc(1 * var(--u)));
  text-shadow: 0 calc(1 * var(--u)) calc(10 * var(--u)) rgba(0, 0, 0, .30);
  white-space: nowrap;
}


.nav-actions {
  align-self: flex-start;
  margin-top: calc((var(--cta-y) - var(--inset-top)) * var(--u));
  display: inline-flex; align-items: center;
  gap: calc(10 * var(--u));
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

.ghost-btn {
  background: rgba(255, 255, 255, .10);
  border: 1px solid rgba(255, 255, 255, .16);
  -webkit-backdrop-filter: blur(calc(12 * var(--u)));
  backdrop-filter: blur(calc(12 * var(--u)));
}

/* Settings sits next to the avatar, where a full-size CTA reads as too loud. */
.ghost-btn.sm {
  height: calc(30 * var(--u));
  padding: 0 calc(12 * var(--u));
  border-radius: calc(9 * var(--u));
  font-size: calc(12 * var(--u));
  font-weight: var(--w-label);
}

.cta span, .ghost-btn span { transform: translateY(calc(var(--cta-dy) * var(--u))) }
.ghost-btn.sm span { transform: none }

/*
 * Clerk renders its own button in here. Sized to the brand mark and given the
 * same glass ring as the nav buttons, so it reads as part of the bar rather
 * than pasted on top of it.
 */
.avatar {
  display: inline-flex;
  border-radius: 50%;
  padding: calc(2 * var(--u));
  background: rgba(255, 255, 255, .10);
  border: 1px solid rgba(255, 255, 255, .18);
  -webkit-backdrop-filter: blur(calc(12 * var(--u)));
  backdrop-filter: blur(calc(12 * var(--u)));
  box-shadow: 0 calc(2 * var(--u)) calc(12 * var(--u)) rgba(0, 0, 0, .30);
  transition: background .18s ease, border-color .18s ease;
}

.avatar:hover { background: rgba(255, 255, 255, .18); border-color: rgba(255, 255, 255, .30) }

.avatar .cl-userButtonAvatarBox,
.avatar .cl-avatarBox {
  width: calc(var(--avatar-d) * var(--u)) !important;
  height: calc(var(--avatar-d) * var(--u)) !important;
  border-radius: 50% !important;
}
.cta:hover { filter: brightness(1.16) }
.ghost-btn:hover { background: rgba(255, 255, 255, .18) }
.cta:active, .ghost-btn:active { transform: translateY(1px) }

/* ----------------------------------------------------------------- hero -- */

.hero {
  flex: 1;
  display: flex; flex-direction: column;
  align-items: center; justify-content: center;
  gap: calc(var(--hero-gap) * var(--vu));
  padding-bottom: calc(4 * var(--vu));
}

.h1 {
  font-family: var(--font-display);
  font-size: calc(var(--h1-fs) * var(--u));
  font-weight: var(--w-display);
  line-height: 1.10;
  letter-spacing: var(--display-ls);
  color: #fff;
  text-align: center;
  font-variation-settings: "opsz" 32;
  text-shadow: 0 calc(2 * var(--u)) calc(22 * var(--u)) rgba(0, 0, 0, .30);
}

/* ------------------------------------------------------------- composer -- */

/*
 * A flex column rather than a fixed box, so the card can grow when repo mode
 * adds its URL field. Padding reproduces the measured frame: text starts 33u
 * from the top, the chip row's left edge is 19u in, and the row's bottom sits
 * 21u above the card's bottom - which is what keeps the toolbar pinned as the
 * card grows.
 */
.card {
  position: relative;
  display: flex; flex-direction: column;
  width: calc(var(--card-w) * var(--u));
  min-height: calc(var(--card-h) * var(--u));
  padding: calc(33 * var(--u)) calc(24 * var(--u)) calc(21 * var(--u)) calc(19 * var(--u));
  border-radius: calc(var(--card-r) * var(--u));
  margin-right: calc(3 * var(--u));
  background: rgba(41, 41, 43, .955);
  -webkit-backdrop-filter: blur(calc(26 * var(--u))) saturate(112%);
  backdrop-filter: blur(calc(26 * var(--u))) saturate(112%);
  box-shadow: inset 0 0 0 1px rgba(214, 228, 255, .14),
              0 calc(22 * var(--u)) calc(60 * var(--u)) rgba(0, 0, 0, .30);
}

/* 27u (the measured text inset) minus the card's 19u padding. */
.composer-body {
  flex: 1;
  display: flex; flex-direction: column;
  gap: calc(8 * var(--u));
  margin-left: calc(8 * var(--u));
}

.composer-input {
  width: 100%;
  resize: none;
  outline: none;
  color: #fff;
  font-family: var(--font-text);
  font-size: calc(var(--ph-fs) * var(--u));
  font-weight: var(--w-body);
  line-height: 1.35;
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
.composer-repo:focus,
.composer-repo:focus-visible { outline: none }

.composer-input { scrollbar-width: none }
.composer-input::-webkit-scrollbar { width: 0; height: 0; display: none }

.card:focus-within {
  box-shadow: inset 0 0 0 1px rgba(214, 228, 255, .26),
              0 calc(22 * var(--u)) calc(60 * var(--u)) rgba(0, 0, 0, .34);
}

.composer-repo {
  width: 100%;
  outline: none;
  color: #c8c8cb;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: calc(9 * var(--u));
  line-height: 1.4;
}

.composer-repo::placeholder { color: #75767A }

.attached { display: flex; flex-wrap: wrap; gap: calc(6 * var(--u)); list-style: none }

.attached-item {
  display: inline-flex; align-items: center;
  gap: calc(5 * var(--u));
  max-width: calc(200 * var(--u));
  height: calc(22 * var(--u));
  padding: 0 calc(4 * var(--u)) 0 calc(6 * var(--u));
  border-radius: calc(6 * var(--u));
  background: rgba(255, 255, 255, .08);
  border: 1px solid rgba(255, 255, 255, .10);
  font-size: calc(8.6 * var(--u));
  color: #b9babd;
}

.attached-item > svg { width: calc(10 * var(--u)); height: auto; flex: none; opacity: .8 }

.attached-thumb {
  width: calc(14 * var(--u)); height: calc(14 * var(--u));
  border-radius: calc(3 * var(--u));
  object-fit: cover;
  flex: none;
}

.attached-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }

.attached-x {
  flex: none;
  width: calc(14 * var(--u)); height: calc(14 * var(--u));
  border-radius: calc(4 * var(--u));
  display: inline-flex; align-items: center; justify-content: center;
  font-size: calc(12 * var(--u));
  line-height: 1;
  color: #8B8C8E;
  cursor: pointer;
}

.attached-x:hover { color: #fff; background: rgba(255, 255, 255, .12) }

/*
 * The chip row is 30u tall. The send circle is 35u and deliberately hangs 7u
 * below it, so on desktop the right cluster is absolutely placed rather than
 * flex-aligned - vertically centring these controls is the single easiest way
 * to get this card wrong.
 */
.tools {
  position: relative;
  flex: none;
  height: calc(var(--chip-h) * var(--u));
  display: flex; align-items: center;
}

.chips { display: flex; align-items: center; gap: calc(var(--chip-gap) * var(--u)) }

.chip {
  height: calc(var(--chip-h) * var(--u));
  padding: 0 calc(13 * var(--u));
  border-radius: calc(var(--chip-r) * var(--u));
  font-family: var(--font-text);
  font-size: calc(var(--chip-fs) * var(--u));
  font-weight: var(--w-label);
  letter-spacing: var(--label-ls);
  line-height: 1;
  color: #909093;
  display: inline-flex; align-items: center;
  white-space: nowrap;
  cursor: pointer;
  background: linear-gradient(180deg,
    rgba(255, 255, 255, .088) 0%,
    rgba(255, 255, 255, .050) 45%,
    rgba(255, 255, 255, .038) 100%);
  border: 1px solid rgba(255, 255, 255, .05);
  transition: color .18s ease, background .18s ease;
}

.chip:hover {
  background: linear-gradient(180deg, rgba(255, 255, 255, .14), rgba(255, 255, 255, .07));
  color: #c8c8cb;
}

.chip-on, .chip-on:hover {
  color: #fff;
  background: linear-gradient(180deg, rgba(255, 255, 255, .22), rgba(255, 255, 255, .13));
  border-color: rgba(255, 255, 255, .20);
}

.chip span { transform: translateY(calc(1 * var(--u))) }
.chip:disabled { opacity: .55; cursor: default }

.right { position: absolute; inset: 0; pointer-events: none }
.right > * { position: absolute; pointer-events: auto }

.model {
  left: calc((955 - var(--chips-x) - 0.8) * var(--u));
  top: calc(var(--son-top) * var(--u));
  font-family: var(--font-text);
  font-size: calc(var(--son-fs) * var(--u));
  font-weight: var(--w-model);
  letter-spacing: var(--model-ls);
  line-height: 1;
  color: #98999C;
  display: inline-flex; align-items: center;
  gap: calc(var(--chev-gap) * var(--u));
  max-width: calc(120 * var(--u));
  overflow: hidden;
  white-space: nowrap;
  cursor: pointer;
  transition: color .18s ease;
}

.model:hover { color: #fff }
.model svg { width: calc(6.8 * var(--u)); height: auto; flex: none }

.attach-wrap {
  left: calc((var(--att-x) - var(--chips-x)) * var(--u));
  top: calc((var(--att-y) - var(--chips-y)) * var(--u));
}

.attach {
  display: block;
  color: #A9AAAD;
  cursor: pointer;
  transition: color .18s ease;
}

.attach:hover:not(:disabled) { color: #fff }
.attach:disabled { opacity: .5; cursor: default }
.attach svg { width: calc(19.79 * var(--u)); height: auto }

/* Opens upward: the card sits low enough that a downward menu leaves the frame. */
.attach-menu {
  position: absolute;
  bottom: calc(30 * var(--u));
  right: 0;
  z-index: 3;
  width: calc(190 * var(--u));
  padding: calc(6 * var(--u));
  display: flex; flex-direction: column; gap: calc(4 * var(--u));
  border-radius: calc(10 * var(--u));
  background: rgba(30, 30, 33, .97);
  border: 1px solid rgba(255, 255, 255, .12);
  box-shadow: 0 calc(10 * var(--u)) calc(30 * var(--u)) rgba(0, 0, 0, .45);
}

.attach-action {
  height: calc(26 * var(--u));
  padding: 0 calc(8 * var(--u));
  border-radius: calc(6 * var(--u));
  font-size: calc(9.4 * var(--u));
  color: #d4d5d8;
  text-align: left;
  cursor: pointer;
}

.attach-action:hover { background: rgba(255, 255, 255, .10); color: #fff }

.attach-link { display: flex; gap: calc(4 * var(--u)) }

.attach-link input {
  flex: 1; min-width: 0;
  height: calc(26 * var(--u));
  padding: 0 calc(8 * var(--u));
  border-radius: calc(6 * var(--u));
  background: rgba(255, 255, 255, .07);
  border: 1px solid rgba(255, 255, 255, .10);
  font-size: calc(9.4 * var(--u));
  color: #fff;
  outline: none;
}

.attach-link input::placeholder { color: #75767A }

.attach-link button {
  flex: none;
  padding: 0 calc(9 * var(--u));
  border-radius: calc(6 * var(--u));
  background: rgba(255, 255, 255, .14);
  font-size: calc(9.4 * var(--u));
  color: #fff;
  cursor: pointer;
}

.attach-link button:hover { background: rgba(255, 255, 255, .22) }

.send {
  left: calc((var(--send-x) - var(--chips-x)) * var(--u));
  top: calc(2 * var(--u));
  width: calc(var(--send-d) * var(--u));
  height: calc(var(--send-d) * var(--u));
  border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  background: linear-gradient(163deg, #FBBC94 0%, #F49D70 46%, #E88654 100%);
  box-shadow: 0 calc(3 * var(--u)) calc(12 * var(--u)) rgba(210, 110, 60, .34);
  cursor: pointer;
  transition: filter .18s ease, transform .12s ease, opacity .18s ease;
}

.send svg { width: calc(11.66 * var(--u)); height: auto }
.send:hover:not(:disabled) { filter: brightness(1.07) }
.send:active:not(:disabled) { transform: scale(.95) }

.send:disabled {
  cursor: default;
  opacity: .45;
  background: linear-gradient(163deg, #6a6a6d 0%, #58585b 100%);
  box-shadow: none;
}

.send .spin { width: calc(16 * var(--u)); animation: spin .8s linear infinite }
.attach .spin { width: calc(16 * var(--u)); animation: spin .8s linear infinite }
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
  color: rgba(255, 255, 255, .95);
  font-variation-settings: "opsz" 32;
  text-shadow: 0 calc(1 * var(--u)) calc(12 * var(--u)) rgba(0, 0, 0, .35);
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
  color: #fff;
  white-space: nowrap;
  font-variation-settings: "opsz" 32;
  text-shadow: 0 calc(1 * var(--u)) calc(10 * var(--u)) rgba(0, 0, 0, .30);
}

/* --------------------------------------------------------- mobile menu -- */

.burger, .sheet { display: none }

.burger {
  width: 38px; height: 38px;
  border-radius: 11px;
  background: rgba(255, 255, 255, .10);
  border: 1px solid rgba(255, 255, 255, .14);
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
  background: rgba(24, 24, 27, .86);
  -webkit-backdrop-filter: blur(20px);
  backdrop-filter: blur(20px);
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, .09);
}

.sheet .panel a {
  font-size: 15px;
  color: #fff;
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
  .ghost-btn.sm { height: clamp(28px, 3.4vh, 32px); padding: 0 10px; font-size: clamp(11px, 1.2vw, 12.5px) }
  :root { --avatar-d: 30 }
  .attach-wrap { position: relative; margin-left: clamp(9px, 1.4vw, 20px) }
  .attach svg { width: clamp(16px, 1.9vw, 20px) }
  .attach-menu { bottom: 140%; right: 0; width: 200px }

  .h1 { font-size: clamp(27px, 4.3vw, 44px); line-height: 1.12 }

  .card {
    width: min(100%, clamp(516px, 74vw, 760px));
    min-height: 0;
    margin-right: 0;
    padding: clamp(15px, 1.9vw, 24px);
    border-radius: clamp(17px, 2.1vw, 26px);
    gap: clamp(20px, 3.2vh, 44px);
  }

  .composer-body { margin-left: 0; gap: 10px }
  .composer-input { font-size: clamp(11px, 1.35vw, 14px); line-height: 1.4 }
  .composer-repo { font-size: clamp(10px, 1.2vw, 13px) }

  .tools {
    height: auto;
    flex-direction: row; flex-wrap: wrap;
    gap: clamp(10px, 1.4vw, 18px);
  }

  .chips { flex-wrap: nowrap; gap: clamp(6px, 0.85vw, 10px) }

  .chip {
    height: clamp(29px, 3.4vh, 34px);
    padding: 0 clamp(7px, 1vw, 13px);
    font-size: clamp(9.6px, 1.12vw, 12.5px);
  }

  .model { font-size: clamp(9.8px, 1.12vw, 12.5px); max-width: clamp(90px, 14vw, 150px) }

  /* The one place the right cluster is allowed to be a flex row. */
  .right { position: static; display: flex; align-items: center; margin-left: auto; gap: 0 }
  .right > * { position: static }
  .send {
    margin-left: clamp(9px, 1.3vw, 18px);
    width: clamp(32px, 3.5vw, 38px);
    height: clamp(32px, 3.5vw, 38px);
  }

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
    gap: clamp(16px, 4.6vh, 34px);
    padding: clamp(13px, 3.4vw, 18px);
  }

  .composer-body { margin-left: 0; gap: 10px }
  .composer-input { font-size: clamp(11px, 2.95vw, 14px) }
  .composer-repo { font-size: clamp(10px, 2.7vw, 13px) }

  .tools { height: auto; flex-direction: column; align-items: stretch; gap: 12px }

  .chips { flex-wrap: wrap; gap: 8px }
  .chip { padding: 0 12px; font-size: 11px }

  /* Model stays left; send hugs the right on the same row. */
  .right { position: static; display: flex; align-items: center; justify-content: flex-start }
  .right > * { position: static }
  .model { max-width: 46vw }
  .attach-wrap { position: relative; margin-left: auto }
  .attach svg { width: 20px }
  .attach-menu { bottom: 140%; right: 0; width: 200px }
  .send { margin-left: 14px; width: 40px; height: 40px }
  .attached-item { height: 24px; font-size: 11px; max-width: 100% }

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
        <video
          className="stage-video"
          src={VIDEO_SRC}
          autoPlay
          muted
          loop
          playsInline
          aria-hidden="true"
        />

        <div className="frame">
          <input type="checkbox" id="menu" aria-label="Toggle menu" />

          <header className="nav">
            <Link className="brand" href="/" aria-label="Pixe home">
              <Image
                className="mark"
                src="/logo.svg"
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
