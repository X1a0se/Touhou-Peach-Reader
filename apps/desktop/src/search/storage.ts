import {
  type FilterKind,
  SEARCH_HISTORY_MAX,
  type SearchFilterPill,
  type SearchFilterType,
  type SearchHistoryEntry,
} from '@tpr/core';

export interface CustomQuickTagsStorage {
  character: string[] | null;
  plot: string[] | null;
}

const VALID_SCOPES = new Set<FilterKind>([
  'all',
  'short',
  'series',
  'author',
  'translator',
  'tag-character',
  'tag-plot',
]);

const VALID_FILTER_TYPES = new Set<SearchFilterType>(['character', 'plot', 'author', 'translator']);

function historyKey(databaseId: string): string {
  return `tpr_search_history_v1:${databaseId}`;
}

function quickTagsKey(databaseId: string): string {
  return `tpr_search_quick_tags_v1:${databaseId}`;
}

export function loadSearchHistory(databaseId: string | null | undefined): SearchHistoryEntry[] {
  if (!databaseId) return [];
  try {
    const raw = window.localStorage.getItem(historyKey(databaseId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SearchHistoryEntry[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === 'string' && obj.id ? obj.id : '';
      const query = typeof obj.query === 'string' ? obj.query : '';
      const scope =
        typeof obj.scope === 'string' && VALID_SCOPES.has(obj.scope as FilterKind)
          ? (obj.scope as FilterKind)
          : 'all';
      const createdAt = typeof obj.createdAt === 'number' ? obj.createdAt : Date.now();
      const filters: SearchFilterPill[] = [];
      if (Array.isArray(obj.filters)) {
        for (const f of obj.filters) {
          if (typeof f !== 'object' || f === null) continue;
          const fo = f as Record<string, unknown>;
          if (
            typeof fo.type === 'string' &&
            VALID_FILTER_TYPES.has(fo.type as SearchFilterType) &&
            typeof fo.value === 'string' &&
            fo.value.trim().length > 0
          ) {
            filters.push({
              type: fo.type as SearchFilterType,
              value: fo.value.trim(),
              ...(typeof fo.id === 'string' && fo.id ? { id: fo.id } : {}),
            });
          }
        }
      }
      if (!id || (query.trim().length === 0 && filters.length === 0)) continue;
      out.push({ id, query, scope, filters, createdAt });
      if (out.length >= SEARCH_HISTORY_MAX) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveSearchHistory(
  databaseId: string | null | undefined,
  entries: readonly SearchHistoryEntry[],
): void {
  if (!databaseId) return;
  try {
    window.localStorage.setItem(
      historyKey(databaseId),
      JSON.stringify(entries.slice(0, SEARCH_HISTORY_MAX)),
    );
  } catch {
    // 忽略受限环境或容量错误
  }
}

export function loadCustomQuickTags(databaseId: string | null | undefined): CustomQuickTagsStorage {
  if (!databaseId) return { character: null, plot: null };
  try {
    const raw = window.localStorage.getItem(quickTagsKey(databaseId));
    if (!raw) return { character: null, plot: null };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { character: null, plot: null };
    const obj = parsed as Record<string, unknown>;
    const toList = (val: unknown): string[] | null => {
      if (!Array.isArray(val)) return null;
      return val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    };
    return {
      character: toList(obj.character),
      plot: toList(obj.plot),
    };
  } catch {
    return { character: null, plot: null };
  }
}

export function saveCustomQuickTags(
  databaseId: string | null | undefined,
  value: CustomQuickTagsStorage,
): void {
  if (!databaseId) return;
  try {
    window.localStorage.setItem(quickTagsKey(databaseId), JSON.stringify(value));
  } catch {
    // 忽略受限环境或容量错误
  }
}
