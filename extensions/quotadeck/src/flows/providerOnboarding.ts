import * as vscode from 'vscode';
import { readMonitorConfig } from '../config';
import { COPILOT_DISCONNECTED_KEY, COPILOT_SECRET_KEY } from '../providers/copilotProvider';
import { fetchCustomProviderSnapshot } from '../providers/customProviderRunner';
import { PRESET_CATALOG } from '../providers/presetCatalog';
import { SecretStore, providerSecretKey } from '../secrets';
import { HistoryStore } from '../storage/historyStore';
import { BudgetConfig, ProviderSnapshot, QuotaProvider, formatCurrency } from '../types';
import { DashboardPanel } from '../ui/dashboardPanel';
import { StatusBarController } from '../ui/statusBar';

export const LOCAL_PROVIDER_IDS = new Set(['agy', 'claude', 'codex', 'gemini-cli']);

export const LOCAL_PROVIDER_META: Record<string, { label: string; description: string }> = {
  agy: { label: 'Antigravity', description: 'Local CLI · Re-check agy /usage' },
  claude: { label: 'Claude Code', description: 'Local OAuth · Re-check Keychain / .credentials.json' },
  codex: { label: 'Codex', description: 'Local OAuth · Re-check ~/.codex/auth.json' },
  'gemini-cli': { label: 'Gemini CLI', description: 'Local OAuth · Re-check ~/.gemini/oauth_creds.json' },
};

export const KEY_PROVIDER_LABELS: Record<string, { label: string; prompt: string }> = {
  copilot: { label: 'GitHub Copilot', prompt: 'Enter your GitHub Personal Access Token (PAT)' },
  openrouter: { label: 'OpenRouter', prompt: 'Enter your OpenRouter API key' },
  deepseek: { label: 'DeepSeek', prompt: 'Enter your DeepSeek API key' },
  cline: { label: 'Cline', prompt: 'Enter your Cline API / session token' },
  moonshot: { label: 'Moonshot / Kimi', prompt: 'Enter your Moonshot / Kimi API key' },
  siliconflow: { label: 'SiliconFlow', prompt: 'Enter your SiliconFlow API key' },
  groq: {
    label: 'Groq',
    prompt: 'Enter your Groq API key (gsk_...) — uses manual 1-token probe to read rate-limit headers',
  },
};

export interface OnboardingDependencies {
  providers: QuotaProvider[];
  secretStore: SecretStore;
  historyStore: HistoryStore;
  statusBar: StatusBarController;
  dashboard: DashboardPanel;
  output: vscode.OutputChannel;
  skippedLocalProviderIds: Set<string>;
  getLatestSnapshots: () => ProviderSnapshot[];
  setLatestSnapshots: (snapshots: ProviderSnapshot[]) => void;
  refreshAll: (recordHistory: boolean, isManual?: boolean) => Promise<void>;
}

export function createProviderOnboardingFlows(deps: OnboardingDependencies) {
  const {
    providers,
    secretStore,
    historyStore,
    statusBar,
    dashboard,
    output,
    skippedLocalProviderIds,
    getLatestSnapshots,
    setLatestSnapshots,
    refreshAll,
  } = deps;

  const addCustomProviderWizard = async (): Promise<void> => {
    const name = (await vscode.window.showInputBox({
      prompt: 'Custom Agent / Provider Name',
      placeHolder: 'e.g. My LLM Gateway',
      ignoreFocusOut: true,
    }))?.trim();
    if (!name) {
      return;
    }

    const baseId = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'custom';
    const existing = readMonitorConfig().customProviders ?? [];
    let id = baseId;
    let n = 2;
    while (existing.some((c) => c.id === id)) {
      id = `${baseId.slice(0, 20)}-${n++}`;
    }

    const kindPick = await vscode.window.showQuickPick(
      [
        { label: 'HTTP JSON Endpoint', description: 'https:// or http://localhost', providerKind: 'http' as const },
        { label: 'Local CLI Command', description: 'Run a CLI tool that outputs JSON', providerKind: 'cli' as const },
      ],
      { placeHolder: 'Select provider type' }
    );
    if (!kindPick) {
      return;
    }

    let url: string | undefined;
    let command: string | undefined;
    if (kindPick.providerKind === 'http') {
      url = (await vscode.window.showInputBox({
        prompt: 'Usage API Endpoint URL (https:// or localhost)',
        placeHolder: 'https://api.example.com/v1/usage',
        ignoreFocusOut: true,
      }))?.trim();
      if (!url) {
        return;
      }
    } else {
      command = (await vscode.window.showInputBox({
        prompt: 'CLI Command to execute',
        placeHolder: 'my-agent-cli',
        ignoreFocusOut: true,
      }))?.trim();
      if (!command) {
        return;
      }
    }

    const valTypePick = await vscode.window.showQuickPick(
      [
        { label: 'Remaining Percentage (0–100)', valueType: 'percentage' as const },
        { label: 'Used Percentage (0–100)', valueType: 'used_percentage' as const },
        { label: 'USD Balance ($)', valueType: 'balance_usd' as const },
      ],
      { placeHolder: 'How is the quota value represented in JSON?' }
    );
    if (!valTypePick) {
      return;
    }

    const valuePath = (await vscode.window.showInputBox({
      prompt: 'JSON dot-path to the quota/balance value',
      placeHolder: 'e.g. data.remaining_pct or balance',
      ignoreFocusOut: true,
    }))?.trim();
    if (!valuePath) {
      return;
    }

    const apiKey = (await vscode.window.showInputBox({
      prompt: 'Optional API Key / Bearer Token (leave empty if not needed)',
      password: true,
      ignoreFocusOut: true,
      placeHolder: 'Optional Bearer token (stored securely in SecretStorage)',
    }))?.trim();

    const secretKey = apiKey ? `quotadeck.secret.${id}` : undefined;
    if (apiKey && secretKey) {
      await secretStore.set(secretKey, apiKey);
    }

    const shortCode = name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || 'CU';
    const nextList = [
      ...existing,
      {
        id,
        name,
        shortCode,
        kind: kindPick.providerKind,
        url,
        command,
        secretKey,
        valueType: valTypePick.valueType,
        valuePath,
      },
    ];

    await vscode.workspace
      .getConfiguration('quotadeck')
      .update('customProviders', nextList, vscode.ConfigurationTarget.Global);
    output.appendLine(`[CUSTOM] Added custom provider "${name}" (${id}).`);
    vscode.window.setStatusBarMessage(`QuotaDeck: Added ${name}`, 3500);
    await refreshAll(false, true);
  };

  const addPresetProviderWizard = async (): Promise<void> => {
    const picked = await vscode.window.showQuickPick(
      PRESET_CATALOG.map((p) => ({
        label: p.label,
        description: p.description,
        preset: p,
      })),
      { placeHolder: 'Select a 1-Click API / Gateway Preset' }
    );
    if (!picked) {
      return;
    }

    const preset = picked.preset;
    let baseUrl = preset.defaultBaseUrl;
    if (preset.needsBaseUrl) {
      const enteredUrl = (await vscode.window.showInputBox({
        prompt: `${preset.label} Base URL`,
        value: preset.defaultBaseUrl ?? '',
        placeHolder: preset.defaultBaseUrl ?? 'https://your-gateway.example.com',
        ignoreFocusOut: true,
      }))?.trim();
      if (!enteredUrl) {
        return;
      }
      baseUrl = enteredUrl;
    }

    let budgetCapUsd: number | undefined;
    if (preset.supportsBudgetCap) {
      const capStr = (await vscode.window.showInputBox({
        prompt: 'Optional monthly budget cap in USD (leave empty to show USD amount only)',
        placeHolder: 'e.g. 50',
        ignoreFocusOut: true,
      }))?.trim();
      if (capStr) {
        const parsed = Number(capStr);
        if (Number.isFinite(parsed) && parsed > 0) {
          budgetCapUsd = parsed;
        }
      }
    }

    const apiKey = (await vscode.window.showInputBox({
      prompt: preset.secretPrompt,
      password: true,
      ignoreFocusOut: true,
      placeHolder: preset.secretPlaceholder,
    }))?.trim();
    if (!apiKey) {
      return;
    }

    const cfg = preset.buildConfig({ baseUrl, budgetCapUsd });
    const existing = readMonitorConfig().customProviders ?? [];
    let uniqueId = cfg.id;
    let suffix = 2;
    while (existing.some((c) => c.id === uniqueId)) {
      uniqueId = `${cfg.id.slice(0, 20)}-${suffix++}`;
    }
    const secretKey = `quotadeck.secret.${uniqueId}`;
    await secretStore.set(secretKey, apiKey);

    const nextList = [
      ...existing,
      {
        ...cfg,
        id: uniqueId,
        secretKey,
      },
    ];
    await vscode.workspace
      .getConfiguration('quotadeck')
      .update('customProviders', nextList, vscode.ConfigurationTarget.Global);
    output.appendLine(`[PRESET] Added preset provider "${cfg.name}" (${uniqueId}).`);
    vscode.window.setStatusBarMessage(`QuotaDeck: Added ${cfg.name}`, 3500);
    await refreshAll(false, true);
  };

  const connectCopilotFlow = async (): Promise<string | void> => {
    const hasAuthApi = typeof vscode.authentication?.getSession === 'function';
    let usePat = !hasAuthApi;

    if (hasAuthApi) {
      const methodPick = await vscode.window.showQuickPick(
        [
          {
            label: 'Use VS Code GitHub Sign-In',
            description: 'Silent/OAuth via built-in GitHub authentication',
            mode: 'oauth' as const,
          },
          {
            label: 'Enter GitHub Personal Access Token (PAT)',
            description: 'Works in VS Code, Cursor, Windsurf, and Antigravity',
            mode: 'pat' as const,
          },
        ],
        { placeHolder: 'Choose how to connect GitHub Copilot' }
      );
      if (!methodPick) {
        return;
      }
      if (methodPick.mode === 'oauth') {
        const session = await vscode.authentication.getSession('github', ['read:user'], { createIfNone: true });
        if (!session?.accessToken) {
          return 'GitHub sign-in cancelled';
        }
        await secretStore.delete(COPILOT_DISCONNECTED_KEY);
        await secretStore.delete(COPILOT_SECRET_KEY);
        output.appendLine('[AUTH] Connected GitHub Copilot via VS Code GitHub session.');
        vscode.window.setStatusBarMessage('QuotaDeck: Connected GitHub Copilot', 3500);
        await refreshAll(false, true);
        return 'Connected GitHub Copilot';
      }
      usePat = true;
    }

    if (usePat) {
      const pat = (await vscode.window.showInputBox({
        prompt: KEY_PROVIDER_LABELS.copilot.prompt,
        password: true,
        ignoreFocusOut: true,
        placeHolder: 'github_pat_... or ghp_...',
      }))?.trim();
      if (!pat) {
        return;
      }
      await secretStore.delete(COPILOT_DISCONNECTED_KEY);
      await secretStore.set(COPILOT_SECRET_KEY, pat);
      output.appendLine('[AUTH] Stored GitHub Copilot PAT in SecretStorage.');
      vscode.window.setStatusBarMessage('QuotaDeck: Connected GitHub Copilot', 3500);
      await refreshAll(false, true);
      return 'Connected GitHub Copilot';
    }
  };

  const removeCustomProviderFlow = async (providerId: string): Promise<void> => {
    const customId = providerId.startsWith('custom:') ? providerId.slice('custom:'.length) : providerId;
    const existing = readMonitorConfig().customProviders ?? [];
    const target = existing.find((c) => c.id === customId);
    if (!target) {
      return;
    }
    if (target.secretKey) {
      await secretStore.delete(target.secretKey);
    }
    const nextList = existing.filter((c) => c.id !== customId);
    await vscode.workspace
      .getConfiguration('quotadeck')
      .update('customProviders', nextList, vscode.ConfigurationTarget.Global);
    output.appendLine(`[CUSTOM] Removed custom provider "${target.name}" (${customId}).`);
    vscode.window.setStatusBarMessage(`QuotaDeck: Removed ${target.name}`, 3500);
    await refreshAll(false, true);
  };

  const recheckLocalProvider = async (providerId: string): Promise<string> => {
    const provider = providers.find((p) => p.id === providerId);
    const meta = LOCAL_PROVIDER_META[providerId];
    if (!provider || !meta) {
      return '';
    }
    skippedLocalProviderIds.delete(providerId);
    const config = readMonitorConfig();
    const snap = await provider.fetchSnapshot(config, { isManual: true });
    if (snap.status === 'not_connected') {
      skippedLocalProviderIds.add(providerId);
    }
    const current = getLatestSnapshots();
    const nextSnapshots = current.some((s) => s.id === providerId)
      ? current.map((s) => (s.id === providerId ? snap : s))
      : [...current, snap];
    setLatestSnapshots(nextSnapshots);
    statusBar.update(nextSnapshots, config);
    const history = await historyStore.readRecent(100);
    dashboard.update(nextSnapshots, history, config);

    if (snap.status === 'live') {
      vscode.window.setStatusBarMessage(`QuotaDeck: Connected ${meta.label}`, 3500);
      output.appendLine(`[LOCAL] Connected ${meta.label} on manual check.`);
      return `Connected ${meta.label}`;
    }
    const reason = snap.note ?? 'not installed or not signed in';
    vscode.window.setStatusBarMessage(`QuotaDeck: ${meta.label} not found (${reason})`, 5000);
    output.appendLine(`[LOCAL] ${meta.label} check failed: ${reason}`);
    return `${meta.label} not found — ${reason}`;
  };

  const connectProviderFlow = async (targetId?: string): Promise<string | void> => {
    if (targetId === 'copilot') {
      return connectCopilotFlow();
    }
    if (targetId && LOCAL_PROVIDER_IDS.has(targetId)) {
      return recheckLocalProvider(targetId);
    }

    const config = readMonitorConfig();
    const customEntries = (config.customProviders ?? [])
      .filter((c) => Boolean(c.secretKey))
      .map((c) => ({
        id: `custom:${c.id}`,
        label: c.name,
        description: 'Custom Provider Secret',
        secretKey: c.secretKey!,
        prompt: `Enter secret for ${c.name} (${c.secretKey})`,
      }));

    const latest = getLatestSnapshots();
    const localEntries = Array.from(LOCAL_PROVIDER_IDS).map((id) => {
      const meta = LOCAL_PROVIDER_META[id];
      const existing = latest.find((s) => s.id === id);
      const statusTag = existing?.status === 'live' ? 'Connected · Re-check' : meta.description;
      return { id, label: meta.label, description: statusTag };
    });

    const options = [
      { id: 'openrouter', label: 'OpenRouter', description: 'Official API · Credit limit & balance', secretKey: providerSecretKey('openrouter'), prompt: KEY_PROVIDER_LABELS.openrouter.prompt },
      { id: 'deepseek', label: 'DeepSeek', description: 'Official API · Account balance', secretKey: providerSecretKey('deepseek'), prompt: KEY_PROVIDER_LABELS.deepseek.prompt },
      { id: 'cline', label: 'Cline / ClinePass', description: 'Official API · 5h/Weekly limits & balance', secretKey: providerSecretKey('cline'), prompt: KEY_PROVIDER_LABELS.cline.prompt },
      { id: 'moonshot', label: 'Moonshot / Kimi', description: 'Official API · Available balance (.ai / .cn)', secretKey: providerSecretKey('moonshot'), prompt: KEY_PROVIDER_LABELS.moonshot.prompt },
      { id: 'siliconflow', label: 'SiliconFlow', description: 'Official API · Account balance', secretKey: providerSecretKey('siliconflow'), prompt: KEY_PROVIDER_LABELS.siliconflow.prompt },
      { id: 'groq', label: 'Groq', description: 'Official API · Requests & Tokens rate limits (headers)', secretKey: providerSecretKey('groq'), prompt: KEY_PROVIDER_LABELS.groq.prompt },
      ...customEntries,
    ];

    let chosen = targetId ? options.find((o) => o.id === targetId) : undefined;
    if (!chosen) {
      const picked = await vscode.window.showQuickPick(
        [
          { label: 'GitHub Copilot', description: 'VS Code GitHub Sign-In or PAT', actionType: 'copilot' as const, option: undefined, localId: undefined as string | undefined },
          ...options.map((o) => ({ label: o.label, description: o.description, actionType: 'key' as const, option: o, localId: undefined as string | undefined })),
          ...localEntries.map((l) => ({ label: l.label, description: l.description, actionType: 'local' as const, option: undefined, localId: l.id })),
          { label: '$(sparkle) Preset API / Gateway', description: '1-Click setup: LiteLLM, OpenAI Usage, Anthropic Admin, Together, Mistral, Fireworks, Cerebras', actionType: 'preset' as const, option: undefined, localId: undefined as string | undefined },
          { label: '$(plus) Custom HTTP / CLI Endpoint', description: 'Add your own API endpoint or CLI tool', actionType: 'custom' as const, option: undefined, localId: undefined as string | undefined },
        ],
        { placeHolder: 'Add Agent / Connect Provider' }
      );
      if (!picked) {
        return;
      }
      if (picked.actionType === 'copilot') {
        return connectCopilotFlow();
      }
      if (picked.actionType === 'preset') {
        await addPresetProviderWizard();
        return;
      }
      if (picked.actionType === 'custom') {
        await addCustomProviderWizard();
        return;
      }
      if (picked.actionType === 'local' && picked.localId) {
        return recheckLocalProvider(picked.localId);
      }
      chosen = picked.option;
    }
    if (!chosen) {
      return;
    }

    const token = await vscode.window.showInputBox({
      prompt: chosen.prompt,
      password: true,
      ignoreFocusOut: true,
      placeHolder: 'Paste API key or token',
    });
    if (!token || !token.trim()) {
      return;
    }

    await secretStore.set(chosen.secretKey, token.trim());
    output.appendLine(`[AUTH] Stored credentials for ${chosen.id} in SecretStorage.`);
    vscode.window.setStatusBarMessage(`QuotaDeck: Connected ${chosen.label}`, 3500);
    await refreshAll(false, true);
  };

  const disconnectProviderFlow = async (targetId?: string): Promise<void> => {
    const config = readMonitorConfig();
    const customEntries = (config.customProviders ?? [])
      .filter((c) => Boolean(c.secretKey))
      .map((c) => ({ id: `custom:${c.id}`, label: c.name, secretKey: c.secretKey! }));

    const options = [
      ...Object.entries(KEY_PROVIDER_LABELS).map(([id, meta]) => ({
        id,
        label: meta.label,
        secretKey: providerSecretKey(id),
      })),
      ...customEntries,
    ];

    let chosen = targetId ? options.find((o) => o.id === targetId) : undefined;
    if (!chosen) {
      const picked = await vscode.window.showQuickPick(
        options.map((o) => ({ label: o.label, description: o.id, option: o })),
        { placeHolder: 'Select provider to disconnect' }
      );
      chosen = picked?.option;
    }
    if (!chosen) {
      return;
    }

    await secretStore.delete(chosen.secretKey);
    if (chosen.id === 'copilot') {
      await secretStore.set(COPILOT_DISCONNECTED_KEY, '1');
    }
    output.appendLine(`[AUTH] Removed credentials for ${chosen.id} from SecretStorage.`);
    vscode.window.setStatusBarMessage(`QuotaDeck: Disconnected ${chosen.label}`, 3500);
    await refreshAll(false, true);
  };

  const BUDGET_PROVIDER_IDS = new Set<keyof BudgetConfig>([
    'openrouter',
    'deepseek',
    'cline',
    'moonshot',
    'siliconflow',
  ]);

  const setBudgetCapFlow = async (providerId: string): Promise<string | void> => {
    const config = readMonitorConfig();
    if (providerId.startsWith('custom:')) {
      const customId = providerId.slice('custom:'.length);
      const list = config.customProviders ?? [];
      const target = list.find((c) => c.id === customId);
      if (!target) {
        return;
      }
      const raw = await vscode.window.showInputBox({
        prompt: `Budget cap (USD) for ${target.name} (leave empty or 0 to clear)`,
        value: typeof target.budgetCapUsd === 'number' ? String(target.budgetCapUsd) : '',
        placeHolder: 'e.g. 25',
        ignoreFocusOut: true,
      });
      if (raw === undefined) {
        return;
      }
      const trimmed = raw.trim();
      const parsed = trimmed === '' ? 0 : Number(trimmed);
      if (!Number.isFinite(parsed) || parsed < 0) {
        vscode.window.setStatusBarMessage('QuotaDeck: Invalid budget cap value', 3500);
        return 'Invalid budget cap';
      }
      const nextList = list.map((c) =>
        c.id === customId ? { ...c, budgetCapUsd: parsed > 0 ? parsed : undefined } : c
      );
      await vscode.workspace
        .getConfiguration('quotadeck')
        .update('customProviders', nextList, vscode.ConfigurationTarget.Global);
      const msg = parsed > 0 ? `Set ${target.name} budget cap to $${parsed.toFixed(2)}` : `Cleared ${target.name} budget cap`;
      vscode.window.setStatusBarMessage(`QuotaDeck: ${msg}`, 3500);
      await refreshAll(false, true);
      return msg;
    }

    if (!BUDGET_PROVIDER_IDS.has(providerId as keyof BudgetConfig)) {
      return;
    }
    const key = providerId as keyof BudgetConfig;
    const currentBudgets: BudgetConfig = { ...(config.budgets ?? {}) };
    const existing = currentBudgets[key];
    const label = KEY_PROVIDER_LABELS[providerId]?.label ?? providerId;
    const raw = await vscode.window.showInputBox({
      prompt: `Budget cap (USD) for ${label} (leave empty or 0 to clear)`,
      value: typeof existing === 'number' ? String(existing) : '',
      placeHolder: 'e.g. 20',
      ignoreFocusOut: true,
    });
    if (raw === undefined) {
      return;
    }
    const trimmed = raw.trim();
    const parsed = trimmed === '' ? 0 : Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
      vscode.window.setStatusBarMessage('QuotaDeck: Invalid budget cap value', 3500);
      return 'Invalid budget cap';
    }
    if (parsed > 0) {
      currentBudgets[key] = parsed;
    } else {
      delete currentBudgets[key];
    }
    await vscode.workspace
      .getConfiguration('quotadeck')
      .update('budgets', currentBudgets, vscode.ConfigurationTarget.Global);
    const msg = parsed > 0 ? `Set ${label} budget cap to $${parsed.toFixed(2)}` : `Cleared ${label} budget cap`;
    vscode.window.setStatusBarMessage(`QuotaDeck: ${msg}`, 3500);
    await refreshAll(false, true);
    return msg;
  };

  const testCustomProviderFlow = async (providerId: string): Promise<string | void> => {
    const customId = providerId.startsWith('custom:') ? providerId.slice('custom:'.length) : providerId;
    const target = (readMonitorConfig().customProviders ?? []).find((c) => c.id === customId);
    if (!target) {
      return;
    }
    const snap = await fetchCustomProviderSnapshot(target, { secretStore });
    if (snap.status === 'live' && snap.pools.length > 0) {
      const p = snap.pools[0];
      const val =
        typeof p.remainingPct === 'number'
          ? `${p.remainingPct}% left`
          : typeof p.balanceAmount === 'number'
            ? formatCurrency(p.balanceAmount, p.balanceCurrency)
            : 'OK';
      const msg = `${target.name} test passed (${val})`;
      output.appendLine(`[CUSTOM-TEST] ${msg}`);
      vscode.window.setStatusBarMessage(`QuotaDeck: ${msg}`, 4500);
      return msg;
    }
    const reason = snap.note || snap.status;
    const msg = `${target.name} test failed: ${reason}`;
    output.appendLine(`[CUSTOM-TEST] ${msg}`);
    vscode.window.setStatusBarMessage(`QuotaDeck: ${msg}`, 5000);
    return msg;
  };

  const editCustomProviderFlow = async (providerId: string): Promise<string | void> => {
    const customId = providerId.startsWith('custom:') ? providerId.slice('custom:'.length) : providerId;
    const list = readMonitorConfig().customProviders ?? [];
    const target = list.find((c) => c.id === customId);
    if (!target) {
      return;
    }

    const fieldPick = await vscode.window.showQuickPick(
      [
        { label: '$(beaker) Test Endpoint Now', description: 'Run live fetch and inspect parsed result', field: 'test' as const },
        { label: 'Name', description: target.name, field: 'name' as const },
        {
          label: target.kind === 'http' ? 'Endpoint URL' : 'CLI Command',
          description: target.kind === 'http' ? (target.url || '') : (target.command || ''),
          field: 'endpoint' as const,
        },
        {
          label: target.valueSource === 'header' ? 'Response Header Name' : 'JSON Value Path',
          description: target.valueSource === 'header' ? (target.headerName || '') : target.valuePath,
          field: 'valuePath' as const,
        },
        {
          label: 'Budget Cap (USD)',
          description: typeof target.budgetCapUsd === 'number' ? `$${target.budgetCapUsd}` : 'Not set',
          field: 'budget' as const,
        },
        {
          label: 'Update Secret / API Key',
          description: target.secretKey ? 'Stored in SecretStorage' : 'Add secret key',
          field: 'secret' as const,
        },
      ],
      { placeHolder: `Edit Custom Provider: ${target.name}` }
    );
    if (!fieldPick) {
      return;
    }

    if (fieldPick.field === 'test') {
      return testCustomProviderFlow(providerId);
    }
    if (fieldPick.field === 'budget') {
      return setBudgetCapFlow(providerId);
    }

    const updated = { ...target };
    if (fieldPick.field === 'name') {
      const val = (await vscode.window.showInputBox({
        prompt: 'Custom Provider Name',
        value: target.name,
        ignoreFocusOut: true,
      }))?.trim();
      if (!val) {
        return;
      }
      updated.name = val;
    } else if (fieldPick.field === 'endpoint') {
      const val = (await vscode.window.showInputBox({
        prompt: target.kind === 'http' ? 'Endpoint URL (https:// or localhost)' : 'CLI Command',
        value: target.kind === 'http' ? (target.url || '') : (target.command || ''),
        ignoreFocusOut: true,
      }))?.trim();
      if (!val) {
        return;
      }
      if (target.kind === 'http') {
        updated.url = val;
      } else {
        updated.command = val;
      }
    } else if (fieldPick.field === 'valuePath') {
      const val = (await vscode.window.showInputBox({
        prompt: target.valueSource === 'header' ? 'HTTP Header Name' : 'JSON Dot-Path (e.g. data.remaining_pct)',
        value: target.valueSource === 'header' ? (target.headerName || '') : target.valuePath,
        ignoreFocusOut: true,
      }))?.trim();
      if (!val) {
        return;
      }
      if (target.valueSource === 'header') {
        updated.headerName = val.toLowerCase();
        updated.valuePath = val.toLowerCase();
      } else {
        updated.valuePath = val;
      }
    } else if (fieldPick.field === 'secret') {
      const secretVal = (await vscode.window.showInputBox({
        prompt: `Enter new secret/API key for ${target.name}`,
        password: true,
        ignoreFocusOut: true,
      }))?.trim();
      if (!secretVal) {
        return;
      }
      const secretKey = target.secretKey || `quotadeck.secret.${customId}`;
      await secretStore.set(secretKey, secretVal);
      updated.secretKey = secretKey;
      output.appendLine(`[CUSTOM] Updated secret for "${target.name}".`);
    }

    const nextList = list.map((c) => (c.id === customId ? updated : c));
    await vscode.workspace
      .getConfiguration('quotadeck')
      .update('customProviders', nextList, vscode.ConfigurationTarget.Global);
    const msg = `Updated ${updated.name}`;
    vscode.window.setStatusBarMessage(`QuotaDeck: ${msg}`, 3500);
    await refreshAll(false, true);
    return msg;
  };

  return {
    removeCustomProviderFlow,
    connectProviderFlow,
    disconnectProviderFlow,
    setBudgetCapFlow,
    editCustomProviderFlow,
    testCustomProviderFlow,
  };
}
