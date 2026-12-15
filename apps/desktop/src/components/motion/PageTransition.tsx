import { type ReactNode, useEffect, useRef, useState } from 'react';

export interface PageTransitionProps {
  /** 仅在路径变化（如 location.pathname）时触发轻柔切页过渡；哈希/筛选变化不重播 */
  transitionKey: string;
  /** 是否开启减少动效（应用开关或系统 prefers-reduced-motion） */
  reducedMotion: boolean;
  /** default: 180ms 淡入 + 6px 上浮；fade-only: 仅 180ms 淡入（避免阅读器内 fixed 定位受影响） */
  variant?: 'default' | 'fade-only' | undefined;
  className?: string | undefined;
  children: ReactNode;
}

/**
 * 主内容区页面切换过渡包装组件（DESIGN.md §6.1）：
 * - 仅包裹主内容区（<Outlet />），外壳侧边栏与顶栏纹丝不动；
 * - 动画结束后立即移除 entering 类，不遗留任何 transform 堆叠上下文，
 *   确保阅读器滚动恢复、设置页锚点跳转与新手引导聚光灯定位均不受影响；
 * - 响应 reduceMotion，开启时 0ms 零位移瞬时切换。
 */
export function PageTransition({
  transitionKey,
  reducedMotion,
  variant = 'default',
  className,
  children,
}: PageTransitionProps) {
  const [entering, setEntering] = useState(false);
  const prevKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const isRouteSwitch = prevKeyRef.current !== null && prevKeyRef.current !== transitionKey;
    prevKeyRef.current = transitionKey;

    if (!isRouteSwitch || reducedMotion) {
      setEntering(false);
      return;
    }

    setEntering(true);
    // 安全兜底：在动画关闭或测试环境（无 animationend 事件）下自动清理 class
    const timer = setTimeout(() => setEntering(false), 240);
    return () => clearTimeout(timer);
  }, [transitionKey, reducedMotion]);

  const enterClass = entering ? (variant === 'fade-only' ? 'is-entering-fade' : 'is-entering') : '';

  return (
    <div
      className={`tpr-page-transition-stage${enterClass ? ` ${enterClass}` : ''}${className ? ` ${className}` : ''}`}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) {
          setEntering(false);
        }
      }}
    >
      {children}
    </div>
  );
}
