import { describe, expect, it } from 'bun:test';
import {
  GroqProvider,
  parseGroqRateLimitHeaders,
} from '../src/providers/groqProvider';
import { SecretStore } from '../src/secrets';
import { parseDurationToIso } from '../src/timeFormat';
import { MonitorConfig } from '../src/types';

const baseConfig: MonitorConfig = {
  pollingIntervalSeconds: 300,
  displayMode: 'remaining',
  statusBarProviders: ['groq'],
};

function makeSecretStore(val?: string): SecretStore {
  return {
    get: async () => val,
    set: async () => {},
    delete: async () => {},
  };
}

describe('GroqProvider & parseGroqRateLimitHeaders', () => {
  it('parses Go/Groq duration strings like 1m26.4s and 547ms into ISO timestamps', () => {
    const now = Date.parse('2026-11-29T13:04:33.000Z');
    const isoReq = parseDurationToIso('1m26.4s', now);
    expect(isoReq).toBe(new Date(now + 86_400).toISOString());

    const isoTok = parseDurationToIso('547ms', now);
    expect(isoTok).toBe(new Date(now + 547).toISOString());
  });

  it('parses real Groq chat/completions x-ratelimit-* headers into Requests & Tokens pools', () => {
    const now = Date.parse('2026-11-29T13:04:33.000Z');
    const headers = new Headers({
      'x-ratelimit-limit-requests': '1000',
      'x-ratelimit-limit-tokens': '8000',
      'x-ratelimit-remaining-requests': '999',
      'x-ratelimit-remaining-tokens': '7927',
      'x-ratelimit-reset-requests': '1m26.4s',
      'x-ratelimit-reset-tokens': '547ms',
    });

    const pools = parseGroqRateLimitHeaders(headers, now);
    expect(pools).toHaveLength(2);
    expect(pools[0].id).toBe('groq-requests');
    expect(pools[0].remainingPct).toBe(100);
    expect(pools[0].windowLabel).toBe('RPD');
    expect(pools[0].fiveHourPct).toBeUndefined();
    expect(pools[0].windowReset).toBe(new Date(now + 86_400).toISOString());
    expect(pools[1].id).toBe('groq-tokens');
    expect(pools[1].remainingPct).toBe(99);
    expect(pools[1].windowLabel).toBe('TPM');
    expect(pools[1].fiveHourPct).toBeUndefined();
  });

  it('skips background auto-probes unless groqAutoProbe is explicitly enabled', async () => {
    let fetchCalls = 0;
    const provider = new GroqProvider({
      secretStore: makeSecretStore('gsk_manual_only'),
      nowMs: () => 1700000000000,
      fetchImpl: async () => {
        fetchCalls += 1;
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            'x-ratelimit-limit-requests': '1000',
            'x-ratelimit-remaining-requests': '950',
            'x-ratelimit-reset-requests': '2h',
          }),
        };
      },
    });

    // Auto-poll with default groqAutoProbe (false) must NOT invoke fetchImpl
    const skipped = await provider.fetchSnapshot(baseConfig, { isManual: false });
    expect(fetchCalls).toBe(0);
    expect(skipped.status).toBe('unavailable');
    expect(skipped.note).toContain('Manual refresh');

    // Explicit manual refresh runs probe
    const manual = await provider.fetchSnapshot(baseConfig, { isManual: true });
    expect(fetchCalls).toBe(1);
    expect(manual.status).toBe('live');

    // Subsequent auto-poll reuses cached snapshot without probing
    const cachedAuto = await provider.fetchSnapshot(baseConfig, { isManual: false });
    expect(fetchCalls).toBe(1);
    expect(cachedAuto.status).toBe('live');

    // Opt-in groqAutoProbe: true enables background probing
    const optedIn = await provider.fetchSnapshot(
      { ...baseConfig, groqAutoProbe: true },
      { isManual: false }
    );
    expect(fetchCalls).toBe(2);
    expect(optedIn.status).toBe('live');
  });

  it('returns not_connected when key is missing and clears cache on 401', async () => {
    const missing = new GroqProvider({ secretStore: makeSecretStore() });
    expect((await missing.fetchSnapshot(baseConfig)).status).toBe('not_connected');

    let status = 200;
    const provider = new GroqProvider({
      secretStore: makeSecretStore('gsk_test_key'),
      nowMs: () => 1700000000000,
      fetchImpl: async () => ({
        ok: status === 200,
        status,
        headers: new Headers({
          'x-ratelimit-limit-requests': '1000',
          'x-ratelimit-remaining-requests': '500',
          'x-ratelimit-reset-requests': '2m',
        }),
      }),
    });

    const live = await provider.fetchSnapshot(baseConfig);
    expect(live.status).toBe('live');
    expect(live.shortCode).toBe('GQ');
    expect(live.pools[0].remainingPct).toBe(50);

    status = 401;
    const unauth = await provider.fetchSnapshot(baseConfig);
    expect(unauth.status).toBe('unavailable');
    expect(unauth.pools).toHaveLength(0);
  });

  it('auto-discovers an allowed chat model via /models when probe returns 404', async () => {
    const provider = new GroqProvider({
      secretStore: makeSecretStore('gsk_restricted_key'),
      nowMs: () => 1700000000000,
      fetchImpl: async (url, init) => {
        if (url.endsWith('/models')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              data: [
                { id: 'whisper-large-v3' },
                { id: 'meta-llama/llama-prompt-guard-2-86m' },
                { id: 'qwen/qwen3.8-27b' },
              ],
            }),
          };
        }
        const parsed = JSON.parse(String(init.body));
        if (parsed.model !== 'qwen/qwen3.8-27b') {
          return { ok: false, status: 404, headers: new Headers() };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            'x-ratelimit-limit-requests': '1000',
            'x-ratelimit-remaining-requests': '998',
            'x-ratelimit-reset-requests': '1m',
          }),
        };
      },
    });

    const snap = await provider.fetchSnapshot(baseConfig);
    expect(snap.status).toBe('live');
    expect(snap.pools[0].id).toBe('groq-requests');
  });
});
