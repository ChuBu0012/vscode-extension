# MDDeck — Rich Docs, Math & Mermaid Studio

Standalone, offline-first Markdown preview for Visual Studio Code built for technical specs, READMEs, and documentation workflows.

## Screenshots

| Dark Preview + TOC Drawer | Light Editorial (KaTeX Math & Code) |
| --- | --- |
| ![MDDeck Dark Preview](https://raw.githubusercontent.com/ChuBu0012/vscode-extension/main/docs/screenshots/mddeck/preview-dark.png) | ![MDDeck Light Editorial](https://raw.githubusercontent.com/ChuBu0012/vscode-extension/main/docs/screenshots/mddeck/preview-light-editorial.png) |

| Mermaid Vector Lightbox (Zoom / Pan / PNG) | Global Reader Settings (`Aa` Popover) |
| --- | --- |
| ![MDDeck Mermaid Lightbox](https://raw.githubusercontent.com/ChuBu0012/vscode-extension/main/docs/screenshots/mddeck/mermaid-lightbox.png) | ![MDDeck Reader Popover](https://raw.githubusercontent.com/ChuBu0012/vscode-extension/main/docs/screenshots/mddeck/reader-popover.png) |

## Key Capabilities

- **Full GFM & Extended Markdown**: Tables, Task Lists, Footnotes, Definition Lists, Abbreviations, Subscript/Superscript (`~sub~`, `^sup^`), Highlight (`==mark==`), Emoji shortcodes, GitHub Alerts (`> [!NOTE]` / `TIP` / `IMPORTANT` / `WARNING` / `CAUTION`), Admonitions (`:::info`, `:::details`), and YAML/TOML Frontmatter cards.
- **Offline Mermaid Diagrams & Image Lightbox**: Bundled Mermaid v11 runtime with automatic Light/Dark theme sync, content-hash SVG caching (no flicker while typing prose), non-blocking syntax error cards, and a **Unified Lightbox** supporting both Mermaid diagrams (true vector Zoom/Pan, Copy SVG, Save PNG, Source toggle) and Markdown images (`>= 48px`) with Zoom-to-Cursor and keyboard shortcuts (`+`, `-`, `0`, `S`, `Esc`).
- **Offline KaTeX Math**: Inline `$...$` / `\(...\)` and display `$$...$$` / `\[...\]` LaTeX math rendered synchronously with bundled `.woff2` fonts.
- **Fast Syntax Highlighting**: Synchronous Highlight.js code blocks with language/filename headers, line highlighting (```` ```ts {1,3-5} ````), per-block `Wrap` toggle, and one-click Copy.
- **Interactive Preview-to-Editor Workflow**:
  - Bidirectional Scroll Sync via cached `data-line` anchors (60fps on long docs).
  - Automatic tab restoration across VS Code Reload/Restart (`WebviewPanelSerializer`).
  - Auto-following active preview panel with **Pin / Lock** and 1-click **`Source`** button.
  - Clickable Task List checkboxes (auto-disabled on read-only diffs), hover `#` anchor copy, deep `./file.md#heading` links, and double-click jump to source line.
- **Clean Reader & Export**:
  - Collapsible Table of Contents (TOC) drawer with Thai + English word count and reading time.
  - Decluttered **`Aa`** reading popover synced directly with VS Code User Settings (`Native` / `GitHub` / `Editorial`, `Normal` / `Wide`, `12–22px` font size, live-watched Custom CSS).
  - Export **Self-Contained HTML** (inlined CSS, KaTeX `.woff2` fonts, local base64 images, and rendered Mermaid SVGs), **Open in Browser for Print / PDF**, **Copy as Rich Text**, or **Copy Rendered HTML**.

## Usage & Shortcuts

- Click the **MDDeck: Open Preview to the Side** icon in the Markdown Editor Title Bar.
- Keyboard shortcut (coexists with built-in Markdown preview): `Cmd+K M` (macOS) / `Ctrl+K M` (Windows/Linux).
- Command Palette:
  - `MDDeck: Open Preview to the Side`
  - `MDDeck: Open Preview`
  - `MDDeck: Toggle Pin / Lock Preview`
  - `MDDeck: Toggle Table of Contents`
  - `MDDeck: Export Self-Contained HTML`
  - `MDDeck: Open in Browser (Print / PDF)`
  - `MDDeck: Copy Rendered HTML`

## Security Model

- Strict Webview Content Security Policy with per-session cryptographic nonces and `localResourceRoots`.
- Double-layer HTML sanitization (Host sanitizer + Webview `DOMPurify`) blocking `<script>`, inline `on*` handlers, and `javascript:` URLs.
- Remote HTTPS images are allowed by default (`mddeck.allowRemoteImages`) and can be disabled for strict offline mode.
- Sandboxed `<iframe>` embeds are permitted **only** for hostnames listed in `mddeck.trustedIframeHosts` **and** when the VS Code workspace is trusted.

## Settings

| Setting | Default | Description |
|---|---|---|
| `mddeck.theme` | `native` | Reading theme preset (`native`, `github`, `editorial`). |
| `mddeck.readingWidth` | `normal` | Column width (`normal` or `wide`). |
| `mddeck.fontSize` | `15.5` | Base body font size in pixels (`12`–`22`). |
| `mddeck.codeWordWrap` | `false` | Wrap long lines inside fenced code blocks by default. |
| `mddeck.scrollSync` | `true` | Bidirectional scroll synchronization with the Markdown editor. |
| `mddeck.openInNewTab` | `false` | Open preview in a new tab instead of splitting to the side from the Editor Title Bar. |
| `mddeck.autoOpen` | `false` | Automatically open MDDeck beside newly opened Markdown files. |
| `mddeck.showHeader` | `true` | Display the minimalist 1px top toolbar. |
| `mddeck.allowRemoteImages` | `true` | Allow remote HTTPS images in Markdown. |
| `mddeck.trustedIframeHosts` | YouTube, Vimeo, CodePen, Figma, Loom, CodeSandbox | Host allowlist for sandboxed `<iframe>` embeds in trusted workspaces. |
| `mddeck.customCss` | `""` | Inline custom CSS injected into the preview and exported HTML. |
| `mddeck.customCssPath` | `""` | Path to a custom CSS file (workspace-relative or absolute). |

## License

MIT
