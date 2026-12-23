import { describe, expect, it } from 'vitest';
import {
  filterByWordCountRange,
  matchesWordCountRange,
  sortByUpdatedAtDesc,
  sortByWordCount,
  sumWordCounts,
} from '../src/sort.js';

interface Item {
  id: string;
  updatedAt?: string;
}

describe('sort: 按修改时间倒序', () => {
  it('sort-empty: 空数组返回空数组', () => {
    expect(sortByUpdatedAtDesc([])).toEqual([]);
  });

  it('sort-desc: 修改时间最近的排在最前', () => {
    const items: Item[] = [
      { id: 'old', updatedAt: '2024-01-01T00:00:00.000Z' },
      { id: 'new', updatedAt: '2024-03-01T00:00:00.000Z' },
      { id: 'middle', updatedAt: '2024-02-01T00:00:00.000Z' },
    ];
    expect(sortByUpdatedAtDesc(items).map((item) => item.id)).toEqual(['new', 'middle', 'old']);
  });

  it('sort-missing: 没有 updatedAt 的条目排最后并保持原相对顺序', () => {
    const items: Item[] = [
      { id: 'no-1' },
      { id: 'with-time', updatedAt: '2024-01-01T00:00:00.000Z' },
      { id: 'no-2' },
    ];
    expect(sortByUpdatedAtDesc(items).map((item) => item.id)).toEqual([
      'with-time',
      'no-1',
      'no-2',
    ]);
  });

  it('sort-stable: 时间相同的条目保持原相对顺序', () => {
    const items: Item[] = [
      { id: 'first', updatedAt: '2024-01-01T00:00:00.000Z' },
      { id: 'second', updatedAt: '2024-01-01T00:00:00.000Z' },
      { id: 'third', updatedAt: '2024-01-01T00:00:00.000Z' },
    ];
    expect(sortByUpdatedAtDesc(items).map((item) => item.id)).toEqual(['first', 'second', 'third']);
  });

  it('sort-pure: 不修改入参数组与条目顺序', () => {
    const items: Item[] = [
      { id: 'old', updatedAt: '2024-01-01T00:00:00.000Z' },
      { id: 'new', updatedAt: '2024-02-01T00:00:00.000Z' },
    ];
    const sorted = sortByUpdatedAtDesc(items);
    expect(sorted).not.toBe(items);
    expect(items.map((item) => item.id)).toEqual(['old', 'new']);
  });
});

describe('sort: 字数区间筛选与排序', () => {
  interface WorkItem {
    id: string;
    words?: number;
  }

  it('word-range-bounds: 边界值归属准确（<=5000 / 5001..30000 / >30000）', () => {
    expect(matchesWordCountRange(0, 'short')).toBe(true);
    expect(matchesWordCountRange(5_000, 'short')).toBe(true);
    expect(matchesWordCountRange(5_001, 'short')).toBe(false);

    expect(matchesWordCountRange(5_000, 'medium')).toBe(false);
    expect(matchesWordCountRange(5_001, 'medium')).toBe(true);
    expect(matchesWordCountRange(30_000, 'medium')).toBe(true);
    expect(matchesWordCountRange(30_001, 'medium')).toBe(false);

    expect(matchesWordCountRange(30_000, 'long')).toBe(false);
    expect(matchesWordCountRange(30_001, 'long')).toBe(true);

    expect(matchesWordCountRange(undefined, 'all')).toBe(true);
    expect(matchesWordCountRange(undefined, 'short')).toBe(false);
    expect(matchesWordCountRange(Number.NaN, 'short')).toBe(false);
    expect(matchesWordCountRange(-10, 'short')).toBe(false);
  });

  it('word-filter: 按区间筛选且不修改入参', () => {
    const items: WorkItem[] = [
      { id: 'tiny', words: 1_200 },
      { id: 'mid', words: 12_000 },
      { id: 'epic', words: 45_000 },
      { id: 'unknown' },
    ];
    expect(filterByWordCountRange(items, 'all', (x) => x.words).map((x) => x.id)).toEqual([
      'tiny',
      'mid',
      'epic',
      'unknown',
    ]);
    expect(filterByWordCountRange(items, 'short', (x) => x.words).map((x) => x.id)).toEqual([
      'tiny',
    ]);
    expect(filterByWordCountRange(items, 'medium', (x) => x.words).map((x) => x.id)).toEqual([
      'mid',
    ]);
    expect(filterByWordCountRange(items, 'long', (x) => x.words).map((x) => x.id)).toEqual([
      'epic',
    ]);
    expect(items.map((x) => x.id)).toEqual(['tiny', 'mid', 'epic', 'unknown']);
  });

  it('word-sort-asc-desc: 支持从少到多/从多到少，缺失字数始终排末尾且稳定', () => {
    const items: WorkItem[] = [
      { id: 'missing-1' },
      { id: 'mid-a', words: 10_000 },
      { id: 'short', words: 2_000 },
      { id: 'mid-b', words: 10_000 },
      { id: 'long', words: 50_000 },
      { id: 'missing-2' },
    ];
    expect(sortByWordCount(items, 'asc', (x) => x.words).map((x) => x.id)).toEqual([
      'short',
      'mid-a',
      'mid-b',
      'long',
      'missing-1',
      'missing-2',
    ]);
    expect(sortByWordCount(items, 'desc', (x) => x.words).map((x) => x.id)).toEqual([
      'long',
      'mid-a',
      'mid-b',
      'short',
      'missing-1',
      'missing-2',
    ]);
    // 原数组不被修改
    expect(items.map((x) => x.id)).toEqual([
      'missing-1',
      'mid-a',
      'short',
      'mid-b',
      'long',
      'missing-2',
    ]);
  });

  it('sum-word-counts: 惰性聚合系列字数，缺项时返回 undefined', () => {
    const counts = new Map([
      ['a1', 3_000],
      ['a2', 4_500],
    ]);
    expect(sumWordCounts([], counts)).toBe(0);
    expect(sumWordCounts(['a1', 'a2'], counts)).toBe(7_500);
    expect(sumWordCounts(['a1', 'a3'], counts)).toBeUndefined();
  });
});
