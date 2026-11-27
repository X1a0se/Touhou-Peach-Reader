import { describe, expect, it, vi } from 'vitest';
import { presenceReducer } from '../src/motion/presence.js';
import { STAGGER_LIMIT, staggerStyle } from '../src/motion/stagger.js';
import { runViewTransition } from '../src/motion/viewTransition.js';

describe('runViewTransition', () => {
  it('环境不支持时直接执行更新', () => {
    const update = vi.fn();
    runViewTransition(update, { doc: {} as never });
    expect(update).toHaveBeenCalledOnce();
  });

  it('减少动效时不调用 startViewTransition', () => {
    const start = vi.fn();
    const update = vi.fn();
    runViewTransition(update, { reduced: true, doc: { startViewTransition: start } as never });
    expect(start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledOnce();
  });

  it('支持时交给 startViewTransition，并在回调里执行更新', () => {
    const update = vi.fn();
    const start = vi.fn((cb: () => void) => cb());
    runViewTransition(update, { doc: { startViewTransition: start } as never });
    expect(start).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledOnce();
  });
});

describe('列表依次淡入', () => {
  it('前 12 项按序号延迟，之后不动画', () => {
    expect(staggerStyle(0)).toEqual({ '--i': 0 });
    expect(staggerStyle(STAGGER_LIMIT - 1)).toEqual({ '--i': 11 });
    expect(staggerStyle(STAGGER_LIMIT)).toEqual({ animation: 'none' });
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
