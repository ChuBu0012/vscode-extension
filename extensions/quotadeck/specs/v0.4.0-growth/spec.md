# Specification — `quotadeck` v0.4.0 (Store Growth, Wave 2 Providers & 1-Click Presets)

> **Target Version**: `0.4.0` (Stable SemVer Release)
> **Baseline**: `0.3.3` (Published on Visual Studio Marketplace & Open VSX as `pornput-s.quotadeck`)
> **Alignment Source**: Decisions finalized via `/grill-me` on 2026-11-29

---

## 1. Objectives & Success Criteria

Drive organic **Visual Studio Marketplace** and **Open VSX** installs, improve visitor-to-install conversion, and expand high-search-intent provider coverage without compromising QuotaDeck's core UX and privacy invariants:

1. **Store Conversion Visuals**: Visitors on Marketplace, Open VSX, and GitHub see crisp, high-DPI screenshots of the Dashboard (Dark & Light), Status Bar + Tooltip, and `+ Add Agent` presets directly in `README.md`, while keeping `.vsix` bundle size **`< 100 KB`**.
2. **Wave 2 Safe & Official Providers**: Support **GitHub Copilot** (dual auth: silent VS Code GitHub session + PAT fallback) and **Gemini CLI** without fragile private SQLite/cookie scraping.
3. **1-Click Endpoint Presets**: Lower onboarding friction for popular LLM gateways and API platforms (**LiteLLM**, **OpenAI Platform Usage**, **Anthropic Admin**, **Groq / Rate-Limit Header endpoints**) without manual JSONPath typing.
4. **Zero-Popup Viral & Review Hooks**: Provide passive **Copy Summary** sharing and subtle Dashboard footer review links with **zero modal popups**, **zero telemetry**, and **zero secret exposure**.

---

## 2. Scope Boundaries

### In Scope
- Reproducible store screenshots hosted in-repo and linked cleanly from `extensions/quotadeck/README.md`.
- Native `GitHubCopilotProvider` (`copilot`) and `GeminiCliProvider` (`gemini-cli`).
- Preset catalog integrated into `providerOnboarding.ts` (`+ Add Agent` flow) + header/date template extensions on `CustomProviderConfig`.
- Dashboard passive footer (`Rate on Marketplace`, `Rate on Open VSX`, `GitHub`) and `Copy Summary` button (`quotadeck.copySummary` / Webview message).
- Store `package.json` SEO keyword refresh (strictly `<= 30` keywords) reflecting Wave 2 additions.

### Intentionally Out of Scope
- Reverse-engineering internal Cursor / Windsurf SQLite state databases (`state.vscdb`) or private browser cookies.
- Background telemetry, usage analytics pings, or scheduled VS Code notification toast popups ("Please rate us!").
- Heavyweight local `.jsonl` log parsers (deferred to a separate future analytics track).

---

## 3. Functional Requirements

### FR-1: Store Conversion Assets (Tiny `.vsix`)
- **FR-1.1 Image Set**: Produce 4 crisp screenshots matching the current `v0.3.x` Swiss-grid UI (`Design.md`):
  1. `dashboard-dark.png` — Main Dashboard Dark theme (5h/Weekly bars, Mini Donuts, Smart reload controls, Usage History).
  2. `statusbar-tooltip.png` — Bottom Status Bar items alongside rich Markdown hover tooltip with ASCII progress bars and reset countdowns.
  3. `add-agent-presets.png` — `+ Add Agent` QuickPick showing native tools, Copilot, and 1-Click Endpoint Presets.
  4. `dashboard-light.png` — Dashboard Light theme parity.
- **FR-1.2 Hosting & Packaging Hygiene**:
  - Store assets under `docs/screenshots/quotadeck/` (or `extensions/quotadeck/assets/screenshots/`) and exclude from `.vsix` in `extensions/quotadeck/.vscodeignore` so `.vsix` stays `< 100 KB`.
  - Reference images in `extensions/quotadeck/README.md` using verified `https://raw.githubusercontent.com/ChuBu0012/vscode-extension/main/...` URLs (so both Visual Studio Marketplace and Open VSX render them reliably on first load).

### FR-2: Wave 2 Native Providers (`Safe & Official First`)

#### FR-2.1 GitHub Copilot (`copilot`)
- **FR-2.1.1 Dual Auth Discovery**:
  - Attempt VS Code built-in auth silently on background polls: `vscode.authentication.getSession('github', ['read:user'], { createIfNone: false })`. Never invoke `{ createIfNone: true }` automatically on startup or timer ticks.
  - Only invoke interactive GitHub sign-in prompt if the user explicitly selects **Connect GitHub Copilot** in `+ Add Agent` (optional prompt, or offer PAT entry).
  - Check `SecretStorage` (`quotadeck.key.copilot`) as fallback/override for Open VSX forks (Cursor, Antigravity, Windsurf, VSCodium) where built-in GitHub Copilot auth scopes may be absent.
- **FR-2.1.2 Quota Endpoint & Degradation**:
  - Query verified GitHub Copilot user entitlement/quota endpoint (`10s` `AbortController` timeout). *(Must pass Phase 0 schema spike against real GitHub account before hardcoding response fields.)*
  - If neither VS Code GitHub session nor `SecretStorage` PAT exists → return `status: 'not_connected'` (`skippedLocalProviderIds` behavior or quiet non-intrusive row).
  - If HTTP `401`/`403` (missing Copilot subscription or insufficient token scope) → clear cached snapshot, return `status: 'unavailable'` with clear actionable note (e.g., missing Copilot plan or scope, plus `Re-check` / `Connect Token`).
  - Transient `5xx`/network failure → fall back to last cached snapshot.

#### FR-2.2 Gemini CLI (`gemini-cli`)
- **FR-2.2.1 Silent Local Discovery**:
  - Check if `gemini` binary exists on `PATH` (cross-platform `.cmd`/`.exe` resolution, `windowsHide: true`, bounded timeout) or valid local auth state under `~/.gemini`.
  - If not installed / not authenticated → return `status: 'not_connected'` and skip background polling (`skippedLocalProviderIds`).
- **FR-2.2.2 Quota Extraction**:
  - Parse verified non-interactive CLI usage/quota command output into `ModelPoolSnapshot` (`5h`/`daily`/`reset`). *(Must pass Phase 0 CLI output verification; if upstream Gemini CLI exposes no deterministic non-interactive quota output, keep discovery cleanly gated behind an explicit capability flag rather than fragile TTY scraping.)*

### FR-3: 1-Click Custom Endpoint Presets
- **FR-3.1 Preset Catalog (`src/providers/presetCatalog.ts`)**:
  - Built-in templates accessible from **`+ Add Agent -> Preset Template`**:
    1. **LiteLLM Proxy** (`/key/info`, Bearer `{{SECRET}}`, `balance_usd`, `info.max_budget` / `info.spend`).
    2. **OpenAI Platform Usage / Costs** (requires Organization Admin Key, supports dynamic date placeholder).
    3. **Anthropic Admin Usage** (`x-api-key: {{SECRET}}`, `anthropic-version: 2023-06-01`, dynamic date placeholder).
    4. **Rate-Limit Header Gateway (Groq / Together / Custom)** (extracts numeric quota from HTTP response headers).
- **FR-3.2 Safe Schema Extensions (`CustomProviderConfig` & `customProviderRunner.ts`)**:
  - Optional `valueSource?: 'body' | 'header'` (default `'body'`) + `headerName?: string` (lowercase normalized header lookup).
  - Optional safe URL template variables (`{{TODAY_ISO}}`, `{{MONTH_START_ISO}}`, `{{MONTH_START_UNIX}}`) evaluated at fetch time without eval/code execution.
  - All presets produce clean sanitized `CustomProviderConfig` entries stored in `quotadeck.customProviders`, with credentials stored exclusively in `vscode.SecretStorage` (`quotadeck.secret.<id>`).

### FR-4: Zero-Popup Passive Share & Review UX
- **FR-4.1 Copy Summary (`Copy Summary`)**:
  - Compact action button in Dashboard header/footer posting `{ command: 'copySummary' }`.
  - Extension Host formats a clean monospace/Markdown summary of `live` providers (`Provider: XX% left / $Y.YY · Resets ...`) with **zero credentials, API keys, endpoints, or local file paths**, copies via `vscode.env.clipboard.writeText(...)`, and reports completion via existing `actionDone` + subtle status message (`QuotaDeck: Copied summary to clipboard`).
- **FR-4.2 Subtle Store & Community Footer**:
  - Minimal 1-line hairline footer at the bottom of the Dashboard with external links:
    - `Rate on VS Marketplace` (`https://marketplace.visualstudio.com/items?itemName=pornput-s.quotadeck&ssr=false#review-details`)
    - `Rate on Open VSX` (`https://open-vsx.org/extension/pornput-s/quotadeck`)
    - `Feedback / GitHub` (`https://github.com/ChuBu0012/vscode-extension/issues`)
  - Strictly passive: never triggers modal dialogs, notification toasts, or tracking beacons.

### FR-5: Marketplace SEO Refresh
- Update `package.json` `keywords` (keeping `<= 30` total) to include `copilot`, `github-copilot`, `gemini-cli`, `litellm`, while preserving core high-volume terms (`ai-monitor`, `antigravity-monitor`, `claude-limit`, `codex-limit`, `openrouter`, `deepseek`, `cline`).
- Ensure `quotadeck.statusBarProviders` documentation in `package.json` and `README.md` covers `'copilot'` (`CP`) and `'gemini-cli'` (`GM`).

---

## 4. Non-Functional Requirements & Guardrails
- **NFR-1 Zero Notification Spam**: Never add `showInformationMessage` popups for reviews, auth failures, or background checks.
- **NFR-2 Zero Telemetry**: `0` external analytics endpoints; review links use standard `<a href>` / `vscode.env.openExternal` only when clicked by the user.
- **NFR-3 Non-Blocking Host**: All CLI and HTTP checks run asynchronously with `<= 10s–15s` timeouts (`windowsHide: true`).
- **NFR-4 Strict Security**: `https://` or `localhost`-only HTTP validation, prototype-pollution guard in `extractJsonPath`, CSP `default-src 'none'` with per-panel nonce in Webview, HTML escaping on all preset names/notes/links.
- **NFR-5 Clean Disposal & Bundle Ceiling**: Every command/listener pushed to `context.subscriptions`; `.vsix` stays `< 100 KB`.
