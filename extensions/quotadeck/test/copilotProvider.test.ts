import { describe, expect, it } from 'bun:test';
import {
  COPILOT_DISCONNECTED_KEY,
  COPILOT_SECRET_KEY,
  GitHubCopilotProvider,
  parseCopilotUserResponse,
} from '../src/providers/copilotProvider';
import { SecretStore } from '../src/secrets';
import { MonitorConfig } from '../src/types';

function makeSecretStore(initial: Record<string, string> = {}): SecretStore {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get: async (k) => map.get(k),
    set: async (k, v) => { map.set(k, v); },
    delete: async (k) => { map.delete(k); },
  };
}

const baseConfig: MonitorConfig = {
  pollingIntervalSeconds: 300,
  displayMode: 'remaining',
  statusBarProviders: ['copilot'],
};

describe('GitHubCopilotProvider & parseCopilotUserResponse', () => {
  it('parses quota_snapshots.premium_interactions accurately', () => {
    const pools = parseCopilotUserResponse({
      copilot_plan: 'pro',
      quota_snapshots: {
        premium_interactions: {
          percent_remaining: 78.4,
          quota_reset_date: '2026-12-01T00:00:00Z',
        },
      },
    });
    expect(pools).toHaveLength(1);
    expect(pools[0].id).toBe('copilot-main');
    expect(pools[0].remainingPct).toBe(78);
    expect(pools[0].weeklyPct).toBe(78);
    expect(pools[0].weeklyReset).toBe('2026-12-01T00:00:00Z');
  });

  it('returns not_connected when neither PAT nor VS Code GitHub session exists', async () => {
    const provider = new GitHubCopilotProvider({
      secretStore: makeSecretStore(),
      getVscodeGitHubSession: async () => undefined,
    });
    const snap = await provider.fetchSnapshot(baseConfig);
    expect(snap.status).toBe('not_connected');
    expect(snap.requiresConnect).toBe(true);
  });

  it('falls back to silent VS Code GitHub session and clears cache on 401/403', async () => {
    let status = 200;
    const provider = new GitHubCopilotProvider({
      secretStore: makeSecretStore(),
      getVscodeGitHubSession: async (interactive) => {
        expect(interactive).toBe(false);
        return 'ghu_vscode_session';
      },
      fetchImpl: async () => ({
        ok: status === 200,
        status,
        json: async () => ({
          copilot_plan: 'individual',
          quota_snapshots: {
            premium_interactions: {
              entitlement: 300,
              remaining: 150,
            },
          },
        }),
      }),
    });

    const liveSnap = await provider.fetchSnapshot(baseConfig);
    expect(liveSnap.status).toBe('live');
    expect(liveSnap.pools[0].remainingPct).toBe(50);

    status = 403;
    const deniedSnap = await provider.fetchSnapshot(baseConfig);
    expect(deniedSnap.status).toBe('unavailable');
    expect(deniedSnap.pools).toHaveLength(0);
    expect(deniedSnap.requiresConnect).toBe(true);
  });

  it('prefers explicit PAT from SecretStore over VS Code session', async () => {
    const secrets = makeSecretStore({ [COPILOT_SECRET_KEY]: 'github_pat_explicit' });
    let usedAuth = '';
    const provider = new GitHubCopilotProvider({
      secretStore: secrets,
      getVscodeGitHubSession: async () => 'ghu_ignored',
      fetchImpl: async (_url, init) => {
        usedAuth = (init.headers as Record<string, string>)['Authorization'];
        return {
          ok: true,
          status: 200,
          json: async () => ({
            quota_snapshots: {
              premium_interactions: { unlimited: true },
            },
          }),
        };
      },
    });

    const snap = await provider.fetchSnapshot(baseConfig);
    expect(usedAuth).toBe('Bearer github_pat_explicit');
    expect(snap.status).toBe('live');
    expect(snap.pools[0].remainingPct).toBe(100);
  });

  it('stays not_connected after explicit disconnect even if VS Code GitHub session exists', async () => {
    const secrets = makeSecretStore({ [COPILOT_DISCONNECTED_KEY]: '1' });
    const provider = new GitHubCopilotProvider({
      secretStore: secrets,
      getVscodeGitHubSession: async () => 'ghu_should_not_be_used',
    });

    const snap = await provider.fetchSnapshot(baseConfig);
    expect(snap.status).toBe('not_connected');
    expect(snap.requiresConnect).toBe(true);
  });
});
