# Specification — `quotadeck` v0.5.0 (Smart Refresh v2 & Wave 3 Official Providers)

> **Target Version**: `0.5.0` (Stable SemVer Release)
> **Baseline**: `0.4.0` (Published with Wave 2 Copilot/Gemini CLI, 1-Click Presets, `statusBarWarnOnWeekly`)
> **Alignment Source**: Decisions finalized via `/grill-me` on 2026-11-29

---

## 1. Objectives & Success Criteria

Improve Smart Refresh responsiveness while reducing wasted API/CLI calls, and expand native support for popular AI coding APIs:

1. **Focus-Return Cooldown (`60s`)**: When the user switches focus back to VS Code (e.g., after running Claude Code / Codex in an external terminal or browser) and `>= 60s` have elapsed since the last refresh, trigger an automatic refresh immediately instead of waiting up to `10m–30m` for backoff timers.
2. **Depleted (`0%`) Provider Skip-Until-Reset**: Providers whose active quota is `0%` (and have a valid future reset timestamp) are skipped on background polls—returning their cached snapshot—until the reset time arrives (`+2s`) or the user triggers a manual `Refresh`.
3. **Per-Provider Cadence Isolation**: When one provider is urgent (`drop`, `low`, `fast_pace`, `reset_soon`) and escalates to `60s` active polling, calm/unchanged providers retain their own independent backoff schedule rather than being forced into `60s` polling together.
4. **Wave 3 Official Providers & Presets**:
   - Native **Moonshot / Kimi** (`KM`) provider supporting both `api.moonshot.ai` and `api.moonshot.cn` balance endpoints via `SecretStorage`.
   - Native **SiliconFlow** (`SF`) provider reading `/v1/user/info` balance (`totalBalance` / `chargeBalance`) via `SecretStorage`.
   - Additional 1-Click Presets in `presetCatalog.ts` for **Mistral**, **Fireworks AI**, and **Cerebras** rate-limit headers.

---

## 2. Scope Boundaries

### In Scope
- `pollingPolicy.ts` & `extension.ts` updates for Focus-Return `60s` cooldown, Depleted `0%` skip-until-reset, and per-provider next-due tracking (`Map<string, number>`).
- `src/providers/moonshotProvider.ts` (`moonshot`, `KM`) + `src/providers/siliconFlowProvider.ts` (`siliconflow`, `SF`).
- `src/providers/presetCatalog.ts` additions (`mistral-headers`, `fireworks-headers`, `cerebras-headers`).
- `providerOnboarding.ts`, `statusBar.ts`, `package.json`, `README.md`, `CHANGELOG.md`.
- Comprehensive unit tests (`pollingPolicy.test.ts`, `moonshotProvider.test.ts`, `siliconFlowProvider.test.ts`, `presetCatalog.test.ts`).

### Intentionally Out of Scope
- Unofficial browser cookie scraping or private IDE SQLite parsing.
- Heavyweight local `.jsonl` log parsing or background file watchers.
- Notification toast spam (`showInformationMessage`).

---

## 3. Functional Requirements

### FR-1: Smart Refresh v2 (`pollingPolicy.ts` + `extension.ts`)
- **FR-1.1 Focus-Return `60s` Cooldown**:
  - Track `lastRefreshCompletedMs`. When `vscode.window.onDidChangeWindowState` fires with `state.focused === true`:
  - If `smartPolling !== false` and `Date.now() - lastRefreshCompletedMs >= 60_000`, trigger `refreshAll(true, false)` immediately (with `pendingFocusRefresh` coalescing so rapid alt-tabbing never stacks duplicate refreshes).
- **FR-1.2 Depleted (`0%`) Skip-Until-Reset**:
  - A provider snapshot is considered **depleted** if `status === 'live'`, `pools.length > 0`, and all percentage pools have `remainingPct === 0` (or `fiveHourPct === 0` / `weeklyPct === 0` blocking execution) with a known future reset timestamp `nextResetMs > nowMs`.
  - On background (`!isManual`) polls, skip calling `fetchSnapshot()` for depleted providers until `nowMs >= nextResetMs + 2000`; return the cached snapshot instead.
  - Manual `Refresh` (`isManual === true`) always bypasses the depleted skip.
- **FR-1.3 Per-Provider Cadence**:
  - Maintain per-provider polling state (`nextDueMs`, `unchangedStreak`, `activeBurstRemaining`) in a pure helper (`evaluateProviderPollSchedule` in `pollingPolicy.ts`).
  - Global `scheduleNextPoll()` wakes up at the **earliest** `nextDueMs` across eligible live providers (clamped to `>= 5s` and `<= 30m`), and `refreshAll(recordHistory, false)` only fetches providers whose `nextDueMs <= nowMs`!
  - Providers not due yet reuse their latest cached snapshot with zero network/CLI overhead.

### FR-2: Wave 3 Native Providers
- **FR-2.1 Moonshot / Kimi (`moonshot`, `KM`)**:
  - Secret key: `quotadeck.key.moonshot` in `SecretStorage`.
  - Supports configurable/auto endpoint fallback (`https://api.moonshot.ai/v1/users/me/balance` and `https://api.moonshot.cn/v1/users/me/balance`, verified in Phase 0 spike).
  - Parses `data.available_balance` (USD/CNY) + optional `budgets.moonshot` cap into `ModelPoolSnapshot`.
  - Handles `401`/`403` by clearing cache and returning `unavailable` (`requiresConnect: true`).
- **FR-2.2 SiliconFlow (`siliconflow`, `SF`)**:
  - Secret key: `quotadeck.key.siliconflow` in `SecretStorage`.
  - Queries `https://api.siliconflow.cn/v1/user/info` (`10s` `AbortController` timeout).
  - Parses `data.totalBalance` / `data.balance` + optional `budgets.siliconflow` cap.
  - Handles `401`/`403` by clearing cache and returning `unavailable` (`requiresConnect: true`).

### FR-3: Wave 3 1-Click Presets (`presetCatalog.ts`)
- Add `mistral-headers`, `fireworks-headers`, and `cerebras-headers` templates to `PRESET_CATALOG` (verified against Phase 0 header names).

---

## 4. Non-Functional Requirements
- **NFR-1**: Keep `.vsix` size `< 100 KB`.
- **NFR-2**: `keywords` in `package.json` strictly `<= 30`.
- **NFR-3**: Zero blocking sync I/O on Extension Host; all HTTP requests bounded to `10s` timeout.
- **NFR-4**: Zero notification spam and zero telemetry.
