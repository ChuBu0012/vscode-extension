# Project Memory — VS Code Extensions Monorepo

## Purpose & Goal
Build customized, high-utility VS Code extensions for personal use and developer workflows, with the ability to cleanly package and share them with friends via `.vsix` or publish them to the VS Code Marketplace.

## Architecture & Stack
- **Architecture**: Monorepo with Bun workspaces (`extensions/*`).
- **Package Manager**: Bun (`bun` v1.3.1).
- **Runtime / Bundler**: TypeScript (ES2022 / Node16) + esbuild.
- **Packaging**: `@vscode/vsce` producing `.vsix` artifacts.
- **Publisher**: `pornput-s` (`author`: `pornput.s`).

## Current State
- Monorepo infrastructure established.
- `extensions/starter-extension` created as the baseline template.
- Root configuration (`package.json`, `tsconfig.base.json`, `.vscode/launch.json`, `.vscode/tasks.json`) configured.
- Comprehensive HTML guide created: `docs/vscode-extension-fundamentals.html`.
- Quick guide created: `docs/quick-guide.html` (1-page cheatsheet with custom theme).
- Design system initialized: `Design.md` (Swiss-grid hairline layout, Light/Dark VS Code token mappings).
- Interactive UI mockup updated: `docs/ai-usage-monitor-mockup.html` (matching `Design.md`).

## Active Extensions
1. `starter-extension`: Template & baseline reference.
2. `quotadeck` (`QuotaDeck — AI Usage & Limits`, renamed from `ai-usage-monitor`): Monitors exact quotas for **Antigravity** (`5h` + `Weekly` via `agy` CLI), **Claude Code** (Anthropic OAuth Usage API), and **Codex** (`~/.codex/auth.json` → `chatgpt.com/backend-api/wham/usage`). Includes global **Left / Used** toggle (`quotadeck.displayMode`), configurable inline **Status Bar Visibility** (`quotadeck.statusBarProviders`), friendly `<= 20%` warning color, Adaptive Backoff Polling (`1x -> 2x -> 4x`, max 30m), Provider-First List/Grid Dashboard with Sort/Filter + collapsible `Usage History`, and `256x256` `resources/icon.png`.
3. `mddeck` (`MDDeck — Rich Docs, Math & Mermaid Studio`, v0.3.0): Standalone Custom Webview Markdown Preview (`Cmd+K M` side-by-side / `Cmd+K Shift+M` new tab, custom Editor Title Bar SVG icon, right-click menus in Explorer/Tab/Editor, `WebviewPanelSerializer` tab restoration across reload/restart) with cached `MarkdownIt` singleton, 100% offline **Mermaid v11** (content-hash SVG cache) + **Unified Lightbox** (Mermaid vector Zoom/Pan + Markdown Image Lightbox + Zoom-to-Cursor + `+`/`-`/`0`/`S`/`Esc` + Copy SVG / Save PNG), offline **KaTeX** math (`$...$` / `$$...$$` / `\(...\)` / `\[...\]` with `.woff2`), **Highlight.js** code blocks with line highlighting (`{1,3-5}`), per-block `Wrap` toggle (`mddeck.codeWordWrap`), and Copy button, GFM + Extended Markdown, decluttered `Aa` Reading Popover backed by VS Code User Settings as Single Source of Truth, Responsive `1px` Topbar with `Source` button, hover `#` heading anchor copy, Collapsible TOC drawer with Thai+English Word Count & Reading Time (`Intl.Segmenter`), per-file scroll/TOC `workspaceState` (LRU 100), 60fps cached scroll-sync anchors, deep `./file.md#heading` links, untitled/read-only safety, silent `MDDeck` `OutputChannel`, Workspace-Trust-gated sandboxed `<iframe>` allowlist + DOMPurify, Copy as Rich Text, async Self-Contained HTML export with base64 local image inlining (`<= 5 MB`), and live-watched `customCssPath`.

## Planned (Spec-Kit Ready)
- `specs/v0.5.0-smart-refresh-providers/` (confirmed via `/grill-me` 2026-11-29):
  1. **Smart Refresh v2**: Focus-return `60s` cooldown, Depleted (`0%`) skip-until-reset, and Per-Provider Cadence isolation.
  2. **Wave 3 Official Providers & Presets**: `Moonshot / Kimi` (`KM`), `SiliconFlow` (`SF`), and `Mistral` / `Fireworks AI` / `Cerebras` header presets (pending Phase 0 API/header spikes).

## Next Steps
- **Completed (`quotadeck` v0.7.0 — Multi-Window Cache, Intelligence, Per-Provider Controls & Responsive Polish — 2026-12-27)**:
  1. Added `SnapshotCacheStore` (`snapshot-cache.json` + cross-window `poll-lease.json`) for instant `< 50ms` startup hydration and cross-window polling deduplication, plus `WebviewPanelSerializer` (`onWebviewPanel:quotadeck.dashboard`) for Dashboard tab persistence.
  2. Added `intelligence.ts` (`detectResetReadyProviders` calm Status Bar signal + opt-in `quotadeck.notifyOnReset`, `rankBestAvailableAgents` via `quotadeck.quickStatus`, `computeCreditsRollup` hidden when no balance providers), `quotadeck.statusBarClickAction` (`openDashboard` | `quickPick` | `openSidebar`), and `historyExport.ts` (`quotadeck.exportHistory` CSV/JSON).
  3. Expanded card `...` menus with Per-Provider `Refresh`, `Set Budget Cap`, `Edit Provider`, and `Test Endpoint`; removed duplicate `groq-headers` preset; and fixed narrow-pane Usage History bar chart 2-row wrapping & timestamp overlaps (`flex-wrap: nowrap`, responsive bar count, collision-safe axis labels, `2x2` Insights grid).
- **Completed (`quotadeck` v0.6.0 — Activity Bar Sidebar View & Reliability — 2026-12-01)**:
  1. Added Activity Bar `viewsContainers` + compact `SidebarViewProvider` (`quotadeck.sidebarView`, `body.sidebar-mode`) sharing `webview.css`/`webview.js` and `buildDashboardStatePayload()`.
  2. Added Claude `HTTP 429` `Retry-After` cooldown (`parseRetryAfterMs`, `ProviderSnapshot.retryAfterMs`, `pollingPolicy` cooldown gate) and `quotadeck.groqProbeModel` setting + `>= 5m` smart cadence floor for Groq.
  3. Added `Pin to Top / Unpin` in provider `...` menus, `Collapse All / Expand All` button, and refreshed Store Screenshots (`sidebar-view.png`, `clean-view.png`, Groq in `dashboard-dark.png`).
- **Completed (`quotadeck` v0.5.2 — Unified Status Bar Toggles & Smart ShortCodes — 2026-12-01)**:
  1. Created shared `statusBarTags.ts` (`resolveStatusBarKey`, `normalizeStatusBarEnabledKeys`, `buildStatusBarTagMap`) used by both `statusBar.ts` and Webview `client.ts`, enabling `Bar` toggles for all pools across all providers (`copilot`, `gemini-cli`, `moonshot`, `siliconflow`, `groq-requests`, `groq-tokens`).
  2. Added automatic multi-pool (`GQ` vs `GQ-R`/`GQ-T`) and collision-safe (`CU`/`CU2`) shortCode resolution plus `quotadeck.statusBarLabels` overrides.
  3. Added `Clean View` toggle in Settings Gear (`⚙`) dropdown (`ViewState.cleanView`) for a minimal charts + percentages-only Dashboard view.
- **Completed (`quotadeck` v0.5.1 — Groq Provider, Collapsible AI Sections & Disconnect Menu — 2026-11-29)**:
  1. Added native `GroqProvider` (`GQ`) parsing `x-ratelimit-*` headers from `POST /openai/v1/chat/completions` (`openai/gpt-oss-120b` + `/models` 404 fallback), `parseDurationToIso()`, and `POST` `body` support in `customProviderRunner.ts`.
  2. Replaced inline `Disconnect` / `Remove` buttons with a compact `...` actions menu, fixed `GitHub Copilot` explicit disconnect persistence (`COPILOT_DISCONNECTED_KEY`), and added collapsible AI provider sections (`collapsedProviders` in `ViewState`).
- **Completed (`quotadeck` v0.5.0 — Smart Refresh v2 & Wave 3 Official Providers — 2026-11-29)**:
  1. Upgraded `pollingPolicy.ts` & `extension.ts` with Focus-Return `60s` cooldown, Depleted (`0%`) skip-until-reset, and Per-Provider Cadence isolation.
  2. Added `MoonshotProvider` (`KM`, `.ai`/`.cn` auto fallback), `SiliconFlowProvider` (`SF`), and `Mistral` / `Fireworks AI` / `Cerebras` rate-limit header presets in `presetCatalog.ts`.
- **Completed (`quotadeck` v0.4.0 — Store Growth, Wave 2 Providers & 1-Click Presets — 2026-11-29)**:
  1. Added `GitHubCopilotProvider` (`CP`, silent VS Code GitHub session + PAT fallback) and `GeminiCliProvider` (`GM`, `~/.gemini/oauth_creds.json` + binary discovery).
  2. Added `presetCatalog.ts` (`LiteLLM Proxy`, `OpenAI Platform Costs`, `Anthropic Admin Usage`, `Groq`, `Together AI`) and extended `customProviderRunner.ts` with HTTP header extraction (`valueSource: 'header'`) and safe UTC date templates.
  3. Added `summaryFormatter.ts` (`Copy Summary` + `quotadeck.copySummary`), passive Dashboard footer (`Rate on Marketplace`, `Rate on Open VSX`, `GitHub` with strict host allowlist), and 4 Store screenshots under `docs/screenshots/quotadeck/`.
  4. Added `quotadeck.statusBarWarnOnWeekly` (default `true`) auto-showing `· W%` + warning highlight when Weekly `<= lowThresholdPct` (`20%`) and a Settings Gear dropdown toggle in Dashboard topbar.
- **Completed (`quotadeck` v0.3.4 — Smart Reload, Insights & Default-Open History — 2026-11-29)**:
  1. Upgraded `pollingPolicy.ts` & `extension.ts` with urgency-tiered Smart Reload (`drop`, `low`, `fast_pace`, `reset_soon <= 2m`) and zero-IPC live countdown (`nextPollAtMs`).
  2. Added `historyInsights.ts` (`shouldRecordHistoryPoint` 30m heartbeat deduplication + `computeHistoryInsights` reset-safe burn rate & delta), expanded `readRecent(2000)` for `7D`/`30D`, and surfaced dual `5h`/`Weekly` pacing in pool tooltips.
  3. Set `Usage History` default-open (`savedState.historyOpen !== false`) and replaced `Open Graph` / `Hide Graph` text with a rotating Chevron SVG icon button.
- **Completed (`quotadeck` v0.3.3 — Store SEO & AEO Metadata — 2026-11-29)**:
  1. Expanded `package.json` `displayName`, `description`, and 30 targeted keywords (`ai-monitor`, `antigravity-monitor`, `claude-limit`, `codex-limit`, etc.).
  2. Updated `README.md` with Quick Facts, Marketplace + Open VSX installation docs, monitor breakdowns, and AEO FAQ answers.
- **Completed (`quotadeck` v0.3.2 — Claude OAuth Recovery & Re-check UX — 2026-11-29)**:
  1. Inspects both macOS Keychain (`Claude Code-credentials`) and `~/.claude/.credentials.json`, selects the newest unexpired token via `pickBestClaudeCredentials()`, and retries the alternate credential store automatically on HTTP `401`.
  2. Distinguishes HTTP `401` (OAuth token rejected) vs `403` (subscription/permission inactive) and clears `cachedSnapshot` on auth/subscription failures.
  3. Prevents manual `Refresh` from coalescing onto a stale in-flight `activeRefreshPromise`, adds focus-based re-check for `unavailable` local providers, and renders a `Re-check` button on `unavailable` local provider cards in the Dashboard.
- **Completed (`quotadeck` v0.3.1 — Smart Reload, Mini Donut & Clean Controls — 2026-11-27)**:
  1. Added Dashboard `Reload: 30s / 1m / 5m / 10m` selector (`#pollIntervalSelect`, min `30s`) + `Smart` toggle (`#smartPollBtn`, `quotadeck.smartPolling`) and live `#updatedAt` status (`Active 1m (Smart)` / `Auto 5m` / `Idle 10m` / `Fixed 30s`).
  2. Implemented `hasQuotaOrBalanceDrop` & `computeSmartPollDelay` (`1m` burst on drop, 3-poll quiet cooldown, then baseline + `1x -> 2x -> 4x` backoff).
  3. Refined UI restraint: minimal borderless `18px` Weekly mini donut rings, chart-only semantic colors, and removed `#limitSortSelect` + `#statusFilterChips`.
  4. Configured `.github/workflows/release.yml` for Visual Studio Marketplace Trusted Publishing (`id-token: write` + `vsce publish --oidc`) and created `.agents/skills/vscode-publishing/SKILL.md`.
- **Planned (Confirmed Specs Ready)**:
  1. `specs/v0.4.0-growth/` (confirmed via `/grill-me` 2026-11-29): Repo-hosted Store screenshots (`< 100 KB` `.vsix`), Wave 2 safe/official providers (`GitHub Copilot` dual auth + `Gemini CLI` pending Phase 0 spike), 1-Click endpoint presets, and zero-popup `Copy Summary` + review footer.
