const m = await import("./src/agent/index.ts");
const t0 = Date.now();
const res = await m.runProjectTask({
  projectId: "7c1468b6-73e0-433e-8578-2edb40efc01b",
  value: "Build a faculty profile page for Professor Poonam Bhagat, who teaches Computer Science at PCU Pune. Put everything in app/page.tsx as a single self-contained file: a header with her name and title, an about section, a list of courses she teaches, research interests, and a contact section. Do not create any other component files. Use Tailwind classes only, clean professional academic design.",
});
console.log("finished in", ((Date.now()-t0)/1000/60).toFixed(1), "min |", JSON.stringify(res).slice(0, 200));
process.exit(0);
