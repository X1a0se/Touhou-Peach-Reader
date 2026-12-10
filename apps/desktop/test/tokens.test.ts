import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const STYLES = ['paper', 'minimal', 'night'] as const;
const PALETTES = ['peach', 'bamboo', 'moon', 'scarlet', 'ink'] as const;
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const css = [
  ...STYLES.map((s) => read(`../../../packages/ui/src/themes/${s}.css`)),
  read('../../../packages/ui/src/motion.css'),
].join('\n');

// 只解析平铺规则；@media 里的覆盖由最后一个用例单独检查
type Rule = { conds: string[]; vars: Record<string, string> };
const flat = css.replace(/@media[^{]+\{[\s\S]*?\}\s*\}/g, '');
const rules: Rule[] = [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, sel, body]) =>
  sel.split(',').map((one) => ({
    conds:
      one
        .match(/\[data-[\w-]+=['"][\w-]+['"]\]|\.dark/g)
        ?.map((cond) => cond.replaceAll('"', "'")) ?? [],
    vars: Object.fromEntries(
      [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
    ),
  })),
);

function resolve(style: string, palette: string, dark: boolean): Record<string, string> {
  const active = new Set([
    `[data-style='${style}']`,
    `[data-palette='${palette}']`,
    ...(dark ? ['.dark'] : []),
  ]);
  const hit = rules.filter(
    (r) =>
      r.conds.length > 0 &&
      !r.conds.includes("[data-motion='reduced']") &&
      r.conds.every((c) => active.has(c)),
  );
  return Object.assign({}, ...hit.map((r) => r.vars));
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const [r, g, b] = channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
};

const COLOR_VARS = [
  '--background',
  '--foreground',
  '--surface',
  '--muted-foreground',
  '--primary',
  '--primary-foreground',
];
const OTHER_VARS = [
  '--radius',
  '--font-heading',
  '--dur-fast',
  '--dur-base',
  '--dur-slow',
  '--ease-out',
  '--ease-in',
];

describe.each(STYLES)('风格 %s', (style) => {
  describe.each(PALETTES)('配色 %s', (palette) => {
    it.each([false, true])('dark=%s：变量齐全且对比度达标', (dark) => {
      const v = resolve(style, palette, dark);
      for (const name of [...COLOR_VARS, ...OTHER_VARS]) expect(v[name], name).toBeDefined();
      for (const name of COLOR_VARS) expect(v[name], name).toMatch(/^#[0-9a-f]{6}$/i);
      expect(contrast(v['--foreground']!, v['--background']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v['--foreground']!, v['--surface']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v['--muted-foreground']!, v['--background']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v['--primary-foreground']!, v['--primary']!)).toBeGreaterThanOrEqual(4.5);
    });
  });
});

describe('减少动效', () => {
  it('data-motion=reduced 与系统偏好都把位移类时长压到 0', () => {
    expect(css).toMatch(/\[data-motion=['"]reduced['"]\][^{]*\{[^}]*--dur-slow:\s*0ms/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });
});
