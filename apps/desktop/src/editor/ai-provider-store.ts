/**
 * 供应商配置的本地持久化。
 *
 * 这是非机密的界面状态（哪个供应商、哪个模型、哪个用途走谁），存在
 * localStorage 里；密钥不进这里，只由原生进程保管（ai_provider.rs）。
 * 序列化走白名单，误塞进来的凭据字段会被丢掉。
 */

import {
  DEFAULT_AI_PROVIDER_SETTINGS,
  normalizeProviderSettings,
  serializeProviderSettings,
  type AiProviderSettings,
} from './ai-provider.js';

export const AI_PROVIDER_STORAGE_KEY = 'tpr.aiProviders.v1';

export interface ProviderSettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readProviderSettings(storage: ProviderSettingsStorage): AiProviderSettings {
  let text: string | null = null;
  try {
    text = storage.getItem(AI_PROVIDER_STORAGE_KEY);
  } catch {
    return normalizeProviderSettings(undefined);
  }
  if (text === null || text.trim() === '') {
    return normalizeProviderSettings(undefined);
  }
  try {
    return normalizeProviderSettings(JSON.parse(text));
  } catch {
    return normalizeProviderSettings(undefined);
  }
}

export function writeProviderSettings(
  storage: ProviderSettingsStorage,
  settings: AiProviderSettings,
): AiProviderSettings {
  const normalized = normalizeProviderSettings(settings);
  storage.setItem(AI_PROVIDER_STORAGE_KEY, serializeProviderSettings(normalized));
  return normalized;
}

export { DEFAULT_AI_PROVIDER_SETTINGS };
