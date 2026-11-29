# Technical Plan — `quotadeck` v0.5.0 (Smart Refresh v2 & Wave 3 Official Providers)

## 1. Architecture & Target Module Layout

```text
extensions/quotadeck/
├── package.json                          # Bump 0.5.0, add budgets.moonshot / budgets.siliconflow, keywords (<= 30)
├── README.md                             # Document Smart Refresh v2 & Moonshot/SiliconFlow + new presets
├── CHANGELOG.md                          # v0.5.0 release notes
├── src/
│   ├── pollingPolicy.ts                  # Add isProviderDepletedUntilReset(), ProviderScheduleState, updateProviderSchedules()
│   ├── extension.ts                      # Wire per-provider nextDueMs, 60s focus-return cooldown, depleted skip, Wave 3 providers
│   ├── types.ts                          # Add moonshot / siliconflow to BudgetConfig
│   ├── configValidation.ts               # Sanitize budgets.moonshot & budgets.siliconflow
│   ├── providers/
│   │   ├── moonshotProvider.ts           # [NEW] Moonshot / Kimi balance provider (.ai / .cn)
│   │   ├── siliconFlowProvider.ts        # [NEW] SiliconFlow user balance provider
│   │   └── presetCatalog.ts              # Add Mistral, Fireworks AI, Cerebras header presets
│   ├── flows/
│   │   └── providerOnboarding.ts         # Add moonshot & siliconflow to KEY_PROVIDER_LABELS & disconnect
│   └── ui/
│       └── statusBar.ts                  # Add KM (moonshot) & SF (siliconflow) shortCodes
└── test/
    ├── pollingPolicy.test.ts             # Unit tests for depleted skip, per-provider schedules, earliest wake-up
    ├── moonshotProvider.test.ts          # [NEW] Balance parse, .ai/.cn, 401 cache clear, budget cap
    ├── siliconFlowProvider.test.ts       # [NEW] Balance parse, 401 cache clear, transient fallback
    └── presetCatalog.test.ts             # Verify new Mistral/Fireworks/Cerebras presets
```

---

## 2. Phase 0: Mandatory Pre-Coding Verification Spikes

Before writing `moonshotProvider.ts`, `siliconFlowProvider.ts`, and the new header presets:
1. **Moonshot / Kimi API Spike**: Verify exact endpoint URLs (`api.moonshot.ai/v1/users/me/balance` vs `api.moonshot.cn/v1/users/me/balance`), JSON response fields (`data.available_balance`, `data.voucher_balance`, `data.cash_balance`), and currency (`USD` vs `CNY`).
2. **SiliconFlow API Spike**: Verify `https://api.siliconflow.cn/v1/user/info` response structure (`data.totalBalance`, `data.chargeBalance`, `data.balance`, currency `CNY`/`USD`).
3. **Header Presets Spike**: Verify exact rate-limit header names for Mistral (`x-ratelimit-remaining-requests` / `x-ratelimit-limit-requests`), Fireworks AI, and Cerebras (`x-ratelimit-remaining-requests-day` / `x-ratelimit-limit-requests-day`).

---

## 3. Detailed Technical Design

### 3.1 Per-Provider Smart Schedule (`pollingPolicy.ts`)
- Define `ProviderScheduleState`:
  ```ts
  export interface ProviderScheduleState {
    nextDueMs: number;
    unchangedStreak: number;
    activeBurstRemaining: number;
    lastSignature: string;
    depletedUntilMs?: number | null;
  }
  ```
- `isProviderDepletedUntilReset(snapshot, nowMs)`:
  - Returns earliest future reset timestamp (`ms`) if `snapshot.status === 'live'` and every percentage pool has `remainingPct === 0` (and no positive balance pool), else `null`.
- On background poll (`!isManual`):
  - Only providers where `schedule.nextDueMs <= nowMs` and `!(schedule.depletedUntilMs && nowMs < schedule.depletedUntilMs)` are fetched.
  - Others reuse `latestSnapshots.find(s => s.id === p.id)`.
  - Next global `pollingTimer` delay = `Math.max(5000, earliestNextDueMs - nowMs)`.

### 3.2 Focus-Return Cooldown (`extension.ts`)
- In `onDidChangeWindowState`:
  - When `state.focused`:
    - If `smartPolling !== false` and `now - lastRefreshCompletedMs >= 60_000`: refresh due/active providers immediately.
    - Keep `hasUnavailableLocal` `5s` fast re-check behavior intact.

---

## 4. Verification Plan
- `bunx tsc --noEmit` & `bunx tsc -p src/ui/webview/tsconfig.json --noEmit`
- `bun test` covering all existing 71 tests + new Smart Refresh v2 and Wave 3 provider tests
- `bun run package` → verify `quotadeck-0.5.0.vsix` `< 100 KB`
- Local install smoke check: `code --install-extension quotadeck-0.5.0.vsix --force`
