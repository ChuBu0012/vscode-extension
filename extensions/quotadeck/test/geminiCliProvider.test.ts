import { describe, expect, it } from 'bun:test';
import {
  GeminiCliProvider,
  parseGeminiCliQuotaResponse,
} from '../src/providers/geminiCliProvider';
import { MonitorConfig } from '../src/types';

const baseConfig: MonitorConfig = {
  pollingIntervalSeconds: 300,
  displayMode: 'remaining',
  statusBarProviders: ['gemini-cli'],
};

describe('GeminiCliProvider & parseGeminiCliQuotaResponse', () => {
  it('picks the tightest bucket remainingFraction as remainingPct', () => {
    const pools = parseGeminiCliQuotaResponse({
      buckets: [
        { modelId: 'gemini-2.5-flash', remainingFraction: 0.9, resetTime: '2026-11-29T18:00:00Z' },
        { modelId: 'gemini-2.5-pro', remainingFraction: 0.42, resetTime: '2026-11-29T17:00:00Z' },
      ],
    });
    expect(pools).toHaveLength(1);
    expect(pools[0].id).toBe('gemini-cli-main');
    expect(pools[0].remainingPct).toBe(42);
    expect(pools[0].fiveHourReset).toBe('2026-11-29T17:00:00Z');
  });

  it('returns not_connected when neither oauth_creds nor binary exists', async () => {
    const provider = new GeminiCliProvider({
      loadOAuthCreds: async () => null,
      hasBinary: async () => false,
    });
    const snap = await provider.fetchSnapshot(baseConfig);
    expect(snap.status).toBe('not_connected');
    expect(snap.requiresConnect).toBe(true);
  });

  it('returns live snapshot when OAuth token is valid and falls back to cache on transient error', async () => {
    let shouldFail = false;
    const provider = new GeminiCliProvider({
      loadOAuthCreds: async () => ({
        access_token: 'ya29.test_token',
        expiry_date: 2000000000000,
      }),
      nowMs: () => 1700000000000,
      fetchImpl: async () => {
        if (shouldFail) {
          throw new Error('Network down');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            buckets: [{ modelId: 'gemini-2.5-pro', remainingFraction: 0.85 }],
          }),
        };
      },
    });

    const liveSnap = await provider.fetchSnapshot(baseConfig);
    expect(liveSnap.status).toBe('live');
    expect(liveSnap.pools[0].remainingPct).toBe(85);

    shouldFail = true;
    const cachedSnap = await provider.fetchSnapshot(baseConfig);
    expect(cachedSnap.status).toBe('live');
    expect(cachedSnap.pools[0].remainingPct).toBe(85);
    expect(cachedSnap.note).toContain('cached');
  });
});
