import type { ArticleReading, ReadingHistoryItem, ReadingVisit, SeriesReading } from '@tpr/core';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';

interface ReadingContextValue {
  ready: boolean;
  history: ReadingHistoryItem[];
  article(id: string): ArticleReading | null;
  series(id: string): SeriesReading | null;
  visit(input: ReadingVisit): void;
  recordProgress(id: string, progress: number, scrollY: number): void;
  removeHistory(id: string): Promise<void>;
  removeHistoryMany(ids: readonly string[]): Promise<number>;
  clearHistory(): Promise<void>;
  flush(): Promise<void>;
  refresh(): void;
}

const ReadingContext = createContext<ReadingContextValue | null>(null);

export function ReadingProvider({ children }: { children: ReactNode }) {
  const services = useServices();
  const { snapshot } = useLibraryContext();
  const databaseId = snapshot?.manifest.databaseId ?? null;
  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState(0);

  const refresh = useCallback(() => setVersion((value) => value + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: databaseId 变化时需重新加载阅读状态
  useEffect(() => {
    let cancelled = false;
    setReady(false);
    void services.reading
      .load()
      .then(() => {
        if (cancelled) return;
        setReady(true);
        refresh();
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        console.warn(
          `[reading] 读取阅读状态失败：${cause instanceof Error ? cause.message : String(cause)}`,
        );
        setReady(true);
        refresh();
      });
    return () => {
      cancelled = true;
    };
  }, [services, databaseId, refresh]);

  // 切换数据库/离开应用时把防抖中的进度落盘
  // biome-ignore lint/correctness/useExhaustiveDependencies: databaseId 切换时需落盘防抖中的阅读进度
  useEffect(() => {
    return () => {
      void services.reading.flush();
    };
  }, [services, databaseId]);

  const visit = useCallback(
    (input: ReadingVisit): void => {
      services.reading.visit(input);
      refresh();
    },
    [services, refresh],
  );

  const recordProgress = useCallback(
    (id: string, progress: number, scrollY: number): void => {
      // 滚动很频繁：只写内存并排定落盘，不触发 Provider 重渲染
      services.reading.recordProgress(id, progress, scrollY);
    },
    [services],
  );

  const removeHistory = useCallback(
    async (id: string): Promise<void> => {
      try {
        await services.reading.removeHistory(id);
      } finally {
        refresh();
      }
    },
    [services, refresh],
  );

  const removeHistoryMany = useCallback(
    async (ids: readonly string[]): Promise<number> => {
      try {
        return await services.reading.removeHistoryMany(ids);
      } finally {
        refresh();
      }
    },
    [services, refresh],
  );

  const clearHistory = useCallback(async (): Promise<void> => {
    try {
      await services.reading.clearHistory();
    } finally {
      refresh();
    }
  }, [services, refresh]);

  const flush = useCallback(async (): Promise<void> => {
    await services.reading.flush();
  }, [services]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version 用于在阅读记录变更后重算
  const history = useMemo(() => services.reading.history(snapshot), [services, snapshot, version]);

  const article = useCallback((id: string) => services.reading.article(id), [services]);
  const series = useCallback((id: string) => services.reading.series(id), [services]);

  const value = useMemo<ReadingContextValue>(
    () => ({
      ready,
      history,
      article,
      series,
      visit,
      recordProgress,
      removeHistory,
      removeHistoryMany,
      clearHistory,
      flush,
      refresh,
    }),
    [
      ready,
      history,
      article,
      series,
      visit,
      recordProgress,
      removeHistory,
      removeHistoryMany,
      clearHistory,
      flush,
      refresh,
    ],
  );

  return <ReadingContext.Provider value={value}>{children}</ReadingContext.Provider>;
}

export function useReading(): ReadingContextValue {
  const value = useContext(ReadingContext);
  if (!value) throw new Error('useReading 必须在 <ReadingProvider> 内使用');
  return value;
}
