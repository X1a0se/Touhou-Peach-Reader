import type { AppSettings, Services, SettingsPatch } from '@tpr/core';
import { DEFAULT_READING_TYPOGRAPHY, DEFAULT_SETTINGS } from '@tpr/core';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useServices } from '../context.js';
import { fontStack, READING_FONT_STACKS, syncFontFaces } from '../fonts/fonts.js';
import { consumeLegacyReaderLayoutPrefs } from '../reading/readerPrefs.js';
import { applyAppearance, applyReadingTypography, resolveDark } from './appearance.js';

export { READING_FONT_STACKS, resolveDark };

export interface SettingsState {
  settings: AppSettings;
  ready: boolean;
  /** 设置文件读取失败：本会话不自动弹新手引导，避免覆盖用户的真实进度 */
  readFailed: boolean;
  fontRevision: number;
  save(patch: SettingsPatch): Promise<void>;
  syncFromService(): void;
}

const SettingsContext = createContext<SettingsState | null>(null);

export interface SettingsProviderProps {
  children: ReactNode;
  /** main.tsx 预先读到的设置；给了就不再自己加载（首帧即有正确外观） */
  initialSettings?: AppSettings | undefined;
  /** main.tsx 预读失败：本会话抑制自动引导 */
  loadFailed?: boolean | undefined;
}

export function SettingsProvider({
  children,
  initialSettings,
  loadFailed = false,
}: SettingsProviderProps) {
  const services: Services = useServices();
  const [settings, setSettings] = useState<AppSettings>(initialSettings ?? DEFAULT_SETTINGS);
  const [ready, setReady] = useState(initialSettings !== undefined);
  const [readFailed, setReadFailed] = useState(loadFailed);
  const [fontRevision, setFontRevision] = useState(0);
  const migratedLegacyRef = useRef(false);

  useEffect(() => {
    if (!ready || migratedLegacyRef.current) return;
    migratedLegacyRef.current = true;
    const legacy = consumeLegacyReaderLayoutPrefs();
    if (!legacy) return;
    const stillDefault =
      settings.reading.columnWidth === DEFAULT_READING_TYPOGRAPHY.columnWidth &&
      settings.reading.textIndent === DEFAULT_READING_TYPOGRAPHY.textIndent;
    const differs =
      legacy.columnWidth !== settings.reading.columnWidth ||
      legacy.textIndent !== settings.reading.textIndent;
    if (stillDefault && differs) {
      void services.settings
        .save({
          reading: {
            columnWidth: legacy.columnWidth,
            textIndent: legacy.textIndent,
          },
        })
        .then((next) => setSettings(next))
        .catch(() => undefined);
    }
  }, [ready, services, settings.reading.columnWidth, settings.reading.textIndent]);

  useEffect(() => {
    if (initialSettings !== undefined) return;
    let cancelled = false;
    void services.settings.load().then(
      (loaded) => {
        if (cancelled) return;
        setSettings(loaded);
        setReady(true);
      },
      () => {
        if (cancelled) return;
        setReadFailed(true);
        setReady(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [services, initialSettings]);

  // 外观变化：直接套用 token，不做整屏交叉淡入；局部确认反馈交给选择器自己。
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = (): void => applyAppearance(settings);
    apply();

    if (settings.theme !== 'system') return;
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [settings]);

  useEffect(() => {
    let cancelled = false;
    void syncFontFaces(services.platform, settings.fonts).then(() => {
      if (!cancelled) setFontRevision((value) => value + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [services, settings.fonts]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: fontRevision 变化表示自定义字体已加载，需重新应用排版变量
  useEffect(() => {
    applyReadingTypography(settings.reading, fontStack(settings.reading));
  }, [settings.reading, fontRevision]);

  const save = useCallback(
    async (patch: SettingsPatch): Promise<void> => {
      const next = await services.settings.save(patch);
      setSettings(next);
    },
    [services],
  );

  const syncFromService = useCallback((): void => {
    setSettings(services.settings.get());
  }, [services]);

  const value = useMemo<SettingsState>(
    () => ({ settings, ready, readFailed, fontRevision, save, syncFromService }),
    [settings, ready, readFailed, fontRevision, save, syncFromService],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettingsContext(): SettingsState {
  const state = useContext(SettingsContext);
  if (!state) throw new Error('useSettingsContext 必须在 <SettingsProvider> 内使用');
  return state;
}
