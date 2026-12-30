# Changelog

## 0.15.5 — 2026-12-30

- **Live `Memory / Vault` and `TAME` toggles (`src/plugin.ts`, `src/stats.ts`):**
  - `configure` now applies `memoryEnabled` / `tameMode` changes without restarting OpenCode or toggling the plugin. It opens or closes SQLite and calls `ctx.tool.reload()` to add or remove the memory tools (`trim_expand`, `trim_history_search`, `trim_memory_search`); the top `Vault`/`TAME` badges update immediately.
  - Memory startup and teardown are serialized across rapid toggles, plugin disposal, and sibling in-process instances. A failed SQLite setup is attempted once per explicit memory change and is not retried by unrelated setting changes.
  - `reloadRequired` is now always `false`; the field remains on `configure` and `snapshot.engine` for wire compatibility.
- **6-switch Desktop `Settings` grid (`gui-experimental/views.js`, `gui-experimental/init.js`, `gui-experimental/locales/{en,tr}.json`):**
  - `Shell`, `Filter`, `Pruning`, `Auto-compact`, `Memory / Vault`, and `TAME` now share one 2-column grid.
  - Replaced the `Off` / `Observe` / `Active` TAME control and the reload warning with an on (`active`) / off (`off`) switch. `observe` remains supported in `opencode.json` and the `configure` RPC.
- **Verification (Node `26.15.1`):** `999 / 999` tests passing across `68` test files, including `94` Desktop GUI tests in `test/gui-experimental.test.ts` (`npm run check`, including `gui-experimental/tsconfig.json`; `212` files syntax-checked, `17` mesh SHA-256 files at `rev 1.0.0`, `0` circular imports across `96` `src/` TypeScript files), `npm run bench` (`allChanged: true`, `worstMedianMs: 0.183 ms`), `npm run pack:dry` (`335` files, `bundled: []`), plus a live isolated Ubuntu `26.04` OpenCode `v2.7.0` service check (Node `26.13.1`) of live memory/TAME activation and shutdown with zero restarts.

## 0.15.4 — 2026-12-30

- **Desktop collapsible sections (`gui-experimental/views.js`):** `Details` and `Settings` now pass their content to `ui.collapsible` even when collapsed, with `arrow: "end"` and leading icons (`bullet-list`, `settings-gear`), so Rune Desktop renders the disclosure chevron in both states. `Settings` shows its `Reload plugin` / `Custom` header badge while collapsed.
- **Context limit presets (`gui-experimental/views.js`):** `Fixed` is now `120k`, `180k`, `250k`, `400k`, `600k`, `850k`, `Full`; `Model %` is now `25%`, `33%`, `45%`, `60%`, `75%`, `85%`, `95%`.
- **Desktop reload wording (`gui-experimental/locales/{en,tr}.json`, `README.md`):** Removed the non-existent Desktop `Ctrl+R` shortcut. The badge now reads `Reload plugin` / `Eklentiyi yenile`, and the hint says changes take effect after toggling the plugin off and on, or restarting OpenCode.
- **Verification (Node `26.15.1`):** `993 / 993` tests passing across `68` test files, including `94` Desktop GUI tests in `test/gui-experimental.test.ts` (`npm run check`, including `gui-experimental/tsconfig.json`; `212` files syntax-checked, `17` mesh SHA-256 files at `rev 1.0.0`, `0` circular imports across `96` `src/` TypeScript files), `npm run pack:dry` (`335` files, `bundled: []`). Desktop GUI-only patch: no server, compression, or pruning engine changes.

## 0.15.3 — 2026-12-30

- **Memory / Vault and TAME controls in Desktop `Settings` (`src/runtime-settings.ts`, `src/stats-rpc.ts`, `src/stats.ts`, `src/plugin.ts`, `gui-experimental/`):**
  - Added a `Memory / Vault` (`memoryEnabled`) switch and a `TAME` (`tameMode`: `Off` / `Observe` / `Active`) segmented control (`en`/`tr`).
  - Enabling TAME (`observe` or `active`) enables `memoryEnabled`; disabling `memoryEnabled` sets `tameMode` to `off`. Contradictory patches (`{ memoryEnabled: false, tameMode: "observe" | "active" }`) are rejected before writing.
  - Values persist in the same plugin-owned `settings.json` (`0600` atomic write; `opencode.json` is never modified). Existing `memory` fields (`dbPath`, `retentionDays`, allow/deny lists, cross-project flag) are preserved, missing TAME fields come from `TAME_DEFAULTS`, and `autoInject` stays `false`.
  - These two settings require a reload. `memorySnapshot` keeps reporting the booted state, so the top `Vault`/`TAME` badges do not change early; `snapshot.engine` and `configure` report `reloadRequired: true`, and `Settings` shows a `Reload (Ctrl+R)` badge and hint until OpenCode reloads or the change is reverted or reset to the booted state.
  - **Downgrade note:** after `memoryEnabled`/`tameMode` has been saved, `v0.15.2` ignores the saved overrides (strict key validation) until settings are applied again.
- **`Settings` collapsed by default (`gui-experimental/init.js`):** `Settings` now starts collapsed; `Details` remains open by default.
- **Verification (Node `26.15.1`):** `992 / 992` tests passing across `68` test files (`npm run check`, including `gui-experimental/tsconfig.json`; `212` files syntax-checked, `17` mesh SHA-256 files at `rev 1.0.0`, `0` circular imports across `96` `src/` TypeScript files), `npm run bench` (`allChanged: true`, `worstMedianMs: 0.194 ms`), `npm run pack:dry` (`335` files, `bundled: []`), plus a live isolated Ubuntu `26.04` OpenCode `v2.7.0` service check (Node `26.13.1`) of the memory/TAME `configure`, reload, and reset paths.

## 0.15.2 — 2026-12-30

- **`tui.enabled` now defaults to `true` (`src/config.ts`):** A fresh install with no options registers the `opencode-trim-stats` RPC, so the Desktop sidebar and TUI work without extra configuration. `tui: { enabled: false }` is the opt-out (no RPC, event subscription, runtime settings persistence, or update check). On npm installs, the lazy `https://registry.npmjs.org/opencode-trim/latest` check is now active by default when sidebar statistics are requested; there is still no background polling and no session data is sent.
- **Desktop `Settings` and runtime persistence (`src/runtime-settings.ts`, `src/stats-rpc.ts`, `src/stats.ts`, `src/plugin.ts`, `gui-experimental/`):**
  - Added a collapsible bottom `Settings` section (`en`/`tr`): 2-column switches (`Shell`, `Filter`, `Prune`, `Auto-Compact`), sub-session policy control (`Emergency` / `Never` / `Always`), context limit mode (`Fixed`: `128k`–`512k`/`Full`, or `Model %`: `25%`–`100%` with a calculated token preview), `Custom` badge, and `Reset`.
  - Overrides persist in the plugin-owned `$XDG_DATA_HOME/opencode-trim/settings.json` (`0700` directory, `0600` atomic temp+rename, symlinks rejected); `opencode.json` is never modified. `Reset` deletes the file and restores `opencode.json` defaults.
  - Added the `configure` method to `opencode-trim-stats` (`contextWindowRatioCap`: `0.05..1` or `null`). It re-reads disk before patching and propagates updates live across in-process instances sharing the same settings file.
  - `memory.enabled` and `memory.tame` remain startup-only.
  - Fixed a mid-run `shell` toggle edge case in `ShellObserver` (active runs still complete) and an async `registerForkHook()` disposal race.
- **Sub-session behavior (`src/plugin.ts`, `src/stats.ts`, `gui-experimental/`):**
  - For sub-sessions (`parentId` / `ses_aut_*`) with `pruneSubagents` other than `"always"`, the engine and Desktop panel now measure against the model's full uncapped context window, so `emergency` triggers at `>= pressureCriticalRatio` (default `94%`) of that window rather than of a lower main-session cap.
  - The panel shows `Sub-session · guarded` with the critical threshold (`emergency`, pruning on) or `Disabled in sub-sessions` (`never` or `pruning: false`). `Auto-Compact` shows off in all sub-sessions; `Flush` is disabled in the UI and the `flush` RPC unless `pruneSubagents` is `"always"`.
- **Test isolation (`test/setup-env.ts`, `package.json`):** `npm test` preloads a setup file that points `OPENCODE_TRIM_SETTINGS_PATH` at an isolated temp path.
- **Verification (Node `26.15.1`):** `983 / 983` tests passing across `68` test files, including `109` Desktop GUI tests (`npm run check`, including `gui-experimental/tsconfig.json`; `212` files syntax-checked, `17` mesh SHA-256 files at `rev 1.0.0`, `0` circular imports across `96` `src/` TypeScript files), `npm run bench` (`allChanged: true`, `worstMedianMs: 0.199 ms`), `npm run pack:dry` (`335` files, `bundled: []`), plus a live isolated Ubuntu `26.04` OpenCode `v2.7.0` service check (Node `26.13.1`) of the zero-options install and `configure` RPC.

## 0.15.1 — 2026-12-30

- **Native Desktop GUI redesign and richer telemetry (`gui-experimental/`):**
  - Replaced the `AddTitlebarItem` toggle with a `session.header` slot (`id: "trim-header"`) beside the native context indicator (icon-only when narrow; `Trim` / `Trim · -<saved>` when wide).
  - Added a one-click jump to the built-in Context panel (`Layout.OpenPanel("context:main")`).
  - Unified the vertical flow across narrow and wide widths, with equal-height (`align: "stretch"`) 2-column sub-grids at `width >= 680`, radial gauges (`ui.progressCircle`), tabular animated metrics (`ui.metric`), distinct semantic colors for `System` (`status-danger`), `Chat` (`status-info`), and `Tools` (`status-success`), and neutral off-state engine badges.
  - Added savings by stage (`Shell`, `Filter`, `Prune`), a compaction before/after reduction bar, live `ShellObserver` activity, memory/vault recall hit rate with the TAME funnel, and a visual `Details` section (`Top tool consumers`, `Context & overhead`) that is open by default.
- **npm update check and user-confirmed updater (`src/plugin-update.ts`, `src/stats-rpc.ts`, `src/plugin.ts`, `gui-experimental/`):**
  - Added a lazy `https://registry.npmjs.org/opencode-trim/latest` version check, active only when `tui.enabled: true` on npm installs: `6h` success TTL, `5m` failure TTL, `30s` refresh debounce, `256 KiB` response cap, `4s` timeout, strict host/redirect checks, and a prerelease guard. It sends no session data and uses no background polling timers.
  - `opencode-trim-stats` now accepts `snapshot({ sessionID, refresh?: boolean })` (returning `pluginUpdate`) and adds `update({ sessionID, confirm: true })`.
  - The Desktop panel header shows an `Update vX.Y.Z` button with a `Dialog.ConfirmAsync` confirmation, a pinned-spec notice, and a `Reload` badge after completion (capabilities remain `["server-rpc"]`).
  - `opencode plugin update` runs only on a CLI whose `--version` probe (`shell: false`) reports major `>= 2`, searched across the host `execPath`, Desktop-managed CLI channels, and a sanitized `PATH`. This guards against OpenCode `1.x` shadowing, workspace binary/symlink/`node_modules/.bin`/shim hijacking, password leakage during probes, raw CLI output echoing, and concurrent multi-location updates (`Symbol.for` process-wide lock).
- **Verification:** `934 / 934` tests passing across `67` suites (`npm run check`, including `gui-experimental/tsconfig.json`; `210` files syntax-checked, `17` mesh SHA-256 files at `rev 1.0.0`, `0` circular imports across `95` `src/` TypeScript files), `npm run bench` (`allChanged: true`, `worstMedianMs: 0.197 ms`), `npm run pack:dry` (`332` files, `bundled: []`), plus live Ubuntu OpenCode `v2.7.0` Desktop and `opencode serve` checks (`session.header` toggle, coexistence `10/10` frames, `snapshot(refresh: true)` and `update(confirm: false/true)` RPC boundary).

## 0.15.0 — 2026-12-30

- **Native OpenCode Desktop GUI (`./gui-experimental`, `contract = "1.23"`):** Added a zero-build native Desktop session panel (`Trim`), session command (`Toggle Trim panel`), and top-right titlebar toggle icon (`AddTitlebarItem`, shown only in routed sessions) requesting only the `server-rpc` capability, with `en`/`tr` locales, width-adaptive layout (compact/narrow/wide), live `opencode-trim-stats` (`snapshot`/`flush`) RPC sync, native `session.usage` + `Models.Get` fallback when `tui.enabled` is `false`, and automatic recovery on `plugin.updated`/reconnect.
- **OpenCode `v2.7.0` alignment (`src/plugin.ts`, `src/memory/capture.ts`, `src/memory-tools.ts`, `package.json`):**
  - Subscribed to `session.execution.interrupted` to release stuck `autoCompactState.inFlight` locks on interrupted turns while preserving cooldowns and location isolation.
  - Raised TAME `MAX_FULL_VERIFY_SCAN_CHARS` to `1 MiB` (`1_048_576`) and extended `hasHiddenFailure()` to scan full bounded raw output (head, middle, and tail) including mid-line failure patterns.
  - Preserved `AbortSignal.reason` in `trim_reduce`, `trim_history_search`, and `trim_expand`; updated `trim_expand` schema example text and devDependencies (`@opencode/plugin@^2.7.0`, `@opentui/{core,solid}@^0.9.18`).
- **Docs (`README.md`):** Fixed `plugins` config examples to use the V2 `{ "package", "options" }` object syntax instead of array tuples.
- **Tests:** `880 / 880` passing across `66` suites (`npm run check`, `npm run bench`, `npm run pack:dry`, plus live Ubuntu Desktop load, approval dialog, titlebar toggle, coexistence, and server RPC verification).

## 0.14.9 — 2026-12-13

- **Step-boundary `autoCompact` delivery (`src/plugin.ts`):** Switched `ctx.session.compact` from `delivery: "queue"` to `delivery: "steer"` so mid-turn compaction executes at the next step boundary instead of waiting for the entire autonomous tool loop to go idle (preventing context overshoot past `maxTokens` while continuing the active turn seamlessly).
- **Tests:** `827 / 827` passing across `65` suites (`npm run check`, `npm run bench`, `npm run pack:dry`).

## 0.14.8 — 2026-12-13

- **Long untruncated verification capture (`src/memory/capture.ts`):** `extractToolText` now keeps a head+tail window (`2 KB` + `6 KB`) for tool outputs over `8 KB` and scans the omitted middle (up to `256 KB`) for hidden failures/bailouts so clean long test runs preserve their tail summaries and promote to `VERIFICATION` while poisoned, oversized, or host-truncated outputs stay fail-closed (`outputTruncated: true`).
- **Benign no-match search exit filtering (`src/memory/extract.ts`):** Pure read-only search commands (`grep`, `rg`, `git grep`, and read-only `ls | grep` pipelines without verification runners or stderr errors) returning `exit=1` no longer create TAME `FAILURE` records; `exit=2`, missing-file errors, `sed -i`, command substitution, and failing verification pipelines still record `FAILURE`.
- **Bounded `tame_receipts` retention (`src/memory/store.ts`):** Tightened receipt limits (`MAX_RECEIPTS_PER_NS: 10_000`, `RECEIPT_RETENTION_DAYS: 30`, `NO_CANDIDATE` retention `7` days) and added bounded cross-namespace expiry sweeps so stale receipts from closed/deleted worktrees are pruned automatically.
- **Turkish constraint precision (`src/memory/lang.ts`):** Replaced bare `yalnizca` in `USER_CONSTRAINT_RE` with directive-qualified forms matching the other 7 languages so descriptive Turkish bug explanations are not misclassified as `CONSTRAINT`.
- **Tests:** `827 / 827` passing across `65` suites (`npm run check`, `npm run bench`, `npm run pack:dry`).

## 0.14.7 — 2026-12-09

- **Mesh protection fixes (`src/tool-processor.ts`, `src/prune/collectors.ts`):** Mesh-protected `read` outputs now skip read-envelope compaction, and mesh-protected `write`/`edit` tool inputs are skipped by superseded write-input pruning.
- **Compression & exit-code accuracy (`src/compress.ts`, `src/diagnostics.ts`, `src/terminal.ts`, `src/filters.ts`, `src/families/playwright.ts`):** `failedExit` now detects bracketed (`[Process exited with code 1]`), colonless (`exit code 1`), `status`, negative (`-1`), and compound outputs with a non-zero exit followed by `0`; Python family matching now recognizes versioned binaries (`python3.11`, `py`); Playwright compression preserves `passed` summary lines instead of rejecting compression.
- **Compaction, TUI & TAME runtime fixes (`src/plugin.ts`, `src/stats.ts`, `src/tui-snapshot.ts`, `src/tui.tsx`, `src/memory/store-queries.ts`):** Compaction cleanup now resets `nativeSeeded` in both compaction paths; TAME snapshot normalization preserves `gapUnknown`, `budgetBlocked`, `promptHookRegistered`, and `streamConnected` flags for `/trim`; TUI refreshes on `session.moved` and `session.revert.committed`; `recordAccessBatch` returns `false` on SQLite failure/rollback instead of swallowing errors silently.
- **Modularization & cleanup (`src/prune/pipeline.ts`, `src/memory/*`, `src/families/*`, `src/store/*`, `AUDIT.md`):** Extracted pruning pipeline helpers, removed dead internal helpers and duplicated family boilerplate, and aligned stale `AUDIT.md` file references.
- **Tests:** `823 / 823` passing across `65` suites (added TUI runtime, TAME budget/capture/runtime, and SQLite store coverage suites; `npm run check`, `npm run bench`, `npm run pack:dry`).

## 0.14.6 — 2026-12-06

- **Plugin Mesh `v1` / `1.0.0` (`mesh/`, `scripts/check.ts`):** Updated the vendored manifest-verified plugin mesh to wire major `1` (`Symbol.for("opencode.mesh.v1")`, `BRIDGE_REVISION: 1.0.0`, 17 SHA-256-checked files).
- **Content-bound V2 array outputs (`src/tool-processor.ts`):** `stampMeshMetadata` now passes `{ content: nextContent }` for V2 array tool results so `contentDigest` verification catches tampered array outputs.
- **Host shell truncation detection (`src/memory/capture.ts`):** `outputTruncated` now also checks host metadata (`truncated`, `fullOutputPath`, `outputPath`) so truncated shell runs cannot satisfy TAME `VERIFICATION`.
- **Sequential LIFO disposal (`src/plugin.ts`):** Teardown and setup-failure rollback now dispose RPC/stats/observer first, then unwind registrations sequentially in reverse order so the mesh peer is removed last.
- **Tests:** `770 / 770` passing (`npm run check`, `npm run bench`, `npm run pack:dry`).

## 0.14.5 — 2026-12-04

- **8-language TAME extraction & security gates (`src/memory/lang.ts`, `normalize.ts`, `extract.ts`, `evidence.ts`):** Extended intent, polarity, constraint/decision/preference, final-report, fake-approval, prompt-injection, secret, and noise rules to `en`, `tr`, `es`, `ru`, `pt`, `fr`, `de`, and `pl`; added Russian `ё → е` folding, German/Polish `„…“` quote masking, colon-label skipping in dense reports, and `task` scoping for temporary working-tree exclusions.
- **`trim_history_search` default `source` (`src/memory-tools.ts`):** When `memory.tame` is active, omitted `source` now defaults to `"all"` (compaction + TAME within the unified UTF-8 budget); stays `"compaction"` when TAME is off or in `observe` mode.
- **Recall timestamps & report freshness (`src/memory/retrieval.ts`):** Added UTC timestamp and relative age (`at:YYYY-MM-DDTHH:MMZ (10m ago)`) to recall lines and applied recency decay to `ASSISTANT_FINAL_REPORT` snapshots so newer reports rank ahead of older ones (durable constraints/decisions/preferences remain non-decaying).
- **Tests:** `769 / 769` passing (`npm run check`, `npm run bench`, `npm run pack:dry`).

## 0.14.4 — 2026-12-03

- **TAME End-of-Work Report Summary Fidelity & Noise Hardening (`src/memory/extract.ts`)**:
  - **Two-Pass Budget-Filling Section Extractor (`extractFinalReportCandidate`):** Guarantees priority report sections (`Verification`, `Implementation`, `Architecture`, `Findings`, etc.) in Pass 1, then fills remaining compact UTF-8 summary budget (`<= 1,100 B`) with custom `##` deliverable sections (e.g. `## P1 deliverables`, `## 1. Scoped runner`, `## Before → After`) in natural document order while skipping Markdown table separator rows (`|---|`).
  - **Multi-Item Bold Section Headers:** Recognizes standalone numbered (`**1 — ...**` .. `**4 — ...**`) and titled bold headers with adaptive 1-bullet compaction on dense (4+ section) reports so multi-item completions preserve every item instead of truncating after item 1.
  - **Delegation Handoff & In-Progress Diagnostic Guards:** Excludes delegation/dispatch openings (`delegated`, `dispatched`, `devredildi`, `başlatıldı`) from `ASSISTANT_FINAL_REPORT` unless paired with verified closure (`verified`, `closed`, `doğrulandı`, `kapatıldı`), and blocks active in-progress investigation phrasing (`investigating`, `checking`, `değerlendiriyorum`, `inceliyorum`) from emitting settled `ASSISTANT_ARCH_SIGNAL` / `ASSISTANT_LESSON_SIGNAL` records.
  - **Canonical `cd <path> &&` Verification Runner Normalization (`parseVerificationRunner`):** Strips at most one safe leading `cd <simple-path> &&` prefix before recognized verification runners (`npm run check`, `npm run test:quick`, `bun test`, etc.) so `cd`-prefixed verification runs produce `VERIFICATION` proofs sharing the same canonical `verificationCommandKey` as direct runs (enabling clean `FAILURE` supersession), while continuing to reject chained `&&`, `;`, and `$(...)` fail-closed.
- **Verification:** **`763 / 763`** tests passing across **61 suites** (`npm run check`, `npm run bench`, `npm run pack:dry`, +`RED 9`–`RED 13` in `test/tame-report-corroboration.test.ts`), plus read-only replay of **391** live OpenCode `v2.4.4` assistant messages capturing **`10 / 10` (`100%`)** end-of-work reports with **`0`** false positives.

## 0.14.3 — 2026-12-03

- **Hotfix: Interactive OpenCode V2 Turn Corroboration & Per-Turn Reset (`src/memory/runtime.ts`)**:
  - **Root Cause:** In live interactive OpenCode V2 (`v2.4.3`–`v2.4.4`) turns, `session.text.ended` is emitted directly without an active `session.execution.started` staging fence, leaving `envelope.executionOutcome` `undefined`. Gating `toolCorroboration` strictly on `envelope.executionOutcome === "succeeded"` rejected genuine tool-backed end-of-work reports even after `recentToolEvidence` was populated.
  - **Fix:** Allowed current-turn `recentToolEvidence` corroboration whenever `envelope.executionOutcome !== "failed" && envelope.executionOutcome !== "interrupted"`, cleared `recentToolEvidence` on every non-synthetic `user-delivered` prompt so pure-chat follow-up turns can never borrow prior-turn tool evidence, and added `session.execution.started`/`session.execution.succeeded` to `TAME_LIFECYCLE_EVENTS`.
- **Verification:** **`758 / 758`** tests passing across **61 suites** (`npm run check`, `npm run bench`, `npm run pack:dry`, +`RED 8` in `test/tame-report-corroboration.test.ts`), plus **real isolated `opencode v2.4.4 --standalone` host E2E verification** (zero mocked events): captured both `VERIFICATION` (`npm test`, `tests=1 pass=1 fail=0`, `DIRECT`) and `ARCHITECTURE` (`Task DEMO-01 completed.`, `CORROBORATED`, `score=81`, backed by 3 real correlated tool `call_id` rows in `tame_evidence`) with `0` rejected reports and `0` interim chatter noise.

## 0.14.2 — 2026-12-02

- **Hotfix: OpenCode V2 `session.tool.success` Local-Execution Semantics (`src/memory/capture.ts`)**:
  - **Root Cause:** In OpenCode `v2.4.3`, `session.tool.success` sets `executed: false` for all locally host-executed tools (`shell`, `read`, `edit`, etc.) because `executed` denotes `providerExecuted` (remote provider execution). Copying `p.executed` directly into `CaptureEnvelope.executed` prevented live `VERIFICATION` capture and starved `recentToolEvidence` corroboration for end-of-work reports.
  - **Fix:** Treated completed durable `session.tool.success` events as `executed: true` (unless explicitly `dryRun`/`simulated`), while continuing to require `p.executed === true` or a finite numeric `exitCode` for `session.tool.failed` so unexecuted policy/schema denials still never promote to `FAILURE`.
- **Verification:** **`757 / 757`** tests passing across **61 suites** (`npm run check` — strict `tsc --noEmit`, `dist/` + TUI emit, 201-file syntax + 17-file canonical mesh SHA-256 verification, +1 new `p.executed: false` regression test in `test/tame-report-corroboration.test.ts`, `npm run bench`, `npm run pack:dry`, plus faithful `Boolean(d.executed)` 140-message live OpenCode `v2.4.3` session replay capturing `8/8` end-of-work reports and `bun test` verification proofs).

## 0.14.1 — 2026-12-02

- **Corroborated End-of-Work Report Capture for TAME (`src/memory/extract.ts`, `src/memory/capture.ts`, `src/memory/runtime.ts`)**:
  - Added bilingual (EN/TR) structured end-of-work report extraction (`extractFinalReportCandidate()` + word-boundary `clipClean()`, capped `<= 1,050 B`) recognizing completion reports and structured `##` report sections while ignoring transient progress chatter and preserving stateless `evidenceLevel: "REPORTED"` and `FAKE_APPROVAL_RE` fail-closed rejection.
  - Stamped `executionOutcome: "succeeded"` exclusively when `session.execution.succeeded` flushes staged `assistant-text` envelopes (`src/memory/capture.ts`), keeping `execution.failed` and `execution.interrupted` assistant outputs strictly discarded.
  - Added bounded per-session `recentToolEvidence` tracking (`<= 64` sessions, `30m` TTL, cleared on `session.deleted`/`moved`/`revert`) in `src/memory/runtime.ts`: elevates `ASSISTANT_FINAL_REPORT` / `ARCHITECTURE` / `LESSON` candidates to `CORROBORATED` with real correlated `callID` evidence references **only** when real `executed === true` completed tool runs and `executionOutcome === "succeeded"` corroborate the turn (uncorroborated reports with zero tool runs remain strictly rejected).
- **Realistic `VERIFICATION` Runner Parsing & `bun test` Support (`src/memory/extract.ts`)**:
  - Replaced rigid metacharacter rejection with `parseVerificationRunner()` allowing harmless `2>&1` stderr merges and at most one trailing read-only filter (`| tail` or non-inverted `| grep` / `| rg` with explicit `fail 0` proof), while continuing to reject `| head`, `grep -v` / `--invert-match`, multi-pipes, and `;`/`&&` chains fail-closed.
  - Fixed `mPass`/`mFail` and `firstErrorLine` matching so `bun test` (`N pass` / `0 fail`) and `node --test` (`ℹ fail 0`) summary lines parse accurately without misclassifying zero-fail summaries as error lines.
- **Task-Scoped Sprint Constraints (`src/memory/extract.ts`)**:
  - Extended `inferScope()` to classify temporary sprint/wave constraints (`"in this sprint"`, `"bu sprintte"`, `"Do not touch D1/D2/..."`) as `scope: "task"` while keeping durable project rules (`"Do not commit, push, tag..."`, `"Never weaken fail-closed security..."`) at `scope: "project"`.
- **Verification:** **`756 / 756`** tests passing across **61 suites** (`npm run check` — strict `tsc --noEmit`, `dist/` + TUI emit, 201-file syntax + 17-file canonical mesh SHA-256 verification, +6 new TDD tests in `test/tame-report-corroboration.test.ts`, `npm run bench`, `npm run pack:dry`, plus read-only 43-message live V2 session replay capturing `5/5` real end-of-work reports with `0` progress chatter false positives).

## 0.14.0 — 2026-12-02

- **Optional Selective Memory Engine — TAME (`memory.tame`, `src/memory/*`, `src/memory-tools.ts`, `src/memory-helpers.ts`)**:
  - Added **TAME (Trim Adaptive Memory Engine)** — an opt-in (`memory.tame.enabled: false` default OFF), zero-dependency, compaction-independent selective memory layer built on Node 26 `node:sqlite` + FTS5 with zero LLM calls, zero embeddings, and zero automatic context injection (`autoInject: false`).
  - **Two-Stage Rollout Modes:**
    - `mode: "observe"` (default when enabled): strictly read-only telemetry with **zero** `tame_*` DDL, writes, or recall mutations (verified live on OpenCode `v2.4.3`: `0` `tame_*` tables created).
    - `mode: "active"`: selective capture of verified decisions, constraints, preferences, lessons, and verification proofs with multilingual (TR/EN/mixed) intent classification (`DIRECTIVE`, `CHANGE`, `REVOCATION`, `PREFERENCE`, `QUESTION`, `QUOTE_EXAMPLE`, `HYPOTHETICAL`, `REPORT`), fail-closed secret gating, typed supersession, conflict tracking, and bitemporal lifecycle (`ACTIVE` / `SUPERSEDED` / `QUARANTINED` / `EXPIRED`).
  - **Security, Scope Isolation & Strict Evidence Guarantees:**
    - Enforced fail-closed caller Scope ACL (`session`, `task`, `worktree`, `project`) across both FTS5 recall and `id` expansion (`mem_...`) so session/task records are never leaked across sibling sessions.
    - Enforced strict `ExecutionProof` validation (`executed === true`, exit code `0`, and verified zero-failure counts across `jest`/`vitest`/`pytest`/`go`/`cargo`/generic summaries) so simulated, skipped, or failing verification claims cannot promote to active `VERIFICATION` / `LESSON` memory.
    - Integrated `session.deleted`, `session.moved` (atomic cross-namespace `onSessionMovedOut` + `movedOutFence`), and `session.revert.committed` lifecycle hooks alongside `session.execution.started/succeeded/failed/interrupted` + `step.ended` snapshot staging.
  - **Additive SQLite Schema `v3`, Atomic Ingestion & Bounded Resource Controls:**
    - Added idempotent SQLite schema `v3` migration (`cond_fp` canonical condition-fingerprint backfill across existing v1/v2 databases inside `BEGIN IMMEDIATE`), atomic `ingestEnvelope()` transactions, committed-only telemetry counters, bounded RAM retry queue, total byte quotas (`activeBudgetBytes` + `candidateBudgetBytes`), bounded `activeExecution` map (`<= 64`, 30m stale sweep), and unified TTL/bucket/byte staging sweep (`sweepStagingBuckets`).
    - Surfaced honest `historyCapability: "capture-only"` (`C0` boundary on OpenCode `v2.4.3`) and truthful `health: "degraded"` + `gapUnknown: true` whenever stream disconnects, sequence regressions, or staging/queue drops occur.
  - **Unified UTF-8 Output Budgets & Schema Contract (`src/memory/output-budget.ts`, `src/memory/retrieval.ts`, `src/memory-tools.ts`):**
    - Enforced strict serialized UTF-8 byte budgets across `trim_history_search` (`source: "compaction" | "memory" | "all"`, including TAME-error fallback), narrow `ExpandedMemoryRecordView` DTO + hard-cap abstention (`record: null, budgetExceeded: true`, zero `accessCount` bump) on `expandMemoryRecord`, and declared explicit `truncated: { type: "boolean" }` in the `trim_history_search` tool output schema.
- **Core Plugin Event-Stream Resilience & Lifecycle Invalidation (`src/plugin.ts`)**:
  - Replaced single-shot core event-stream consumption with a bounded reconnect supervisor (`MAX_CORE_RECONNECT_ATTEMPTS = 8`, exponential backoff `100ms..15s`, `AbortSignal` cleanup) that invalidates unverified native token baselines on disconnect so pressure estimation never trusts stale pre-disconnect numbers.
  - Added `invalidateSessionEphemeralState(sid)` on cross-directory `session.moved` and `session.revert.committed` (clearing in-memory caches, dedupe ring, pressure, and active tracking without deleting persisted `memory.db` history/stats).
- **Codebase Modularization & Benchmark/Property Verification (`src/prune/*`, `src/store/*`, `src/memory/*`, `src/tui-*.ts`)**:
  - Split large modules into focused, single-responsibility sub-modules (`0` source files over 1,000 lines, `0` circular imports across 92 TypeScript files).
  - Added a 3-corpus real-data TAME benchmark and 5-seed deterministic state-machine property test suite.
- **Verification:** **`750 / 750`** tests passing across **60 suites** (`npm run check` — strict `tsc --noEmit`, `dist/` + TUI emit, 201-file syntax + 17-file canonical mesh SHA-256 verification, `npm run bench`, `npm run pack:dry`, zero circular imports, hygiene check, and isolated packed `.tgz` OpenCode `v2.4.3` live smoke verification across `off`, `observe`, and `active` modes).

## 0.13.10 — 2026-12-01

- **EWMA-Calibrated Context Pressure & Post-Prune Token Accuracy (`src/pressure.ts`, `src/plugin.ts`)**:
  - Wired per-session EWMA `charsPerToken` calibration (`[1.5, 6.0]`, `alpha = 0.25`, preserved across compactions and active even when `tui.enabled: false`) directly into `estimateRequest()` and `estimateTokens()` — replacing hardcoded `/ 3` for both `reclaimedTokens` post-prune accounting and unpruned/trailing text estimation.
  - Updated session EWMA calibration strictly on provider-confirmed turns (skipping newly pruned turns to avoid circular estimation drift), eliminating false `autoCompact` triggers on dense code/JSON sessions where `/ 3` previously under-credited reclaimed tokens and preventing inflated prose estimates from overriding embedded token counts.
- **Dynamic Model-Cost Cache Break-Even & Observed Cache TTL (`src/pressure.ts`, `src/prune.ts`, `src/cache.ts`)**:
  - Extended `discoverModelLimits()` to parse OpenCode V2 `Model.Info.cost` tiers (`input`, `cache.read`, `cache.write`, context `tier.size`) and added `resolveModelCacheEconomics()` to derive `writeOverheadRatio` dynamically with zero hardcoded provider names (flat/no-discount models `→ 0`, 50%-discount/0-write-surcharge `→ ~0.11`, 1.25x-write/0.10x-read baseline `→ 0.25`, 2.0x-write extended tiers `→ ~0.41`), propagating `cacheWriteOverheadRatio` directly into `evaluateCacheBreakEven()`.
  - Added self-adapting observed TTL bounds in `ContextCache.observeCacheRead()` so verified shorter cache expirations (`cache.read === 0` without a prior bust) open cold-cache windows proactively while verified longer warm hits (`cache.read > 0` past `cacheTtlMs`) avoid premature cold assumptions (explicit `cacheTtlMs: 0` remains disabled).
- **Documentation & Verification Alignment (`README.md`, `AUDIT.md`, `CHANGELOG.md`)**:
  - Synchronized `README.md` and `AUDIT.md` version badges, test counts, TUI views, `pruneDelegationBriefs` documentation, and cache/pressure architecture notes to `v0.13.10`.
- **Verification:** **`692 / 692`** tests passing across 41 suites (`npm run check` — strict `tsc --noEmit`, `dist/` + TUI emit, 123-file syntax + 17-file canonical mesh SHA-256 verification, +4 new calibration & cache-economics regression tests, `npm run bench`, `npm run pack:dry`, zero circular imports, and hygiene check).

## 0.13.9 — 2026-12-01

- **Self-Calibrating Token Density & Real Prompt-Cache Hit Rate (`src/plugin.ts`, `src/stats.ts`, `src/tui-model.ts`)**:
  - **EWMA `charsPerToken` Calibration:** Automatically calibrates each session's observed character-to-token density (`estimatedChars / reportedTokens`, clamped to `[1.5, 6.0]`, EWMA `alpha = 0.25`, preserved across compactions) from real provider token reports so `Saved` token equivalents and `/trim` reports reflect the active model's actual tokenizer density (`calibrated X.X chars/tok`) instead of a fixed `/ 3` heuristic.
  - **Real Measured Prompt-Cache Hit Rate:** Records cumulative `cache.read / (input + cache.read + cache.write)` across `session.step.ended` events (integer counters only; preserved across compactions) and surfaces the live hit percentage directly on the sidebar `Cache` row (`deferred · 96% hit`) and in `/trim`.
- **Opt-In Aged Delegation-Brief Pruning (`pruneDelegationBriefs`, `src/config.ts`, `src/prune.ts`)**:
  - Added strict boolean option `pruneDelegationBriefs: false` (default off). When enabled under pressure (`dueToPressure`, `force`, `critical`, or explicit directives), archives oversized (`>= 1,600` chars) completed, non-error delegation/task input briefs (`prompt`, `description`, `instructions`, `brief`, `task`) to the secret-redacted `tool_vault` and replaces them with a readable ~240-char redacted head plus a `trim_expand({ id })` reference.
  - Preserves the **last 2 completed calls per delegation tool** at full length as clean few-shot examples (preventing stub imitation), replays byte-identically via `plannedDrops` across turns and restarts, and never mutates failed calls, signed-reasoning messages, mesh-protected parts, write/sensitive tools, or recent tail messages.
- **Verification:** **`688 / 688`** tests passing across 40 suites (`npm run check` — strict `tsc --noEmit`, `dist/` + TUI emit, 123-file syntax + 17-file canonical mesh SHA-256 verification, +3 new regression suites, `npm run bench`, `npm run pack:dry`, and real live-session A/B replay).

## 0.13.8 — 2026-12-01

- **End-to-End Context, Composition & Savings Math Hardening (`src/plugin.ts`, `src/pressure.ts`, `src/stats.ts`, `src/memory-store.ts`, `src/memory.ts`, `src/tui-model.ts`)**:
  - **Auxiliary Context Isolation (`src/plugin.ts`):** Guarded `runPruning(event, 'context')` and `statsOnlyContext(event)` with `isAuxContextKind(event)` (`title` / `generate` / `compaction`) so auxiliary host requests never overwrite live session `context`, `breakdown`, `sessionPressure`, `ContextCache`, or `pruning` metrics.
  - **Accurate Post-Compaction Composition Bar (`src/stats.ts`, `src/memory-store.ts`, `src/memory.ts`, `src/tui-model.ts`):** Cleared stale pre-compaction `s.context` on `recordCompactionEvent('ended')` while preserving `lastSystemChars` (persisted idempotently in `session_stats.last_system_chars` on `>= 2,000`-char deltas), and included the completed compaction message's `summary` report in `messageBreakdown()` `chatChars` — producing accurate post-compaction bars (`sys ~80% | chat ~20% | tools 0%`).
  - **Raw `systemChars` & Uncapped `limitTokens` Accounting (`src/pressure.ts`, `src/plugin.ts`):** Measured V2 `SystemPart` (`{ type: "text", text }`) from raw `part.text` instead of `JSON.stringify` (eliminating newline/quote escape inflation in `systemChars`); exposed `uncappedModelContext` on `PressureEstimate` and passed `limitTokens: pressure.uncappedModelContext ?? pressure.modelContext` so capped configs (`maxTokens: "400k"` on a `1M` model) always report both the active budget (`400k`) and full model window (`1M`) consistently.
  - **Monotonic Vault Baseline Seeding & Exact `/trim` Sum (`src/memory-store.ts`, `src/tui-model.ts`):** Added idempotent `ensureSessionStatsColumns()` migration across all `initSchema()` branches (`vault_baseline_chars` + `last_system_chars`), seeding pre-existing vault chars once without double-counting new writes or shrinking when `vault` evicts rows at the project cap; aligned `/trim` sub-lines (`shell + filter + prune`) to sum cleanly to `Savings` and label post-restart persisted totals honestly instead of `0 runs (-Xk chars)`.
- **Verification:** **`685 / 685`** tests passing across 40 suites (`npm run check` — strict `tsc --noEmit`, `dist/` + TUI emit, 123-file syntax + 17-file canonical mesh SHA-256 verification, +5 new math regression tests, `npm run bench`, `npm run pack:dry`, and disposable-copy live DB replay).

## 0.13.7 — 2026-12-01

- **Accurate Restart- & Compaction-Safe Sidebar / `/trim` Accounting (`src/stats.ts`, `src/memory-store.ts`, `src/memory.ts`, `src/plugin.ts`, `src/tui-model.ts`)**:
  - **Compaction Banking & Reclaimed Token Tracking (`src/stats.ts`, `src/memory-store.ts`):** `recordCompactionEvent('ended')` now banks active `pruning.drops` / `removedChars` into monotonic session totals (`totalDrops`, `totalRemovedChars`) before resetting the active post-compaction window, and `compaction.totalReducedTokens` + `sessionCompactionsStmt` aggregate verified `context_before_tokens - context_after_tokens` savings across all compactions in the session without requiring any schema change on `history`.
  - **Persisted Privacy-Safe `session_stats` Table (`src/memory-store.ts`, `src/memory.ts`, `src/plugin.ts`):** Added an idempotent `session_stats` SQLite table (integer counters only; zero paths, commands, queries, or text; created across all `initSchema()` branches and pruned by `retentionDays`) persisting additive shell/filter savings, replay-safe monotonic active prune counts, and compaction-banked prune totals across server restarts (`Ctrl+R`) with zero extra writes on unchanged replay turns.
  - **Monotonic `Saved` Merge & Reclaimed Compaction Tokens in Sidebar and `/trim` (`src/tui-model.ts`):** Eliminated the `else if` shadowing bug where a tiny post-restart live save (`-400 chars`) hid larger persisted session/vault savings; `Saved` now merges live, DB `session_stats`, and DB session vault totals monotonically and displays estimated token equivalents alongside chars (`-131k chars · ~44k tok`), while `Compactions` surfaces verified reclaimed compaction tokens (`4 manual · -1.3M tok`).
- **Real OpenCode V2 Live-Session Shape Fixes (`src/tui-model.ts`, `src/memory.ts`, `src/tui.tsx`)**:
  - Fixed `messageBreakdown()` (`src/tui-model.ts`) and `normalizeMessages()` (`src/memory.ts`) for real V2 host messages where `assistant` records carry `content: []` alongside non-empty `parts: [...]` and `user`/`synthetic` records carry `text` alongside `parts: []` (which previously caused `messageBreakdown()` to return `null` on post-restart host fallback); added `"metadata"` to `MEASURE_SKIP_KEYS` so internal metadata is excluded from `toolChars`; aligned `messageListKey()` to prefer non-empty `parts`/`content`.
  - Included `tokens.cache.write` in `nativeContextTokens()` (`src/tui-model.ts`), `nativeTokensFromContext()` (`src/memory.ts`), and `messageListKey()` (`src/tui.tsx`) so cold-cache and post-compaction writes report accurate native context usage.
- **Flush-Left Expanded Sidebar Composition Bar (`src/tui.tsx`)**:
  - Aligned the expanded sidebar body (`paddingLeft={0} paddingRight={0}`) and segmented composition bar (`justifyContent="flex-start"`, `overflow="hidden"`, `EXPANDED_BAR_WIDTH = 38`) flush with column 0 alongside the header toggle and stat rows.
- **Verification:** **`680 / 680`** tests passing across 40 suites (`npm run check` — strict `tsc --noEmit`, `dist/` + TUI emit, 123-file syntax + 17-file canonical mesh SHA-256 verification, +8 new regression tests, `npm run bench`, `npm run pack:dry`, and read-only disposable-copy live V2 session replay).

## 0.13.6 — 2026-12-01

- **Canonical Manifest-Verified Plugin Mesh Migration (`mesh/`, `src/prune.ts`, `src/plugin.ts`, `scripts/check.ts`)**:
  - Replaced the forked `src/bridge.ts` with the canonical SHA-256-verified `./mesh` build (`mesh/mesh-manifest.json`, 17 files, wire major `2`, `BRIDGE_REVISION: "2.3.2"`) and added fail-closed 17-file SHA-256 verification to `scripts/check.ts` and `"mesh/"` to `package.json` `"files"`.
  - Migrated `isTrimMeshProtected()` to strict `isVerifiedMeshProtectedPart(part, sessionID, parentMessage)` across full holder objects (enforcing session binding, provenance TTL, and SHA-256 content binding while rejecting unverified bare legacy flags).
  - Updated `isEventMeshBounded(event, sid)` to pass concrete `sessionID` and full holder objects to `wasMeshBounded(holder, sid)`, migrated `processToolEvent` compression bounding to content-bound `stampMeshMetadata(sid, { owner: "opencode-trim", kind: "tool-output", boundedBy: "opencode-trim", content })`, and passed `ctx.location?.directory` to `registerMeshPeer` and `forgetMeshSession(sid, ctx.location?.directory)` on `session.deleted`.
- **Provider Wire Safety, Prompt-Cache Stability & Automation Isolation (`src/prune.ts`, `src/cache.ts`, `src/pressure.ts`, `src/plugin.ts`, `src/stats.ts`)**:
  - **Expanded V2 Provider Signature Protection (`src/prune.ts`):** Protected Open Responses `reasoningEncryptedContent` + `itemId` (`rs_*`), Anthropic/Bedrock `redactedData`, Gemini `thoughtSignature` across all parts (`tool-call`, `text`, `reasoning`), `encryptedReasoningContent`, `messageThoughtSignature`, `reasoningOpaque`, and `reasoningDetails`; added `msgHasSignedReasoning` guard to `collectErrorInputCandidates()`.
  - **Safe Span Collapse & Alternation (`src/prune.ts`, `src/cache.ts`):** Excluded `providerExecuted === true` server tools; moved `pairedReadOnly` collection after media/structured/diagnostic guards; coalesced span summaries into subsequent unsigned `assistant` messages (or failed closed) so `scope: "span"` never produces invalid `assistant -> assistant` sequences; persisted `plannedSpanSummaries` in `ContextCache` for byte-identical Turn N+1 replay.
  - **Native Token Cache-Write Accounting & Subagent/Automation Hardening (`src/plugin.ts`, `src/cache.ts`, `src/prune.ts`, `src/stats.ts`):** Included `tokens.cache.write` in `nativeTokensOf()` so cold-cache/post-prune Anthropic & Bedrock turns report accurate pressure; replayed committed `plannedDrops` (`allowNewDrops: false`) on subagent emergency turns when post-prune pressure dips below critical; classified `ses_aut_*` unattended automation runs as non-root in `isChildSession()` (blocking `autoCompact`); separated `removedResultChars` from non-result drops in `ContextCache`; froze `plannedPreview` on first replay of hydrated drops; stopped re-storing evicted drops on `newDrops` turns; added `'subagent-protected'` to `PRUNE_REASONS`; skipped `Uint8Array`/`Buffer`/`ArrayBuffer` key enumeration in `measurePart()`.
- **Secret Redaction, ReDoS Immunity & Compression/Shell Safety (`src/redact.ts`, `src/memory-store.ts`, `src/memory.ts`, `src/families/*`, `src/filters.ts`, `src/git.ts`, `src/compress.ts`, `src/shell-observer.ts`, `src/tui.tsx`)**:
  - **ReDoS Elimination & Expanded Secret Redaction:** Replaced regex-based nested-group detection in `isUnsafeGrepRegex()` with a stack-based star-height ($\le 1$) and alternation analyzer; eliminated $O(n^2)$ backtracking in `redactSecrets()` (via negative lookbehinds + bounded key/scheme lengths) and `isProtectedCommand()` plus $O(n^3)$ backtracking in `docker.ts`; added case-insensitive `Basic` auth, multi-token `Authorization:`, multi-cookie `Cookie:`/`Set-Cookie:`, YAML block scalars (`|`/`>-`), and TOML/Python triple-quoted string (`"""`/`'''`) redaction.
  - **Shell, Terminal & Memory Hardening:** Removed premature `isReadOnlyInlineEval` short-circuit in `readOnlyCommand()`; fixed `extractShellWritePaths()` `cd ..` resolution, dynamic/bare `cd` fail-closed handling, and relative `baseDir` joining; protected full-path `gh`/`openssl`, `gh` global flags/`--template`/`-t`/`-q`, and grouped/negated `(git -C ... diff)`/`! git ...`; preserved `VAR=...` env prefixes in `tokenizeCommand()` and `python3` without `-m` in `resolveProgram()`; preserved ST-terminated OSC-8 hyperlink text in `src/families/util.ts` and fixed `headTail()` off-by-one cap; handled lone-`\r` JSON and comment-prefixed YAML in `src/compress.ts`; neutralized `<`/`>` on both excerpt and `session_id` in `recentWork()` and upgraded `frozenRecentWork` to LRU; marked virtualized outputs `stubbed: true` in `ToolDedupeRing`; stopped `sanitizeCommandLabel()` on unknown flags; enabled lifecycle event subscription in compression-only mode; fully gated `shellObserver: false`; guarded `compactReadEnvelope()` with `isAbsolute()`; bounded TUI `/trim` `rpc.snapshot` with `withTimeout` and checked `err?.type` in `isRpcUnavailable()`.
- **Verification:** **`672 / 672`** tests passing across 40 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 123-file syntax + 17-file canonical mesh SHA-256 verification, +29 new mesh & deep-debug synthesis regression tests + `npm run bench` + `npm pack --dry-run`).

## 0.13.5 — 2026-11-30

- **Prompt-Cache Preview Freezing & Live Notice Sizing (`src/cache.ts`, `src/prune.ts`)**:
  - Added per-session `plannedPreview` tracking in `ContextCache` (with eviction sync and atomic rollback on write errors) so each committed drop replays with its original preview line count even when session pressure later escalates into `force` or `critical` bands — preventing mid-prefix rewrites on warm prompt caches.
  - Refined `plannedNoticeChars()` in `pruneContext()` to estimate the actual replacement notice plus frozen preview length when computing live remaining tool chars.
- **Security, Redaction & Fail-Closed Isolation Hardening (`src/redact.ts`, `src/memory-store.ts`, `src/memory.ts`, `src/config.ts`, `src/plugin.ts`, `src/git.ts`)**:
  - **Expanded Secret Redaction (`src/redact.ts`):** Added `cookie`, `session`, `csrf`, and `xsrf` key patterns to both line and structured redaction, and resolved JSON `\u00XX` key-character escapes before pattern matching so unicode-escaped keys (e.g. `api\u005fkey`) cannot bypass scrubbing.
  - **Boundary-Safe Bounded Vault Redaction & Strict Ref Validation (`src/memory-store.ts`):** `saveVault()` now redacts up to `MAX_TEXT_CHARS + 8192` slack before final `1,000,000`-char truncation so secrets straddling the boundary are scrubbed whole while keeping multi-megabyte inputs strictly bounded; `truncated` takes precedence over explicit `compressed` for `completeness: "partial-retention"`; `getVault()` enforces strict `VAULT_REF_PATTERN` (`^trm_[0-9a-f]{32}$`) before SQLite queries.
  - **Opt-In Cross-Project Search & Complete Location Isolation (`src/config.ts`, `src/memory.ts`):** Added `memory.allowCrossProjectSearch` (default `false`) gating `trim_history_search({ scope: "all" })`; extended `locationState()` to inspect `e?.context` and `e?.session` alongside `e`/`e?.data`/`e?.properties`; failed closed on `<recent_work>` injection and `isChildSession()` when `ctx.session.get` is unavailable (`src/plugin.ts`).
  - **Git Raw Diff Protection (`src/git.ts`):** Added `--raw` to `isPatchArg()` so `git log --raw` outputs remain byte-identical.
- **Verification:** **`643 / 643`** tests passing across 39 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 110-file syntax check, +23 new security/cache/redaction/isolation regression tests + `npm run bench`).

## 0.13.4 — 2026-11-30

- **Accurate Restart-Stable Sidebar & `/trim` Statistics (`src/stats.ts`, `src/plugin.ts`, `src/tui-model.ts`)**:
  - **Eliminated Replay Inflation on `Saved` / `drops` (`src/stats.ts`, `src/plugin.ts`):** `recordPrune()` now records the active net pruned count and characters for the current primary `session.context` window (`=` instead of `+=`), preventing identical replayed `plannedDrops` from accumulating linearly across every turn into inflated multi-megabyte totals that reset wildly on server restart. Active prune counts reset cleanly on `session.compaction.ended`, and compaction-input pruning no longer overwrites live context counters.
  - **Monotonic Multi-Source `Compactions` Merge (`src/tui-model.ts`):** `buildSidebarModel()` now merges live RPC counters, host message history, and persisted `memory.db` session compactions instead of letting a fresh post-restart live counter (`1`) or partial host history overwrite a higher verified session total (`4`), while always preserving the latest compaction timestamp and highest failure count.
- **Single Clean `/trim` Slash Command (`src/tui.tsx`)**:
  - Removed the duplicate `aliases: ["trim-gain"]` entry from the `/trim` slash command registration so OpenCode's command palette lists a single `/trim` command.
- **Verification:** **`620 / 620`** tests passing across 39 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 110-file syntax check, new regression tests in `test/stats.test.ts`, `test/tui-model.test.ts`, and `test/tui-package.test.ts`).

## 0.13.3 — 2026-11-30

- **Hotfix: Pre-0.13 `memory.db` `vault.completeness` Migration (`src/memory-store.ts`)**:
  - **Root Cause:** In `initSchema()`, the additive `ALTER TABLE vault ADD COLUMN completeness TEXT NOT NULL DEFAULT 'redacted-original'` migration introduced in `v0.13.0` was omitted from the existing-composite-DB (`!hasGlobalEventIdUnique(db)`) branch, causing upgrades from `v0.7.x–v0.12.6` databases to throw `table vault has no column named completeness` and report `Memory error setup-failed` in the TUI sidebar.
  - **Fix:** Consolidated the migration into a single idempotent `ensureVaultCompletenessColumn(db)` helper invoked across all three `initSchema()` branches inside the `BEGIN IMMEDIATE` transaction so existing `memory.db` files migrate cleanly without data loss.
- **Verification:** **`619 / 619`** tests passing across 39 suites (`npm run check` + new pre-0.13 upgrade regression test in `test/wp-vault-and-shell-observer.test.ts` + live verification on a copy of the production `memory.db`).

## 0.13.2 — 2026-11-30

- **Shell-Mutated Stale-Read Invalidation (`src/prune.ts`)**:
  - Added pure, bounded, fail-closed `extractShellWritePaths()` wired into `candidates()` for completed, zero-exit `shell`/`bash` invocations — with zero shell takeover, zero command mutation, and zero disk I/O.
  - Detects concrete canonical file targets modified by formatters/auto-fixers (`prettier --write`, `eslint --fix`, `biome --write|--apply`, `ruff format|check --fix`, `gofmt -w`, `rustfmt`, including `npx`/`bunx`/`npm|pnpm|yarn|bun exec|dlx` wrappers), `git checkout -- <path>`, `git restore <path>` (excluding `--staged`-only), `git rm` (excluding `--cached`), `sed -i`, `rm`/`mv`/`cp`/`touch`/`truncate`, chained `cd <dir>`, and non-`/dev/null` output redirects (`>`/`>>`).
  - Automatically invalidates earlier `read` outputs of the exact canonical file path as stale reads (`fileWrites`), while failing closed on check-only runs, globs/variables, failed/nonzero-exit shell runs, and protected instruction/secret files.
- **Verification:** **`618 / 618`** tests passing across 39 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 110-file syntax check, new `test/wp-shell-stale-read.test.ts` TDD regression suite).

## 0.13.1 — 2026-11-30

- **Critical Fix: Live Tool-Char Accounting & Pressure-Aware Size Budget (`src/cache.ts`, `src/prune.ts`)**:
  - **Root Cause:** Because OpenCode V2 passes unpruned history into `session.context` on every turn, `ContextCache.begin()` (`toolChars()`) and `pruneContext()` (`dueToSize`) summed the raw length of already-committed `plannedDrops` on every subsequent turn. Once cumulative history exceeded `pruneAfterToolChars * 1.25` (`93,750` chars), `dueToSize` stayed permanently `true` for the rest of the session and re-triggered warm prompt-cache busts every `+18,750` chars even at `13%–40%` of a `400k` window — causing repeated warm-cache invalidations and forcing models to re-read recently pruned core files.
  - **Live-Only Counting (`src/cache.ts`, `src/prune.ts`):** `pruneContext()` now measures only live (still-unpruned) tool result chars (`plannedDrops` count at stub length) and `ContextCache` tracks `lastRemovedChars` across turns (`liveChars = Math.max(0, rawChars - lastRemovedChars)`), stopping already-pruned history from ever re-triggering `dueToSize`.
  - **Pressure-Aware Scaling (`effectiveToolCharBudget()`):** When model window `usableTokens` and `ratio` are known (and no tight custom `< 75,000` budget was configured), `effectiveToolCharBudget()` scales `dueToSize` proportionally to the active window (`Math.max(base, Math.floor(usableTokens * 3 * pressureStartRatio * 0.75))`), reserving fixed `pruneAfterToolChars` strictly for model-pressure-unavailable fallback.
- **Subagent / Worker Context Pruning Isolation (`src/config.ts`, `src/plugin.ts`)**:
  - Added `pruneSubagents: "emergency" | "never" | "always"` (default `"emergency"`).
  - Child/worker sessions (`parentID` / `parentId` / `parent_id`) continue to benefit from zero-cache-cost `tool.execute.after` shell/list compression and opt-in `shellObserver`, while skipping normal/early `session.context` pruning so warm prompt caches and active read sets stay intact; `"emergency"` activates only as a safety valve at `>= pressureCriticalRatio` (`94%`), while `"never"` skips worker context pruning unconditionally.
- **Working-Set / Repeated-Read Hotspot Prioritization (`src/prune.ts`)**:
  - Extended `scorePruningRelevance()` with zero-LLM session `readPath` frequency awareness: files read multiple times (`>= 2`) in the same session receive a working-set boost (with extra preference for compact `<= 8k`-char core files), ensuring real-pressure pruning reclaims one-off large `grep`/`shell`/single-read outputs before repeatedly referenced contract/type files.
- **Verification:** **`616 / 616`** tests passing across 38 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 110-file syntax check, new `test/wp-cache-subagent-workingset.test.ts` TDD suite), plus live 296-message production session replay confirming warm-cache busts drop from `55 → 0` (worker default) / `55 → 3` (even if replayed as root) with core type files preserved across all 296 messages.

## 0.13.0 — 2026-11-29

- **Unified Semantic Diagnostics Manifest (`src/diagnostics.ts`, `src/families/util.ts`, `src/runners.ts`, `src/filters.ts`, `src/compress.ts`)**:
  - Consolidated diagnostic classification into a single fail-closed semantic manifest (`DiagnosticKind`, `DiagnosticManifest`, `classifyDiagnosticLine()`, `extractDiagnosticManifest()`, `manifestPreserved()`, `isSuccessRow()`) covering failures, warnings, security/permission denials (`SECURITY`, `DENIED`), error codes, file:line anchors, chained stack traces (`Caused by:`, `During handling of`, `The above exception`), summaries, and exit/timeout notices.
  - Enforced manifest and exit-code preservation centrally inside `preservesImportant()` so no family compressor, runner filter, or template folder can silently drop a security denial, failure, warning, or stack frame.
- **Terminal Normalizer, Conservative Template Folding & 6 New Command Families (24 → 30) (`src/compress.ts`, `src/families/*`, `src/filters.ts`)**:
  - Added and exported `normalizeTerminalText()` (strips CSI/OSC/DCS escape sequences, preserves CRLF line endings, collapses lone-CR progress redraw frames while retaining any diagnostic CR frame, and resolves bounded `\x08` backspace spinners) and wired it into `compressOutput()` ahead of binary-control gating.
  - Added and exported `foldTemplateRuns()` — linear-time conservative folding of repetitive structured rows after the first `:`/`=` delimiter, preserving first and last samples and never folding diagnostic or summary lines.
  - Added additive typed outcome metadata (`status`, `lossiness`, `beforeChars`, `afterChars`, `compressionStatusOf()`) on changed `CompressionResult` objects while keeping unchanged results minimal.
  - Added 6 deterministic command-family compressors (`src/families/{mypy,next,gh,find,ls,tree}.ts`), bringing total coverage to **30 command families**, and protected `gh api`, `gh pr|issue diff`, and `gh ... --json|--jq|--patch|--raw` in `PROTECTED_INPUT`.
- **Raw-Before-Compression Vault Persistence, Honest `completeness` & Recall Telemetry (`src/plugin.ts`, `src/memory-store.ts`, `src/memory.ts`, `src/stats.ts`)**:
  - Fixed `virtualizeOutputChars` to archive the pre-compression `primaryRaw` text (instead of post-compression `primaryFinal`) and skip `trim_expand` / `trim_history_search` to prevent recursive virtualization.
  - Added additive SQLite migration `ALTER TABLE vault ADD COLUMN completeness TEXT NOT NULL DEFAULT 'redacted-original'`, secret-redacted `target` metadata before SQLite persistence, and surfaced honest `completeness` (`raw-observed` | `redacted-original` | `compressed` | `partial-retention`) in `VaultLookupResult`, `trim_expand` output schema, and formatted headers.
  - Added vault recall hit/miss accounting (`stats.recordVaultRecall()`) surfaced additively in stats snapshots and `/trim` reports only when `recalls > 0`.
- **Opt-In Read-Only Native Shell Lifecycle Observer & Quiet TUI Surface (`src/shell-observer.ts`, `src/config.ts`, `src/plugin.ts`, `src/tui-model.ts`)**:
  - Added a zero-dependency, timer-free `createShellObserver()` + `sanitizeCommandLabel()` gated behind opt-in `shellObserver: false` (default OFF so default hook registrations remain unchanged). Tracks active native shell calls keyed by `location + sessionID + messageID + callID` with monotonic idempotent terminal settlement, bounded LRU/stale tracking, duplicate-running counts, and secret-free command labels.
  - Extended `src/tui-model.ts` to stay 100% silent when `active === 0` and render a single sanitized `Shell` detail row + `/trim` report summary only when live shell executions are active.
- **Critical-Band Warm-Cache Churn Fix, Expanded Verification Runners & OpenCode `v2.4.3` Alignment (`src/prune.ts`, `src/memory.ts`, `package.json`)**:
  - Fixed live-observed critical-band (`94%–99.9%`) warm-cache micro-drop churn in `pruneContext()`: verified warm caches now require `newSaved >= cacheMinSavingsChars` (`6000` chars) before busting in the critical band, while `emergency` (`>= 100%`) bypasses immediately to avoid stalling near the ceiling.
  - Added `mypy`, `pyright`, `basedpyright`, and `oxlint` to `VERIFY_RUNNER_DIRECT` for resolved-error pruning.
  - Excluded OpenCode `v2.4.2+` unattended automation runs (`ses_aut_*`) from interactive `<recent_work>` injection (`src/memory.ts`).
  - Upgraded devDependency `@opencode/plugin` to `^2.4.3` and verified against OpenCode **`v2.4.3`**.
- **Verification:** **`612 / 612`** tests passing across 37 suites (`npm run check` — strict `tsc --noEmit` against `@opencode/plugin@2.4.3`, `dist/` build, 110-file syntax check, 4 new regression suites `test/wp-diagnostics-manifest.test.ts`, `test/wp-output-engine.test.ts`, `test/wp-vault-and-shell-observer.test.ts`, `test/wp-context-tui-security.test.ts`, zero circular imports, `npm run bench`, and read-only 8-session live V2 replay verification).

## 0.12.6 — 2026-11-27

- **Strict `trim_expand` Vault Ref Contract & Self-Correcting Error Diagnostics (`src/memory.ts`, `src/memory-store.ts`, `src/prune.ts`)**:
  - **Root Cause:** `trim_expand` declared `id` without a JSON Schema `pattern`, included `"bash"` in its description examples, and `getVault()` returned the same `"expired or was cleared. Rerun the source tool"` message for any non-matching string — allowing models to pass external background task/job/process IDs or file paths to `trim_expand` and misinterpret the failure as cache expiration.
  - **Schema & Tool Guidance (`src/memory.ts`):** Added `pattern: "^trm_[0-9a-f]{32}$"` to `trim_expand.input.properties.id`, tied the tool and `id` descriptions strictly to `trm_<32 hex>` refs emitted by `[opencode-trim: ...]` notices or `trim_expand({})` discovery, explicitly forbade external background task/job/process IDs and live source files, and declared `reason: { type: "string" }` on `trim_expand.output.properties` to satisfy OpenCode V2 `ValueSchema` output validation.
  - **Format vs Expiry Distinction (`src/memory-store.ts`):** Exported `VAULT_REF_PATTERN`, added `reason?: "invalid_ref_format" | "missing_or_expired"` to `VaultLookupResult`, and fail-closed on non-`trm_` IDs before querying SQLite — returning `reason: "invalid_ref_format"` with actionable guidance to use the external tool's own status/read tool or call `trim_expand` without `id` (`grep`/`target`/list mode), reserving `"expired or was cleared"` (`reason: "missing_or_expired"`) strictly for absent valid-prefix vault refs.
  - **Compact Call-Syntax Stub (`src/prune.ts`):** Updated `recoverableNotice()` from `; use trim_expand.]` to `; trim_expand({id}).]` while keeping the `< 250`-char compactness budget and all security/redaction contract clauses intact.
- **Verification:** **`594 / 594`** tests passing across 33 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 96-file syntax check, new `test/vault-ref-contract.test.ts` TDD regression suite).

## 0.12.5 — 2026-11-26

- **Accurate Compaction-Before Telemetry (`src/memory.ts`)**:
  - **Root Cause:** On `session.compaction.started`, `contextTokens()` estimated the unpruned persisted DB transcript returned by `ctx.session.context()` via `bytes / 3`, recording inflated `history.context_before_tokens` values (e.g. `500k–731k` instead of the real `~250k` provider context).
  - **Fix:** Added `nativeTokensFromContext()` in `src/memory.ts` so `context_before_tokens` prefers the real provider `input + cache.read` token count from the last assistant message after the last completed compaction (falling back to `estimateRequest` only when no assistant token bag is present), while post-compaction `context_after_tokens` continues to measure the actual post-compaction outgoing wire request (never misreading stale pre-compaction tokens on kept messages).
- **Verification:** **`589 / 589`** tests passing across 32 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 96-file syntax check, new `BUG-08` regression test in `test/production-audit-fixes.test.ts`).

## 0.12.4 — 2026-11-26

- **Critical Fix: Restrict `autoCompact` Strictly to Main/Root Sessions (`src/plugin.ts`, `src/memory.ts`)**:
  - **Root Cause:** Stage-2 `autoCompact` (`ctx.session.compact({ sessionID, delivery: "queue" })`) did not verify whether `sessionID` belonged to a child/worker/subagent session (`parentID` / `parentId` / `parent_id`), allowing compaction to be queued on spawned worker sessions when they crossed the token cap.
  - **Fix:** Added a bounded per-session `isChildSession(sid, event)` guard in `src/plugin.ts` (checking direct event `parentID`/`parentId`/`parent_id`, `event.data`, `event.session`, and cached `ctx.session.get({ sessionID })` lookups, failing closed whenever `ctx.session.get` errors or returns a non-object) so `autoCompact` runs **only** on confirmed root/main sessions and never leaks into worker/subagent sessions. Aligned `src/memory.ts` `<recent_work>` child detection to check the same parent-ID envelope fields.
- **Verification:** **`588 / 588`** tests passing across 32 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 96-file syntax check, new `BUG-07` worker/root `autoCompact` regression test in `test/production-audit-fixes.test.ts`).

## 0.12.3 — 2026-11-25

- **Critical Fix: Media-Aware Base64 Token & Breakdown Estimation (`src/pressure.ts`, `src/tui-model.ts`, `src/memory.ts`, `src/plugin.ts`)**:
  - **Root Cause:** `estimateRequest()` serialized entire content parts via `JSON.stringify` (`limitedStringify(part)`), counting base64 image/file attachments (`data:image/*;base64,...` inside `tool-result` `file` parts) as `bytes / 3` text tokens and `toolChars`, while only checking top-level `part.type` for `mediaPresent`. Reading 2 screenshots (`~491 KB` base64) injected `+163k` fake trailing tokens on top of real provider tokens (`172k + 164k = 336k >= 250k`), triggering premature `autoCompact` at ~`160k–172k` real tokens and inflating TUI `tools` composition share above `80%–95%`.
  - **Fix:** Added bounded media-aware `measurePart()` in `src/pressure.ts` that detects top-level and nested `file`/`image`/`media` items and `data:*;base64,` URIs, sets `mediaPresent = true`, charges a realistic bounded flat media token estimate (`1200` tokens/attachment), and excludes raw base64 bytes from `estimatedChars` and `toolChars`. Applied matching base64/media exclusions to `messageBreakdown()` (`src/tui-model.ts`) and `textChars()` (`src/memory.ts`), and guarded `autoCompact` against unverified non-native estimates when `mediaPresent === true`.
- **Critical Fix: Eliminate LLM Few-Shot Subagent Prompt Poisoning (`src/prune.ts`, `src/config.ts`)**:
  - **Root Cause:** `collectOldToolInputCandidates()` did not check `PROTECTED_NAME`, `PROTECTED_NAME` omitted `subagent`/`agent`/`spawn`, and `pruneOldToolInputs` defaulted to `true` — rewriting past delegation tool-call `prompt` arguments into `[opencode-trim: aged tool input omitted] (~N tokens; head: "...")`, which caused models to imitate the stub placeholder when issuing new subagent calls.
  - **Fix:** Added `subagent`, `agent`, and `spawn` to `PROTECTED_NAME`, enforced `PROTECTED_NAME` in `collectOldToolInputCandidates()` and `supersedeWrites`, added `prompt`/`message`/`messages`/`instruction`/`instructions`/`description`/`query`/`summary`/`evidence`/`text`/`system` to `OLD_INPUT_SKIP`, and changed `DEFAULTS.pruneOldToolInputs` to `false` (opt-in only for non-protected data payloads).
- **Pressure Pruning, Native Token Baseline & Diagnostics Hardening (`src/prune.ts`, `src/cache.ts`, `src/plugin.ts`, `src/pressure.ts`)**:
  - **Media Sessions with Real Provider Tokens:** Allowed `dueToPressure` pruning when `mediaPresent === true` once real provider `reportedTokens` are available (keeping unverified non-native media estimates conservative).
  - **Accurate Native `baselineChars` Across Aborts & Restarts:** Snapshotted `baselineChars` into each `nativeBySession` entry on `session.step.ended` (preventing desync when a turn aborts without `step.ended`), and tracked `hydratedDrops` / `replayedChars` so post-restart seeded provider tokens never double-subtract already-persisted drops.
  - **V2 `topTools` & Ephemeral Read-Only Coverage:** Fixed `topTools` diagnostics to extract `part.toolName` before falling back to `role`; added `READONLY_EPHEMERAL_SUFFIX` (`*_status`, `*_watch`, `*_logs`, `*_poll`, `*_check` — archived to `tool_vault`, never mislabeled live-disk, with `PROTECTED_NAME`/`WRITE_NAME` still taking precedence) and read-only `git ls-files`/`ls-tree`/`rev-parse`/`describe`/`merge-base` to `SAFE_SHELL`.
- **Verification:** **`587 / 587`** tests passing across 32 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, syntax check, new `test/production-audit-fixes.test.ts` suite + 8-session live OpenCode V2 replay audit with 0 anomalies).

## 0.12.2 — 2026-11-25

- **Critical Fix: Eliminate Adaptive-Pruning Token Oscillation (`src/prune.ts`, `src/cache.ts`)**:
  - **Root Cause:** When adaptive pruning crossed `force` (`>= 85%`) or `critical` (`>= 94%`) and reclaimed `< 800`-char tool results, `< 800`-char reasoning blocks, aged read-only diffs, and preview lines, the resulting token drop pushed the next turn's provider ratio back below `85%`. On that turn, `effMinResultChars` / `effMinReasoningChars` / `allowAgedDiffs` / `effPreviewLines` reverted to normal-band thresholds, causing `candidates()` to skip already-committed `plannedDrops` IDs and resurrect ~40k tokens every alternate turn (`250k → 205k → 250k → 205k`).
  - **Monotonic High-Water `adaptiveTier` Latch (`src/cache.ts`, `src/prune.ts`):** `ContextCache` now latches each session's `adaptiveTier` (`0` normal → `1` force → `2` critical) monotonically until `resetSession()` (`session.compaction.ended` / `session.deleted` / `session.fork`), keeping adaptive thresholds and `effPreviewLines` byte-identical across turns without breaking warm-cache deferral.
  - **Pressure-Independent `plannedDrops` Replay (`src/prune.ts`):** `candidates()` now always collects any already-committed `plannedDrops` ID (for `< 800`-char tool results, `< 800`-char reasoning, aged read-only diffs, and resolved verification errors) and `protectedEntry` never lets `keepRecentToolResults` re-capture a previously committed drop, guaranteeing zero resurrection even after server restarts.
- **Verification:** **`578 / 578`** tests passing across 31 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 96-file syntax check, new multi-turn + post-restart zero-oscillation regression test in `test/deep-pruning.test.ts`).

## 0.12.1 — 2026-11-25

- **Full Debug & Hardening Pass (`src/prune.ts`, `src/cache.ts`, `src/plugin.ts`, `src/memory-store.ts`)**:
  - **OpenCode V2 Encrypted Reasoning Protection (`DBG-01`):** Added `'encrypted'` (`@opencode/ai` `ReasoningPart.encrypted`) to `REASONING_SIG_KEYS` and added `msgHasSignedReasoning(msg)` so encrypted/signed reasoning blocks and their owning assistant tool-call turns are never mutated or stripped.
  - **Stable Span Collapse Replay, Alternation & Rollback (`DBG-02`, `DBG-11`):** Keyed span collapses stably (`spanpair:<callId>:<callMsgId>:<resMsgId>`) so committed span collapses replay deterministically from `plannedDrops` across turns without resurrecting; wrapped mutations in atomic snapshot/rollback; preserved provider role alternation when removing empty assistant turns; transferred `getPrunedMsgChars` from spliced-out messages onto the anchor message for accurate `sumPrunedMsgChars` accounting.
  - **Unconditional `/trim flush` & RPC Input Bounds (`DBG-03`):** Propagated `forceFlush: boolean` through `CacheGate` into `pruneContext()` so explicit `/trim flush` sweeps eligible older outputs even below `pressureStartRatio` / `pruneAfterToolChars`, and enforced `sessionID.length <= 512` in the server `flush` RPC handler.
  - **Relevance Scoring, Write-Input & Diff Safety (`DBG-04`, `DBG-05`, `DBG-06`):** Fixed `scorePruningRelevance()` so `shell` commands and `grep` patterns are no longer shadowed by `pathOf()` returning `"."`; excluded all `WRITE_NAME` mutating tools and signed-reasoning assistant turns from `collectOldToolInputCandidates()`; kept normal `readOnlyCommand()` (`git diff --stat`) supersession keys intact instead of misclassifying them as `agedDiff`.
  - **Segment-Aware Verification Command Resolver (`DBG-07`, `DBG-13`):** Replaced regex matching with `splitSegments`/`shellWords`/`skipPrefixWords` + `mutatingArgs(w.slice(i))` so quoted `cd` chains, env-prefixed runners, `npx`/`bunx`/`go test` verification commands resolve accurately while env-prefixed mutating linters (e.g. `NODE_ENV=test eslint --fix`) are rejected.
  - **`webfetch` Virtualization & `prune_decisions` Retention Cleanup (`DBG-08`, `DBG-09`):** Enabled selective ingestion virtualization (`virtualizeOutputChars`) for huge unstructured `webfetch` outputs alongside `shell`, and added `dropsPruneStmt` retention pruning inside `store.prune()`.
- **Verification:** **`577 / 577`** tests passing across 31 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 96-file syntax check, 14 tests in `test/deep-pruning.test.ts`), zero circular imports across 47 source files, isolated packed tarball verified on Node 26, `npm run bench` passing.

## 0.12.0 — 2026-11-25

- **Superseded Write & Aged Oversized Tool-Call Input Pruning (`src/prune.ts`, `src/config.ts`)**:
  - **`supersedeWrites` (default `true`):** Prunes oversized `content`/`newString`/`oldString`/`patch` input payloads of earlier completed `write`/`edit`/`patch`/`apply_patch` calls once a later completed `read` or write touches the same canonical file path & scope, while preserving `filePath`, tool-call pairing, instruction files, and protected tails.
  - **`pruneOldToolInputs` (default `true`):** Compacts aged oversized (`>= 1000` chars) non-write, non-sensitive `tool-call` string arguments outside the protected tail into a concise stub (`PRUNED_OLD_INPUT`) carrying token count and a secret-redacted 80-char head preview while keeping short metadata fields (`role`, `id`, `filePath`, `command`, `url`, `pattern`) intact.
- **Span Collapse in `trim_reduce` & Explicit `/trim flush` (`src/prune.ts`, `src/plugin.ts`, `src/stats-rpc.ts`, `src/cache.ts`, `src/tui.tsx`, `src/tui-model.ts`)**:
  - Upgraded opt-in `trim_reduce` with `scope: "span"` (`startIndex`, `endIndex`, optional redacted `summary`) to atomically collapse completed read-only `tool-call` + `tool-result` pairs outside the protected tail into a single concise historical breadcrumb without breaking provider role alternation, `call_id` pairing, writes, errors, or signed reasoning.
  - Added `TRIM_STATS_RPC.methods.flush`, `ContextCache.requestFlush(sessionID)`, and `/trim flush` in the TUI slash command so users can bypass warm-cache deferral and force an immediate pruning sweep on the next turn.
- **Persistent `plannedDrops` Across Restarts (`src/memory-store.ts`, `src/memory.ts`, `src/cache.ts`, `src/plugin.ts`)**:
  - Added bounded `prune_decisions` table (`PRIMARY KEY (project, session_id, drop_id)`, capped at `MAX_PLANNED = 4000` per session, retention-pruned and cleared on `session.compaction.ended`, `session.deleted`, and `session.fork`) so committed pruning decisions survive server restarts and session reloads without resurrecting pruned history or busting prompt caches.
- **Compact Notices, Pressure-Adaptive Thresholds, Aged Diffs & Resolved Verification Errors (`src/prune.ts`, `src/config.ts`)**:
  - Trimmed `recoverableNotice`, `liveDiskNotice`, and `expiredNotice` phrasing while preserving every safety/redaction/untrusted-excerpt contract.
  - **`adaptivePruning` (default `true`):** Under `force` (`>= 85%`) and `critical` (`>= 94%`) pressure, adaptively lowers effective `pruneMinResultChars` (`250` / `160`), lowers historical reasoning min chars (`160`), and reduces `prunePreviewLines` (`1` at force, `0` at critical).
  - **`pruneAgedDiffs` (default `true`):** Under `force`/`critical` pressure, permits pure read-only `git diff`/`git show`/`git blame` outputs strictly older than `2 * protectRecentMessages` messages (excluding instruction/secret paths and mutating flags; `protectedShell()` unchanged) to be pruned and vaulted.
  - **`pruneResolvedErrors` (default `true`):** Reclaims older failed verification shell outputs (`npm/pnpm/bun test|lint|check|typecheck|build`, `node --test`, `cargo`, `pytest`, `vitest`, `jest`, `tsc`, `eslint`, `biome` — excluding timeouts/kills) once a strictly later identical command succeeds cleanly.
- **Zero-LLM Local Semantic Relevance Ranking (`src/prune.ts`, `src/plugin.ts`)**:
  - Added `extractActiveTerms()` and `scorePruningRelevance()` combining `SessionWorkingState` (`activeFiles`, open `openErrors`) and recent tail context to rank pruning candidates so cold, finished sub-tasks and untouched directories are pruned before active-task files (`< 5 ms`, zero external LLM).
- **Selective Ingestion Virtualization (`src/plugin.ts`, `src/config.ts`)**:
  - Added `virtualizeOutputChars` (default `32000`, `0` disables): when `memory.enabled` is active and a non-live-disk, non-protected, non-error, unstructured ephemeral output remains `>= virtualizeOutputChars` after normal compression in `tool.execute.after`, stores the secret-redacted snapshot directly in `vault` and returns a compact 4-line head/tail preview + `recoverableNotice` immediately.
- **Verification:** **`572 / 572`** tests passing across 31 suites (`npm run check` — strict `tsc --noEmit`, `dist/` build, 96-file syntax check, new `test/deep-pruning.test.ts` suite), zero circular imports, `npm run pack:dry` verified.

## 0.11.5 — 2026-11-25

- **Vault Ergonomics & Live-Disk Shell Exclusion (`src/memory-store.ts`, `src/prune.ts`)**:
  - **No Double Line Numbers in `trim_expand` (`src/memory-store.ts`):** `getVault()` detects pre-numbered outputs (`^\s*\d+:\s` / `^\s*\d+\|\s` across >= 70% of sampled non-empty lines) and preserves their original line numbers instead of prepending a second `1: 140: ...` prefix, while unnumbered command logs still receive 1-based line numbers.
  - **Live-Disk File-Reading Shell Exclusion (`src/prune.ts`):** Added `isLiveDiskOutput(name, input)` so pure filesystem/code-reading shell commands (`sed -n`, `cat`, `head`, `tail`, `nl`, `grep`, `rg`, `find`, `ls`, `tree`, `wc`, `stat`, `file`, `bat`, including `cd`/`pwd` chains) emit `liveDiskNotice` instead of being vaulted as stale snapshots, while ephemeral commands (`npm test`, `vitest`, `tsc`, `git log`, `echo`, `webfetch`, etc.) remain vaulted and recoverable.
- **Round-1 Static Audit Hardening — Waves 1–3 (`src/compress.ts`, `src/memory-store.ts`, `src/memory.ts`, `src/prune.ts`, `src/plugin.ts`, `src/pressure.ts`, `src/filters.ts`, `src/tui.tsx`, `src/bridge.ts`)**:
  - **ANSI Control-Char Misclassification (`TRM-037`):** Strip valid ANSI escape sequences before checking for binary control bytes so colored test/build outputs compress normally instead of short-circuiting as `"structured"`.
  - **Vault ReDoS, 128-bit IDs & Fail-Closed Persistence (`TRM-001`, `TRM-003`, `TRM-004`, `TRM-005`, `TRM-009`):** Reject exponential alternation/quantifier regex groups in `compileSafeGrepRegex`; upgrade vault ref IDs to 128-bit SHA-256 (`trm_<32 hex>`) with `INSERT OR IGNORE`; preserve original output untouched if a new drop fails to persist to the vault; qualify `recoverableNotice` honestly as a bounded, secret-redacted snapshot (with truncation disclosure past 1M chars); push `tool`/`target` filters to SQL with 20-row paged scans in `searchVault`.
  - **Memory ACL & `<recent_work>` Hardening (`TRM-006`, `TRM-007`):** Enforce `agentAllowlist`/`agentDenylist` and fail-closed location checks directly inside `trim_history_search` / `trim_expand` `execute()` handlers as well as `execute.before`; enforce agent ACL and fail-closed `ctx.session.get` child detection on `memory.recentWork` with explicit untrusted historical data framing.
  - **Diagnostic Overflow & ToolDedupeRing Ordering (`TRM-010`, `TRM-011`, `TRM-012`):** Fail closed when `diagnosticText` exceeds `MAX_SCAN_LINES` (`20,000`); guard `ToolDedupeRing` behind `isProtectedCommand`, `looksStructured`, and exit-notice checks, restrict array dedupe to primary part `0` with `keepsNotice`, and reset the ring on `pruneContext` drops.
- **Wave 2 — Pruning, Memory Store, Model Catalog, Filters & TUI Hardening (`src/prune.ts`, `src/memory-store.ts`, `src/pressure.ts`, `src/compress.ts`, `src/filters.ts`, `src/plugin.ts`, `src/tui.tsx`)**:
  - Added message-level signed reasoning protection (`TRM-016`), exact `state.metadata.output` mirror/rollback fidelity (`TRM-021`), nested `result.output.exitCode` failure detection (`TRM-057`), SQL-level `session_id` filtering (`TRM-022`), strict `getVault` line-range validation (`TRM-024`), Unicode-aware (`\p{L}\p{N}`) archive residue check (`TRM-027`), automatic `history_fts` backfill on missing FTS table (`TRM-030`), `AFTER UPDATE OF text` FTS trigger (`TRM-031`), `resetModelLookupAttempts` + full catalog refresh on `model.updated`/`provider.updated` (`TRM-034`), post-`renderSelection` `maxOutputLines` enforcement (`TRM-039`), leading-executable `programOf` parsing (`TRM-040`), sync-throw-isolated reverse disposal (`TRM-043`), `ToolDedupeRing.seq` eviction (`TRM-056`), and TUI single-flight coalescing, session/generation `/trim` guards, snapshot `sessionID` validation, catch-path `latestState` resets, and guarded cleanup (`TRM-050`, `TRM-051`, `TRM-053`, `TRM-059`, `TRM-068`).
- **Wave 3 — Shared Universal Plugin Mesh (`src/bridge.ts` + canonical skill `references/bridge.{ts,js}`)**:
  - Fail-closed provenance verification in `isTrustedMeshMessage` when a session ledger exists (`TRM-008`), identity-checked resolver/provider disposers (`TRM-044`), standby RPC host promotion on primary registration failure (`TRM-045`), `AbortController` timeout cancellation in `callMeshRpc` (`TRM-047`), directory-scoped `hasMeshCapability` legacy fallback (`TRM-049`), and release-on-evict for bounded remote interaction leases (`TRM-064`).
- **Round-2 Static Audit Hardening — Waves 1–3 (`src/redact.ts`, `src/memory-store.ts`, `src/prune.ts`, `src/memory.ts`, `src/plugin.ts`, `src/pressure.ts`, `src/git.ts`, `src/filters.ts`, `src/compress.ts`, `src/config.ts`, `src/tui.tsx`, `src/bridge.ts`)**:
  - **Wave 1 (P1 & Regressions):** Tokenizing ReDoS validator in `compileSafeGrepRegex` blocking adjacent overlapping quantifiers (`a+a+a+a+$`, `[a-z]+[a-z]+`, `a{1,2}a{1,2}`), excessive chained wildcards, and exponential optional chains (`TRIM-R2-011`); delete expired physical `vault` row for matching `(project, ref_id)` before `INSERT OR IGNORE` so expired refs can be cleanly refreshed without overwriting active rows (`TRIM-R2-022`); atomic call+result tail protection via `protectMi = Math.max(call.mi, resultMi)` (`TRIM-R2-001`); `INSTRUCTION_PATH` protection across all live-disk/read-only tools (`TRIM-R2-002`); post-transform, post-`assignResult` `ToolDedupeRing` (`lookup`/`record`) with failure/warning/stack/code guards (`TRIM-R2-004`, `TRIM-R2-005`); two-phase vault store → verify → commit preventing same-batch eviction dangling refs (`TRIM-R2-006`); shared dependency-free `src/redact.ts` applied to `buildPreviewNotice` (`TRIM-R2-008`); fail-closed `agentDenylist` when `agent` identity is absent (`TRIM-R2-009`).
  - **Wave 2 (Lifecycle, Pressure, SQLite, Compression & TUI):** Model-bound native baselines + system/tool-schema overhead growth delta in `estimateRequest` (`TRIM-R2-007`); full fail-closed return on `MAX_PARTS_TOTAL` overflow (`TRIM-R2-014`); paired `tool-call` + `execute.after` mesh protection (`TRIM-R2-018`, `TRIM-R2-033`); unified `skipPrefixWords` (`sudo -u`, `timeout 30`) and git patch flag parity (`--full-diff`, `--unified`, `--textconv`, `--ext-diff`, `-L`, `-U`) plus ANSI-stripped structured guards in `dedupToolOutput`/`compactListPaths` (`TRIM-R2-026`, `TRIM-R2-027`, `TRIM-R2-029`); `toolFiltering` gate on `edit` diagnostic pruning (`TRIM-R2-032`); generation-guarded `model.updated`/`provider.updated` catalog refreshes and abort-first/clear-last `dispose()` with `disposed` guards (`TRIM-R2-038`, `TRIM-R2-039`); transactional `initSchema` repair, full `openMemoryStore` close-on-throw, `awaitingAfter` auxiliary-kind skip (`compaction`/`title`/`generate`), post-redaction `MAX_TEXT_CHARS` clamp, and exact SQL `COUNT(*)` in `listVault` (`TRIM-R2-042`, `TRIM-R2-043`, `TRIM-R2-051`, `TRIM-R2-052`, `TRIM-R2-053`); bounded `withTimeout` on TUI `fetchNow()` RPC/host calls (`TRIM-R2-057`); `input >= 0` + `cache.read > 0` parity with TUI (`TRIM-R2-070`); Proxy/descriptor-safe `smallJson` (`TRIM-R2-072`); frozen `DEFAULTS.pruneEligibleTools`/`filterRules` (`TRIM-R2-077`); completed missing frozen-assign & prune-invalidation regression assertions (`TRIM-R2-083`).
  - **Wave 3 (Shared Mesh Bridge):** Fail-closed `isTrustedMeshMessage` whenever an active session provenance ledger exists even without a presented token (`TRIM-R2-013`), `expectedKind` checking on legacy no-ledger fallback (`TRIM-R2-065`), and `MAX_LEASE_TTL_MS` (10 min) clamping in `acquireSessionLease` (`TRIM-R2-066`), synced to canonical mesh skill `references/bridge.{ts,js}`.
- **Verification:** **`563 / 563`** tests passing across 30 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `96 / 96` files syntax-checked, zero circular imports across 47 source files, `npm run pack:dry` and `npm run bench` passing.

## 0.11.4 — 2026-11-24

- **OpenCode V2.4.1 Deep Audit & Hardening (`src/tui.tsx`, `src/plugin.ts`, `src/stats.ts`, `src/memory.ts`, `src/bridge.ts`)**:
  - **TUI Session Isolation & `v2.4.x` Events (`src/tui.tsx`):** Reset `latestState` on session switch and `activeSessionID` on cleanup so `/trim` never mixes prior-session data; added `session.execution.{succeeded,failed,interrupted}` to `REFRESH_EVENTS` for immediate post-turn sidebar updates; aligned native model limit resolution to `limit.input ?? limit.context` matching `src/pressure.ts`.
  - **Server Dynamic Catalog & Session Cleanup (`src/plugin.ts`, `src/stats.ts`):** Subscribed to `model.updated` and `provider.updated` on the server event stream to refresh `modelLimits` and clear `modelLookups` dynamically under `v2.4.0+` non-blocking startup; added `stats.forgetSession(sid)` invoked on `session.deleted` to evict deleted sessions and cancel pending RPC emits.
  - **Multi-Location Gate & Vault Schema Hygiene (`src/memory.ts`, `src/bridge.ts`):** Added fail-closed `locationState` filtering to the `execute.before` gate, updated `trim_expand` `tool` filter examples to ephemeral tools (`"shell"`, `"webfetch"`), and synced `src/bridge.ts` with canonical `BRIDGE_REVISION: 2.3.1` (`bindingOwner`).
- **Verification**: **`544 / 544`** tests passing across 29 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked.

## 0.11.3 — 2026-11-24

- **Critical Fix: OpenCode V2 `SystemPart` Schema Compliance for `memory.recentWork` (`src/memory.ts`)**:
  - Fixed `memory.recentWork` pushing a raw string into `event.system` instead of a V2 `SystemPart` object (`{ type: "text", text }`), which crashed V2 provider request compilers evaluating `b.text.length`.
  - Added one-time `ctx.session.get({ sessionID })` `parentID` lookup (cached per session) so child/subagent sessions are reliably detected and excluded from `<recent_work>` injection even when `SessionContext` omits `event.parentID`.
- **Verification**: **`543 / 543`** tests passing across 29 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked.

## 0.11.2 — 2026-11-24

- **Prevent Stale Source-Code Reads via `trim_expand` (`src/prune.ts`, `src/memory.ts`, `src/memory-store.ts`)**:
  - Excluded live filesystem/code inspection tools (`read`, `grep`, `glob`, `ls`, `list`, `search`, `find`, and generic read-only `*_read|zoom|outline|search|grep|glob|...` suffixes via `isLiveDiskTool()`) from `vault` storage and `trim_expand` references.
  - Replaced pruned live-disk outputs with `liveDiskNotice()`, directing the model to re-read or re-run live file/code tools on disk instead of reading potentially stale point-in-time vault snapshots.
  - Kept `vault` + `trim_expand` focused strictly on ephemeral/expensive command and web outputs (`shell`, `bash`, `webfetch`) and updated `trim_expand`'s tool description and output header to warn against using historical snapshots for live source files.
- **Verification**: **`543 / 543`** tests passing across 29 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked.

## 0.11.1 — 2026-11-24

- **Performance-Tuned Out-of-the-Box Defaults (`src/config.ts`, `README.md`)**:
  - Updated out-of-the-box engine defaults to the speed/TTFT & prompt-cache sweet spot: `contextWindowCap: 250000` (`"250k"`), `protectRecentMessages: 10`, `keepRecentToolResults: 8`, `pruneAfterToolChars: 75000`, `dedupeWindow: 8`, `prunePreviewLines: 2`, and `memory.retentionDays: 60` (keeping `cacheTtlMs: 300000`, `cacheMinSavingsChars: 6000`, `autoCompact: true`, and opt-in silent-by-default `tui.enabled`, `memory.enabled`, `memory.recentWork`, `compactionInputPruning`, and `reduceTool` intact).
- **Verification**: **`542 / 542`** tests passing across 29 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked.

## 0.11.0 — 2026-11-24

- **Cold-Cache Opportunity Window & Economic Break-Even Gate (`src/cache.ts`, `src/prune.ts`, `src/config.ts`, `src/plugin.ts`)**:
  - Added `cacheTtlMs` (`300_000` ms default) and `cacheMinSavingsChars` (`6000` default) options, plus `ContextCache.observeCacheRead()` fed by `session.step.ended` provider `cache.read` counts.
  - Opens zero-penalty pruning admission whenever the prompt cache is already cold (idle `>= cacheTtlMs` or observed `cache.read === 0`); defers unprofitable small net-new cache busts on verified warm caches via `evaluateCacheBreakEven()` (with automatic `startBandAdmitted`/`sizeMark` rollback on deferral, while always replaying committed `plannedDrops` and honoring critical pressure).
- **Write-Invalidated Stale-Read Pruning (`src/prune.ts`, `src/plugin.ts`)**:
  - Tracks completed, non-failed file writes/edits/patches (`edit`, `write`, `apply_patch`, `patch`, and generic write suffixes) and marks earlier `read` outputs of the exact canonical file path as superseded (archived to `vault` when memory is enabled; failed edits, recent tails, and instruction/secret files remain untouched).
- **Post-Compaction Verification, Top-3 Tool Bloat & System/Schema Overhead Diagnostics (`src/pressure.ts`, `src/stats.ts`, `src/tui-model.ts`)**:
  - Measures `afterRatio` and `verification` (`effective` | `under-reduced` | `grew`) on the first post-compaction turn and displays `Compaction check:` in `/trim`.
  - Computes privacy-safe `diagnostics` (`toolSchemaChars`, `toolCount`, and top-3 sanitized `topTools`) in a single pass inside `estimateRequest()` and renders `Top tools:` and `Overhead alert:` lines in `/trim`.
- **Prompt-Cache-Safe Frozen `<recent_work>` & Expanded `trim_history_search` (`src/memory-store.ts`, `src/memory.ts`, `src/config.ts`)**:
  - Added `recent: true` (chronological listing without query) and `scope: "project" | "all"` to `trim_history_search`, and fixed default `openMemoryStore()` limit clamping so `limit: 1..20` is honored while explicit `maxResults` caps remain enforced.
  - Added opt-in `memory.recentWork` (default `false`): builds a sanitized, redacted `<recent_work>` block once per top-level session from `memory.db` and freezes it byte-identically for the session's lifetime (never injected into subagent, compaction, title, or generate requests).
- **Deterministic FNV-1a `stableMessageKey()` Fallback (`src/prune.ts`)**:
  - Added `stableMessageKey(msg)` for ID-less OpenCode V2 `Prompt.Message` objects without hashing mutable tool outputs, preserving `ContextCache` replay stability across turns and post-prune mutations.
- **Verification**: **`542 / 542`** tests passing across 29 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), zero circular imports, `94 / 94` files syntax-checked, and isolated packed tarball verified on Node 26.

## 0.10.2 — 2026-11-24

- **TUI Sidebar Main-Thread Performance Optimization (`src/tui.tsx`, `src/tui-model.ts`)**:
  - Replaced `JSON.stringify()` in host fallback `messageBreakdown()` with an allocation-free, cycle-safe (`WeakSet`), depth-capped (`<= 4`), and node-budgeted (`4096`) string-length walker that preserves valid `text`/`output`/`content`/`value` payloads even on cyclic objects and stays under ~`2.5 ms` on 600-message histories.
  - Short-circuited host `messageBreakdown(list)` completely whenever the server RPC snapshot already supplies `context.breakdown`.
  - Eliminated duplicate message-list scans in `fetchNow()` (`compactionHistory`, `compactionBreakdown`, `messageBreakdown` now run at most once) and added an O(1) `messageListKey(list)` fingerprint cache so unchanged message lists skip rescanning across debounced RPC `changed` bursts and polls.
  - Throttled idle `setNow()` ticks in the TUI watcher interval to `IDLE_TICK_MS = 30_000` (15x fewer idle Solid memo recomputations while preserving `2 s` live polling during active runs).
- **Verification**: **`536 / 536`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked against `@opencode/plugin@2.4.1`, `@opentui/core@0.9.9`, and `@opentui/solid@0.9.9`.

## 0.10.1 — 2026-11-24

- **TUI Sidebar Header & Bar Separation Polish (`src/tui.tsx`)**:
  - Added 1-row vertical breathing room (`marginTop={1}`) between the `[ trim ]` pill header and the centered 3-color composition bar.
  - Switched the `[ trim ]` pill badge fill to a distinct neutral accent (`theme.text.base` with `theme.background.base` label) so it never blends visually into the purple `sys` segment underneath.
- **Verification**: **`534 / 534`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors).

## 0.10.0 — 2026-11-24

- **Lossless List/Search Path-Prefix & Directory Compaction (`src/compress.ts`, `src/plugin.ts`)**:
  - Added `compactListPaths(text, directory, options)` (exported via `./core` and wired into `processToolEvent` for `grep`, `glob`, `find`, `ls`, `list`) to hoist repeated project root prefixes (`[root: ...]`) and group consecutive same-file grep matches and same-directory path listings without dropping any matches or touching structured payloads.
- **Vault-Wide Grep Search in `trim_expand` (`src/memory-store.ts`, `src/memory.ts`)**:
  - Added `store.searchVault()` so calling `trim_expand` without `id` and with `grep` searches across all non-expired project `vault` entries (`tool`, `target`, `regex`, `caseSensitive`, `limit`, `maxChars`, ReDoS-guarded, query-time `retentionDays` enforced) and returns matching `ref_id` + line excerpts.
- **Opt-In, Tagless, Cache-Safe `trim_reduce` Tool (`src/config.ts`, `src/prune.ts`, `src/plugin.ts`)**:
  - Added `reduceTool` option (`DEFAULTS.reduceTool = false`). When enabled alongside `pruning`, registers `trim_reduce` (`codemode: false`) to queue `scope: "older_tools" | "target"` reductions without message tagging (`applyNow: false` defers to cache-safe boundaries; `applyNow: true` applies on next turn), always protecting recent tails, errors, writes, and protected/instruction files while archiving dropped items to `vault`.
- **OpenCode V2 Lifecycle Completeness (`session.deleted` & `session.hook('fork')`) (`src/plugin.ts`)**:
  - Added `'session.deleted'` to the event subscription `types` list so deleted sessions invoke `forgetMeshSession(sid)` and `resetSessionState(sid)`.
  - Registered `session.hook('fork')` (V2.3.0+) to keep forked child sessions free of stale cooldowns or pre-fork token baselines while enforcing `foreignEvent` isolation.
- **Native Pill-Header TUI Sidebar Polish & `/trim` Slash Command (`src/tui.tsx`, `src/tui-model.ts`)**:
  - Polished the borderless 3-mode sidebar with a native `[ trim ]` pill badge header + inline health status, centered 100%-filled 3-color composition bar (`34` cells in Normal/Detail, flex-centered in Minimal), and clean indented two-column `StatRow` rows matching OpenCode V2 sidebar conventions.
  - Added pure `context.keymap.layer` `/trim` (alias `/trim-gain`) slash command displaying `buildGainReport()` savings & composition summary in `ui.dialog.alert` (with toast fallback) plus `/trim minimal | normal | detail | toggle` mode switching.
- **Verification**: **`534 / 534`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked against `@opencode/plugin@2.4.1`, `@opentui/core@0.9.9`, and `@opentui/solid@0.9.9`.

## 0.9.4 — 2026-11-24

- **Separated 100%-Filled Composition Bar & Dynamic Config-Driven TUI Sidebar (`src/tui-model.ts`, `src/tui.tsx`, `src/stats.ts`)**:
  - Decoupled the 3-color composition bar (`sys` purple, `chat` cyan, `tools` green — always 100% filled with aligned `sys X%` / `chat Y%` / `tools Z%` percentages underneath summing strictly to `100%`) from context capacity and health status.
  - Displayed context fill and `● healthy` / `● caution` / `● critical` on a dedicated line dynamically matching each user's active configuration (active `maxTokens` / `pruneAt` cap when smaller than the model window, or full model window otherwise, using configured `pressureStartRatio` / `pressureForceRatio`).
  - Made detail lines (`context`, `session`, `saved` + optional `cache`, and optional `memory`) strictly config-driven across all 3 click-cycled modes (**Normal**, **Detail**, **Minimal**).
- **Non-Blocking Startup Model Catalog Prewarm (`src/plugin.ts`)**:
  - Moved `discoverModelLimits(ctx)` during `setupTrim()` to a non-blocking background prewarm with `disposed` guard so plugin boot never stalls waiting on `ctx.model.list()` (while `ensureModelLimit()` remains lazy on first request).
- **Verification**: **`528 / 528`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked against `@opencode/plugin@2.4.1`, `@opentui/core@0.9.9`, and `@opentui/solid@0.9.9`.

## 0.9.3 — 2026-11-24

- **Authoritative Real Provider Token Math (`session.step.ended`) (`src/plugin.ts`, `src/pressure.ts`)**:
  - Subscribed the single event pump to `session.step.ended` to record real provider token usage (`input + cache.read`, matching the OpenCode screen 1:1) per `assistantMessageID`, with a one-time `ctx.session.context({ sessionID })` seed if no `step.ended` has arrived yet.
  - Updated `estimateRequest()` to treat real provider token counts as authoritative for `effectiveTokens` and subtract only newly pruned characters (`prunedCharsSoFar - baselineChars`), preventing premature pruning/compaction caused by conservative byte/3 overestimation (e.g. `295.9k` real tokens vs. `350k` cap).
  - Cleared `nativeBySession` and `appliedChars` on `session.compaction.ended` and `onCompactionEnded` to prevent stale pre-compaction baselines after compaction completes.
- **3-Mode Segmented-Bar TUI Sidebar & DB Hydration (`src/tui.tsx`, `src/tui-model.ts`, `src/stats.ts`, `src/memory-store.ts`, `src/prune.ts`, `src/memory.ts`)**:
  - Redesigned the borderless OpenTUI sidebar into 3 click-cycled modes (**Open / Default**, **Expanded / Detail**, and **Collapsed / Minimal**) with a color-coded `sys` / `chat` / `tools` segmented bar and `healthy` / `caution` / `critical` status indicator that respects both model limits and active `maxTokens` caps.
  - Added single-pass `breakdown: { systemChars, chatChars, toolChars }` in `estimateRequest()` (with host `messageBreakdown()` fallback), persistent session age from host `SessionInfo.time.created`, and read-only `store.sidebarStats(project, sessionID)` aggregating real session compactions (`reason IS NULL OR reason IN ('auto', 'manual')`) and session/project `vault` savings across restarts.
  - Populated `vault.session_id` when archiving pruned tool outputs via `vault.store(refId, entry, event?.sessionID)`.
- **OpenCode `v2.4.1` Verification**:
  - Verified against `@opencode/plugin@2.4.1`, `@opentui/core@0.9.9`, `@opentui/solid@0.9.9`, and `opencode v2.4.1`.
  - **Verification**: **`527 / 527`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked.

## 0.9.2 — 2026-11-23

- **OpenCode `v2.4.0` Non-Blocking Startup & Hot-Reload Recovery (`src/tui.tsx`, `src/pressure.ts`)**:
  - Subscribed `src/tui.tsx` to `plugin.updated`, `model.updated`, and `provider.updated` events so the TUI sidebar resets `hiddenStopped`, `hiddenRetries`, and `modelsSynced` and re-probes RPC/models automatically when background plugin loading or floating `@latest` hot-reload completes on `v2.4.0`.
  - Updated `ensureModelLimit()` in `src/pressure.ts` to allow up to 3 lookup retries per `providerID/id` without burning attempts on empty catalogs returned during `v2.4.0` non-blocking startup.
- **Code Mode (`event.codemode`) Protection in `ToolDedupeRing` (`src/plugin.ts`)**:
  - Skipped `ToolDedupeRing` placeholder substitution when `event.codemode === true` (added to `tool.hook("execute.after")` in `@opencode/plugin@2.4.0`), ensuring Code Mode `execute` scripts always receive actual tool output rather than a dedupe reference stub.
- **Verification**: **`519 / 519`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked against `@opencode/plugin@2.4.0` and `@opentui/*@0.9.7`.

## 0.9.1 — 2026-11-23

- **Multi-Location Hook Isolation Across `tool.execute.after`, `session.context` & `session.compaction` (`src/plugin.ts`)**:
  - Short-circuited `tool.execute.after` and `runPruning` (`session.context` and `session.compaction`) on `foreignEvent(event)` (inspecting `e`, `e.data`, `e.properties`, `e.context`, and `e.session` locations) before any tool compression, context pruning, vault write, cache admission, session pressure tracking, auto-compaction trigger, or stats recording.
- **`autoCompact` Shrinkage Reset & Unconditional 3-Turn Cooldown (`src/plugin.ts`, `src/memory.ts`)**:
  - Automatically clears `inFlight` and updates `lastMsgCount` when a subsequent `session.context` turn observes transcript shrinkage (`msgCount < prev.lastMsgCount`) or pressure drop (`postPressure.ratio < 1.0`) even when `tui.enabled` and `memory.enabled` are both `false`.
  - Added `onCompactionFailed` hook in `setupMemory` to clear `inFlight` on `session.compaction.failed`, and enforced an unconditional 3-turn cooldown (`prev.turnsSince >= 3`) before any repeat auto-compaction trigger.
- **Vault Query-Time Retention, Strict `50,000` `maxChars` Cap & Bounded Redacted Vault Documentation (`src/memory-store.ts`, `src/memory.ts`, `README.md`, `AUDIT.md`)**:
  - Enforced `created_at >= now - retentionMs` at query time in `hasVault()`, `getVault()`, and `listVault()` so expired vault rows older than `retentionDays` are never reported as available or returned before a physical prune pass.
  - Aligned `getVault()` `maxChars` clamping (`200..50,000`, default `12,000`) and `trim_expand` `execute()` input validation (`startLine`, `endLine`, `grep`, `maxChars`) with the declared tool schema, and documented the bounded, secret-redacted (non-lossless) vault recovery semantics.
- **Verification**: **`516 / 516`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked, and real OpenCode V2 host acceptance verified with `compaction.auto: false` + `autoCompact: true`.

## 0.9.0 — 2026-11-23

- **2-Stage Automatic Compaction Guarantee (`autoCompact`) with Loop Protection (`src/config.ts`, `src/plugin.ts`)**:
  - Added `autoCompact` option (`DEFAULTS.autoCompact = true`). On every primary `session.hook("context")` turn, `opencode-trim` first prunes eligible historical tool outputs and reasoning blocks; if the **post-prune** context still meets or exceeds `usableTokens` (`maxTokens`, default `350k`) and has history beyond `protectRecentMessages`, `opencode-trim` automatically calls `ctx.session.compact({ sessionID, delivery: "queue" })`.
  - Added 3-layer `autoCompactState` loop protection per session (`inFlight` lock with 120s timeout cleared on `session.compaction.ended`/`failed`, 3-turn cooldown, and auxiliary request exclusion for `compaction`, `title`, and `generate`).
- **Post-Prune `reportedTokens` Calibration (`src/pressure.ts`, `src/prune.ts`)**:
  - Recorded per-message pruned character deltas (`recordPrunedMsgChars` / `getPrunedMsgChars` via `WeakMap`) during `pruneContext` (with atomic rollback on error) and subtracted their token equivalent (`Math.floor(prunedCharsSoFar / 3)`) from historical assistant `reportedTokens` in `estimateRequest()`. Prevents stale pre-prune provider token counts from inflating post-prune pressure ratios or triggering unnecessary compaction after pruning has already reduced the context below `maxTokens`.
- **`ContextCache` Start-Band (`65%`) Admission Unlock (`src/cache.ts`)**:
  - Tracked `startBandAdmitted` on `CacheSessionEntry` so sessions growing from below `pressureStartRatio` (`< 65%`) into the start band (`>= 65%`) immediately admit a pruning pass once upon crossing the threshold, while keeping the prompt cache stable on subsequent turns within the band.
- **Cryptographically Signed Reasoning/Thinking Protection & Historical Structured Output Pruning (`src/prune.ts`)**:
  - Added `hasReasoningSignature()` to protect signed `reasoning` / `thinking` parts (`signature`, `thought_signature`, `thoughtSignature`, `encrypted_content`, `redacted_thinking`, `rs_...` IDs, and `metadata` / `providerMetadata` / `providerOptions` signature fields) from in-place mutation, preventing provider HTTP 400 signature-mismatch errors while continuing to prune unsigned historical reasoning traces.
  - Scoped `structured(text)` in `src/prune.ts` to PEM blocks (`-----BEGIN `) and binary NUL streams (`\x00`), allowing historical JSON, XML, and HTML tool outputs outside the protected tail to be archived to the recoverable `tool_vault` and pruned (while `src/compress.ts` continues to protect fresh JSON/XML/HTML from line truncation).
- **Verification**: **`513 / 513`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked.

## 0.8.1 — 2026-11-23

- **Plugin-Agnostic Read-Only Tool & CLI Subcommand Matching (`src/prune.ts`, `src/config.ts`)**:
  - Replaced hardcoded third-party tool/CLI names with generic, plugin-agnostic read-only suffix matching (`<prefix>_search|read|grep|glob|list|find|zoom|outline|inspect|view|lookup|symbols|references|definition|callers|callees|imports|tree|stat`) in `eligibleTool()` and generic read-only CLI subcommand matching (`validate`, `status`, `list`, `show`, `view`, `info`, `doctor`, `--version`, `--help`) in `SAFE_SHELL`.
  - Kept `DEFAULTS.pruneEligibleTools` strictly limited to standard core tool names (`["shell", "bash", "read", "grep", "glob", "ls", "list", "search", "find", "webfetch"]`).

## 0.8.0 — 2026-11-23

- **Out-of-the-Box `350k` Default & Screen-Matched Simple Configuration (`src/config.ts`, `src/pressure.ts`, `README.md`)**:
  - Set `DEFAULTS.contextWindowCap = 350000` so 1M+ context models are automatically kept within a `350k` token budget out of the box with zero configuration.
  - Added human-friendly `maxTokens` (`"350k"`, `"350,000"`, `350000`) and `pruneAt` (`"350k"`, `"35%"`, `35`, `0.35`) options, plus string shorthand support on `contextWindowCap`.
  - When a model window is capped (e.g. `350k` on a `1M` model) and the uncapped hardware headroom (`650k`) already covers the output reserve, `usableTokens` now equals the exact `350,000` screen budget (`1:1` match with the OpenCode `Context` screen, without subtracting internal output reserves from the user's cap).
- **Combined V2 `type: "tool"` `state.content` + `state.metadata.output` & `msg.type: "assistant"` Pruning (`src/prune.ts`, `src/cache.ts`)**:
  - Added full pruning and `ContextCache.toolChars` support for combined V2 `type: "tool"` parts whose output resides in `state.content: [{ type: "text", text: "..." }]` and is mirrored in `state.metadata.output`.
  - Updated `candidates()` to recognize `msg.type === "assistant"` alongside `msg.role === "assistant"` when pruning historical `reasoning` / `thinking` traces.
- **Expanded Read-Only Shell & Generic Read-Only Tool Eligibility (`src/prune.ts`, `src/config.ts`)**:
  - Added safe read-only `node -e` / `bun -e` inline inspection scripts (rejecting any mutating FS/process/network APIs or protected files), `node ... --test`, `sqlite3 -readonly`, `seq`, `date`, `$?` exit-status checks, and generic read-only CLI subcommands (`validate`, `status`, `list`, `show`, `view`, `info`, `doctor`, `--version`, `--help`) to `readOnlyCommand()`.
  - Added `webfetch` to `DEFAULTS.pruneEligibleTools` and generic plugin-agnostic read-only tool suffix matching (`*_search`, `*_read`, `*_grep`, `*_glob`, `*_list`, `*_find`, `*_zoom`, `*_outline`, `*_inspect`, `*_view`, `*_lookup`, `*_symbols`, `*_references`, `*_definition`, `*_callers`, `*_callees`, `*_imports`, `*_tree`, `*_stat`) in `eligibleTool()`.
- **Verification**: **`508 / 508`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked, and verified against a real `681k`-token (`775`-message) OpenCode V2 session (`413` items / `1.58 MB` + `700 KB` duplicate metadata output reclaimed in one pass).

## 0.7.3 — 2026-11-23

- **`contextWindowCap` vs. Large `model.output` Reserve Fix & V2 `step-finish` Token Calibration (`src/pressure.ts`, `src/plugin.ts`)**:
  - Bounded `model.output` contribution to `reserve` at `Math.floor(context * 0.25)` so models with large output limits (e.g. `context: 1000000, output: 384000`) combined with `contextWindowCap` (e.g. `350000`) always compute valid `usableTokens` and pressure `ratio` instead of returning `undefined`.
  - Extended `extractMsgReportedTokens()` to read provider token counts from `msg.info.tokens`/`usage` and V2 `step-finish` parts (`input + output + reasoning + cache.read + cache.write`), and recorded the calibrated token count in `contextStats`.
- **Compound Read-Only Shell Pruning (`src/prune.ts`, `test/synthesis-upgrades.test.ts`)**:
  - Updated `readOnlyCommand()` to strip harmless descriptor merges (`2>&1`, `1>&2`, `>/dev/null`, `2>/dev/null`), split top-level `&&` / `|` / `;` segments via `splitSegments()`, and validate each segment independently against `SAFE_SHELL` and `!mutatingArgs()`.
  - Added `cd`, `cat`, `nl`, `sed` (rejecting `-i`/`--in-place`/`-f`/`--file` and `w` write commands), generic read-only CLI subcommands, and `git -C <dir> ...` to `SAFE_SHELL`, while continuing to block mutating compound commands, file redirects, and instruction/secret files (`protectedShell`).
- **Verification**: **`505 / 505`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked.

## 0.7.2 — 2026-11-23

- **Vault Ref Discovery Mode, Safe Regex/Case Grep & Bounded Expansion (`src/memory-store.ts`, `src/memory.ts`, `test/synthesis-upgrades.test.ts`)**:
  - Added `store.listVault()` and made `id` optional on `trim_expand`: omitting `id` enters discovery mode, returning recent cached vault refs (`id`, `tool`, `target`, `totalLines`, `date`) and `totalVaultRows` capacity with optional `tool`, `target`, and `limit` (`1..50`) filters.
  - Added ReDoS-guarded `regex` and `caseSensitive` options to `trim_expand` `grep` filtering and tightened default `maxChars` from `20,000` to `12,000` characters (configurable `200..50000`).
- **Compaction History Search Filters (`src/memory-store.ts`, `src/memory.ts`)**:
  - Extended `trim_history_search` and `store.search()` with optional `sessionID`, `days` (`1..3650` recency window), `limit` (`1..20`), and `fullSection` (`2,400`-char expanded excerpt) filters.
- **Verification**: **`503 / 503`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked.

## 0.7.1 — 2026-11-22

- **Node.js 26 `node_modules` Package Exports Fix (`package.json`, `test/tui-package.test.ts`)**:
  - Updated `package.json` `exports` (`.`, `./core`, `./prune`, `./pressure`, `./rpc`, `./tui`) to target compiled `./dist/*.js` entrypoints and `./dist/*.d.ts` type declarations instead of raw `.ts`/`.tsx` sources, resolving `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` when imported from `node_modules` under Node.js 26.
  - Enabled public package publishing by removing `"private": true` from `package.json`.
- **Live OpenCode V2 Host Acceptance & Verification**:
  - Verified against isolated **OpenCode V2 (`v2.3.2`)** host (`opencode plugin list`, `opencode serve`, live sessions, `trim_expand` / `trim_history_search`, `agentDenylist`, foreign-directory isolation, malformed config fail-safe, and Node `26.13.1` + Bun `1.4.5` package exports).
  - **`500 / 500`** tests passing (`npm run check`), `tsc --noEmit` clean, `94 / 94` files syntax-checked.

## 0.7.0 — 2026-11-22

- **Full Strict TypeScript Migration & `dist/` Build (`tsconfig.json`, `src/**/*.ts`, `scripts/emit-tui.ts`, `dist/`)**:
  - Migrated all source modules, command families, benchmarks, validation scripts, and all 28 test suites (`500 / 500` tests) to strict TypeScript (`"strict": true`, `tsc --noEmit`), emitting compiled ESM `.js` + `.d.ts` declarations and adaptive Solid Universal TUI bundles (`dist/tui-runtime.js`, `dist/tui-standalone.js`, `dist/tui.js`).
  - Synced canonical TypeScript Universal Mesh Bridge (`src/bridge.ts`, `BRIDGE_REVISION: 2.3.1`).
- **Smart Context Window Cap, Provider Token Calibration & Compaction Boundary Reset (`src/config.ts`, `src/pressure.ts`, `src/cache.ts`, `src/plugin.ts`)**:
  - Added `contextWindowCap` (`min(catalog, cap)`) to cap 1M+ model context windows without losing `contextWindow` as an unknown-model fallback.
  - Calibrated `estimateRequest()` ratio using provider-reported assistant token usage (`input + output + cache.read + cache.write`) plus trailing unmeasured turn tokens.
  - Added `ContextCache.resetSession(sessionID)` triggered on `session.compaction.ended` and `session.deleted`.
- **Structural Noise Cleaners, RAM LRU Memoization, Pressure-Adaptive Compression & `ToolDedupeRing` (`src/compress.ts`, `src/plugin.ts`)**:
  - Added `scrubBlobs` (data URI/base64/hex elision), `filterDebugLogs`, `collapseStackTraces`, `collapseTablePadding`, and `collapseRepetitionLoops` (single-char & multi-line block loops) to the shell compression pipeline.
  - Added bounded RAM LRU memoization (`128` entries / `512 KB`) to `compressOutput()`, reducing median per-family compression latency to **0.04–0.20 ms**.
  - Added pressure-adaptive `effectiveToolOptions()`, `compactReadEnvelope()` relative path shortening for `read`, `ToolDedupeRing` (`dedupeWindow`, invalidated on edits/compaction), `pruneEditDiagnostics()` (`pruneUnrelatedDiagnostics`) for `edit`/`write`/`apply_patch`, and zero-LLM `SessionWorkingState` tracking (`activeFiles` & `openErrors`).
- **Advanced Context Pruning & Bounded Secret-Redacted Vault (`src/prune.ts`, `src/memory-store.ts`, `src/memory.ts`)**:
  - Added `purgeErrorInputs` (blanks oversized inputs on old failed discrete and combined V2 `type: "tool"` calls while keeping error outputs intact), `pruneHistoricalReasoning` (omits old `reasoning`/`thinking` traces outside the protected tail), `prunePreviewLines` (`buildPreviewNotice` idempotent head/tail previews), and `scorePruningCandidate`.
  - Added secret-redacted `vault` table (`maxVaultRows: 500`, multilingual & nested `pwd`/`PIN` redaction) to `memory.db`, `recoverableNotice`/`expiredNotice` markers with prompt-injection boundary text, and `trim_expand` tool + structured Code Mode `output` JSON schemas on both `trim_expand` and `trim_history_search`.
- **Verification**: **`500 / 500`** tests passing across 28 suites (`npm run check`), `tsc --noEmit` clean (`0` errors), `94 / 94` files syntax-checked, `npm run bench` and `npm run pack:dry` (`147` files) passing.

## 0.6.0 — 2026-11-20

- **Universal OpenCode V2 Plugin Mesh Interoperability (`src/bridge.js` v2.3.0, `src/plugin.js`, `src/prune.js`, `src/cache.js`)**:
  - Added zero-dependency OpenCode V2 Universal Plugin Mesh bridge (`BRIDGE_REVISION: 2.3.0`, `Symbol.for("opencode.mesh.v2")`) enabling automatic N-way coordination with `opencode-guardian`, `opencode-smart-questions`, `opencode-hi`, and `opencode-lazy-skill-engine` in any $2^N$ combination while remaining 100% standalone (`Solo`).
  - **Call-ID FIFO Queue Synchronization (`src/prune.js`)**: Evaluated `isTrimMeshProtected(part, msg, event?.sessionID)` after `tool-call` insertion and `queue.shift()` consumption so a mesh-protected `tool-result` consumes its matching invocation and never shifts a reused `callId` onto a subsequent `write` or protected instruction `read`.
  - **Multi-Holder Metadata & Provenance Verification (`src/prune.js`, `src/cache.js`)**: Inspected all metadata holders (`part`, `part.result`, `part.state`, `part.payload`, `msg`, `msg.payload`, `msg.state` and their `.metadata` records) so `part.result.metadata` and `part.state.metadata` are never missed or shadowed by sibling keys; verified provenance tokens via `verifyMeshMetadata` when an active session ledger exists; excluded mesh-protected outputs from `ContextCache` `toolChars` budget calculations.
  - **Bidirectional Mesh Bounding & Lifecycle (`src/plugin.js`, `src/memory.js`)**: Checked `wasMeshBounded` across `event.result`, `event`, and `event.result.output`, reported `{ changed: false, savedChars: 0 }` to the stats observer on already-bounded outputs, and stamped `metadata["opencode-mesh"].boundedBy = "opencode-trim"` after compression. Added `realpathSync` symlink resolution (with `path.resolve` fallback) in `canonDir` and `forgetMeshSession(sessionID)` cleanup on `session.deleted`.
- **Package Exports & Documentation Overhaul (`package.json`, `README.md`, `CHANGELOG.md`, `AUDIT.md`)**:
  - Exposed `./rpc` (`./src/stats-rpc.js`) in `package.json` `exports` alongside `.`, `./tui`, `./core`, `./prune`, and `./pressure`.
  - Rebuilt `README.md` to match the OpenCode ecosystem documentation architecture (`opencode-guardian` and `opencode-smart-questions`), adding full Global, Project-Local, `.opencode/plugins/` Symlink/Wrapper, Local `file://`, and Remote TUI (`cli.json`) installation guides, Mermaid lifecycle architecture diagrams, and mesh coordination specifications.
- **Verification**: **473 / 473** unit, security, mesh interoperability, multi-location isolation, TUI, and regression tests passing (`npm run check`); `sync-bridge.mjs --status` verified `UP_TO_DATE` (`2.3.0`).

## 0.5.0 — 2026-11-17

- **Guardian-Grade TUI Sidebar Redesign (`src/tui.tsx`, `src/tui-model.js`)**:
  - Upgraded the optional TUI sidebar to match `opencode-guardian`: `▶` / `▼` disclosure header (`<b>Trim</b>` + `v0.5.0`), reusable two-column `StatRow` components with bold values (`<b>{row.value}</b>`), semantic theme colors (`status.{success,warning,error}.base` and `text.{feedback,accent,muted,base}`), and `buildCollapsedRows` (`Context`, `Savings`, optional `Memory`).
- **TUI Lifecycle, Polling & Isolation Hardening (`src/tui.tsx`, `src/plugin.js`, `src/memory.js`)**:
  - Probed `rpc.snapshot` before `messages.sync` / `models.sync`, capped hidden retries (`MAX_HIDDEN_RETRIES = 3`, stopping immediately on `rpc.unavailable`), enforced one-time `messages.sync` and `models.sync` per session mount, unified `watcher` + `poll` into a single `.unref()` interval, preserved `visible` across session switches to eliminate unmount/remount flicker, and applied fail-closed location filtering to both RPC events and `REFRESH_EVENTS`.
  - Guarded `stats` recording in `runPruning`, `statsOnlyContext`, and `execute.after` against foreign-location events; validated `ctx.location.directory` as an absolute path and canonicalized `project` keys in `setupMemory`; added `-journal` sidecar support to `memoryDbBytes`.
- **Content-Shape Pruning Parity (`src/prune.js`)**:
  - Added `{ type: "content", content: [{ type: "text", text: "..." }] }` support to `accessor()` and `messageTokensImpl()` so `result.content` arrays prune and count toward `tokenTail` identically to `result.value`.
- **Verification**: **467 / 467** automated tests passing; packed `.tgz` verified in Node `v26.13.1` and Bun `1.4.4`.

## 0.4.0 — 2026-11-16

- **Optional Compaction-Summary Memory Store (`src/memory.js`, `src/memory-store.js`, `src/memory-sections.js`)**:
  - Added optional, default-off Phase 1 & 1.1 memory module using Node 26 built-in `node:sqlite` with FTS5, composite `UNIQUE(project, event_id)` deduplication, automatic legacy schema migration, per-project retention pruning, fail-closed structured secret redaction (`[REDACTED]`), `0600` DB / `0700` created-dir permissions, section-aware `trim_history_search` (`codemode: false`), freshness-first ranking, and fail-closed multi-location event attribution.
- **Optional TUI Stats Sidebar & RPC Bridge (`src/stats.js`, `src/stats-rpc.js`, `src/tui.tsx`, `src/tui-model.js`, `src/tui-format.js`)**:
  - Added location-scoped `opencode-trim-stats` RPC contract, per-session operational counters, host-native context token reading (`input + cache.read`) with `~` estimate fallback, and read-only persisted compaction-history fallback across server restarts.
- **Verification**: **462 / 462** automated tests passing and live OpenCode `v2.3.0` host acceptance verified.

## 0.3.0 — 2026-11-15

- **24 Command-Family Compressors & Diagnostic Preservation (`src/compress.js`, `src/families/*`, `src/diagnostics.js`, `src/filters.js`, `src/git.js`, `src/runners.js`)**:
  - Implemented 24 deterministic command-family compressors (`git`, `npm`, `pnpm`, `bun`, `cargo`, `pytest`, `vitest`, `jest`, `tsc`, `eslint`, `biome`, `go`, `ruff`, `prettier`, `playwright`, `docker`, `kubectl`, `terraform`, `gradle`, `make`, `pip`, `uv`, `curl`, `wget`) with fail-closed quote/escape-aware Git patch protection, structured-data guards (JSON, JSONC, YAML, TOML, INI, CSV, TSV, XML, PEM), and failure/warning/stack/summary preservation.
- **Prompt-Cache-Aware Context Pruning & Supersession (`src/prune.js`, `src/cache.js`, `src/pressure.js`, `src/config.js`)**:
  - Implemented call-ID-paired outgoing context pruning, range-coverage `read` supersession, message-count and token-sized tail protection, instruction/secret file protection, and prompt-cache-aware decision replay targeting Node.js 26 Active LTS (`^26.0.0`).
