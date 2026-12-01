import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import {
  ModelPoolSnapshot,
  MonitorConfig,
  ProviderSnapshot,
  QuotaProvider,
  effectiveRemainingPct,
} from '../types';

const execFileAsync = promisify(execFile);

const CLAUDE_OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

export interface ClaudeOAuthWindow {
  utilization?: number | null;
  resets_at?: string | null;
}

export interface ClaudeUsageApiResponse {
  five_hour?: ClaudeOAuthWindow | null;
  seven_day?: ClaudeOAuthWindow | null;
  seven_day_sonnet?: ClaudeOAuthWindow | null;
  seven_day_opus?: ClaudeOAuthWindow | null;
}

export interface ClaudeCredentials {
  accessToken: string;
  expiresAt?: number;
  subscriptionType?: string;
}

function isTokenExpired(creds: ClaudeCredentials, nowMs = Date.now()): boolean {
  return typeof creds.expiresAt === 'number' && creds.expiresAt > 0 && nowMs >= creds.expiresAt;
}

export function pickBestClaudeCredentials(
  candidates: Array<ClaudeCredentials | null | undefined>,
  nowMs = Date.now()
): ClaudeCredentials | null {
  const valid = candidates.filter((c): c is ClaudeCredentials => Boolean(c?.accessToken));
  if (valid.length === 0) {
    return null;
  }

  const unexpired = valid.filter((c) => !isTokenExpired(c, nowMs));
  if (unexpired.length > 0) {
    unexpired.sort((a, b) => (b.expiresAt ?? 0) - (a.expiresAt ?? 0));
    return unexpired[0];
  }

  const sortedExpired = [...valid].sort((a, b) => (b.expiresAt ?? 0) - (a.expiresAt ?? 0));
  return sortedExpired[0];
}

function toRemainingPct(utilization: unknown): number | undefined {
  if (typeof utilization !== 'number' || !Number.isFinite(utilization)) {
    return undefined;
  }
  return Math.max(0, Math.min(100, Math.round(100 - utilization)));
}

export function parseClaudeUsageResponse(
  data: ClaudeUsageApiResponse,
  subscriptionType?: string
): ModelPoolSnapshot[] {
  const fiveHourPct = toRemainingPct(data.five_hour?.utilization);
  const weeklyPct = toRemainingPct(data.seven_day?.utilization);

  if (fiveHourPct === undefined && weeklyPct === undefined) {
    return [];
  }

  const label = subscriptionType
    ? `Claude (${subscriptionType.charAt(0).toUpperCase() + subscriptionType.slice(1)})`
    : 'Claude Plan';

  const pools: ModelPoolSnapshot[] = [
    {
      id: 'claude-main',
      name: label,
      remainingPct: effectiveRemainingPct(weeklyPct, fiveHourPct),
      displayMode: 'used',
      fiveHourPct,
      fiveHourReset: data.five_hour?.resets_at ?? undefined,
      weeklyPct,
      weeklyReset: data.seven_day?.resets_at ?? undefined,
    },
  ];

  const sonnetWeekly = toRemainingPct(data.seven_day_sonnet?.utilization);
  if (sonnetWeekly !== undefined) {
    pools.push({
      id: 'claude-sonnet',
      name: 'Claude Sonnet (Weekly)',
      remainingPct: sonnetWeekly,
      displayMode: 'used',
      weeklyPct: sonnetWeekly,
      weeklyReset: data.seven_day_sonnet?.resets_at ?? undefined,
    });
  }

  const opusWeekly = toRemainingPct(data.seven_day_opus?.utilization);
  if (opusWeekly !== undefined) {
    pools.push({
      id: 'claude-opus',
      name: 'Claude Opus (Weekly)',
      remainingPct: opusWeekly,
      displayMode: 'used',
      weeklyPct: opusWeekly,
      weeklyReset: data.seven_day_opus?.resets_at ?? undefined,
    });
  }

  return pools;
}

async function readCredentialsFromMacKeychain(): Promise<ClaudeCredentials | null> {
  try {
    const { stdout } = await execFileAsync(
      'security',
      ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
      { timeout: 5000 }
    );
    const parsed = JSON.parse(stdout.trim()) as {
      claudeAiOauth?: {
        accessToken?: string;
        expiresAt?: number;
        subscriptionType?: string;
      };
    };
    const token = parsed?.claudeAiOauth?.accessToken;
    if (!token) {
      return null;
    }
    return {
      accessToken: token,
      expiresAt: parsed.claudeAiOauth?.expiresAt,
      subscriptionType: parsed.claudeAiOauth?.subscriptionType,
    };
  } catch {
    return null;
  }
}

async function readCredentialsFromFile(): Promise<ClaudeCredentials | null> {
  try {
    const claudeDir = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude');
    const credPath = path.join(claudeDir, '.credentials.json');
    const raw = await fs.readFile(credPath, 'utf8');
    const parsed = JSON.parse(raw) as {
      claudeAiOauth?: {
        accessToken?: string;
        expiresAt?: number;
        subscriptionType?: string;
      };
    };
    const token = parsed?.claudeAiOauth?.accessToken;
    if (!token) {
      return null;
    }
    return {
      accessToken: token,
      expiresAt: parsed.claudeAiOauth?.expiresAt,
      subscriptionType: parsed.claudeAiOauth?.subscriptionType,
    };
  } catch {
    return null;
  }
}

async function defaultLoadAllCredentials(): Promise<ClaudeCredentials[]> {
  if (process.platform === 'darwin') {
    const [kc, fileCreds] = await Promise.all([
      readCredentialsFromMacKeychain(),
      readCredentialsFromFile(),
    ]);
    const list: ClaudeCredentials[] = [];
    const seenTokens = new Set<string>();
    const best = pickBestClaudeCredentials([kc, fileCreds]);
    for (const c of [best, kc, fileCreds]) {
      if (c && c.accessToken && !seenTokens.has(c.accessToken)) {
        seenTokens.add(c.accessToken);
        list.push(c);
      }
    }
    return list;
  }
  const fileCreds = await readCredentialsFromFile();
  return fileCreds ? [fileCreds] : [];
}

async function defaultLoadCredentials(): Promise<ClaudeCredentials | null> {
  const all = await defaultLoadAllCredentials();
  return all[0] ?? null;
}

const DEFAULT_429_COOLDOWN_MS = 5 * 60_000;

export function parseRetryAfterMs(raw: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const asSec = Number(trimmed);
  if (Number.isFinite(asSec) && asSec > 0) {
    return Math.max(30_000, Math.min(30 * 60_000, Math.round(asSec * 1000)));
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate) && asDate > nowMs) {
    return Math.max(30_000, Math.min(30 * 60_000, asDate - nowMs));
  }
  return undefined;
}

async function defaultFetchUsageApi(accessToken: string): Promise<ClaudeUsageApiResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(CLAUDE_OAUTH_USAGE_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        Accept: 'application/json',
        'User-Agent': 'claude-code/2.0.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`Claude OAuth usage HTTP ${res.status}`);
      (err as { status?: number; retryAfterMs?: number }).status = res.status;
      if (res.status === 429) {
        (err as { status?: number; retryAfterMs?: number }).retryAfterMs = parseRetryAfterMs(
          res.headers.get('retry-after')
        );
      }
      throw err;
    }
    return (await res.json()) as ClaudeUsageApiResponse;
  } finally {
    clearTimeout(timer);
  }
}

export interface ClaudeCodeProviderOptions {
  loadCredentials?: () => Promise<ClaudeCredentials | null>;
  loadAllCredentials?: () => Promise<ClaudeCredentials[]>;
  fetchUsageApi?: (accessToken: string) => Promise<ClaudeUsageApiResponse>;
}

export class ClaudeCodeProvider implements QuotaProvider {
  readonly id = 'claude';
  private readonly loadAllCredentials: () => Promise<ClaudeCredentials[]>;
  private readonly fetchUsageApi: (accessToken: string) => Promise<ClaudeUsageApiResponse>;
  private cachedSnapshot: ProviderSnapshot | null = null;
  private inFlight: Promise<ProviderSnapshot> | null = null;

  constructor(options?: ClaudeCodeProviderOptions) {
    if (options?.loadAllCredentials) {
      this.loadAllCredentials = options.loadAllCredentials;
    } else if (options?.loadCredentials) {
      const single = options.loadCredentials;
      this.loadAllCredentials = async () => {
        const c = await single();
        return c ? [c] : [];
      };
    } else {
      this.loadAllCredentials = defaultLoadAllCredentials;
    }
    this.fetchUsageApi = options?.fetchUsageApi ?? defaultFetchUsageApi;
  }

  async fetchSnapshot(_config: MonitorConfig): Promise<ProviderSnapshot> {
    if (this.inFlight) {
      return this.inFlight;
    }

    this.inFlight = this.performFetch().finally(() => {
      this.inFlight = null;
    });

    return this.inFlight;
  }

  private async performFetch(): Promise<ProviderSnapshot> {
    try {
      const candidates = await this.loadAllCredentials();
      if (candidates.length === 0) {
        this.cachedSnapshot = null;
        return {
          id: this.id,
          shortCode: 'CL',
          name: 'Claude Code',
          status: 'not_connected',
          sourceKind: 'Unavailable',
          pools: [],
          note: 'Sign in to Claude Code to enable usage tracking',
        };
      }

      const nowMs = Date.now();
      const unexpired = candidates.filter((c) => !isTokenExpired(c, nowMs));
      if (unexpired.length === 0) {
        this.cachedSnapshot = null;
        return {
          id: this.id,
          shortCode: 'CL',
          name: 'Claude Code',
          status: 'unavailable',
          sourceKind: 'Unavailable',
          pools: [],
          note: 'Claude OAuth token expired — open Claude Code & send a prompt, then Re-check',
        };
      }

      let lastErr: unknown;
      for (const creds of unexpired) {
        try {
          const data = await this.fetchUsageApi(creds.accessToken);
          const pools = parseClaudeUsageResponse(data, creds.subscriptionType);
          if (pools.length === 0) {
            throw new Error('Claude usage API returned no quota windows');
          }

          const snapshot: ProviderSnapshot = {
            id: this.id,
            shortCode: 'CL',
            name: 'Claude Code',
            status: 'live',
            sourceKind: 'Exact',
            pools,
          };
          this.cachedSnapshot = snapshot;
          return snapshot;
        } catch (err) {
          lastErr = err;
          const status = (err as { status?: number })?.status;
          if (status === 401) {
            continue;
          }
          throw err;
        }
      }

      throw lastErr;
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401) {
        this.cachedSnapshot = null;
        return {
          id: this.id,
          shortCode: 'CL',
          name: 'Claude Code',
          status: 'unavailable',
          sourceKind: 'Unavailable',
          pools: [],
          note: 'Claude OAuth token rejected (401) — open Claude Code & send a prompt, then Re-check',
        };
      }
      if (status === 403) {
        this.cachedSnapshot = null;
        return {
          id: this.id,
          shortCode: 'CL',
          name: 'Claude Code',
          status: 'unavailable',
          sourceKind: 'Unavailable',
          pools: [],
          note: 'Claude subscription or permission inactive (403) — check your Claude plan/login',
        };
      }
      if (status === 429) {
        const retryMs = (err as { retryAfterMs?: number })?.retryAfterMs ?? DEFAULT_429_COOLDOWN_MS;
        const mins = Math.max(1, Math.ceil(retryMs / 60_000));
        if (this.cachedSnapshot) {
          return {
            ...this.cachedSnapshot,
            retryAfterMs: retryMs,
            note: `Rate limited (429) — using cached snapshot, retrying in ~${mins}m`,
          };
        }
        return {
          id: this.id,
          shortCode: 'CL',
          name: 'Claude Code',
          status: 'unavailable',
          sourceKind: 'Unavailable',
          pools: [],
          retryAfterMs: retryMs,
          note: `Claude OAuth rate limited (429) — auto-retrying in ~${mins}m`,
        };
      }
      if (this.cachedSnapshot) {
        return this.cachedSnapshot;
      }
      return {
        id: this.id,
        shortCode: 'CL',
        name: 'Claude Code',
        status: 'unavailable',
        sourceKind: 'Unavailable',
        pools: [],
        note: err instanceof Error ? err.message : 'Claude usage unavailable',
      };
    }
  }
}
