import { afterEach, describe, expect, it, mock } from 'bun:test';
import * as esbuild from 'esbuild';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();
const configStore: Record<string, unknown> = { pollingIntervalSeconds: 300 };

let lastCreatedStatusBarItem: {
  text: string;
  tooltip: unknown;
  backgroundColor: unknown;
  command: string | undefined;
  shown: boolean;
  disposed: boolean;
  show: () => void;
  dispose: () => void;
} | null = null;

let lastCreatedPanel: {
  viewType: string;
  title: string;
  options: unknown;
  disposed: boolean;
  postedMessages: unknown[];
  messageHandlers: Array<(msg: unknown) => unknown>;
  disposeHandlers: Array<() => void>;
  webview: {
    html: string;
    cspSource: string;
    postMessage: (msg: unknown) => Promise<boolean>;
    onDidReceiveMessage: (cb: (msg: unknown) => unknown) => { dispose: () => void };
  };
  onDidDispose: (cb: () => void) => { dispose: () => void };
  reveal: () => void;
  dispose: () => void;
} | null = null;

class MockMarkdownString {
  value = '';
  isTrusted: boolean | { enabledCommands: string[] } = false;
  constructor(initial?: string, public supportThemeIcons?: boolean) {
    if (initial) this.value = initial;
  }
  appendMarkdown(text: string): this {
    this.value += text;
    return this;
  }
}

class MockThemeColor {
  constructor(public readonly id: string) {}
}

mock.module('vscode', () => ({
  StatusBarAlignment: { Left: 1, Right: 2 },
  ViewColumn: { One: 1 },
  ThemeColor: MockThemeColor,
  MarkdownString: MockMarkdownString,
  Uri: {
    joinPath: (base: { fsPath?: string }, ...parts: string[]) => {
      const joined = path.join(base?.fsPath ?? '', ...parts);
      return { fsPath: joined, toString: () => joined };
    },
  },
  commands: {
    registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => {
      registeredCommands.set(id, cb);
      return { dispose: () => registeredCommands.delete(id) };
    },
  },
  workspace: {
    getConfiguration: () => ({
      get: <T>(key: string, defaultVal: T): T => (configStore[key] as T | undefined) ?? defaultVal,
    }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
  },
  window: {
    state: { focused: true },
    onDidChangeWindowState: () => ({ dispose: () => {} }),
    createOutputChannel: () => ({ appendLine: () => {}, dispose: () => {} }),
    createStatusBarItem: () => {
      lastCreatedStatusBarItem = {
        text: '',
        tooltip: '',
        backgroundColor: undefined,
        command: undefined,
        shown: false,
        disposed: false,
        show() {
          this.shown = true;
        },
        dispose() {
          this.disposed = true;
        },
      };
      return lastCreatedStatusBarItem;
    },
    createWebviewPanel: (viewType: string, title: string, _col: unknown, options: unknown) => {
      const panel = {
        viewType,
        title,
        options,
        disposed: false,
        postedMessages: [] as unknown[],
        messageHandlers: [] as Array<(msg: unknown) => unknown>,
        disposeHandlers: [] as Array<() => void>,
        webview: {
          html: '',
          cspSource: 'vscode-webview://test',
          asWebviewUri: (uri: { toString: () => string }) => `vscode-webview-resource://${uri.toString()}`,
          postMessage: async (msg: unknown) => {
            panel.postedMessages.push(msg);
            return true;
          },
          onDidReceiveMessage: (cb: (msg: unknown) => unknown) => {
            panel.messageHandlers.push(cb);
            return { dispose: () => {} };
          },
        },
        onDidDispose: (cb: () => void) => {
          panel.disposeHandlers.push(cb);
          return { dispose: () => {} };
        },
        reveal: () => {},
        dispose: () => {
          panel.disposed = true;
          for (const h of panel.disposeHandlers) h();
        },
      };
      lastCreatedPanel = panel;
      return panel;
    },
  },
}));

const { activate, deactivate } = await import('../src/extension');
const { DashboardPanel, isAllowedExternalUrl } = await import('../src/ui/dashboardPanel');
const { formatQuotaSummary } = await import('../src/flows/summaryFormatter');
const { StatusBarController } = await import('../src/ui/statusBar');
import type { MonitorConfig, ProviderSnapshot } from '../src/types';

function createMockDom(html: string) {
  const idMatches = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  const elements = new Map<string, MockElement>();

  class MockClassList {
    private set = new Set<string>();
    add(...cls: string[]) { for (const c of cls) this.set.add(c); }
    remove(...cls: string[]) { for (const c of cls) this.set.delete(c); }
    toggle(c: string, force?: boolean) {
      if (force === true) { this.set.add(c); return true; }
      if (force === false) { this.set.delete(c); return false; }
      if (this.set.has(c)) { this.set.delete(c); return false; }
      this.set.add(c);
      return true;
    }
    contains(c: string) { return this.set.has(c); }
  }

    class MockElement {
    id: string;
    textContent = '';
    private _innerHTML = '';
    value = '';
    disabled = false;
    hidden = false;
    style: Record<string, string> = {};
    classList = new MockClassList();
    listeners = new Map<string, Array<(ev?: unknown) => void>>();
    attrs = new Map<string, string>();
    parent: MockElement | null = null;
    private parsedChildren: MockElement[] = [];

    constructor(id: string) { this.id = id; }

    get innerHTML() { return this._innerHTML; }
    set innerHTML(val: string) {
      this._innerHTML = val;
      this.parsedChildren = [];
      const tagRegex = /<[a-zA-Z0-9-]+([^>]*)>/g;
      for (const match of val.matchAll(tagRegex)) {
        const attrStr = match[1];
        const child = new MockElement('');
        child.parent = this;
        const attrRegex = /([a-zA-Z0-9-:]+)="([^"]*)"/g;
        for (const am of attrStr.matchAll(attrRegex)) {
          const [, k, v] = am;
          child.attrs.set(k, v);
          if (k === 'id') {
            child.id = v;
            elements.set(v, child);
          } else if (k === 'class') {
            for (const c of v.split(/\s+/).filter(Boolean)) child.classList.add(c);
          }
        }
        this.parsedChildren.push(child);
      }
    }

    addEventListener(type: string, cb: (ev?: unknown) => void) {
      const arr = this.listeners.get(type) ?? [];
      arr.push(cb);
      this.listeners.set(type, arr);
    }
    dispatch(type: string, ev?: unknown) {
      let stopped = false;
      const eventObj = (ev && typeof ev === 'object' ? ev : {}) as Record<string, unknown>;
      if (!eventObj.target) {
        eventObj.target = this;
      }
      if (typeof eventObj.stopPropagation !== 'function') {
        eventObj.stopPropagation = () => {
          stopped = true;
        };
      }
      for (const cb of this.listeners.get(type) ?? []) {
        cb(eventObj);
      }
      if (!stopped && this.parent && type === 'click') {
        this.parent.dispatch(type, eventObj);
      }
    }
    closest(sel: string): MockElement | null {
      const attrMatch = /^\[([a-zA-Z0-9-:]+)(?:="([^"]*)")?\]$/.exec(sel);
      if (attrMatch) {
        const [, attr, val] = attrMatch;
        const got = this.getAttribute(attr);
        if (val !== undefined ? got === val : got !== null) {
          return this;
        }
      }
      return this.parent ? this.parent.closest(sel) : null;
    }
    getAttribute(k: string) { return this.attrs.get(k) ?? null; }
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    querySelector(sel: string): MockElement | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    querySelectorAll(sel: string): MockElement[] {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return this.parsedChildren.filter((c) => c.classList.contains(cls));
      }
      const attrMatch = /^\[([a-zA-Z0-9-:]+)(?:="([^"]*)")?\]$/.exec(sel);
      if (attrMatch) {
        const [, attr, val] = attrMatch;
        return this.parsedChildren.filter((c) => {
          const got = c.getAttribute(attr);
          return val !== undefined ? got === val : got !== null;
        });
      }
      return [];
    }
  }

  for (const id of idMatches) elements.set(id, new MockElement(id));
  const chartAreaEl = new MockElement('__chartArea');
  const queryMap = new Map<string, MockElement[]>([
    ['.range-tab', [new MockElement('r1'), new MockElement('r2'), new MockElement('r3')]],
    ['.chart-area', [chartAreaEl]],
  ]);

  const windowListeners = new Map<string, Array<(ev: unknown) => void>>();
  let webviewState: Record<string, unknown> = {};
  const sentMessages: unknown[] = [];

  const mockDocument = {
    getElementById: (id: string) => {
      if (!elements.has(id)) elements.set(id, new MockElement(id));
      return elements.get(id)!;
    },
    querySelectorAll: (sel: string) => queryMap.get(sel) ?? [],
    querySelector: (sel: string) => (queryMap.get(sel) ?? [])[0] ?? null,
  };

  const mockWindow = {
    addEventListener: (type: string, cb: (ev: unknown) => void) => {
      const arr = windowListeners.get(type) ?? [];
      arr.push(cb);
      windowListeners.set(type, arr);
    },
    dispatchMessage: (data: unknown) => {
      for (const cb of windowListeners.get('message') ?? []) cb({ data });
    },
  };

  const acquireVsCodeApi = () => ({
    getState: () => webviewState,
    setState: (s: Record<string, unknown>) => { webviewState = s; },
    postMessage: (m: unknown) => { sentMessages.push(m); },
  });

  const compiledWebviewJs = (() => {
    const out = esbuild.buildSync({
      entryPoints: [path.resolve(__dirname, '../src/ui/webview/client.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'es2022',
    });
    return out.outputFiles[0].text;
  })();

  const scriptSrcMatch = html.match(/<script nonce="[^"]+" src="[^"]*webview\.js"><\/script>/);
  const styleHrefMatch = html.match(/<link rel="stylesheet" href="[^"]*webview\.css">/);
  if (!scriptSrcMatch || !styleHrefMatch) {
    throw new Error('Bundled webview script or stylesheet tag not found');
  }
  new Function('document', 'window', 'acquireVsCodeApi', compiledWebviewJs)(mockDocument, mockWindow, acquireVsCodeApi);

  return { elements, mockWindow, sentMessages, getWebviewState: () => webviewState };
}

const sampleSnapshots: ProviderSnapshot[] = [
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
        remainingPct: 93,
        weeklyPct: 57,
        weeklyReset: '2026-12-01 23:48 +07',
        fiveHourPct: 93,
        fiveHourReset: '2026-11-26 14:39 +07',
      },
      {
        id: 'agy-claude',
        name: 'Claude and GPT models',
        remainingPct: 100,
        weeklyPct: 49,
        weeklyReset: '2026-12-02 15:45 +07',
        fiveHourPct: 100,
        fiveHourReset: '2026-11-26 14:41 +07',
      },
    ],
  },
  { id: 'claude', shortCode: 'CL', name: 'Claude Code', status: 'coming_soon', sourceKind: 'Coming soon', pools: [] },
  { id: 'codex', shortCode: 'CX', name: 'Codex', status: 'coming_soon', sourceKind: 'Coming soon', pools: [] },
];

const sampleConfig: MonitorConfig = {
  pollingIntervalSeconds: 300,
  displayMode: 'remaining',
  statusBarProviders: ['agy-gemini', 'claude', 'codex'],
};

describe('StatusBarController & DashboardPanel & extension.ts', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    registeredCommands.clear();
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('StatusBarController shows 5h Gemini + Claude quotas, friendly warning colors, loading spinner, and tooltip', () => {
    const sb = new StatusBarController();
    sb.update([]);
    expect(lastCreatedStatusBarItem?.text).toBe('$(pulse) AI: --');

    sb.update(sampleSnapshots);
    expect(lastCreatedStatusBarItem?.text).toBe('$(pulse) AGY: G 93%');
    expect(lastCreatedStatusBarItem?.backgroundColor).toBeUndefined();

    sb.setLoading(true);
    expect(lastCreatedStatusBarItem?.text).toBe('$(sync~spin) AGY: G 93%');
    sb.setLoading(false);
    expect(lastCreatedStatusBarItem?.text).toBe('$(pulse) AGY: G 93%');

    const md = lastCreatedStatusBarItem?.tooltip as MockMarkdownString;
    expect(md.value).toContain('AI Usage');
    expect(md.value).toContain('| Provider | Quota | Reset / Window |');
    expect(md.value).toContain('Gemini Models');
    expect(md.value).toContain('**93% left**');
    expect(md.value).toContain('W 57%');
    expect(md.value).toContain('Claude and GPT models');
    expect(md.value).toContain('██████████'.slice(0, Math.round((93 / 100) * 10)));
    expect(md.value).not.toContain('Coming soon');
    expect(md.value).toContain('command:quotadeck.refresh');

    // Shows AGY + CL + CX in remaining mode; depleted (0%) escalates warning background
    const allLive: ProviderSnapshot[] = [
      sampleSnapshots[0],
      {
        id: 'claude',
        shortCode: 'CL',
        name: 'Claude Code',
        status: 'live',
        sourceKind: 'Exact',
        pools: [{ id: 'claude-main', name: 'Claude (Pro)', remainingPct: 55, fiveHourPct: 55, weeklyPct: 20 }],
      },
      {
        id: 'codex',
        shortCode: 'CX',
        name: 'Codex',
        status: 'live',
        sourceKind: 'Exact',
        pools: [{ id: 'codex-main', name: 'Codex (Free)', remainingPct: 0, fiveHourPct: 0 }],
      },
    ];

    sb.update(allLive, { ...sampleConfig, displayMode: 'remaining', statusBarProviders: ['agy-gemini', 'claude', 'codex'], statusBarWarnOnWeekly: false });
    expect(lastCreatedStatusBarItem?.text).toBe('$(warning) AGY: G 93% | CL 55% | CX 0%');
    expect((lastCreatedStatusBarItem?.backgroundColor as MockThemeColor)?.id).toBe('statusBarItem.warningBackground');

    // Tiered Calm Signal: subset low (16%) while another displayed provider is healthy (93%)
    // uses subtle inline `!` without turning the whole Status Bar orange!
    sb.update(
      [
        sampleSnapshots[0],
        {
          id: 'claude',
          shortCode: 'CL',
          name: 'Claude Code',
          status: 'live',
          sourceKind: 'Exact',
          pools: [{ id: 'claude-main', name: 'Claude (Pro)', remainingPct: 16, fiveHourPct: 16, weeklyPct: 80 }],
        },
      ],
      { ...sampleConfig, displayMode: 'remaining', statusBarProviders: ['agy-gemini', 'claude'], statusBarWarnOnWeekly: false }
    );
    expect(lastCreatedStatusBarItem?.text).toBe('$(pulse) AGY: G 93% | CL 16%!');
    expect(lastCreatedStatusBarItem?.backgroundColor).toBeUndefined();

    // Hiding codex from statusBarProviders removes CX and clears warning color
    sb.update(allLive, { ...sampleConfig, displayMode: 'used', statusBarProviders: ['agy-gemini', 'claude'], statusBarWarnOnWeekly: false });
    expect(lastCreatedStatusBarItem?.text).toBe('$(pulse) AGY: G 7% | CL 45% (used)');
    expect(lastCreatedStatusBarItem?.backgroundColor).toBeUndefined();

    const mdBoth = lastCreatedStatusBarItem?.tooltip as MockMarkdownString;
    expect(mdBoth.value).toContain('Claude Code');
    expect(mdBoth.value).toContain('45% used');
    expect(mdBoth.value).toContain('Codex');

    // Claude at 0% must NOT turn status bar red/warning when Gemini is healthy
    sb.update([
      {
        ...sampleSnapshots[0],
        pools: [
          { id: 'agy-gemini', name: 'Gemini Models', remainingPct: 70, fiveHourPct: 70, weeklyPct: 51 },
          { id: 'agy-claude', name: 'Claude and GPT models', remainingPct: 0, fiveHourPct: 0, weeklyPct: 0 },
        ],
      },
    ]);
    expect(lastCreatedStatusBarItem?.text).toBe('$(pulse) AGY: G 70%');
    expect(lastCreatedStatusBarItem?.backgroundColor).toBeUndefined();

    // Friendly warning background <= 20%
    sb.update([
      {
        ...sampleSnapshots[0],
        pools: [{ id: 'agy-gemini', name: 'Gemini Models', remainingPct: 15, fiveHourPct: 15, weeklyPct: 50 }],
      },
    ]);
    expect(lastCreatedStatusBarItem?.text).toBe('$(warning) AGY: G 15%');
    expect((lastCreatedStatusBarItem?.backgroundColor as MockThemeColor)?.id).toBe('statusBarItem.warningBackground');

    // Friendly warning background at 0% (no harsh error red)
    sb.update([
      {
        ...sampleSnapshots[0],
        pools: [{ id: 'agy-gemini', name: 'Gemini Models', remainingPct: 0, fiveHourPct: 0, weeklyPct: 50 }],
      },
    ]);
    expect(lastCreatedStatusBarItem?.text).toBe('$(warning) AGY: G 0%');
    expect((lastCreatedStatusBarItem?.backgroundColor as MockThemeColor)?.id).toBe('statusBarItem.warningBackground');

    // Includes agy-claude in tooltip when explicitly enabled, and shows hidden note when none pinned
    sb.update(allLive, { ...sampleConfig, statusBarProviders: ['agy-gemini', 'agy-claude'] });
    expect(lastCreatedStatusBarItem?.text).toBe('$(pulse) AGY: G 93% | AGY-C 100%');
    expect((lastCreatedStatusBarItem!.tooltip as MockMarkdownString).value).toContain('Claude and GPT models');

    sb.update(allLive, { ...sampleConfig, statusBarProviders: [] });
    expect(lastCreatedStatusBarItem?.text).toBe('$(pulse) AI: --');
    expect((lastCreatedStatusBarItem!.tooltip as MockMarkdownString).value).toContain('hidden from the Status Bar');

    sb.dispose();
    expect(lastCreatedStatusBarItem?.disposed).toBe(true);
  });

  it('DashboardPanel renders Antigravity Weekly & 5h limits and Coming soon providers', async () => {
    let refreshed = false;
    let cleared = false;
    const panel = new DashboardPanel({
      onRefresh: async () => { refreshed = true; },
      onClearHistory: async () => { cleared = true; },
    });
    panel.show(sampleSnapshots, [], sampleConfig);

    expect(lastCreatedPanel!.webview.html).toContain("default-src 'none'");
    const dom = createMockDom(lastCreatedPanel!.webview.html);

    dom.mockWindow.dispatchMessage({
      command: 'state',
      payload: {
        snapshots: sampleSnapshots,
        history: [{ timestamp: new Date().toISOString(), providers: [{ id: 'agy', remainingPct: 53, usedTokens: 0 }] }],
        config: sampleConfig,
        summary: {
          liveCount: 1,
          totalCount: 3,
          lowestPct: 49,
          lowestLabel: 'Claude and GPT models',
          fiveHourSummary: '93% / 100%',
        },
        updatedAt: '09:45:00',
      },
    });

    expect(dom.elements.has('kpiGlance')).toBe(false);
    expect(dom.elements.has('sideToggleBtn')).toBe(false);
    expect(dom.elements.has('statusBarToggles')).toBe(false);
    expect(dom.elements.get('providerFilterTabs')!.innerHTML).toContain('Claude Code');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('Antigravity');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('provider-block multi-pool');
    // Multi-pool card hides redundant header percentage when expanded and suppresses zero-entropy "Exact"
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).not.toContain('pr-min-pct');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).not.toContain('<div class="pr-sub">Exact</div>');
    // Collapsing multi-pool card reveals Bottleneck (Min 93%) on header
    const agyToggle = dom.elements.get('quotaBreakdown')!.querySelectorAll('[data-pr-toggle="agy"]')[0];
    agyToggle.dispatch('click');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('Min 93%');
    // Expand back
    dom.elements.get('quotaBreakdown')!.querySelectorAll('[data-pr-toggle="agy"]')[0].dispatch('click');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('2026-12-01 23:48 +07');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('Claude Code');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('Coming soon');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('data-sb-toggle="agy-gemini"');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('aria-checked="true"');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('aria-checked="false"');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('data-weekly-donut="agy-gemini"');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('weekly-mini tone-healthy');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('weekly-mini tone-medium');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('57%');
    expect(dom.elements.get('historyMeta')!.textContent).toBe('1 snapshots');

    // List / Grid layout toggle works and persists in webview state
    expect(dom.elements.get('quotaBreakdown')!.classList.contains('grid-layout')).toBe(false);
    expect(dom.elements.get('mainShell')!.classList.contains('grid-mode')).toBe(false);
    dom.elements.get('layoutGridBtn')!.dispatch('click');
    expect(dom.elements.get('quotaBreakdown')!.classList.contains('grid-layout')).toBe(true);
    expect(dom.elements.get('mainShell')!.classList.contains('grid-mode')).toBe(true);
    expect(dom.elements.get('layoutGridBtn')!.classList.contains('active')).toBe(true);
    expect(dom.elements.get('layoutListBtn')!.classList.contains('active')).toBe(false);
    expect(dom.getWebviewState().limitsLayout).toBe('grid');
    dom.elements.get('layoutListBtn')!.dispatch('click');
    expect(dom.elements.get('quotaBreakdown')!.classList.contains('grid-layout')).toBe(false);
    expect(dom.elements.get('mainShell')!.classList.contains('grid-mode')).toBe(false);
    expect(dom.getWebviewState().limitsLayout).toBe('list');

    // History stats are open by default with chevron icon; clicking historyToggleBtn collapses them
    expect(dom.elements.get('historyBody')!.classList.contains('collapsed')).toBe(false);
    expect(dom.elements.get('historyToggleBtn')!.getAttribute('aria-expanded')).toBe('true');
    expect(dom.elements.get('historyToggleBtn')!.innerHTML).not.toContain('Hide Graph');
    dom.elements.get('historyToggleBtn')!.dispatch('click');
    expect(dom.elements.get('historyBody')!.classList.contains('collapsed')).toBe(true);
    expect(dom.elements.get('historyToggleBtn')!.getAttribute('aria-expanded')).toBe('false');
    expect(dom.getWebviewState().historyOpen).toBe(false);

    dom.elements.get('refreshBtn')!.dispatch('click');
    expect(dom.sentMessages).toContainEqual({ command: 'refresh' });
    dom.elements.get('modeUsedBtn')!.dispatch('click');
    expect(dom.sentMessages).toContainEqual({ command: 'updateConfig', key: 'displayMode', value: 'used' });

    for (const h of lastCreatedPanel!.messageHandlers) {
      await h({ command: 'refresh' });
      await h({ command: 'clearHistory' });
    }
    expect(refreshed).toBe(true);
    expect(cleared).toBe(true);

    panel.dispose();
    expect(lastCreatedPanel!.disposed).toBe(true);
  });

  it('DashboardPanel shows loading state for Add Agent and Disconnect and resets on actionDone', async () => {
    const panel = new DashboardPanel({
      onRefresh: async () => {},
      onClearHistory: async () => {},
      onConnectProvider: async () => {},
      onDisconnectProvider: async () => {},
    });

    const connectedSnaps: ProviderSnapshot[] = [
      {
        id: 'openrouter',
        shortCode: 'OR',
        name: 'OpenRouter',
        status: 'live',
        sourceKind: 'Exact',
        pools: [{ id: 'openrouter-main', name: 'OpenRouter Credits', remainingPct: 75, balanceAmount: 15 }],
      },
    ];

    panel.show(connectedSnaps, [], sampleConfig);
    const dom = createMockDom(lastCreatedPanel!.webview.html);
    dom.mockWindow.dispatchMessage({
      command: 'state',
      payload: {
        snapshots: connectedSnaps,
        history: [],
        config: sampleConfig,
        summary: { liveCount: 1, totalCount: 1, lowestPct: 75, lowestLabel: 'OpenRouter Credits' },
        updatedAt: '15:15:00',
      },
    });

    const addBtn = dom.elements.get('addAgentBtn')!;
    addBtn.dispatch('click');
    expect(addBtn.disabled).toBe(true);
    expect(dom.elements.get('addAgentBtnLabel')!.textContent).toBe('Adding...');
    expect(dom.elements.get('actionNotice')!.textContent).toContain('Opening Add Agent prompt');

    dom.mockWindow.dispatchMessage({ command: 'actionDone' });
    expect(addBtn.disabled).toBe(false);
    expect(dom.elements.get('addAgentBtnLabel')!.textContent).toBe('Add Agent');
    expect(dom.elements.get('actionNotice')!.textContent).toBe('');

    const disconnectBtn = dom.elements.get('quotaBreakdown')!.querySelectorAll('[data-disconnect-provider="openrouter"]')[0];
    expect(disconnectBtn).toBeTruthy();
    disconnectBtn.dispatch('click');
    expect(disconnectBtn.disabled).toBe(true);
    expect(disconnectBtn.textContent).toBe('Disconnecting...');
    expect(dom.sentMessages).toContainEqual({ command: 'disconnectProvider', providerId: 'openrouter' });

    dom.mockWindow.dispatchMessage({ command: 'actionDone', notice: 'Codex not found — Sign in to Codex' });
    expect(dom.elements.get('actionNotice')!.textContent).toContain('Codex not found');
    const resetDisconnectBtn = dom.elements.get('quotaBreakdown')!.querySelectorAll('[data-disconnect-provider="openrouter"]')[0];
    expect(resetDisconnectBtn.textContent).not.toBe('Disconnecting...');

    panel.dispose();
  });

  it('DashboardPanel supports sorting, status filters, search, inline status bar toggle, and used-mode history', async () => {
    const panel = new DashboardPanel({
      onRefresh: async () => {},
      onClearHistory: async () => {},
    });

    const multiSnapshots: ProviderSnapshot[] = [
      sampleSnapshots[0],
      {
        id: 'claude',
        shortCode: 'CL',
        name: 'Claude Code',
        status: 'live',
        sourceKind: 'Exact',
        pools: [{ id: 'claude-main', name: 'Claude (Pro)', remainingPct: 55, fiveHourPct: 55, weeklyPct: 80, fiveHourReset: '2026-11-26T06:00:00Z' }],
      },
      {
        id: 'codex',
        shortCode: 'CX',
        name: 'Codex',
        status: 'live',
        sourceKind: 'Exact',
        pools: [{ id: 'codex-main', name: 'Codex (Free)', remainingPct: 10, fiveHourPct: 10, fiveHourReset: '2026-11-26T05:50:00Z' }],
      },
    ];

    panel.show(multiSnapshots, [], { ...sampleConfig, displayMode: 'used', statusBarProviders: ['agy-gemini', 'claude'] });
    const dom = createMockDom(lastCreatedPanel!.webview.html);

    dom.mockWindow.dispatchMessage({
      command: 'state',
      payload: {
        snapshots: multiSnapshots.map((s) => ({
          ...s,
          pools: s.pools.map((p) => ({
            ...p,
            nextResetMs: p.id === 'codex-main' ? 1000 : p.id === 'claude-main' ? 2000 : 3000,
            nextResetLabel: p.id === 'codex-main' ? 'in 10m · 12:50' : 'in 1h · 13:40',
          })),
        })),
        history: [
          {
            timestamp: new Date().toISOString(),
            providers: [
              { id: 'agy', remainingPct: 80, usedTokens: 0 },
              { id: 'claude', remainingPct: 60, usedTokens: 0 },
            ],
          },
        ],
        config: { ...sampleConfig, displayMode: 'used', statusBarProviders: ['agy-gemini', 'claude'] },
        summary: { liveCount: 3, totalCount: 3, lowestPct: 10, lowestLabel: 'Codex (Free)' },
        updatedAt: '12:40:00',
      },
    });

    // History bars respect 'used' mode (100 - avg(80, 60) = 30% used)
    const barCols = dom.elements.get('barsRow')!.querySelectorAll('.bar-col');
    expect(barCols.length).toBe(1);
    barCols[0].dispatch('mouseenter');
    expect(dom.elements.get('popPct')!.textContent).toBe('30% used');
    expect(dom.elements.get('popDetail')!.textContent).toContain('AG: 20%');

    // Inline Status Bar switch toggles agy-claude on
    const agyClaudeSwitch = dom.elements.get('quotaBreakdown')!.querySelectorAll('[data-sb-toggle="agy-claude"]')[0];
    expect(agyClaudeSwitch).toBeDefined();
    agyClaudeSwitch.dispatch('click');
    expect(dom.sentMessages).toContainEqual({
      command: 'updateConfig',
      key: 'statusBarProviders',
      value: ['agy-gemini', 'claude', 'agy-claude'],
    });

    // Clicking Claude Code provider tab filters to Claude Code only (inline single-pool card), then clicking All restores all
    const claudeTab = dom.elements.get('providerFilterTabs')!.querySelectorAll('[data-provider="claude"]')[0];
    claudeTab.dispatch('click');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('provider-block single-pool');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('Claude Code');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('· Pro');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).not.toContain('Codex');

    const allTab = dom.elements.get('providerFilterTabs')!.querySelectorAll('[data-provider="all"]')[0];
    allTab.dispatch('click');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('Gemini Models');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('Codex');

    // Balance-only provider & not_connected provider render cleanly with Connect / Status Bar balance
    dom.mockWindow.dispatchMessage({
      command: 'state',
      payload: {
        snapshots: [
          {
            id: 'deepseek',
            shortCode: 'DS',
            name: 'DeepSeek',
            status: 'live',
            sourceKind: 'Exact',
            pools: [{ id: 'deepseek-main', name: 'DeepSeek Balance', balanceAmount: 10.5, balanceCurrency: 'USD' }],
          },
          {
            id: 'openrouter',
            shortCode: 'OR',
            name: 'OpenRouter',
            status: 'not_connected',
            sourceKind: 'Not connected',
            requiresConnect: true,
            pools: [],
            note: 'Connect your OpenRouter API key to track credits',
          },
        ],
        history: [],
        config: { ...sampleConfig, displayMode: 'remaining', statusBarProviders: ['deepseek'] },
        summary: { liveCount: 1, totalCount: 2 },
        updatedAt: '14:45:00',
      },
    });
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('$10.50');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).not.toContain('OpenRouter');
    expect(dom.elements.get('providerFilterTabs')!.innerHTML).not.toContain('OpenRouter');
    dom.elements.get('addAgentBtn')!.dispatch('click');
    expect(dom.sentMessages).toContainEqual({ command: 'connectProvider' });

    panel.dispose();
  });

  it('supports custom low thresholds, pacing badges, and 5h/weekly/USD history filtering', () => {
    const sb = new StatusBarController();
    sb.update(
      [
        {
          id: 'claude',
          shortCode: 'CL',
          name: 'Claude Code',
          status: 'live',
          sourceKind: 'Exact',
          pools: [{ id: 'claude-main', name: 'Claude (Pro)', remainingPct: 30, fiveHourPct: 30, weeklyPct: 80 }],
        },
      ],
      { ...sampleConfig, lowThresholdPct: 35, statusBarProviders: ['claude'] }
    );
    expect(lastCreatedStatusBarItem?.text).toBe('$(warning) CL 30%');
    expect((lastCreatedStatusBarItem?.backgroundColor as MockThemeColor)?.id).toBe('statusBarItem.warningBackground');
    sb.dispose();

    const panel = new DashboardPanel({
      onRefresh: async () => {},
      onClearHistory: async () => {},
    });
    const nowIso = new Date().toISOString();
    panel.show([], [], sampleConfig);
    const dom = createMockDom(lastCreatedPanel!.webview.html);
    dom.mockWindow.dispatchMessage({
      command: 'state',
      payload: {
        snapshots: [
          {
            id: 'claude',
            shortCode: 'CL',
            name: 'Claude Code',
            status: 'live',
            sourceKind: 'Exact',
            pools: [
              {
                id: 'claude-main',
                name: 'Claude (Pro)',
                remainingPct: 30,
                fiveHourPct: 30,
                weeklyPct: 80,
                pacing: { window: 'weekly', level: 'on_pace', ratio: 0.8, label: 'Weekly: On pace', detail: '20% used in 25% of Weekly window' },
              },
            ],
          },
        ],
        history: [
          {
            timestamp: nowIso,
            providers: [
              {
                id: 'claude',
                remainingPct: 30,
                usedTokens: 0,
                pools: [{ id: 'claude-main', remainingPct: 30, fiveHourPct: 30, weeklyPct: 80 }],
              },
              {
                id: 'deepseek',
                remainingPct: 0,
                usedTokens: 0,
                balanceAmount: 14.25,
                balanceCurrency: 'USD',
                pools: [{ id: 'deepseek-main', balanceAmount: 14.25, balanceCurrency: 'USD' }],
              },
            ],
          },
        ],
        config: { ...sampleConfig, lowThresholdPct: 35 },
        summary: { liveCount: 1, totalCount: 1 },
        updatedAt: '11:15:00',
      },
    });

    // 30% <= custom lowThresholdPct 35 -> tone-low + pacing badge rendered
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('q-fill tone-low warn');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('pacing-badge on_pace');
    expect(dom.elements.get('quotaBreakdown')!.innerHTML).toContain('Weekly: On pace');

    // Overall bar hover shows DeepSeek USD balance in popDetail
    const allBars = dom.elements.get('barsRow')!.querySelectorAll('.bar-col');
    expect(allBars.length).toBe(1);
    allBars[0].dispatch('mouseenter');
    expect(dom.elements.get('popDetail')!.textContent).toContain('DEEPSEEK: $14.25');

    // Switch historyWindowSelect to 'weekly' -> plots weeklyPct 80%
    const winSelect = dom.elements.get('historyWindowSelect')!;
    winSelect.value = 'weekly';
    winSelect.dispatch('change');
    const wkBars = dom.elements.get('barsRow')!.querySelectorAll('.bar-col');
    expect(wkBars.length).toBe(1);
    wkBars[0].dispatch('mouseenter');
    expect(dom.elements.get('popPct')!.textContent).toBe('80% left');

    panel.dispose();
  });

  it('supports Dashboard auto-reload selector, Smart toggle, and live poll status display', () => {
    const configUpdates: Array<{ key: string; value: unknown }> = [];
    const panel = new DashboardPanel({
      onRefresh: async () => {},
      onClearHistory: async () => {},
      onUpdateConfig: async (key, value) => {
        configUpdates.push({ key, value });
      },
    });

    panel.show(
      sampleSnapshots,
      [],
      { ...sampleConfig, pollingIntervalSeconds: 300, smartPolling: true },
      {
        mode: 'active',
        intervalSeconds: 60,
        baseSeconds: 300,
        smartEnabled: true,
        activeRemainingCooldown: 3,
        urgencyReason: 'low',
        nextPollAtMs: Date.now() + 45_000,
      }
    );
    const dom = createMockDom(lastCreatedPanel!.webview.html);
    dom.mockWindow.dispatchMessage({
      command: 'state',
      payload: {
        snapshots: sampleSnapshots,
        history: [],
        config: { ...sampleConfig, pollingIntervalSeconds: 300, smartPolling: true },
        pollStatus: {
          mode: 'active',
          intervalSeconds: 60,
          baseSeconds: 300,
          smartEnabled: true,
          activeRemainingCooldown: 3,
          urgencyReason: 'low',
          nextPollAtMs: Date.now() + 45_000,
        },
        updatedAt: '14:42:00',
      },
    });

    expect(dom.elements.get('updatedAt')!.textContent).toContain('Active 1m (low)');
    expect(dom.elements.get('updatedAt')!.textContent).toContain('Next ');
    expect(dom.elements.get('pollIntervalSelect')!.value).toBe('300');
    expect(dom.elements.get('smartPollBtn')!.classList.contains('active')).toBe(true);

    dom.elements.get('pollIntervalSelect')!.value = '60';
    dom.elements.get('pollIntervalSelect')!.dispatch('change');
    dom.elements.get('smartPollBtn')!.dispatch('click');

    expect(dom.sentMessages).toContainEqual({ command: 'updateConfig', key: 'pollingIntervalSeconds', value: 60 });
    expect(dom.sentMessages).toContainEqual({ command: 'updateConfig', key: 'smartPolling', value: false });

    panel.dispose();
  });

  it('renders Re-check button on unavailable local provider cards and sends connectProvider', () => {
    const panel = new DashboardPanel({
      onRefresh: async () => {},
      onClearHistory: async () => {},
      onUpdateConfig: async () => {},
    });

    const unavailableClaude: ProviderSnapshot = {
      id: 'claude',
      shortCode: 'CL',
      name: 'Claude Code',
      status: 'unavailable',
      sourceKind: 'Unavailable',
      note: 'Claude OAuth token rejected (401) — open Claude Code & send a prompt, then Re-check',
      pools: [],
    };

    panel.show([unavailableClaude], [], sampleConfig);
    const dom = createMockDom(lastCreatedPanel!.webview.html);
    dom.mockWindow.dispatchMessage({
      command: 'state',
      payload: {
        snapshots: [unavailableClaude],
        history: [],
        config: sampleConfig,
        updatedAt: '00:00:00',
      },
    });

    const breakdownEl = dom.elements.get('quotaBreakdown')!;
    expect(breakdownEl.innerHTML).toContain('Re-check');
    const recheckBtn = breakdownEl.querySelectorAll('[data-connect-provider="claude"]')[0];
    expect(recheckBtn).toBeDefined();

    recheckBtn.dispatch('click');
    expect(recheckBtn.textContent).toBe('Checking...');
    expect(recheckBtn.disabled).toBe(true);
    expect(dom.elements.get('actionNotice')!.textContent).toContain('Checking claude...');
    expect(dom.sentMessages).toContainEqual({ command: 'connectProvider', providerId: 'claude' });

    panel.dispose();
  });

  it('extension activate() wires commands and disposes cleanly', async () => {
    const tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-usage-ext-'));
    tempDirs.push(tmpStorage);
    const subscriptions: Array<{ dispose: () => void }> = [];

    activate(
      {
        subscriptions,
        globalStorageUri: { fsPath: tmpStorage, toString: () => tmpStorage },
        extensionUri: { fsPath: tmpStorage, toString: () => tmpStorage },
        secrets: {
          get: async () => undefined,
          store: async () => {},
          delete: async () => {},
          onDidChange: () => ({ dispose: () => {} }),
        },
      } as never,
      {
        providers: [
          {
            id: 'mock-agent',
            fetchSnapshot: async () => ({
              id: 'mock-agent',
              shortCode: 'MA',
              name: 'Mock Agent',
              status: 'live',
              sourceKind: 'Exact',
              pools: [{ id: 'mock-main', name: 'Mock Pool', remainingPct: 88, fiveHourPct: 88 }],
            }),
          },
        ],
      }
    );

    expect(registeredCommands.has('quotadeck.openDashboard')).toBe(true);
    expect(registeredCommands.has('quotadeck.refresh')).toBe(true);
    expect(registeredCommands.has('quotadeck.connectProvider')).toBe(true);
    expect(registeredCommands.has('quotadeck.disconnectProvider')).toBe(true);
    expect(registeredCommands.has('quotadeck.copySummary')).toBe(true);

    await registeredCommands.get('quotadeck.openDashboard')!();
    expect(lastCreatedPanel).not.toBeNull();

    for (const sub of subscriptions) sub.dispose();
    deactivate();
    expect(lastCreatedPanel!.disposed).toBe(true);
  });

  it('formatQuotaSummary strips notes/secrets and isAllowedExternalUrl enforces host allowlist', () => {
    const summary = formatQuotaSummary(
      [
        {
          id: 'claude',
          shortCode: 'CL',
          name: 'Claude Code',
          status: 'live',
          sourceKind: 'Exact',
          note: 'secret_path=/Users/test/.claude/.credentials.json',
          pools: [{ id: 'claude-main', name: 'Claude (Pro)', remainingPct: 72, fiveHourPct: 72, weeklyPct: 88 }],
        },
        {
          id: 'codex',
          shortCode: 'CX',
          name: 'Codex',
          status: 'not_connected',
          sourceKind: 'Not connected',
          pools: [],
        },
      ],
      'remaining',
      new Date('2026-11-29T13:50:00Z')
    );

    expect(summary).toContain('Claude Code · Claude (Pro): 72% left (Weekly 88%)');
    expect(summary).not.toContain('secret_path');
    expect(summary).not.toContain('.credentials.json');
    expect(summary).not.toContain('Codex');

    expect(isAllowedExternalUrl('https://marketplace.visualstudio.com/items?itemName=pornput-s.quotadeck')).toBe(true);
    expect(isAllowedExternalUrl('https://open-vsx.org/extension/pornput-s/quotadeck')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/ChuBu0012/vscode-extension/issues')).toBe(true);
    expect(isAllowedExternalUrl('http://github.com/ChuBu0012/vscode-extension')).toBe(false);
    expect(isAllowedExternalUrl('https://evil.example.com/phish')).toBe(false);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
  });

  it('StatusBarController warns with · W% when weeklyPct <= lowPct and honors statusBarWarnOnWeekly', () => {
    const sb = new StatusBarController();
    const snap: ProviderSnapshot = {
      id: 'agy',
      shortCode: 'AG',
      name: 'Antigravity',
      status: 'live',
      sourceKind: 'Exact',
      pools: [
        {
          id: 'agy-gemini',
          name: 'Gemini Models',
          remainingPct: 91,
          fiveHourPct: 91,
          weeklyPct: 17,
        },
      ],
    };

    sb.update([snap], {
      pollingIntervalSeconds: 300,
      displayMode: 'remaining',
      statusBarProviders: ['agy-gemini'],
      lowThresholdPct: 20,
      statusBarWarnOnWeekly: true,
    });
    expect(lastCreatedStatusBarItem!.text).toContain('$(warning) AGY: G 91% · W17%');
    expect(lastCreatedStatusBarItem!.backgroundColor).toBeDefined();

    sb.update([snap], {
      pollingIntervalSeconds: 300,
      displayMode: 'remaining',
      statusBarProviders: ['agy-gemini'],
      lowThresholdPct: 20,
      statusBarWarnOnWeekly: false,
    });
    expect(lastCreatedStatusBarItem!.text).toBe('$(pulse) AGY: G 91%');
    expect(lastCreatedStatusBarItem!.backgroundColor).toBeUndefined();

    sb.dispose();
  });
});
