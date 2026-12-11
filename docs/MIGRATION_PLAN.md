# StratLab Pro: architecture review and migration plan (standalone)

## Platform context (this file is self-contained)

You can see only ONE repository. Two sibling projects exist that you cannot read: the other two of Terminal (live charting/replay/screening workspace), StratLab Pro (research/backtesting platform) and Literoute (AI gateway). Do not guess their code. Where this plan needs them, build against the CONTRACTS below, use fakes/stubs in tests, and list unmet dependencies in your report.

Target responsibilities (PROPOSED):
- Terminal: charts, replay, live screening, live Smart Money views/collectors/alerts.
- StratLab Pro: strategies, immutable research datasets, backtests, optimization, validation, risk, journal, historical Smart Money research on frozen snapshots.
- Literoute: AI transport only (provider keys, model aliases, routing, quotas, streaming, usage). Both apps call it from their BACKENDS.

Evidence labels: DOCUMENTED = stated in earlier reviews dated 2026-12-10/11, not re-verified; PROPOSED = target design; VERIFY = inspect code/run tests first. Direct repository access was unavailable when this was written, so nothing here is a verified code audit.

## Work order inside this repo and blockers

Give the AI ONE step at a time, in this order. Each step ends with a written report (SHA, files changed, tests run, open items).
1. S00 inventory -> report only. Blocker: none.
2. S01 auth verification/fix. Blocker: none. Highest priority.
3. S02 dataset provenance and quarantine. Blocker: none (can follow S01 immediately).
4. S03 characterization tests, then split server. Blocker: S01, S02.
5. S05 Smart Money transfer preparation (export tooling, allowlisted read API, point-in-time fields). Blocker: S03 started. This unblocks Terminal T04.
6. S04 AI via Literoute. BLOCKED until Literoute staging exists. Build against the documented contract with a fake gateway first.
7. S06 cutover support and historical snapshot adapter. Blocker: Terminal T05 ready; human approves window.
8. S07 page consolidation, S08 durable jobs, S09 cleanup. After cutover.


---

# StratLab Pro migration plan

Date: 2026-12-11
Status: PROPOSED; current-source verification required.
Shared contracts and protocols are included below.

## 1. Outcome

StratLab becomes the research and validation system: strategy versions, immutable datasets, backtests, optimization, validation, risk models and research journal. Live Smart Money monitoring, operational collectors, market dashboards and chart-centric exploration move to Terminal. Historical Smart Money research stays in StratLab with point-in-time snapshots. AI requests go through the StratLab backend to Literoute; strategy prompting and validation stay here.

Retain current React UI and quant engine. Do not rewrite numerical code while extracting the documented large server.ts.

## 2. Mandatory inventory (S00)

Read current package/runtime scripts, server.ts in full, server/db.ts, migrations/schema, all auth middleware, server/aiService.ts, server/yahooService.ts, src/quant/, src/modules/smart-money/, src/App.tsx, every page and worker entry point. E2 explicitly did NOT fully inspect db.ts, the quant engine, pages or all of server.ts; this is a hard review gap.

Record SHA, tests actually executed, feature pages, all endpoints/methods, request/response contracts, auth boundaries, DB tables/FKs, per-user ownership, data paths, signal collectors/timers, job persistence, external integrations and AI egress. Find every synthetic-data path, not only documented generators. Identify whether risk, journal or paper modules actually exist and whether they are simulated only.

Deliver inventory and dependency graph before removing pages or moving stores. Confirm exact Literoute identity separately.

## 3. PR sequence

### S01 — Verify/fix auth and deployment policy (P0)

E2 reports requireAuth gives missing/invalid bearer requests user {id:1, username:'local', role:'admin'}. Locate current code; prove or disprove with a request-level test. If present, return 401 and never inject an admin user. Validate object-level access to strategies, runs, datasets, settings and exports; service calls cannot bypass user permissions.

Public signup policy must be explicit. For single-user deployments disable signup after secure bootstrap; multi-user deployments require deliberate registration/invitation, safe role assignment, verification as appropriate, and abuse controls. Do not label all public registration inherently unsafe.

For explicit local development no-auth mode, bind loopback, reject dangerous origins/hosts, log warning and prevent use in exposed/production profile. Prefer real sessions even locally. Trust proxy configuration only for known ingress. Add CSRF protection if cookie authentication is used.

Tests: absent/expired/malformed/revoked token, wrong user, wrong role, service-vs-user distinction, route aliases, every write method, bootstrap race and disabled registration.
Rollback: secure release or disable affected capability; never restore an auth bypass.

### S02 — Dataset provenance and quarantine (P0)

E2 reports POST /api/data/download default moomoo used generateHistoricalBars and labelled it MoomooProvider (Cached), plus symbol creation generating bars. Verify all paths.

Tasks:
- Add explicit provenance classification REAL/SYNTHETIC/UNKNOWN (or equivalent), source provider, retrieval time, source artifact, transform/engine version, adjustment/session/calendar and content digest.
- Backfill only with evidence. Rows labelled Moomoo are not automatically real. Classify ambiguous historical data UNKNOWN and quarantine until provenance can be established.
- Preserve original artifacts/read-only evidence, and identify affected saved runs. Existing results keep IDs but get a visible integrity/provenance warning; never silently relabel them trustworthy.
- New generated bars are visibly synthetic at storage, API, chart, export and report layers. Distinct demo namespace; synthetic/unknown runs blocked by default and opt-in demo runs conspicuously labelled.
- Disable implicit generation on symbol creation/download. An unavailable real provider returns unavailable, not plausible invented bars.
- Add schema migrations with backup, dry-run report and validation. Avoid destructive bulk rewrites; separate classification from deletion.

Tests: provider failure never calls generator; synthetic/unknown datasets blocked on backtest/optimization/validation by default; demo labels persist in exports; old ambiguous dataset cannot become real through import; mixed provenance rejected or explicitly represented.
Exit: affected dataset/run report reviewed; no misleading default results.

### S03 — Characterize results and split server (after S01/S02)

Create fixed datasets and frozen strategy versions. Record numerical outputs, individual trades, timestamps, costs, equity curve, errors and reproducibility hashes. Hash equality is necessary when defined correctly but not sufficient alone. Use explicit floating-point tolerances where appropriate and explain differences.

Proposed seams, adapted to actual repo:
```text
server/app.ts            middleware and router composition
server/routes/          auth, datasets, strategies, backtests, validation,
                        optimization, risk, journal, ai, compatibility
server/services/        application use cases
server/repositories/    SQL only, authorization scope explicit
server/jobs/            durable job orchestration
src/quant/              preserve pure engine boundaries
```

Move one router at a time, retaining paths/shapes and middleware order. Keep transactions intact across repositories. Avoid global DB handles in portable modules. Add an exported app factory for HTTP tests without listening on a port. Use actual runtime-supported TypeScript build/start policy, not assumptions that Electron/Node all support the same syntax.

Each PR: typecheck, unit/API tests, route-method-auth manifest diff, response schema diff, fixed-run numeric/trade parity. No numerical changes bundled with module extraction.

### S04 — Literoute AI adapter (depends gateway readiness)

- Inventory current prompt, YAML extraction, model/provider settings, response handling, token budgets and streaming/tool needs.
- Replace provider transport in documented server/aiService.ts with approved gateway client. Preserve strategy-specific system instructions and schema validation.
- Server fetches only user-authorized datasets/run summaries; never let browser or model choose arbitrary DB queries, remote URLs, user IDs or credentials.
- Literoute service key stays backend-only; alias/model set is policy-approved. Do not normalize grok and groq as the same provider: verify actual meanings before mapping aliases.
- AI output creates a DRAFT. Validate strategy schema, indicators, symbols and bounds with deterministic application code before saving/compiling. Execution/backtesting requires a separate authorized user action; no automatic expensive job storm from model output.
- Version prompts and store draft provenance with request/model/strategy references as policy permits, without copying private chain-of-thought or credentials.
- Implement incremental streaming, abort on disconnect, bounded timeouts and clear gateway errors; no client-layer retry of completion POST and no hidden direct-provider fallback.
- Migrate/remove provider-key settings after successful cutover; revoke redundant secrets following inventory.

Tests: structured output supported/unsupported alias, invalid YAML/schema, prompt injection in uploaded data, cross-user access, cancellation, quota exhaustion, gateway downtime, missing model, no secret leakage and no automatic execution.
Rollback: secure previous gateway deployment or AI disabled. Non-AI research continues.

### S05 — Prepare Smart Money transfer (source owner until cutover)

- Inventory module exports and tables, raw provider records, wallets, ranking history, watchlists, alert subscriptions/delivery ledger, signal IDs, tenant scope and background collector checkpoints.
- Split pure signal definitions/calculations from runtime storage, HTTP and collectors. Keep one versioned portable algorithm package or transfer ownership with a pinned research dependency.
- Document which live endpoints Terminal consumes and what historical endpoints StratLab research needs. Expose a temporary authenticated, allowlisted API; no broad trusted-localhost bypass.
- Add availableAt and revision semantics. If historical availability was never captured, label limitations; do not invent historical timestamps from eventTime or migration time and claim unbiased backtests.
- Build idempotent export/import tooling, schema mapping, reconciliation reports, source stop/drain command and reverse-delta importer before transfer.
- Keep source collector the sole active writer through shadow read. Disable alerts/collectors in import test environments.

Exit: Terminal T05 staging passes; master cutover protocol rehearsed with realistic data and per-user mapping.

### S06 — Cut over operational ownership and retain research adapter

Coordinate with the Terminal cutover step; you cannot see Terminal, so produce the export/import tooling and runbook and stop at the agreed handoff. Stop/drain source collectors, capture checkpoint, apply final delta, reconcile, transfer writer fence and route new operational reads/writes to Terminal. Keep source historical archive read-only, not active duplicate truth.

StratLab historical research adapter:
- Import explicit immutable signal/observation snapshots from authenticated Terminal export with schema/digest, source range, gap/revision metadata and permission scope.
- Research run references snapshot ID and algorithm version, not a live operational table.
- Filter on availableAt; freeze wallet universe/rankings as known at decision time to prevent hindsight and survivorship bias.
- If a snapshot is incomplete or availability unknown, warn/block the relevant validation claim. No automatic live API lookup in historical engine.
- Ensure existing datasets, runs and links remain accessible after live collector removal.

Compatibility: old live routes may proxy to Terminal under allowlist/auth during deprecation. Eliminate the prior Terminal->StratLab operational proxy before enabling reverse proxy to avoid a cycle.

Acceptance: zero source live collectors; all users/settings/alerts reconciled; captured research unaffected by Terminal downtime; source write attempts rejected or deliberately proxied; rollback delta procedure tested.

### S07 — Move duplicate pages, preserve research workflows

- Replace live Smart Money and generic live chart/screener pages with explicit Terminal navigation or lightweight context handoff. Preserve old URLs via redirect/adaptor and keep saved links useful.
- Keep dataset inspection, coverage/gap visualization, historical universe construction and research-result charts. These are NOT duplicates merely because they display bars or symbols.
- Keep study-specific indicators and equity/trade plots in StratLab; interactive market exploration/replay belongs to Terminal.
- Persist strategy/run/dataset IDs in URL routing; retain refresh/back/forward semantics and return links.
- Users can go Terminal signal -> StratLab snapshot/strategy -> backtest -> Terminal replay without manually copying symbols or time ranges.

Tests: all original page routes classified; saved bookmarks resolve; local research works while Terminal unavailable; authorized context survives navigation; safe open-redirect handling.

### S08 — Durable bounded research jobs

Replace in-memory-only job registry if confirmed. Prefer existing DB-backed durable jobs plus worker process for a small deployment; add external queue infrastructure only when measured need justifies it.

State machine: queued -> running -> succeeded/failed/cancelled, with cancel_requested, attempt count, heartbeat/lease, timestamps and structured error. Persist immutable input references and result refs. Use atomic claiming and a bounded concurrency/resource budget.

Compute runs outside HTTP event loop. Worker threads/processes use the same validated engine; cancellation checks at documented safe checkpoints. Publish results transactionally only for the current attempt; restarted workers cannot overwrite a newer completed attempt. User retry/idempotency and infrastructure delivery are distinct concepts; deduplicate submission by scoped key as applicable.

On restart reclaim expired leases safely; do not mark a crashed job succeeded. Store progress; SSE reconnect resumes via cursor or full status poll. Queue outages must not destroy job history. Keep jobs scoped by owner and resource quotas.

Tests: kill/restart mid-run, duplicate claim, cancellation before/during completion, concurrent result publication, stale lease, unauthorized job read/cancel, quota exhaustion and deterministic fixture parity.

### S09 — Data acquisition and operational cleanup

- Adopt shared provider/bar contracts and cross-platform calendar fixtures. Keep existing acquisition until data parity and Terminal uptime requirements are agreed.
- Research stores immutable artifacts, not just cache rows. Include strategy version, dataset revision, signal snapshot, engine version, random seed, costs and fill policy in reproducibility metadata.
- Replace hard-coded end dates with explicit parameters or injected clock; avoid changing existing frozen-run inputs.
- Remove obsolete FastAPI scripts/docs only after verifying no supported backend relies on them. One package manager, pinned supported runtime, accurate startup scripts and secret-free .env example.
- Keep actual live execution capability disabled. Report effective capabilities rather than merely echoing an environment variable that implies unsupported trading.

## 4. Release gates and rollback

Every release needs DB backup with restore proof, additive migration until cutover accepted, baseline numerical/trade tests, route/auth contract tests and schema version compatibility. Destructive cleanup is a separate approved release after retention/rollback period.

Schema rollback may require roll-forward recovery rather than an unsafe down migration. Smart Money rollback after new Terminal writes follows reverse-delta reconciliation. Provenance fixes and auth fixes must not be undone by general application rollback.

## 5. Implementation restrictions

No numerical engine rewrite, mutable live data in historical tests, default-admin fallback, silent synthetic/provider substitution, copied provider credentials in browser, duplicate Smart Money collectors, arbitrary cross-app proxy, or automatic AI-triggered order execution.


---

# Shared reference (identical in all three plans)

## 3. Feature and data ownership matrix

All target allocations are PROPOSED. Inventory actual code before removing anything.

| Feature / data | Canonical owner | Other platform behavior |
|---|---|---|
| Interactive charts, layouts, drawings, replay | Terminal | StratLab deep-links or optional embeds |
| Watchlists, live market search, screeners, heatmaps | Terminal | StratLab retains saved research-universe definitions |
| News, options, market calendar and market dashboards | Terminal | StratLab may ingest versioned historical inputs when justified |
| Smart Money live wallets, positions, flows, derivatives radar, funding/OI views | Terminal | StratLab imports point-in-time snapshots for research |
| Smart Money wallet discovery and live ranking | Terminal | StratLab owns unbiased ranking evaluation and historical cohorts |
| Smart Money historical observations / raw source records | Terminal live store and immutable export | StratLab owns imported immutable research snapshots |
| Smart Money signal definitions | Portable versioned pure package | Terminal evaluates live; StratLab evaluates historically |
| Smart Money live alert rules and delivery state | Terminal | StratLab consumes captured events only |
| Signal research metrics, forward performance, backtests | StratLab | Terminal displays summaries/links |
| Strategies, versions, optimization, walk-forward tests | StratLab | Terminal opens artifacts, does not reimplement quant engine |
| Strategy drafts generated by AI | StratLab | Terminal passes authorized context through a research action |
| Research datasets and provenance | StratLab | Terminal links to frozen research dataset identifiers |
| Live provider connections and operational quote cache | Terminal | StratLab uses explicit capture API or supported offline import |
| Risk models, research journal, paper-simulation ledger if present | StratLab | Terminal may offer links or read-only summaries |
| Live execution / real orders | None added | Separate approved project; no inference-to-execution path |
| App chat history, context selection, system prompts, tools | Respective app | Gateway receives only authorized minimum request content |
| AI model credentials, routing, provider retries, usage, limits | Literoute | App backends use scoped non-admin service credentials |
| Identity | Shared issuer if multi-user deployment warrants it | Each backend validates tokens and enforces local resource access |
| App settings | Respective app | Literoute settings contain AI infrastructure only |

A common market-data contract is necessary; a new market-data microservice is not necessary now. Terminal owns live adapters by default. Keep StratLab's existing acquisition path until parity and independence requirements are tested. If scheduled research must operate while Terminal is stopped, package reusable adapters as a library or move collection to a separately deployable worker later. Do not call duplicate caches a single source of truth.

## 5. Contracts to freeze before migrations

### Instrument and bar semantics
- Instrument identity: instrumentId, assetClass, venue, providerSymbols, quoteCurrency, priceScale, quantityScale. Distinguish spot, perpetual, futures, equity, and chain/token contract identity.
- Do not use symbol text alone as a primary key; kPEPE/PEPE, exchange suffixes, multipliers, and stock/crypto collisions require explicit mapping.
- Store instants as RFC3339 UTC; chart bridge explicitly uses epoch SECONDS. Convert only at adapters and test milliseconds rejection.
- Bars state interval, open/close-time meaning, calendar, exchange timezone, session scope, adjustments, final/partial status, provider and retrieval time.
- Snapshot identity includes revision/content digest, provider, requested/actual range, gaps, transformations, and synthetic status.
- Signal identity includes sourceEventId, instrumentId, observedAt, availableAt, optional eventTime, algorithmVersion, rawSourceRef, revision, and confidence semantics.
- Historical evaluation filters availableAt <= decisionTime, not merely eventTime <= decisionTime. Revised wallet labels and backfilled observations must not leak into historical tests.

### Cross-platform links and events
Proposed routes, subject to inventory:
- Terminal canonical URL /workspace?instrumentId=...&tf=...&at=...&signalId=...
- StratLab /research/strategies/:id, /research/backtests/:id, /research/datasets/:id
- Preserve existing Terminal ?s=...&tf=...&t=<unixSec> parser as compatibility adapter.
- Return links use allowlisted app-relative locations; never arbitrary external redirect URLs.
- Bridge envelope: {version:1, requestId, type, payload}; validate origin AND event.source, validate payload, bound message size and marker count, send to exact target origin.
- Persistent events have eventId, eventType, schemaVersion, aggregateId, occurredAt, availableAt and payload. Consumers deduplicate; reconnect uses cursor/resync. Do not promise exactly-once delivery.

### AI contract
Proposed baseline: POST /v1/chat/completions, OpenAI-compatible subset. Alias names such as terminal-assistant and research-assistant are PROPOSED, not existing model IDs.
- App backend constructs messages and supplies a policy-approved alias, stream flag, bounded output, and supported capabilities.
- Authenticate with separate Terminal and StratLab keys; user attribution is backend-derived, never trusted from browser-supplied headers.
- Gateway returns request ID, selected model identity where supported, usage, and standard errors. Define and test supported fields before relying on structured outputs or tools.
- Gateway owns provider retry/fallback. App client does not retry POST automatically. Never replay a partially delivered completion transparently.
- Chat history is app-owned. Gateway logging defaults to metadata only; prompt/response retention requires explicit policy and access controls.
- App-local tools are authenticated and authorized separately. Model output never grants permission to access another user's strategy or trigger execution.

## 6. Shared identity and security

Near term: same-origin reverse proxy routes /terminal and /research if both support base paths; otherwise separate origins with explicit allowlists. First verify asset paths, WebSocket/SSE handling, callback URLs and cookie scope. Do not force subpath hosting without tests.

For multi-user use a standard issuer with audience-scoped credentials or backend session integration; do not copy auth databases or assume Terminal user 1 equals StratLab user 1. Map stable subject identifiers explicitly. Service identity authorizes the app; per-user context authorizes each resource. A broad service token is not user authorization.

For local-only mode keep loopback binding, Origin/Host validation, CSRF defenses for cookie-authenticated mutations, and explicit local sessions. Loopback and Docker source IP are not reliable identity. Configure trusted proxies, never blindly trust X-Forwarded-For. No secrets in URL, browser storage, logs, or Markdown.

## 7. Data migration protocol (required for Smart Money)

1. Inventory source tables/files, collectors, timers, identifiers, per-user ownership, secrets and retention. Record schema version and row counts.
2. Take encrypted backup, test restore, record source checkpoint and schema digest. Do not migrate unknown ownership to a default admin.
3. Dry-run an idempotent copier into isolated destination staging. Preserve IDs and timestamp semantics; maintain an explicit mapping table if changes are necessary.
4. Reconcile counts by entity/date/tenant, key uniqueness, orphan checks and canonical content hashes. Record rejected records separately with reasons; no silent drops.
5. Shadow-read destination; compare actual response payloads. Keep source the only writer during shadowing. Dry runs must disable collectors and alert deliveries.
6. Cutover: enter maintenance window or use a validated durable delta stream; stop source collectors/writes, drain/checkpoint, copy final delta, reconcile and acquire destination ownership fence.
7. Enable destination writer/collector, change routing flags, run probes. Suppress duplicate notifications using sourceEventId plus delivery idempotency records.
8. Leave source read-only until acceptance window ends. Do not dual-write by default.
9. Rollback before new writes: switch routing and restart source after ownership transfer. After destination writes: freeze both sides, export and reconcile delta back to source using tested reverse migration, then transfer fence. Never restart a stale source database blindly.
10. Delete source tables only after backup retention, explicit sign-off and documented reverse-sync/restore rehearsal.

## 10. Instructions for the implementation AI

Read this file and the matching platform plan. First produce a SOURCE_INVENTORY.md containing checkout SHA, exact paths, routes/methods/auth classifications, job/collector entry points, schema versions and test results. Never mark historical findings verified without locating and testing current code. Discover all existing feature flags and reuse safe ones; proposed names in these plans are illustrative.

Implement one bounded PR at a time with: preconditions, changed files, migration commands, automated tests, observable acceptance criteria and rollback. Use actual package scripts and runtime versions from the checkout, not guessed commands. Separate security/data behavior changes from structural movement. Do not change the quant algorithm, OAuth behavior, updater target, data schema and framework in one PR.

If source contradicts this proposal, document the conflict and adjust implementation without violating ownership/security invariants. Stop for missing Literoute identity, unknown tenant mapping, unrecoverable data, or ambiguous synthetic provenance. Never invent file contents or pretend unavailable tests passed.
