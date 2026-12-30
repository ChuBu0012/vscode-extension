import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { readMonitorConfig } from './config';
import { LOCAL_PROVIDER_IDS } from './flows/providerOnboarding';
import { shouldRecordHistoryPoint } from './historyInsights';
import { detectResetReadyProviders } from './intelligence';
import {
  ACTIVE_COOLDOWN_POLLS,
  FOCUS_RETURN_COOLDOWN_MS,
  PollStatusInfo,
  ProviderScheduleState,
  computeQuotaSignature,
  computeSmartPollDelay,
  detectUrgentQuotaOrPace,
  evaluateProviderNextSchedule,
  findEarliestResetMs,
  hasQuotaOrBalanceDrop,
  shouldFetchProviderOnAutoPoll,
} from './pollingPolicy';
import { fetchCustomProviderSnapshot } from './providers/customProviderRunner';
import { SecretStore } from './secrets';
import { DEFAULT_MAX_HISTORY_LINES, HistoryStore } from './storage/historyStore';
import { SnapshotCacheStore } from './storage/snapshotCache';
import { HistoryPoint, MonitorConfig, ProviderSnapshot, QuotaProvider } from './types';
import { StatusBarController } from './ui/statusBar';

export interface MonitorServiceDeps {
  providers: QuotaProvider[];
  secretStore: SecretStore;
  historyStore: HistoryStore;
  snapshotCache: SnapshotCacheStore;
  statusBar: StatusBarController;
  output: vscode.OutputChannel;
  onViewsUpdate: (
    snapshots: ProviderSnapshot[],
    history: HistoryPoint[],
    config: MonitorConfig,
    pollStatus?: PollStatusInfo
  ) => void;
}

/**
 * Coordinates QuotaDeck polling schedules, cross-window snapshot caching & atomic poll leases,
 * per-provider refresh, reset-ready signals, and history deduplication.
 */
export class QuotaMonitorService implements vscode.Disposable {
  public readonly skippedLocalProviderIds = new Set<string>();

  private readonly windowId = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  private readonly providerSchedules = new Map<string, ProviderScheduleState>();
  private latestSnapshots: ProviderSnapshot[] = [];
  private activeRefreshPromise: Promise<void> | null = null;
  private pendingRecordHistory = false;
  private lastRefreshCompletedMs = 0;
  private lastQuotaSignature = '';
  private unchangedStreak = 0;
  private activeBurstRemaining = 0;
  private currentPollDelayMs: number;
  private latestPollStatus: PollStatusInfo;
  private pollingTimer: ReturnType<typeof setTimeout> | undefined;
  private configDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly deps: MonitorServiceDeps) {
    const initialConfig = readMonitorConfig();
    this.currentPollDelayMs = initialConfig.pollingIntervalSeconds * 1000;
    this.latestPollStatus = {
      mode: initialConfig.smartPolling !== false ? 'auto' : 'fixed',
      intervalSeconds: initialConfig.pollingIntervalSeconds,
      baseSeconds: initialConfig.pollingIntervalSeconds,
      smartEnabled: initialConfig.smartPolling !== false,
      activeRemainingCooldown: 0,
    };
  }

  getLatestSnapshots(): ProviderSnapshot[] {
    return this.latestSnapshots;
  }

  setLatestSnapshots(snapshots: ProviderSnapshot[]): void {
    this.latestSnapshots = snapshots;
  }

  getLatestPollStatus(): PollStatusInfo {
    return this.latestPollStatus;
  }

  async hydrateAndStart(): Promise<void> {
    try {
      const cached = await this.deps.snapshotCache.readCachedSnapshots();
      if (cached && cached.snapshots.length > 0 && this.latestSnapshots.length === 0) {
        const cfg = readMonitorConfig();
        this.latestSnapshots = cached.snapshots;
        this.lastRefreshCompletedMs = cached.updatedAtMs;
        this.deps.statusBar.update(this.latestSnapshots, cfg);
        const history = await this.deps.historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
        this.deps.onViewsUpdate(this.latestSnapshots, history, cfg, this.latestPollStatus);
        this.deps.output.appendLine(
          `[CACHE] Hydrated ${cached.snapshots.length} cached snapshots on startup.`
        );
      }
    } catch {
      // Ignore startup cache read errors
    }
    if (!this.disposed) {
      await this.refreshAll(true, false);
    }
  }

  async ensureHydratedFromCache(): Promise<void> {
    if (this.latestSnapshots.length > 0) {
      return;
    }
    const cached = await this.deps.snapshotCache.readCachedSnapshots();
    if (cached?.snapshots.length) {
      this.latestSnapshots = cached.snapshots;
    }
  }

  handleWindowFocus(): void {
    const now = Date.now();
    const config = readMonitorConfig();
    const smartEnabled = config.smartPolling !== false;
    const hasUnavailableLocal = this.latestSnapshots.some(
      (s) => LOCAL_PROVIDER_IDS.has(s.id) && s.status === 'unavailable'
    );
    const elapsed = now - this.lastRefreshCompletedMs;
    const focusDue = smartEnabled && elapsed >= FOCUS_RETURN_COOLDOWN_MS;
    if (focusDue || elapsed >= this.currentPollDelayMs || (hasUnavailableLocal && elapsed >= 5000)) {
      if (focusDue) {
        for (const [id, sched] of this.providerSchedules.entries()) {
          if (sched.depletedUntilMs === null || now >= sched.depletedUntilMs) {
            this.providerSchedules.set(id, { ...sched, nextDueMs: now });
          }
        }
      }
      void this.refreshAll(true, false);
    }
  }

  handleConfigChanged(e: vscode.ConfigurationChangeEvent): void {
    if (!e.affectsConfiguration('quotadeck')) {
      return;
    }
    if (this.configDebounceTimer) {
      clearTimeout(this.configDebounceTimer);
    }
    this.configDebounceTimer = setTimeout(() => {
      this.configDebounceTimer = undefined;
      if (this.disposed) {
        return;
      }
      const config = readMonitorConfig();
      this.deps.statusBar.update(this.latestSnapshots, config);
      if (
        e.affectsConfiguration('quotadeck.pollingIntervalSeconds') ||
        e.affectsConfiguration('quotadeck.smartPolling') ||
        e.affectsConfiguration('quotadeck.budgets') ||
        e.affectsConfiguration('quotadeck.customProviders') ||
        e.affectsConfiguration('quotadeck.groqProbeModel') ||
        e.affectsConfiguration('quotadeck.groqAutoProbe')
      ) {
        this.unchangedStreak = 0;
        this.activeBurstRemaining = 0;
        this.providerSchedules.clear();
        this.currentPollDelayMs = config.pollingIntervalSeconds * 1000;
        void this.refreshAll(false, true);
      } else {
        void this.deps.historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES).then((history) => {
          this.deps.onViewsUpdate(this.latestSnapshots, history, config, this.latestPollStatus);
        });
      }
    }, 150);
  }

  async updateConfigAndRefreshViews(key: string, value: unknown): Promise<void> {
    await vscode.workspace
      .getConfiguration('quotadeck')
      .update(key, value, vscode.ConfigurationTarget.Global);
    const config = readMonitorConfig();
    this.deps.statusBar.update(this.latestSnapshots, config);
    if (key === 'pollingIntervalSeconds' || key === 'smartPolling') {
      this.unchangedStreak = 0;
      this.activeBurstRemaining = 0;
      const nowMs = Date.now();
      const smartEnabled = config.smartPolling !== false;
      const recomputed = computeSmartPollDelay({
        baseIntervalSeconds: config.pollingIntervalSeconds,
        smartEnabled,
        activeBurstRemaining: 0,
        unchangedStreak: 0,
        nowMs,
        earliestResetMs: findEarliestResetMs(this.latestSnapshots, nowMs),
        urgencyReason: smartEnabled
          ? detectUrgentQuotaOrPace(this.latestSnapshots, {
              lowThresholdPct: config.lowThresholdPct,
              lowBalanceUsd: config.lowBalanceUsd,
              nowMs,
            })
          : null,
      });
      this.currentPollDelayMs = recomputed.delayMs;
      this.latestPollStatus = recomputed.status;
      this.scheduleNextPoll();
    }
    const history = await this.deps.historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
    this.deps.onViewsUpdate(this.latestSnapshots, history, config, this.latestPollStatus);
  }

  async refreshSingleProvider(providerId: string): Promise<string | void> {
    const config = readMonitorConfig();
    const prevSnapshots = this.latestSnapshots;
    let nextSnap: ProviderSnapshot | null = null;

    if (providerId.startsWith('custom:')) {
      const customId = providerId.slice('custom:'.length);
      const customCfg = (config.customProviders ?? []).find((c) => c.id === customId);
      if (!customCfg) {
        return;
      }
      nextSnap = await fetchCustomProviderSnapshot(customCfg, {
        secretStore: this.deps.secretStore,
      });
    } else {
      const provider = this.deps.providers.find((p) => p.id === providerId);
      if (!provider) {
        return;
      }
      this.skippedLocalProviderIds.delete(providerId);
      nextSnap = await provider.fetchSnapshot(config, { isManual: true });
      if (LOCAL_PROVIDER_IDS.has(providerId) && nextSnap.status === 'not_connected') {
        this.skippedLocalProviderIds.add(providerId);
      }
    }

    if (!nextSnap) {
      return;
    }

    const nowMs = Date.now();
    const prevSnap = prevSnapshots.find((s) => s.id === nextSnap!.id);
    this.latestSnapshots = prevSnapshots.some((s) => s.id === nextSnap!.id)
      ? prevSnapshots.map((s) => (s.id === nextSnap!.id ? nextSnap! : s))
      : [...prevSnapshots, nextSnap];

    this.providerSchedules.set(
      nextSnap.id,
      evaluateProviderNextSchedule({
        prevSnapshot: prevSnap,
        nextSnapshot: nextSnap,
        prevSchedule: this.providerSchedules.get(nextSnap.id),
        baseIntervalSeconds: config.pollingIntervalSeconds,
        smartEnabled: config.smartPolling !== false,
        lowThresholdPct: config.lowThresholdPct,
        lowBalanceUsd: config.lowBalanceUsd,
        nowMs,
      })
    );

    this.emitResetReadySignals(prevSnapshots, this.latestSnapshots, config);
    await this.deps.snapshotCache
      .writeSnapshots(this.latestSnapshots, this.windowId, nowMs)
      .catch(() => undefined);
    this.deps.statusBar.update(this.latestSnapshots, config);
    let history = await this.deps.historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
    if (
      shouldRecordHistoryPoint(history[history.length - 1], this.latestSnapshots, {
        nowMs,
        isManual: true,
      })
    ) {
      await this.deps.historyStore.appendSnapshot(this.latestSnapshots);
      history = await this.deps.historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
    }
    this.deps.onViewsUpdate(this.latestSnapshots, history, config, this.latestPollStatus);
    vscode.window.setStatusBarMessage(`QuotaDeck: Refreshed ${nextSnap.name}`, 3000);
    return `Refreshed ${nextSnap.name}`;
  }

  async refreshAll(recordHistory: boolean, isManual = false): Promise<void> {
    if (recordHistory) {
      this.pendingRecordHistory = true;
    }
    if (this.activeRefreshPromise) {
      if (isManual) {
        this.skippedLocalProviderIds.clear();
        await this.activeRefreshPromise;
        if (!this.disposed) {
          return this.refreshAll(recordHistory, true);
        }
      }
      return this.activeRefreshPromise;
    }

    this.activeRefreshPromise = (async () => {
      this.deps.statusBar.setLoading(true);
      let leaseAcquired = false;
      try {
        const shouldRecord = this.pendingRecordHistory;
        this.pendingRecordHistory = false;

        const config = readMonitorConfig();
        const checkMs = Date.now();
        const smartEnabled = config.smartPolling !== false;

        if (!isManual) {
          const cached = await this.deps.snapshotCache.readCachedSnapshots();
          const freshWindowMs = Math.max(15_000, Math.round(this.currentPollDelayMs * 0.85));
          if (
            cached &&
            cached.windowId !== this.windowId &&
            this.deps.snapshotCache.isCacheFresh(cached, freshWindowMs, checkMs)
          ) {
            const prevSnaps = this.latestSnapshots;
            this.latestSnapshots = cached.snapshots;
            this.lastRefreshCompletedMs = cached.updatedAtMs;
            this.emitResetReadySignals(prevSnaps, this.latestSnapshots, config);
            this.deps.statusBar.update(this.latestSnapshots, config);
            const history = await this.deps.historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
            this.deps.onViewsUpdate(this.latestSnapshots, history, config, this.latestPollStatus);
            this.deps.output.appendLine('[POLL] Reused fresh cross-window snapshot cache.');
            return;
          }

          leaseAcquired = await this.deps.snapshotCache.tryAcquirePollLease(
            this.windowId,
            30_000,
            checkMs
          );
          if (!leaseAcquired) {
            this.deps.output.appendLine('[POLL] Another window holds active poll lease; deferring.');
            return;
          }
        }

        if (isManual) {
          this.skippedLocalProviderIds.clear();
          this.providerSchedules.clear();
        }
        const fetchedIds = new Set<string>();
        const builtInPromise = Promise.all(
          this.deps.providers.map(async (p) => {
            if (!isManual) {
              const prev = this.latestSnapshots.find((s) => s.id === p.id);
              if (p.id === 'groq' && config.groqAutoProbe !== true && prev) {
                return prev;
              }
              if (LOCAL_PROVIDER_IDS.has(p.id) && this.skippedLocalProviderIds.has(p.id) && prev) {
                return prev;
              }
              if (
                smartEnabled &&
                prev &&
                !shouldFetchProviderOnAutoPoll(this.providerSchedules.get(p.id), checkMs)
              ) {
                return prev;
              }
            }
            fetchedIds.add(p.id);
            const snap = await p.fetchSnapshot(config, { isManual });
            if (LOCAL_PROVIDER_IDS.has(p.id)) {
              if (snap.status === 'not_connected') {
                this.skippedLocalProviderIds.add(p.id);
              } else {
                this.skippedLocalProviderIds.delete(p.id);
              }
            }
            return snap;
          })
        );
        const customConfigs = config.customProviders ?? [];
        const customPromise = Promise.all(
          customConfigs.map((cfg) => {
            const customId = `custom:${cfg.id}`;
            if (!isManual && smartEnabled) {
              const prev = this.latestSnapshots.find((s) => s.id === customId);
              if (
                prev &&
                !shouldFetchProviderOnAutoPoll(this.providerSchedules.get(customId), checkMs)
              ) {
                return Promise.resolve(prev);
              }
            }
            fetchedIds.add(customId);
            return fetchCustomProviderSnapshot(cfg, { secretStore: this.deps.secretStore });
          })
        );

        const prevSnapshots = this.latestSnapshots;
        const [builtInSnaps, customSnaps] = await Promise.all([builtInPromise, customPromise]);
        this.latestSnapshots = [...builtInSnaps, ...customSnaps];

        const nowMs = Date.now();
        this.lastRefreshCompletedMs = nowMs;

        for (const snap of this.latestSnapshots) {
          if (!fetchedIds.has(snap.id) && this.providerSchedules.has(snap.id)) {
            continue;
          }
          const prevSnap = prevSnapshots.find((s) => s.id === snap.id);
          this.providerSchedules.set(
            snap.id,
            evaluateProviderNextSchedule({
              prevSnapshot: prevSnap,
              nextSnapshot: snap,
              prevSchedule: this.providerSchedules.get(snap.id),
              baseIntervalSeconds: config.pollingIntervalSeconds,
              smartEnabled,
              lowThresholdPct: config.lowThresholdPct,
              lowBalanceUsd: config.lowBalanceUsd,
              nowMs,
            })
          );
        }

        const sig = computeQuotaSignature(this.latestSnapshots);
        const dropped = smartEnabled && hasQuotaOrBalanceDrop(prevSnapshots, this.latestSnapshots);

        if (dropped) {
          this.activeBurstRemaining = ACTIVE_COOLDOWN_POLLS;
          this.unchangedStreak = 0;
          this.deps.output.appendLine(
            '[POLL] Usage drop detected — switching to active 1m polling.'
          );
        } else if (isManual || this.lastQuotaSignature === '' || sig !== this.lastQuotaSignature) {
          if (this.unchangedStreak > 0 && sig !== this.lastQuotaSignature) {
            this.deps.output.appendLine(
              '[POLL] Quota changed — resetting polling interval to baseline.'
            );
          }
          this.unchangedStreak = 0;
        } else if (this.activeBurstRemaining > 0) {
          this.activeBurstRemaining -= 1;
          this.unchangedStreak = 0;
          if (this.activeBurstRemaining === 0) {
            this.deps.output.appendLine(
              '[POLL] Active cooldown complete — returning to baseline interval.'
            );
          }
        } else {
          this.unchangedStreak += 1;
        }
        this.lastQuotaSignature = sig;

        const earliestResetMs = findEarliestResetMs(this.latestSnapshots, nowMs);
        const urgencyReason = smartEnabled
          ? detectUrgentQuotaOrPace(this.latestSnapshots, {
              lowThresholdPct: config.lowThresholdPct,
              lowBalanceUsd: config.lowBalanceUsd,
              nowMs,
            })
          : null;
        const computed = computeSmartPollDelay({
          baseIntervalSeconds: config.pollingIntervalSeconds,
          smartEnabled,
          activeBurstRemaining: this.activeBurstRemaining,
          unchangedStreak: this.unchangedStreak,
          nowMs,
          earliestResetMs,
          urgencyReason,
        });
        const nextDelayMs = computed.delayMs;
        this.latestPollStatus = computed.status;
        if (nextDelayMs !== this.currentPollDelayMs) {
          this.deps.output.appendLine(
            `[POLL] Mode=${this.latestPollStatus.mode}${this.latestPollStatus.urgencyReason ? ` (${this.latestPollStatus.urgencyReason})` : ''}; next refresh in ${Math.round(nextDelayMs / 1000)}s.`
          );
        }
        this.currentPollDelayMs = nextDelayMs;

        this.emitResetReadySignals(prevSnapshots, this.latestSnapshots, config);
        await this.deps.snapshotCache
          .writeSnapshots(this.latestSnapshots, this.windowId, nowMs)
          .catch(() => undefined);

        this.deps.statusBar.update(this.latestSnapshots, config);
        let history = await this.deps.historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
        if (
          shouldRecord &&
          shouldRecordHistoryPoint(history[history.length - 1], this.latestSnapshots, {
            nowMs,
            isManual,
          })
        ) {
          await this.deps.historyStore.appendSnapshot(this.latestSnapshots);
          history = await this.deps.historyStore.readRecent(DEFAULT_MAX_HISTORY_LINES);
        }
        this.deps.onViewsUpdate(this.latestSnapshots, history, config, this.latestPollStatus);
      } catch (err) {
        this.deps.output.appendLine(`[ERROR] Refresh failed: ${String(err)}`);
      } finally {
        if (leaseAcquired) {
          await this.deps.snapshotCache.releasePollLease(this.windowId);
        }
        this.deps.statusBar.setLoading(false);
        this.activeRefreshPromise = null;
        this.scheduleNextPoll();
      }
    })();

    return this.activeRefreshPromise;
  }

  private scheduleNextPoll(): void {
    if (this.disposed) {
      return;
    }
    if (this.pollingTimer) {
      clearTimeout(this.pollingTimer);
    }
    this.pollingTimer = setTimeout(() => {
      this.pollingTimer = undefined;
      if (this.disposed) {
        return;
      }
      if (vscode.window.state.focused) {
        void this.refreshAll(true, false);
      } else {
        this.scheduleNextPoll();
      }
    }, this.currentPollDelayMs);
  }

  private emitResetReadySignals(
    prevSnapshots: ProviderSnapshot[],
    nextSnapshots: ProviderSnapshot[],
    config: MonitorConfig
  ): void {
    const recovered = detectResetReadyProviders(prevSnapshots, nextSnapshots);
    if (recovered.length === 0) {
      return;
    }
    const label = recovered.map((r) => `${r.providerName} (${r.remainingPct}%)`).join(', ');
    this.deps.output.appendLine(`[RESET] Quota recovered: ${label}`);
    vscode.window.setStatusBarMessage(`$(check) QuotaDeck: ${label} reset & ready`, 6000);
    if (
      config.notifyOnReset === true &&
      typeof vscode.window.showInformationMessage === 'function'
    ) {
      void vscode.window.showInformationMessage(`QuotaDeck: ${label} reset and ready.`);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.pollingTimer) {
      clearTimeout(this.pollingTimer);
      this.pollingTimer = undefined;
    }
    if (this.configDebounceTimer) {
      clearTimeout(this.configDebounceTimer);
      this.configDebounceTimer = undefined;
    }
  }
}
