import { WEBSITE_STEP_LABELS } from "../spec";
import type { WorkReceipt } from "./receipt";
import { comparisonEvidence, type HighlightBox } from "./visual-diff";

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const display = (value: string) => value.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase());
const compact = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);

const stepLabels: Record<string, string> = {
  ...WEBSITE_STEP_LABELS, inspect: "Inspect project evidence", draft: "Draft a recommendation", publish: "Publish the internal report",
  verify: "Verify the published report", reviewProject: "Review scoped project evidence",
};
const statusLabels: Record<string, string> = { working: "In progress", awaiting: "Awaiting approval", escalated: "Needs attention", recommended: "Recommendation ready", observed: "Observation complete" };
const eventLabels: Record<string, string> = {
  work_queued: "Work queued", plan_checkpointed: "Plan saved", step_completed: "Step completed", project_evidence_reviewed: "Project evidence reviewed",
  website_started: "Preview build started", website_verified: "Preview verification recorded", preview_review_started: "Preview checks started",
  preview_review_summarized: "Verification summary saved", approve: "Owner approved", website_approved: "Owner approved preview change", escalated: "Sent for review",
};

function list(items: string[], empty: string) {
  return items.length ? `<ul>${items.map((item) => `<li>${escape(item)}</li>`).join("")}</ul>` : `<p class="muted">${escape(empty)}</p>`;
}

function facts(items: [string, string][]) {
  return `<dl class="facts">${items.map(([label, detail]) => `<div><dt>${escape(label)}</dt><dd>${escape(detail)}</dd></div>`).join("")}</dl>`;
}

function checkLog(verification: NonNullable<WorkReceipt["verification"]>) {
  const checks = verification.checks.slice(0, 160);
  const rows = checks.map((check) => {
    const detail = escape(compact(check.message || "No recorded message", 900));
    const reason = check.skippedReason && check.skippedReason !== check.message ? `<p class="muted">${escape(compact(check.skippedReason, 450))}</p>` : "";
    const evidence = ["failed", "error"].includes(check.status) ? (check.evidence ?? []).filter(({ kind }) => kind !== "screenshot").slice(0, 2) : [];
    const scope = [display(check.category), check.route ?? check.file].filter(Boolean).join(" · ");
    const duration = Number.isFinite(check.durationMs) && check.durationMs > 0 ? `<small>${Math.round(check.durationMs)} ms</small>` : "";
    return `<tr><td><strong>${escape(check.name)}</strong><small>${escape(scope)}</small></td><td><span class="chip ${escape(check.status)}">${escape(display(check.status))}</span>${duration}</td>
      <td>${detail}${reason}${evidence.map(({ kind, text }) => `<p class="evidence"><strong>${escape(display(kind))}</strong> ${escape(compact(text, 420))}</p>`).join("")}</td></tr>`;
  }).join("");
  const extra = verification.checks.length - checks.length;
  return `<section><h2>Individual check results</h2><p class="intro">Each row shows the recorded result for the check. Skipped checks include the reason in the detail column.</p>
    <table class="checks"><thead><tr><th>Check and scope</th><th>Result</th><th>Recorded detail</th></tr></thead><tbody>${rows}</tbody></table>
    ${extra > 0 ? `<p class="muted">${extra} further checks are available in the project’s verification record.</p>` : ""}</section>`;
}

function annotations(boxes: HighlightBox[]) {
  return boxes.map((box, index) => `<span class="annotation" style="left:${box.x * 100}%;top:${box.y * 100}%;width:${box.width * 100}%;height:${box.height * 100}%"><b>${index + 1}</b></span>`).join("");
}

async function visualEvidence(receipt: WorkReceipt, receiptUrl: string) {
  const comparison = receipt.comparison;
  if (!comparison) return "";
  const route = comparison.routes.find((entry) => entry.changed && (entry.before?.desktop && entry.after?.desktop || entry.before?.mobile && entry.after?.mobile));
  const completeRoutes = comparison.routes.filter(({ before, after }) => Boolean(before?.desktop && after?.desktop || before?.mobile && after?.mobile));
  const device = route?.before?.desktop && route.after?.desktop ? "desktop" : "mobile";
  const pair = route ? await comparisonEvidence(comparison, route.path, device).catch(() => null) : null;
  const details = comparison.files.length ? `<h3>Changed source files</h3>${list(comparison.files.slice(0, 35), "No changed files recorded.")}${comparison.files.length > 35 ? `<p class="muted">${comparison.files.length - 35} more files changed.</p>` : ""}` : "";
  const imageCards = pair ? [
    { name: "Before", revision: comparison.beforeRevision, image: pair.original }, { name: "After", revision: comparison.afterRevision, image: pair.updated },
  ].map(({ name, revision, image }) => `<figure><figcaption><strong>${name}</strong><span>Revision ${revision ?? "unavailable"}</span></figcaption><div class="capture ${device}"><img src="data:image/png;base64,${image.toString("base64")}" alt="${name} ${device} capture">${annotations(pair.boxes ?? [])}</div></figure>`).join("") : "";
  return `<section><h2>Website revision evidence</h2><p class="intro">${completeRoutes.length} ${completeRoutes.length === 1 ? "page has" : "pages have"} paired captures. <a href="${escape(`${receiptUrl}#comparison`)}">Open the browser comparison</a> to choose the page and device.</p>
    ${pair && route ? `<div class="visual"><h3><code>${escape(route.path)}</code> · ${display(device)} capture</h3><p class="muted">${pair.boxes?.length ? "Matching red boxes identify the same changed areas in both revisions." : "The captures are shown at the saved viewport size."}</p><div class="captures">${imageCards}</div></div>` : ""}
    ${comparison.notice ? `<p class="muted">${escape(comparison.notice)}</p>` : ""}${details}</section>`;
}

const stylesheet = `
  @page { size:A4; margin:17mm 18mm 19mm; } * { box-sizing:border-box; }
  body { margin:0; color:#182536; font:10.5pt/1.46 'Segoe UI', Arial, sans-serif; overflow-wrap:anywhere; }
  header { color:#fff; background:#122433; padding:20pt 22pt 19pt; border-radius:13pt; border-bottom:5pt solid #64dfba; break-inside:avoid; }
  h1 { margin:7pt 0 10pt; color:#fff; font:900 30pt/1.04 'Arial Black','Segoe UI',sans-serif; letter-spacing:-.035em; }
  h2 { font:750 17pt/1.15 'Segoe UI',Arial,sans-serif; margin:0 0 7pt; color:#102637; letter-spacing:-.025em; break-after:avoid; }
  h3 { font-size:11pt; margin:10pt 0 4pt; break-after:avoid; }
  .brand { color:#9af2d3; font-size:8pt; font-weight:800; letter-spacing:.135em; }
  .byline { color:#dce9ec; margin:0; }
  main { padding-top:15pt; } section { margin-bottom:16pt; } p { margin:0 0 6pt; }
  .overview { padding:12pt 14pt; background:#eaf8f3; border-left:4pt solid #25816a; break-inside:avoid; }
  .overview h2 { margin-bottom:4pt; } .overview p { margin:0; }
  .muted,.intro,small,dt { color:#4a5e6c; } .intro { margin-bottom:8pt; }
  .text { white-space:pre-wrap; } ul { margin:5pt 0 0; padding-left:15pt; } li { padding:0 0 3pt; break-inside:avoid; }
  .facts { display:grid; grid-template-columns:1fr 1fr; margin:9pt 0 0; border-top:1pt solid #d6e0e4; }
  .facts div { border-bottom:1pt solid #d6e0e4; padding:6pt 10pt 6pt 0; break-inside:avoid; }
  dt { font-size:8pt; font-weight:700; text-transform:uppercase; letter-spacing:.045em; } dd { margin:1pt 0 0; }
  table { width:100%; border-collapse:collapse; table-layout:fixed; }
  caption { text-align:left; } thead { display:table-header-group; } tr { break-inside:avoid; }
  th { color:#fff; background:#204652; font-weight:700; text-align:left; padding:6pt 7pt; }
  td { border-bottom:1pt solid #dce5e8; vertical-align:top; padding:6pt 7pt; } tbody tr:nth-child(even) { background:#f2f7f7; }
  .checks th:nth-child(1) { width:33%; } .checks th:nth-child(2) { width:18%; } .timeline th:nth-child(1) { width:26%; }
  small { display:block; line-height:1.28; margin-top:2pt; font-size:8pt; } .evidence { font-size:8.8pt; color:#495b68; margin:4pt 0 0; }
  .chip { display:inline-block; border-radius:4pt; background:#e4ebf1; color:#354861; padding:1pt 5pt; font-size:8.5pt; font-weight:700; }
  .passed { background:#d6f4e9; color:#17624d; } .failed,.error { background:#ffe6e6; color:#992e3a; }
  .visual { break-inside:avoid; } .captures { display:grid; grid-template-columns:1fr 1fr; gap:8pt; }
  figure { min-width:0; margin:0; border:1pt solid #d6e0e4; border-radius:7pt; overflow:hidden; background:#f2f7f7; }
  figcaption { display:flex; justify-content:space-between; padding:4pt 7pt; } figcaption span { color:#4a5e6c; font-size:9pt; }
  .capture { position:relative; width:100%; margin:auto; } .capture.mobile { max-width:43mm; }
  .capture img { display:block; width:100%; height:auto; }
  .annotation { position:absolute; border:1.9pt solid #c5273a; border-radius:2pt; background:rgba(218,30,52,.08); }
  .annotation b { position:absolute; bottom:100%; left:0; color:white; background:#a5192d; border-radius:2pt; padding:0 2pt; font-size:7pt; }
  a { color:#096859; font-weight:650; } code { font-size:10pt; }
`;

export async function renderReceiptPdfHtml(receipt: WorkReceipt, requestUrl: string, operatorId: string, workId: string) {
  const formatter = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: receipt.operator.timezone });
  const date = (value: Date | string) => formatter.format(new Date(value));
  const receiptUrl = new URL(`/operators/${encodeURIComponent(operatorId)}/work/${encodeURIComponent(workId)}`, requestUrl).href;
  const status = statusLabels[receipt.status] ?? display(receipt.status);
  const verification = receipt.verification;
  const summary = verification ? `${verification.passed} passed, ${verification.failed} failed, ${verification.skipped} skipped, and ${verification.errored} check errors.` : receipt.verified[0];
  const meta: [string, string][] = [
    ["Operator", receipt.operator.name], ["Project", receipt.project.name], ["Triggered by", receipt.origin], ["Work record", workId],
    ["Created", date(receipt.createdAt)], ["Last updated", date(receipt.updatedAt)],
  ];
  if (receipt.plan) meta.push(["Mode at planning", display(receipt.plan.mode)], ["Recorded progress", `${receipt.completedSteps} of ${receipt.plan.steps.length} plan steps completed`]);
  if (receipt.approval.status) meta.push(["Owner approval", `${display(receipt.approval.status)}${receipt.approval.decidedAt ? ` · ${date(receipt.approval.decidedAt)}` : ""}`]);
  if (receipt.approval.expiresAt && receipt.status === "awaiting") meta.push(["Approval due", date(receipt.approval.expiresAt)]);
  if (receipt.job?.startedAt) meta.push(["Worker started", date(receipt.job.startedAt)]);
  if (receipt.job?.finishedAt) meta.push(["Worker finished", date(receipt.job.finishedAt)]);
  if (receipt.observedAt) meta.push(["Evidence collected", date(receipt.observedAt)]);
  if (receipt.job) meta.push(["Job record", `${receipt.job.kind} · ${receipt.job.status} · ${receipt.job.id}`]);
  if (receipt.recordId) meta.push(["Verification record", receipt.recordId]);
  if (verification) meta.push(["Verification scope", `Revision ${verification.generation} · ${display(verification.mode)}`]);
  const activity = receipt.audit.map(({ event, detail, createdAt, costPaise }) => `<tr><td>${escape(date(createdAt))}</td><td><strong>${escape(eventLabels[event] ?? display(event))}</strong>${detail ? `<small>${escape(detail)}</small>` : ""}${costPaise ? `<small>Recorded cost · ${escape(new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(costPaise / 100))}</small>` : ""}</td></tr>`).join("");
  const sources = [...receipt.links, { label: "Open the complete receipt in Pixie", href: receiptUrl }].flatMap(({ label, href }) => {
    try {
      const link = new URL(href, requestUrl);
      return ["https:", "http:"].includes(link.protocol) ? [`<li><a href="${escape(link.href)}">${escape(label)}</a></li>`] : [];
    } catch { return []; }
  }).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(receipt.title)} | Pixie work report</title><style>${stylesheet}</style></head><body>
    <header><p class="brand">PIXIE / OPERATOR WORK REPORT</p><h1>${escape(receipt.title)}</h1><p class="byline">${escape(receipt.operator.name)} · ${escape(receipt.project.name)} · ${escape(date(receipt.updatedAt))}</p></header>
    <main><section class="overview"><h2>${escape(status)}</h2><p>${escape(summary ?? "This task has no recorded verification result.")}</p></section>
    <section><h2>Assignment and scope</h2><p class="text">${escape(receipt.request)}</p>${receipt.revisionNote ? `<p><strong>Revision note</strong> ${escape(receipt.revisionNote)}</p>` : ""}${facts(meta)}</section>
    <section><h2>Work performed</h2>${list(receipt.changed, "No completed work is recorded yet.")}
    ${receipt.result ? `<h3>Recorded result</h3><p class="text">${escape(receipt.result)}</p>` : ""}
    ${receipt.plan ? `<h3>Plan and progress</h3><ol>${receipt.plan.steps.map((step, index) => `<li>${escape(stepLabels[step] ?? display(step))} · ${index < receipt.completedSteps ? "Completed" : index === receipt.completedSteps && ["working", "queued", "awaiting"].includes(receipt.status) ? "Next in the plan" : "Pending completion"}</li>`).join("")}</ol>` : ""}</section>
    ${await visualEvidence(receipt, receiptUrl)}
    <section><h2>Verification summary</h2>${list(receipt.verified, "No verification result is recorded.")}
    ${verification?.completedAt ? `<p class="muted">Verification ran from ${escape(date(verification.startedAt))} to ${escape(date(verification.completedAt))}.</p>` : ""}
    ${receipt.analysisKind === "researchReview" ? '<p class="muted">Research evidence came from saved project documents or prior research records. Source links are listed at the end.</p>' : ""}
    ${receipt.analysisKind === "gitReview" ? '<p class="muted">The branch, commit, changed files and checks come from the saved Git result for this project.</p>' : ""}</section>
    <section><h2>Open items and coverage limits</h2>${list(receipt.open, "No open items were recorded.")}${receipt.decision ? `<p><strong>Owner decision</strong> ${escape(receipt.decision)}</p>` : ""}</section>
    ${receipt.goals.length ? `<section><h2>Goal progress when inspected</h2>${list(receipt.goals.map((goal) => `${goal.statement} · ${goal.value === null ? "Unavailable" : goal.value} of ${goal.target}`), "No goal progress was recorded.")}</section>` : ""}
    ${verification?.checks.length ? checkLog(verification) : ""}
    ${verification?.repairAttempts?.length ? `<section><h2>Recorded repair attempts</h2>${list(verification.repairAttempts.map(({ attempt, strategy, outcome, filesChanged }) => `Attempt ${attempt} · ${display(strategy)} · ${display(outcome)}${filesChanged.length ? ` · ${filesChanged.join(", ")}` : ""}`), "No repair attempts were recorded.")}</section>` : ""}
    ${activity ? `<section><h2>Activity and decisions</h2><table class="timeline"><thead><tr><th>Time</th><th>Recorded event</th></tr></thead><tbody>${activity}</tbody></table></section>` : ""}
    <section><h2>Results and sources</h2><ul>${sources}</ul></section></main></body></html>`;
}

export const receiptPdfFooter = '<div style="font:8px Segoe UI,Arial,sans-serif;color:#435a69;display:flex;justify-content:space-between;width:100%;margin:0 18mm;border-top:1px solid #d6e0e4;padding-top:5px"><span>PIXIE · OPERATOR WORK REPORT</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>';
