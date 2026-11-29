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
} from '../types';

const execFileAsync = promisify(execFile);
const GEMINI_QUOTA_URL = 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota';

export interface GeminiOAuthCreds {
  access_token?: string;
  expiry_date?: number;
}

export interface GeminiQuotaBucket {
  modelId?: string;
  remainingFraction?: number;
  resetTime?: string;
}

export interface GeminiQuotaApiResponse {
  buckets?: GeminiQuotaBucket[];
}

export function parseGeminiCliQuotaResponse(data: GeminiQuotaApiResponse): ModelPoolSnapshot[] {
  const buckets = Array.isArray(data.buckets) ? data.buckets : [];
  if (buckets.length === 0) {
    return [];
  }

  let minFraction = Infinity;
  let earliestReset: string | undefined;

  for (const b of buckets) {
    if (typeof b.remainingFraction === 'number' && Number.isFinite(b.remainingFraction)) {
      if (b.remainingFraction < minFraction) {
        minFraction = b.remainingFraction;
        earliestReset = typeof b.resetTime === 'string' ? b.resetTime : earliestReset;
      }
    }
  }

  if (!Number.isFinite(minFraction)) {
    return [];
  }

  const pct = Math.max(0, Math.min(100, Math.round(minFraction * 100)));
  return [
    {
      id: 'gemini-cli-main',
      name: 'Gemini CLI',
      remainingPct: pct,
      fiveHourPct: pct,
      fiveHourReset: earliestReset,
    },
  ];
}

async function defaultHasGeminiBinary(): Promise<boolean> {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'where' : 'which';
  try {
    await execFileAsync(cmd, ['gemini'], { timeout: 3000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function defaultLoadOAuthCreds(): Promise<GeminiOAuthCreds | null> {
  try {
    const credsPath = path.join(os.homedir(), '.gemini', 'oauth_creds.json');
    const raw = await fs.readFile(credsPath, 'utf8');
    return JSON.parse(raw) as GeminiOAuthCreds;
  } catch {
    return null;
  }
}

export interface GeminiCliProviderDeps {
  hasBinary?: () => Promise<boolean>;
  loadOAuthCreds?: () => Promise<GeminiOAuthCreds | null>;
  fetchImpl?: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
  nowMs?: () => number;
}

export class GeminiCliProvider implements QuotaProvider {
  readonly id = 'gemini-cli';
  private cachedSnapshot: ProviderSnapshot | null = null;
  private readonly deps: GeminiCliProviderDeps;

  constructor(deps: GeminiCliProviderDeps = {}) {
    this.deps = deps;
  }

  async fetchSnapshot(_config: MonitorConfig): Promise<ProviderSnapshot> {
    const loadCreds = this.deps.loadOAuthCreds ?? defaultLoadOAuthCreds;
    const hasBinary = this.deps.hasBinary ?? defaultHasGeminiBinary;

    const creds = await loadCreds();
    const token = creds?.access_token?.trim();

    if (!token) {
      const installed = await hasBinary();
      if (!installed) {
        this.cachedSnapshot = null;
        return {
          id: this.id,
          shortCode: 'GM',
          name: 'Gemini CLI',
          status: 'not_connected',
          sourceKind: 'Not connected',
          pools: [],
          requiresConnect: true,
          note: 'Gemini CLI not detected — install @google/gemini-cli and sign in',
        };
      }
      this.cachedSnapshot = null;
      return {
        id: this.id,
        shortCode: 'GM',
        name: 'Gemini CLI',
        status: 'unavailable',
        sourceKind: 'Unavailable',
        pools: [],
        requiresConnect: true,
        note: 'Gemini CLI installed — run "gemini" in terminal to sign in',
      };
    }

    const now = this.deps.nowMs ? this.deps.nowMs() : Date.now();
    if (typeof creds?.expiry_date === 'number' && creds.expiry_date > 0 && creds.expiry_date <= now) {
      this.cachedSnapshot = null;
      return {
        id: this.id,
        shortCode: 'GM',
        name: 'Gemini CLI',
        status: 'unavailable',
        sourceKind: 'Unavailable',
        pools: [],
        requiresConnect: true,
        note: 'Gemini CLI OAuth token expired — run "gemini" in terminal to refresh login',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const doFetch = this.deps.fetchImpl ?? ((url, init) => fetch(url, init));
      const res = await doFetch(GEMINI_QUOTA_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        this.cachedSnapshot = null;
        return {
          id: this.id,
          shortCode: 'GM',
          name: 'Gemini CLI',
          status: 'unavailable',
          sourceKind: 'Unavailable',
          pools: [],
          requiresConnect: true,
          note: `Gemini CLI auth rejected (HTTP ${res.status}) — run "gemini" to re-authenticate`,
        };
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = (await res.json()) as GeminiQuotaApiResponse;
      const pools = parseGeminiCliQuotaResponse(data);
      if (pools.length === 0) {
        throw new Error('No Gemini CLI quota buckets returned');
      }

      const snapshot: ProviderSnapshot = {
        id: this.id,
        shortCode: 'GM',
        name: 'Gemini CLI',
        status: 'live',
        sourceKind: 'Exact',
        pools,
      };
      this.cachedSnapshot = snapshot;
      return snapshot;
    } catch (err) {
      if (this.cachedSnapshot) {
        return {
          ...this.cachedSnapshot,
          note: 'Using cached Gemini CLI snapshot (transient error)',
        };
      }
      return {
        id: this.id,
        shortCode: 'GM',
        name: 'Gemini CLI',
        status: 'unavailable',
        sourceKind: 'Unavailable',
        pools: [],
        requiresConnect: true,
        note: err instanceof Error ? err.message : 'Unable to fetch Gemini CLI quota',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
