# Changelog

All notable changes to **MDDeck — Rich Docs, Math & Mermaid Studio** are documented here.

## [0.3.1] - 2026-12-27

### Fixed
- **Mermaid Gantt X-Axis & Dark Contrast**: Set clean default `axisFormat: '%b %d'`, added automatic tick-label collision decluttering (`declutterGanttTicks` on render, resize, and width toggle) to eliminate overlapping date labels, and improved Dark/High-Contrast text readability for outside task labels and axis ticks.

## [0.3.0] - 2026-12-27

### Added
- **Webview Tab Restoration (`WebviewPanelSerializer`)**: Open MDDeck preview tabs (both active and pinned) now restore automatically across VS Code reloads and restarts via `onWebviewPanel:mddeck.preview`.
- **LaTeX `\(...\)` & `\[...\]` Math Support**: Full parity with AI-generated Markdown math alongside `$...$` and `$$...$$`.
- **Unified Lightbox (Mermaid + Images)**: Click any non-linked content image (`>= 48px`) to zoom and pan with alt caption and dimensions; upgraded Lightbox with **Zoom-to-Cursor** and keyboard shortcuts (`+`, `-`, `0`, `S`, `Esc`).
- **Quiet Ergonomics**:
  - Compact 1-click **`Source`** button next to the filename in a responsive `1px` topbar.
  - Hover-only `#` heading anchor copy button beside `H1–H6`.
  - **`Copy as Rich Text`** in the `Export` menu (`text/html` + `text/plain` for Google Docs, Notion, Slack, and Email).
  - Per-block code **`Wrap`** toggle (`mddeck.codeWordWrap`, default `false`) and fence line highlighting (e.g. ```` ```ts {1,3-5} ````).
- **Deep Relative Anchor Links**: Relative links like `./other.md#heading` now open the target file and scroll directly to `#heading`.
- **Silent Diagnostic Logging**: Added dedicated `MDDeck` Output Channel (`Output -> MDDeck`) for non-intrusive troubleshooting with zero unsolicited popups.

### Fixed & Improved
- **Single Source of Truth for Settings ↔ `Aa` Popover**: Adjusting Theme, Reading Width, or Font Size in `Aa` updates VS Code User Settings directly (`ConfigurationTarget.Global`), keeping Settings UI, VS Code Settings Sync, and all open previews 100% synchronized.
- **Offline Local Image Embedding in HTML Export**: Self-Contained HTML export now embeds local images as base64 `data:` URIs (up to `5 MB` per image) and guards custom CSS against `</style>` breakout.
- **Non-blocking & 60fps Performance**: Cached `MarkdownIt` singleton across renders, migrated Extension Host file I/O to async `fs.promises`, added `FileSystemWatcher` for live `mddeck.customCssPath` reloads, and cached `[data-line]` scroll-sync anchor offsets to eliminate per-frame layout thrashing.
- **Untitled & Read-Only Safety**: Handled `untitled:` buffers safely for export/links and automatically disabled task checkboxes on read-only document schemes (`git:` diffs).
- **Modular Webview & Accessibility**: Split webview runtime into focused modules (`mermaidRenderer`, `lightbox`, `scrollSync`, `toc`, `utils`, `client`), added `:focus-visible` outlines and `prefers-reduced-motion` support.

## [0.2.0] - 2026-12-25

### Added
- **`Aa` Reading Popover** consolidating Theme Preset (`Native` / `GitHub` / `Editorial`), Reading Width (`Normal` / `Wide`), and Font Size controls (`A-` / `A+` / `Reset`, `12–22px` in `0.5px` steps).
- **Font Size Shortcuts** inside the preview Webview: `Cmd+=` / `Cmd+-` / `Cmd+0` (`Ctrl` on Windows/Linux), backed by the new `mddeck.fontSize` setting and carried into Self-Contained HTML exports.
- **Smart Hybrid State Persistence**: per-file scroll position and TOC open/closed state stored in `workspaceState` (LRU capped at 100 files), plus global theme, reading width, and font size in `globalState`.
- **Document Stats in TOC Drawer**: Thai + English word count and estimated reading time using native `Intl.Segmenter('th', { granularity: 'word' })`, excluding frontmatter, fenced code blocks, Mermaid diagrams, and display math.

### Changed
- Redesigned the extension marketplace icon as a full-bleed `#0e1726` square with a bold connected tricolor `M` matching the QuotaDeck monorepo palette.
- Added `examples/*.html` to `.vscodeignore` to keep exported sample files out of the `.vsix` package (`1.72 MB`).

## [0.1.0] - 2026-12-25

### Added
- Standalone Custom Webview Markdown Preview (`MDDeck`) with offline-bundled **Mermaid v11** (content-hash SVG cache + True Vector Zoom/Pan Fullscreen Lightbox + Copy SVG / Save PNG / Source toggle).
- Offline **KaTeX** math (`$...$` inline and `$$...$$` display) with bundled `.woff2` fonts.
- Synchronous **Highlight.js** code blocks with optional filename headers and Copy button.
- Full GFM & Extended Markdown support: Tables, Interactive Task Lists, Footnotes, Definition Lists, Abbreviations, Sub/Sup, `==Highlight==`, Emoji shortcodes, GitHub Alerts, Admonitions (`:::info`, `:::details`), and YAML/TOML Frontmatter cards.
- Collapsible TOC drawer, Bidirectional Scroll Sync (`data-line`), Pin/Lock multi-preview tabs, Double-click jump to source line, and Workspace-Trust-gated sandboxed `<iframe>` allowlist with double-layer sanitization (`DOMPurify` + host sanitizer + strict CSP nonces).
- Custom light/dark Editor Title Bar SVG icons, right-click menus in Explorer/Tab/Editor, **Open Preview in New Tab** (`Cmd+K Shift+M`, `mddeck.openInNewTab`), and Self-Contained HTML / Print-to-PDF export.
- Comprehensive feature showcase document (`examples/showcase.md`).
