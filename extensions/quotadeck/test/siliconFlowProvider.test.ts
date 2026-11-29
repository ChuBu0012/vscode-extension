import { describe, expect, it } from 'bun:test';
import {
  SiliconFlowProvider,
  parseSiliconFlowBalanceResponse,
} from '../src/providers/siliconFlowProvider';
import { SecretStore } from '../src/secrets';
import { MonitorConfig } from '../src/types';

const baseConfig: MonitorConfig = {
  pollingIntervalSeconds: 300,
  displayMode: 'remaining',
  statusBarProviders: ['siliconflow'],
};

function makeSecretStore(val?: string): SecretStore {
  return {
    get: async () => val,
    set: async () => {},
    delete: async () => {},
  };
}

describe('SiliconFlowProvider & parseSiliconFlowBalanceResponse', () => {
  it('parses totalBalance string and applies optional budgetCap', () => {
    const pools = parseSiliconFlowBalanceResponse(
      { code: 20000, status: true, data: { totalBalance: '88.88', balance: '0.88' } },
      100
    );
    expect(pools).toHaveLength(1);
    expect(pools[0].balanceAmount).toBe(88.88);
    expect(pools[0].remainingPct).toBe(89);
    expect(pools[0].balanceCurrency).toBe('CNY');
  });

  it('returns not_connected when key is missing and clears cache on 401', async () => {
    const missing = new SiliconFlowProvider({ secretStore: makeSecretStore() });
    expect((await missing.fetchSnapshot(baseConfig)).status).toBe('not_connected');

    let status = 200;
    const provider = new SiliconFlowProvider({
      secretStore: makeSecretStore('sk-sf-test'),
      fetchImpl: async () => ({
        ok: status === 200,
        status,
        json: async () => ({ data: { totalBalance: '12.50' } }),
      }),
    });

    const live = await provider.fetchSnapshot(baseConfig);
    expect(live.status).toBe('live');
    expect(live.pools[0].balanceAmount).toBe(12.5);

    status = 401;
    const unauth = await provider.fetchSnapshot(baseConfig);
    expect(unauth.status).toBe('unavailable');
    expect(unauth.pools).toHaveLength(0);
  });
});
