import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

interface RouteLoadingContextValue {
  activeCount: number;
  begin(): () => void;
}

const RouteLoadingContext = createContext<RouteLoadingContextValue | null>(null);

/**
 * 汇总主内容区内异步加载（懒加载路由 chunk、正文读取等）的计数，
 * 供 Layout 顶部的 TopLoadingBar 统一消费（受 150ms 防闪烁延迟控制）。
 */
export function RouteLoadingProvider({ children }: { children: ReactNode }) {
  const [activeCount, setActiveCount] = useState(0);

  const begin = useCallback(() => {
    let released = false;
    setActiveCount((count) => count + 1);
    return () => {
      if (released) return;
      released = true;
      setActiveCount((count) => Math.max(0, count - 1));
    };
  }, []);

  const value = useMemo(() => ({ activeCount, begin }), [activeCount, begin]);

  return <RouteLoadingContext.Provider value={value}>{children}</RouteLoadingContext.Provider>;
}

/** 读取当前是否有子页面或 Suspense 处于加载态。 */
export function useRouteLoadingCount(): number {
  const ctx = useContext(RouteLoadingContext);
  return ctx?.activeCount ?? 0;
}

/** 上报某个异步加载状态，组件卸载或 active 变为 false 时自动释放。 */
export function useReportRouteLoading(active: boolean): void {
  const ctx = useContext(RouteLoadingContext);
  const begin = ctx?.begin;

  useEffect(() => {
    if (!active || !begin) return;
    return begin();
  }, [active, begin]);
}
