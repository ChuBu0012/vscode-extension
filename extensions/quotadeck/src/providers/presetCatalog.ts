import { CustomProviderConfig } from '../types';

export interface PresetTemplate {
  id: string;
  label: string;
  description: string;
  shortCode: string;
  defaultBaseUrl?: string;
  needsBaseUrl?: boolean;
  secretPrompt: string;
  secretPlaceholder: string;
  supportsBudgetCap?: boolean;
  buildConfig: (opts: { baseUrl?: string; budgetCapUsd?: number }) => CustomProviderConfig;
}

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  const trimmed = (raw || fallback).trim().replace(/\/+$/, '');
  return trimmed;
}

export const PRESET_CATALOG: PresetTemplate[] = [
  {
    id: 'litellm',
    label: 'LiteLLM Proxy',
    description: 'Virtual key spend & budget via /key/info',
    shortCode: 'LT',
    defaultBaseUrl: 'http://localhost:4000',
    needsBaseUrl: true,
    secretPrompt: 'Enter LiteLLM Virtual Key',
    secretPlaceholder: 'sk-...',
    supportsBudgetCap: true,
    buildConfig: ({ baseUrl, budgetCapUsd }) => ({
      id: 'litellm',
      name: 'LiteLLM Proxy',
      shortCode: 'LT',
      kind: 'http',
      url: `${normalizeBaseUrl(baseUrl, 'http://localhost:4000')}/key/info`,
      method: 'GET',
      secretKey: 'quotadeck.secret.litellm',
      valueType: 'balance_usd',
      valuePath: 'info.spend',
      budgetCapUsd,
    }),
  },
  {
    id: 'openai-usage',
    label: 'OpenAI Platform Costs',
    description: 'Monthly organization spend via /v1/organization/costs',
    shortCode: 'OA',
    secretPrompt: 'Enter OpenAI Organization Admin Key',
    secretPlaceholder: 'sk-admin-...',
    supportsBudgetCap: true,
    buildConfig: ({ budgetCapUsd }) => ({
      id: 'openai-usage',
      name: 'OpenAI Platform',
      shortCode: 'OA',
      kind: 'http',
      url: 'https://api.openai.com/v1/organization/costs?start_time={{MONTH_START_UNIX}}&limit=1',
      method: 'GET',
      secretKey: 'quotadeck.secret.openai-usage',
      valueType: 'balance_usd',
      valuePath: 'data.0.results.0.amount.value',
      budgetCapUsd,
    }),
  },
  {
    id: 'anthropic-admin',
    label: 'Anthropic Admin Usage',
    description: 'Monthly organization cost report via Admin API',
    shortCode: 'AA',
    secretPrompt: 'Enter Anthropic Admin API Key',
    secretPlaceholder: 'sk-ant-admin-...',
    supportsBudgetCap: true,
    buildConfig: ({ budgetCapUsd }) => ({
      id: 'anthropic-admin',
      name: 'Anthropic Admin',
      shortCode: 'AA',
      kind: 'http',
      url: 'https://api.anthropic.com/v1/organizations/cost_report?starting_at={{MONTH_START_ISO}}T00:00:00Z&ending_at={{TOMORROW_ISO}}T00:00:00Z',
      method: 'GET',
      headers: {
        'x-api-key': '{{SECRET}}',
        'anthropic-version': '2023-06-01',
      },
      secretKey: 'quotadeck.secret.anthropic-admin',
      valueType: 'balance_usd',
      valuePath: 'data.0.results.0.amount',
      budgetCapUsd,
    }),
  },
  {
    id: 'groq-headers',
    label: 'Groq Rate Limit (Headers)',
    description: 'Remaining request quota from x-ratelimit-* response headers',
    shortCode: 'GQ',
    secretPrompt: 'Enter Groq API Key',
    secretPlaceholder: 'gsk_...',
    buildConfig: () => ({
      id: 'groq',
      name: 'Groq',
      shortCode: 'GQ',
      kind: 'http',
      url: 'https://api.groq.com/openai/v1/models',
      method: 'GET',
      secretKey: 'quotadeck.secret.groq',
      valueType: 'percentage',
      valueSource: 'header',
      valuePath: 'x-ratelimit-remaining-requests',
      headerName: 'x-ratelimit-remaining-requests',
      limitHeaderName: 'x-ratelimit-limit-requests',
      resetHeaderName: 'x-ratelimit-reset-requests',
    }),
  },
  {
    id: 'together-headers',
    label: 'Together AI Rate Limit (Headers)',
    description: 'Remaining request quota from x-ratelimit-* response headers',
    shortCode: 'TG',
    secretPrompt: 'Enter Together AI API Key',
    secretPlaceholder: 'tgp_v1_...',
    buildConfig: () => ({
      id: 'together',
      name: 'Together AI',
      shortCode: 'TG',
      kind: 'http',
      url: 'https://api.together.xyz/v1/models',
      method: 'GET',
      secretKey: 'quotadeck.secret.together',
      valueType: 'percentage',
      valueSource: 'header',
      valuePath: 'x-ratelimit-remaining',
      headerName: 'x-ratelimit-remaining',
      limitHeaderName: 'x-ratelimit-limit',
    }),
  },
];

export function findPresetTemplate(id: string): PresetTemplate | undefined {
  return PRESET_CATALOG.find((p) => p.id === id);
}
