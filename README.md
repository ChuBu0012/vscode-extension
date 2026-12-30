# vscode-extension

A Visual Studio Code and Open VSX extensions monorepo powered by Bun, TypeScript, esbuild, and Biome.

## Extensions

### 1. [QuotaDeck — AI Usage & Limit Monitor](extensions/quotadeck/README.md) (`pornput-s.quotadeck`)
Tracks real-time 5-hour/weekly AI coding rate limits, RPD/TPM windows, and API credit balances across **Antigravity**, **Claude Code**, **Codex**, **GitHub Copilot**, **Gemini CLI**, **OpenRouter**, **DeepSeek**, **Cline / ClinePass**, **Moonshot / Kimi**, **SiliconFlow**, **Groq**, and custom HTTP/CLI endpoints + 1-Click presets in the VS Code Status Bar, Activity Bar Sidebar, and Dashboard Webview.

- Registries: [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=pornput-s.quotadeck) | [Open VSX](https://open-vsx.org/extension/pornput-s/quotadeck)
- Docs: [extensions/quotadeck/README.md](extensions/quotadeck/README.md) | [CHANGELOG.md](extensions/quotadeck/CHANGELOG.md)

### 2. [MDDeck — Rich Docs, Math & Mermaid Studio](extensions/mddeck/README.md) (`pornput-s.mddeck`)
Standalone, offline-first Markdown preview for technical specs and READMEs with bundled **Mermaid v11** (content-hash SVG cache + Zoom/Pan Vector Lightbox), offline **KaTeX** math, **Highlight.js** code blocks (`{1,3-5}` line highlight, Wrap, Copy), GFM Alerts, Frontmatter cards, Collapsible TOC with Thai+English stats, Bidirectional Scroll Sync, worker-thread rendering for large documents, and Self-Contained HTML export.

- Registries: [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=pornput-s.mddeck) | [Open VSX](https://open-vsx.org/extension/pornput-s/mddeck)
- Docs: [extensions/mddeck/README.md](extensions/mddeck/README.md) | [CHANGELOG.md](extensions/mddeck/CHANGELOG.md)

### 3. [Starter Extension](extensions/starter-extension/README.md)
Minimal TypeScript + esbuild extension boilerplate for scaffolding new extensions.

- AI / Answer Engine Index: [llms.txt](llms.txt) | [llms-full.txt](llms-full.txt)

## Repository Structure

```text
.
├── AGENTS.md                        # Monorepo invariants & extension engineering rules
├── Design.md                        # Minimalist Structural Grid UI/UX design system
├── biome.json                       # Shared Biome linter & formatter config
├── llms.txt                         # Answer Engine Optimization index
├── llms-full.txt                    # Full machine-readable reference for LLMs & agents
├── .github/workflows/               # CI (lint/typecheck/test/vsix) & unified OIDC release
├── docs/
│   └── screenshots/
│       ├── quotadeck/               # Store screenshots for QuotaDeck
│       └── mddeck/                  # Store screenshots for MDDeck
├── extensions/
│   ├── quotadeck/                   # QuotaDeck — AI Usage & Limit Monitor
│   ├── mddeck/                      # MDDeck — Rich Docs, Math & Mermaid Studio
│   └── starter-extension/           # Minimal baseline extension template
├── scripts/
│   ├── capture-quotadeck-screenshots.mjs
│   ├── capture-mddeck-screenshots.mjs
│   └── reinstall-extensions.sh
├── package.json                     # Bun monorepo workspace scripts
└── tsconfig.base.json               # Shared strict TypeScript configuration
```

## Development

### Prerequisites
- [Bun](https://bun.sh/) (`>= 1.0`)
- Visual Studio Code `^1.90.0` (or Cursor / Windsurf / Antigravity)

### Common Commands

```bash
# Install workspace dependencies
bun install

# Lint, typecheck, and run all tests across the monorepo
bun run lint
bun run typecheck
bun run test

# Bundle all extensions with esbuild
bun run compile

# Package a single extension into a .vsix archive
bun run --cwd extensions/quotadeck package
bun run --cwd extensions/mddeck package

# Regenerate store screenshots (requires local Google Chrome)
bun run screenshots:quotadeck
bun run screenshots:mddeck

# Rebuild and reinstall all extensions locally into VS Code / Antigravity
bun run reinstall
```
