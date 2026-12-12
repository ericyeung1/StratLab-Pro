# Smart Money Operational Cutover & Rollback Runbook (Stage S06)

**Status:** StratLab-Side Tooling & Isolated Rehearsal Ready (**DO NOT** execute production cutover without human approval and Terminal staging sign-off)  
**Scope:** Transfer live Smart Money operational ownership (wallets, signals, history, live collectors, alerts) from **StratLab Pro** to **Terminal**, while keeping StratLab Pro's immutable point-in-time historical research adapter completely independent of Terminal uptime.

---

## 1. Ownership & Safety Invariants

| Concern | Pre-Cutover | Shadow Read | Post-Cutover |
|---|---|---|---|
| Active Collector / Writer | StratLab Pro (`writerOwner=stratlab`) | StratLab Pro (sole writer) | Terminal (`writerOwner=terminal`) |
| Dual-Writes | **FORBIDDEN** | **FORBIDDEN** | **FORBIDDEN** |
| Operational Source Tables | Writable | Writable | **Read-Only Fence** (`smart_money_cutover_state.read_only = 1`, survives restarts, HTTP `409 SOURCE_READ_ONLY`) |
| Historical Research | Local live + snapshots | Immutable snapshots | **Immutable snapshots ONLY** (`smart_money_snapshots`, `available_at <= decisionTime`, zero live table or Terminal network calls) |
| Cross-App Proxy | None | Terminal -> StratLab (`/api/smart-money/terminal-read/*`) | Inbound proxy **MUST be retired (`410`) BEFORE** enabling outbound allowlisted proxy (`SMART_MONEY_PROXY_TO_TERMINAL=true`) |

> **Zero-Cycle Proxy Rule:** StratLab Pro enforces cycle prevention in code. Enabling `SMART_MONEY_PROXY_TO_TERMINAL=true` while `TERMINAL_READ_TOKEN` is active and `TERMINAL_READ_PROXY_DISABLED !== 'true'` immediately fails closed with HTTP `409 PROXY_CYCLE_PREVENTED`. All proxied requests also enforce `X-StratLab-Proxy-Hop` (`508 PROXY_LOOP_DETECTED`), self-origin checks, `redirect: 'manual'`, and an explicit read-only `GET` allowlist (`/radar`, `/memecoins`, `/whale-tape`, `/flows`, `/wallets`, `/signals`).

---

## 2. Non-Production Rehearsal (Run Anytime — Zero Impact on Live DB)

Rehearse the entire backup -> checkpoint -> persistent read-only fence -> dry-run import -> apply -> duplicate idempotency -> SHA-256 reconciliation -> simulated post-cutover Terminal write -> reverse-delta rollback pipeline in an isolated temporary directory without modifying `data/swing_lab.db`:

```bash
WORK=$(mktemp -d)
npx tsx scripts/smart_money_transfer.ts rehearse-cutover \
  --source data/swing_lab.db \
  --workdir "$WORK"
rm -rf "$WORK"
```

Required rehearsal gates:
- `ok === true` and `productionModified === false`
- `backupVerified === true` (`PRAGMA integrity_check === 'ok'`)
- `sourceReadOnlyAfterFence === true` (verified across fresh controller reload)
- `duplicateImportInserted === 0` (second import is 100% idempotent)
- `reconciliation.matched === true`, `orphans === 0`, `keyViolations === 0`
- `reverseDelta.verified === true` and `reverseDelta.reconciledAfterRollback === true`

---

## 3. Pre-Cutover Checklist (No Downtime)

1. **Consistent Online Backup & Restore Verification**
   - Create an encrypted backup of `data/swing_lab.db` using SQLite's online backup API (never raw `cp` on an active WAL database) and verify `PRAGMA integrity_check === 'ok'` on a restored copy.
   - Capture baseline checkpoint counts & SHA-256 digests:
     ```bash
     npx tsx scripts/smart_money_transfer.ts checkpoint \
       --db data/swing_lab.db \
       --out /secure/cutover/sm_baseline_checkpoint.json
     ```
2. **Terminal Staging Dry-Run & Import**
   - Disable collectors and alert delivery in Terminal staging.
   - Run dry-run import, then real import of `sm_baseline_checkpoint.json` into Terminal staging.
   - Confirm `rejected.length === 0` and verify legacy rows with `available_at = NULL` remain `NULL` (never backfilled with migration time or `detected_at`).
3. **Staging Reconciliation**
   ```bash
   npx tsx scripts/smart_money_transfer.ts reconcile \
     --source data/swing_lab.db \
     --dest /path/to/terminal_staging.db
   ```
   - Gate: `matched === true`, `orphans === 0`, `keyViolations === 0`, `diffs === 0`.
4. **Shadow-Read Verification (Terminal -> StratLab)**
   - Set high-entropy `TERMINAL_READ_TOKEN` on StratLab Pro (keep `TERMINAL_READ_PROXY_DISABLED=false` and `SMART_MONEY_PROXY_TO_TERMINAL=false`).
   - Terminal reads allowlisted endpoints:
     - `GET /api/smart-money/terminal-read/health`
     - `GET /api/smart-money/terminal-read/status`
     - `GET /api/smart-money/terminal-read/wallets`
     - `GET /api/smart-money/terminal-read/signals`
     - `GET /api/smart-money/terminal-read/history`
     - `GET /api/smart-money/terminal-read/snapshot`

---

## 4. Production Maintenance Window & Ownership Cutover

> **STOP:** Do NOT run this section until every item in **Section 7 (Human Approval Gate)** is signed off.

1. **Stop & Drain StratLab Collector**
   ```bash
   STRATLAB_ADMIN_TOKEN="<admin-session-token>" \
   npx tsx scripts/smart_money_transfer.ts stop-and-drain \
     --url http://127.0.0.1:3000 \
     --reason "Stage S06 production cutover"
   ```
   - Verify `GET /api/smart-money/admin/collector/status` reports `state: "stopped"` and `inFlightCount: 0`.
2. **Capture Final Cutover Checkpoint**
   ```bash
   npx tsx scripts/smart_money_transfer.ts checkpoint \
     --db data/swing_lab.db \
     --collector-state stopped \
     --out /secure/cutover/sm_final_checkpoint.json
   ```
   - Record `digests.overall` from the output (`<CHECKPOINT_DIGEST>`).
3. **Engage Persistent Read-Only Source Fence on StratLab Pro**
   ```bash
   STRATLAB_ADMIN_TOKEN="<admin-session-token>" \
   npx tsx scripts/smart_money_transfer.ts set-readonly \
     --url http://127.0.0.1:3000 \
     --checkpoint-digest "<CHECKPOINT_DIGEST>" \
     --reason "Operational ownership transferred to Terminal"
   ```
   - Alternatively, during offline maintenance:
     `npx tsx scripts/smart_money_transfer.ts set-readonly --db data/swing_lab.db --checkpoint-digest "<CHECKPOINT_DIGEST>"`
   - Verify `GET /api/smart-money/admin/collector/status` reports `readOnly: true`, `writerOwner: "terminal"`, and `state: "stopped"`.
   - Confirm operational writes (wallet create/update/delete, refresh, detect, sync) return HTTP `409 SOURCE_READ_ONLY`. Because state is stored in `smart_money_cutover_state`, this fence persists across restarts.
4. **Apply Final Delta to Terminal & Reconcile**
   - Import `/secure/cutover/sm_final_checkpoint.json` into Terminal production DB (idempotent upsert).
   - Run `reconcile` between StratLab DB and Terminal DB and archive the signed JSON reconciliation report (`matched === true`).
5. **Retire Inbound Read Bridge & Transfer Active Writer to Terminal**
   - Remove Terminal's outbound reads against `/api/smart-money/terminal-read/*`.
   - Set `TERMINAL_READ_PROXY_DISABLED=true` on StratLab Pro and verify `GET /api/smart-money/terminal-read/health` returns HTTP `410 TERMINAL_READ_PROXY_RETIRED`.
   - Rotate/revoke `TERMINAL_READ_TOKEN`.
   - Enable Terminal's live collectors and alert delivery (using `sourceEventId` idempotency keys to prevent duplicate alerts).
6. **Optional Deprecation Proxy (Only AFTER Step 5 Is Verified)**
   - Configure `TERMINAL_BASE_URL`, `TERMINAL_SERVICE_TOKEN`, and `SMART_MONEY_PROXY_TO_TERMINAL=true` on StratLab Pro.
   - Only allowlisted `GET` routes (`/radar`, `/memecoins`, `/whale-tape`, `/flows`, `/wallets`, `/signals`) forward to Terminal with backend-derived `X-User-Subject` and hop-loop protection (`508 PROXY_LOOP_DETECTED`).
   - `/api/smart-money/snapshots/*` and `/api/smart-money/admin/*` are NEVER proxied.
7. **Import Immutable Historical Snapshot into StratLab Pro**
   - Configure `TERMINAL_BASE_URL` and `TERMINAL_EXPORT_TOKEN` on StratLab Pro and call:
     - `POST /api/smart-money/snapshots/import-from-terminal` (or upload a verified export bundle to `POST /api/smart-money/snapshots/import`).
   - Verify `POST /api/smart-money/snapshots/:id/backtest` executes with `networkCallsAttempted: 0` even when Terminal is stopped/unreachable.
   - Snapshots containing `available_at = NULL` (`422 SNAPSHOT_AVAILABILITY_UNKNOWN`) or multi-day history gaps (`422 SNAPSHOT_INCOMPLETE_COVERAGE`) block unbiased validation claims by default unless explicitly opted in with warnings (`unbiasedValidationEligible: false`).

---

## 5. Rollback Procedures

### Case A — Rollback BEFORE Any New Terminal Writes
1. Disable Terminal live collectors and verify zero new rows/revisions were created in Terminal.
2. Disable `SMART_MONEY_PROXY_TO_TERMINAL=false`.
3. Release the read-only fence on StratLab Pro:
   ```bash
   STRATLAB_ADMIN_TOKEN="<admin-session-token>" \
   npx tsx scripts/smart_money_transfer.ts release-readonly \
     --url http://127.0.0.1:3000 \
     --reason "Rollback before Terminal writes"
   ```
4. Verify `GET /api/smart-money/admin/collector/status` reports `readOnly: false`, `writerOwner: "stratlab"`, `state: "running"`.

### Case B — Rollback AFTER New Terminal Writes Have Occurred
**NEVER blindly release the read-only fence onto a stale StratLab database.**
1. Stop Terminal collectors and confirm zero active writes on both sides.
2. Disable `SMART_MONEY_PROXY_TO_TERMINAL=false`.
3. Export Terminal's delta bundle (`schemaVersion: "1.0"`, incremented `revision`, preserved `available_at`).
4. Dry-run and apply revision-guarded reverse-delta import into StratLab Pro:
   ```bash
   npx tsx scripts/smart_money_transfer.ts reverse-delta \
     --db data/swing_lab.db \
     --in /secure/cutover/terminal_reverse_delta.json \
     --dry-run

   npx tsx scripts/smart_money_transfer.ts reverse-delta \
     --db data/swing_lab.db \
     --in /secure/cutover/terminal_reverse_delta.json
   ```
5. Run `reconcile` against both stores and verify `matched === true` with zero rejected rows.
6. Release StratLab's read-only fence (`release-readonly`) and verify `/api/health` and collector status.

---

## 6. Post-Acceptance Cleanup (Separate Approved Release)

Only after the acceptance window passes, encrypted backups meet retention policy, and rollback rehearsal is archived:
- Proceed to **Stage S07** (replace live Smart Money / charting UI pages with Terminal deep-links while keeping historical snapshot inspection & point-in-time backtest workflows).
- Retire legacy operational tables (`smart_money_wallets`, `smart_money_signals`, `smart_money_history`) only in a separate, explicitly approved destructive-cleanup release.

---

## 7. Human Approval Gate (Required Before Production Cutover)

A human operator must explicitly approve ALL of the following before executing Section 4:
1. **Maintenance window & freeze schedule** for stopping StratLab collectors and switching live ownership to Terminal.
2. **Terminal readiness proof** (outside this repo): Terminal schema parity, idempotent importer, alert delivery deduplication, and `GET /api/smart-money/export` auth contract verified in Terminal staging.
3. **Backup & restore sign-off**: encrypted online backup of production `data/swing_lab.db` created and restore-verified with `PRAGMA integrity_check === 'ok'`.
4. **Secret provisioning**: distinct high-entropy values generated for `TERMINAL_READ_TOKEN` (shadow phase only), `TERMINAL_EXPORT_TOKEN` (snapshot ingestion), and `TERMINAL_SERVICE_TOKEN` (optional deprecation proxy).
5. **Inbound proxy retirement confirmation**: confirmation that Terminal no longer calls `/api/smart-money/terminal-read/*` before setting `TERMINAL_READ_PROXY_DISABLED=true` and `SMART_MONEY_PROXY_TO_TERMINAL=true`.
6. **Legacy unknown-availability policy**: sign-off that pre-existing rows with `available_at = NULL` stay `NULL` (quarantined from unbiased validation claims unless explicitly opted in).
7. **Post-cutover acceptance window & rollback trigger**: agreed duration to keep StratLab operational tables read-only before Stage S07 cleanup, and explicit criteria for triggering Case B reverse-delta rollback.
