import { afterEach, describe, expect, it, mock } from 'bun:test';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

let workspaceTrusted = true;
let workspaceFolders: Array<{ uri: { fsPath: string; toString: () => string } }> = [];
let activeColorThemeKind = 2; // Dark
const openedExternalUrls: string[] = [];
const openedDocuments: string[] = [];
const appliedEdits: Array<{ text: string }> = [];
const clipboardWrites: string[] = [];
const statusMessages: string[] = [];

const inspectValues: Record<
  string,
  {
    defaultValue?: unknown;
    globalValue?: unknown;
    workspaceValue?: unknown;
    workspaceFolderValue?: unknown;
  }
> = {};
const configValues: Record<string, unknown> = {};

interface FakePanel {
  title: string;
  active: boolean;
  disposed: boolean;
  iconPath: unknown;
  viewColumn: number;
  posted: unknown[];
  messageListeners: Array<(msg: unknown) => unknown>;
  disposeListeners: Array<() => void>;
  webview: {
    html: string;
    cspSource: string;
    options: unknown;
    asWebviewUri: (u: { fsPath: string }) => { toString: () => string };
    postMessage: (msg: unknown) => Promise<boolean>;
    onDidReceiveMessage: (cb: (msg: unknown) => unknown) => { dispose: () => void };
  };
  reveal: () => void;
  onDidDispose: (cb: () => void) => { dispose: () => void };
  dispose: () => void;
}

const createdPanels: FakePanel[] = [];
const mockDocsByPath = new Map<string, FakeTextDocument>();

interface FakeTextDocument {
  uri: { scheme: string; fsPath: string; toString: () => string };
  fileName: string;
  languageId: string;
  lineCount: number;
  getText: () => string;
  lineAt: (idx: number) => { text: string; range: { start: number; end: number } };
}

class FakeUri {
  constructor(
    public readonly scheme: string,
    public readonly fsPath: string,
    private readonly raw?: string
  ) {}
  toString(): string {
    return this.raw ?? `${this.scheme}://${this.fsPath}`;
  }
  static file(fsPath: string): FakeUri {
    return new FakeUri('file', fsPath);
  }
  static parse(raw: string): FakeUri {
    const stripped = raw.replace(/^file:\/\//, '');
    return new FakeUri(raw.startsWith('http') ? 'https' : 'file', stripped, raw);
  }
  static joinPath(base: { fsPath: string }, ...parts: string[]): FakeUri {
    return new FakeUri('file', path.join(base.fsPath, ...parts));
  }
}

function makeFakeDoc(fsPath: string, content: string, scheme = 'file'): FakeTextDocument {
  const lines = content.split('\n');
  return {
    uri: new FakeUri(scheme, fsPath),
    fileName: fsPath,
    languageId: 'markdown',
    lineCount: lines.length,
    getText: () => content,
    lineAt: (idx: number) => ({ text: lines[idx] ?? '', range: { start: idx, end: idx } }),
  };
}

function makeFakePanel(title: string, viewColumn = 2): FakePanel {
  const panel: FakePanel = {
    title,
    active: true,
    disposed: false,
    iconPath: undefined,
    viewColumn,
    posted: [],
    messageListeners: [],
    disposeListeners: [],
    webview: {
      html: '',
      cspSource: 'vscode-webview://mddeck-test',
      options: {},
      asWebviewUri: (u) => ({ toString: () => `vscode-webview-resource://${u.fsPath}` }),
      postMessage: async (msg) => {
        panel.posted.push(msg);
        return true;
      },
      onDidReceiveMessage: (cb) => {
        panel.messageListeners.push(cb);
        return { dispose: () => {} };
      },
    },
    reveal: () => {},
    onDidDispose: (cb) => {
      panel.disposeListeners.push(cb);
      return { dispose: () => {} };
    },
    dispose: () => {
      panel.disposed = true;
      for (const h of panel.disposeListeners) {
        h();
      }
    },
  };
  return panel;
}

class FakeWorkspaceEdit {
  replace(_uri: unknown, _range: unknown, text: string) {
    appliedEdits.push({ text });
  }
}

mock.module('vscode', () => ({
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
  ConfigurationTarget: { Global: 1 },
  ViewColumn: { Active: -1, Beside: -2, One: 1 },
  TextEditorRevealType: { AtTop: 1, InCenter: 2 },
  Range: class {
    constructor(public a: unknown, public b?: unknown) {}
  },
  Position: class {
    constructor(public line: number, public col: number) {}
  },
  Selection: class {
    constructor(public a: unknown, public b: unknown) {}
  },
  RelativePattern: class {
    constructor(public base: unknown, public pattern: string) {}
  },
  WorkspaceEdit: FakeWorkspaceEdit,
  Uri: FakeUri,
  env: {
    openExternal: async (uri: { toString: () => string }) => {
      openedExternalUrls.push(uri.toString());
      return true;
    },
    clipboard: {
      writeText: async (text: string) => {
        clipboardWrites.push(text);
      },
    },
  },
  workspace: {
    get isTrusted() {
      return workspaceTrusted;
    },
    get workspaceFolders() {
      return workspaceFolders;
    },
    getWorkspaceFolder: () => workspaceFolders[0],
    getConfiguration: () => ({
      get: <T>(key: string, fallback: T): T =>
        (configValues[key] as T | undefined) ?? fallback,
      inspect: <T>(key: string) => inspectValues[key] as T,
      update: async (key: string, val: unknown) => {
        configValues[key] = val;
      },
    }),
    openTextDocument: async (uri: { fsPath: string }) => {
      openedDocuments.push(uri.fsPath);
      const found = mockDocsByPath.get(uri.fsPath);
      if (!found) {
        throw new Error(`Not found: ${uri.fsPath}`);
      }
      return found;
    },
    applyEdit: async () => true,
    createFileSystemWatcher: () => ({
      onDidChange: () => ({ dispose: () => {} }),
      onDidCreate: () => ({ dispose: () => {} }),
      onDidDelete: () => ({ dispose: () => {} }),
      dispose: () => {},
    }),
    onDidChangeTextDocument: () => ({ dispose: () => {} }),
    onDidSaveTextDocument: () => ({ dispose: () => {} }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    onDidGrantWorkspaceTrust: () => ({ dispose: () => {} }),
  },
  window: {
    get activeColorTheme() {
      return { kind: activeColorThemeKind };
    },
    activeTextEditor: undefined as unknown,
    visibleTextEditors: [] as unknown[],
    createWebviewPanel: (_id: string, title: string) => {
      const panel = makeFakePanel(title);
      createdPanels.push(panel);
      return panel;
    },
    showTextDocument: async () => ({ selection: null, revealRange: () => {} }),
    setStatusBarMessage: (msg: string) => {
      statusMessages.push(msg);
      return { dispose: () => {} };
    },
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    onDidChangeTextEditorVisibleRanges: () => ({ dispose: () => {} }),
    onDidChangeActiveColorTheme: () => ({ dispose: () => {} }),
  },
}));

const { getColorThemeKind, getMDDeckConfig, normalizeFontSize, normalizeTheme, normalizeWidth } =
  await import('../src/config');
const { MDDeckPreviewManager } = await import('../src/preview/previewManager');
const { MDDeckStateStore } = await import('../src/storage/stateStore');

describe('MDDeck Config Trust Boundaries', () => {
  afterEach(() => {
    workspaceTrusted = true;
    workspaceFolders = [];
    for (const k of Object.keys(inspectValues)) {
      delete inspectValues[k];
    }
    for (const k of Object.keys(configValues)) {
      delete configValues[k];
    }
  });

  it('normalizes theme, readingWidth, fontSize, and color theme kind cleanly', () => {
    expect(normalizeTheme('github')).toBe('github');
    expect(normalizeTheme('unknown')).toBe('native');
    expect(normalizeWidth('wide')).toBe('wide');
    expect(normalizeWidth('invalid')).toBe('normal');
    expect(normalizeFontSize(99)).toBe(22);
    expect(normalizeFontSize(5)).toBe(12);
    expect(normalizeFontSize(14.3)).toBe(14.5);
    expect(normalizeFontSize(NaN)).toBe(15.5);

    activeColorThemeKind = 1;
    expect(getColorThemeKind()).toBe('light');
    activeColorThemeKind = 3;
    expect(getColorThemeKind()).toBe('high-contrast');
    activeColorThemeKind = 2;
    expect(getColorThemeKind()).toBe('dark');
  });

  it('blocks workspace overrides for trustedIframeHosts and trust-gates workspace customCssPath', () => {
    inspectValues.trustedIframeHosts = {
      defaultValue: ['www.youtube.com'],
      globalValue: ['www.youtube.com'],
      workspaceValue: ['evil.example.com'],
    };
    inspectValues.customCss = {
      globalValue: 'body { color: red; }',
      workspaceValue: 'body { background: url(https://evil.tld); }',
    };
    inspectValues.customCssPath = {
      globalValue: '',
      workspaceValue: './docs/custom.css',
    };

    // Untrusted workspace: workspace customCss & customCssPath MUST be ignored
    workspaceTrusted = false;
    const untrustedCfg = getMDDeckConfig();
    expect(untrustedCfg.trustedIframeHosts).toEqual(['www.youtube.com']);
    expect(untrustedCfg.customCss).toBe('body { color: red; }');
    expect(untrustedCfg.customCssPath).toBe('');
    expect(untrustedCfg.customCssPathFromWorkspace).toBe(false);

    // Trusted workspace: workspace customCssPath is allowed & flagged as workspace-originated,
    // while trustedIframeHosts STILL ignores workspaceValue!
    workspaceTrusted = true;
    const trustedCfg = getMDDeckConfig();
    expect(trustedCfg.trustedIframeHosts).toEqual(['www.youtube.com']);
    expect(trustedCfg.customCssPath).toBe('./docs/custom.css');
    expect(trustedCfg.customCssPathFromWorkspace).toBe(true);
  });
});

describe('MDDeckPreviewManager & MDDeckPreviewPanel Integration', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    createdPanels.length = 0;
    openedExternalUrls.length = 0;
    openedDocuments.length = 0;
    appliedEdits.length = 0;
    clipboardWrites.length = 0;
    statusMessages.length = 0;
    mockDocsByPath.clear();
    workspaceFolders = [];
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  function makeStateStore() {
    const store = new Map<string, unknown>();
    return new MDDeckStateStore({
      get: <T>(k: string, def?: T) => (store.has(k) ? (store.get(k) as T) : (def as T)),
      update: async (k: string, v: unknown) => {
        store.set(k, v);
      },
      keys: () => Array.from(store.keys()),
    });
  }

  it('opens preview, renders SVG toolbar, enforces link containment, sanitizes exports, and restores via serializer', async () => {
    const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mddeck-mgr-ws-'));
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mddeck-mgr-out-'));
    tempDirs.push(wsDir, outsideDir);

    const docPath = path.join(wsDir, 'spec.md');
    const siblingPath = path.join(wsDir, 'linked.md');
    const outsidePath = path.join(outsideDir, 'secret.md');
    await fs.writeFile(docPath, '# Spec\n\n- [ ] Task one\n', 'utf8');
    await fs.writeFile(siblingPath, '# Linked\n', 'utf8');
    await fs.writeFile(outsidePath, '# Secret\n', 'utf8');

    const doc = makeFakeDoc(docPath, '# Spec\n\n- [ ] Task one\n');
    const siblingDoc = makeFakeDoc(siblingPath, '# Linked\n');
    mockDocsByPath.set(docPath, doc);
    mockDocsByPath.set(siblingPath, siblingDoc);
    workspaceFolders = [{ uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }];

    const extUri = { scheme: 'file', fsPath: path.resolve(__dirname, '..'), toString: () => '' };
    const logger = { info: () => {}, warn: () => {}, error: () => {}, dispose: () => {} };
    const manager = new MDDeckPreviewManager(extUri as never, makeStateStore(), logger);

    await manager.openPreview(-2, doc.uri as never);
    expect(createdPanels).toHaveLength(1);
    const panel = createdPanels[0];

    // Verify upgraded SVG toolbar & Aa global scope notice in shell HTML
    expect(panel.webview.html).toContain('md-ui-icon');
    expect(panel.webview.html).toContain('Applies globally via VS Code User Settings');

    const flush = () => new Promise((r) => setTimeout(r, 20));

    // Trigger ready -> posts render payload
    for (const h of panel.messageListeners) {
      h({ type: 'ready' });
    }
    await flush();
    expect(panel.posted.some((m) => (m as { type?: string }).type === 'render')).toBe(true);

    // Task toggle applies workspace edit on writable doc
    for (const h of panel.messageListeners) {
      h({ type: 'toggleTask', line: 2, checked: true });
    }
    await flush();
    expect(appliedEdits.some((e) => e.text === '- [x] Task one')).toBe(true);

    // Link navigation: allows https and in-workspace relative link; blocks command: and ../ traversal
    for (const h of panel.messageListeners) {
      h({ type: 'openLink', href: 'https://example.com' });
      h({ type: 'openLink', href: './linked.md' });
      h({ type: 'openLink', href: 'command:workbench.action.terminal.new' });
      h({ type: 'openLink', href: path.relative(wsDir, outsidePath) });
    }
    await flush();
    expect(openedExternalUrls).toContain('https://example.com');
    expect(openedDocuments).toContain(siblingPath);
    expect(openedDocuments).not.toContain(outsidePath);
    expect(statusMessages.some((m) => m.includes('Blocked disallowed link scheme'))).toBe(true);
    expect(statusMessages.some((m) => m.includes('Blocked link outside workspace'))).toBe(true);

    // Host-side export sanitization strips script/onerror from IPC payload before copyHtml
    for (const h of panel.messageListeners) {
      h({
        type: 'exportSnapshot',
        requestId: 'r1',
        mode: 'copyHtml',
        articleHtml: '<p>Safe</p><script>alert(1)</script><img/onerror="pwn()" src="x">',
      });
    }
    await flush();
    expect(clipboardWrites[0]).toContain('<p>Safe</p>');
    expect(clipboardWrites[0]).not.toContain('<script');
    expect(clipboardWrites[0]).not.toContain('onerror');

    // Toggle pin updates panel title
    manager.togglePinActive();
    expect(panel.title).toContain('[Pinned]');

    // WebviewPanelSerializer: disposes panel when serialized state is missing documentUri
    const badPanel = makeFakePanel('Bad');
    await manager.deserializeWebviewPanel(badPanel as never, {});
    expect(badPanel.disposed).toBe(true);

    // WebviewPanelSerializer: restores valid documentUri panel cleanly
    const restoredPanel = makeFakePanel('Restored');
    await manager.deserializeWebviewPanel(restoredPanel as never, {
      documentUri: doc.uri.toString(),
      pinned: true,
      scrollSync: false,
    });
    expect(restoredPanel.disposed).toBe(false);
    expect(restoredPanel.title).toBe('[Pinned] spec.md');

    manager.dispose();
    expect(panel.disposed).toBe(true);
    expect(restoredPanel.disposed).toBe(true);
  });
});
