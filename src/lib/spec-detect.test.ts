import { describe, expect, it } from "vitest";
import { isPrescriptiveSpec, missingFromSpec, specRequirements, specSignals } from "./spec-detect";

// Condensed from a real spec: a standalone HTML page with exact CSS, markup,
// remote media given as a base URL plus file names, and script behaviour.
const HTML_SPEC = `
# Build: "Planet Jumping" - single-page immersive space portal experience
Create a SINGLE self-contained HTML file (inline <style> and <script>, no build step).

1. REMOTE ASSETS - use these EXACT URLs (do not substitute)
BASE = https://assets.example.com/planet-jumping
MARS_BG   (video) = BASE/3c83091e-4046-4fd6-adbb-2edb728be79a.mp4
TO_EARTH  (video) = BASE/fc3ded42-e845-41f3-a830-5cab512d79cd.mp4
MERCURY   (image) = BASE/d6fb8b6b-c15e-4aaa-9cf7-45bbb5e33372.jpg

3. DOM STRUCTURE (exact ids/classes)
<main class="experience" data-planet="mars">
  <div class="backgrounds" aria-hidden="true">
    <video id="mars-background" class="background is-visible" src=MARS_BG>
  </div>
  <div class="preloader" id="preloader"><video id="preloader-video" src=TO_MARS></div>
  <canvas id="portal-canvas" class="portal-canvas"></canvas>
  <section class="portal-wrap chrome"><button class="portal" id="portal" type="button"></button></section>
  <h1 id="planet-title">MARS</h1>
</main>

5. LAYOUT CSS (exact values)
*{box-sizing:border-box} html,body{margin:0;width:100%;height:100%;overflow:hidden}
.experience{position:relative;width:100%;height:100%;min-height:540px}
.background{object-fit:cover;opacity:0;transition:opacity .8s ease}
.shade{z-index:1;pointer-events:none}
.chrome{position:absolute;z-index:4}
.nav a{color:#fff;text-decoration:none;padding:8px 19px}
@keyframes reveal-down {from{opacity:0} to{opacity:1}}
@media(max-width:900px){ .nav{display:none} }

7. THE PORTAL
resizeCanvas(): canvas.width = innerWidth*d; ctx.setTransform(d,0,0,d,0,0).
rect = #portal.getBoundingClientRect(); requestAnimationFrame(draw).

13. ACCEPTANCE CHECKLIST
[ ] Zero console errors; no external libraries.
`.repeat(1);

// The shape 21st.dev's "copy prompt" produces: a component to integrate as-is.
const INTEGRATION_SPEC = `
You are given a task to integrate an existing React component in the codebase.
Copy-paste this component to /components/ui folder:
\`\`\`tsx
"use client";
import * as React from "react";
export function WorksWheel({ items }: { items: { title: string; image: string }[] }) {
  const stageRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => event.preventDefault();
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  return (
    <section className="relative h-full w-full overflow-hidden">
      <div ref={stageRef} className="absolute inset-0">
        {items.map((item) => (
          <div key={item.title} className="group absolute">
            <span className="block size-full overflow-hidden rounded-lg">
              <img src={item.image} alt={item.title} className="size-full object-cover" />
            </span>
          </div>
        ))}
      </div>
      <ol className="absolute top-[7.5%] right-[2.5%]"><li><button type="button">x</button></li></ol>
    </section>
  );
}
\`\`\`
demo.tsx
const ART = (name: string) => \`https://www.crafterui.com/art/\${name}.jpg\`;

Implementation Guidelines
 1. Analyze the component structure and identify all required dependencies
 2. Review the component's arguments and state
 3. Identify any required context providers or hooks and install them
 4. Questions to Ask
 - What data/props will be passed to this component?
 - Are there any specific state management requirements?
 - Are there any required assets (images, icons, etc.)?
 - What is the expected responsive behavior?
 - What is the best place to use this component in the app?

Steps to integrate
 0. Copy paste all the code above in the correct directories
 1. Install external dependencies
 2. Fill image assets with Unsplash stock images you know exist
 3. Use lucide-react icons for svgs or logos if component requires them
`;

const SHORT_BRIEF =
  "A one-page site for Marchetti & Voss, a small boutique architecture studio known for " +
  "minimal concrete-and-glass residential homes. Should feel quiet, confident, and premium.";

// Long, but prose - a detailed brief is still a brief.
const LONG_BRIEF = Array.from(
  { length: 12 },
  (_, i) =>
    `Section ${i + 1}: tell the story of the bakery - the sourdough starter we have kept since ` +
    `2009, the morning queue, and the seasonal fruit tarts. Make it feel warm and exactly like ` +
    `a neighbourhood place rather than a chain.`,
).join("\n");

describe("isPrescriptiveSpec", () => {
  it("recognises a standalone HTML/CSS/JS spec", () => {
    expect(isPrescriptiveSpec(HTML_SPEC)).toBe(true);
    expect(specSignals(HTML_SPEC)).toEqual(
      expect.arrayContaining(["css", "at-rules", "markup", "assets", "exactness", "code"]),
    );
  });

  it("recognises a component pasted in to integrate", () => {
    expect(isPrescriptiveSpec(INTEGRATION_SPEC)).toBe(true);
  });

  it("leaves an ordinary one-line brief to the taste pipeline", () => {
    expect(isPrescriptiveSpec(SHORT_BRIEF)).toBe(false);
  });

  it("does not treat a long prose brief as a spec", () => {
    expect(LONG_BRIEF.length).toBeGreaterThan(1500);
    expect(isPrescriptiveSpec(LONG_BRIEF)).toBe(false);
  });

  it("needs more than one kind of precision", () => {
    const oneUrl = `${LONG_BRIEF}\nUse this hero video: https://cdn.example.com/hero.mp4`;
    expect(isPrescriptiveSpec(oneUrl)).toBe(false);
  });
});

describe("specRequirements / missingFromSpec", () => {
  const req = specRequirements(HTML_SPEC);

  it("pulls out the asset files, ids and keyframes", () => {
    expect(req.assetFiles).toEqual(
      expect.arrayContaining([
        "3c83091e-4046-4fd6-adbb-2edb728be79a.mp4",
        "d6fb8b6b-c15e-4aaa-9cf7-45bbb5e33372.jpg",
      ]),
    );
    expect(req.ids).toEqual(
      expect.arrayContaining(["mars-background", "preloader", "portal-canvas", "portal", "planet-title"]),
    );
    expect(req.keyframes).toEqual(["reveal-down"]);
  });

  it("does not require a bare base URL or a documentation link", () => {
    expect(req.urls).toEqual([]);
    const withDocs = specRequirements(
      "Set it up via https://ui.shadcn.com/docs/installation then use https://cdn.site.com/a.png.",
    );
    expect(withDocs.urls).toEqual(["https://cdn.site.com/a.png"]);
  });

  it("reports nothing missing for a faithful implementation", () => {
    const files = {
      "app/spec-data.ts": `const BASE = "https://assets.example.com/planet-jumping";
        export const MARS_BG = \`\${BASE}/3c83091e-4046-4fd6-adbb-2edb728be79a.mp4\`;
        export const TO_EARTH = \`\${BASE}/fc3ded42-e845-41f3-a830-5cab512d79cd.mp4\`;
        export const MERCURY = \`\${BASE}/d6fb8b6b-c15e-4aaa-9cf7-45bbb5e33372.jpg\`;`,
      "app/page.tsx": `<main className="experience"><video id="mars-background" />
        <div id="preloader"><video id="preloader-video" /></div><canvas id="portal-canvas" />
        <button id="portal" /><h1 id="planet-title">MARS</h1></main>`,
      "app/spec.css": "@keyframes reveal-down {from{opacity:0} to{opacity:1}}",
    };
    expect(missingFromSpec(req, files)).toEqual([]);
  });

  it("names what a paraphrased implementation dropped", () => {
    const files = {
      "app/page.tsx": `<main><video src="https://picsum.photos/seed/mars/1200/800" id="bg" /></main>`,
    };
    const missing = missingFromSpec(req, files);
    expect(missing).toContain("asset 3c83091e-4046-4fd6-adbb-2edb728be79a.mp4");
    expect(missing).toContain('element id "portal-canvas"');
    expect(missing).toContain("@keyframes reveal-down");
  });
});
