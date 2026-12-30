# Design.md — VS Code Extensions Design System

## 1. Design Philosophy
ระบบออกแบบ UI สำหรับ VS Code Extensions ใน Monorepo นี้ยึดแนวทาง **Minimalist Structural Grid**:
- **Hairline Grids over Heavy Cards**: ใช้เส้นแบ่งบาง `1px` แทนการซ้อนกล่องหรือเงาหนาๆ เพื่อให้หน้าจอดูโปร่ง สะอาด และอ่านข้อมูลได้เร็ว
- **Tabular Clarity**: ตัวเลขสถิติ เปอร์เซ็นต์ และเวลานับถอยหลังใช้ `font-variant-numeric: tabular-nums` เพื่อสแกนเปรียบเทียบในแนวตั้งได้ตรงกัน
- **VS Code Native Harmony**: Webview ปรับสีตาม Theme ของผู้ใช้ผ่าน `var(--vscode-*)` รองรับทั้ง **Light**, **Dark**, และ **High Contrast**
- **Calm Status Signaling**: ไม่สแปม Popups ใช้ Status Bar ที่มุมขวาล่างสำหรับการมองผ่านๆ (Glanceable) และสงวนพื้นหลังเตือนสีเข้มไว้เฉพาะสถานการณ์วิกฤตจริง
- **No Decorative Emojis / No AI Clichés**: ห้ามใช้ Emoji ตกแต่งหรือข้อความสไตล์ AI ใน UI, Status Bar และเอกสาร ใช้ SVG icons แบบเส้นบาง (`stroke-width: 1.5–1.6`), ข้อความกระชับ, หรือ VS Code Codicons (เฉพาะ Native VS Code UI)
- **Progressive Disclosure & Signal-to-Noise**: แสดงเฉพาะข้อมูลหลักที่ช่วยตัดสินใจ (`% remaining`, `Reset time`) ซ่อนป้ายที่ไร้ข้อมูลใหม่ (เช่นคำว่า `Exact` ที่ซ้ำทุกแถว) และแสดง badge เฉพาะสถานะผิดปกติ (`Cached`, `Manual`, `Est.`) ส่วนรายละเอียดเชิงลึก (full paths, dual pacing, full timestamps) เปิดเผยเมื่อ hover tooltip

---

## 2. Color Tokens & VS Code Mapping

| Token | Light Fallback | Dark Fallback | VS Code Webview Variable |
|---|---|---|---|
| `--bg-canvas` | `#ffffff` | `#0d1117` | `var(--vscode-editor-background)` |
| `--bg-subtle` | `#f8fafc` | `#161b22` | `var(--vscode-sideBar-background)` |
| `--bg-muted` | `#f1f5f9` | `#21262d` | `var(--vscode-input-background)` |
| `--border` | `#e5e7eb` | `rgba(240,246,252,0.12)` | `var(--vscode-panel-border)` |
| `--text-primary` | `#0f172a` | `#e6edf3` | `var(--vscode-editor-foreground)` |
| `--text-secondary` | `#64748b` | `#8b949e` | `var(--vscode-descriptionForeground)` |
| `--accent` | `#1d6ff2` | `#2f81f7` | `var(--vscode-button-background)` |
| `--tone-healthy` | `#579b5c` | `#579b5c` | Chart-only semantic healthy fill |
| `--tone-medium` | `#c99748` | `#c99748` | Chart-only semantic caution fill |
| `--tone-low` | `#c96b59` | `#c96b59` | Chart-only semantic low/critical fill |

---

## 3. Typography & Scale
- **UI Sans**: `var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)`
- **Monospace**: `var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, monospace)`
- **Type Scale**:
  - Page Title (`h1`): `20px–24px` / `700` / letter-spacing `-0.02em`
  - Provider / Section Title: `14px–15px` / `600`
  - Body / Metrics: `12.5px–13.5px` / `tabular-nums`
  - Micro Meta & Badges: `10.5px–11.5px`

---

## 4. Product Layout Architectures

### A. QuotaDeck (`extensions/quotadeck`)
1. **Topbar (`48px`)**: Brand mark ซ้าย; ขวาประกอบด้วย `Left / Used` segmented switch, `+ Add Agent`, `Refresh`, และ Settings Gear (`⚙` → `Clean View`, `Warn on Low Weekly`).
2. **Board Header & Filter Strip**:
   - Compact non-truncating status line (`13:45 · Active 1m (fast) · Next 53s` บน Dashboard, `13:45 · 1m · 52s` บน Sidebar) พร้อม full explanation ใน hover tooltip.
   - Controls: `Reload` interval select, `Smart` toggle, `List / Grid` layout switch, provider filter pills, และ `Collapse All` (แสดงเฉพาะเมื่อมี multi-pool cards).
3. **Adaptive Provider Cards**:
   - **Single-Pool Providers** (`Claude Code · Max`, `Codex · Plus`, `GitHub Copilot · Premium`, `OpenRouter`): ยุบเป็น **Inline Single-Row Card** ไม่ซ้ำชื่อหรือ `%` 2 ชั้น.
   - **Multi-Pool Providers** (`Antigravity`, `Groq`): ซ่อน `%` รวมตอนกาง และแสดง **Bottleneck (`Min %`)** เฉพาะตอนพับการ์ด เพื่อไม่กลบพูลที่เหลือ `0%`.
   - **Clean View**: ซ่อน chrome/ปุ่มทั้งหมด แต่ยังคง `%`, progress bar, Weekly mini donut, และ `Resets <time>`.
4. **Collapsible Usage History**: Insights strip (`Avg`, `Low`/`Peak`, `Burn`, `Delta`), Provider/Window filters, `24H / 7D / 30D` range tabs, responsive non-wrapping bar chart พร้อม hover popover, `Copy Summary`, และ `Export` (CSV/JSON).
5. **Tiered Calm Status Bar & Tooltip**:
   - สาด `statusBarItem.warningBackground` เฉพาะเมื่อมีตัว `0%` (Depleted) หรือทุกตัวที่เปิดบน Status Bar ต่ำพร้อมกัน; หากต่ำแค่บางตัวโดยยังมี agent อื่นเหลือให้ใช้เครื่องหมายเบาๆ (`CL 16%!`) แทน.
   - Hover Tooltip ใช้ **Markdown Table** แสดงทุก live pool อย่างเป็นระเบียบพร้อม quick action links (`Refresh`, `Quick Status`, `Dashboard`).

### B. MDDeck (`extensions/mddeck`)
1. **Minimalist `1px` Topbar**: ไอคอน SVG เส้นบาง (`stroke-width: 1.5–1.6`) สำหรับ `TOC` (พร้อม count badge), ชื่อไฟล์, `Source`, `Pin`, `Sync`, `Aa` Reading Popover (ระบุชัดว่า Applies globally via VS Code User Settings), และ `Export` dropdown.
2. **Workspace Canvas**: Collapsible TOC drawer ด้านซ้าย (พร้อม Thai+English word count & reading time footer) คู่กับ centered reading column (`Normal` / `Wide`) และ Theme presets (`Native` / `GitHub` / `Editorial`).
3. **Unified Accessible Lightbox**: Modal สำหรับทั้ง Mermaid vector SVG และ Markdown images พร้อม SVG icon controls (`-`, `+`, `Reset`, `Source`, `Copy SVG`, `Save PNG`, `Close`), keyboard shortcuts (`+`/`-`/`0`/`S`/`Esc`), และ `Tab`/`Shift+Tab` focus trap พร้อมคืน focus เมื่อปิด.
4. **Print / PDF Readiness**: `@media print` ซ่อน UI chrome ทั้งหมด (รวม `.md-code-actions`, `.md-heading-anchor`), ป้องกันการตัดหน้ากลาง Mermaid/code/alert/frontmatter, และ wrap โค้ดไม่ให้ล้นขอบกระดาษ.

---

## 5. Security & Reliability Invariants
- **Strict CSP + Nonces**: ทุก Webview ใช้ per-session cryptographic nonce, `default-src 'none'`, `localResourceRoots`, และ `webview.asWebviewUri()`.
- **Untrusted Workspace Safety**: Settings ที่มีความเสี่ยงด้านคำสั่ง/ความลับ/iframe (`quotadeck.customProviders`, `quotadeck.groqProbeModel`, `quotadeck.groqAutoProbe`, `mddeck.trustedIframeHosts`) ล็อกด้วย `"scope": "application"` + `inspect().globalValue`; `mddeck.customCssPath` จาก workspace ใช้ได้เฉพาะใน trusted workspace และต้องอยู่ภายใน workspace root เท่านั้น (ตรวจสอบ symlink ด้วย `realpath`).
- **No Unsolicited Popups**: ห้ามเด้ง `showInformationMessage` โดยไม่ได้รับ opt-in ให้สื่อสารผ่าน Status Bar และ Output Channel.
