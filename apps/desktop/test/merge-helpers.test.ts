import { diffLines, toSnapshot } from '@tpr/core';
import { makeArticle, makeAuthor, makeDatabase, makeSeries, makeTag } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import {
  buildConflictSideSummary,
  duplicateReasonLabel,
  groupDiffIntoReadableBlocks,
  humanFieldLabels,
  wordDeltaLabel,
} from '../src/pages/merge/helpers.js';

describe('合并页面向人类的冲突展示辅助函数', () => {
  it('将内部英文字段名翻译并去重为中文标签', () => {
    expect(
      humanFieldLabels(['content', 'contentHash', 'characterTagIds', 'authorIds', 'coverImageId']),
    ).toEqual(['正文', '角色标签', '作者', '封面图']);
    expect(humanFieldLabels([])).toEqual(['内容有差异']);
  });

  it('从文章实体提取人类可读摘要，解析作者、系列、标签与字数，不暴露内部 ID', () => {
    const author = makeAuthor({ id: 'au_001', canonicalName: '红魔馆主' });
    const tag1 = makeTag({ id: 't_char1', name: '博丽灵梦', category: 'character' });
    const tag2 = makeTag({ id: 't_plot1', name: '日常', category: 'plot' });
    const series = makeSeries({ id: 's_001', title: '幻想乡茶会', articleIds: ['a_001'] });
    const article = makeArticle({
      id: 'a_001',
      title: '午后红茶',
      summary: '一段悠闲的午后故事。',
      authorIds: [author.id],
      characterTagIds: [tag1.id],
      plotTagIds: [tag2.id],
      seriesId: series.id,
      type: 'series-entry',
      updatedAt: '2026-12-20T08:00:00.000Z',
    });
    const snapshot = toSnapshot(
      makeDatabase({
        authors: [author],
        tags: [tag1, tag2],
        series: [series],
        articles: [article],
      }),
    );

    const summary = buildConflictSideSummary({
      collection: 'articles',
      fallbackLabel: article.title,
      updatedAt: article.updatedAt,
      entity: article,
      snapshot,
      markdown: '红魔馆的午后阳光正好，红茶香气四溢。',
    });

    expect(summary.title).toBe('午后红茶');
    expect(summary.creators).toBe('作者：红魔馆主');
    expect(summary.seriesName).toBe('所属系列：《幻想乡茶会》');
    expect(summary.tags).toEqual(['博丽灵梦', '日常']);
    expect(summary.wordCountLabel).toContain('字');
    expect(summary.summary).toBe('一段悠闲的午后故事。');
  });

  it('将行级 Diff 合并为「仅本地有」「仅导入包有」可读段落块并计算字数差', () => {
    const baseText = '第一段保持不变。\n本地旧段落一。\n本地旧段落二。\n尾段相同。';
    const incomingText = '第一段保持不变。\n导入包新段落。\n尾段相同。';
    const diff = diffLines(baseText, incomingText);
    const hunks = groupDiffIntoReadableBlocks(diff);

    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toEqual([
      { kind: 'context', text: '第一段保持不变。' },
      { kind: 'local-only', text: '本地旧段落一。\n本地旧段落二。' },
      { kind: 'incoming-only', text: '导入包新段落。' },
      { kind: 'context', text: '尾段相同。' },
    ]);

    expect(wordDeltaLabel(baseText, incomingText)).toMatch(/^导入包少 \d+ 字$/);
    expect(wordDeltaLabel(incomingText, baseText)).toMatch(/^导入包多 \d+ 字$/);
  });

  it('支持 author 疑似重复原因标签与图片冲突本地体积展示', () => {
    expect(duplicateReasonLabel('author')).toBe('作者相同');
    const summary = buildConflictSideSummary({
      collection: 'images',
      fallbackLabel: 'cover.png',
      updatedAt: '2026-12-20T08:00:00.000Z',
      entity: { id: 'i_001', file: 'images/cover.png', kind: 'cover', caption: '封面' },
      snapshot: null,
      fileSizeBytes: 2048,
    });
    expect(summary.fileSizeLabel).toBe('2.0 KB');
  });
});
