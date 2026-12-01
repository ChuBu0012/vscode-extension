import { describe, expect, it } from 'bun:test';
import {
  ClaudeCodeProvider,
  parseClaudeUsageResponse,
  parseRetryAfterMs,
  pickBestClaudeCredentials,
} from '../src/providers/claudeProvider';
import { MonitorConfig } from '../src/types';

const defaultConfig: MonitorConfig = {
  pollingIntervalSeconds: 300,
  displayMode: 'remaining',
  statusBarProviders: ['agy-gemini', 'claude', 'codex'],
};

describe('ClaudeCodeProvider & parseClaudeUsageResponse', () => {
  it('parses five_hour and seven_day utilization into remaining percentages', () => {
    const pools = parseClaudeUsageResponse(
      {
        five_hour: { utilization: 45.0, resets_at: '2026-11-26T08:00:00Z' },
        seven_day: { utilization: 80.0, resets_at: '2026-11-27T10:00:00Z' },
      },
      'pro'
    );

    expect(pools).toHaveLength(1);
    expect(pools[0].name).toBe('Claude (Pro)');
    expect(pools[0].displayMode).toBe('used');
    expect(pools[0].fiveHourPct).toBe(55);
    expect(pools[0].weeklyPct).toBe(20);
    expect(pools[0].remainingPct).toBe(55);
    expect(pools[0].fiveHourReset).toBe('2026-11-26T08:00:00Z');
    expect(pools[0].weeklyReset).toBe('2026-11-27T10:00:00Z');
  });

  it('returns 0% remainingPct when weekly utilization reaches 100%', () => {
    const pools = parseClaudeUsageResponse({
      five_hour: { utilization: 10 },
      seven_day: { utilization: 100 },
    });
    expect(pools[0].remainingPct).toBe(0);
    expect(pools[0].weeklyPct).toBe(0);
  });

  it('returns live Exact snapshot when OAuth credentials and usage API succeed', async () => {
    const provider = new ClaudeCodeProvider({
      loadCredentials: async () => ({
        accessToken: 'test-token',
        expiresAt: Date.now() + 60_000,
        subscriptionType: 'pro',
      }),
      fetchUsageApi: async () => ({
        five_hour: { utilization: 30, resets_at: '2026-11-26T08:00:00Z' },
        seven_day: { utilization: 50, resets_at: '2026-11-27T10:00:00Z' },
      }),
    });

    const snap = await provider.fetchSnapshot(defaultConfig);
    expect(snap.status).toBe('live');
    expect(snap.sourceKind).toBe('Exact');
    expect(snap.pools[0].remainingPct).toBe(70);
  });

  it('returns not_connected when credentials are missing and unavailable when expired (401)', async () => {
    const noCreds = new ClaudeCodeProvider({
      loadCredentials: async () => null,
    });
    const s1 = await noCreds.fetchSnapshot(defaultConfig);
    expect(s1.status).toBe('not_connected');

    const expired = new ClaudeCodeProvider({
      loadCredentials: async () => ({ accessToken: 'tok', expiresAt: Date.now() + 60_000 }),
      fetchUsageApi: async () => {
        const err = new Error('HTTP 401');
        (err as { status?: number }).status = 401;
        throw err;
      },
    });
    const s2 = await expired.fetchSnapshot(defaultConfig);
    expect(s2.status).toBe('unavailable');
    expect(s2.note).toContain('401');
  });

  it('picks newest unexpired credentials via pickBestClaudeCredentials', () => {
    const now = 1_000_000;
    expect(pickBestClaudeCredentials([], now)).toBeNull();
    expect(
      pickBestClaudeCredentials([{ accessToken: 'old-expired', expiresAt: now - 1000 }], now)?.accessToken
    ).toBe('old-expired');

    const picked = pickBestClaudeCredentials(
      [
        { accessToken: 'stale-expired', expiresAt: now - 5000 },
        { accessToken: 'older-valid', expiresAt: now + 60_000 },
        { accessToken: 'newer-valid', expiresAt: now + 120_000 },
      ],
      now
    );
    expect(picked?.accessToken).toBe('newer-valid');
  });

  it('falls back to alternate credential store on HTTP 401 and clears cache on 403', async () => {
    const provider = new ClaudeCodeProvider({
      loadAllCredentials: async () => [
        { accessToken: 'revoked-keychain-tok', expiresAt: Date.now() + 60_000 },
        { accessToken: 'fresh-file-tok', expiresAt: Date.now() + 120_000 },
      ],
      fetchUsageApi: async (token) => {
        if (token === 'revoked-keychain-tok') {
          const err = new Error('HTTP 401');
          (err as { status?: number }).status = 401;
          throw err;
        }
        return {
          five_hour: { utilization: 25, resets_at: '2026-04-01T15:00:00Z' },
        };
      },
    });

    const recovered = await provider.fetchSnapshot(defaultConfig);
    expect(recovered.status).toBe('live');
    expect(recovered.pools[0].remainingPct).toBe(75);

    const subExpired = new ClaudeCodeProvider({
      loadAllCredentials: async () => [{ accessToken: 'valid-tok', expiresAt: Date.now() + 60_000 }],
      fetchUsageApi: async () => {
        const err = new Error('HTTP 403');
        (err as { status?: number }).status = 403;
        throw err;
      },
    });
    const s403 = await subExpired.fetchSnapshot(defaultConfig);
    expect(s403.status).toBe('unavailable');
    expect(s403.note).toContain('403');
    expect(s403.note).toContain('subscription');
  });

  it('falls back to cached snapshot on transient API failure', async () => {
    let fail = false;
    const provider = new ClaudeCodeProvider({
      loadCredentials: async () => ({ accessToken: 'tok', expiresAt: Date.now() + 60_000 }),
      fetchUsageApi: async () => {
        if (fail) {
          throw new Error('network timeout');
        }
        return {
          five_hour: { utilization: 25 },
          seven_day: { utilization: 40 },
        };
      },
    });

    const first = await provider.fetchSnapshot(defaultConfig);
    expect(first.status).toBe('live');
    expect(first.pools[0].remainingPct).toBe(75);

    fail = true;
    const second = await provider.fetchSnapshot(defaultConfig);
    expect(second.status).toBe('live');
    expect(second.pools[0].remainingPct).toBe(75);
  });

  it('parses Retry-After headers and sets retryAfterMs cooldown on HTTP 429', async () => {
    expect(parseRetryAfterMs('120')).toBe(120_000);
    expect(parseRetryAfterMs('5')).toBe(30_000);

    const provider = new ClaudeCodeProvider({
      loadCredentials: async () => ({ accessToken: 'tok', expiresAt: Date.now() + 60_000 }),
      fetchUsageApi: async () => {
        const err = new Error('HTTP 429');
        (err as { status?: number; retryAfterMs?: number }).status = 429;
        (err as { status?: number; retryAfterMs?: number }).retryAfterMs = 180_000;
        throw err;
      },
    });

    const snap = await provider.fetchSnapshot(defaultConfig);
    expect(snap.status).toBe('unavailable');
    expect(snap.retryAfterMs).toBe(180_000);
    expect(snap.note).toContain('429');
  });
});
