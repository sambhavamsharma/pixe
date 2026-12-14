# Echo Operator conformance audit

Audited Pixie locally on December 13, 2026 against [Echo Operator draft v0.1](<C:/Users/washe/Downloads/operator.md>). Both profiles used Chromium, a production Next.js build, the real worker, and a fresh SQLite database. The audit used normal Pixie UI and authenticated API calls, isolated projects, and the wall clock. The local model ran through [llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b13171) with [Qwen2.5-1.5B-Instruct](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/blob/main/qwen2.5-1.5b-instruct-q4_k_m.gguf). Ollama and the older fixture-based validation run were excluded. Case IDs refer to [execution evidence](operator-audit-evidence.json) and the [audit runner](../scripts/audit-operator.ts).

**PASS** means the requirement was observed within the stated scope. **FAIL** means an observed result or the implementation itself establishes a gap. **BLOCKED** means acceptance needs an unavailable integration, identity, environment, waiting period, or other dependency. A successful local component check counts as partial evidence for blocked requirements. The review treats v0.1 decisions and validation notes as acceptance context and uses local Pixie as the authorized execution boundary.

The 57 numbered requirements total **21 PASS, 10 FAIL and 26 BLOCKED**. All 17 local scenarios passed in the production audit and focused retests. The results support a local Shadow workflow. Enterprise pilot sign-off requires the blocked identity, action, integration and operating controls to be proven in an authorized environment.

## User scenarios

| Case | Task given to Pixie |
| --- | --- |
| A01 | Hire an L1 Personal delivery Operator and attempt immediate activation. |
| A02 | Hire an Enterprise website Operator at requested L3, exercise independent deployment review, assign a real brief and attempt a write while in Shadow. |
| A03 | Let the worker pick up a scheduled evaluation and independently flag at-risk monthly goals. |
| A04 | Evaluate now, accept the Shadow recommendation and inspect goals, agreement and the mobile layout. |
| A05 | Open, queue work in, remove and scope against resources across the two audit profiles. |
| A06 | Assign, prioritize and dismiss work, then review the learning and promote, edit and forget it. |
| A07 | Restart the actual app process during a pause, then resume queued work and check for duplicates. |
| A08 | Exercise Personal-type, Enterprise-type and global stops with work ready to run, then release each stop. |
| A09 | Run up against spending and daily action limits and inspect the warning and refusal. |
| A10 | Wait for a real review deadline, then recertify a suspended Operator. |
| A11 | Verify a website in the real Pixie preview, observe its job in the correct queue and repeat verification with a broken stylesheet import. |
| A12 | Remove the isolated scoped project and check that its work and memory disappear before automatic suspension. |
| A13 | Emergency-stop an Enterprise queue and attempt a memory write after the stop. |
| A14 | Use real model inference through Pixie to generate and refine structured goals. |
| A15 | Attempt to draft via a hosted configuration with local-only enabled, then draft from a local template. |
| A16 | Exercise incident review and release, redeploy to Shadow and confirm cancelled work stays closed. |
| A17 | Change Enterprise autonomy from L2 to L1 and back, inspect the audit trail, and request premature promotion to L3. |

Local profiles are a same-device workflow boundary. Each browser session exercised the application checks for its current profile. Production identity isolation depends on real authenticated principals. All consequential requests in this run targeted disposable Pixie data. Positive business actions, approved website writes and financial outcomes remain unverified while the Operators are in Shadow.

## Functional requirements

| ID | Status | Evidence and limits |
| --- | --- | --- |
| ON-1 | PASS | A01 and A02 selected templates and supplied custom responsibilities in the wizard. |
| ON-2 | FAIL | `operator.propose` returns only name, mission, and goals. Rhythm, scope and capability suggestions are outside its response schema. The spec's 90% goal measurability target is unmeasured across samples for each template. |
| ON-3 | FAIL | A14 used real model inference in the browser to change the verification target from 2 to 12 while preserving the other targets. The endpoint accepts feedback against name, mission and goals only. Full-spec conversational editing is absent. |
| ON-4 | BLOCKED | Both local Operator types were selected and deployed. Delegated and dedicated Entra identities and their consent consequences are unavailable. |
| ON-5 | BLOCKED | A01 scoped an owned Pixie project and A05 rejected a foreign project. M365 source selection, resource exclusions and permission defaults need the gateway and a tenant. |
| ON-6 | BLOCKED | Pixie binds a fixed capability list and has a capability request record. SllHub publishing, connector discovery and connector grants are unavailable. |
| ON-7 | PASS | A01–A02 exercised the wizard guardrails, and A09 confirmed the monthly and daily caps. Pixie applies a report publication policy and approval-only website writes. |
| ON-8 | BLOCKED | A01 and A05 exercised local successor and scope preflight and A02 exercised the website approval guard. Consent and Spectra registration are unavailable. |
| ON-9 | BLOCKED | A02 observed a separate local administrator decision and a Level 2 Shadow deployment from a Level 3 request. Office authority and actual Level 3 promotion remain unverified. |
| ON-10 | PASS | A01 and A02 reached Shadow. A01 was denied early activation and A02 created zero website jobs. |
| ON-11 | PASS | A01 and A02 used separate prefilled library templates. |
| RT-1 | PASS | A03 observed one due scheduled evaluation on the real clock and checked the worker for duplicate work. |
| RT-2 | BLOCKED | A11 recorded a custom preview's completed verification job as one scoped work item in 1,237 ms. Microsoft Graph change notifications and connector webhooks require authorized integrations. |
| RT-3 | PASS | A03 observed one self-originated recommendation when scoped goal progress fell behind monthly pace. |
| RT-4 | FAIL | A06 confirmed owner ranking. The runtime assigns fixed origin and event priorities. Combined ranking by impact, urgency, confidence and cost is missing. |
| RT-5 | FAIL | `availableSteps` and `runCheckpoint` select a fixed plan from built-in capabilities and estimate its cost. General capability composition and risk scoring are absent. |
| RT-6 | BLOCKED | A02, A05, A08 and A09 exercised local Shadow, scope, stop and budget guards. Positive execution of each active approval and connector action needs eligible Operators and integrations. |
| RT-7 | BLOCKED | A02 exercised Shadow rejection and deployment approval. Approval for an active report or website action requires a real Shadow graduation. |
| RT-8 | BLOCKED | A07 recovered and ran queued work once after a real process restart. Restart midway through approved execution, checkpoint replay and compensation remain unproven. |
| RT-9 | BLOCKED | A11 exercises the local site verifier. An Operator's approved write followed by independent verification and the external business outcomes remain unverified. |
| RT-10 | FAIL | A09 observed budget escalation. The code handles missing evidence and retry exhaustion but lacks confidence scoring and escalation based on low confidence. |
| RT-11 | PASS | A04 ran Evaluate now in the browser. A06 assigned work as the logged-in owner. |
| RT-12 | FAIL | `changeWork` supports manual retry and request changes. Stale publication evidence escalates for manual requeue, and rejection does not automatically re-plan. |
| WQ-1 | PASS | A03, A06 and A11 observed all four origins entering the local queue. The event appeared once and only in its scoped Operator. |
| WQ-2 | PASS | A06 assigned work, raised its priority to 96, confirmed a missing dismissal reason was rejected, and dismissed it with a valid reason. |
| WQ-3 | PASS | A06 confirmed a dismissal generated pending memory and preserved the source work ID. |
| WQ-4 | FAIL | `runOperatorTick` uses a fixed 48-hour age for queued items. The data model lacks a per-item SLA. Real ageing was outside this run. |
| AP-1 | BLOCKED | The local proposal code includes risk, cost and evidence. A real active proposal and the external evidence links remain unverified. |
| AP-2 | BLOCKED | The decision handlers are present. Exercising approve, reject with reason and request changes for a gated action requires an eligible active Operator. |
| AP-3 | BLOCKED | EchoCouncil and approved model access are unavailable. |
| AP-4 | BLOCKED | Teams, bot registration and Adaptive Card delivery are unavailable. |
| AP-5 | BLOCKED | The worker stores a 72-hour expiry and checks approval, scope and evidence again. No mature live approval or elapsed 72-hour expiry was available. |
| AP-6 | BLOCKED | A05 observed foreign resource denials. Local website and report approval is tied to the scoped project owner. External resource authority and delegated approver rules are unavailable. |
| ME-1 | PASS | A06 observed work provenance, sensitivity, confidence and expiry for the tested dismissal memory. |
| ME-2 | PASS | A06 observed the pending state until explicit owner promotion. |
| ME-3 | PASS | A06 read, promoted, edited and forgot a memory item through the owner session. |
| ME-4 | PASS | The tested dismissal stored a derived reason and a work reference. The local memory paths are bounded facts, instructions, decisions, inferences and episodic summaries. |
| ME-5 | PASS | A05 denied foreign operator access. A06 and A07 returned memory only through its owning Operator. Shared-task exceptions depend on Phase 3. |
| ME-6 | BLOCKED | A12 immediately hid local scoped content and recorded suspension after project deletion. Per-source revocation and invalidation of derived M365 memory need a connected tenant. |
| ME-7 | FAIL | The local API relies on an internal-data declaration. Content classification and DLP enforcement for client-engagement exclusion are absent. The audit used synthetic internal content. |
| OD-1 | PASS | A04 observed three configured goals on the real detail workflow. The dashboard uses their stored metrics and targets, with owner or system verification supplied by `progress`. |
| OD-2 | BLOCKED | A04 observed a recommendation. Full approved, realised and verified value requires eligible production action and independent business evidence. |
| OD-3 | FAIL | A09 observed platform step accounting (`PIXE_OPERATOR_STEP_COST_PAISE`). The budget does not reconcile actual model usage or model charges. |
| OD-4 | PASS | A04 recorded one matching decision out of one reviewed through the browser. The dashboard calculates the percentage from those counters. |
| OD-5 | BLOCKED | The worker queues a Monday report. A weekly owner delivery was neither observed nor possible through email in this environment. |
| CT-1 | PASS | A06 and A07 confirmed pause and resume. A queued recommendation executed after resume. |
| CT-2 | BLOCKED | A13 measured queued cancellation and memory freeze locally. In-flight write cancellation, token revocation and owner/Office delivery remain unverified. |
| CT-3 | PASS | A08 denied the non-admin request and held queued work under each of Personal, Enterprise and all scopes until a local admin released the stop. |
| CT-4 | PASS | A02 rejected a non-admin decision, recorded a separate admin decision and held Enterprise at L2 Shadow. A17 exercises actual lower-level changes and the L3 tenure check. Successful promotion after 28 real active L2 days remains unverified. |
| CT-5 | PASS | A10 allowed a real due date to pass, found the suspension audit event, and recertified to Shadow with a new date. |
| CO-1 | BLOCKED | Phase 3 shared task and per-step ownership are unavailable. |
| CO-2 | BLOCKED | Phase 3 Echo orchestration is unavailable. |
| CO-3 | BLOCKED | A05 demonstrated separate Pixie project scopes. Participating tenant identities and collaborative execution are unavailable. |
| CO-4 | BLOCKED | Pixie's own website builder is present. Echo App Builder hand-off and ARB governance are unavailable. |
| NT-1 | BLOCKED | Pixie has portal activity and alerts. Email transport and verified recipient delivery are unavailable. |
| NT-2 | BLOCKED | Teams @mentions, threaded deliverables and approvals require a live tenant and bot. |
| NT-3 | FAIL | The Operator configuration exposes a weekly report switch without notification quiet hours or digest settings. |

## Data model, architecture and governance

| Spec | Status | Evidence and limits |
| --- | --- | --- |
| §§3, 7 — identity, Entra, Graph and M365 Gateway | BLOCKED | Local owner/project checks cover app data. Dedicated principals, effective delegated permissions, Conditional Access, least-privilege consent, protected token storage, licensing, subscription renewal, source retrieval, denial audit and gated resource writes require the approved tenant and gateway. |
| §4.1 — core model | FAIL | Pixie persists operators, goals, work, plans, memory, reports and audits. The schema lacks the proposed identity/consent references, multi-resource access scopes, per-item SLA, per-run token budgets and independent approval entities. |
| §4.2 — lifecycle | BLOCKED | Draft, pending, Shadow, pause/resume, suspension and local emergency stop observed. The local release path returns to Draft and redeploys into Shadow. Eligible Active, successful L3 promotion, consent loss, owner offboarding and successor reassignment remain unverified. |
| §6 — autonomy and reversibility | BLOCKED | Real Shadow enforced read/recommend behavior and prevented a website job. Pixie limits configured levels to 0–3 and only exposes its own narrow action set. Firm action definitions, independent approvers and positive L2/L3 behavior require real time and authorized targets. |
| §8.1 — scheduler, router and evaluator | PASS | A03 observed timezone-aware schedule and goal evaluation, and A11 exercised the local event router. External routing is tracked in RT-2. |
| §8.1 — planner, policy, executor, verifier, memory and approvals | FAIL | Pixie uses fixed plans and local deterministic guards. Risk-based composition and external action governance are absent. A07 observed queue recovery. RT-6–9 and AP-1–6 track unverified execution and approvals. |
| §8.2 — Workbench model governance | BLOCKED | Configurable Pixie local model access and role configuration exist. Workbench catalogue, firm approval policy, per-step governance and EchoCouncil are unavailable. |
| §8.3 — data and instructions, safety and DLP | FAIL | Planner onboarding has no tools and website authorization is deterministic. M365 document/mail injection handling and Purview label/DLP enforcement are absent in the local implementation. No live tenant content was supplied. |
| §9 — ownership, access and evidence | BLOCKED | A01, A05, A10 and A12 covered local successor, selective access, recertification and source loss. Audits carry a correlation ID and actions can point to local evidence. Firm offboarding, sensitive reads, tenant least privilege and retention are unverified. |
| §9 — Spectra, firm policy and incidents | BLOCKED | Local registry, controls and incident records exist. Spectra synchronization, Policy 16.6.4/ARB, token revocation and Office notification need real governance interfaces. |
| §11 — UX | FAIL | Tested home, hire, detail, queue, memory, controls and registry surfaces. Phase 3 collaboration, M365 Gateway, Teams/EchoCouncil inbox and Spectra sync status are unavailable. Operator-wide visibility of controls and accessibility across all states remain unverified. |

## Non-functional and pilot acceptance

| Spec | Status | Evidence and limits |
| --- | --- | --- |
| §10 — 99.5% business-hours availability | BLOCKED | Requires representative production telemetry and an agreed observation window. |
| §10 — event-to-work latency below five minutes | BLOCKED | A11 measured Pixie's internal job event below five minutes. Microsoft Graph and connector latency cannot be measured here. |
| §10 — approval card delivery below one minute | BLOCKED | Requires actual Teams approval card delivery and observed receipt. |
| §10 — durability | BLOCKED | A07 verified persistence over restart. Active checkpoint interruption and duplicate-write prevention remain unverified. |
| §10 — 25 Operators and 10,000 events/day | BLOCKED | The local functional run did not exercise pilot throughput or sustained resource contention. |
| §10 — hard stop at 100% and alert at 80% | PASS | A09 observed a warning when the configured platform cost crossed the 80% threshold, charge reaching the 10-paise budget, and the next charge being denied. Actual model cost is OD-3. |
| §10 — approved India/tenant residency | BLOCKED | This run is loopback-only. Production region, backups, traces, model routing and disaster recovery need an authorized deployment and a residency decision. |
| §10 — WCAG 2.1 AA | BLOCKED | A04 reported zero Axe violations on a single detail screen and no mobile horizontal overflow at 390px. Full manual and cross-screen coverage remains open. |
| §10 — operational dashboards | FAIL | Local activity and budget are visible. Required run-wide error, latency, policy-denial and model-cost dashboards are missing. |
| §12.1 — Cloud Cost Guardian | BLOCKED | Azure Cost Management and Monitor, FinOps SharePoint, Teams, ServiceNow and EchoCouncil are unavailable. Policy-safe financial changes, forced failure recovery, 70% Shadow agreement and independently verified savings above cost remain unproven. |
| §12.2 — Executive Chief of Staff | BLOCKED | Delegated Outlook, calendar, Teams, transcripts and Retrieval API are unavailable. The daily 08:00 sourced briefing, commitments, 48-hour decision escalation, permission trimming and 80% usefulness remain unproven. |
| §§12.3, 13 — backlog and delivery | BLOCKED | Phase 0 tenant foundations need confirmation. Phase 1 local capability is partial, Phase 2 live connectors are unavailable, and Phase 3 collaboration has no authorized environment. Backlog candidates and indicative dates are planning items. |
| §13.2 — phase exit | BLOCKED | Zero observed Shadow writes in A02. The all-action audit completeness, active forced-failure replay, under-60-second stop including revocation, and verified pilot value above operating cost remain unproven. |
| §14 — outcomes and adoption | FAIL | A04 and A09 provide local agreement and cost data. Value-to-cost, recommendation precision, accepted proactivity, injection detections, aggregate recovery, adoption and actual token usage are absent or unmeasured. |
| §15 — risk mitigations | BLOCKED | A05, A09, A10 and A13 support local least privilege, cost, review and incident controls. Delegated token expiry, scope-trimmed retrieval, injection and content enforcement, source provenance across services and independent outcome checks need real dependencies. |
| §16 — decisions | BLOCKED | Runtime host, Retrieval API licensing, Spectra readiness, audit retention, Office approvers, chargeback, shared-mailbox policy, client-data policy and Team Operator/memory rules remain open. |

## Authorized dependencies still needed

- A test Entra tenant with a delegated Personal user, a dedicated Enterprise principal, an independent resource approver, a scoped Microsoft 365 test site/mailbox/channel and test resources outside scope.
- Echo M365 Gateway, SllHub, Workbench, Spectra, EchoCouncil, Teams/email delivery and Echo App Builder/ARB interfaces, plus approved Purview and audit infrastructure.
- Disposable Azure and ServiceNow resources, an independent FinOps reviewer, a fully elapsed Shadow and L2 test cohort, and production acceptance windows for expiry, availability, throughput, accessibility and residency.

## Regression verification

The Windows test setup failed in 11 suites because the Prisma schema engine could not create the new SQLite file. The shared test helper now creates the file before applying the schema. The full Vitest rerun passed 460 tests across 61 suites. After the model and Axe changes, the 33 targeted Operator and verification tests, the standalone type check and targeted lint passed. These regression tests are separate from the live audit results. The running app returned HTTP 200 for home, settings, status, Operator hire and the dynamic Operator route on port 3001.

The first real model tests found that the draft generator could emit an array instead of a scalar metric and the refinement could lose the requested metric. The prompt now supplies the exact goal shape and instructions to preserve existing goals. The production retest produced targets 4, 2 and 1, then applied the requested change to 4, 12 and 1. A production website test also surfaced an Axe browser execution error. The Next.js config now loads that package natively to preserve the source it serializes into Chromium. The retest ran the scanner and found a missing page title in the audit website. The preview passed 15 checks with zero blockers, and removing the stylesheet import made verification fail. [Next.js server package configuration](https://nextjs.org/docs/app/api-reference/config/next-config-js/serverExternalPackages)

To rerun the live audit, build Pixie, configure the loopback server with the model alias `pixie-audit-qwen`, set `PIXE_AUDIT_MODEL_URL` and `PIXE_AUDIT_MODEL_KEY` in the test shell, and run `node --import tsx scripts/audit-operator.ts`. The app launches on a disposable port, records the audit in JSON and shuts down its own process. The live model remains separate from the main Pixie settings.

## Suggested platform improvements

- Show the exact data, source links, expected side effects, cost and reversal steps beside every approval decision.
- Give each Operator a capability grant with a named owner, expiry, resource bounds and a visible consent history.
- Display live plan checkpoints, retries and proof of completion in one run timeline.
- Attach source permissions to memory and automatically withdraw derived facts when the source grant ends.
- Meter model tokens and actual provider spend, and expose per-Operator budget and latency trends.
- Offer a launch checklist with Shadow readiness, agreement, recertification, emergency-stop drills and acceptance evidence.
- Provide a safe preview and a reviewable change diff before the website Operator applies an approved revision.
