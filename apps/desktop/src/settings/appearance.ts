import type { AppSettings, ReadingTypographySettings, ThemeMode } from '@tpr/core';

/** 外观相关的设置：主题、配色、风格、减少动效 */
export type AppearanceSettings = Pick<
  AppSettings,
  'theme' | 'palette' | 'uiStyle' | 'reduceMotion'
>;

function prefersDark(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** `system` 跟随系统，其余按设置（design §13.1：light / dark / system 三档） */
export function resolveDark(theme: ThemeMode): boolean {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return prefersDark();
}

/**
 * 外观落到 <html>：`class="dark"` 控制明暗，`data-style` 控制风格，`data-palette` 控制配色，
 * `data-motion="reduced"` 控制设置里的减少动效。全部由 CSS token 消费，React 树不需要重渲染。
 * main.tsx 在挂载 React 之前也会调用一次，避免首帧闪出没有风格的状态。
 */
export function applyAppearance(settings: AppearanceSettings): void {
  const root = document.documentElement;
  const dark = resolveDark(settings.theme);
  root.classList.toggle('dark', dark);
  root.dataset['style'] = settings.uiStyle;
  root.dataset['palette'] = settings.palette;
  root.dataset['theme'] = dark ? 'ink-night' : 'paper-peach';
  root.dataset['mode'] = dark ? 'dark' : 'light';
  root.dataset['reduceMotion'] = settings.reduceMotion ? 'true' : 'false';
  if (settings.reduceMotion) root.dataset['motion'] = 'reduced';
  else delete root.dataset['motion'];
  root.style.colorScheme = dark ? 'dark' : 'light';
}

/**
 * 阅读排版落到 <html> 的 CSS 变量，由 `.reading` 消费。
 * 存 px 而不是 rem：设置页的滑杆与预览在同一坐标系里。
 */
export function applyReadingTypography(
  reading: ReadingTypographySettings,
  fontFamily: string,
): void {
  const root = document.documentElement;
  root.style.setProperty('--reading-font-family', fontFamily);
  root.style.setProperty('--reading-font-size', `${String(reading.fontSize)}px`);
  root.style.setProperty('--reading-line-height', String(reading.lineHeight));
  root.style.setProperty('--reading-paragraph-gap', `${String(reading.paragraphSpacing)}em`);
  root.style.setProperty('--tpr-reader-max-width', reading.columnWidth);
  root.style.setProperty('--tpr-reader-text-indent', reading.textIndent ? '2em' : '0');
}
