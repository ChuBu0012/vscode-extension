# Changelog

## 0.8.1
- **Test Isolation Fix (Linux CI)**: Moved pure `getApplicationSetting` helper into `configValidation.ts` so `securityConfig.test.ts` runs completely independent of `vscode` mock ordering across Linux/macOS/Windows.

## 0.8.0
- **Security Hardening & Untrusted Workspace Safety**:
  - Declared `capabilities.untrustedWorkspaces` and locked `quotadeck.customProviders`, `quotadeck.groqProbeModel`, and `quotadeck.groqAutoProbe` to `"scope": "application"` with strict `inspect().globalValue` resolution so untrusted workspace `.vscode/settings.json` files cannot run commands or alter probes.
  - Restricted custom provider `secretKey` access strictly to the `quotadeck.secret.*` namespace (blocking access to built-in `quotadeck.key.*` credentials) and enforced `shell: false` with CLI command metacharacter validation.
- **Reliability & Groq Window Accuracy**:
  - Replaced `SnapshotCacheStore.tryAcquirePollLease` read-then-rename logic with atomic exclusive file locking (`fs.open(..., 'wx')`) and stale TTL recovery to eliminate cross-window polling races.
  - Added generic rate-limit window modeling (`windowLabel`, `windowDurationMs`, `windowReset`) so Groq displays accurate `RPD` and `TPM` windows instead of `5h`.
  - Changed `GroqProvider` to **Manual-First** (skipping background 1-token inference probes unless the user explicitly enables `quotadeck.groqAutoProbe`).
- **UX Redesign & Modular Architecture**:
  - Collapsed single-pool provider cards (`Claude Code · Max`, `Codex · Plus`, `GitHub Copilot · Premium`, `OpenRouter`) into compact inline rows without duplicated names or percentages.
  - Updated multi-pool cards (`Antigravity`, `Groq`) to hide aggregate percentages when expanded and display the tightest bottleneck (`Min %`) when collapsed; suppressed zero-entropy `Exact` labels (pills now appear only for `Cached` / `Manual` / `Est.`).
  - Upgraded Status Bar to **Tiered Calm Signaling** (subtle inline `!` when healthy fallback providers remain; `warningBackground` reserved for `0%` Depleted or all displayed providers low) with an aligned Markdown table tooltip covering all live pools.
  - Fixed header truncation (`13:45 · Active 1m (fast) · Next 53s` / compact Sidebar `13:45 · 1m · 52s`) and kept `Resets` visible in Clean View.
  - Extracted `QuotaMonitorService`, unified `webviewMessageRouter.ts` across Dashboard and Sidebar, modularized the Vanilla TS Webview with root event delegation, and refreshed Store Screenshots.

## 0.7.0
- **Multi-Window Shared Cache & Instant Startup**:
  - Added `SnapshotCacheStore` (`globalStorageUri/snapshot-cache.json` + cross-window poll lease) so Status Bar, Sidebar, and Dashboard hydrate immediately on startup (`< 50ms`, no more `AI: --` wait) and multiple open VS Code / Antigravity windows share fresh snapshots instead of multiplying Claude/Codex/Groq API calls.
  - Registered `WebviewPanelSerializer` (`onWebviewPanel:quotadeck.dashboard`) so open QuotaDeck Dashboard tabs survive Reload Window and Restart cleanly.
- **Actionable Intelligence & Cost Analytics**:
  - Added **`QuotaDeck: Quick Status (Best Available)`** (`quotadeck.quickStatus`) ranking all live AI agents from highest remaining quota to lowest with 1-click refresh, summary copy, export, and Dashboard/Sidebar jump.
  - Added **`quotadeck.statusBarClickAction`** (`openDashboard` default | `quickPick` | `openSidebar`).
  - Added calm **Reset-Ready Signal**: shows a transient Status Bar confirmation when a depleted (`0%`) provider resets back to available (`>= 50%`), plus opt-in `quotadeck.notifyOnReset` (default `false`).
  - Added per-currency **Credits Rollup** bar in Dashboard (shown only when `>= 1` live balance provider exists) and **`Export Usage History (CSV / JSON)`** (`quotadeck.exportHistory` + `Export` button in Usage History).
- **Per-Provider Controls & Responsive Narrow-Pane Polish**:
  - Expanded provider card `...` menus with **Per-Provider Refresh**, **Set Budget Cap** (for balance providers), and **Edit Provider / Test Endpoint** (for custom providers), and removed the duplicate `groq-headers` preset.
  - Fixed narrow-pane Usage History bar chart wrapping onto 2 rows and overlapping X-axis timestamps (`flex-wrap: nowrap`, responsive bar sampling, collision-safe axis labels, `2×2` Insights grid, and clean narrow headers).

## 0.6.0
- **Activity Bar Compact Sidebar View**:
  - Added a dedicated **QuotaDeck** Activity Bar container (`viewsContainers.activitybar`) and compact **AI Quotas** Sidebar view (`quotadeck.sidebarView`) that stays docked beside your code (and can be dragged to the Secondary Side Bar) without taking up an editor tab.
  - Added view title actions (`Refresh`, `Open Dashboard`) and an inline `Full View` shortcut to jump to the full Dashboard & Usage History.
- **Claude HTTP 429 Cooldown & Groq Probe Controls**:
  - `ClaudeCodeProvider` now parses `Retry-After` headers (defaulting to `5m`) on HTTP `429` and pauses background auto-polling during cooldown (returning cached data when available, while manual `Refresh` / `Re-check` still retries immediately).
  - Added `quotadeck.groqProbeModel` setting (default: `openai/gpt-oss-120b`, preserving `/models` 404 fallback) and enforced a `>= 5m` minimum smart auto-poll cadence for Groq to conserve requests.

- **Dashboard Organization & Store Visuals**:
  - Added **Pin to Top / Unpin** in the `...` actions menu of every provider card (`ViewState.pinnedProviders`) and a **Collapse All / Expand All** button in the filter strip.
  - Refreshed Store Screenshots (`docs/screenshots/quotadeck/`) to showcase Activity Bar Sidebar View, Clean View, and Groq rate-limit pools.

## 0.5.2
- **Unified Status Bar Toggles & Smart ShortCodes**:
  - Enabled the Dashboard `Bar` toggle switch across **every pool of every provider** (including `GitHub Copilot`, `Gemini CLI`, `Moonshot / Kimi`, `SiliconFlow`, `Groq Requests`, `Groq Tokens`, and custom endpoints) via a single shared `statusBarTags.ts` registry.
  - Added automatic multi-pool & collision-safe shortCode logic (`GQ` when 1 Groq pool is shown vs `GQ-R` / `GQ-T` when both are shown; `CU`, `CU2` when custom shortCodes collide), backward compatibility for legacy `'groq'` keys, and optional `quotadeck.statusBarLabels` overrides.
- **Dashboard Clean View**:
  - Added a `Clean View` toggle in the Settings Gear (`⚙`) dropdown (persisted in `ViewState.cleanView`) that hides management buttons, filters, reset/pacing subtitles, and footer links to show only charts, progress bars, and percentages.

## 0.5.1
- **Groq (`GQ`) Native Provider**:
  - Added native **Groq** support reading `x-ratelimit-limit-requests`, `x-ratelimit-remaining-requests`, `x-ratelimit-reset-requests`, `x-ratelimit-limit-tokens`, `x-ratelimit-remaining-tokens`, and `x-ratelimit-reset-tokens` from `POST /openai/v1/chat/completions` (`openai/gpt-oss-120b` default probe with automatic `/openai/v1/models` fallback on HTTP `404`).
  - Added Go/Groq duration string parsing (`parseDurationToIso`, e.g. `1m26.4s`, `547ms`) and `POST` `body` support for custom HTTP providers.
- **Dashboard UX & Disconnect Fixes**:
  - Replaced inline `Disconnect` / `Remove` buttons on provider cards with a compact `...` actions menu (`Update Key`, `Disconnect` / `Remove`) and expanded key-provider actions to `copilot`, `moonshot`, `siliconflow`, and `groq`.
  - Fixed `GitHub Copilot` re-connecting automatically via silent VS Code GitHub session immediately after clicking `Disconnect` (`COPILOT_DISCONNECTED_KEY`).
  - Added collapsible/expandable AI provider sections with persisted collapsed state.

## 0.5.0
- **Smart Refresh v2**:
  - **Focus-Return `60s` Cooldown**: Automatically refreshes active providers when returning focus to VS Code after `>= 60s` since the last check.
  - **Depleted (`0%`) Skip-Until-Reset**: Skips background polling for depleted `0%` providers until their reset timestamp arrives (`+2s`) or manual `Refresh` is triggered.
  - **Per-Provider Cadence Isolation**: Tracks independent `nextDueMs` and backoff streaks per provider so urgent activity on one provider does not force unnecessary polling on calm providers.
- **Wave 3 Official Providers & Presets**:
  - Added **Moonshot / Kimi** (`KM`) balance provider with automatic `.ai` / `.cn` endpoint fallback and optional budget cap.
  - Added **SiliconFlow** (`SF`) balance provider (`/v1/user/info`) with optional budget cap.
  - Added 1-Click Presets in `+ Add Agent` for **Mistral AI**, **Fireworks AI**, and **Cerebras** rate-limit headers.

## 0.4.0
- **Wave 2 Native Providers**:
  - **GitHub Copilot** (`CP`): supports silent VS Code GitHub session (`createIfNone: false`) with Personal Access Token (`SecretStorage`) fallback for Cursor, Windsurf, Antigravity, and VSCodium.
  - **Gemini CLI** (`GM`): silent local OAuth discovery (`~/.gemini/oauth_creds.json`) and quota bucket tracking.
- **1-Click API / Gateway Presets**:
  - Added built-in preset wizard in `+ Add Agent` for **LiteLLM Proxy**, **OpenAI Platform Costs**, **Anthropic Admin Usage**, **Groq Rate-Limit Headers**, and **Together AI Rate-Limit Headers** with zero manual JSONPath setup.
  - Extended `CustomProviderConfig` with HTTP response header extraction (`valueSource: 'header'`, `headerName`, `limitHeaderName`, `resetHeaderName`) and safe UTC URL date templates (`{{TODAY_ISO}}`, `{{TOMORROW_ISO}}`, `{{MONTH_START_ISO}}`, `{{MONTH_START_UNIX}}`).
- **Status Bar Weekly Warning & Settings Menu**:
  - Added `quotadeck.statusBarWarnOnWeekly` (default: `true`): automatically appends `· W{pct}%` and triggers the Status Bar warning highlight when Weekly quota drops at or below `lowThresholdPct` (`20%`), even when 5-hour quota is still high, while keeping the Status Bar clean when Weekly is healthy.
  - Added a Settings Gear dropdown in the Dashboard topbar with a `Warn on Low Weekly` pill toggle switch.
- **Store Growth & Passive Share UX**:
  - Added `Copy Summary` (`quotadeck.copySummary` + `Usage History` header) to copy a sanitized Markdown quota snapshot with zero secrets or file paths.
  - Added passive Dashboard footer links (`Rate on Marketplace`, `Rate on Open VSX`, `GitHub`) protected by a strict `https://` host allowlist.
  - Added 4 Store screenshots (`docs/screenshots/quotadeck/`) embedded in `README.md` via raw GitHub URLs while keeping `.vsix` size `< 100 KB`.

## 0.3.4
- **Smart Reload Upgrade**:
  - Escalate polling cadence automatically (`min(base, 60s)`) when remaining quota drops below threshold (`low`), burn pace is `fast`, or reset is imminent (`<= 2m`, waking up within `30s` / exact reset `+2s`).
  - Display a live zero-IPC next-reload countdown (`· Next Xs`) in the Dashboard header.
- **Usage History Insights & Full 7D/30D Retention**:
  - Deduplicate unchanged background history writes (keeping a `30m` heartbeat) and read up to `2000` snapshots so `7D` and `30D` history ranges retain multi-day trends.
  - Add a compact **Insights Strip** (`Avg`, `Low`/`Peak`, `Burn %/h`, `Delta`) inside `Usage History`, bar-to-bar delta in chart hover popovers, and dual `5h` + `Weekly` pacing lines in pool tooltips.
- **UI Polish**:
  - Open `Usage History` by default on initial Dashboard load (while preserving manual collapse/expand state).
  - Replace the `Open Graph` / `Hide Graph` text button with a minimalist rotating Chevron SVG icon button.

## 0.3.3
- Improve Visual Studio Marketplace, Open VSX, and AI search discoverability (SEO & AEO):
  - Expand `package.json` metadata (`displayName`, `description`, and 30 targeted keywords covering AI monitor, Antigravity monitor, Claude Code limits, Codex limits, OpenRouter, DeepSeek, and Cline).
  - Refresh `README.md` with structured Quick Facts, Marketplace + Open VSX install instructions, provider-level search intent coverage, and natural-language FAQs.

## 0.3.2
- Fix Claude Code getting stuck in `unavailable` status after logging back in or renewing subscription:
  - Inspect both macOS Keychain (`Claude Code-credentials`) and `~/.claude/.credentials.json`, picking the newest unexpired token and automatically trying the alternate store when HTTP `401` is returned.
  - Distinguish HTTP `401` (OAuth token rejected) from `403` (subscription/permission inactive) and clear stale cached snapshots on auth/subscription failures.
  - Ensure manual `Refresh` runs a fresh check after any in-flight poll completes instead of coalescing onto stale results, and auto-recheck on VS Code window focus when local providers (`agy`, `claude`, `codex`) are `unavailable`.
  - Add a `Re-check` action button directly on `unavailable` local provider cards in the Dashboard.

## 0.3.1

- Added **Auto-Reload Selector (`30s`, `1m`, `5m`, `10m`)** and **Smart Poll Toggle** directly in the Dashboard header (`quotadeck.pollingIntervalSeconds` minimum lowered to `30s`, added `quotadeck.smartPolling`).
- Added **Smart Auto-Detect Polling**: speeds up to `1m` automatically when quota or balance drops, cools down back to baseline after 3 quiet checks, and displays live cadence status (`Active 1m (Smart)` / `Auto 5m` / `Idle 10m` / `Fixed 30s`) next to the update timestamp.
- Refined UI restraint: minimal borderless Weekly mini donut ring (`18px`) and strictly chart-only semantic colors (soft sage, warm ochre, muted terracotta).

## 0.3.0

- Added **Window-Based Quota Pacing** (`src/pacing.ts`) comparing consumed quota percentage against elapsed 5-hour / weekly window time (`On pace`, `Elevated`, `Fast · ~Xh left`).
- Added **Configurable Warning Thresholds**: `quotadeck.lowThresholdPct` (default `20%`) and `quotadeck.lowBalanceUsd` (default `$1.00`), unified across Status Bar warnings, Dashboard `Low` filters, Donut Charts, and progress bars.
- Upgraded **Per-Pool & USD History Granularity** (`HistoryStore` + Dashboard Usage History): stores `5h`, `Weekly`, and USD balance snapshots backward-compatibly and adds an `All Windows / 5h Window / Weekly Window` history selector plus USD balance breakdown in hover popovers.

## 0.2.2

- Added **Weekly Limit Donut Chart** inside quota cards with remaining-capacity color tiers (`> 50%` green, `21%–50%` amber, `<= 20%` warm coral) synchronized even in `Used` mode.
- Improved **Responsive UI** across narrow VS Code side panels and wide windows (wrapping topbar/actions, fluid `min(100%, 290px)` grid tracks, mobile stacked donut & pool metrics).
- Modularized Webview CSS/TypeScript assets (`src/ui/webview/*` bundled via `esbuild` with `localResourceRoots` + `asWebviewUri`), extracted `src/flows/providerOnboarding.ts`, and added GitHub Actions CI & release workflows.

## 0.2.1

- Added `"AI"` category, expanded Marketplace/Open VSX search keywords, and updated `README.md` with installation guides, configuration reference, and FAQ.

## 0.2.0

- Added **Wave 1 Official REST API Providers** stored in `vscode.SecretStorage` (never written to `settings.json`):
  - **OpenRouter** (`GET /api/v1/key` & `/api/v1/credits`)
  - **DeepSeek** (`GET /user/balance`)
  - **Cline / ClinePass** (`GET /api/v1/users/me/plan/usage-limits` & `/balance`)
- Added **Guided `+ Add Agent` Flow & Custom Endpoint Support** (`quotadeck.customProviders`):
  - Interactive QuickPick/InputBox wizard for adding `https://`/`localhost` HTTP JSON endpoints or local CLI commands (`percentage`, `used_percentage`, `balance_usd`) with prototype-safe dot-path extraction and optional `{{SECRET}}` header templating.
  - Inline button loading states (`Adding...`, `Connecting...`, `Disconnecting...`, `Removing...`) and non-intrusive Status Bar notices (`setStatusBarMessage`).
- Added **Startup-Only Detection for Missing Local Agents**:
  - Local agents (`Antigravity`, `Claude Code`, `Codex`) without binaries or credentials are marked `not_connected`, hidden cleanly from the Dashboard, and skipped during background auto-polling, with manual re-check via **`+ Add Agent`** or **`Refresh`**.
- Added **Balance + Optional Budget Caps** (`quotadeck.budgets`) to render USD/CNY balances directly or compute percentage bars and `<= 20%` warnings.
- Generalized `quotadeck.statusBarProviders` to support all built-in and `custom:<id>` providers.

## 0.1.1

- Cross-platform hardening for **Windows**, **Linux**, and **macOS**:
  - Support `.cmd`/`.exe` resolution and `windowsHide: true` when invoking `agy` CLI on Windows.
  - Support `CLAUDE_CONFIG_DIR` and file credential fallback when macOS Keychain tokens expire.
  - Guard against post-disposal polling timers and Windows file-locking during history compaction.
  - Clamp percentage values safely in the Dashboard Webview.
- Improved public `README.md` documentation and `Visualization` Marketplace category.

## 0.1.0

- Initial public release of **QuotaDeck — AI Usage & Limits**.
