# Project Memory — VS Code Extensions Monorepo

## Purpose & Goal
Build high-craft, offline-first and zero-telemetry Visual Studio Code / Open VSX extensions for developer workflows, packaged cleanly via `.vsix` and published to Visual Studio Marketplace and Open VSX under publisher `pornput-s`.

## Architecture & Stack
- **Architecture**: Monorepo with Bun workspaces (`extensions/*`).
- **Package Manager**: Bun (`bun` v1.3.1).
- **Runtime / Bundler**: TypeScript (ES2022 / Node16) + esbuild.
- **Code Quality**: Biome (`@biomejs/biome`) + strict `tsc --noEmit` (both extension host and webview tsconfigs) + Bun unit/integration tests.
- **Packaging & CI**: `@vscode/vsce` producing `.vsix` artifacts; GitHub Actions `ci.yml` (Biome lint + typecheck + test + VSIX) and unified `release.yml` (tag-vs-`package.json` version guard + Open VSX + Marketplace OIDC).
- **Publisher**: `pornput-s` (`author`: `pornput.s`).

## Active Extensions
1. **`quotadeck`** (`QuotaDeck — AI Usage & Limit Monitor`, v0.8.0):
   - Monitors exact rate limits and credit balances across **Antigravity**, **Claude Code**, **Codex**, **GitHub Copilot**, **Gemini CLI**, **OpenRouter**, **DeepSeek**, **Cline / ClinePass**, **Moonshot / Kimi**, **SiliconFlow**, **Groq** (manual-first 1-token probe with opt-in `quotadeck.groqAutoProbe` and accurate `RPD`/`TPM` window model), and custom HTTP/CLI providers + 1-Click presets.
   - **Security**: `capabilities.untrustedWorkspaces`, `"scope": "application"` + `inspect().globalValue` for `customProviders`, `groqProbeModel`, and `groqAutoProbe`; strict `quotadeck.secret.*` secret namespace; `shell: false` + safe CLI command validation.
   - **Stability & Architecture**: Atomic cross-window poll lease (`fs.open(..., 'wx')`), `QuotaMonitorService` coordinator, shared `webviewMessageRouter.ts` between `DashboardPanel` and `SidebarViewProvider`, and modular Vanilla TS Webview (`types.ts`, `utils.ts`, `historyChart.ts`, `providerCards.ts`, `client.ts`) using single root event delegation.
   - **UX**: Inline Single-Pool cards (zero duplicate title/`%`), Multi-Pool cards hiding header `%` when expanded and displaying `Min %` (Bottleneck) when collapsed, zero-entropy `Exact` suppressed (pills only for `Cached`/`Manual`/`Est.`), compact non-truncating header (`13:45 · Active 1m (fast) · Next 53s`), Tiered Calm Status Bar (`CL 16%!` subtle inline indicator when healthy fallbacks exist; warning background only on `0%` Depleted or all displayed low) + aligned Markdown table tooltip, and Clean View preserving `Resets`.
2. **`mddeck`** (`MDDeck — Rich Docs, Math & Mermaid Studio`, v0.4.0):
   - Standalone offline-first Custom Webview Markdown preview (`Cmd+K M` / `Cmd+K Shift+M`) with Mermaid v11 (hash cache + Unified Zoom/Pan Lightbox), offline KaTeX math, GFM + Extended Markdown, Frontmatter cards, Highlight.js code blocks (`{1,3-5}`, Wrap, Copy), Bidirectional Scroll Sync, Collapsible TOC with Thai+English word stats, `WebviewPanelSerializer`, and Self-Contained HTML export with base64 local image inlining.
   - **Security**: `capabilities.untrustedWorkspaces`, `"scope": "application"` + `inspect().globalValue` on `trustedIframeHosts`, Workspace-Trust-gated `customCss`/`customCssPath` with lexical + `realpath` workspace containment, path-traversal-guarded `handleOpenLink`, hardened host sanitizer (self-closing/unclosed iframes, forms, entity-obfuscated URLs, export-side sanitization), and auto-cleanup of stale `mddeck-print-*.html` temp files.
   - **Performance**: Curated `highlight.js` (~46 core developer languages) + deduplicated shared `dist/renderEngine.js` (reducing `dist/extension.js` from 1.6 MB → **39 KB**), adaptive typing debounce, and `worker_threads` offloading (`dist/renderWorker.js`) for documents `> 50 KB`.
   - **UX & Store Readiness**: Crisp stroke-1.6 SVG icons in Topbar and Lightbox, accessible `Tab`/`Shift+Tab` Focus Trap with focus restoration in Lightbox modal, debounced resize Gantt decluttering, global User Settings scope notice in `Aa` popover, polished `@media print`, 5 test suites (31 tests), and 4 automated Store Screenshots in `docs/screenshots/mddeck/`.
3. **`starter-extension`**: Minimal baseline extension template (`publisher: "pornput-s"`).

## Recent Milestone (2026-12-29 — Full UX, Security, Architecture & Monorepo Overhaul)
- **Phase 1 (Security & Stability)**: Closed P0 workspace-settings RCE / Secret Exfiltration in QuotaDeck and untrusted CSS/iframe/link/sanitizer gaps in MDDeck; replaced TOCTOU poll lease with `wx` atomic lock; fixed Groq `RPD`/`TPM` window semantics + manual-first probe policy; added MDDeck temp print file sweep/cleanup.
- **Phase 2 (QuotaDeck UX & Architecture)**: Redesigned cards (inline single-pool, multi-pool collapse Min, zero-entropy `Exact` removal), Tiered Calm Status Bar + Markdown table tooltip, Clean View preserving resets, compact non-truncating header; extracted `QuotaMonitorService`, shared `webviewMessageRouter.ts`, and modular Vanilla TS Webview with root event delegation; mocked `activate()` test (6.2s → 6ms; 101 tests pass).
- **Phase 3 (MDDeck Bundle, Worker, UX & Tests)**: Cut `dist/extension.js` from 1.6 MB to 39 KB via curated `hljs` + shared `renderEngine.js`; added `worker_threads` rendering for >50 KB docs; added SVG icons, Lightbox focus trap, `@media print` polish, 4 Store Screenshots, and expanded tests to 5 files (31 tests pass).
- **Phase 4 (Monorepo Tooling, CI & Docs Sync)**: Installed Biome + root scripts (`lint`, `typecheck`, `test`), upgraded `ci.yml` and `release.yml` (tag-vs-version guard + exact VSIX path), and synced Publisher ID (`pornput-s`), `README.md`, `Design.md`, `llms.txt`, `llms-full.txt`, and `AGENTS.md`.
