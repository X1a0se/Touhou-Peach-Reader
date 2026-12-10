import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { presenceReducer } from '../src/motion/presence.js';
import { resolveReducedMotion } from '../src/motion/useReducedMotion.js';

const css = readFileSync(
  fileURLToPath(new URL('../../../packages/ui/src/motion.css', import.meta.url)),
  'utf8',
);

describe('减少动效判定', () => {
  it('应用开关或系统偏好任一开启即减少', () => {
    expect(resolveReducedMotion(false, false)).toBe(false);
    expect(resolveReducedMotion(true, false)).toBe(true);
    expect(resolveReducedMotion(false, true)).toBe(true);
    expect(resolveReducedMotion(true, true)).toBe(true);
  });
});

describe('动效样式契约', () => {
  it('列表只给前 6 项入场，间隔 12ms、单项 120ms', () => {
    expect(css).toContain('.tpr-stagger > :nth-child(-n + 6)');
    expect(css).toContain('animation: tpr-rise-in 120ms');
    for (const delay of ['12ms', '24ms', '36ms', '48ms', '60ms']) {
      expect(css).toContain('animation-delay: ' + delay);
    }
    expect(css).not.toContain(':nth-child(7)');
    expect(css).not.toContain('.tpr-enter-rise');
  });

  it('不再有整屏快照过渡与侧栏配对名', () => {
    expect(css).not.toContain('view-transition-name');
    expect(css).not.toContain('data-vt');
    expect(css).not.toContain('::view-transition-new(page)');
  });

  it('骨架屏是静态底色，没有无限动画', () => {
    const start = css.indexOf('.tpr-shimmer {');
    const end = css.indexOf('}', start);
    const block = css.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain('background-color');
    expect(block).not.toContain('animation');
    expect(css).not.toContain('@keyframes tpr-shimmer');
  });

  it('两套减少动效覆盖都关掉位移类动效，且补齐弹窗遮罩', () => {
    const reducedBlocks = (css.match(/\[data-motion=['"]reduced['"]\]/g) ?? []).length;
    expect(reducedBlocks).toBeGreaterThan(1);
    const mediaStart = css.indexOf('@media (prefers-reduced-motion: reduce)');
    expect(mediaStart).toBeGreaterThan(-1);
    const mediaTail = css.slice(mediaStart);
    expect(mediaTail).toContain('.tpr-dialog-mask');
    expect(mediaTail).toContain('.tpr-stagger > :nth-child(-n + 6)');
    expect(css).toMatch(/\[data-motion=['"]reduced['"]\]\s+\.tpr-dialog-mask/);
  });

  it('所有时长都在局部反馈的 160ms 预算内', () => {
    const durations = [...css.matchAll(/(\d+)ms/g)].map((m) => Number(m[1]));
    expect(durations.length).toBeGreaterThan(0);
    for (const value of durations) expect(value).toBeLessThanOrEqual(160);
  });
});

describe('弹窗出现与消失', () => {
  it('打开 → 进入 → 显示 → 关闭 → 退出 → 隐藏', () => {
    let s = presenceReducer('hidden', 'open');
    expect(s).toBe('entering');
    s = presenceReducer(s, 'animationEnd');
    expect(s).toBe('shown');
    s = presenceReducer(s, 'close');
    expect(s).toBe('exiting');
    expect(presenceReducer(s, 'animationEnd')).toBe('hidden');
  });

  it('退出途中再次打开，回到进入', () => {
    expect(presenceReducer('exiting', 'open')).toBe('entering');
  });

  it('隐藏时关闭、显示时打开都不变', () => {
    expect(presenceReducer('hidden', 'close')).toBe('hidden');
    expect(presenceReducer('shown', 'open')).toBe('shown');
  });
});
