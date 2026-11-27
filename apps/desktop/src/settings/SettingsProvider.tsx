import type { AppSettings, Services, SettingsPatch } from '@tpr/core';
import { DEFAULT_SETTINGS } from '@tpr/core';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useServices } from '../context.js';
import { READING_FONT_STACKS, fontStack, syncFontFaces } from '../fonts/fonts.js';
import { prefersReducedMotion, runViewTransition } from '../motion/viewTransition.js';
import { applyAppearance, applyReadingTypography, resolveDark } from './appearance.js';

export { READING_FONT_STACKS };
export { resolveDark };

export interface SettingsState {
  settings: AppSettings;
  ready: boolean;
  /** 设置文件读取失败：本会话不自动弹新手引导，避免覆盖用户的真实进度 */
  readFailed: boolean;
  fontRevision: number;
  save(patch: SettingsPatch): Promise<void>;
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

  // 外观变化：首次挂载直接套用；之后换风格 / 配色 / 明暗时用 View Transition 交叉淡入。
  const styleKey = `${settings.uiStyle}|${settings.palette}|${settings.theme}`;
  const previousStyleKey = useRef<string | null>(null);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = (): void => applyAppearance(settings);
    const previous = previousStyleKey.current;
    previousStyleKey.current = styleKey;
    const reduced = prefersReducedMotion(settings.reduceMotion);
    const first = previous === null;

    if (first || previous === styleKey || reduced) {
      apply();
    } else {
      const root = document.documentElement;
      root.dataset.vt = 'appearance';
      runViewTransition(apply, { reduced });
      window.setTimeout(() => {
        delete root.dataset.vt;
      }, 600);
    }

    if (settings.theme !== 'system') return;
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [settings, styleKey]);

  useEffect(() => {
    let cancelled = false;
    void syncFontFaces(services.platform, settings.fonts).then(() => {
      if (!cancelled) setFontRevision((value) => value + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [services, settings.fonts]);

  useEffect(() => {
    applyReadingTypography(settings.reading, fontStack(settings.reading));
  }, [
    settings.reading.fontFamily,
    settings.reading.customFontId,
    settings.reading.fontSize,
    settings.reading.lineHeight,
    settings.reading.paragraphSpacing,
    settings.fonts,
    fontRevision,
  ]);

  const save = async (patch: SettingsPatch): Promise<void> => {
    const next = await services.settings.save(patch);
    setSettings(next);
  };

  return (
    <SettingsContext.Provider value={{ settings, ready, readFailed, fontRevision, save }}>
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettingsContext(): SettingsState {
  const state = useContext(SettingsContext);
  if (!state) throw new Error('useSettingsContext 必须在 <SettingsProvider> 内使用');
  return state;
}
