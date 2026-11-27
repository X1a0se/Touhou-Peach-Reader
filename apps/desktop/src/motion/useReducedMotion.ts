import { useEffect, useState } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

/** 读系统「减少动效」偏好的当前值；没有 matchMedia 的环境按「不减少」处理。 */
export function systemPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(QUERY).matches;
}

/** 应用内开关与系统偏好取或：任一开启即减少动效。 */
export function resolveReducedMotion(setting: boolean, system: boolean): boolean {
  return setting || system;
}

/**
 * 可订阅的系统「减少动效」偏好（Task 6）：挂载时读一次，之后监听 change，卸载时解绑。
 * 与设置里的 reduceMotion 取或，运行中修改系统偏好也能立即生效。
 */
export function useReducedMotion(setting: boolean): boolean {
  const [system, setSystem] = useState(systemPrefersReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(QUERY);
    const onChange = (): void => setSystem(media.matches);
    setSystem(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  return resolveReducedMotion(setting, system);
}
