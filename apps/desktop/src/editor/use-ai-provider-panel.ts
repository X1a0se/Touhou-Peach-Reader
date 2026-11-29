/**
 * 供应商面板的共享状态：设置页与导入面板共用同一份逻辑，
 * 数据落到 localStorage 与系统密钥环，切换页面后仍然一致。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  missingKeyProfiles,
  providerHint,
  type AiOperation,
  type AiProviderSettings,
  type ProviderHint,
} from './ai-provider.js';
import { readProviderSettings, writeProviderSettings } from './ai-provider-store.js';
import { clearProviderKey, providerKeyStatus, setProviderKey } from './ai-provider-keys.js';
import { probeAiRoute, setAiProviderSettings, type AiProbeResult } from './import-api.js';
import { OPERATION_LABELS } from './AiProviderSettings.js';

const MEMORY_STORAGE = { getItem: () => null, setItem: () => {} };

/** 浏览器里没有 localStorage（或测试环境）时退回内存实现，界面状态仍然可用。 */
function settingsStorage(): {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
} {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // 隐私模式禁用存储时继续用内存
  }
  return MEMORY_STORAGE;
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export interface AiProviderPanel {
  settings: AiProviderSettings;
  keyStatus: Record<string, boolean>;
  probes: Partial<Record<AiOperation, AiProbeResult>>;
  message: string | null;
  /** 正在测连接：按钮按此禁用。 */
  probing: boolean;
  /** 需要 Key 但还没填的供应商名称。 */
  pendingProfiles: string[];
  hint: ProviderHint | null;
  change(next: AiProviderSettings): void;
  saveKey(profileId: string, key: string): Promise<void>;
  forgetKey(profileId: string): Promise<void>;
  probe(operation: AiOperation): Promise<void>;
}

export interface AiProviderPanelOptions {
  /** 内容来源是否为文字层：收起时据此给「不需要 Key」或「缺 Key」的提示。 */
  textMode?: boolean;
  /** 配置变化时通知外部（导入面板据此让已确认的发送对象失效）。 */
  onSettingsChange?: (settings: AiProviderSettings) => void;
}

export function useAiProviderPanel(options: AiProviderPanelOptions = {}): AiProviderPanel {
  const { textMode = true, onSettingsChange } = options;
  const [settings, setSettings] = useState<AiProviderSettings>(() =>
    readProviderSettings(settingsStorage()),
  );
  const [keyStatus, setKeyStatus] = useState<Record<string, boolean>>({});
  const [probes, setProbes] = useState<Partial<Record<AiOperation, AiProbeResult>>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);

  useEffect(() => {
    writeProviderSettings(settingsStorage(), settings);
    setAiProviderSettings(settings);
  }, [settings]);

  useEffect(() => {
    let alive = true;
    const bearers = settings.profiles.filter((profile) => profile.auth === 'bearer');
    void Promise.all(
      bearers.map(async (profile) => {
        const ready = await providerKeyStatus(profile.baseUrl, profile.auth).catch(() => false);
        return [profile.id, ready] as const;
      }),
    ).then((entries) => {
      if (alive) setKeyStatus(Object.fromEntries(entries));
    });
    return () => {
      alive = false;
    };
  }, [settings]);

  const pendingProfiles = useMemo(() => missingKeyProfiles(settings, keyStatus), [settings, keyStatus]);
  const hint = useMemo(() => providerHint(textMode, pendingProfiles), [textMode, pendingProfiles]);

  const change = useCallback(
    (next: AiProviderSettings): void => {
      setSettings(next);
      setProbes({});
      setMessage(null);
      onSettingsChange?.(next);
    },
    [onSettingsChange],
  );

  const saveKey = useCallback(
    async (profileId: string, key: string): Promise<void> => {
      const profile = settings.profiles.find((item) => item.id === profileId);
      if (!profile || key.trim() === '') return;
      setMessage(null);
      try {
        await setProviderKey(profile.baseUrl, profile.auth, key.trim());
        setKeyStatus((current) => ({ ...current, [profile.id]: true }));
        setMessage('已保存「' + profile.name + '」的 API Key');
      } catch (cause) {
        setMessage(describe(cause));
      }
    },
    [settings],
  );

  const forgetKey = useCallback(
    async (profileId: string): Promise<void> => {
      const profile = settings.profiles.find((item) => item.id === profileId);
      if (!profile) return;
      setMessage(null);
      try {
        await clearProviderKey(profile.baseUrl, profile.auth);
        setKeyStatus((current) => ({ ...current, [profile.id]: false }));
        setMessage('已清除「' + profile.name + '」的 API Key');
      } catch (cause) {
        setMessage(describe(cause));
      }
    },
    [settings],
  );

  const probe = useCallback(async (operation: AiOperation): Promise<void> => {
    setMessage(null);
    setProbing(true);
    try {
      const result = await probeAiRoute(operation, new AbortController().signal);
      setProbes((current) => ({ ...current, [operation]: result }));
      setMessage(
        result.verified
          ? '「' + OPERATION_LABELS[operation] + '」连接正常'
          : '「' + OPERATION_LABELS[operation] + '」测试失败：' + result.detail,
      );
    } catch (cause) {
      setMessage('「' + OPERATION_LABELS[operation] + '」测试失败：' + describe(cause));
    } finally {
      setProbing(false);
    }
  }, []);

  return {
    settings,
    keyStatus,
    probes,
    message,
    probing,
    pendingProfiles,
    hint,
    change,
    saveKey,
    forgetKey,
    probe,
  };
}
