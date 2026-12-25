# MarkDeck — Markdown & Mermaid Preview

Standalone, offline-first Markdown preview for Visual Studio Code built for technical specs, READMEs, and documentation workflows.

## Key Capabilities

- **Full GFM & Extended Markdown**: Tables, Task Lists, Footnotes, Definition Lists, Abbreviations, Subscript/Superscript (`~sub~`, `^sup^`), Highlight (`==mark==`), Emoji shortcodes, GitHub Alerts (`> [!NOTE]` / `TIP` / `IMPORTANT` / `WARNING` / `CAUTION`), Admonitions (`:::info`, `:::details`), and YAML/TOML Frontmatter cards.
- **Offline Mermaid Diagrams**: Bundled Mermaid v11 runtime with automatic Light/Dark theme sync, content-hash SVG caching (no flicker while typing prose), non-blocking syntax error cards, and a **Fullscreen Lightbox** with Zoom/Pan, Copy SVG, Save PNG, and Source toggle.
- **Offline KaTeX Math**: Inline `$...$` and display `$$...$$` LaTeX math rendered synchronously with bundled `.woff2` fonts.
- **Fast Syntax Highlighting**: Synchronous Highlight.js code blocks with language/filename headers and one-click Copy.
- **Interactive Preview-to-Editor Workflow**:
  - Bidirectional Scroll Sync via `data-line` source mapping.
  - Auto-following active preview panel with **Pin / Lock** to compare multiple Markdown files side-by-side.
  - Clickable Task List checkboxes that update the exact line in the source `.md` file.
  - Double-click any paragraph or heading to jump directly to that line in the editor.
- **Clean Reader & Export**:
  - Collapsible Table of Contents (TOC) drawer with active heading tracking.
  - Switchable Theme Presets (`Native`, `GitHub`, `Editorial`), Reading Width (`Normal` / `Wide`), and Custom CSS support.
  - Export **Self-Contained HTML** (inlined CSS, KaTeX fonts, and rendered Mermaid SVGs), **Open in Browser for Print / PDF**, or **Copy Rendered HTML**.

## Usage & Shortcuts

- Click the **MarkDeck: Open Preview to the Side** icon in the Markdown Editor Title Bar.
- Keyboard shortcut (coexists with built-in Markdown preview): `Cmd+K M` (macOS) / `Ctrl+K M` (Windows/Linux).
- Command Palette:
  - `MarkDeck: Open Preview to the Side`
  - `MarkDeck: Open Preview`
  - `MarkDeck: Toggle Pin / Lock Preview`
  - `MarkDeck: Toggle Table of Contents`
  - `MarkDeck: Export Self-Contained HTML`
  - `MarkDeck: Open in Browser (Print / PDF)`
  - `MarkDeck: Copy Rendered HTML`

## Security Model

- Strict Webview Content Security Policy with per-session cryptographic nonces and `localResourceRoots`.
- Double-layer HTML sanitization (Host sanitizer + Webview `DOMPurify`) blocking `<script>`, inline `on*` handlers, and `javascript:` URLs.
- Remote HTTPS images are allowed by default (`markdeck.allowRemoteImages`) and can be disabled for strict offline mode.
- Sandboxed `<iframe>` embeds are permitted **only** for hostnames listed in `markdeck.trustedIframeHosts` **and** when the VS Code workspace is trusted.

## Settings

| Setting | Default | Description |
|---|---|---|
| `markdeck.theme` | `native` | Reading theme preset (`native`, `github`, `editorial`). |
| `markdeck.readingWidth` | `normal` | Column width (`normal` or `wide`). |
| `markdeck.scrollSync` | `true` | Bidirectional scroll synchronization with the Markdown editor. |
| `markdeck.autoOpen` | `false` | Automatically open MarkDeck beside newly opened Markdown files. |
| `markdeck.showHeader` | `true` | Display the minimalist 1px top toolbar. |
| `markdeck.allowRemoteImages` | `true` | Allow remote HTTPS images in Markdown. |
| `markdeck.trustedIframeHosts` | YouTube, Vimeo, CodePen, Figma, Loom, CodeSandbox | Host allowlist for sandboxed `<iframe>` embeds in trusted workspaces. |
| `markdeck.customCss` | `""` | Inline custom CSS injected into the preview and exported HTML. |
| `markdeck.customCssPath` | `""` | Path to a custom CSS file (workspace-relative or absolute). |

## License

MIT
