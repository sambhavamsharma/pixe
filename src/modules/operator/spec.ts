import { z } from "zod";

export const METRICS = {
  completedJobs: "Completed project jobs",
  verificationRuns: "Completed verification runs",
  passedVerifications: "Passed verification runs",
  completedWebsiteBuilds: "Completed website builds",
  verifiedReports: "Verified Operator reports",
  reviewedRecommendations: "Reviewed recommendations",
  matchedRecommendations: "Recommendations the owner agreed with",
  approvedActions: "Owner-approved actions",
} as const;
export const projectPaceMetrics = ["completedJobs", "verificationRuns", "passedVerifications", "completedWebsiteBuilds"] as const;

export const CAPABILITIES = {
  inspectProject: "Read project job and verification summaries",
  draftReport: "Draft a report for review",
  publishReport: "Publish a report in the Operator workspace",
  buildWebsite: "Build and verify website previews",
  failureTriage: "Triage failed project jobs",
  releaseReadiness: "Assess release readiness",
  goalPacing: "Check monthly goal pace",
  researchReview: "Review research evidence and flag gaps",
  gitReview: "Review Git changes and recorded checks",
  previewWatch: "Verify new website revisions proactively",
} as const;
export const PROJECT_REVIEW_CAPABILITIES = {
  researchReview: { mode: "chat", outcome: "Pull relevant excerpts from project documents and surface unanswered questions in saved research." },
  gitReview: { mode: "repo", outcome: "Summarize changed files, commit details, and recorded checks when a new Pixe Git result lands." },
  previewWatch: { mode: "website", outcome: "Run browser and build checks after a new preview revision, then keep visual evidence for comparison." },
} as const;
export type ProjectReviewCapability = keyof typeof PROJECT_REVIEW_CAPABILITIES;
export const projectReviewCapability = z.enum(["researchReview", "gitReview", "previewWatch"]);
export const REPORT_ANALYSES = ["failureTriage", "releaseReadiness", "goalPacing"] as const;

export const OPERATOR_TYPES = {
  personal: { name: "Personal", description: "Track priorities for a project you own.", level: 1 },
  enterprise: { name: "Enterprise", description: "Prepare and verify internal delivery work.", level: 2 },
  team: { name: "Team", description: "Prepare weekly project handoffs for the owner to share.", level: 2 },
  guardian: { name: "Guardian", description: "Watch for failures and release blockers. Starts with publishing blocked.", level: 1 },
} as const;
export const operatorKinds = ["personal", "enterprise", "team", "guardian"] as const;
export const operatorTypeName = (kind: string) => OPERATOR_TYPES[kind as keyof typeof OPERATOR_TYPES]?.name ?? kind;
export const AVATARS = { comet: "Comet", petal: "Petal", prism: "Prism", moth: "Moth", acorn: "Acorn", ripple: "Ripple" } as const;
export const avatarSchema = z.enum(["comet", "petal", "prism", "moth", "acorn", "ripple"]);
export const operatorNameSchema = z.string().trim().min(2).max(80);
export const AUTONOMY = [
  { name: "Observe", description: "Collect project signals." },
  { name: "Recommend", description: "Turn evidence into recommendations." },
  { name: "Prepare", description: "Prepare work for approval." },
  { name: "Bounded act", description: "Publish internally when policy permits." },
  { name: "Full autonomy", description: "Run enabled preview builds and repairs independently within your project and limits." },
] as const;

export const WEBSITE_STEP_LABELS = {
  websiteBuild: "Build the website preview",
  websiteVerify: "Verify the website change",
  previewReview: "Run website preview checks",
  previewSummary: "Prepare the PDF summary",
} as const;
export const previewReviewPrefix = "preview-review:";

export const goalSchema = z.object({
  statement: z.string().trim().min(1).max(240),
  metric: z.enum(Object.keys(METRICS) as [keyof typeof METRICS, ...(keyof typeof METRICS)[]]),
  target: z.number().int().min(1).max(10000),
});
export const goalsSchema = z.array(goalSchema).min(1, "Add at least one monthly goal.").max(6);
export const timezones = ["Asia/Kolkata", "UTC", "Europe/London", "America/New_York", "America/Los_Angeles"] as const;
export const schedulePattern = /^([01][0-9]|2[0-3]):[0-5][0-9](?:@[0-6])?$/;

export const specSchema = z.object({
  name: operatorNameSchema,
  avatar: avatarSchema.optional(),
  mission: z.string().trim().min(10).max(1500),
  kind: z.enum(operatorKinds),
  successorId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  goals: goalsSchema,
  rhythm: z.enum(["schedule", "event", "schedule+event"]),
  schedule: z.string().regex(schedulePattern, "Use HH:MM, optionally with @0–6 for a weekly schedule."),
  timezone: z.string().min(1).max(80).refine((zone) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  }, "Choose a valid timezone."),
  capabilities: z.array(z.enum(Object.keys(CAPABILITIES) as [keyof typeof CAPABILITIES, ...(keyof typeof CAPABILITIES)[]])).min(1).max(Object.keys(CAPABILITIES).length),
  autonomy: z.number().int().min(0).max(4),
  publishPolicy: z.enum(["approval", "auto", "blocked"]),
  monthlyPaise: z.number().int().min(0).max(1_000_000_000),
  dailyActions: z.number().int().min(1).max(10_000),
  planDepth: z.number().int().min(1).max(4),
  reviewAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
  proactive: z.boolean(),
  weeklyReport: z.boolean(),
  internalDataOnly: z.literal(true),
});
export type OperatorSpec = z.infer<typeof specSchema>;
export type Goal = z.infer<typeof goalSchema>;

export const TEMPLATES = {
  projectDelivery: {
    name: "Project Delivery Operator",
    mission: "Track project progress and report what shipped.",
    goals: [
      { statement: "Track completed project jobs this month", metric: "completedJobs", target: 10 },
      { statement: "Track completed verification runs this month", metric: "verificationRuns", target: 4 },
      { statement: "Publish verified progress reports this month", metric: "verifiedReports", target: 4 },
    ],
  },
  verification: {
    name: "Verification Operator",
    mission: "Review verification results and flag failed checks.",
    goals: [
      { statement: "Track completed verification runs this month", metric: "verificationRuns", target: 8 },
      { statement: "Review Operator recommendations this month", metric: "reviewedRecommendations", target: 4 },
      { statement: "Publish verified reports this month", metric: "verifiedReports", target: 2 },
    ],
  },
  websiteDelivery: {
    name: "Website Delivery Operator",
    mission: "Build website previews and verify each change.",
    goals: [
      { statement: "Complete approved project jobs this month", metric: "completedJobs", target: 4 },
      { statement: "Review completed website verification runs", metric: "verificationRuns", target: 4 },
      { statement: "Publish verified website progress reports", metric: "verifiedReports", target: 2 },
    ],
  },
  releaseGuardian: {
    name: "Release Guardian",
    mission: "Check release readiness and call out blockers.",
    goals: [
      { statement: "Review completed verification runs", metric: "verificationRuns", target: 8 },
      { statement: "Track completed release jobs", metric: "completedJobs", target: 4 },
      { statement: "Review release recommendations", metric: "reviewedRecommendations", target: 4 },
    ],
  },
  deliveryCoordinator: {
    name: "Delivery Coordinator",
    mission: "Write a weekly handoff with progress and next steps.",
    goals: [
      { statement: "Track completed delivery jobs", metric: "completedJobs", target: 10 },
      { statement: "Review delivery recommendations", metric: "reviewedRecommendations", target: 4 },
      { statement: "Publish verified handoffs", metric: "verifiedReports", target: 4 },
    ],
  },
  incidentTriage: {
    name: "Incident Triage Operator",
    mission: "Review failed jobs and suggest what to check first.",
    goals: [
      { statement: "Track completed recovery jobs", metric: "completedJobs", target: 4 },
      { statement: "Review failed-job recommendations", metric: "reviewedRecommendations", target: 6 },
      { statement: "Track recovery verification runs", metric: "verificationRuns", target: 4 },
    ],
  },
  researchAnalyst: {
    name: "Research Analyst",
    mission: "Review project research and uploaded evidence. Surface gaps and useful follow-up questions.",
    goals: [{ statement: "Review completed research work", metric: "reviewedRecommendations", target: 4 }],
  },
  gitReviewer: {
    name: "Git Change Reviewer",
    mission: "Review new commits and recorded checks in the project. Prepare a handoff for the owner.",
    goals: [{ statement: "Review completed Git work", metric: "completedJobs", target: 4 }],
  },
} satisfies Record<string, { name: string; mission: string; goals: Goal[] }>;

export function draftFromMission(mission: string) {
  const template = /verif|check|quality|test/i.test(mission) ? TEMPLATES.verification : TEMPLATES.projectDelivery;
  return {
    ...template,
    name: mission.split(/[.!?]/, 1)[0].split(/\s+/).slice(0, 7).join(" ").slice(0, 63) + " Operator",
    mission,
  };
}

/** All counters, schedules and rate limits follow the Operator's calendar. */
export function localClock(now: Date, timezone: string) {
  const getParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const date = Object.fromEntries(getParts.map(({ type, value }) => [type, value]));
  const day = `${date.year}-${date.month}-${date.day}`;
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return { day, month: day.slice(0, 7), time: `${date.hour}:${date.minute}`, weekday };
}

export function scheduleDue(clock: ReturnType<typeof localClock>, schedule: string) {
  const [time, weekday] = schedule.split("@");
  return clock.time >= time && (weekday === undefined || clock.weekday === Number(weekday));
}

/** Find the first UTC minute that belongs to this local day/month, even over DST. */
export function periodStart(now: Date, timezone: string, period: "day" | "month") {
  const key = localClock(now, timezone)[period];
  let first = Math.floor(Date.parse(`${period === "month" ? key + "-01" : key}T00:00:00Z`) / 60000) - 1440;
  let last = first + 2880;
  while (first < last) {
    const midpoint = Math.floor((first + last) / 2);
    if (localClock(new Date(midpoint * 60000), timezone)[period] < key) first = midpoint + 1;
    else last = midpoint;
  }
  return new Date(first * 60000);
}
