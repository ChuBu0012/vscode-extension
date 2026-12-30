import * as vscode from 'vscode';
import type { MarkDeckConfig, ReadingWidth, ThemePreset, VsCodeColorThemeKind } from './types';

export const DEFAULT_FONT_SIZE = 15.5;
export const MIN_FONT_SIZE = 12;
export const MAX_FONT_SIZE = 22;

export const DEFAULT_TRUSTED_IFRAME_HOSTS: readonly string[] = [
  'www.youtube.com',
  'youtube.com',
  'www.youtube-nocookie.com',
  'player.vimeo.com',
  'codepen.io',
  'codesandbox.io',
  'www.figma.com',
  'embed.figma.com',
  'www.loom.com',
];

export function normalizeTheme(value: unknown): ThemePreset {
  if (value === 'github' || value === 'editorial' || value === 'native') {
    return value;
  }
  return 'native';
}

export function normalizeWidth(value: unknown): ReadingWidth {
  if (value === 'wide' || value === 'normal') {
    return value;
  }
  return 'normal';
}

export function normalizeFontSize(value: unknown): number {
  const num = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(num)) {
    return DEFAULT_FONT_SIZE;
  }
  const clamped = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, num));
  return Math.round(clamped * 2) / 2;
}

function getApplicationSetting<T>(
  cfg: vscode.WorkspaceConfiguration,
  key: string,
  fallback: T
): T {
  if (typeof cfg.inspect === 'function') {
    const inspected = cfg.inspect<T>(key);
    if (inspected) {
      if (inspected.globalValue !== undefined) {
        return inspected.globalValue;
      }
      if (inspected.defaultValue !== undefined) {
        return inspected.defaultValue;
      }
      return fallback;
    }
  }
  return cfg.get<T>(key, fallback);
}

function getTrustGatedSetting<T>(
  cfg: vscode.WorkspaceConfiguration,
  key: string,
  fallback: T,
  isWorkspaceTrusted: boolean
): { value: T; fromWorkspace: boolean } {
  if (typeof cfg.inspect === 'function') {
    const inspected = cfg.inspect<T>(key);
    if (inspected) {
      const workspaceOverride =
        inspected.workspaceFolderValue !== undefined
          ? inspected.workspaceFolderValue
          : inspected.workspaceValue;
      if (isWorkspaceTrusted && workspaceOverride !== undefined) {
        return { value: workspaceOverride, fromWorkspace: true };
      }
      if (inspected.globalValue !== undefined) {
        return { value: inspected.globalValue, fromWorkspace: false };
      }
      if (inspected.defaultValue !== undefined) {
        return { value: inspected.defaultValue, fromWorkspace: false };
      }
      return { value: fallback, fromWorkspace: false };
    }
  }
  return {
    value: isWorkspaceTrusted ? cfg.get<T>(key, fallback) : fallback,
    fromWorkspace: false,
  };
}

export function getMDDeckConfig(): MarkDeckConfig {
  const cfg = vscode.workspace.getConfiguration('mddeck');
  const isTrusted = Boolean(vscode.workspace.isTrusted);
  const rawHosts = getApplicationSetting<string[]>(cfg, 'trustedIframeHosts', [
    ...DEFAULT_TRUSTED_IFRAME_HOSTS,
  ]);
  const trustedIframeHosts = Array.isArray(rawHosts)
    ? rawHosts.map((h) => String(h).trim().toLowerCase()).filter(Boolean)
    : [...DEFAULT_TRUSTED_IFRAME_HOSTS];

  const customCssRes = getTrustGatedSetting<string>(cfg, 'customCss', '', isTrusted);
  const customCssPathRes = getTrustGatedSetting<string>(cfg, 'customCssPath', '', isTrusted);

  return {
    theme: normalizeTheme(cfg.get<string>('theme', 'native')),
    readingWidth: normalizeWidth(cfg.get<string>('readingWidth', 'normal')),
    fontSize: normalizeFontSize(cfg.get<number>('fontSize', DEFAULT_FONT_SIZE)),
    codeWordWrap: Boolean(cfg.get<boolean>('codeWordWrap', false)),
    scrollSync: Boolean(cfg.get<boolean>('scrollSync', true)),
    openInNewTab: Boolean(cfg.get<boolean>('openInNewTab', false)),
    autoOpen: Boolean(cfg.get<boolean>('autoOpen', false)),
    showHeader: Boolean(cfg.get<boolean>('showHeader', true)),
    allowRemoteImages: Boolean(cfg.get<boolean>('allowRemoteImages', true)),
    trustedIframeHosts,
    customCss: String(customCssRes.value ?? ''),
    customCssPath: String(customCssPathRes.value ?? '').trim(),
    customCssPathFromWorkspace: customCssPathRes.fromWorkspace,
  };
}

export async function updateUserSetting<K extends 'theme' | 'readingWidth' | 'fontSize'>(
  key: K,
  value: MarkDeckConfig[K]
): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('mddeck');
  await cfg.update(key, value, vscode.ConfigurationTarget.Global);
}

export function getColorThemeKind(): VsCodeColorThemeKind {
  switch (vscode.window.activeColorTheme.kind) {
    case vscode.ColorThemeKind.Light:
    case vscode.ColorThemeKind.HighContrastLight:
      return 'light';
    case vscode.ColorThemeKind.HighContrast:
      return 'high-contrast';
    case vscode.ColorThemeKind.Dark:
    default:
      return 'dark';
  }
}
