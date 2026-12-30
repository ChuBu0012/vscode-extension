import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const EXT_DIR = path.join(REPO_ROOT, 'extensions/quotadeck');
const OUT_DIR = path.join(REPO_ROOT, 'docs/screenshots/quotadeck');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

fs.mkdirSync(OUT_DIR, { recursive: true });

const panelSrc = fs.readFileSync(path.join(EXT_DIR, 'src/ui/dashboardPanel.ts'), 'utf8');
const bodyMatch = panelSrc.match(/<body>([\s\S]*?)<script nonce=/);
if (!bodyMatch) {
  throw new Error('Could not extract HTML body from dashboardPanel.ts');
}
const dashboardBody = bodyMatch[1];
const cssText = fs.readFileSync(path.join(EXT_DIR, 'dist/webview.css'), 'utf8');
const jsText = fs.readFileSync(path.join(EXT_DIR, 'dist/webview.js'), 'utf8');

const now = Date.now();
const isoOffset = (mins) => new Date(now + mins * 60_000).toISOString();

const mockStatePayload = {
  updatedAt: '13:45:00',
  config: {
    pollingIntervalSeconds: 300,
    smartPolling: true,
    displayMode: 'remaining',
    statusBarProviders: ['agy-gemini', 'claude', 'codex', 'copilot'],
    lowThresholdPct: 20,
    lowBalanceUsd: 1,
  },
  pollStatus: {
    mode: 'active',
    intervalSeconds: 60,
    baseSeconds: 300,
    smartEnabled: true,
    activeRemainingCooldown: 2,
    urgencyReason: 'fast_pace',
    nextPollAtMs: now + 54_000,
  },
  snapshots: [
    {
      id: 'agy',
      shortCode: 'AG',
      name: 'Antigravity',
      status: 'live',
      sourceKind: 'Exact',
      pools: [
        {
          id: 'agy-gemini',
          name: 'Gemini Models',
          remainingPct: 82,
          fiveHourPct: 82,
          fiveHourReset: isoOffset(145),
          fiveHourResetLabel: '2h 25m',
          fiveHourResetLocal: '16:10',
          weeklyPct: 68,
          weeklyReset: isoOffset(4200),
          weeklyResetLabel: '2d 22h',
          weeklyResetLocal: 'Dec 02',
          nextResetMs: now + 145 * 60_000,
          nextResetLabel: '2h 25m',
          pacing: { level: 'on_pace', label: 'On pace' },
          fiveHourPacing: { level: 'on_pace', label: 'On pace' },
          weeklyPacing: { level: 'on_pace', label: 'On pace' },
        },
        {
          id: 'agy-claude',
          name: 'Claude & GPT',
          remainingPct: 54,
          fiveHourPct: 54,
          fiveHourReset: isoOffset(195),
          fiveHourResetLabel: '3h 15m',
          fiveHourResetLocal: '17:00',
          weeklyPct: 41,
          weeklyReset: isoOffset(4200),
          weeklyResetLabel: '2d 22h',
          weeklyResetLocal: 'Dec 02',
          nextResetMs: now + 195 * 60_000,
          nextResetLabel: '3h 15m',
          pacing: { level: 'moderate', label: 'Moderate' },
          fiveHourPacing: { level: 'moderate', label: 'Moderate' },
          weeklyPacing: { level: 'on_pace', label: 'On pace' },
        },
      ],
    },
    {
      id: 'claude',
      shortCode: 'CL',
      name: 'Claude Code',
      status: 'live',
      sourceKind: 'Exact',
      pools: [
        {
          id: 'claude-main',
          name: 'Claude (Max)',
          remainingPct: 16,
          fiveHourPct: 16,
          fiveHourReset: isoOffset(52),
          fiveHourResetLabel: '52m',
          fiveHourResetLocal: '14:37',
          weeklyPct: 74,
          weeklyReset: isoOffset(5400),
          weeklyResetLabel: '3d 18h',
          weeklyResetLocal: 'Dec 03',
          nextResetMs: now + 52 * 60_000,
          nextResetLabel: '52m',
          pacing: { level: 'fast', label: 'Fast' },
          fiveHourPacing: { level: 'fast', label: 'Fast' },
          weeklyPacing: { level: 'on_pace', label: 'On pace' },
        },
      ],
    },
    {
      id: 'codex',
      shortCode: 'CX',
      name: 'Codex',
      status: 'live',
      sourceKind: 'Exact',
      pools: [
        {
          id: 'codex-main',
          name: 'Codex (Plus)',
          remainingPct: 91,
          fiveHourPct: 91,
          fiveHourReset: isoOffset(265),
          fiveHourResetLabel: '4h 25m',
          fiveHourResetLocal: '18:10',
          weeklyPct: 84,
          weeklyReset: isoOffset(7200),
          weeklyResetLabel: '5d',
          weeklyResetLocal: 'Dec 04',
          nextResetMs: now + 265 * 60_000,
          nextResetLabel: '4h 25m',
          pacing: { level: 'on_pace', label: 'On pace' },
        },
      ],
    },
    {
      id: 'copilot',
      shortCode: 'CP',
      name: 'GitHub Copilot',
      status: 'live',
      sourceKind: 'Exact',
      pools: [
        {
          id: 'copilot-main',
          name: 'Copilot Premium',
          remainingPct: 76,
          weeklyPct: 76,
          weeklyReset: isoOffset(2880),
          weeklyResetLabel: '2d',
          weeklyResetLocal: 'Dec 01',
          nextResetMs: now + 2880 * 60_000,
          nextResetLabel: '2d',
          pacing: { level: 'on_pace', label: 'On pace' },
        },
      ],
    },
    {
      id: 'groq',
      shortCode: 'GQ',
      name: 'Groq',
      status: 'live',
      sourceKind: 'Exact',
      note: 'Manual refresh mode (click Refresh or enable quotadeck.groqAutoProbe)',
      pools: [
        {
          id: 'groq-requests',
          name: 'Requests (999/1000)',
          remainingPct: 100,
          windowLabel: 'RPD',
          windowReset: isoOffset(120),
          windowResetLabel: '2h',
        },
        {
          id: 'groq-tokens',
          name: 'Tokens (7927/8000)',
          remainingPct: 99,
          windowLabel: 'TPM',
          windowReset: isoOffset(1),
          windowResetLabel: '42s',
        },
      ],
    },
    {
      id: 'openrouter',
      shortCode: 'OR',
      name: 'OpenRouter',
      status: 'live',
      sourceKind: 'Exact',
      pools: [
        {
          id: 'openrouter-main',
          name: 'OpenRouter',
          remainingPct: 68,
          balanceAmount: 13.6,
          balanceCurrency: 'USD',
          budgetCapAmount: 20,
        },
      ],
    },
  ],
  history: Array.from({ length: 12 }, (_, idx) => {
    const t = new Date(now - (11 - idx) * 30 * 60_000).toISOString();
    const drop = idx * 4;
    return {
      timestamp: t,
      providers: [
        {
          id: 'agy',
          remainingPct: Math.max(40, 96 - drop),
          usedTokens: 0,
          pools: [
            { id: 'agy-gemini', name: 'Gemini Models', remainingPct: Math.max(60, 98 - idx * 2), fiveHourPct: Math.max(60, 98 - idx * 2), weeklyPct: 68 },
            { id: 'agy-claude', name: 'Claude & GPT', remainingPct: Math.max(45, 90 - drop), fiveHourPct: Math.max(45, 90 - drop), weeklyPct: 41 },
          ],
        },
        {
          id: 'claude',
          remainingPct: Math.max(16, 70 - idx * 5),
          usedTokens: 0,
          pools: [{ id: 'claude-main', name: 'Claude (Max)', remainingPct: Math.max(16, 70 - idx * 5), fiveHourPct: Math.max(16, 70 - idx * 5), weeklyPct: 74 }],
        },
        {
          id: 'codex',
          remainingPct: Math.max(82, 99 - idx),
          usedTokens: 0,
          pools: [{ id: 'codex-main', name: 'Codex (Plus)', remainingPct: Math.max(82, 99 - idx), fiveHourPct: Math.max(82, 99 - idx), weeklyPct: 84 }],
        },
      ],
    };
  }),
};

const darkVars = `
  :root {
    --vscode-editor-background: #0d1117;
    --vscode-sideBar-background: #161b22;
    --vscode-input-background: #0d1117;
    --vscode-editor-foreground: #e6edf3;
    --vscode-descriptionForeground: #8b949e;
    --vscode-panel-border: rgba(240, 246, 252, 0.12);
    --vscode-button-background: #2f81f7;
    --vscode-button-foreground: #ffffff;
    --vscode-button-secondaryBackground: #21262d;
    --vscode-button-secondaryForeground: #e6edf3;
    --vscode-button-secondaryHoverBackground: #30363d;
    --vscode-testing-iconPassed: #3fb950;
    --vscode-editorWarning-foreground: #d29922;
    --vscode-editorError-foreground: #f85149;
    --vscode-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --vscode-editor-font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
  }
`;

const lightVars = `
  :root {
    --vscode-editor-background: #ffffff;
    --vscode-sideBar-background: #f6f8fa;
    --vscode-input-background: #ffffff;
    --vscode-editor-foreground: #1f2328;
    --vscode-descriptionForeground: #656d76;
    --vscode-panel-border: rgba(31, 35, 40, 0.14);
    --vscode-button-background: #0969da;
    --vscode-button-foreground: #ffffff;
    --vscode-button-secondaryBackground: #f3f4f6;
    --vscode-button-secondaryForeground: #1f2328;
    --vscode-button-secondaryHoverBackground: #eaeef2;
    --vscode-testing-iconPassed: #1a7f37;
    --vscode-editorWarning-foreground: #9a6700;
    --vscode-editorError-foreground: #cf222e;
    --vscode-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --vscode-editor-font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
  }
`;

function renderDashboardHtml(themeVars, extraBodyClass = '') {
  const isClean = extraBodyClass.includes('clean-view');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<style>${themeVars}\n${cssText}</style>
<script>
  window.acquireVsCodeApi = () => ({
    postMessage: (msg) => {
      if (msg && msg.command === 'ready') {
        setTimeout(() => {
          window.dispatchEvent(new MessageEvent('message', {
            data: { command: 'state', payload: ${JSON.stringify(mockStatePayload)} }
          }));
        }, 20);
      }
    },
    getState: () => ({ historyOpen: true, cleanView: ${isClean}, pinnedProviders: ['agy'] }),
    setState: () => {}
  });
</script>
</head>
<body class="${extraBodyClass}">
${dashboardBody}
<script>${jsText}</script>
</body>
</html>`;
}

function renderSidebarHtml(themeVars) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<style>${themeVars}\n${cssText}</style>
<script>
  window.acquireVsCodeApi = () => ({
    postMessage: (msg) => {
      if (msg && msg.command === 'ready') {
        setTimeout(() => {
          window.dispatchEvent(new MessageEvent('message', {
            data: { command: 'state', payload: ${JSON.stringify(mockStatePayload)} }
          }));
        }, 20);
      }
    },
    getState: () => ({ pinnedProviders: ['agy'] }),
    setState: () => {}
  });
</script>
</head>
<body class="sidebar-mode" style="background: #161b22; width: 340px;">
  <div class="sidebar-bar">
    <span class="meta-time" id="updatedAt">Loading...</span>
    <div class="sidebar-actions">
      <button type="button" class="btn-ghost" id="addAgentBtn"><span id="addAgentBtnLabel">+ Add</span></button>
      <button type="button" class="btn-ghost" id="openFullDashboardBtn">Full View</button>
    </div>
  </div>
  <main class="main-shell sidebar-shell" id="mainShell">
    <div class="provider-stack" id="quotaBreakdown"></div>
  </main>
  <script>${jsText}</script>
</body>
</html>`;
}

const statusBarHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #0d1117;
    color: #e6edf3;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: flex-end;
    height: 100vh;
    padding: 0;
  }
  .tooltip-card {
    width: 480px;
    background: #161b22;
    border: 1px solid rgba(240,246,252,0.16);
    border-radius: 8px;
    padding: 14px 16px;
    margin: 0 24px 10px 0;
    box-shadow: 0 12px 32px rgba(0,0,0,0.5);
    font-size: 12px;
    line-height: 1.5;
  }
  .tt-title { font-weight: 700; font-size: 13px; margin-bottom: 10px; color: #e6edf3; }
  table { width: 100%; border-collapse: collapse; font-family: "SF Mono", Menlo, monospace; font-size: 11.5px; }
  th { text-align: left; color: #8b949e; font-weight: 600; font-family: -apple-system, sans-serif; font-size: 11px; padding: 0 0 6px; border-bottom: 1px solid rgba(240,246,252,0.1); }
  td { padding: 5px 0; vertical-align: middle; }
  .tt-name { color: #e6edf3; font-family: -apple-system, sans-serif; font-weight: 500; padding-right: 12px; }
  .tt-bar { color: #3fb950; white-space: nowrap; padding-right: 12px; }
  .tt-bar.warn { color: #d29922; }
  .tt-meta { color: #8b949e; font-size: 11px; text-align: right; white-space: nowrap; }
  .tt-foot { border-top: 1px solid rgba(240,246,252,0.12); margin-top: 10px; padding-top: 8px; font-size: 11px; color: #2f81f7; }
  .statusbar {
    width: 100%;
    height: 28px;
    background: #161b22;
    border-top: 1px solid rgba(240,246,252,0.12);
    display: flex;
    justify-content: flex-end;
    align-items: center;
    padding: 0 18px;
    gap: 14px;
    font-size: 12px;
  }
  .sb-pill {
    color: #e6edf3;
    padding: 2px 8px;
    border-radius: 3px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .sb-warn-inline { color: #d29922; font-weight: 600; }
  .sb-muted { color: #8b949e; }
</style>
</head>
<body>
  <div class="tooltip-card">
    <div class="tt-title">AI Usage · Showing left</div>
    <table>
      <thead>
        <tr><th>Provider</th><th>Quota</th><th style="text-align:right">Reset / Window</th></tr>
      </thead>
      <tbody>
        <tr><td class="tt-name">Antigravity · Gemini</td><td class="tt-bar">████████░░ 82%</td><td class="tt-meta">5h 2h 25m · W 68%</td></tr>
        <tr><td class="tt-name">Antigravity · Claude</td><td class="tt-bar">█████░░░░░ 54%</td><td class="tt-meta">5h 3h 15m · W 41%</td></tr>
        <tr><td class="tt-name">Claude Code · Max</td><td class="tt-bar warn">██░░░░░░░░ 16%</td><td class="tt-meta">5h 52m · W 74%</td></tr>
        <tr><td class="tt-name">Codex · Plus</td><td class="tt-bar">█████████░ 91%</td><td class="tt-meta">5h 4h 25m · W 84%</td></tr>
        <tr><td class="tt-name">GitHub Copilot</td><td class="tt-bar">████████░░ 76%</td><td class="tt-meta">Weekly 2d</td></tr>
        <tr><td class="tt-name">OpenRouter</td><td class="tt-bar">$13.60</td><td class="tt-meta">68% of $20</td></tr>
      </tbody>
    </table>
    <div class="tt-foot">Refresh &nbsp;&nbsp; Quick Status &nbsp;&nbsp; Dashboard</div>
  </div>
  <div class="statusbar">
    <span class="sb-muted">Ln 42, Col 18</span>
    <span class="sb-muted">UTF-8</span>
    <span class="sb-pill">AGY: G 82% | <span class="sb-warn-inline">CL 16%!</span> | CX 91% | CP 76%</span>
  </div>
</body>
</html>`;

const addAgentHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #0d1117;
    color: #e6edf3;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 36px;
    height: 100vh;
  }
  .qp {
    width: 620px;
    background: #161b22;
    border: 1px solid rgba(240,246,252,0.16);
    border-radius: 8px;
    overflow: hidden;
    box-shadow: 0 16px 40px rgba(0,0,0,0.55);
  }
  .qp-input {
    padding: 12px 14px;
    border-bottom: 1px solid rgba(240,246,252,0.12);
    background: #0d1117;
    font-size: 13px;
    color: #8b949e;
  }
  .qp-item {
    padding: 9px 14px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 13px;
    border-bottom: 1px solid rgba(240,246,252,0.06);
  }
  .qp-item.active { background: #1f6feb33; }
  .qp-label { font-weight: 600; color: #e6edf3; }
  .qp-desc { color: #8b949e; font-size: 12px; }
</style>
</head>
<body>
  <div class="qp">
    <div class="qp-input">Add Agent / Connect Provider — Select or type to filter...</div>
    <div class="qp-item active"><span class="qp-label">GitHub Copilot</span><span class="qp-desc">VS Code GitHub Sign-In or PAT</span></div>
    <div class="qp-item"><span class="qp-label">OpenRouter</span><span class="qp-desc">Official API · Credit limit &amp; balance</span></div>
    <div class="qp-item"><span class="qp-label">DeepSeek</span><span class="qp-desc">Official API · Account balance</span></div>
    <div class="qp-item"><span class="qp-label">Cline / ClinePass</span><span class="qp-desc">Official API · 5h/Weekly limits &amp; balance</span></div>
    <div class="qp-item"><span class="qp-label">Gemini CLI</span><span class="qp-desc">Local OAuth · Re-check ~/.gemini/oauth_creds.json</span></div>
    <div class="qp-item"><span class="qp-label">Preset API / Gateway</span><span class="qp-desc">1-Click setup: LiteLLM, OpenAI Usage, Anthropic Admin, Together, Mistral, Fireworks, Cerebras</span></div>
    <div class="qp-item"><span class="qp-label">+ Custom HTTP / CLI Endpoint</span><span class="qp-desc">Add your own API endpoint or CLI tool</span></div>
  </div>
</body>
</html>`;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-shots-'));
const shots = [
  { name: 'dashboard-dark.png', html: renderDashboardHtml(darkVars), size: '960,860' },
  { name: 'dashboard-light.png', html: renderDashboardHtml(lightVars), size: '960,860' },
  { name: 'sidebar-view.png', html: renderSidebarHtml(darkVars), size: '340,740' },
  { name: 'clean-view.png', html: renderDashboardHtml(darkVars, 'clean-view'), size: '960,800' },
  { name: 'statusbar-tooltip.png', html: statusBarHtml, size: '640,320' },
  { name: 'add-agent-presets.png', html: addAgentHtml, size: '760,360' },
];

try {
  for (const s of shots) {
    const htmlPath = path.join(tmpDir, s.name.replace('.png', '.html'));
    const outPath = path.join(OUT_DIR, s.name);
    fs.writeFileSync(htmlPath, s.html, 'utf8');
    execFileSync(CHROME, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      `--window-size=${s.size}`,
      '--force-device-scale-factor=2',
      '--virtual-time-budget=1000',
      `--screenshot=${outPath}`,
      `file://${htmlPath}`,
    ], { stdio: 'inherit' });
    console.log(`Generated ${outPath}`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
