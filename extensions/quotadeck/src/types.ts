export type ProviderStatus = 'live' | 'coming_soon' | 'unavailable' | 'not_connected';

export interface ModelPoolSnapshot {
  id: string;
  name: string;
  remainingPct?: number;
  displayMode?: 'remaining' | 'used';
  weeklyPct?: number;
  weeklyReset?: string;
  fiveHourPct?: number;
  fiveHourReset?: string;
  /** Optional generic rate-limit window label (e.g. 'RPD', 'TPM', '24h', '1m') when not a 5h/weekly window. */
  windowLabel?: string;
  /** Optional generic rate-limit window duration in ms (used for reset scheduling & pacing). */
  windowDurationMs?: number;
  /** Optional ISO reset timestamp for generic rate-limit windows. */
  windowReset?: string;
  balanceAmount?: number;
  balanceCurrency?: string;
  budgetCapAmount?: number;
}

export interface ProviderSnapshot {
  id: string;
  shortCode: string;
  name: string;
  status: ProviderStatus;
  sourceKind: 'Exact' | 'Coming soon' | 'Unavailable' | 'Not connected';
  pools: ModelPoolSnapshot[];
  note?: string;
  requiresConnect?: boolean;
  retryAfterMs?: number;
}

export interface HistoryPoolEntry {
  id: string;
  name?: string;
  remainingPct?: number;
  fiveHourPct?: number;
  weeklyPct?: number;
  balanceAmount?: number;
  balanceCurrency?: string;
}

export interface HistoryPoint {
  timestamp: string;
  providers: Array<{
    id: string;
    remainingPct: number;
    usedTokens: number;
    balanceAmount?: number;
    balanceCurrency?: string;
    pools?: HistoryPoolEntry[];
  }>;
}

export type QuotaDisplayMode = 'remaining' | 'used';
export type StatusBarProviderKey = string;
export type StatusBarClickAction = 'openDashboard' | 'quickPick' | 'openSidebar';

export interface BudgetConfig {
  openrouter?: number;
  deepseek?: number;
  cline?: number;
  moonshot?: number;
  siliconflow?: number;
}

export interface CustomProviderConfig {
  id: string;
  name: string;
  shortCode: string;
  kind: 'http' | 'cli';
  url?: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  command?: string;
  args?: string[];
  timeoutMs?: number;
  secretKey?: string;
  valueType: 'percentage' | 'used_percentage' | 'balance_usd';
  valueSource?: 'body' | 'header';
  valuePath: string;
  headerName?: string;
  limitHeaderName?: string;
  resetPath?: string;
  resetHeaderName?: string;
  budgetCapUsd?: number;
}

export interface MonitorConfig {
  pollingIntervalSeconds: number;
  smartPolling?: boolean;
  displayMode: QuotaDisplayMode;
  statusBarProviders: StatusBarProviderKey[];
  statusBarLabels?: Record<string, string>;
  statusBarWarnOnWeekly?: boolean;
  statusBarClickAction?: StatusBarClickAction;
  notifyOnReset?: boolean;
  groqProbeModel?: string;
  groqAutoProbe?: boolean;
  lowThresholdPct?: number;
  lowBalanceUsd?: number;
  budgets?: BudgetConfig;
  customProviders?: CustomProviderConfig[];
}

export interface FetchSnapshotOptions {
  /** True when triggered explicitly by user action (Refresh, Connect, Quick Pick); false on background auto-polls. */
  isManual?: boolean;
}

export interface QuotaProvider {
  readonly id: string;
  fetchSnapshot(config: MonitorConfig, options?: FetchSnapshotOptions): Promise<ProviderSnapshot>;
}

export function effectiveRemainingPct(
  weeklyPct?: number,
  fiveHourPct?: number
): number {
  if (weeklyPct === 0) {
    return 0;
  }
  if (typeof fiveHourPct === 'number') {
    return fiveHourPct;
  }
  if (typeof weeklyPct === 'number') {
    return weeklyPct;
  }
  return 0;
}

export function averageRemainingPct(pools: ModelPoolSnapshot[]): number {
  const numericPools = pools.filter((p) => typeof p.remainingPct === 'number' && Number.isFinite(p.remainingPct));
  if (numericPools.length === 0) {
    return 0;
  }
  const sum = numericPools.reduce((acc, p) => acc + (p.remainingPct ?? 0), 0);
  return Math.round(sum / numericPools.length);
}

export function minRemainingPct(pools: ModelPoolSnapshot[]): number | null {
  const numericPools = pools.filter((p) => typeof p.remainingPct === 'number' && Number.isFinite(p.remainingPct));
  if (numericPools.length === 0) {
    return null;
  }
  return Math.min(...numericPools.map((p) => p.remainingPct ?? 100));
}

export function formatCurrency(amount: number, currency = 'USD'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const upper = currency.toUpperCase();
  const symbol = upper === 'CNY' || upper === 'RMB' ? '¥' : upper === 'EUR' ? '€' : upper === 'GBP' ? '£' : '$';
  return `${symbol}${safe.toFixed(2)}`;
}
