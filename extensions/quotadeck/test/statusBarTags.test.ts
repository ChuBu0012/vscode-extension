import { describe, expect, it } from 'bun:test';
import { sanitizeStatusBarLabels } from '../src/configValidation';
import {
  buildStatusBarTagMap,
  normalizeStatusBarEnabledKeys,
  resolveStatusBarKey,
} from '../src/statusBarTags';

describe('statusBarTags & shortCode disambiguation', () => {
  it('resolves all native providers, multi-pool Groq, and custom providers', () => {
    expect(resolveStatusBarKey('copilot', 'copilot-main')).toBe('copilot');
    expect(resolveStatusBarKey('gemini-cli', 'gemini-cli-main')).toBe('gemini-cli');
    expect(resolveStatusBarKey('moonshot', 'moonshot-main')).toBe('moonshot');
    expect(resolveStatusBarKey('siliconflow', 'siliconflow-main')).toBe('siliconflow');
    expect(resolveStatusBarKey('groq', 'groq-requests')).toBe('groq-requests');
    expect(resolveStatusBarKey('groq', 'groq-tokens')).toBe('groq-tokens');
    expect(resolveStatusBarKey('custom:litellm', 'litellm-main')).toBe('custom:litellm');
  });

  it('normalizes legacy "groq" key to "groq-requests"', () => {
    const enabled = normalizeStatusBarEnabledKeys(['agy-gemini', 'groq']);
    expect(enabled.has('groq-requests')).toBe(true);
    expect(enabled.has('groq')).toBe(false);
  });

  it('uses GQ when one Groq pool is enabled and GQ-R / GQ-T when both are enabled', () => {
    const singleMap = buildStatusBarTagMap([
      { sbKey: 'groq-requests', shortCode: 'GQ', enabled: true },
      { sbKey: 'groq-tokens', shortCode: 'GQ', enabled: false },
    ]);
    expect(singleMap.get('groq-requests')).toBe('GQ');

    const dualMap = buildStatusBarTagMap([
      { sbKey: 'groq-requests', shortCode: 'GQ', enabled: true },
      { sbKey: 'groq-tokens', shortCode: 'GQ', enabled: true },
    ]);
    expect(dualMap.get('groq-requests')).toBe('GQ-R');
    expect(dualMap.get('groq-tokens')).toBe('GQ-T');
  });

  it('disambiguates duplicate custom shortCodes and honors statusBarLabels overrides', () => {
    const map = buildStatusBarTagMap(
      [
        { sbKey: 'custom:a', shortCode: 'CU', enabled: true },
        { sbKey: 'custom:b', shortCode: 'CU', enabled: true },
        { sbKey: 'copilot', shortCode: 'CP', enabled: true },
      ],
      { copilot: 'GHCP' }
    );
    expect(map.get('custom:a')).toBe('CU');
    expect(map.get('custom:b')).toBe('CU2');
    expect(map.get('copilot')).toBe('GHCP');

    expect(sanitizeStatusBarLabels({ ' copilot ': '  GHCP  ', empty: '   ' })).toEqual({
      copilot: 'GHCP',
    });
  });
});
