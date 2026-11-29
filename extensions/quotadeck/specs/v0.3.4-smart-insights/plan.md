# Technical Plan — `quotadeck` v0.3.4 (Smart Reload, Deeper Insights & Default-Open History)

## 1. Architecture & Module Changes

```text
extensions/quotadeck/
├── package.json                          # Bump 0.3.4
├── CHANGELOG.md                          # v0.3.4 release notes
├── src/
│   ├── pollingPolicy.ts                  # Add urgency detection (low/fast/reset<2m), tiered safe delay, PollStatusInfo.nextPollAtMs & urgencyReason
│   ├── pacing.ts                         # Export formatDurationShort & computeDualWindowPacing() (independent 5h + weekly summaries)
│   ├── historyInsights.ts                # [NEW] Pure helpers: shouldRecordHistoryPoint(), computeHistoryInsights() (avg/min/burn-rate/reset-safe delta)
│   ├── extension.ts                      # Wire urgency inputs into computeSmartPollDelay, set nextPollAtMs, gate history writes via shouldRecordHistoryPoint, readRecent(DEFAULT_MAX_HISTORY_LINES)
│   └── ui/
│       ├── dashboardPanel.ts             # Remove default `collapsed` class on #historyBody, replace "Open Graph" with Chevron SVG #historyToggleBtn, pass fiveHourPacing & weeklyPacing
│       └── webview/
│           ├── client.ts                 # historyOpenInitial = savedState.historyOpen !== false, Chevron aria/title sync, Zero-IPC #updatedAt countdown timer, Insights KPI strip + popover delta + dual-window tooltip
│           └── styles.css                # .insights-strip hairline row & .btn-icon-only / .chevron-icon rotation transition
└── test/
    ├── pollingPolicy.test.ts             # Urgency escalation (low/fast/<2m reset), 60s safe floor, nextPollAtMs & urgencyReason checks
    ├── historyInsights.test.ts           # [NEW] shouldRecordHistoryPoint dedup/30m heartbeat/manual force; computeHistoryInsights reset-safe burn rate & delta
    └── uiAndExtension.test.ts            # Verify #historyBody defaults open, #historyToggleBtn toggles Chevron state & persists, #insightsStrip & #updatedAt countdown render cleanly
```

---

## 2. Detailed Technical Design

### 2.1 Tiered Safe Smart Reload (`pollingPolicy.ts`)
- Add `PollUrgencyReason = 'drop' | 'low' | 'fast_pace' | 'reset_soon'`.
- Extend `PollStatusInfo`:
  ```ts
  export interface PollStatusInfo {
    mode: PollModeKind;
    intervalSeconds: number;
    baseSeconds: number;
    smartEnabled: boolean;
    activeRemainingCooldown: number;
    nextPollAtMs?: number;
    urgencyReason?: PollUrgencyReason | null;
  }
  ```
- New pure helper `hasUrgentQuotaOrPace(snapshots, config, nowMs)`:
  - Evaluates `live` pools against `lowThresholdPct` (`20%` default) / `lowBalanceUsd` (`$1` default) and `computePoolPacing(...).level === 'fast'`.
  - Also evaluates `isResetImminent = earliestResetMs !== null && earliestResetMs - nowMs > 0 && earliestResetMs - nowMs <= 120_000`.
- Delay rules in `computeSmartPollDelay`:
  - `fixed` mode (`!smartEnabled`): returns `baseSeconds * 1000`, `nextPollAtMs: nowMs + delayMs`, `urgencyReason: null`.
  - `active` mode (`activeBurstRemaining > 0` OR `urgentQuota` OR `isResetImminent`):
    - Standard active/urgent cap: `Math.min(baseSeconds, ACTIVE_BURST_SECONDS)` (`60s` floor when `baseSeconds >= 60`, `30s` if user explicitly chose `30s`).
    - When `isResetImminent` (`<= 2m`): `delayMs = Math.max(30_000, Math.min(delayMs, msUntilReset + 2_000))` so post-reset values refresh swiftly (`~30s` minimum floor when >28s away, or `msUntilReset + 2s` clamped safely inside reasonable bounds, wait: let's keep `Math.max(5_000, msUntilReset + 2_000)` if reset is `< 30s` away — identical to existing `computeNextPollDelayMs` reset wakeup — and `30_000` only if `msUntilReset + 2000 > 30_000`! That means if reset is in 20s, it wakes up at +22s once cleanly without prematurely polling at +30s; if reset is in 90s, cap delay at `Math.min(delayMs, 30_000)`? Wait: even cleaner: when `msUntilReset <= 120_000`, wake up in `Math.min(delayMs, Math.max(5_000, Math.min(30_000, msUntilReset + 2_000)))` so near-reset wakes up in max `30s` or exact reset `+2s`!).
    - Set `urgencyReason` (`'reset_soon'` | `'drop'` | `'low'` | `'fast_pace'`).
  - Attach `nextPollAtMs = nowMs + delayMs` on EVERY returned `PollStatusInfo`.

### 2.2 Deduplicated History Recording & Analytics (`historyInsights.ts` + `extension.ts`)
- **`shouldRecordHistoryPoint(lastPoint, nextSnapshots, options)`**:
  - `HEARTBEAT_INTERVAL_MS = 30 * 60 * 1000` (`30m`)
  - `MANUAL_MIN_INTERVAL_MS = 5 * 60 * 1000` (`5m`)
  - Returns `true` if:
    1. `!lastPoint` (first recorded point)
    2. Quota/balance signature derived from `lastPoint` differs from `nextSnapshots` (`computeHistoryPointSignature(lastPoint)` vs `computeLiveSnapshotsSignature(nextSnapshots)` — ignoring unrecorded fields like reset timestamp jitter)
    3. `nowMs - Date.parse(lastPoint.timestamp) >= HEARTBEAT_INTERVAL_MS`
    4. `isManual && nowMs - Date.parse(lastPoint.timestamp) >= MANUAL_MIN_INTERVAL_MS`
  - **Crucial Compatibility**: Keep `HistoryStore.appendSnapshot()` itself pure/unfiltered so `test/historyStore.test.ts` continues passing without breaking existing store contracts; perform gating in `extension.ts` using the last point returned by `historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES)`!
- **`computeHistoryInsights(points, options)`**:
  - Inputs: filtered points within active `[24H | 7D | 30D]` window, `providerFilter`, `windowFilter` (`'all' | '5h' | 'weekly'`), `displayMode` (`'remaining' | 'used'`).
  - Extracts sorted series of numeric `%` values (`tMs`, `remainingPct`) and optional balance series (`balanceUsd`).
  - Computes:
    - `sampleCount`, `avgRemainingPct`, `minRemainingPct`, `maxRemainingPct`
    - **Reset-safe Net Delta & Burn Rate**: Iterate consecutive point pairs `(a, b)`: skip/mark intervals where `b.remainingPct - a.remainingPct > 15` (upward quota reset jump!) so burn rate only measures actual consumption segments (`consumedDelta = sum(max(0, a.remainingPct - b.remainingPct))` / elapsed consumption hours, or overall delta between oldest point in active contiguous window and latest point).
    - Formatted KPI strings (`Avg`, `Lowest`, `Burn`, `Delta` / `USD delta`) with graceful empty state when `< 2` valid samples exist.

### 2.3 Default-Open History, Chevron Icon Toggle & Countdown UI (`dashboardPanel.ts`, `client.ts`, `styles.css`)
- **`dashboardPanel.ts`**:
  - Line 351: Replace text `<button type="button" class="btn-ghost" id="historyToggleBtn">Open Graph</button>` with:
    ```html
    <button type="button" class="btn-ghost btn-icon-only" id="historyToggleBtn" aria-expanded="true" aria-label="Collapse Usage History" title="Collapse Usage History">
      <svg class="chevron-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <path d="M4 10l4-4 4 4"/>
      </svg>
    </button>
    ```
  - Line 354: Change `<div class="collapsible-body collapsed" id="historyBody">` → `<div class="collapsible-body" id="historyBody">`.
  - Add `<div class="insights-strip" id="historyInsights"></div>` inside `.chart-area` above `#chartPopover` & `#barsRow`.
  - In `postState()`: attach `fiveHourPacing` and `weeklyPacing` alongside existing `pacing` on each `PoolPayload`.
- **`client.ts`**:
  - `const historyOpenInitial = savedState.historyOpen !== false;`
  - Create helper `syncHistoryToggleUi(collapsed: boolean)` updating:
    - `#historyToggleBtn` `.classList.toggle('collapsed-state', collapsed)`
    - `aria-expanded = collapsed ? 'false' : 'true'`
    - `aria-label` & `title` = `collapsed ? 'Expand Usage History' : 'Collapse Usage History'`
  - Zero-IPC countdown:
    - Store `nextPollAtMs` from `lastPayload?.pollStatus?.nextPollAtMs`.
    - Run `setInterval(..., 1000)` ONLY while `nextPollAtMs > Date.now()`; update `#updatedAt` text (`Updated HH:MM:SS · Active 1m · Next 42s`), and clear interval when countdown hits `0s`, page unloads, or panel transitions state cleanly.
    - Pause UI timer automatically if `document.hidden` (`visibilitychange`) and re-sync when visible again.
  - Render `#historyInsights` inside `renderBars()` directly from the range-filtered points (`Avg`, `Min`, `Burn Rate/hr`, `Delta`) + include `diff vs prev` in `#chartPopover` when hovering each bar!
  - Render both `5h Pace` and `Weekly Pace` lines inside `tooltipParts` of `renderPoolItem()`.

---

## 3. Verification Plan
- `bunx tsc --noEmit` & `bunx tsc -p src/ui/webview/tsconfig.json --noEmit`
- `bun test` covering:
  - Existing 55 tests (making sure `uiAndExtension.test.ts` reflects icon-based `#historyToggleBtn` + default-open `#historyBody`)
  - New `test/historyInsights.test.ts` (deduplication signature matching, 30m heartbeat, upward reset jump immunity in burn rate calculation)
  - Updated `test/pollingPolicy.test.ts` (urgency reasons `'low'`, `'fast_pace'`, `'reset_soon'`, safe `60s` cap, `nextPollAtMs`)
  - Updated `test/uiAndExtension.test.ts` (default open `#historyBody`, Chevron SVG toggle attributes, `#historyInsights` values, `#updatedAt` countdown rendering)
- `bun run package` & local install check (`code --install-extension quotadeck-0.3.4.vsix --force`)
