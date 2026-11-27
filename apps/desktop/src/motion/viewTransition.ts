import { flushSync } from 'react-dom';

/** 应用内「减少动效」开关或系统级 prefers-reduced-motion 任一命中即视为减少动效。 */
export function prefersReducedMotion(setting: boolean): boolean {
  if (setting) return true;
  return isMotionReduced();
}

/** 只按当前 DOM 判断（不看设置项）：<html data-motion="reduced"> 或系统偏好。 */
export function isMotionReduced(): boolean {
  if (typeof window === 'undefined') return true;
  if (typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduced')
    return true;
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

type StartViewTransition = (callback: () => void) => unknown;

/** 允许测试注入的最小 Document 形状。 */
export interface ViewTransitionDoc {
  startViewTransition?: StartViewTransition;
}

export interface RunViewTransitionOptions {
  reduced?: boolean;
  doc?: ViewTransitionDoc;
}

/**
 * 在支持的浏览器里用 View Transition 包住一次 DOM 更新；否则同步更新。
 * 减少动效时绝不使用过渡，避免整屏交叉淡入。
 */
export function runViewTransition(
  update: () => void,
  options: RunViewTransitionOptions = {},
): void {
  const doc =
    options.doc ??
    (typeof document === 'undefined' ? undefined : (document as unknown as ViewTransitionDoc));
  const start = doc?.startViewTransition;
  if (options.reduced || typeof start !== 'function') {
    update();
    return;
  }
  start.call(doc, () => flushSync(update));
}