import { makeArticle, makeDatabase, makeFeatured, makeSeries, makeTag } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { getFeaturedCards } from '../src/db/featured.js';
import { toSnapshot } from '../src/db/snapshot.js';
import {
  evaluateWorkBlockStatus,
  filterArticles,
  filterFeaturedCards,
  filterSeries,
  filterTags,
  isArticleAllowed,
  isSeriesAllowed,
  partitionBlockedWorks,
  summarizeBlockedCounts,
} from '../src/filter.js';

const join = (...parts: string[]): string => parts.join('/');
const viewOpts = { dir: 'ws/db_filter', join };

function buildFixture() {
  const charReimu = makeTag({ category: 'character', name: '博丽灵梦', aliases: ['灵梦'] });
  const charMarisa = makeTag({ category: 'character', name: '雾雨魔理沙', aliases: ['魔理沙'] });
  const plotNormal = makeTag({ category: 'plot', name: '日常' });
  const plotAngst = makeTag({ category: 'plot', name: '刀子', aliases: ['虐心'] });
  const plotR18 = makeTag({ category: 'plot', name: 'R18', aliases: ['R-18'] });
  const charNamedR18 = makeTag({ category: 'character', name: 'R18' });

  const normalShort = makeArticle({
    title: '神社日常',
    characterTagIds: [charReimu.id],
    plotTagIds: [plotNormal.id],
  });
  const angstShort = makeArticle({
    title: '冬日别离',
    characterTagIds: [charMarisa.id],
    plotTagIds: [plotAngst.id],
  });
  const r18Short = makeArticle({
    title: '午夜红茶',
    characterTagIds: [charReimu.id],
    plotTagIds: [plotR18.id],
  });
  const charR18Short = makeArticle({
    title: '同名角色测试',
    characterTagIds: [charNamedR18.id],
    plotTagIds: [plotNormal.id],
  });

  const normalSeries = makeSeries({
    title: '博丽纪事',
    characterTagIds: [charReimu.id],
    plotTagIds: [plotNormal.id],
    articleIds: [],
  });
  const blockedSeries = makeSeries({
    title: '雾雨悲歌',
    characterTagIds: [charMarisa.id],
    plotTagIds: [plotAngst.id],
    articleIds: [],
  });
  const r18Series = makeSeries({
    title: '深夜密谈',
    characterTagIds: [charReimu.id],
    plotTagIds: [plotR18.id],
    articleIds: [],
  });

  const db = makeDatabase(
    {
      tags: [charReimu, charMarisa, plotNormal, plotAngst, plotR18, charNamedR18],
      articles: [normalShort, angstShort, r18Short, charR18Short],
      series: [normalSeries, blockedSeries, r18Series],
      featured: [
        makeFeatured({ targetType: 'article', targetId: normalShort.id }),
        makeFeatured({ targetType: 'article', targetId: angstShort.id }),
        makeFeatured({ targetType: 'article', targetId: r18Short.id }),
        makeFeatured({ targetType: 'article', targetId: 'a_missing000000000' }),
        makeFeatured({ targetType: 'series', targetId: normalSeries.id }),
        makeFeatured({ targetType: 'series', targetId: blockedSeries.id }),
        makeFeatured({ targetType: 'series', targetId: r18Series.id }),
      ],
    },
    { withFiles: true },
  );

  return {
    db,
    snapshot: toSnapshot(db),
    tags: { charReimu, charMarisa, plotNormal, plotAngst, plotR18, charNamedR18 },
    articles: { normalShort, angstShort, r18Short, charR18Short },
    series: { normalSeries, blockedSeries, r18Series },
  };
}

describe('filter: 屏蔽标签与 R18 统一过滤', () => {
  it('按 blockedTagIds 精确过滤文章（角色标签与情节标签均生效）', () => {
    const { snapshot, tags, articles } = buildFixture();

    const byPlot = filterArticles(snapshot, snapshot.articles, {
      blockedTagIds: [tags.plotAngst.id],
    });
    expect(byPlot.map((a) => a.id)).toEqual([
      articles.normalShort.id,
      articles.r18Short.id,
      articles.charR18Short.id,
    ]);

    const byCharSet = filterArticles(snapshot, snapshot.articles, {
      blockedTagIds: new Set([tags.charReimu.id]),
    });
    expect(byCharSet.map((a) => a.id)).toEqual([articles.angstShort.id, articles.charR18Short.id]);
    expect(
      isArticleAllowed(snapshot, articles.normalShort, { blockedTagIds: [tags.charReimu.id] }),
    ).toBe(false);
  });

  it('标签重命名或修改别名后仍按实体 ID 精确过滤', () => {
    const { db, tags, articles, series } = buildFixture();
    // 模拟数据库内标签改名且别名完全替换，但 ID 不变
    const renamedDb = {
      ...db,
      tags: db.tags.map((tag) =>
        tag.id === tags.plotAngst.id
          ? { ...tag, name: '全新的剧情标签名', aliases: ['完全不同的别名'] }
          : tag,
      ),
    };
    const renamedSnapshot = toSnapshot(renamedDb);

    const filteredArticles = filterArticles(renamedSnapshot, renamedSnapshot.articles, {
      blockedTagIds: [tags.plotAngst.id],
    });
    expect(filteredArticles.some((a) => a.id === articles.angstShort.id)).toBe(false);

    const filteredSeries = filterSeries(renamedSnapshot, renamedSnapshot.series, {
      blockedTagIds: [tags.plotAngst.id],
    });
    expect(filteredSeries.some((s) => s.id === series.blockedSeries.id)).toBe(false);
    expect(
      isSeriesAllowed(renamedSnapshot, series.blockedSeries, {
        blockedTagIds: [tags.plotAngst.id],
      }),
    ).toBe(false);
  });

  it('hideR18 只隐藏含 R18 情节标签的作品，不影响同名角色标签', () => {
    const { snapshot, articles, series } = buildFixture();

    const visibleArticles = filterArticles(snapshot, snapshot.articles, { hideR18: true });
    expect(visibleArticles.map((a) => a.id)).toEqual([
      articles.normalShort.id,
      articles.angstShort.id,
      articles.charR18Short.id,
    ]);

    const visibleSeries = filterSeries(snapshot, snapshot.series, { hideR18: true });
    expect(visibleSeries.map((s) => s.id)).toEqual([
      series.normalSeries.id,
      series.blockedSeries.id,
    ]);
  });

  it('blockedTagIds 与 hideR18 同时生效，且不修改原数组', () => {
    const { snapshot, tags, articles } = buildFixture();
    const before = snapshot.articles.map((a) => a.id);

    const result = filterArticles(snapshot, snapshot.articles, {
      blockedTagIds: [tags.plotAngst.id],
      hideR18: true,
    });
    expect(result.map((a) => a.id)).toEqual([articles.normalShort.id, articles.charR18Short.id]);
    expect(snapshot.articles.map((a) => a.id)).toEqual(before);
  });

  it('filterTags 排除屏蔽标签与隐藏时的 R18 情节标签', () => {
    const { snapshot, tags } = buildFixture();
    const visible = filterTags(snapshot.tags, {
      blockedTagIds: [tags.charMarisa.id, tags.plotAngst.id],
      hideR18: true,
    });
    expect(visible.map((t) => t.id)).toEqual([
      tags.charReimu.id,
      tags.plotNormal.id,
      tags.charNamedR18.id,
    ]);
  });

  it('filterFeaturedCards 同时过滤精选短文与精选系列，并保留失效条目', () => {
    const { snapshot, tags, articles, series } = buildFixture();
    const shortCards = getFeaturedCards(snapshot, viewOpts, 'short');
    const filteredShorts = filterFeaturedCards(snapshot, shortCards, {
      blockedTagIds: [tags.plotAngst.id],
      hideR18: true,
    });
    expect(filteredShorts.map((c) => c.targetId)).toEqual([
      articles.normalShort.id,
      'a_missing000000000',
    ]);

    const seriesCards = getFeaturedCards(snapshot, viewOpts, 'series');
    const filteredSeries = filterFeaturedCards(snapshot, seriesCards, {
      blockedTagIds: [tags.plotAngst.id],
      hideR18: true,
    });
    expect(filteredSeries.map((c) => c.targetId)).toEqual([series.normalSeries.id]);
  });

  it('evaluateWorkBlockStatus: 精确区分 4 种屏蔽原因，拉黑 R18 标签时 byR18 也为 true', () => {
    const { snapshot, tags, articles } = buildFixture();
    const bothArticle = makeArticle({
      title: 'R18 且含刀子',
      characterTagIds: [tags.charReimu.id],
      plotTagIds: [tags.plotR18.id, tags.plotAngst.id],
    });

    expect(
      evaluateWorkBlockStatus(articles.normalShort, snapshot, {
        blockedTagIds: new Set([tags.plotAngst.id]),
        hideR18: true,
      }),
    ).toMatchObject({ blocked: false, byR18: false, reasonKind: 'none', matchedBlockedTags: [] });

    expect(
      evaluateWorkBlockStatus(articles.r18Short, snapshot, {
        blockedTagIds: new Set(),
        hideR18: true,
      }),
    ).toMatchObject({ blocked: true, byR18: true, reasonKind: 'r18-only' });

    expect(
      evaluateWorkBlockStatus(articles.angstShort, snapshot, {
        blockedTagIds: new Set([tags.plotAngst.id]),
        hideR18: true,
      }),
    ).toMatchObject({
      blocked: true,
      byR18: false,
      reasonKind: 'tags-only',
      matchedBlockedTags: [{ id: tags.plotAngst.id, name: tags.plotAngst.name }],
    });

    expect(
      evaluateWorkBlockStatus(bothArticle, snapshot, {
        blockedTagIds: new Set([tags.plotAngst.id]),
        hideR18: true,
      }),
    ).toMatchObject({
      blocked: true,
      byR18: true,
      reasonKind: 'r18-and-tags',
      matchedBlockedTags: [{ id: tags.plotAngst.id, name: tags.plotAngst.name }],
    });

    // 用户主动拉黑 R18 标签本身（即使 hideR18 === false）也必须标出 byR18 = true
    expect(
      evaluateWorkBlockStatus(articles.r18Short, snapshot, {
        blockedTagIds: new Set([tags.plotR18.id]),
        hideR18: false,
      }),
    ).toMatchObject({
      blocked: true,
      byR18: true,
      reasonKind: 'r18-only',
      matchedBlockedTags: [{ id: tags.plotR18.id, name: 'R18' }],
    });
  });

  it('系列章节自动继承所属系列的屏蔽标签与 R18 标记（修复系列级屏蔽漏网）', () => {
    const { db, tags, series } = buildFixture();
    const chapterOfBlockedSeries = makeArticle({
      type: 'series-entry',
      seriesId: series.blockedSeries.id,
      title: '无自身标签的系列章节',
      characterTagIds: [],
      plotTagIds: [],
    });
    const nextSnapshot = toSnapshot({
      ...db,
      articles: [...db.articles, chapterOfBlockedSeries],
      series: db.series.map((s) =>
        s.id === series.blockedSeries.id ? { ...s, articleIds: [chapterOfBlockedSeries.id] } : s,
      ),
    });

    const status = evaluateWorkBlockStatus(chapterOfBlockedSeries, nextSnapshot, {
      blockedTagIds: new Set([tags.plotAngst.id]),
      hideR18: false,
    });
    expect(status.blocked).toBe(true);
    expect(status.reasonKind).toBe('tags-only');
    expect(status.matchedBlockedTags.map((t) => t.id)).toEqual([tags.plotAngst.id]);

    const filtered = filterArticles(nextSnapshot, [chapterOfBlockedSeries], {
      blockedTagIds: [tags.plotAngst.id],
    });
    expect(filtered).toEqual([]);
  });

  it('partitionBlockedWorks 与 summarizeBlockedCounts: 双模式分流与统计准确', () => {
    const { snapshot, tags, articles } = buildFixture();

    const placeholder = partitionBlockedWorks(snapshot.articles, snapshot, {
      blockedTagIds: new Set([tags.plotAngst.id]),
      hideR18: true,
      displayMode: 'placeholder',
    });
    expect(placeholder.visibleItems).toHaveLength(snapshot.articles.length);
    expect(placeholder.blockedCount).toBe(2);
    expect(placeholder.blockedByR18Count).toBe(1);
    expect(summarizeBlockedCounts(placeholder.visibleItems)).toEqual({
      blockedCount: 2,
      blockedByR18Count: 1,
    });

    const hidden = partitionBlockedWorks(snapshot.articles, snapshot, {
      blockedTagIds: new Set([tags.plotAngst.id]),
      hideR18: true,
      displayMode: 'hide',
    });
    expect(hidden.visibleItems.map((entry) => entry.item.id)).toEqual([
      articles.normalShort.id,
      articles.charR18Short.id,
    ]);
    expect(hidden.blockedCount).toBe(2);
    expect(hidden.blockedByR18Count).toBe(1);
  });
});
