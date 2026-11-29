# Specification — `quotadeck` v0.3.4 (Smart Reload, Deeper Insights & Default-Open History)

> **Target Version**: `0.3.4` (Incremental Feature & UX Upgrade prior to `v0.4.0` Wave 2)
> **Baseline**: `0.3.3` (Published on Visual Studio Marketplace & Open VSX as `pornput-s.quotadeck`)
> **Alignment Source**: Decisions finalized via `/grill-me` on 2026-11-29

---

## 1. Objectives & Success Criteria

1. **Smarter, Urgency-Aware Reload (`Smart Reload`)**:
   - Escalate polling responsiveness automatically during quota urgency (usage drop, low remaining quota, fast pacing, or `< 2m` before reset) using a **Tiered Safe Cadence** (`min(base, 60s)` active/urgent; `30s` only near imminent reset `< 2m` or when baseline is already `30s`) to stay responsive without triggering upstream HTTP `429` rate limits.
   - Catch up immediately on VS Code window focus return after missed/idle intervals.
   - Display a **Zero-IPC live countdown** (`· Next 42s`) in `#updatedAt` while the Dashboard is open.
2. **Actionable Usage Insights & Real `7D` / `30D` History**:
   - Prevent repeated identical `1m` background polls from overflowing `HistoryStore` retention (`2000` lines / `readRecent(100)`) so `24H`, `7D`, and `30D` history ranges retain meaningful multi-day history.
   - Add a compact **History Insights Strip** inside the `Usage History` card (`Avg`, `Min`, `Burn Rate`, `Delta`) computed from the active timeframe (`24H / 7D / 30D`) and provider/window filters.
   - Surface **Dual-Window Pacing (`5h` + `Weekly`)** cleanly inside pool tooltips and history bar popovers without adding visual clutter to primary quota cards.
3. **Default-Open History & Clean Chevron Icon Toggle**:
   - Open the `Usage History` graph panel by default (`savedState.historyOpen !== false`) while still persisting manual user collapse/expand choices across sessions.
   - Replace the text button (`Open Graph` / `Hide Graph`) with a crisp **Chevron SVG icon button** (`#historyToggleBtn`) matching the minimalist stroke style (`stroke-width="1.6"`), rotated cleanly by state with proper accessibility attributes (`aria-expanded`, `aria-label`, `title`).

---

## 2. Scope Boundaries

### In Scope
- `src/pollingPolicy.ts`: Urgency tier detection, tiered safe delay calculation, `nextPollAtMs` & urgency reason metadata in `PollStatusInfo`.
- `src/extension.ts`: Focus catch-up logic, smart history recording deduplication gate (`appendIfChangedOrHeartbeat`), reading full history window (`readRecent(DEFAULT_MAX_HISTORY_LINES)`).
- `src/pacing.ts` + new pure helper `src/historyInsights.ts`: Dual-window pacing helper (`formatDualPacingTooltip`) and pure history analytics (`computeHistoryInsights`).
- `src/ui/dashboardPanel.ts`, `src/ui/webview/client.ts`, `src/ui/webview/styles.css`:
  - Zero-IPC countdown tick in `#updatedAt`.
  - Default-open `#historyBody` (`savedState.historyOpen !== false`) + Chevron SVG icon toggle on `#historyToggleBtn`.
  - Compact Insights KPI strip inside `Usage History` + chart delta comparison in `#chartPopover` + dual `5h`/`Weekly` pacing in pool tooltips.
- Regression unit tests covering all new logic and UI state transitions.

### Out of Scope
- Wave 2 providers (`GitHub Copilot`, `Gemini CLI`), 1-Click Endpoint Presets, Copy Summary / Store Screenshots (tracked separately in `specs/v0.4.0-growth/`).
- Breaking changes to `HistoryPoint` schema on disk (`history.ndjson` must remain backward-compatible with all existing `0.1.x–0.3.x` entries).

---

## 3. Functional Requirements

### FR-1: Tiered Safe Smart Reload (`pollingPolicy.ts` & `extension.ts`)
- **FR-1.1 Urgency Triggers & Cadence Tiers**:
  - **Normal Auto**: `baseSeconds` (`30s`–`3600s` configured by user).
  - **Active Drop Burst**: When `hasQuotaOrBalanceDrop(prev, next)` is true, wait `min(baseSeconds, 60)` seconds for `ACTIVE_COOLDOWN_POLLS` (`3`) quiet checks.
  - **Urgent Quota / Fast Pacing**: When any `live` pool is at/below `lowThresholdPct` (or `lowBalanceUsd` for uncapped USD pools) OR has `pacing.level === 'fast'` while quota/balance dropped or changed recently, cap wait at `min(baseSeconds, 60)` seconds (never dropping below `60s` unless user configured `30s` baseline or reset is imminent).
  - **Imminent Reset Wakeup**: When `earliestResetMs - nowMs` is within `(0, 120_000]` ms (`<= 2m`), wake up at `Math.max(30_000, msUntilReset + 2_000)` capped cleanly so reset transitions (`5h -> 100%`) appear promptly without hammering APIs. If `earliestResetMs - nowMs > 120_000` and occurs sooner than normal backoff delay, continue existing `msUntilReset + 2_000` wakeup.
  - **Idle Backoff**: When `activeBurstRemaining === 0` and no urgency condition holds across repeated unchanged polls, back off `1x -> 2x -> 4x` (capped at `30m`).
  - **Fixed Mode (`smartEnabled === false`)**: Always wait exact `baseSeconds * 1000`.
- **FR-1.2 Focus Catch-Up (`extension.ts`)**:
  - `onDidChangeWindowState` triggers immediate refresh when VS Code regains focus (`state.focused === true`) and any condition holds:
    - `elapsed >= currentPollDelayMs` (missed poll while unfocused/asleep).
    - `hasUnavailableLocal && elapsed >= 5000` (existing v0.3.2 behavior).
- **FR-1.3 Live Zero-IPC Countdown (`PollStatusInfo` & `client.ts`)**:
  - Extend `PollStatusInfo` with `nextPollAtMs?: number`, `urgencyReason?: 'drop' | 'low' | 'fast_pace' | 'reset_soon' | null`.
  - Webview computes remaining seconds locally (`Math.max(0, Math.ceil((nextPollAtMs - Date.now()) / 1000))`) via a single 1s UI timer only while panel is mounted & `pollStatus.nextPollAtMs` is in the future.
  - Displays compact suffix in `#updatedAt` (e.g., `Updated 14:31:23 · Active 1m · Next 42s`, or `· Auto 5m · Next 3m`), stopping timer cleanly when panel disposes (`visibility` / page hide).

### FR-2: History Retention & Insights (`extension.ts`, `historyInsights.ts`, `pacing.ts`)
- **FR-2.1 Deduplicated Recording Gate (`shouldRecordHistoryPoint`)**:
  - Continue appending immediately whenever:
    - Quota/balance signature changes (`computeQuotaSignature`), OR
    - At least `30 minutes` (`1_800_000ms`) have elapsed since the previous recorded snapshot timestamp (heartbeat for continuous timeline coverage across `24H / 7D / 30D`), OR
    - User triggers explicit manual `Refresh` (`isManual === true`) and at least `5 minutes` elapsed or values changed.
  - Read up to `DEFAULT_MAX_HISTORY_LINES` (`2000`) entries instead of hardcoded `100` when hydrating Dashboard state.
- **FR-2.2 Insights Summary Strip (`computeHistoryInsights`)**:
  - Compact 1-row hairline bar inside `Usage History` above `#barsRow` showing range-filtered metrics for active `(historyProviderFilter, historyWindowFilter, currentRange)`:
    - **Average** (`Avg 74% left` / `26% used`)
    - **Minimum / Peak Consumed** (`Lowest 42%` / `Peak 58%`)
    - **Net Burn Rate & Delta** (e.g. `-6.2%/h · -12% vs start` or balance `-$1.40/d`, only computed across continuous non-reset spans or ignoring upward reset jumps cleanly so a `0% -> 100%` reset never reports negative burn glitches!)
  - Graceful fallback when `< 2` points exist in range (`Need 2+ snapshots for trend`).
- **FR-2.3 Dual-Window Pacing & Chart Delta**:
  - Extend `PoolPayload` with `fiveHourPacing` and `weeklyPacing` (`computeWindowPacing` for both windows independently). Keep the single primary pacing badge uncluttered on the card, and list both `5h Pace` + `Weekly Pace` inside the card `title` tooltip.
  - On bar hover in `#chartPopover`, add change vs previous plotted bar (`+X%` / `-Y% vs prev` or `Reset detected`).

### FR-3: Default-Open `Usage History` & Chevron SVG Icon Toggle
- **FR-3.1 Default Open State**:
  - Render `<div class="collapsible-body" id="historyBody">` WITHOUT `collapsed` initially in `dashboardPanel.ts`.
  - In `client.ts`, evaluate `const historyOpenInitial = savedState.historyOpen !== false;`. Only collapse automatically if the user previously clicked to hide it (`savedState.historyOpen === false`).
- **FR-3.2 Chevron SVG Icon Button (`#historyToggleBtn`)**:
  - Replace text labels `Open Graph` / `Hide Graph` with an icon-only `<button type="button" class="btn-ghost btn-icon-only" id="historyToggleBtn" aria-expanded="true" aria-label="Collapse Usage History" title="Collapse Usage History">` containing an inline `14x14` Chevron SVG (`stroke-width="1.6"`).
  - Toggle rotation class (`.rotated` or chevron state) smoothly when collapsed/expanded, updating `aria-expanded`, `aria-label`, and `title` dynamically without any visible text label `"Hide Graph"` / `"Open Graph"`.

---

## 4. Non-Functional Requirements & Guardrails
- **NFR-1 Extension Host Non-Blocking**: History deduplication check is O(pools) in-memory; loading `2000` NDJSON lines occurs asynchronously once per poll/command and remains tiny (`< 1 MB`).
- **NFR-2 Backward Compatibility**: `HistoryStore.appendSnapshot()` retains its exact direct behavior for callers & existing tests; deduplication gating lives cleanly in `shouldRecordHistoryPoint()` inside `extension.ts` / helper module.
- **NFR-3 Minimalist UI & Rules Compliance**: No decorative emojis, no modal popups, clean tabular numerals, and chart-only semantic colors (respecting `.agents/memory/rules.md`).
- **NFR-4 Accessibility & Disposal**: `#historyToggleBtn` maintains keyboard accessibility, `aria-expanded`, and clear `title`; Webview `setInterval` clears properly on window unload/reload or when `nextPollAtMs` is absent.
