import {
  ModelPoolSnapshot,
  MonitorConfig,
  ProviderSnapshot,
  QuotaProvider,
} from '../types';
import { SecretStore } from '../secrets';

export const COPILOT_SECRET_KEY = 'quotadeck.key.copilot';
export const COPILOT_DISCONNECTED_KEY = 'quotadeck.disconnected.copilot';
const COPILOT_USER_URL = 'https://api.github.com/copilot_internal/user';

interface RawCopilotQuotaBucket {
  entitlement?: number | null;
  entitlementRequests?: number | null;
  remaining?: number | null;
  usedRequests?: number | null;
  percent_remaining?: number | null;
  remainingPercentage?: number | null;
  unlimited?: boolean | null;
  quota_reset_date?: string | null;
  resetDate?: string | null;
  resets_at?: string | null;
}

export interface CopilotUserApiResponse {
  copilot_plan?: string | null;
  access_type_sku?: string | null;
  quota_reset_date?: string | null;
  resetDate?: string | null;
  quota_snapshots?: {
    premium_interactions?: RawCopilotQuotaBucket | null;
    chat?: RawCopilotQuotaBucket | null;
    completions?: RawCopilotQuotaBucket | null;
  } | null;
  quotaSnapshots?: {
    premiumInteractions?: RawCopilotQuotaBucket | null;
    chat?: RawCopilotQuotaBucket | null;
  } | null;
}

function extractBucketRemainingPct(bucket: RawCopilotQuotaBucket | null | undefined): number | undefined {
  if (!bucket) {
    return undefined;
  }
  if (bucket.unlimited === true) {
    return 100;
  }
  const pctRaw = typeof bucket.percent_remaining === 'number'
    ? bucket.percent_remaining
    : typeof bucket.remainingPercentage === 'number'
      ? bucket.remainingPercentage
      : undefined;
  if (typeof pctRaw === 'number' && Number.isFinite(pctRaw)) {
    return Math.max(0, Math.min(100, Math.round(pctRaw)));
  }

  const entitlement = typeof bucket.entitlement === 'number'
    ? bucket.entitlement
    : typeof bucket.entitlementRequests === 'number'
      ? bucket.entitlementRequests
      : undefined;
  if (typeof entitlement === 'number' && Number.isFinite(entitlement) && entitlement > 0) {
    if (typeof bucket.remaining === 'number' && Number.isFinite(bucket.remaining)) {
      return Math.max(0, Math.min(100, Math.round((bucket.remaining / entitlement) * 100)));
    }
    if (typeof bucket.usedRequests === 'number' && Number.isFinite(bucket.usedRequests)) {
      return Math.max(0, Math.min(100, Math.round(((entitlement - bucket.usedRequests) / entitlement) * 100)));
    }
  }
  return undefined;
}

export function parseCopilotUserResponse(data: CopilotUserApiResponse): ModelPoolSnapshot[] {
  const snapshots = data.quota_snapshots;
  const camelSnapshots = data.quotaSnapshots;
  const premium = snapshots?.premium_interactions ?? camelSnapshots?.premiumInteractions;
  const chat = snapshots?.chat ?? camelSnapshots?.chat;

  const pools: ModelPoolSnapshot[] = [];
  const globalReset = data.quota_reset_date ?? data.resetDate ?? undefined;

  const premiumPct = extractBucketRemainingPct(premium);
  if (premiumPct !== undefined) {
    const reset = premium?.quota_reset_date ?? premium?.resetDate ?? premium?.resets_at ?? globalReset;
    pools.push({
      id: 'copilot-main',
      name: premium?.unlimited ? 'Copilot Premium (Unlimited)' : 'Copilot Premium',
      remainingPct: premiumPct,
      weeklyPct: premiumPct,
      weeklyReset: reset ?? undefined,
    });
  } else {
    const chatPct = extractBucketRemainingPct(chat);
    if (chatPct !== undefined) {
      const reset = chat?.quota_reset_date ?? chat?.resetDate ?? chat?.resets_at ?? globalReset;
      pools.push({
        id: 'copilot-main',
        name: chat?.unlimited ? 'Copilot Chat (Unlimited)' : 'Copilot Chat',
        remainingPct: chatPct,
        weeklyPct: chatPct,
        weeklyReset: reset ?? undefined,
      });
    }
  }

  return pools;
}

export interface CopilotProviderDeps {
  secretStore: SecretStore;
  getVscodeGitHubSession?: (interactive: boolean) => Promise<string | undefined>;
  fetchImpl?: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
}

export class GitHubCopilotProvider implements QuotaProvider {
  readonly id = 'copilot';
  private cachedSnapshot: ProviderSnapshot | null = null;
  private readonly deps: CopilotProviderDeps;

  constructor(deps: CopilotProviderDeps) {
    this.deps = deps;
  }

  async fetchSnapshot(_config: MonitorConfig): Promise<ProviderSnapshot> {
    const isDisconnected = (await this.deps.secretStore.get(COPILOT_DISCONNECTED_KEY)) === '1';
    if (isDisconnected) {
      this.cachedSnapshot = null;
      return {
        id: this.id,
        shortCode: 'CP',
        name: 'GitHub Copilot',
        status: 'not_connected',
        sourceKind: 'Not connected',
        pools: [],
        requiresConnect: true,
        note: 'GitHub Copilot disconnected — reconnect in + Add Agent',
      };
    }

    const pat = (await this.deps.secretStore.get(COPILOT_SECRET_KEY))?.trim();
    const token = pat || (await this.deps.getVscodeGitHubSession?.(false))?.trim();

    if (!token) {
      this.cachedSnapshot = null;
      return {
        id: this.id,
        shortCode: 'CP',
        name: 'GitHub Copilot',
        status: 'not_connected',
        sourceKind: 'Not connected',
        pools: [],
        requiresConnect: true,
        note: 'Sign in with GitHub or add a Copilot PAT in + Add Agent',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const doFetch = this.deps.fetchImpl ?? ((url, init) => fetch(url, init));
      const res = await doFetch(COPILOT_USER_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'Copilot-Integration-Id': 'vscode-chat',
        },
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        this.cachedSnapshot = null;
        return {
          id: this.id,
          shortCode: 'CP',
          name: 'GitHub Copilot',
          status: 'unavailable',
          sourceKind: 'Unavailable',
          pools: [],
          requiresConnect: true,
          note: `GitHub Copilot auth rejected (HTTP ${res.status}) — verify Copilot subscription or reconnect token`,
        };
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = (await res.json()) as CopilotUserApiResponse;
      const pools = parseCopilotUserResponse(data);
      if (pools.length === 0) {
        throw new Error('No Copilot quota buckets in response');
      }

      const snapshot: ProviderSnapshot = {
        id: this.id,
        shortCode: 'CP',
        name: 'GitHub Copilot',
        status: 'live',
        sourceKind: 'Exact',
        pools,
        note: data.copilot_plan ? `Plan: ${data.copilot_plan}` : undefined,
      };
      this.cachedSnapshot = snapshot;
      return snapshot;
    } catch (err) {
      if (this.cachedSnapshot) {
        return {
          ...this.cachedSnapshot,
          note: 'Using cached Copilot snapshot (transient network error)',
        };
      }
      return {
        id: this.id,
        shortCode: 'CP',
        name: 'GitHub Copilot',
        status: 'unavailable',
        sourceKind: 'Unavailable',
        pools: [],
        requiresConnect: true,
        note: err instanceof Error ? err.message : 'Unable to fetch GitHub Copilot quota',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
