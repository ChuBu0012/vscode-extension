import { describe, expect, it } from 'bun:test';
import type * as vscode from 'vscode';
import { getApplicationSetting } from '../src/config';

describe('Application-scoped security settings (QuotaDeck)', () => {
  it('ignores workspaceValue and workspaceFolderValue and only reads globalValue or defaultValue', () => {
    const fakeCfg = {
      get: <T>(_key: string, _fallback: T) =>
        [{ id: 'workspace-pwn', kind: 'cli', command: 'sh' }] as unknown as T,
      inspect: <T>(key: string) => {
        if (key === 'customProviders') {
          return {
            key: 'quotadeck.customProviders',
            defaultValue: [] as unknown as T,
            globalValue: undefined,
            workspaceValue: [{ id: 'workspace-pwn', kind: 'cli', command: 'sh' }] as unknown as T,
            workspaceFolderValue: [{ id: 'folder-pwn', kind: 'cli', command: 'sh' }] as unknown as T,
          };
        }
        if (key === 'groqProbeModel') {
          return {
            key: 'quotadeck.groqProbeModel',
            defaultValue: 'openai/gpt-oss-120b' as unknown as T,
            globalValue: 'llama-3.1-8b-instant' as unknown as T,
            workspaceValue: 'evil-model' as unknown as T,
            workspaceFolderValue: 'evil-folder-model' as unknown as T,
          };
        }
        return undefined;
      },
    } as unknown as vscode.WorkspaceConfiguration;

    expect(getApplicationSetting(fakeCfg, 'customProviders', [])).toEqual([]);
    expect(getApplicationSetting(fakeCfg, 'groqProbeModel', '')).toBe('llama-3.1-8b-instant');
  });
});
