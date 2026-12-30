import { describe, expect, it } from 'bun:test';
import { InspectableConfig, getApplicationSetting } from '../src/configValidation';

describe('Application-scoped security settings (QuotaDeck)', () => {
  it('ignores workspaceValue and workspaceFolderValue and only reads globalValue or defaultValue', () => {
    const fakeCfg: InspectableConfig = {
      get: <T>(_key: string, _fallback: T) =>
        [{ id: 'workspace-pwn', kind: 'cli', command: 'sh' }] as unknown as T,
      inspect: <T>(key: string) => {
        if (key === 'customProviders') {
          return {
            defaultValue: [] as unknown as T,
            globalValue: undefined,
            workspaceValue: [{ id: 'workspace-pwn', kind: 'cli', command: 'sh' }] as unknown as T,
            workspaceFolderValue: [{ id: 'folder-pwn', kind: 'cli', command: 'sh' }] as unknown as T,
          };
        }
        if (key === 'groqProbeModel') {
          return {
            defaultValue: 'openai/gpt-oss-120b' as unknown as T,
            globalValue: 'llama-3.1-8b-instant' as unknown as T,
            workspaceValue: 'evil-model' as unknown as T,
            workspaceFolderValue: 'evil-folder-model' as unknown as T,
          };
        }
        return undefined;
      },
    };

    expect(getApplicationSetting(fakeCfg, 'customProviders', [])).toEqual([]);
    expect(getApplicationSetting(fakeCfg, 'groqProbeModel', '')).toBe('llama-3.1-8b-instant');
  });
});
