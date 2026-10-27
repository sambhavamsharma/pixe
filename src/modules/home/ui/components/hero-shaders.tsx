"use client";

import {
  ChromaFlow,
  FilmGrain,
  FlutedGlass,
  Shader,
  Swirl,
} from "shaders/react";

import { useLandingTheme } from "../landing-theme";

/*
 * The same four layers for both themes; only the colours change. Dark keeps
 * the orange bleed, which reads as a glow against near-black instead of a
 * tint on white.
 */
const PALETTES = {
  light: { swirlA: "#ffffff", swirlB: "#f0f0f0", base: "#ffffff", glow: "#ff5f03", grain: 0.05 },
  dark: { swirlA: "#141417", swirlB: "#0b0b0d", base: "#0d0d0f", glow: "#ff5f03", grain: 0.07 },
} as const;

/**
 * The hero backdrop.
 *
 * Four shaders stacked in order, each filtering what is under it: a soft swirl
 * base, an orange chroma bleed, fluted glass refraction, then grain.
 *
 * Client-only because the shaders are WebGL and use hooks - the page itself
 * stays a server component so it keeps its metadata.
 *
 * Telemetry is off. The package reports usage by default, and an app on
 * someone's own machine should not be phoning home because of its wallpaper.
 */
export const HeroShaders = () => {
  const p = PALETTES[useLandingTheme()];
  return (
    <Shader
      className="stage-shader"
      disableTelemetry
      aria-hidden="true"
    >
      <Swirl colorA={p.swirlA} colorB={p.swirlB} detail={1.7} />
      <ChromaFlow
        baseColor={p.base}
        upColor={p.glow}
        downColor={p.glow}
        leftColor={p.glow}
        rightColor={p.glow}
        momentum={13}
        radius={3.5}
      />
      <FlutedGlass
        aberration={0.61}
        angle={31}
        frequency={8}
        highlight={0.12}
        highlightSoftness={0}
        lightAngle={-90}
        refraction={4}
        shape="rounded"
        softness={1}
        speed={0.15}
      />
      <FilmGrain strength={p.grain} />
    </Shader>
  );
};
