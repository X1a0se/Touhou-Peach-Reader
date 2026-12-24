/**
 * 全文搜索页纯业务逻辑模块（@tpr/core）：
 * - 已选包含筛选（角色 / 剧情 / 作者 / 译者）与本次临时排除标签的互斥与操作；
 * - 最近搜索历史（复合条件签名、去重、置顶、上限 20 条、元信息格式化）；
 * - 常用角色/剧情标签统计、默认前 8 项排序、自定义解析与拖拽/按钮重排；
 * - 搜索结果排序（按相关度 / 按最近更新）。
 */

import { normalizeName } from '@tpr/schema';
import type { DBSnapshot } from '../db/snapshot.js';
import type { FilterKind } from './engine.js';
import { normalizeTagName } from './parse-query.js';
import type { SearchItem } from './service.js';

export type SearchFilterType = 'character' | 'plot' | 'author' | 'translator';

export interface SearchFilterPill {
  type: SearchFilterType;
  /** 展示名（角色/剧情标签规范名，或作者/译者规范名） */
  value: string;
  /** 可选实体 ID（作者/译者或标签实体 ID） */
  id?: string | undefined;
}

export type SearchSortBy = 'relevance' | 'updated';

export type QuickTagCategory = 'character' | 'plot';

export interface SearchHistoryEntry {
  id: string;
  query: string;
  scope: FilterKind;
  filters: SearchFilterPill[];
  createdAt: number;
}

export const SEARCH_HISTORY_MAX = 20;
export const DEFAULT_QUICK_TAGS_LIMIT = 8;
export const MAX_CUSTOM_QUICK_TAGS = 20;

export function normalizeFilterValue(value: string): string {
  return normalizeTagName(value);
}

export function filterPillKey(pill: Pick<SearchFilterPill, 'type' | 'value'>): string {
  return `${pill.type}:${normalizeFilterValue(pill.value)}`;
}

function isTagFilterType(type: SearchFilterType): type is 'character' | 'plot' {
  return type === 'character' || type === 'plot';
}

export interface IncludeFilterMutation {
  filters: SearchFilterPill[];
  excludedTags: string[];
  changed: boolean;
  active: boolean;
  removedFromExclude: boolean;
}

/**
 * 向「同时包含」中加入筛选胶囊：
 * - 同 type + 归一化值已存在时保持不变；
 * - 若为角色/剧情标签且存在于「本次临时排除」中，自动从临时排除移出。
 */
export function addIncludeFilter(
  filters: readonly SearchFilterPill[],
  excludedTags: readonly string[],
  pill: SearchFilterPill,
): IncludeFilterMutation {
  const value = pill.value.trim();
  const norm = normalizeFilterValue(value);
  if (!norm) {
    return {
      filters: [...filters],
      excludedTags: [...excludedTags],
      changed: false,
      active: false,
      removedFromExclude: false,
    };
  }

  const key = filterPillKey({ type: pill.type, value });
  const exists = filters.some((item) => filterPillKey(item) === key);
  const nextFilters = exists
    ? [...filters]
    : [...filters, { type: pill.type, value, ...(pill.id ? { id: pill.id } : {}) }];

  let removedFromExclude = false;
  let nextExcluded = [...excludedTags];
  if (isTagFilterType(pill.type)) {
    const filtered = excludedTags.filter((name) => normalizeTagName(name) !== norm);
    if (filtered.length !== excludedTags.length) {
      removedFromExclude = true;
      nextExcluded = filtered;
    }
  }

  return {
    filters: nextFilters,
    excludedTags: nextExcluded,
    changed: !exists || removedFromExclude,
    active: true,
    removedFromExclude,
  };
}

/** 从「同时包含」中移除指定筛选胶囊。 */
export function removeIncludeFilter(
  filters: readonly SearchFilterPill[],
  pill: Pick<SearchFilterPill, 'type' | 'value'>,
): SearchFilterPill[] {
  const key = filterPillKey(pill);
  return filters.filter((item) => filterPillKey(item) !== key);
}

/** 切换「同时包含」中的筛选胶囊（存在则移除，不存在则加入并与临时排除互斥）。 */
export function toggleIncludeFilter(
  filters: readonly SearchFilterPill[],
  excludedTags: readonly string[],
  pill: SearchFilterPill,
): IncludeFilterMutation {
  const key = filterPillKey(pill);
  if (filters.some((item) => filterPillKey(item) === key)) {
    return {
      filters: filters.filter((item) => filterPillKey(item) !== key),
      excludedTags: [...excludedTags],
      changed: true,
      active: false,
      removedFromExclude: false,
    };
  }
  return addIncludeFilter(filters, excludedTags, pill);
}

export interface TempExcludeMutation {
  filters: SearchFilterPill[];
  excludedTags: string[];
  changed: boolean;
  active: boolean;
  removedFromInclude: boolean;
}

/**
 * 切换「本次临时排除」中的标签：
 * - 已存在则移出；
 * - 新增时若「同时包含」中存在同名角色/剧情标签，自动移出并返回 `removedFromInclude: true`。
 */
export function toggleTempExcludeTag(
  filters: readonly SearchFilterPill[],
  excludedTags: readonly string[],
  tagName: string,
): TempExcludeMutation {
  const trimmed = tagName.trim();
  const norm = normalizeTagName(trimmed);
  if (!norm) {
    return {
      filters: [...filters],
      excludedTags: [...excludedTags],
      changed: false,
      active: false,
      removedFromInclude: false,
    };
  }

  const exists = excludedTags.some((name) => normalizeTagName(name) === norm);
  if (exists) {
    return {
      filters: [...filters],
      excludedTags: excludedTags.filter((name) => normalizeTagName(name) !== norm),
      changed: true,
      active: false,
      removedFromInclude: false,
    };
  }

  const nextFilters = filters.filter(
    (item) => !(isTagFilterType(item.type) && normalizeTagName(item.value) === norm),
  );
  const removedFromInclude = nextFilters.length !== filters.length;

  return {
    filters: nextFilters,
    excludedTags: [...excludedTags, trimmed],
    changed: true,
    active: true,
    removedFromInclude,
  };
}

/**
 * 无匹配空状态的「移除部分筛选条件」：
 * 优先清空临时排除，同时放宽包含筛选（保留第一个条件，若仅剩 1 个则清空）。
 */
export function relaxSearchCriteria(
  filters: readonly SearchFilterPill[],
  excludedTags: readonly string[],
): { filters: SearchFilterPill[]; excludedTags: string[] } {
  if (excludedTags.length > 0 && filters.length === 0) {
    return { filters: [], excludedTags: [] };
  }
  if (filters.length > 1) {
    return { filters: filters.slice(0, filters.length - 1), excludedTags: [] };
  }
  return { filters: [], excludedTags: [] };
}

/** 计算最近搜索条目的去重签名（query + scope + 排序后的 filters）。 */
export function buildHistorySignature(entry: {
  query: string;
  scope: FilterKind;
  filters: readonly SearchFilterPill[];
}): string {
  const q = normalizeName(entry.query);
  const filterKeys = entry.filters
    .map((f) => filterPillKey(f))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([q, entry.scope, filterKeys]);
}

/**
 * 记录一次搜索到历史列表：
 * - 空词且无筛选时不记录；
 * - 同签名去重并置顶；
 * - 超出上限（默认 20 条）截断最旧记录。
 */
export function recordSearchHistory(
  history: readonly SearchHistoryEntry[],
  input: {
    query: string;
    scope: FilterKind;
    filters: readonly SearchFilterPill[];
  },
  now = Date.now(),
  maxItems = SEARCH_HISTORY_MAX,
): SearchHistoryEntry[] {
  const query = input.query.trim();
  const filters = input.filters.map((f) => ({
    type: f.type,
    value: f.value.trim(),
    ...(f.id ? { id: f.id } : {}),
  }));
  if (query.length === 0 && filters.length === 0) {
    return [...history];
  }

  const sig = buildHistorySignature({ query, scope: input.scope, filters });
  const existing = history.find((item) => buildHistorySignature(item) === sig);
  const rest = history.filter((item) => buildHistorySignature(item) !== sig);
  const nextEntry: SearchHistoryEntry = {
    id: existing?.id ?? `h_${now}_${Math.random().toString(36).slice(2, 8)}`,
    query,
    scope: input.scope,
    filters,
    createdAt: now,
  };
  return [nextEntry, ...rest].slice(0, Math.max(1, maxItems));
}

export function removeSearchHistoryItem(
  history: readonly SearchHistoryEntry[],
  id: string,
): SearchHistoryEntry[] {
  return history.filter((item) => item.id !== id);
}

const SCOPE_HISTORY_META: Partial<Record<FilterKind, string>> = {
  short: '仅短篇',
  series: '仅系列',
  author: '作者',
  translator: '译者',
  'tag-character': '角色',
  'tag-plot': '情节',
};

/** 格式化最近搜索胶囊的主词条与附加元信息（如 `· 仅短篇 +2标签`）。 */
export function formatHistoryEntryLabel(entry: {
  query: string;
  scope: FilterKind;
  filters: readonly SearchFilterPill[];
}): { term: string; meta: string } {
  const q = entry.query.trim();
  const firstFilter = entry.filters[0];
  let term = q;
  let extraFilters = entry.filters.length;

  if (!term && firstFilter) {
    term =
      firstFilter.type === 'author'
        ? `作者:${firstFilter.value}`
        : firstFilter.type === 'translator'
          ? `译者:${firstFilter.value}`
          : `#${firstFilter.value}`;
    extraFilters = Math.max(0, entry.filters.length - 1);
  }

  const parts: string[] = [];
  const scopeMeta = SCOPE_HISTORY_META[entry.scope];
  if (scopeMeta) parts.push(scopeMeta);
  if (extraFilters > 0) parts.push(`+${extraFilters}筛选`);

  return {
    term: term || '未命名检索',
    meta: parts.length > 0 ? `· ${parts.join(' ')}` : '',
  };
}

/** 统计书库中每个标签（按 tag.id）关联的去重作品数（文章 + 系列）。 */
export function computeTagWorkCounts(snapshot: DBSnapshot | null): Map<string, number> {
  const counts = new Map<string, number>();
  if (!snapshot) return counts;

  for (const article of snapshot.articles) {
    const seen = new Set<string>([...article.characterTagIds, ...article.plotTagIds]);
    for (const id of seen) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  for (const series of snapshot.series) {
    const seen = new Set<string>([...series.characterTagIds, ...series.plotTagIds]);
    for (const id of seen) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

/** 计算书库默认常用标签（按作品数降序，自动排除全局屏蔽标签，取前 limit 项）。 */
export function getDefaultQuickTags(
  snapshot: DBSnapshot | null,
  category: QuickTagCategory,
  blockedTagIds: ReadonlySet<string>,
  blockedTagNames: ReadonlySet<string>,
  limit = DEFAULT_QUICK_TAGS_LIMIT,
): string[] {
  if (!snapshot) return [];
  const counts = computeTagWorkCounts(snapshot);
  return snapshot.tags
    .filter((tag) => {
      if (tag.category !== category) return false;
      if (blockedTagIds.has(tag.id)) return false;
      if (blockedTagNames.has(normalizeTagName(tag.name))) return false;
      return true;
    })
    .sort((a, b) => {
      const diff = (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0);
      return diff !== 0 ? diff : a.name.localeCompare(b.name, 'zh-Hans-CN');
    })
    .slice(0, limit)
    .map((tag) => tag.name);
}

/**
 * 解析当前生效的常用标签列表及是否处于自定义状态：
 * - 若 `customNames` 为 null/undefined，直接返回默认列表且 `isCustomized: false`；
 * - 否则过滤掉已从书库删除或已被全局屏蔽的标签，并与默认列表逐项比对。
 */
export function resolveQuickTags(
  customNames: readonly string[] | null | undefined,
  defaultNames: readonly string[],
  validTagNamesByNorm: ReadonlyMap<string, string>,
  blockedTagNames: ReadonlySet<string>,
): { names: string[]; isCustomized: boolean } {
  if (customNames === null || customNames === undefined) {
    return { names: [...defaultNames], isCustomized: false };
  }
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const raw of customNames) {
    const norm = normalizeTagName(raw);
    if (!norm || seen.has(norm) || blockedTagNames.has(norm)) continue;
    const canonical = validTagNamesByNorm.get(norm);
    if (!canonical) continue;
    seen.add(norm);
    resolved.push(canonical);
    if (resolved.length >= MAX_CUSTOM_QUICK_TAGS) break;
  }

  const sameAsDefault =
    resolved.length === defaultNames.length &&
    resolved.every(
      (name, idx) => normalizeTagName(name) === normalizeTagName(defaultNames[idx] ?? ''),
    );

  return { names: resolved, isCustomized: !sameAsDefault };
}

/** 将数组元素从 fromIndex 拖放到 toIndex。 */
export function reorderList<T>(list: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex < 0 ||
    fromIndex >= list.length ||
    toIndex < 0 ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  if (moved !== undefined) {
    next.splice(toIndex, 0, moved);
  }
  return next;
}

/** 左移（-1）或右移（+1）数组中的某一项。 */
export function moveListItem<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  return reorderList(list, index, index + delta);
}

/** 搜索结果排序：relevance 保持原顺序，updated 按 updatedAt 倒序。 */
export function sortSearchItems(items: readonly SearchItem[], sortBy: SearchSortBy): SearchItem[] {
  if (sortBy === 'relevance') return [...items];
  return [...items].sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt > a.updatedAt ? 1 : -1;
    if (b.score !== a.score) return b.score - a.score;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
