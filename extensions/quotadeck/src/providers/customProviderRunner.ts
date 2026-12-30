import { execFile } from 'child_process';
import { promisify } from 'util';
import {
  isAllowedCustomHttpUrl,
  isAllowedCustomSecretKey,
  isSafeCustomCliCommand,
} from '../configValidation';
import { SecretStore } from '../secrets';
import { parseDurationToIso } from '../timeFormat';
import { CustomProviderConfig, ModelPoolSnapshot, ProviderSnapshot } from '../types';

const execFileAsync = promisify(execFile);
const BLOCKED_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export function extractJsonPath(root: unknown, dotPath: string): unknown {
  if (!dotPath || root === null || root === undefined) {
    return undefined;
  }
  let current: unknown = root;
  for (const rawSeg of dotPath.split('.')) {
    const seg = rawSeg.trim();
    if (!seg || BLOCKED_SEGMENTS.has(seg)) {
      return undefined;
    }
    if (Array.isArray(current)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
    } else if (current && typeof current === 'object') {
      if (!Object.prototype.hasOwnProperty.call(current, seg)) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return current;
}

export function expandSafeUrlTemplates(rawUrl: string, now = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  const todayIso = `${year}-${month}-${day}`;

  const tomorrow = new Date(Date.UTC(year, now.getUTCMonth(), now.getUTCDate() + 1));
  const tomorrowIso = tomorrow.toISOString().slice(0, 10);
  const monthStartIso = `${year}-${month}-01`;
  const monthStartUnix = String(Math.floor(Date.UTC(year, now.getUTCMonth(), 1) / 1000));

  return rawUrl
    .replace(/\{\{TODAY_ISO\}\}/g, todayIso)
    .replace(/\{\{TOMORROW_ISO\}\}/g, tomorrowIso)
    .replace(/\{\{MONTH_START_ISO\}\}/g, monthStartIso)
    .replace(/\{\{MONTH_START_UNIX\}\}/g, monthStartUnix);
}

export interface CustomHttpResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  json: () => Promise<unknown>;
}

export interface CustomRunnerDeps {
  secretStore?: SecretStore;
  fetchHttp?: (url: string, init: RequestInit) => Promise<CustomHttpResponse>;
  runCli?: (cmd: string, args: string[], timeoutMs: number) => Promise<string>;
}

async function defaultRunCli(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  if (!isSafeCustomCliCommand(cmd)) {
    throw new Error('Custom CLI command contains disallowed characters');
  }
  const { stdout } = await execFileAsync(cmd, args, {
    timeout: timeoutMs,
    windowsHide: true,
    shell: false,
  });
  return stdout;
}

export async function fetchCustomProviderSnapshot(
  cfg: CustomProviderConfig,
  deps?: CustomRunnerDeps
): Promise<ProviderSnapshot> {
  const providerId = `custom:${cfg.id}`;
  try {
    let secretVal: string | undefined;
    if (cfg.secretKey && deps?.secretStore) {
      if (!isAllowedCustomSecretKey(cfg.secretKey)) {
        throw new Error('Custom provider secretKey must use the quotadeck.secret.* namespace');
      }
      secretVal = (await deps.secretStore.get(cfg.secretKey))?.trim();
      if (!secretVal) {
        return {
          id: providerId,
          shortCode: cfg.shortCode,
          name: cfg.name,
          status: 'not_connected',
          sourceKind: 'Not connected',
          pools: [],
          requiresConnect: true,
          note: `Connect secret "${cfg.secretKey}" to enable ${cfg.name}`,
        };
      }
    }

    let payload: unknown;
    let responseHeaders: { get(name: string): string | null } | undefined;
    if (cfg.kind === 'http') {
      const expandedUrl = cfg.url ? expandSafeUrlTemplates(cfg.url) : '';
      if (!expandedUrl || !isAllowedCustomHttpUrl(expandedUrl)) {
        throw new Error('Custom HTTP URL must use https:// or localhost');
      }
      const headers: Record<string, string> = { Accept: 'application/json' };
      let injectedViaTemplate = false;
      if (cfg.headers) {
        for (const [k, v] of Object.entries(cfg.headers)) {
          if (secretVal && v.includes('{{SECRET}}')) {
            headers[k] = v.replace(/\{\{SECRET\}\}/g, secretVal);
            injectedViaTemplate = true;
          } else {
            headers[k] = v;
          }
        }
      }
      if (secretVal && !injectedViaTemplate && !headers['Authorization'] && !headers['authorization']) {
        headers['Authorization'] = `Bearer ${secretVal}`;
      }

      const controller = new AbortController();
      const timeout = cfg.timeoutMs ?? 10000;
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const doFetch = deps?.fetchHttp ?? ((u, init) => fetch(u, init));
        const method = cfg.method ?? 'GET';
        const res = await doFetch(expandedUrl, {
          method,
          headers,
          body: method === 'POST' && cfg.body ? cfg.body : undefined,
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        responseHeaders = res.headers;
        if (cfg.valueSource !== 'header') {
          payload = await res.json();
        }
      } finally {
        clearTimeout(timer);
      }
    } else {
      if (!cfg.command || !isSafeCustomCliCommand(cfg.command)) {
        throw new Error('Custom CLI provider requires a valid command');
      }
      const runCli = deps?.runCli ?? defaultRunCli;
      const stdout = await runCli(cfg.command, cfg.args ?? [], cfg.timeoutMs ?? 10000);
      payload = JSON.parse(stdout.trim());
    }

    let numVal = NaN;
    let resetStr: string | undefined;

    if (cfg.valueSource === 'header') {
      const targetHeader = (cfg.headerName || cfg.valuePath).trim().toLowerCase();
      const rawHeader = responseHeaders?.get(targetHeader);
      const parsedHeader = rawHeader !== null && rawHeader !== undefined ? Number(rawHeader) : NaN;
      if (!Number.isFinite(parsedHeader)) {
        throw new Error(`Header "${targetHeader}" not found or non-numeric`);
      }
      if (cfg.limitHeaderName && (cfg.valueType === 'percentage' || cfg.valueType === 'used_percentage')) {
        const rawLimit = responseHeaders?.get(cfg.limitHeaderName.trim().toLowerCase());
        const limitVal = rawLimit !== null && rawLimit !== undefined ? Number(rawLimit) : NaN;
        if (Number.isFinite(limitVal) && limitVal > 0) {
          numVal = (parsedHeader / limitVal) * 100;
        } else {
          numVal = parsedHeader;
        }
      } else {
        numVal = parsedHeader;
      }
      if (cfg.resetHeaderName) {
        const rawResetHeader = responseHeaders?.get(cfg.resetHeaderName.trim().toLowerCase());
        if (rawResetHeader && rawResetHeader.trim()) {
          resetStr = parseDurationToIso(rawResetHeader.trim()) ?? rawResetHeader.trim();
        }
      }
    } else {
      const rawVal = extractJsonPath(payload, cfg.valuePath);
      numVal = typeof rawVal === 'number' ? rawVal : typeof rawVal === 'string' ? Number(rawVal) : NaN;
      if (!Number.isFinite(numVal)) {
        throw new Error(`Value not found at path "${cfg.valuePath}"`);
      }

      const rawReset = cfg.resetPath ? extractJsonPath(payload, cfg.resetPath) : undefined;
      resetStr = typeof rawReset === 'string' ? rawReset : undefined;
    }

    const pool: ModelPoolSnapshot = {
      id: `${cfg.id}-main`,
      name: cfg.name,
      fiveHourReset: resetStr,
    };

    if (cfg.valueType === 'percentage') {
      pool.remainingPct = Math.max(0, Math.min(100, Math.round(numVal)));
    } else if (cfg.valueType === 'used_percentage') {
      pool.remainingPct = Math.max(0, Math.min(100, Math.round(100 - numVal)));
    } else {
      const bal = Math.max(0, numVal);
      pool.balanceAmount = bal;
      pool.balanceCurrency = 'USD';
      if (cfg.budgetCapUsd && cfg.budgetCapUsd > 0) {
        pool.budgetCapAmount = cfg.budgetCapUsd;
        pool.remainingPct = Math.max(0, Math.min(100, Math.round((bal / cfg.budgetCapUsd) * 100)));
      }
    }

    return {
      id: providerId,
      shortCode: cfg.shortCode,
      name: cfg.name,
      status: 'live',
      sourceKind: 'Exact',
      pools: [pool],
    };
  } catch (err) {
    return {
      id: providerId,
      shortCode: cfg.shortCode,
      name: cfg.name,
      status: 'unavailable',
      sourceKind: 'Unavailable',
      pools: [],
      note: err instanceof Error ? err.message : 'Custom provider failed',
    };
  }
}
