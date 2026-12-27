---
title: MDDeck Feature Showcase
author: pornput.s
version: 0.3.0
status: Ready
date: 2026-12-25
tags:
  - markdown
  - mermaid
  - katex
  - gfm
  - vscode-extension
---

# MDDeck Feature Showcase

เอกสารตัวอย่างนี้รวมทุก format ที่ **MDDeck** รองรับไว้ในไฟล์เดียว — เปิดด้วยคีย์ลัด <kbd>Cmd</kbd>+<kbd>K</kbd> <kbd>M</kbd> (หรือ <kbd>Ctrl</kbd>+<kbd>K</kbd> <kbd>M</kbd>) แล้วลองทดสอบ **TOC Drawer**, **Theme Presets (`Native` / `GitHub` / `Editorial`)**, **Width (`Normal` / `Wide`)**, **Bidirectional Scroll Sync**, **Mermaid Lightbox** และ **Export Self-Contained HTML** ได้เลยครับ

---

## 1. Typography & Extended Markdown

MDDeck รองรับ CommonMark, GFM และ Extended Markdown ครบชุด:

- **Bold**, *Italic*, ***Bold Italic***, ~~Strikethrough~~, และ ==Highlighted Text==
- Chemical formula & math exponents: H~2~O, CO~2~, E = mc^2^, 2^10^ = 1024
- Keyboard shortcuts: กด <kbd>Cmd</kbd>+<kbd>F</kbd> เพื่อค้นหาใน Preview หรือ <kbd>Esc</kbd> เพื่อปิด Mermaid Lightbox
- Inline code: `bun run --cwd extensions/mddeck compile`
- Emoji shortcodes: :rocket: :sparkles: :white_check_mark: :memo:
- Abbreviations: MDDeck รองรับทั้ง GFM และ CSP พร้อม KaTeX แบบ 100% offline[^1]
- Autolink: https://github.com/ChuBu0012/vscode-extension และ anchor link ไปยัง [Mermaid Diagrams](#5-mermaid-diagrams-offline--lightbox)

*[GFM]: GitHub Flavored Markdown
*[CSP]: Content Security Policy

### Definition List

MDDeck
: Standalone Custom Webview Markdown Preview สำหรับ VS Code ที่ bundle Mermaid, KaTeX และ Highlight.js แบบ offline

Bidirectional Scroll Sync
: การซิงก์ตำแหน่งการเลื่อนสองทางระหว่าง Editor และ Preview โดยอ้างอิงเลขบรรทัดจริง (`data-line`)

---

## 2. Interactive Task Lists (คลิกติ๊กบน Preview ได้เลย)

ลองคลิกช่องสี่เหลี่ยมด้านล่างในหน้า Preview — ระบบจะอัปเดต `- [ ]` ↔ `- [x]` ในไฟล์ต้นฉบับให้ตรงบรรทัดทันที:

- [x] รองรับ CommonMark + GFM + Extended Markdown ครบชุด
- [x] รองรับ Mermaid ทุกประเภทแบบ 100% Offline พร้อม Lightbox Zoom/Pan
- [x] รองรับ KaTeX Math (`$...$` และ `$$...$$`) แบบ Offline
- [ ] ทดลองคลิกติ๊กข้อนี้ในหน้า Preview เพื่อดูไฟล์ `.md` อัปเดตแบบ real-time
- [ ] ทดลอง Double-click ที่ย่อหน้านี้เพื่อกระโดด cursor กลับไปบรรทัดต้นฉบับใน Editor

---

## 3. GitHub Alerts & Admonitions

### GitHub Alerts

> [!NOTE]
> **Note:** ใช้สำหรับข้อมูลบริบทเพิ่มเติมที่ผู้อ่านควรทราบ เช่น พฤติกรรมของ content-hash caching ใน Mermaid

> [!TIP]
> **Tip:** คลิกที่ Mermaid diagram ใดก็ได้เพื่อเปิด **Fullscreen Lightbox** — ใช้เมาส์ลากเพื่อ Pan, ล้อเมาส์เพื่อ Zoom, หรือกด **Save PNG** ได้ทันที

> [!IMPORTANT]
> **Important:** ไฟล์ที่ export เป็น Self-Contained HTML จะฝัง CSS, KaTeX `.woff2` fonts และ Mermaid SVG ไว้ในไฟล์เดียว เปิดอ่านแบบ offline ได้ทุกเครื่อง

> [!WARNING]
> **Warning:** การเปลี่ยน `mddeck.allowRemoteImages` หรือ `mddeck.trustedIframeHosts` จะรีเฟรช Webview CSP ใหม่อัตโนมัติ

> [!CAUTION]
> **Caution:** แท็ก `<script>`, attribute `on*` และ `javascript:` URLs จะถูกตัดออกทั้งฝั่ง Extension Host และ Webview (`DOMPurify`) เสมอ

### Custom Admonitions & Collapsible Details

:::info Custom Admonition Title
สามารถใช้ syntax `:::info`, `:::tip`, `:::warning`, `:::danger` พร้อมกำหนดหัวข้อเองได้
:::

:::details คลิกเพื่อเปิดดูรายละเอียดเพิ่มเติม (:::details)
เนื้อหาภายใน `:::details` รองรับ Markdown เต็มรูปแบบ เช่น `inline code`, **ตัวหนา** และสูตร $a^2 + b^2 = c^2$
:::

---

## 4. Tables & Tabular Data

ตารางรองรับ alignment ซ้าย/กลาง/ขวา, tabular numbers และ horizontal scroll อัตโนมัติเมื่อตารางกว้าง:

| Feature | Engine / Strategy | Offline | Interactive | Bundle Impact |
| :--- | :--- | :---: | :---: | ---: |
| Markdown & GFM | `markdown-it` + plugins | Yes | Checkboxes, Links | ~120 KB |
| Diagrams | `mermaid` v11 | Yes | Lightbox Zoom/Pan, SVG/PNG | ~3.4 MB |
| Math / LaTeX | `katex` + `.woff2` | Yes | Static crisp typeset | ~280 KB |
| Code Highlight | `highlight.js` | Yes | One-click Copy | ~320 KB |
| HTML Sanitizer | Host filter + `DOMPurify` | Yes | Trust-aware iframes | ~22 KB |

---

## 5. Mermaid Diagrams (Offline + Lightbox)

ทุก diagram ด้านล่างแสดงแบบ **Static** ในหน้าเอกสาร (ไม่แย่ง scroll) และคลิกเปิด **Lightbox** เพื่อ Zoom/Pan/Copy SVG/Save PNG/ดู Source ได้ครับ

### 5.1 Flowchart — MDDeck Rendering Pipeline

```mermaid
flowchart LR
  MD[Markdown File .md] --> FM[Frontmatter Extractor]
  FM --> Parser[markdown-it Pipeline]
  Parser --> KaTeX[KaTeX Math]
  Parser --> HLJS[Highlight.js]
  Parser --> Sanitize[Host Sanitizer]
  Sanitize --> Webview[Webview + DOMPurify]
  Webview --> Cache{Mermaid Hash Cache}
  Cache -->|Hit| Reuse[Reuse Rendered SVG]
  Cache -->|Miss| Mermaid[Mermaid v11 Render]
  Mermaid --> Lightbox[Fullscreen Lightbox]
```

### 5.2 Sequence Diagram — Bidirectional Scroll Sync & Task Toggle

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Editor as VS Code Editor
  participant Host as Extension Host
  participant Webview as MDDeck Webview

  User->>Editor: Edit Markdown / Scroll
  Editor->>Host: onDidChangeTextDocument (150ms debounce)
  Host->>Webview: postMessage("render", html, toc, data-line)
  Webview-->>User: Instant update (Mermaid cached)

  User->>Webview: Click Task Checkbox (- [ ])
  Webview->>Host: postMessage("toggleTask", line, checked)
  Host->>Editor: WorkspaceEdit.replace(exactLine)
```

### 5.3 State Diagram — Panel Pin & Auto-Follow Lifecycle

```mermaid
stateDiagram-v2
  [*] --> UnpinnedActive : Open Preview (Cmd+K M)
  UnpinnedActive --> UnpinnedActive : Switch active .md file
  UnpinnedActive --> Pinned : Click Pin
  Pinned --> Pinned : Locked to original .md
  Pinned --> UnpinnedActive : Click Unpin
  UnpinnedActive --> [*] : Close Panel
  Pinned --> [*] : Close Panel
```

### 5.4 Entity-Relationship Diagram

```mermaid
erDiagram
  DOCUMENT ||--o{ HEADING : contains
  DOCUMENT ||--o{ MERMAID_BLOCK : embeds
  DOCUMENT ||--o{ TASK_ITEM : tracks
  PREVIEW_PANEL }o--|| DOCUMENT : renders

  DOCUMENT {
    string uri PK
    string fileName
    int lineCount
  }
  HEADING {
    string id PK
    int level
    int line
  }
  MERMAID_BLOCK {
    string contentHash PK
    string theme
  }
```

### 5.5 Gantt Chart

```mermaid
gantt
  title MDDeck v0.1.0 Implementation Milestones
  dateFormat  YYYY-MM-DD
  section Core
  Parser & Sanitizer      :done,    p1, 2026-12-20, 2d
  KaTeX & Highlight.js    :done,    p2, after p1, 1d
  section Webview & Host
  Mermaid Lightbox & TOC  :done,    p3, after p2, 2d
  Scroll Sync & Export    :done,    p4, after p3, 1d
  section QA
  Tests & VSIX Packaging  :active,  p5, after p4, 1d
```

### 5.6 Mindmap

```mermaid
mindmap
  root((MDDeck))
    Formats
      GFM & Tables
      Frontmatter
      Alerts & Admonitions
      KaTeX Math
      Safe Raw HTML
    Mermaid
      100% Offline
      Content-Hash Cache
      Fullscreen Lightbox
      SVG & PNG Export
    Workflow
      Bidirectional Scroll Sync
      Pin Multiple Previews
      Interactive Checkboxes
      Self-Contained HTML
```

---

## 6. Math & LaTeX (KaTeX Offline)

- Inline math: Euler's identity $e^{i\pi} + 1 = 0$, quadratic roots \(x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}\)
- Currency safety check (ต้องไม่ถูกแปลงเป็นสมการ): ราคา \$100 และ \$250 หรือ $5 + $10

LaTeX Bracket Display Block (`\[ ... \]`):

\[
\sum_{k=1}^{n} k = \frac{n(n+1)}{2}
\]

Gaussian Integral:

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

Matrix & Linear System:

$$
\mathbf{A}\mathbf{x} = \begin{bmatrix}
a_{11} & a_{12} & a_{13} \\
a_{21} & a_{22} & a_{23} \\
a_{31} & a_{32} & a_{33}
\end{bmatrix}
\begin{bmatrix} x_1 \\ x_2 \\ x_3 \end{bmatrix}
= \mathbf{b}
$$

Bayes' Theorem:

$$
P(A \mid B) = \frac{P(B \mid A)\,P(A)}{P(B)}
$$

---

## 7. Code Blocks (Highlight.js + Filename + Line Highlight `{1,3-5}` + Wrap + Copy)

```typescript title="src/markdown/taskListPlugin.ts" {2,6-7}
export function toggleTaskLine(lineText: string, checked: boolean): string | null {
  const match = lineText.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+.*)$/);
  if (!match) {
    return null;
  }
  const mark = checked ? 'x' : ' ';
  return `${match[1]}${mark}${match[3]}`;
}
```

```python title="analytics.py"
from dataclasses import dataclass

@dataclass(frozen=True)
class Metric:
    name: str
    value: float

def summarize(metrics: list[Metric]) -> float:
    return sum(m.value for m in metrics) / max(len(metrics), 1)
```

```diff title="security.diff"
- <iframe src="https://untrusted.example/widget"></iframe>
+ <iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" sandbox="allow-scripts allow-same-origin"></iframe>
```

---

## 8. Safe Raw HTML, Inline SVG & Security

### Native HTML `<details>` & Alignment

<details>
<summary>Raw HTML &lt;details&gt; block (sanitized)</summary>

<div align="center">
  <strong>Centered HTML block</strong> with <kbd>kbd</kbd> and inline SVG:
  <br />
  <svg width="160" height="44" viewBox="0 0 160 44" xmlns="http://www.w3.org/2000/svg">
    <rect x="2" y="2" width="156" height="40" rx="8" fill="#121e2d" stroke="#3b82f6" stroke-width="1.5"/>
    <text x="80" y="27" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="13" font-weight="600">Inline SVG OK</text>
  </svg>
</div>

</details>

### Security Verification (Untrusted Embed Example)

แท็ก `<iframe>` จาก host ที่ไม่อยู่ใน allowlist จะถูกบล็อกและแสดง placeholder แทนเสมอ:

<iframe src="https://untrusted-example.invalid/embed"></iframe>

---

[^1]: Footnotes ถูกจัดกลุ่มไว้ด้านล่างเอกสารพร้อมลิงก์ย้อนกลับไปยังตำแหน่งอ้างอิงโดยอัตโนมัติ
