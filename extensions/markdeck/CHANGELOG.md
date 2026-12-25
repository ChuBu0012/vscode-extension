# Changelog

All notable changes to **MarkDeck — Markdown & Mermaid Preview** are documented here.

## [0.2.0] - 2026-12-25

### Added
- **`Aa` Reading Popover** consolidating Theme Preset (`Native` / `GitHub` / `Editorial`), Reading Width (`Normal` / `Wide`), and Font Size controls (`A-` / `A+` / `Reset`, `12–22px` in `0.5px` steps).
- **Font Size Shortcuts** inside the preview Webview: `Cmd+=` / `Cmd+-` / `Cmd+0` (`Ctrl` on Windows/Linux), backed by the new `markdeck.fontSize` setting and carried into Self-Contained HTML exports.
- **Smart Hybrid State Persistence**: per-file scroll position and TOC open/closed state stored in `workspaceState` (LRU capped at 100 files), plus global theme, reading width, and font size in `globalState`.
- **Document Stats in TOC Drawer**: Thai + English word count and estimated reading time using native `Intl.Segmenter('th', { granularity: 'word' })`, excluding frontmatter, fenced code blocks, Mermaid diagrams, and display math.

### Changed
- Redesigned the extension marketplace icon as a full-bleed `#0e1726` square with a bold connected tricolor `M` matching the QuotaDeck monorepo palette.
- Added `examples/*.html` to `.vscodeignore` to keep exported sample files out of the `.vsix` package (`1.72 MB`).

## [0.1.0] - 2026-12-25

### Added
- Standalone Custom Webview Markdown Preview (`MarkDeck`) with offline-bundled **Mermaid v11** (content-hash SVG cache + True Vector Zoom/Pan Fullscreen Lightbox + Copy SVG / Save PNG / Source toggle).
- Offline **KaTeX** math (`$...$` inline and `$$...$$` display) with bundled `.woff2` fonts.
- Synchronous **Highlight.js** code blocks with optional filename headers and Copy button.
- Full GFM & Extended Markdown support: Tables, Interactive Task Lists, Footnotes, Definition Lists, Abbreviations, Sub/Sup, `==Highlight==`, Emoji shortcodes, GitHub Alerts, Admonitions (`:::info`, `:::details`), and YAML/TOML Frontmatter cards.
- Collapsible TOC drawer, Bidirectional Scroll Sync (`data-line`), Pin/Lock multi-preview tabs, Double-click jump to source line, and Workspace-Trust-gated sandboxed `<iframe>` allowlist with double-layer sanitization (`DOMPurify` + host sanitizer + strict CSP nonces).
- Custom light/dark Editor Title Bar SVG icons, right-click menus in Explorer/Tab/Editor, **Open Preview in New Tab** (`Cmd+K Shift+M`, `markdeck.openInNewTab`), and Self-Contained HTML / Print-to-PDF export.
- Comprehensive feature showcase document (`examples/showcase.md`).
