import { describe, expect, it } from 'vitest';
import { TUTORIAL } from '../src/onboarding/steps.js';
import { NAV_GROUPS } from '../src/shell/nav.js';

const ROUTES = [
  '/',
  '/articles',
  '/search',
  '/featured/short',
  '/featured/series',
  '/favorites',
  '/reading',
  '/import',
  '/editor',
  '/merge',
  '/export',
  '/guide',
  '/credits',
  '/settings',
];

describe('导航分组', () => {
  it('分四组', () => {
    expect(NAV_GROUPS.map((g) => g.label)).toEqual(['阅读', '我的', '创作与管理', '其他']);
  });

  it('覆盖全部顶层路由且不重复', () => {
    const paths = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.to));
    expect(new Set(paths).size).toBe(paths.length);
    expect([...paths].sort()).toEqual([...ROUTES].sort());
  });

  it('两章引导引用的锚点都在导航里', () => {
    const tours = new Set(
      NAV_GROUPS.flatMap((g) => g.items.map((i) => i.tour)).filter((v): v is string => Boolean(v)),
    );
    for (const step of [...TUTORIAL.basic, ...TUTORIAL.advanced]) {
      if (step.anchor !== null) expect(tours.has(step.anchor)).toBe(true);
    }
  });
});
