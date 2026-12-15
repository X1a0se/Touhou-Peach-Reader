import { useEffect, useRef, useState } from 'react';
import { useDelayedFlag } from '../../motion/useDelayedFlag.js';

export interface TopLoadingBarProps {
  /** 是否处于加载中；仅当持续超过 delayMs（默认 150ms）才可见 */
  loading: boolean;
  /** 防闪烁延迟阈值（毫秒），默认 150ms */
  delayMs?: number | undefined;
  /** 是否开启减少动效（应用开关或系统 prefers-reduced-motion） */
  reducedMotion?: boolean | undefined;
  /** 阅读器全屏模式使用 fixed 定位；常规工作区使用 absolute 锚定在主区顶缘 */
  fixed?: boolean | undefined;
}

/**
 * 主内容区顶部极细加载条（DESIGN.md §6.1）：
 * - 高度 2.5px，紧贴主区顶缘绝对定位，不挤压下方布局；
 * - 加载耗时 < 150ms 时完全不显示，避免本地秒开闪烁；
 * - 开启减少动效时呈现为安静的静态进度色条。
 */
export function TopLoadingBar({
  loading,
  delayMs = 150,
  reducedMotion = false,
  fixed = false,
}: TopLoadingBarProps) {
  const delayedActive = useDelayedFlag(loading, delayMs);
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState(0);
  const wasShownRef = useRef(false);

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];

    if (delayedActive) {
      wasShownRef.current = true;
      setVisible(true);
      if (reducedMotion) {
        setProgress(0.62);
      } else {
        setProgress(0.28);
        timers.push(setTimeout(() => setProgress(0.72), 260));
        timers.push(setTimeout(() => setProgress(0.92), 620));
      }
      return () => {
        for (const id of timers) clearTimeout(id);
      };
    }

    if (!loading && wasShownRef.current) {
      wasShownRef.current = false;
      setProgress(1);
      const fadeDelay = reducedMotion ? 60 : 220;
      timers.push(
        setTimeout(() => {
          setVisible(false);
          setProgress(0);
        }, fadeDelay),
      );
      return () => {
        for (const id of timers) clearTimeout(id);
      };
    }

    if (!loading) {
      setVisible(false);
      setProgress(0);
    }

    return undefined;
  }, [delayedActive, loading, reducedMotion]);

  const clamped = Math.max(0, Math.min(1, progress));

  return (
    <div
      className={`tpr-top-loading-bar${fixed ? ' tpr-top-loading-bar--fixed' : ''}${visible ? ' is-visible' : ''}`}
      role="progressbar"
      aria-label="页面加载进度"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      aria-hidden={!visible}
    >
      <div className="tpr-top-loading-bar-fill" style={{ transform: `scaleX(${clamped})` }} />
    </div>
  );
}
