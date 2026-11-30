export const DEFAULT_STATUS_BAR_KEYS: string[] = ['agy-gemini', 'claude', 'codex'];

export function resolveStatusBarKey(providerId: string, poolId: string): string | null {
  if (providerId === 'agy') {
    if (poolId === 'agy-gemini') return 'agy-gemini';
    if (poolId === 'agy-claude') return 'agy-claude';
    return null;
  }
  if (providerId === 'claude' && poolId === 'claude-main') return 'claude';
  if (providerId === 'codex' && poolId === 'codex-main') return 'codex';
  if (providerId === 'copilot' && poolId === 'copilot-main') return 'copilot';
  if (providerId === 'gemini-cli' && poolId === 'gemini-cli-main') return 'gemini-cli';
  if (providerId === 'openrouter' && poolId === 'openrouter-main') return 'openrouter';
  if (providerId === 'deepseek' && poolId === 'deepseek-main') return 'deepseek';
  if (providerId === 'cline' && poolId === 'cline-main') return 'cline';
  if (providerId === 'moonshot' && poolId === 'moonshot-main') return 'moonshot';
  if (providerId === 'siliconflow' && poolId === 'siliconflow-main') return 'siliconflow';
  if (providerId === 'groq') {
    if (poolId === 'groq-requests') return 'groq-requests';
    if (poolId === 'groq-tokens') return 'groq-tokens';
    return null;
  }
  if (providerId.startsWith('custom:')) return providerId;
  return null;
}

export function normalizeStatusBarEnabledKeys(rawKeys: string[] | undefined): Set<string> {
  const keys = rawKeys ?? DEFAULT_STATUS_BAR_KEYS;
  const set = new Set<string>();
  for (const k of keys) {
    if (k === 'groq') {
      set.add('groq-requests');
    } else if (k) {
      set.add(k);
    }
  }
  return set;
}

const STATIC_TAGS: Record<string, string> = {
  'agy-gemini': 'AGY: G',
  'agy-claude': 'AGY-C',
  claude: 'CL',
  codex: 'CX',
  copilot: 'CP',
  'gemini-cli': 'GM',
  openrouter: 'OR',
  deepseek: 'DS',
  cline: 'CN',
  moonshot: 'KM',
  siliconflow: 'SF',
};

export interface StatusBarTagCandidate {
  sbKey: string;
  shortCode: string;
  enabled: boolean;
}

export function buildStatusBarTagMap(
  candidates: StatusBarTagCandidate[],
  customLabels?: Record<string, string>
): Map<string, string> {
  const enabledSet = new Set(candidates.filter((c) => c.enabled).map((c) => c.sbKey));
  const groqDual = enabledSet.has('groq-requests') && enabledSet.has('groq-tokens');

  const baseTagFor = (c: StatusBarTagCandidate): string => {
    const override = customLabels?.[c.sbKey]?.trim();
    if (override) {
      return override;
    }
    if (c.sbKey === 'groq-requests') {
      return groqDual ? 'GQ-R' : 'GQ';
    }
    if (c.sbKey === 'groq-tokens') {
      return groqDual ? 'GQ-T' : 'GQ';
    }
    if (STATIC_TAGS[c.sbKey]) {
      return STATIC_TAGS[c.sbKey];
    }
    const clean = (c.shortCode || c.sbKey).replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase();
    return clean.slice(0, 6) || 'CU';
  };

  const result = new Map<string, string>();
  const usedEnabledTags = new Map<string, number>();

  for (const c of candidates) {
    const base = baseTagFor(c);
    if (!c.enabled) {
      result.set(c.sbKey, base);
      continue;
    }
    const count = (usedEnabledTags.get(base) ?? 0) + 1;
    usedEnabledTags.set(base, count);
    if (count === 1) {
      result.set(c.sbKey, base);
    } else {
      result.set(c.sbKey, `${base}${count}`);
    }
  }

  return result;
}
