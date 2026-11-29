# Tasks & Checklist — `quotadeck` v0.5.0 (Smart Refresh v2 & Wave 3 Official Providers)

> **Target**: `v0.5.0` Stable Release  
> **Rule**: Complete `T0` API/header spikes before implementing `T3` and `T4`.

| ID | Task | Status | Dependencies | Acceptance Criteria & Verification |
|---|---|---|---|---|
| **T0** | Run API & Header Spikes (Moonshot, SiliconFlow, Mistral/Fireworks/Cerebras) | `[ ]` | — | Verify exact JSON fields, currency, and rate-limit header names from official docs before coding `T3`/`T4`. |
| **T1** | Implement Pure Smart Refresh v2 Scheduling (`pollingPolicy.ts`) | `[ ]` | — | Add `isProviderDepletedUntilReset()`, `ProviderScheduleState`, and per-provider cadence calculation (`active` 60s, `1x->2x->4x` backoff, `depletedUntilMs` skip). Unit tests in `test/pollingPolicy.test.ts`. |
| **T2** | Wire Focus-Return `60s` Cooldown & Per-Provider Polling (`extension.ts`) | `[ ]` | `T1` | `onDidChangeWindowState` triggers refresh after `60s` focus gap; background polls skip depleted (`0%`) and non-due providers while manual `Refresh` forces all. |
| **T3** | Implement `MoonshotProvider` (`KM`) & `SiliconFlowProvider` (`SF`) | `[ ]` | `T0` | `SecretStorage` keys, `10s` timeout, `401`/`403` cache clear, optional budget cap support, `statusBar.ts` + `providerOnboarding.ts` + `configValidation.ts` integration. Unit tests in `moonshotProvider.test.ts` & `siliconFlowProvider.test.ts`. |
| **T4** | Add Mistral, Fireworks AI, and Cerebras Presets (`presetCatalog.ts`) | `[ ]` | `T0` | Add verified header presets to `PRESET_CATALOG` and validate in `test/presetCatalog.test.ts`. |
| **T5** | Update Docs, Metadata & Release Gate (`package.json`, `README.md`, `CHANGELOG.md`) | `[ ]` | `T1`–`T4` | Bump `0.5.0`, keep `keywords <= 30`, `bunx tsc --noEmit` (both tsconfigs), `bun test` pass, `.vsix < 100 KB`, local install smoke check. |
