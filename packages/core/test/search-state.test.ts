import { makeArticle, makeAuthor, makeDatabase, makeSeries, makeTag } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { toSnapshot } from '../src/db/snapshot.js';
import {
  addIncludeFilter,
  buildHistorySignature,
  computeTagWorkCounts,
  createSearchEngine,
  formatHistoryEntryLabel,
  getDefaultQuickTags,
  moveListItem,
  recordSearchHistory,
  relaxSearchCriteria,
  removeSearchHistoryItem,
  reorderList,
  resolveQuickTags,
  SEARCH_HISTORY_MAX,
  type SearchItem,
  sortSearchItems,
  toggleIncludeFilter,
  toggleTempExcludeTag,
} from '../src/search/index.js';

describe('search/state: 包含筛选与临时排除互斥', () => {
  it('加入临时排除时自动移出「同时包含」中的同名标签', () => {
    const filters = [
      { type: 'character' as const, value: '博丽灵梦' },
      { type: 'plot' as const, value: '日常' },
    ];
    const res = toggleTempExcludeTag(filters, [], '日常');
    expect(res.active).toBe(true);
    expect(res.removedFromInclude).toBe(true);
    expect(res.excludedTags).toEqual(['日常']);
    expect(res.filters).toEqual([{ type: 'character', value: '博丽灵梦' }]);

    // 再次切换取消排除
    const off = toggleTempExcludeTag(res.filters, res.excludedTags, '日常');
    expect(off.active).toBe(false);
    expect(off.excludedTags).toEqual([]);
  });

  it('加入「同时包含」时自动移出「本次临时排除」中的同名标签', () => {
    const res = addIncludeFilter([], ['日常', '微苦'], { type: 'plot', value: '日常' });
    expect(res.removedFromExclude).toBe(true);
    expect(res.excludedTags).toEqual(['微苦']);
    expect(res.filters).toEqual([{ type: 'plot', value: '日常' }]);

    // toggleIncludeFilter 移除已存在条件
    const toggledOff = toggleIncludeFilter(res.filters, res.excludedTags, {
      type: 'plot',
      value: '日常',
    });
    expect(toggledOff.active).toBe(false);
    expect(toggledOff.filters).toEqual([]);
  });

  it('relaxSearchCriteria 放宽筛选并清空临时排除', () => {
    expect(relaxSearchCriteria([{ type: 'plot', value: '日常' }], ['微苦'])).toEqual({
      filters: [],
      excludedTags: [],
    });

    expect(
      relaxSearchCriteria(
        [
          { type: 'character', value: '博丽灵梦' },
          { type: 'plot', value: '日常' },
        ],
        ['微苦'],
      ),
    ).toEqual({
      filters: [{ type: 'character', value: '博丽灵梦' }],
      excludedTags: [],
    });
  });
});

describe('search/state: 最近搜索历史去重、置顶与上限 20', () => {
  it('复合条件同签名去重并置顶，忽略筛选顺序差异', () => {
    const sig1 = buildHistorySignature({
      query: ' 红茶 ',
      scope: 'short',
      filters: [
        { type: 'character', value: '博丽灵梦' },
        { type: 'plot', value: '日常' },
      ],
    });
    const sig2 = buildHistorySignature({
      query: '红茶',
      scope: 'short',
      filters: [
        { type: 'plot', value: '日常' },
        { type: 'character', value: '博丽灵梦' },
      ],
    });
    expect(sig1).toBe(sig2);

    let history = recordSearchHistory([], { query: '红茶', scope: 'all', filters: [] }, 1000);
    history = recordSearchHistory(
      history,
      { query: '神社', scope: 'short', filters: [{ type: 'plot', value: '日常' }] },
      2000,
    );
    history = recordSearchHistory(history, { query: ' 红茶 ', scope: 'all', filters: [] }, 3000);

    expect(history).toHaveLength(2);
    expect(history[0]?.query).toBe('红茶');
    expect(history[0]?.createdAt).toBe(3000);
    expect(history[1]?.query).toBe('神社');
  });

  it('超过 20 条上限时截断最旧记录，支持单条删除', () => {
    let history = recordSearchHistory([], { query: '词0', scope: 'all', filters: [] }, 0);
    for (let i = 1; i <= SEARCH_HISTORY_MAX + 5; i++) {
      history = recordSearchHistory(
        history,
        { query: `词${i}`, scope: 'all', filters: [] },
        i * 1000,
      );
    }
    expect(history).toHaveLength(SEARCH_HISTORY_MAX);
    expect(history[0]?.query).toBe(`词${SEARCH_HISTORY_MAX + 5}`);

    const firstId = history[0]?.id ?? '';
    const removed = removeSearchHistoryItem(history, firstId);
    expect(removed).toHaveLength(SEARCH_HISTORY_MAX - 1);
  });

  it('格式化历史胶囊主词条与元信息', () => {
    expect(
      formatHistoryEntryLabel({
        query: '红茶',
        scope: 'short',
        filters: [
          { type: 'character', value: '博丽灵梦' },
          { type: 'plot', value: '日常' },
        ],
      }),
    ).toEqual({ term: '红茶', meta: '· 仅短篇 +2筛选' });

    expect(
      formatHistoryEntryLabel({
        query: '',
        scope: 'all',
        filters: [{ type: 'character', value: '博丽灵梦' }],
      }),
    ).toEqual({ term: '#博丽灵梦', meta: '' });
  });
});

describe('search/state: 常用标签统计、自定义排序与恢复默认', () => {
  it('按作品数降序取默认常用标签并自动排除全局屏蔽标签', () => {
    const author = makeAuthor({ canonicalName: '作者甲' });
    const c1 = makeTag({ category: 'character', name: '博丽灵梦' });
    const c2 = makeTag({ category: 'character', name: '雾雨魔理沙' });
    const c3 = makeTag({ category: 'character', name: '八云紫' });
    const a1 = makeArticle({
      title: 'A1',
      authorIds: [author.id],
      characterTagIds: [c1.id, c2.id],
    });
    const a2 = makeArticle({
      title: 'A2',
      authorIds: [author.id],
      characterTagIds: [c2.id],
    });
    const s1 = makeSeries({
      title: 'S1',
      authorIds: [author.id],
      characterTagIds: [c2.id, c3.id],
      articleIds: [],
    });

    const snap = toSnapshot(
      makeDatabase(
        {
          authors: [author],
          tags: [c1, c2, c3],
          articles: [a1, a2],
          series: [s1],
          featured: [],
          images: [],
          credits: [],
        },
        { withFiles: false },
      ),
    );

    const counts = computeTagWorkCounts(snap);
    expect(counts.get(c2.id)).toBe(3);
    expect(counts.get(c1.id)).toBe(1);

    // 屏蔽雾雨魔理沙后，默认列表排除之
    const defaults = getDefaultQuickTags(snap, 'character', new Set([c2.id]), new Set());
    expect(defaults).toEqual(['八云紫', '博丽灵梦']);

    const validMap = new Map([
      ['博丽灵梦', '博丽灵梦'],
      ['雾雨魔理沙', '雾雨魔理沙'],
      ['八云紫', '八云紫'],
    ]);

    // 未自定义（null） -> isCustomized = false
    const notCustom = resolveQuickTags(null, defaults, validMap, new Set(['雾雨魔理沙']));
    expect(notCustom).toEqual({ names: ['八云紫', '博丽灵梦'], isCustomized: false });

    // 自定义顺序不同 -> isCustomized = true
    const custom = resolveQuickTags(
      ['博丽灵梦', '八云紫'],
      defaults,
      validMap,
      new Set(['雾雨魔理沙']),
    );
    expect(custom).toEqual({ names: ['博丽灵梦', '八云紫'], isCustomized: true });

    // 拖拽与左右移动
    expect(reorderList(['A', 'B', 'C'], 0, 2)).toEqual(['B', 'C', 'A']);
    expect(moveListItem(['A', 'B', 'C'], 1, -1)).toEqual(['B', 'A', 'C']);
    expect(moveListItem(['A', 'B', 'C'], 1, 1)).toEqual(['A', 'C', 'B']);
  });
});

describe('search/state & engine: 排序切换、作者交集与全局屏蔽计数', () => {
  it('sortSearchItems 支持按相关度与按最近更新排序', () => {
    const items: SearchItem[] = [
      {
        kind: 'article',
        id: 'a1',
        title: '旧文高分',
        subtitle: '',
        updatedAt: '2026-01-01T00:00:00.000Z',
        score: 10,
        matchedFields: ['title'],
        badges: [],
        snippets: [],
      },
      {
        kind: 'article',
        id: 'a2',
        title: '新文低分',
        subtitle: '',
        updatedAt: '2026-12-01T00:00:00.000Z',
        score: 2,
        matchedFields: ['body'],
        badges: [],
        snippets: [],
      },
    ];
    expect(sortSearchItems(items, 'relevance').map((i) => i.id)).toEqual(['a1', 'a2']);
    expect(sortSearchItems(items, 'updated').map((i) => i.id)).toEqual(['a2', 'a1']);
  });

  it('engine 支持 blockedTags 计数、authorIds AND 筛选与 allowExcludeOnly', () => {
    const engine = createSearchEngine();
    engine.add([
      {
        rid: 'a:1',
        kind: 'article',
        id: '1',
        updatedAt: '2026-01-01',
        virtual: ['v:short'],
        tagNames: ['日常'],
        tagIds: ['t_1'],
        authorIds: ['p_a'],
        translatorIds: ['p_t1'],
        tokens: { title: ['红茶'] },
      },
      {
        rid: 'a:2',
        kind: 'article',
        id: '2',
        updatedAt: '2026-02-01',
        virtual: ['v:short'],
        tagNames: ['微苦', 'r18'],
        tagIds: ['t_2', 't_r18'],
        authorIds: ['p_a'],
        translatorIds: [],
        tokens: { title: ['红茶'] },
      },
    ]);

    let blockedCount = 0;
    const hits = engine.search('红茶', {
      blockedTagIds: ['t_r18'],
      onBlockedCount: (n) => {
        blockedCount = n;
      },
    });
    expect(hits.map((h) => h.id)).toEqual(['1']);
    expect(blockedCount).toBe(1);

    // 仅作者筛选（无查询词）
    const byAuthor = engine.search('', { authorIds: ['p_a'], translatorIds: ['p_t1'] });
    expect(byAuthor.map((h) => h.id)).toEqual(['1']);

    // 仅临时排除（allowExcludeOnly）
    const byExcludeOnly = engine.search('', {
      excludeTags: ['微苦'],
      allowExcludeOnly: true,
    });
    expect(byExcludeOnly.map((h) => h.id)).toEqual(['1']);
  });
});
