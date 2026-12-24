import type { FilterKind, PersonMatch, SearchItem, Services } from '@tpr/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { canonicalQuery, type SearchRequestIdentity } from './tagIntent.js';
import { normalizeSelectedTags } from './tags.js';

export type SearchStatus = 'idle' | 'indexing' | 'running' | 'done' | 'error';

export interface SearchState {
  status: SearchStatus;
  items: SearchItem[];
  /** 本次查询解析出的作者/译者（用于人物检索横幅与空结果提示） */
  people: PersonMatch[];
  total: number;
  blockedCount: number;
  tookMs: number;
  indexSize: number;
  error: string | null;
  /** 这批结果对应的请求身份；未完成或已清空时为 null。 */
  request: SearchRequestIdentity | null;
}

const EMPTY: SearchState = {
  status: 'idle',
  items: [],
  people: [],
  total: 0,
  blockedCount: 0,
  tookMs: 0,
  indexSize: 0,
  error: null,
  request: null,
};

export interface SearchController extends SearchState {
  query: string;
  filter: FilterKind;
  /** 多选标签，结果需同时满足（AND） */
  tags: readonly string[];
  setQuery(value: string): void;
  setFilter(value: FilterKind): void;
  setTags(values: readonly string[]): void;
}

export interface UseSearchExtraOptions {
  blockedTags?: readonly string[];
  blockedTagIds?: readonly string[];
  authorIds?: readonly string[];
  translatorIds?: readonly string[];
  allowExcludeOnly?: boolean;
}

const DEBOUNCE_MS = 150;
const NO_TAGS: readonly string[] = [];

/**
 * 搜索页状态（design §11.7）：文本输入 150 ms 防抖、筛选/标签切换即时执行 + 序号防过期。
 * `enabled=false`（库还没载入）时不做任何事。
 * `excludeTags`/`excludeTagIds` 支持本次临时排除或全局屏蔽；`extra` 支持全局屏蔽计数、作者/译者交集过滤与仅排除模式。
 */
export function useSearch(
  services: Services,
  enabled: boolean,
  excludeTags: readonly string[] = NO_TAGS,
  excludeTagIds: readonly string[] = NO_TAGS,
  extra?: UseSearchExtraOptions,
): SearchController {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKind>('all');
  const [tags, setTags] = useState<readonly string[]>([]);
  const [state, setState] = useState<SearchState>(EMPTY);
  const seq = useRef(0);
  const lastQueryRef = useRef(query);

  const blockedTags = extra?.blockedTags ?? NO_TAGS;
  const blockedTagIds = extra?.blockedTagIds ?? NO_TAGS;
  const authorIds = extra?.authorIds ?? NO_TAGS;
  const translatorIds = extra?.translatorIds ?? NO_TAGS;
  const allowExcludeOnly = extra?.allowExcludeOnly === true;

  // 索引只在库可用时建一次；若已预热则不闪回 indexing 状态
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    if (services.search.indexSize === 0) {
      setState((prev) => (prev.status === 'idle' ? { ...prev, status: 'indexing' } : prev));
    }
    void services.search
      .ready()
      .then(() => {
        if (!cancelled) {
          setState((prev) => (prev.status === 'indexing' ? { ...prev, status: 'idle' } : prev));
        }
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setState((prev) => ({
          ...prev,
          status: 'error',
          error: cause instanceof Error ? cause.message : String(cause),
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, services]);

  useEffect(() => {
    if (!enabled) return;
    const trimmed = query.trim();
    const queryChanged = lastQueryRef.current !== query;
    lastQueryRef.current = query;
    const current = seq.current + 1;
    seq.current = current;

    const hasCriteria =
      trimmed.length > 0 ||
      tags.length > 0 ||
      authorIds.length > 0 ||
      translatorIds.length > 0 ||
      (allowExcludeOnly && (excludeTags.length > 0 || excludeTagIds.length > 0));

    if (!hasCriteria) {
      setState(EMPTY);
      return;
    }

    const execute = () => {
      setState((prev) => ({ ...prev, status: 'running' }));
      void services.search
        .search(trimmed, {
          filter,
          tags,
          limit: Number.MAX_SAFE_INTEGER,
          ...(excludeTags.length > 0 ? { excludeTags } : {}),
          ...(excludeTagIds.length > 0 ? { excludeTagIds } : {}),
          ...(blockedTags.length > 0 ? { blockedTags } : {}),
          ...(blockedTagIds.length > 0 ? { blockedTagIds } : {}),
          ...(authorIds.length > 0 ? { authorIds } : {}),
          ...(translatorIds.length > 0 ? { translatorIds } : {}),
          ...(allowExcludeOnly ? { allowExcludeOnly: true } : {}),
        })
        .then((result) => {
          if (seq.current !== current) return;
          setState({
            status: 'done',
            items: result.items,
            people: result.people,
            total: result.total,
            blockedCount: result.blockedCount ?? 0,
            tookMs: result.tookMs,
            indexSize: result.indexSize,
            error: null,
            request: { seq: current, query: canonicalQuery(trimmed), filter, tags },
          });
        })
        .catch((cause: unknown) => {
          if (seq.current !== current) return;
          setState((prev) => ({
            ...prev,
            status: 'error',
            people: [],
            error: cause instanceof Error ? cause.message : String(cause),
          }));
        });
    };

    if (!queryChanged) {
      execute();
      return;
    }

    const timer = setTimeout(execute, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [
    query,
    filter,
    tags,
    excludeTags,
    excludeTagIds,
    blockedTags,
    blockedTagIds,
    authorIds,
    translatorIds,
    allowExcludeOnly,
    enabled,
    services,
  ]);

  const changeQuery = useCallback((value: string) => setQuery(value), []);
  const changeFilter = useCallback((value: FilterKind) => setFilter(value), []);
  const changeTags = useCallback((values: readonly string[]) => {
    setTags((prev) => {
      const next = normalizeSelectedTags(values);
      return prev.length === next.length && prev.every((value, index) => value === next[index])
        ? prev
        : next;
    });
  }, []);

  return {
    ...state,
    query,
    filter,
    tags,
    setQuery: changeQuery,
    setFilter: changeFilter,
    setTags: changeTags,
  };
}
