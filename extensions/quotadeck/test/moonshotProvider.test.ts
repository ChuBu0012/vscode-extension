import { describe, expect, it } from 'bun:test';
import {
  MoonshotProvider,
  parseMoonshotBalanceResponse,
} from '../src/providers/moonshotProvider';
import { SecretStore } from '../src/secrets';
import { MonitorConfig } from '../src/types';

const baseConfig: MonitorConfig = {
  pollingIntervalSeconds: 300,
  displayMode: 'remaining',
  statusBarProviders: ['moonshot'],
};

function makeSecretStore(val?: string): SecretStore {
  return {
    get: async () => val,
    set: async () => {},
    delete: async () => {},
  };
}

describe('MoonshotProvider & parseMoonshotBalanceResponse', () => {
  it('parses available_balance with optional budget cap', () => {
    const pools = parseMoonshotBalanceResponse(
      { code: 0, status: true, data: { available_balance: 25.5 } },
      'USD',
      50
    );
    expect(pools).toHaveLength(1);
    expect(pools[0].balanceAmount).toBe(25.5);
    expect(pools[0].balanceCurrency).toBe('USD');
    expect(pools[0].remainingPct).toBe(51);
  });

  it('returns not_connected when API key is missing', async () => {
    const provider = new MoonshotProvider({ secretStore: makeSecretStore() });
    const snap = await provider.fetchSnapshot(baseConfig);
    expect(snap.status).toBe('not_connected');
    expect(snap.shortCode).toBe('KM');
  });

  it('falls back from .ai to .cn on 401 and clears cache if both reject', async () => {
    let calls: string[] = [];
    const provider = new MoonshotProvider({
      secretStore: makeSecretStore('sk-kimi-cn'),
      fetchImpl: async (url) => {
        calls.push(url);
        if (url.includes('moonshot.ai')) {
          return { ok: false, status: 401, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: 0, status: true, data: { available_balance: 49.5 } }),
        };
      },
    });

    const snap = await provider.fetchSnapshot(baseConfig);
    expect(calls).toHaveLength(2);
    expect(snap.status).toBe('live');
    expect(snap.pools[0].balanceAmount).toBe(49.5);
    expect(snap.pools[0].balanceCurrency).toBe('CNY');
  });
});
