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
