import { describe, expect, it } from 'bun:test';
import { sanitizeCustomProviders } from '../src/configValidation';
import { expandSafeUrlTemplates, fetchCustomProviderSnapshot } from '../src/providers/customProviderRunner';
import { findPresetTemplate, PRESET_CATALOG } from '../src/providers/presetCatalog';
import { SecretStore } from '../src/secrets';

function makeSecretStore(initial: Record<string, string> = {}): SecretStore {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get: async (k) => map.get(k),
    set: async (k, v) => { map.set(k, v); },
    delete: async (k) => { map.delete(k); },
  };
}

describe('presetCatalog & header/template custom runner', () => {
  it('expands safe UTC date templates without arbitrary code execution', () => {
    const fixedNow = new Date('2026-11-29T13:45:00.000Z');
    const url = 'https://api.example.com/usage?start={{MONTH_START_ISO}}&unix={{MONTH_START_UNIX}}&today={{TODAY_ISO}}&end={{TOMORROW_ISO}}';
    const expanded = expandSafeUrlTemplates(url, fixedNow);
    const expectedUnix = String(Math.floor(Date.UTC(2026, 10, 1) / 1000));
    expect(expanded).toBe(
      `https://api.example.com/usage?start=2026-11-01&unix=${expectedUnix}&today=2026-11-29&end=2026-11-30`
    );
  });

  it('sanitizes header-based custom provider configs', () => {
    const sanitized = sanitizeCustomProviders([
      {
        id: 'groq',
        name: 'Groq',
        kind: 'http',
        url: 'https://api.groq.com/openai/v1/models',
        valueType: 'percentage',
        valueSource: 'header',
        headerName: 'X-RateLimit-Remaining-Requests',
        limitHeaderName: 'X-RateLimit-Limit-Requests',
        resetHeaderName: 'X-RateLimit-Reset-Requests',
      },
    ]);

    expect(sanitized).toHaveLength(1);
    expect(sanitized[0].valueSource).toBe('header');
    expect(sanitized[0].headerName).toBe('x-ratelimit-remaining-requests');
    expect(sanitized[0].limitHeaderName).toBe('x-ratelimit-limit-requests');
    expect(sanitized[0].valuePath).toBe('x-ratelimit-remaining-requests');
  });

  it('extracts percentage from HTTP response headers with limit header normalization', async () => {
    const secrets = makeSecretStore({ 'quotadeck.secret.mistral': 'ms_test_123' });
    const mistralPreset = findPresetTemplate('mistral-headers')!;
    const cfg = mistralPreset.buildConfig({});

    const snap = await fetchCustomProviderSnapshot(cfg, {
      secretStore: secrets,
      fetchHttp: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({
          'x-ratelimit-remaining-requests': '75',
          'x-ratelimit-limit-requests': '100',
          'x-ratelimit-reset-requests': '2m30s',
        }),
        json: async () => ({}),
      }),
    });

    expect(snap.status).toBe('live');
    expect(snap.pools[0].remainingPct).toBe(75);
    expect(Number.isFinite(Date.parse(snap.pools[0].fiveHourReset!))).toBe(true);
    expect(findPresetTemplate('groq-headers')).toBeUndefined();
  });

  it('builds valid configs for all presets in PRESET_CATALOG', () => {
    expect(PRESET_CATALOG.length).toBeGreaterThanOrEqual(5);
    for (const preset of PRESET_CATALOG) {
      const cfg = preset.buildConfig({ baseUrl: 'https://proxy.example.com', budgetCapUsd: 25 });
      const sanitized = sanitizeCustomProviders([cfg]);
      expect(sanitized).toHaveLength(1);
      expect(sanitized[0].secretKey).toBeTruthy();
    }
  });
});
