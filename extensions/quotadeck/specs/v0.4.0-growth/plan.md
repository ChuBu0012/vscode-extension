# Technical Plan — `quotadeck` v0.4.0 (Store Growth, Wave 2 Providers & 1-Click Presets)

## 1. Architecture & Target Module Layout

```text
extensions/quotadeck/
├── .vscodeignore                         # Exclude docs/screenshots or local scripts; keep .vsix < 100 KB
├── package.json                          # Bump 0.4.0, SEO keywords (<= 30), copilot & gemini-cli statusBar docs
├── README.md                             # Embed 4 Store screenshots + Copilot/Gemini CLI + 1-Click Presets FAQ
├── CHANGELOG.md                          # v0.4.0 release notes
├── src/
│   ├── extension.ts                      # Wire CopilotProvider, GeminiCliProvider, copySummary handler, openExternal links
│   ├── types.ts                          # Extend CustomProviderConfig (valueSource, headerName)
│   ├── configValidation.ts               # Validate valueSource, headerName, and safe preset URL templates
│   ├── providers/
│   │   ├── copilotProvider.ts            # [NEW] Silent VS Code GitHub session + SecretStorage PAT fallback
│   │   ├── geminiCliProvider.ts          # [NEW] Non-interactive Gemini CLI discovery + parser
│   │   ├── presetCatalog.ts              # [NEW] 1-Click endpoint definitions (LiteLLM, OpenAI Usage, Anthropic Admin, Groq)
│   │   └── customProviderRunner.ts       # Add HTTP header extraction + dynamic ISO/Unix date template expansion
│   ├── flows/
│   │   ├── providerOnboarding.ts         # Support preset QuickPick -> SecretStorage -> customProviders save
│   │   └── summaryFormatter.ts           # [NEW] Pure privacy-safe Markdown/text summary builder for Copy Summary
│   └── ui/
│       ├── statusBar.ts                  # Support CP / GM shortCodes cleanly alongside existing providers
│       ├── dashboardPanel.ts             # Handle copySummary & openExternal message commands
│       └── webview/client.ts             # Copy Summary button + minimal hairline footer (Marketplace / Open VSX / GitHub)
└── test/
    ├── copilotProvider.test.ts           # [NEW] Dual auth (silent VS Code auth, PAT fallback, 401/403 cache clear)
    ├── geminiCliProvider.test.ts         # [NEW] Binary ENOENT, valid usage parse, timeout fallback
    ├── presetCatalog.test.ts             # [NEW] Preset sanitization, header extraction, date template safety
    └── uiAndExtension.test.ts            # Update for Copy Summary, Footer links, and Preset flows

docs/screenshots/quotadeck/               # [NEW] Repo-hosted high-DPI screenshots (excluded from .vsix)
├── dashboard-dark.png
├── statusbar-tooltip.png
├── add-agent-presets.png
└── dashboard-light.png
```

---

## 2. Phase 0: Mandatory Pre-Coding Verification Spikes

Before writing `copilotProvider.ts` and `geminiCliProvider.ts`, verify live upstream behavior locally so no brittle guesswork enters production:

1. **GitHub Copilot API Spike**:
   - Verify whether `vscode.authentication.getSession('github', ['read:user'], { createIfNone: false })` works in both VS Code and Open VSX forks, and test the exact response structure returned for:
     - VS Code GitHub session token (`copilot_internal/user` quota/snapshots fields if available).
     - Fine-grained GitHub PAT (`GET /users/{username}/settings/billing/premium_request/usage` or seat entitlement endpoint).
   - Fallback contingency: If `copilot_internal/user` does not work cleanly with standard OAuth `read:user` tokens or PATs, document exact required PAT scopes cleanly in `+ Add Agent` and `README.md`.
2. **Gemini CLI Spike**:
   - Inspect installed `gemini` CLI flags (`gemini --help`, `~/.gemini/`) to verify whether a deterministic, non-interactive JSON/text usage command exists without launching a persistent TUI.
   - If Gemini CLI lacks a stable usage quota command at implementation time, ship `GeminiCliProvider` with clean discovery/fallback or feature-flag it until stable so it never stalls Extension Host startup.

---

## 3. Detailed Technical Design

### 3.1 Dual Auth Flow for GitHub Copilot (`copilotProvider.ts`)
- Inject `getVscodeGitHubSession?: (interactive: boolean) => Promise<string | undefined>` and `secretStore: SecretStore` for unit testing.
- Resolution order inside `fetchSnapshot`:
  1. Check `secretStore.get('quotadeck.key.copilot')` (explicit PAT configured by user — works everywhere, including Cursor/Antigravity).
  2. If empty, attempt `getVscodeGitHubSession(false)` (`createIfNone: false` — strictly silent!).
  3. If neither returns a token → `status: 'not_connected'`, `requiresConnect: true`, skipped in background auto-polling via `skippedLocalProviderIds` until user interacts via `+ Add Agent` / `Re-check`.
  4. On HTTP `401`/`403`: clear `cachedSnapshot = null`, return `status: 'unavailable'` with explicit scope/subscription message and `Re-check` / `Connect Token`.
- Interactive connect flow (`providerOnboarding.ts`):
  - Selecting `GitHub Copilot` in `+ Add Agent` offers:
    1. `Use VS Code GitHub Sign-In` (only when `vscode.authentication` registers `'github'`, triggers `createIfNone: true`).
    2. `Enter GitHub Personal Access Token (PAT)` (works in Cursor, Windsurf, Antigravity, VS Code).

### 3.2 `CustomProviderConfig` Extensions for 1-Click Presets (`customProviderRunner.ts`)
- Extend `CustomProviderConfig`:
  - `valueSource?: 'body' | 'header'` (default `'body'`).
  - `headerName?: string` (used when `valueSource === 'header'`, case-insensitive HTTP header lookup + optional `limitHeaderName` or `budgetCapUsd` to compute `% remaining`).
- Safe URL Template Expansion (`expandSafeUrlTemplates(url, now = new Date())`):
  - Strictly whitelist:
    - `{{TODAY_ISO}}` → `YYYY-MM-DD`
    - `{{TOMORROW_ISO}}` → `YYYY-MM-DD` (`+1d`)
    - `{{MONTH_START_ISO}}` → `YYYY-MM-01`
    - `{{MONTH_START_UNIX}}` → Unix timestamp (seconds) for first day of current UTC month
  - Validate final expanded URL with existing `isAllowedCustomHttpUrl()` before `fetch()`.
- Preset Onboarding (`presetCatalog.ts` + `providerOnboarding.ts`):
  - Choosing **`Preset API / Gateway`** shows QuickPick (`LiteLLM Proxy`, `OpenAI Platform Usage`, `Anthropic Admin Usage`, `Groq Rate Limit`, `Together AI`).
  - Prompt only for preset-specific variables (e.g., Base URL for self-hosted LiteLLM, Budget Cap `$` optional, and `API Key` stored in `SecretStorage`). Zero raw JSONPath typing needed for standard setups.

### 3.3 Passive Share & Review UX (`summaryFormatter.ts` + `dashboardPanel.ts`)
- `formatQuotaSummary(snapshots, displayMode, now)` in `src/flows/summaryFormatter.ts`:
  - Outputs compact lines for `status === 'live'` providers only, e.g.:
    ```text
    QuotaDeck Snapshot (14:30)
    - Antigravity · Gemini Models: 85% left (Weekly 64% · Resets in 2h 15m)
    - Claude Code · Claude (Pro): 72% left (Weekly 88% · Resets in 1h 40m)
    ```
  - Strictly never includes `note` strings that might echo config paths, custom URLs, headers, or `secretKey` IDs.
- Dashboard Webview footer (`client.ts` & styles):
  - Compact 1-line utility bar at bottom (`Copy Summary` button + subtle external links `Rate on Marketplace` | `Rate on Open VSX` | `GitHub`).
  - Handle `{ command: 'openExternal', url }` safely on Extension Host with an explicit hostname allowlist (`marketplace.visualstudio.com`, `open-vsx.org`, `github.com`) before calling `vscode.env.openExternal(vscode.Uri.parse(url))`!

### 3.4 Store Conversion Screenshot Pipeline
- Create a standalone, repeatable screenshot script or clean HTML capture setup using headless Chromium / Playwright (in repo `scripts/` — never shipped in `.vsix`, excluded in `.vscodeignore`) rendering `dashboardPanel` HTML/CSS + realistic sanitized mock payloads (covering Dark Hero, Light Theme, Status Bar + Tooltip mockup, `+ Add Agent` Presets).
- Output crisp `2x` Retina PNGs (`1280x800` / appropriate aspect) into `docs/screenshots/quotadeck/`.
- Verify rendered image URLs resolve properly in `README.md` before tagging `v0.4.0`.

---

## 4. Verification Plan
- `bunx tsc --noEmit` & `bunx tsc -p src/ui/webview/tsconfig.json --noEmit`
- `bun test` covering all existing 55 tests + new tests for:
  - `copilotProvider.test.ts` (silent session, PAT fallback, `401`/`403` cache clearing)
  - `geminiCliProvider.test.ts` (`ENOENT`, parse, error fallback)
  - `presetCatalog.test.ts` (body vs header extraction, date template safety, prototype guard)
  - `summaryFormatter` & `openExternal` allowlist in `uiAndExtension.test.ts`
- `bun run package` → assert `quotadeck-0.4.0.vsix` size `< 100 KB` and zero secrets/screenshots bundled inside `.vsix`.
- Local install smoke check: `code --install-extension quotadeck-0.4.0.vsix --force`.
