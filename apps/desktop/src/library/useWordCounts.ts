import { useEffect, useMemo, useState } from 'react';
import { useServices } from '../context.js';
import { useLibraryContext } from './LibraryProvider.js';

const BATCH_SIZE = 64;
const EMPTY_COUNTS: ReadonlyMap<string, number> = new Map();

export interface WordCountsState {
  counts: ReadonlyMap<string, number>;
  loading: boolean;
}

/**
 * 惰性、分片加载文章字数，复用 `services.library.wordCounts` 内部缓存：
 * - `enabled=false` 时不触发任何 IO 或计算；
 * - 大书库下每 64 篇让出一次事件循环，避免同步统计阻塞主线程渲染。
 */
export function useWordCounts(articleIds: readonly string[], enabled: boolean): WordCountsState {
  const services = useServices();
  const { snapshot } = useLibraryContext();
  const databaseId = snapshot?.manifest.databaseId ?? '';
  const revision = services.library.revision;

  const uniqueIds = useMemo(() => {
    if (!enabled || articleIds.length === 0) return [] as string[];
    return [...new Set(articleIds)];
  }, [articleIds, enabled]);

  const idsKey = useMemo(() => uniqueIds.join('\u0000'), [uniqueIds]);
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(EMPTY_COUNTS);
  const [loading, setLoading] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 用于正文保存后刷新缓存
  useEffect(() => {
    if (!enabled || !databaseId || uniqueIds.length === 0) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    const run = async () => {
      const merged = new Map<string, number>();
      for (let offset = 0; offset < uniqueIds.length; offset += BATCH_SIZE) {
        if (cancelled) return;
        const batch = uniqueIds.slice(offset, offset + BATCH_SIZE);
        const part = await services.library.wordCounts(batch);
        if (cancelled) return;
        for (const [id, count] of part) merged.set(id, count);
        if (offset + BATCH_SIZE < uniqueIds.length) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
      if (!cancelled) {
        setCounts(merged);
        setLoading(false);
      }
    };

    void run().catch(() => {
      if (!cancelled) setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [databaseId, enabled, idsKey, revision, services.library, uniqueIds]);

  return { counts, loading };
}
