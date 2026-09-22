"use client";

import {
  ChromaFlow,
  FilmGrain,
  FlutedGlass,
  Shader,
  Swirl,
} from "shaders/react";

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
  return (
    <Shader
      className="stage-shader"
      disableTelemetry
      aria-hidden="true"
    >
      <Swirl colorA="#ffffff" colorB="#f0f0f0" detail={1.7} />
      <ChromaFlow
        baseColor="#ffffff"
        upColor="#ff5f03"
        downColor="#ff5f03"
        leftColor="#ff5f03"
        rightColor="#ff5f03"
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
      <FilmGrain strength={0.05} />
    </Shader>
  );
};
