import { SecretStore, providerSecretKey } from '../secrets';
import { ModelPoolSnapshot, MonitorConfig, ProviderSnapshot, QuotaProvider } from '../types';

const MOONSHOT_AI_URL = 'https://api.moonshot.ai/v1/users/me/balance';
const MOONSHOT_CN_URL = 'https://api.moonshot.cn/v1/users/me/balance';

export interface MoonshotBalanceResponse {
  code?: number;
  status?: boolean;
  data?: {
    available_balance?: number;
    voucher_balance?: number;
    cash_balance?: number;
  };
}

export function parseMoonshotBalanceResponse(
  resData: MoonshotBalanceResponse,
  currency = 'USD',
  budgetCap?: number
): ModelPoolSnapshot[] {
  const rawBal = resData?.data?.available_balance;
  if (typeof rawBal !== 'number' || !Number.isFinite(rawBal)) {
    return [];
  }
  const balanceAmount = Math.max(0, rawBal);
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
      id: 'moonshot-main',
      name: 'Moonshot / Kimi Balance',
      remainingPct,
      balanceAmount,
      balanceCurrency: currency,
      budgetCapAmount,
    },
  ];
}

export interface MoonshotProviderDeps {
  secretStore: SecretStore;
  fetchImpl?: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
}

export class MoonshotProvider implements QuotaProvider {
  readonly id = 'moonshot';
  private cachedSnapshot: ProviderSnapshot | null = null;
  private readonly deps: MoonshotProviderDeps;

  constructor(deps: MoonshotProviderDeps) {
    this.deps = deps;
  }

  async fetchSnapshot(config: MonitorConfig): Promise<ProviderSnapshot> {
    const apiKey = (await this.deps.secretStore.get(providerSecretKey(this.id)))?.trim();
    if (!apiKey) {
      this.cachedSnapshot = null;
      return {
        id: this.id,
        shortCode: 'KM',
        name: 'Moonshot / Kimi',
        status: 'not_connected',
        sourceKind: 'Not connected',
        pools: [],
        requiresConnect: true,
        note: 'Add Moonshot / Kimi API key in + Add Agent',
      };
    }

    const doFetch = this.deps.fetchImpl ?? ((url, init) => fetch(url, init));
    const endpoints: Array<{ url: string; currency: string }> = [
      { url: MOONSHOT_AI_URL, currency: 'USD' },
      { url: MOONSHOT_CN_URL, currency: 'CNY' },
    ];

    let lastError: unknown = null;
    for (const ep of endpoints) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await doFetch(ep.url, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          signal: controller.signal,
        });
        if (res.status === 401 || res.status === 403) {
          lastError = new Error(`HTTP ${res.status}`);
          continue;
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as MoonshotBalanceResponse;
        const pools = parseMoonshotBalanceResponse(json, ep.currency, config.budgets?.moonshot);
        if (pools.length === 0) {
          throw new Error('Missing available_balance in Moonshot response');
        }
        const snapshot: ProviderSnapshot = {
          id: this.id,
          shortCode: 'KM',
          name: 'Moonshot / Kimi',
          status: 'live',
          sourceKind: 'Exact',
          pools,
        };
        this.cachedSnapshot = snapshot;
        return snapshot;
      } catch (err) {
        lastError = err;
      } finally {
        clearTimeout(timer);
      }
    }

    const errMsg = lastError instanceof Error ? lastError.message : 'Unable to fetch Moonshot balance';
    if (errMsg.includes('HTTP 401') || errMsg.includes('HTTP 403')) {
      this.cachedSnapshot = null;
      return {
        id: this.id,
        shortCode: 'KM',
        name: 'Moonshot / Kimi',
        status: 'unavailable',
        sourceKind: 'Unavailable',
        pools: [],
        requiresConnect: true,
        note: `Moonshot API key rejected (${errMsg}) — reconnect key`,
      };
    }

    if (this.cachedSnapshot) {
      return {
        ...this.cachedSnapshot,
        note: 'Using cached Moonshot snapshot (transient error)',
      };
    }

    return {
      id: this.id,
      shortCode: 'KM',
      name: 'Moonshot / Kimi',
      status: 'unavailable',
      sourceKind: 'Unavailable',
      pools: [],
      requiresConnect: true,
      note: errMsg,
    };
  }
}
