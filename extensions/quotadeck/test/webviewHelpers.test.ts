import { describe, expect, it } from 'bun:test';
import { formatSinglePoolSublabel } from '../src/ui/webview/providerCards';
import { buildCompactPollText } from '../src/ui/webview/utils';

describe('QuotaDeck Webview UX Helpers', () => {
  it('deduplicates redundant provider names in single-pool card sublabels', () => {
    expect(formatSinglePoolSublabel('OpenRouter', 'OpenRouter')).toBe('');
    expect(formatSinglePoolSublabel('OpenRouter', 'OpenRouter Credits')).toBe('Credits');
    expect(formatSinglePoolSublabel('Claude Code', 'Claude (Max)')).toBe('Max');
    expect(formatSinglePoolSublabel('Codex', 'Codex (Plus)')).toBe('Plus');
    expect(formatSinglePoolSublabel('GitHub Copilot', 'Copilot Premium')).toBe('Premium');
    expect(formatSinglePoolSublabel('Custom GW', 'Primary Pool')).toBe('Primary Pool');
  });

  it('produces compact non-truncating poll status lines for both dashboard and sidebar', () => {
    const now = 1_700_000_000_000;
    const desktop = buildCompactPollText({
      updatedAt: '13:45:12',
      pollStatus: {
        mode: 'active',
        intervalSeconds: 60,
        baseSeconds: 300,
        smartEnabled: true,
        activeRemainingCooldown: 2,
        urgencyReason: 'fast_pace',
        nextPollAtMs: now + 42_000,
      },
      pollSec: 300,
      smartEnabled: true,
      isSidebar: false,
      nowMs: now,
    });
    expect(desktop.line).toBe('13:45 · Active 1m (fast) · Next 42s');
    expect(desktop.title).toContain('Updated 13:45:12');
    expect(desktop.title).toContain('fast pace');

    const sidebar = buildCompactPollText({
      updatedAt: '13:45:12',
      pollStatus: {
        mode: 'active',
        intervalSeconds: 60,
        baseSeconds: 300,
        smartEnabled: true,
        activeRemainingCooldown: 2,
        urgencyReason: 'fast_pace',
        nextPollAtMs: now + 42_000,
      },
      pollSec: 300,
      smartEnabled: true,
      isSidebar: true,
      nowMs: now,
    });
    expect(sidebar.line).toBe('13:45 · 1m · 42s');
  });
});
