export interface VsCodeApi {
  postMessage: (msg: unknown) => void;
  getState: () => ViewState | undefined;
  setState: (state: ViewState) => void;
}

export interface ViewState {
  providerFilter?: string;
  limitsLayout?: 'list' | 'grid';
  historyProvider?: string;
  historyWindow?: 'all' | '5h' | 'weekly';
  historyOpen?: boolean;
  collapsedProviders?: string[];
  pinnedProviders?: string[];
  cleanView?: boolean;
}

export interface PacingPayload {
  window: '5h' | 'weekly';
  level: 'on_pace' | 'moderate' | 'fast';
  ratio: number;
  label: string;
  detail: string;
}

export interface PoolPayload {
  id: string;
  name: string;
  remainingPct?: number;
  fiveHourPct?: number;
  fiveHourReset?: string;
  fiveHourResetLabel?: string;
  weeklyPct?: number;
  weeklyReset?: string;
  weeklyResetLabel?: string;
  windowLabel?: string;
  windowDurationMs?: number;
  windowReset?: string;
  windowResetLabel?: string;
  nextResetMs?: number | null;
  nextResetLabel?: string;
  balanceAmount?: number;
  balanceCurrency?: string;
  budgetCapAmount?: number;
  pacing?: PacingPayload | null;
  fiveHourPacing?: PacingPayload | null;
  weeklyPacing?: PacingPayload | null;
}

export interface SnapshotPayload {
  id: string;
  shortCode: string;
  name: string;
  status: string;
  sourceKind: string;
  note?: string;
  requiresConnect?: boolean;
  pools: PoolPayload[];
}

export interface HistoryPoolPayload {
  id: string;
  name?: string;
  remainingPct?: number;
  fiveHourPct?: number;
  weeklyPct?: number;
  balanceAmount?: number;
  balanceCurrency?: string;
}

export interface HistoryEntryPayload {
  timestamp: string;
  providers: Array<{
    id: string;
    remainingPct: number;
    usedTokens: number;
    balanceAmount?: number;
    balanceCurrency?: string;
    pools?: HistoryPoolPayload[];
  }>;
}

export interface PollStatusPayload {
  mode: 'active' | 'auto' | 'idle' | 'fixed';
  intervalSeconds: number;
  baseSeconds: number;
  smartEnabled: boolean;
  activeRemainingCooldown: number;
  nextPollAtMs?: number;
  urgencyReason?: 'drop' | 'low' | 'fast_pace' | 'reset_soon' | null;
}

export interface CreditsRollupPayload {
  currency: string;
  totalAmount: number;
  providerCount: number;
  formatted: string;
}

export interface DashboardStatePayload {
  snapshots: SnapshotPayload[];
  history: HistoryEntryPayload[];
  creditsRollup?: CreditsRollupPayload[];
  config: {
    displayMode?: 'remaining' | 'used';
    pollingIntervalSeconds?: number;
    smartPolling?: boolean;
    statusBarProviders?: string[];
    statusBarLabels?: Record<string, string>;
    statusBarWarnOnWeekly?: boolean;
    lowThresholdPct?: number;
    lowBalanceUsd?: number;
  };
  pollStatus?: PollStatusPayload;
  updatedAt: string;
}

export interface PendingAction {
  type: 'add' | 'connect' | 'disconnect' | 'remove' | 'refresh';
  providerId?: string;
}
