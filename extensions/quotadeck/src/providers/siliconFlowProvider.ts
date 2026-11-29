import { SecretStore, providerSecretKey } from '../secrets';
import { ModelPoolSnapshot, MonitorConfig, ProviderSnapshot, QuotaProvider } from '../types';

const SILICONFLOW_USER_INFO_URL = 'https://api.siliconflow.cn/v1/user/info';

export interface SiliconFlowUserInfoResponse {
  code?: number;
  status?: boolean;
  data?: {
    totalBalance?: string | number;
    chargeBalance?: string | number;
    balance?: string | number;
  };
}

export function parseSiliconFlowBalanceResponse(
  resData: SiliconFlowUserInfoResponse,
  budgetCap?: number
): ModelPoolSnapshot[] {
  const raw = resData?.data?.totalBalance ?? resData?.data?.balance ?? resData?.data?.chargeBalance;
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(parsed)) {
    return [];
  }

  const balanceAmount = Math.max(0, parsed);
  let remainingPct: number | undefined;
  let budgetCapAmount: number | undefined;
  if (budgetCap && budgetCap > 0) {
    budgetCapAmount = budgetCap;
    remainingPct = Math.max(0, Math.min(100, Math.round((balanceAmount / budgetCap) * 100)));
  } else if (balanceAmount <= 0) {
    remainingPct = 0;
  }

  return [
    {
      id: 'siliconflow-main',
      name: 'SiliconFlow Balance',
      remainingPct,
      balanceAmount,
      balanceCurrency: 'CNY',
      budgetCapAmount,
    },
  ];
}

export interface SiliconFlowProviderDeps {
  secretStore: SecretStore;
  fetchImpl?: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
}

export class SiliconFlowProvider implements QuotaProvider {
  readonly id = 'siliconflow';
  private cachedSnapshot: ProviderSnapshot | null = null;
  private readonly deps: SiliconFlowProviderDeps;

  constructor(deps: SiliconFlowProviderDeps) {
    this.deps = deps;
  }

  async fetchSnapshot(config: MonitorConfig): Promise<ProviderSnapshot> {
    const apiKey = (await this.deps.secretStore.get(providerSecretKey(this.id)))?.trim();
    if (!apiKey) {
      this.cachedSnapshot = null;
      return {
        id: this.id,
        shortCode: 'SF',
        name: 'SiliconFlow',
        status: 'not_connected',
        sourceKind: 'Not connected',
        pools: [],
        requiresConnect: true,
        note: 'Add SiliconFlow API key in + Add Agent',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const doFetch = this.deps.fetchImpl ?? ((url, init) => fetch(url, init));
      const res = await doFetch(SILICONFLOW_USER_INFO_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        this.cachedSnapshot = null;
        return {
          id: this.id,
          shortCode: 'SF',
          name: 'SiliconFlow',
          status: 'unavailable',
          sourceKind: 'Unavailable',
          pools: [],
          requiresConnect: true,
          note: `SiliconFlow API key rejected (HTTP ${res.status}) — reconnect key`,
        };
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const json = (await res.json()) as SiliconFlowUserInfoResponse;
      const pools = parseSiliconFlowBalanceResponse(json, config.budgets?.siliconflow);
      if (pools.length === 0) {
        throw new Error('Missing balance fields in SiliconFlow response');
      }

      const snapshot: ProviderSnapshot = {
        id: this.id,
        shortCode: 'SF',
        name: 'SiliconFlow',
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
          note: 'Using cached SiliconFlow snapshot (transient error)',
        };
      }
      return {
        id: this.id,
        shortCode: 'SF',
        name: 'SiliconFlow',
        status: 'unavailable',
        sourceKind: 'Unavailable',
        pools: [],
        requiresConnect: true,
        note: err instanceof Error ? err.message : 'Unable to fetch SiliconFlow balance',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
