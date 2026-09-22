import type { CSSProperties } from "react";
import type { Metadata, Viewport } from "next";

/**
 * Fastshot landing hero.
 *
 * A single full-viewport composition, scaled from a measured 1560x1008 frame.
 * Everything is in this one file on purpose: the layout depends on exact
 * sub-pixel offsets, and splitting the CSS out made it far too easy to change
 * one number without seeing what it was measured against.
 *
 * Three distinct responsive architectures, not one fluid layout:
 *   desktop  - unit-scaled frame, toolbar controls positioned absolutely
 *   tablet   - fluid, --u drops to 1px, toolbar becomes a single flex row
 *   compact  - stacked toolbar, burger menu
 */

export const metadata: Metadata = {
  title: "Fastshot — Describe an app. We'll build it.",
  description: "Fastshot turns a written description into a working app.",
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

*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0 }
button, input, textarea { font: inherit; color: inherit; background: none; border: 0 }
img, svg { display: block }

:root {
  --u: min(0.06410256vw, 0.12400794vh);
  --vu: 0.09920635vh;
  --inset-top: 41;
  --inset-bottom: 106;

  --font-text: Inter, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --font-display: Inter, var(--font-text);

  --brand-x: 225; --brand-y: 45; --mark: 34; --brand-gap: 12; --brand-fs: 18.49;
  --links-y: 50.5; --links-gap: 50; --links-fs: 21.69;
  --cta-x: 1195; --cta-y: 42; --cta-w: 140; --cta-h: 43; --cta-r: 12; --cta-fs: 15.70; --cta-dy: 2;

  --hero-gap: 51;
  --h1-y: 323; --h1-fs: 36.25; --display-ls: 0.0018em;
  --nav-ls: -0.0115em; --brand-ls: -0.0154em; --cta-ls: -0.0127em; --body-ls: 0.007em;
  --label-ls: normal; --model-ls: normal; --proof-ls: 0.0065em;

  --w-regular: 400; --w-display-wght: 410; --w-medium: 500; --w-semibold: 600;
  --w-display: var(--w-display-wght); --w-nav: 400; --w-brand: 500; --w-cta: 520;
  --w-body: var(--w-regular); --w-label: var(--w-medium);
  --w-model: var(--w-regular); --w-proof: 480;

  --card-x: 425; --card-y: 413; --card-w: 708; --card-h: 143; --card-r: 26;
  --ph-x: 452; --ph-y: 446; --ph-fs: 9.97;
  --chips-x: 444; --chips-y: 505; --chip-h: 30; --chip-r: 9; --chip-fs: 9.0; --chip-gap: 5.5;
  --son-fs: 10.4; --son-top: 15.5; --chev-gap: 6.2;
  --chev-x: 1013.5; --chev-y: 522.3;
  --att-x: 1043.2; --att-y: 515.1;
  --send-x: 1084; --send-y: 507; --send-d: 35;

  --by-y: 799; --by-fs: 14.01; --logo-y: 867; --logo-gap: 62;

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

:focus-visible { outline: 2px solid #F8B285; outline-offset: 3px; border-radius: 4px }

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

.brand .mark { width: calc(var(--mark) * var(--u)); height: calc(var(--mark) * var(--u)) }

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

.links {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  top: calc((var(--links-y) - var(--inset-top)) * var(--u));
  display: flex; align-items: center;
  gap: calc(var(--links-gap) * var(--u));
}

.links a {
  font-family: var(--font-text);
  font-size: calc(var(--links-fs) * var(--u));
  font-weight: var(--w-nav);
  letter-spacing: var(--nav-ls);
  line-height: 1.2;
  color: #fff;
  text-decoration: none;
  white-space: nowrap;
  text-shadow: 0 calc(1 * var(--u)) calc(12 * var(--u)) rgba(0, 0, 0, .32);
  transition: opacity .18s ease;
}

.links a:hover { opacity: .72 }

.cta {
  align-self: flex-start;
  margin-top: calc((var(--cta-y) - var(--inset-top)) * var(--u));
  width: calc(var(--cta-w) * var(--u));
  height: calc(var(--cta-h) * var(--u));
  border-radius: calc(var(--cta-r) * var(--u));
  font-family: var(--font-text);
  font-size: calc(var(--cta-fs) * var(--u));
  font-weight: var(--w-cta);
  letter-spacing: var(--cta-ls);
  color: #fff;
  display: inline-flex; align-items: center; justify-content: center;
  white-space: nowrap;
  background: linear-gradient(180deg, #3d3d3f 0%, #1d1d20 100%);
  box-shadow: inset 0 calc(1 * var(--u)) 0 rgba(255, 255, 255, .10),
              0 calc(2 * var(--u)) calc(14 * var(--u)) rgba(0, 0, 0, .28);
  cursor: pointer;
  transition: filter .18s ease;
}

.cta span { transform: translateY(calc(var(--cta-dy) * var(--u))) }
.cta:hover { filter: brightness(1.16) }
.cta:active { transform: translateY(1px) }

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

.card {
  position: relative;
  width: calc(var(--card-w) * var(--u));
  height: calc(var(--card-h) * var(--u));
  border-radius: calc(var(--card-r) * var(--u));
  margin-right: calc(3 * var(--u));
  background: rgba(41, 41, 43, .955);
  -webkit-backdrop-filter: blur(calc(26 * var(--u))) saturate(112%);
  backdrop-filter: blur(calc(26 * var(--u))) saturate(112%);
  box-shadow: inset 0 0 0 1px rgba(214, 228, 255, .14),
              0 calc(22 * var(--u)) calc(60 * var(--u)) rgba(0, 0, 0, .30);
}

.ph {
  position: absolute;
  left: calc((var(--ph-x) - var(--card-x)) * var(--u));
  top: calc((var(--ph-y) - var(--card-y)) * var(--u));
  right: calc(24 * var(--u));
  color: #8B8C8E;
  font-size: calc(var(--ph-fs) * var(--u));
  font-weight: var(--w-body);
  line-height: 1.35;
  letter-spacing: var(--body-ls);
  white-space: nowrap;
  overflow: hidden;
}

/*
 * The toolbar strip is the chip row only - 30u tall. The send circle is 35u and
 * deliberately hangs 7u below it, so the right cluster is absolutely placed
 * rather than flex-aligned. Vertically centering these three controls is the
 * single most common way to get this card wrong.
 */
.tools {
  position: absolute;
  left: calc((var(--chips-x) - var(--card-x)) * var(--u));
  top: calc((var(--chips-y) - var(--card-y)) * var(--u));
  height: calc(var(--chip-h) * var(--u));
  right: calc((var(--card-x) + var(--card-w) - 1134) * var(--u));
  display: flex; align-items: center;
}

.chips { display: flex; align-items: center; gap: calc(var(--chip-gap) * var(--u)) }

.chip {
  width: calc(var(--cw) * var(--u));
  height: calc(var(--chip-h) * var(--u));
  padding-left: calc(var(--pl) * var(--u));
  border-radius: calc(var(--chip-r) * var(--u));
  font-family: var(--font-text);
  font-size: calc(var(--chip-fs) * var(--u));
  font-weight: var(--w-label);
  letter-spacing: var(--label-ls);
  line-height: 1;
  color: #909093;
  display: inline-flex; align-items: center;
  gap: calc(var(--ig) * var(--u));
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

.chip span { transform: translateY(calc(2 * var(--u))) }
.chip svg { width: calc(var(--iw) * var(--u)); height: auto; flex: none }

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
  white-space: nowrap;
  cursor: pointer;
}

.model svg { width: calc(6.8 * var(--u)); height: auto; flex: none }

.attach {
  left: calc((var(--att-x) - var(--chips-x)) * var(--u));
  top: calc((var(--att-y) - var(--chips-y)) * var(--u));
  color: #A9AAAD;
  cursor: pointer;
  transition: color .18s ease;
}

.attach svg { width: calc(19.79 * var(--u)); height: auto }
.attach:hover { color: #fff }

.send {
  left: calc((var(--send-x) - var(--chips-x)) * var(--u));
  top: calc((var(--send-y) - var(--chips-y)) * var(--u));
  width: calc(var(--send-d) * var(--u));
  height: calc(var(--send-d) * var(--u));
  border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  background: linear-gradient(163deg, #FBBC94 0%, #F49D70 46%, #E88654 100%);
  box-shadow: 0 calc(3 * var(--u)) calc(12 * var(--u)) rgba(210, 110, 60, .34);
  cursor: pointer;
  transition: filter .18s ease, transform .12s ease;
}

.send svg { width: calc(11.66 * var(--u)); height: auto }
.send:hover { filter: brightness(1.07) }
.send:active { transform: scale(.95) }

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
  /* 14.01 * 1.12 = 15.7u tall, so box-bottom + the 52.3u gap puts the logos on
     --logo-y (867). Default line-height overshoots it by ~5u. */
  line-height: 1.12;
  color: rgba(255, 255, 255, .95);
  font-variation-settings: "opsz" 32;
  text-shadow: 0 calc(1 * var(--u)) calc(12 * var(--u)) rgba(0, 0, 0, .35);
  white-space: nowrap;
}

.logos { display: flex; align-items: center; gap: calc(var(--logo-gap) * var(--u)) }

.logos svg {
  color: #fff;
  height: auto;
  filter: drop-shadow(0 calc(1 * var(--u)) calc(10 * var(--u)) rgba(0, 0, 0, .30));
}

.logo-google { width: calc(96.84 * var(--u)) }
.logo-cisco { width: calc(67.29 * var(--u)) }
.logo-adobe { width: calc(88.68 * var(--u)) }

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

.sheet .panel .cta {
  align-self: stretch;
  margin-top: 2px;
  width: 100%;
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

  .anim .links a:nth-child(1) { animation: e-settle-down .50s var(--e-soft) .16s both }
  .anim .links a:nth-child(2) { animation: e-settle-down .50s var(--e-soft) .21s both }
  .anim .links a:nth-child(3) { animation: e-settle-down .50s var(--e-soft) .26s both }
  .anim .links a:nth-child(4) { animation: e-settle-down .50s var(--e-soft) .31s both }

  .anim .nav > .cta { animation: e-settle-down .55s var(--e-soft) .34s both }

  .anim .h1 { animation: e-focus 1s var(--e-primary) .30s both; will-change: transform, opacity }
  .anim .card { animation: e-panel .90s var(--e-primary) .62s both; will-change: transform, opacity }

  .anim .ph { animation: e-populate .50s var(--e-soft) .88s both }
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

  .links { position: static; transform: none; top: auto; gap: clamp(14px, 2.6vw, 34px) }
  .links a { font-size: clamp(12px, 1.7vw, 18px) }

  .cta {
    margin-top: 0;
    width: clamp(104px, 13vw, 140px);
    height: clamp(36px, 4.6vh, 43px);
    font-size: clamp(12px, 1.4vw, 15.7px);
  }

  .h1 { font-size: clamp(27px, 4.3vw, 44px); line-height: 1.12 }

  .card {
    width: min(100%, clamp(516px, 74vw, 760px));
    height: auto;
    margin-right: 0;
    padding: clamp(15px, 1.9vw, 24px);
    border-radius: clamp(17px, 2.1vw, 26px);
    display: flex; flex-direction: column;
    gap: clamp(20px, 3.2vh, 44px);
  }

  .ph {
    position: static;
    right: auto;
    white-space: normal;
    font-size: clamp(11px, 1.35vw, 14px);
    line-height: 1.4;
  }

  .tools {
    position: static;
    height: auto;
    right: auto;
    display: flex; flex-direction: row; flex-wrap: wrap;
    gap: clamp(10px, 1.4vw, 18px);
  }

  .chips { flex-wrap: nowrap; gap: clamp(6px, 0.85vw, 10px) }

  .chip {
    width: auto;
    height: clamp(29px, 3.4vh, 34px);
    padding: 0 clamp(7px, 1vw, 13px);
    font-size: clamp(9.6px, 1.12vw, 12.5px);
  }

  .model { font-size: clamp(9.8px, 1.12vw, 12.5px) }

  /* The one place the right cluster is allowed to be a flex row. */
  .right { position: static; display: flex; align-items: center; margin-left: auto; gap: 0 }
  .right > * { position: static }
  .attach { margin-left: clamp(9px, 1.4vw, 20px) }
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
  .links, .nav > .cta { display: none }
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
    height: auto;
    margin-right: 0;
    display: flex; flex-direction: column;
    gap: clamp(16px, 4.6vh, 34px);
    padding: clamp(13px, 3.4vw, 18px);
  }

  .ph {
    position: static;
    right: auto;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: clamp(9.4px, 2.95vw, 14px);
  }

  .tools {
    position: static;
    height: auto;
    right: auto;
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }

  .chips { flex-wrap: wrap; gap: 8px }
  .chip { width: auto; padding: 0 12px; font-size: 11px }

  /* Model stays left; paperclip and send hug the right on the same row. */
  .right { position: static; display: flex; align-items: center; justify-content: flex-start }
  .right > * { position: static }
  .attach { margin-left: auto }
  .send { margin-left: 14px; width: 40px; height: 40px }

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

/** Chip geometry, measured per chip rather than derived from the label. */
type ChipVars = CSSProperties & {
  "--cw": number;
  "--pl": number;
  "--ig": number;
  "--iw": number;
};

const chipStyle = (cw: number, pl: number, ig: number, iw: number): ChipVars => ({
  "--cw": cw,
  "--pl": pl,
  "--ig": ig,
  "--iw": iw,
});

const ScreensIcon = () => (
  <svg viewBox="0 0 16 14" fill="currentColor" aria-hidden="true">
    <path d="M2 0h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9.2v1.4h2.3a.8.8 0 0 1 0 1.6H4.5a.8.8 0 0 1 0-1.6h2.3V11H2a2 2 0 0 1-2-2V2a2 2 0 0 1 2-2Z" />
  </svg>
);

const FigmaIcon = () => (
  <svg viewBox="0 0 12 18" fill="currentColor" aria-hidden="true">
    <path d="M3 0h3v6H3A3 3 0 0 1 3 0Z" />
    <path d="M6 0h3a3 3 0 0 1 0 6H6V0Z" />
    <path d="M3 6h3v6H3a3 3 0 0 1 0-6Z" />
    <path d="M3 12h3v3a3 3 0 1 1-3-3Z" />
    <circle cx="9" cy="9" r="3" />
  </svg>
);

const ThemeIcon = () => (
  <svg viewBox="0 0 13 13" fill="currentColor" aria-hidden="true">
    <path d="M6.5 0a6.5 6.5 0 0 0 0 13c.7 0 1.2-.5 1.2-1.2 0-.3-.1-.6-.3-.8a1.2 1.2 0 0 1 .9-2h1.4A3.3 3.3 0 0 0 13 5.7C13 2.5 10.1 0 6.5 0ZM2.8 6.5a1.1 1.1 0 1 1 2.2 0 1.1 1.1 0 0 1-2.2 0Zm1.5-3a1.1 1.1 0 1 1 2.2 0 1.1 1.1 0 0 1-2.2 0Zm3.6-.3a1.1 1.1 0 1 1 2.2 0 1.1 1.1 0 0 1-2.2 0Z" />
  </svg>
);

/**
 * Wordmarks are set as SVG text pinned to the measured widths. Swap in the real
 * brand paths when you have them - the widths are what the layout depends on.
 *
 * The box is 35u tall because the spec pins the logo row's top to --logo-y (867)
 * while the frame's bottom padding puts its bottom at 902. Height is therefore
 * fixed at 35 even though only the widths were given.
 */
const Wordmark = ({
  name,
  className,
  width,
  weight,
  last,
}: {
  name: string;
  className: string;
  width: number;
  weight: number;
  last?: boolean;
}) => (
  <svg
    className={className}
    viewBox={`0 0 ${width} 35`}
    role="img"
    aria-label={name}
    data-last={last ? "" : undefined}
  >
    <text
      x="0"
      y="25"
      textLength={width}
      lengthAdjust="spacingAndGlyphs"
      fill="currentColor"
      fontFamily="Inter, sans-serif"
      fontSize="24"
      fontWeight={weight}
      letterSpacing="-0.02em"
    >
      {name}
    </text>
  </svg>
);

const NAV_LINKS = ["Features", "Examples", "Pricing", "Docs"];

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
            <a className="brand" href="#" aria-label="Fastshot home">
              <svg className="mark" viewBox="0 0 34 34" fill="none" aria-hidden="true">
                <circle cx="17" cy="17" r="17" fill="#9C86CE" />
                <circle cx="17" cy="17" r="8.6" fill="#FFFFFF" />
                <circle cx="17" cy="17" r="3.7" fill="#151519" />
              </svg>
              <span className="word">Fastshot</span>
            </a>

            <nav className="links">
              {NAV_LINKS.map((label) => (
                <a key={label} href="#">
                  {label}
                </a>
              ))}
            </nav>

            <a className="cta" href="#">
              <span>Get Started</span>
            </a>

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
                {NAV_LINKS.map((label) => (
                  <a key={label} href="#">
                    {label}
                  </a>
                ))}
                <a className="cta" href="#">
                  <span>Get Started</span>
                </a>
              </div>
            </div>
          </div>

          <main className="hero">
            <h1 className="h1">Describe an app. We&apos;ll build it.</h1>

            <form className="card">
              <p className="ph">
                Build a fintech tracking app with bank level privacy and...
              </p>

              <div className="tools">
                <div className="chips">
                  <button type="button" className="chip" style={chipStyle(107, 12, 3.7, 15.06)}>
                    <ScreensIcon />
                    <span>Attach Screens</span>
                  </button>
                  <button type="button" className="chip" style={chipStyle(108, 16, 3.9, 11.8)}>
                    <FigmaIcon />
                    <span>Attach a Figma</span>
                  </button>
                  <button type="button" className="chip" style={chipStyle(107, 15.8, 2.9, 12.13)}>
                    <ThemeIcon />
                    <span>Today&apos;s Theme</span>
                  </button>
                </div>

                <div className="right">
                  <button type="button" className="model">
                    Sonnet 4.5
                    <svg viewBox="0 0 10 6" fill="currentColor" aria-hidden="true">
                      <path d="M.9.3a.9.9 0 0 1 1.25 0L5 3.02 7.85.3A.9.9 0 1 1 9.1 1.6L5.63 4.93a.9.9 0 0 1-1.26 0L.9 1.6A.9.9 0 0 1 .9.3Z" />
                    </svg>
                  </button>

                  <button type="button" className="attach" aria-label="Attach a file">
                    <svg
                      viewBox="0 0 20 20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M16.5 9.4 10.1 15.8a3.9 3.9 0 0 1-5.5-5.5l6.9-6.9a2.6 2.6 0 0 1 3.7 3.7l-6.9 6.9a1.3 1.3 0 0 1-1.8-1.8l6.2-6.2" />
                    </svg>
                  </button>

                  <button type="button" className="send" aria-label="Build it">
                    <svg viewBox="0 0 12 14" fill="#fff" aria-hidden="true">
                      <path d="M5.2 13V3.9L1.8 7.3A.9.9 0 0 1 .5 6L5.4.6a.8.8 0 0 1 1.2 0L11.5 6a.9.9 0 0 1-1.3 1.3L6.8 3.9V13a.8.8 0 0 1-1.6 0Z" />
                    </svg>
                  </button>
                </div>
              </div>
            </form>
          </main>

          <footer className="proof">
            <p className="by">Built by engineers from</p>
            <div className="logos">
              <Wordmark name="Google" className="logo-google" width={96.84} weight={500} />
              <Wordmark name="Cisco" className="logo-cisco" width={67.29} weight={500} />
              <Wordmark name="Adobe" className="logo-adobe" width={88.68} weight={600} last />
            </div>
          </footer>
        </div>
      </div>
    </>
  );
}
