export type ThemePreset = 'native' | 'github' | 'editorial';
export type ReadingWidth = 'normal' | 'wide';
export type VsCodeColorThemeKind = 'light' | 'dark' | 'high-contrast';

export interface DocumentStats {
  wordCount: number;
  readingTimeMinutes: number;
}

export interface MarkDeckConfig {
  theme: ThemePreset;
  readingWidth: ReadingWidth;
  fontSize: number;
  codeWordWrap: boolean;
  scrollSync: boolean;
  openInNewTab: boolean;
  autoOpen: boolean;
  showHeader: boolean;
  allowRemoteImages: boolean;
  trustedIframeHosts: string[];
  customCss: string;
  customCssPath: string;
  /** True when customCssPath originated from workspace/folder settings rather than User Global settings. */
  customCssPathFromWorkspace?: boolean;
}

export interface TocItem {
  id: string;
  level: number;
  text: string;
  line: number;
}

export interface FrontmatterField {
  key: string;
  value: string;
  isList?: boolean;
  items?: string[];
}

export interface FrontmatterData {
  format: 'yaml' | 'toml';
  fields: FrontmatterField[];
  raw: string;
}

export interface RenderResult {
  html: string;
  toc: TocItem[];
  frontmatter: FrontmatterData | null;
  stats: DocumentStats;
  lineCount: number;
  mermaidCount: number;
}

export interface RenderOptions {
  isWorkspaceTrusted: boolean;
  trustedIframeHosts: readonly string[];
  allowRemoteImages: boolean;
  isReadOnly?: boolean;
  codeWordWrap?: boolean;
  resolveImageUri?: (rawSrc: string) => string;
}

export interface SerializedPreviewState {
  documentUri: string;
  pinned: boolean;
  scrollSync: boolean;
}

export type HostToWebviewMessage =
  | {
      type: 'render';
      payload: {
        documentUri: string;
        fileName: string;
        html: string;
        toc: TocItem[];
        frontmatter: FrontmatterData | null;
        stats: DocumentStats;
        lineCount: number;
        theme: ThemePreset;
        readingWidth: ReadingWidth;
        fontSize: number;
        codeWordWrap: boolean;
        scrollSync: boolean;
        pinned: boolean;
        isReadOnly: boolean;
        tocOpen: boolean;
        restoreScrollTop: number | null;
        pendingAnchor: string | null;
        showHeader: boolean;
        colorThemeKind: VsCodeColorThemeKind;
        isWorkspaceTrusted: boolean;
        trustedIframeHosts: string[];
        customCss: string;
        version: number;
      };
    }
  | {
      type: 'scrollToLine';
      line: number;
    }
  | {
      type: 'scrollToAnchor';
      anchor: string;
    }
  | {
      type: 'toggleToc';
    }
  | {
      type: 'updateState';
      payload: {
        pinned?: boolean;
        scrollSync?: boolean;
        theme?: ThemePreset;
        readingWidth?: ReadingWidth;
        fontSize?: number;
        codeWordWrap?: boolean;
        showHeader?: boolean;
        colorThemeKind?: VsCodeColorThemeKind;
        customCss?: string;
      };
    }
  | {
      type: 'requestExportSnapshot';
      requestId: string;
      mode: 'saveHtml' | 'openBrowser' | 'copyHtml';
    };

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'revealLine'; line: number }
  | { type: 'jumpToLine'; line: number }
  | { type: 'openSource' }
  | { type: 'saveScrollPosition'; scrollTop: number }
  | { type: 'setTocOpen'; open: boolean }
  | { type: 'toggleTask'; line: number; checked: boolean }
  | { type: 'openLink'; href: string }
  | { type: 'togglePin' }
  | { type: 'toggleScrollSync'; enabled: boolean }
  | { type: 'setTheme'; theme: ThemePreset }
  | { type: 'setReadingWidth'; width: ReadingWidth }
  | { type: 'setFontSize'; fontSize: number }
  | { type: 'requestExport'; mode: 'saveHtml' | 'openBrowser' | 'copyHtml' }
  | {
      type: 'exportSnapshot';
      requestId: string;
      mode: 'saveHtml' | 'openBrowser' | 'copyHtml';
      articleHtml: string;
    }
  | { type: 'savePng'; dataUrl: string; suggestedName: string };
