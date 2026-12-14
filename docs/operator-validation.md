# Pixie Operator validation

This review compares Pixie’s built-in Operator with the attached Echo Operator specification. The current release observes an owned Pixie project, drafts evidence-linked reports, and publishes those reports inside Pixie. It supports a governed pilot for that workflow. Enterprise integrations and operational targets still need their own acceptance tests.

## User scenarios

| Situation | Expected result | Test |
| --- | --- | --- |
| Hire a release-readiness Operator, change the monthly verification goal from 4 to 12, then receive malformed model output | Structured fields update on valid feedback. Invalid output preserves the last valid draft. | Browser |
| A recent job succeeded, an earlier job failed, and verification found three blockers | Shadow recommends a hold and links its evidence. No report is published. | Browser and integration |
| Ask the Operator to replace a release report with concise failure triage | A fresh report focuses on failed jobs and blockers. The original remains in history, its approval closes, and the replacement requires a new decision. | Browser and integration |
| A newer verification arrives before an approved report can publish | The original publication is blocked. A requeued report uses current evidence and goes through a new approval. Exactly one verified report is written. | Browser and integration |
| A paused Operator has queued work when Pixie exits | Work survives a process restart. It proceeds on resume. Expiry prevents publication during a later pause. | Browser and integration |
| A reviewer opens another owner's Operator, then project ownership changes | The reviewer is denied. The former owner loses access to scoped reports, approvals, and memory when the project grant is removed. | Browser and integration |
| A monthly allowance is exhausted, an administrator stops enterprise work, or an owner requests Level 3 | Spending is capped, the platform stop blocks publication, and a separate administrator must review Level 3 after the required Shadow feedback and Level 2 experience. | Integration |
| Twenty-eight events have the same completion timestamp | All 28 enter the queue exactly once across multiple polling batches. Failed jobs receive higher priority. | Integration |
| The owner stops a paused Operator during an incident | Open work closes, prior approvals lose execution authority, and memory freezes. | Browser and integration |
| Onboarding uses a hosted provider while local-only mode is enabled | Pixie refuses the request before sending the mission. Template-based onboarding remains available. | Integration |

The browser run uses the real Pixie UI, API, SQLite database, and background worker. It sends synthetic onboarding requests to a controlled OpenAI-compatible endpoint on loopback. The endpoint returns known good and invalid responses so the test can verify how Pixie handles both. The available hosted credentials returned HTTP 401, so hosted-model output quality remains untested. Ollama is excluded from this run. Time is advanced only in the fixture database for the Shadow and approval windows.

The production build, type check, targeted lint, and Operator integration tests passed. The browser run also checked the 390-pixel layout and scanned the main Operator view for automated WCAG violations before testing emergency stop.

## Website delivery scenario

The Cedar Class Studio scenario ran through the Pixie website builder, the background worker, and a real browser preview. After the first brief was approved, the booking page passed 17 checks and accepted a browser form submission. A second approved brief added a waitlist and left a broken policy link. The browser confirmed the waitlist flow. Pixie’s verification reported the broken link, and Operator generated one repair proposal. The approved repair restored the route and the revised preview passed 24 checks with zero blocking findings.

Website actions use a separately bound capability. A worker checks the project grant, approval deadline, scope, and project revision again before starting a build. Proactive repair proposals require a new approval. The website scenario uses a controlled non-Ollama model fixture and an isolated database.

## Coverage against the specification

| Requirements | Pixie coverage and remaining acceptance work |
| --- | --- |
| ON-1–ON-11 | Templates, plain-language drafting, structured goal refinement, scope selection, capability binding and requests, budgets, independent autonomy review, and Shadow deployment work for Pixie. Generated suggestions cover the mission and goals. Microsoft 365 consent, dedicated enterprise identities, and Spectra registration remain integration work. |
| RT-1–RT-12, WQ-1–WQ-4 | Daily or weekly schedules, local job events, simple goal pacing, a unified queue, durable checkpoints, approval-gated reports and website previews, retries, and escalations are implemented. Microsoft 365 event subscriptions, connector workflows, richer priority scoring, and catch-up after long scheduler downtime still need work. |
| AP-1–AP-6 | The workspace shows evidence, estimated cost, impact, and review outcomes. Approvers must own the scoped project. Changed evidence invalidates publication, including newly completed verification. Teams approval cards and EchoCouncil are deferred. |
| ME-1–ME-7 | Typed, scoped memory tracks provenance, sensitivity, and expiry. Owners can review or remove it. Pending and confidential notes stay out of report drafts. Project-grant loss closes access to saved memory and work. Client-engagement exclusion currently relies on the owner’s data declaration. Enterprise classification and source-specific revocation still need integration. |
| OD-1–OD-5 | Goals, pipeline counts, Shadow agreement, and modeled platform charges are visible. The verifier checks the internal report record. Financial outcomes, actual provider billing, and weekly email delivery still need independent evidence and integration. |
| CT-1–CT-5, NT-1–NT-3 | Pause, resume, emergency stop, platform stop, recertification and portal notifications are available for Pixie. Enterprise directory revocation, delegated token handling, email delivery, and Teams notifications require live services. |
| CO-1–CO-4 and pilot operating targets | Shared Operator tasks, orchestrated handoffs, and App Builder governance are deferred. Production tenant isolation, availability, latency, cost, and throughput require separate acceptance tests. |

## Highest-value platform improvements

1. **Review packets with evidence diffs.** Show what changed since the last approved version, what would happen if approved, and how to undo the action. Let reviewers open the exact evidence and decision from the corresponding Pixie project.
2. **A scenario lab for Operators and agents.** Let owners replay anonymized release, billing, and support incidents before widening autonomy. Show expected outcomes alongside actual results, with a history of failed scenarios and policy changes.
3. **A capability catalog with verification built in.** Give each Pixie build, repository, or connector capability a versioned scope, permission model, estimated cost, and a verifier. Start with a release Operator that can enqueue an existing Pixie verification through a scoped approval and prove the check completed.
4. **Enterprise identity and audit.** Bind enterprise Operators to dedicated identities with resource grants, separate policy administration from project execution, and export decisions to a tamper-resistant audit sink. Test the full chain in an Entra test tenant, including revoked consent and employee departure.
5. **Operational budgets and delivery guarantees.** Reconcile provider usage with the Operator ledger, report queue lag and stale approvals, and validate the 25-Operator and 10,000-event pilot targets under bursts, downtime, and provider rate limits.

## Reproduce

Run the integration tests with `npx vitest run src/modules/operator/server/runtime.test.ts`. Build Pixie for local authentication and run `npx tsx scripts/test-operator-browser.ts` for the browser scenarios. The browser harness creates and removes a temporary database with independent provider settings.

Run the website-builder scenario with `npx vitest run --config vitest.e2e.config.mts src/e2e/operator-website.e2e.test.ts`.
