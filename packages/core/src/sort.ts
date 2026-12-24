/**
 * 按 updatedAt 倒序排列（最近修改的靠上）。
 *
 * - 不修改入参；
 * - ISO 8601 UTC 字符串可直接字典序比较；
 * - 没有 updatedAt 的条目排在最后，并保持原有相对顺序；
 * - 时间相同也保持原有相对顺序，避免列表在编辑后无谓跳动。
 */
export function sortByUpdatedAtDesc<T extends { updatedAt?: string | undefined }>(
  items: readonly T[],
): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const left = a.item.updatedAt;
      const right = b.item.updatedAt;
      if (left !== undefined && right !== undefined) {
        if (left < right) return 1;
        if (left > right) return -1;
        return a.index - b.index;
      }
      if (left !== undefined) return -1;
      if (right !== undefined) return 1;
      return a.index - b.index;
    })
    .map(({ item }) => item);
}

/** 字数区间筛选档位（文章/系列通用）。 */
export type WordCountRange = 'all' | 'short' | 'medium' | 'long';

export interface WordCountRangeOption {
  readonly value: WordCountRange;
  readonly label: string;
  /** 区间下界（不含）；undefined 表示无下界 */
  readonly minExclusive?: number;
  /** 区间上界（含）；undefined 表示无上界 */
  readonly maxInclusive?: number;
}

export const WORD_COUNT_RANGES: readonly WordCountRangeOption[] = [
  { value: 'all', label: '全部字数' },
  { value: 'short', label: '5千字以内', maxInclusive: 5_000 },
  { value: 'medium', label: '5千–3万字', minExclusive: 5_000, maxInclusive: 30_000 },
  { value: 'long', label: '3万字以上', minExclusive: 30_000 },
];

export type WordCountSortDirection = 'asc' | 'desc';

function isValidWordCount(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** 判断给定字数是否落在目标区间内；未知字数在非 `all` 区间下返回 false。 */
export function matchesWordCountRange(
  wordCount: number | undefined,
  range: WordCountRange,
): boolean {
  if (range === 'all') return true;
  if (!isValidWordCount(wordCount)) return false;
  switch (range) {
    case 'short':
      return wordCount <= 5_000;
    case 'medium':
      return wordCount > 5_000 && wordCount <= 30_000;
    case 'long':
      return wordCount > 30_000;
  }
}

/** 按字数区间筛选条目；不修改入参。 */
export function filterByWordCountRange<T>(
  items: readonly T[],
  range: WordCountRange,
  getWordCount: (item: T) => number | undefined,
): T[] {
  if (range === 'all') return [...items];
  return items.filter((item) => matchesWordCountRange(getWordCount(item), range));
}

/**
 * 按字数稳定排序（从少到多 / 从多到少）。
 *
 * - 不修改入参；
 * - 缺少字数（undefined / 非有限数 / 负数）的条目始终排在最后并保持原相对顺序；
 * - 字数相同的条目保持原相对顺序。
 */
export function sortByWordCount<T>(
  items: readonly T[],
  direction: WordCountSortDirection,
  getWordCount: (item: T) => number | undefined,
): T[] {
  const factor = direction === 'asc' ? 1 : -1;
  return items
    .map((item, index) => {
      const raw = getWordCount(item);
      return { item, index, count: isValidWordCount(raw) ? raw : undefined };
    })
    .sort((a, b) => {
      if (a.count !== undefined && b.count !== undefined) {
        if (a.count !== b.count) return (a.count - b.count) * factor;
        return a.index - b.index;
      }
      if (a.count !== undefined) return -1;
      if (b.count !== undefined) return 1;
      return a.index - b.index;
    })
    .map(({ item }) => item);
}

/**
 * 惰性聚合多篇文章（如一个系列）的总字数。
 * - 空列表返回 0；
 * - 只要有一篇文章尚未统计完成（不在 counts 中），返回 undefined，避免误判为低字数。
 */
export function sumWordCounts(
  articleIds: readonly string[],
  counts: ReadonlyMap<string, number>,
): number | undefined {
  if (articleIds.length === 0) return 0;
  let total = 0;
  for (const id of articleIds) {
    const value = counts.get(id);
    if (!isValidWordCount(value)) return undefined;
    total += value;
  }
  return total;
}
