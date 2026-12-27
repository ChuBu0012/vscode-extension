const FILE_STATE_MAP_KEY = 'mddeck.fileStateMap.v1';
export const MAX_FILE_ENTRIES = 100;

export interface MementoLike {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void> | Promise<void>;
}

export interface FileViewState {
  tocOpen?: boolean;
  scrollTop?: number;
  updatedAt: number;
}

type FileStateMap = Record<string, FileViewState>;

/**
 * Per-file view state store (LRU capped at 100 URIs) backed by VS Code `workspaceState`.
 * Global preferences (theme, readingWidth, fontSize) live directly in VS Code User Settings
 * (`mddeck.*`) as the Single Source of Truth.
 */
export class MDDeckStateStore {
  constructor(private readonly workspaceState: MementoLike) {}

  public getFileState(uri: string): FileViewState | undefined {
    const map = this.workspaceState.get<FileStateMap>(FILE_STATE_MAP_KEY);
    if (!map || typeof map !== 'object') {
      return undefined;
    }
    return map[uri];
  }

  public async updateFileState(
    uri: string,
    patch: Partial<Pick<FileViewState, 'tocOpen' | 'scrollTop'>>,
    nowMs = Date.now()
  ): Promise<void> {
    const existing = this.workspaceState.get<FileStateMap>(FILE_STATE_MAP_KEY);
    const map: FileStateMap = existing && typeof existing === 'object' ? { ...existing } : {};

    const prev = map[uri];
    map[uri] = {
      ...prev,
      ...patch,
      updatedAt: nowMs,
    };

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
