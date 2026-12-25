import type * as vscode from 'vscode';
import { normalizeFontSize, normalizeTheme, normalizeWidth } from '../config';
import type { ReadingWidth, ThemePreset } from '../types';

const GLOBAL_PREFS_KEY = 'markdeck.globalPrefs.v1';
const FILE_STATE_MAP_KEY = 'markdeck.fileStateMap.v1';
const MAX_FILE_ENTRIES = 100;

export interface GlobalReaderPrefs {
  theme?: ThemePreset;
  readingWidth?: ReadingWidth;
  fontSize?: number;
}

export interface FileViewState {
  tocOpen?: boolean;
  scrollTop?: number;
  updatedAt: number;
}

type FileStateMap = Record<string, FileViewState>;

/**
 * Smart Hybrid State Store:
 * - Global (globalState): theme preset, reading width, font size.
 * - Per-file (workspaceState, LRU capped at 100 URIs): TOC open/closed, scroll position.
 */
export class MarkDeckStateStore {
  constructor(
    private readonly globalState: vscode.Memento,
    private readonly workspaceState: vscode.Memento
  ) {}

  public getGlobalPrefs(): GlobalReaderPrefs {
    const raw = this.globalState.get<Record<string, unknown>>(GLOBAL_PREFS_KEY);
    if (!raw || typeof raw !== 'object') {
      return {};
    }
    const prefs: GlobalReaderPrefs = {};
    if (raw.theme !== undefined) {
      prefs.theme = normalizeTheme(raw.theme);
    }
    if (raw.readingWidth !== undefined) {
      prefs.readingWidth = normalizeWidth(raw.readingWidth);
    }
    if (raw.fontSize !== undefined) {
      prefs.fontSize = normalizeFontSize(raw.fontSize);
    }
    return prefs;
  }

  public async updateGlobalPrefs(patch: GlobalReaderPrefs): Promise<void> {
    const current = this.getGlobalPrefs();
    const next: GlobalReaderPrefs = {
      ...current,
      ...patch,
    };
    await this.globalState.update(GLOBAL_PREFS_KEY, next);
  }

  public getFileState(uri: string): FileViewState | undefined {
    const map = this.workspaceState.get<FileStateMap>(FILE_STATE_MAP_KEY);
    if (!map || typeof map !== 'object') {
      return undefined;
    }
    return map[uri];
  }

  public async updateFileState(
    uri: string,
    patch: Partial<Pick<FileViewState, 'tocOpen' | 'scrollTop'>>
  ): Promise<void> {
    const existing = this.workspaceState.get<FileStateMap>(FILE_STATE_MAP_KEY);
    const map: FileStateMap = existing && typeof existing === 'object' ? { ...existing } : {};

    const prev = map[uri];
    map[uri] = {
      ...prev,
      ...patch,
      updatedAt: Date.now(),
    };

    // Enforce LRU cap of MAX_FILE_ENTRIES
    const entries = Object.entries(map);
    if (entries.length > MAX_FILE_ENTRIES) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
      const trimmed: FileStateMap = {};
      for (const [k, v] of entries.slice(0, MAX_FILE_ENTRIES)) {
        trimmed[k] = v;
      }
      await this.workspaceState.update(FILE_STATE_MAP_KEY, trimmed);
      return;
    }

    await this.workspaceState.update(FILE_STATE_MAP_KEY, map);
  }
}
