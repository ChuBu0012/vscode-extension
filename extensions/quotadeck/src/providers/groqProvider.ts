import { SecretStore, providerSecretKey } from '../secrets';
import { parseDurationToIso } from '../timeFormat';
import {
  FetchSnapshotOptions,
  ModelPoolSnapshot,
  MonitorConfig,
  ProviderSnapshot,
  QuotaProvider,
} from '../types';

const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
const DEFAULT_GROQ_PROBE_MODEL = 'openai/gpt-oss-120b';
const GROQ_RPD_WINDOW_MS = 24 * 60 * 60 * 1000;
const GROQ_TPM_WINDOW_MS = 60 * 1000;
const PREFERRED_CHAT_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.1-8b-instant',
  'llama-3.3-70b-versatile',
];

export function pickGroqChatModel(modelIds: string[]): string | undefined {
  const chatCandidates = modelIds.filter(
    (id) =>
      id &&
      !/whisper|orpheus|prompt-guard|safeguard|tts/i.test(id)
  );
  for (const pref of PREFERRED_CHAT_MODELS) {
    if (chatCandidates.includes(pref)) {
      return pref;
    }
  }
  return chatCandidates[0];
}

export interface HeaderLookup {
  get(name: string): string | null;
}

export function parseGroqRateLimitHeaders(headers: HeaderLookup, nowMs = Date.now()): ModelPoolSnapshot[] {
  const pools: ModelPoolSnapshot[] = [];

  const reqLimit = Number(headers.get('x-ratelimit-limit-requests'));
  const reqRemaining = Number(headers.get('x-ratelimit-remaining-requests'));
  const reqReset = headers.get('x-ratelimit-reset-requests') ?? undefined;
  if (Number.isFinite(reqLimit) && reqLimit > 0 && Number.isFinite(reqRemaining) && reqRemaining >= 0) {
    const pct = Math.max(0, Math.min(100, Math.round((reqRemaining / reqLimit) * 100)));
    pools.push({
      id: 'groq-requests',
      name: `Requests (${reqRemaining}/${reqLimit})`,
      remainingPct: pct,
      windowLabel: 'RPD',
      windowDurationMs: GROQ_RPD_WINDOW_MS,
      windowReset: parseDurationToIso(reqReset, nowMs),
    });
  }

  const tokLimit = Number(headers.get('x-ratelimit-limit-tokens'));
  const tokRemaining = Number(headers.get('x-ratelimit-remaining-tokens'));
  const tokReset = headers.get('x-ratelimit-reset-tokens') ?? undefined;
  if (Number.isFinite(tokLimit) && tokLimit > 0 && Number.isFinite(tokRemaining) && tokRemaining >= 0) {
    const pct = Math.max(0, Math.min(100, Math.round((tokRemaining / tokLimit) * 100)));
    pools.push({
      id: 'groq-tokens',
      name: `Tokens (${tokRemaining}/${tokLimit})`,
      remainingPct: pct,
      windowLabel: 'TPM',
      windowDurationMs: GROQ_TPM_WINDOW_MS,
      windowReset: parseDurationToIso(tokReset, nowMs),
    });
  }

  return pools;
}

export interface GroqProviderDeps {
  secretStore: SecretStore;
  fetchImpl?: (
    url: string,
    init: RequestInit
  ) => Promise<{ ok: boolean; status: number; headers: HeaderLookup; json?: () => Promise<unknown> }>;
  nowMs?: () => number;
}

export class GroqProvider implements QuotaProvider {
  readonly id = 'groq';
  private cachedSnapshot: ProviderSnapshot | null = null;
  private resolvedModel: string | null = null;
  private readonly deps: GroqProviderDeps;

  constructor(deps: GroqProviderDeps) {
    this.deps = deps;
  }

  async fetchSnapshot(config: MonitorConfig, options?: FetchSnapshotOptions): Promise<ProviderSnapshot> {
    const apiKey = (await this.deps.secretStore.get(providerSecretKey(this.id)))?.trim();
    if (!apiKey) {
      this.cachedSnapshot = null;
      return {
        id: this.id,
        shortCode: 'GQ',
        name: 'Groq',
        status: 'not_connected',
        sourceKind: 'Not connected',
        pools: [],
        requiresConnect: true,
        note: 'Add Groq API key in + Add Agent',
      };
    }

    // Manual-first policy: skip background 1-token inference probes unless user explicitly opted in.
    const isManual = options?.isManual !== false;
    if (!isManual && config.groqAutoProbe !== true) {
      if (this.cachedSnapshot) {
        return {
          ...this.cachedSnapshot,
          note: 'Manual refresh mode (click Refresh or enable quotadeck.groqAutoProbe)',
        };
      }
      return {
        id: this.id,
        shortCode: 'GQ',
        name: 'Groq',
        status: 'unavailable',
        sourceKind: 'Unavailable',
        pools: [],
        note: 'Manual refresh only (1-token probe) — click Refresh or enable quotadeck.groqAutoProbe',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const doFetch = this.deps.fetchImpl ?? ((url, init) => fetch(url, init));
      const probeChat = (model: string) =>
        doFetch(GROQ_CHAT_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'hi' }],
            max_tokens: 1,
          }),
          signal: controller.signal,
        });

      const configuredModel = config.groqProbeModel?.trim();
      let model = configuredModel || this.resolvedModel || DEFAULT_GROQ_PROBE_MODEL;
      let res = await probeChat(model);

      if (res.status === 404) {
        const modelsRes = await doFetch(GROQ_MODELS_URL, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          signal: controller.signal,
        });
        if (modelsRes.ok && typeof modelsRes.json === 'function') {
          const modelsData = (await modelsRes.json()) as { data?: Array<{ id?: string }> };
          const ids = Array.isArray(modelsData?.data)
            ? modelsData.data.map((m) => m.id).filter((id): id is string => typeof id === 'string')
            : [];
          const discovered = pickGroqChatModel(ids);
          if (discovered) {
            this.resolvedModel = discovered;
            model = discovered;
            res = await probeChat(model);
          }
        }
      }

      if (res.status === 401 || res.status === 403) {
        this.cachedSnapshot = null;
        this.resolvedModel = null;
        return {
          id: this.id,
          shortCode: 'GQ',
          name: 'Groq',
          status: 'unavailable',
          sourceKind: 'Unavailable',
          pools: [],
          requiresConnect: true,
          note: `Groq API key rejected (HTTP ${res.status}) — reconnect key`,
        };
      }

      if (!res.ok && res.status !== 429) {
        throw new Error(`HTTP ${res.status}`);
      }

      const now = this.deps.nowMs ? this.deps.nowMs() : Date.now();
      const pools = parseGroqRateLimitHeaders(res.headers, now);
      if (pools.length === 0) {
        throw new Error('No x-ratelimit-* headers returned by Groq');
      }

      const snapshot: ProviderSnapshot = {
        id: this.id,
        shortCode: 'GQ',
        name: 'Groq',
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
          note: 'Using cached Groq snapshot (transient error)',
        };
      }
      return {
        id: this.id,
        shortCode: 'GQ',
        name: 'Groq',
        status: 'unavailable',
        sourceKind: 'Unavailable',
        pools: [],
        requiresConnect: true,
        note: err instanceof Error ? err.message : 'Unable to fetch Groq rate limits',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
