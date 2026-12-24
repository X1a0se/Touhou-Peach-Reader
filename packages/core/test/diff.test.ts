import { makeArticle } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { buildConflictTextDiffs, diffLines } from '../src/merge/diff.js';
import type { Conflict } from '../src/merge/merge.js';

describe('merge/diff: 轻量行级文本 Diff 算法', () => {
  it('相同文本或双空文本返回无变更', () => {
    const empty = diffLines('', '');
    expect(empty.hasChanges).toBe(false);
    expect(empty.added).toBe(0);
    expect(empty.removed).toBe(0);
    expect(empty.hunks).toEqual([]);

    const same = diffLines('第一行\n第二行', '第一行\r\n第二行');
    expect(same.hasChanges).toBe(false);
    expect(same.added).toBe(0);
    expect(same.removed).toBe(0);
    expect(same.hunks).toEqual([]);
  });

  it('空文本与非空文本互转时精确标记增删与行号', () => {
    const added = diffLines('', '博丽神社的清晨\n雾雨魔理沙推开了门');
    expect(added.hasChanges).toBe(true);
    expect(added.added).toBe(2);
    expect(added.removed).toBe(0);
    expect(added.hunks).toHaveLength(1);
    expect(added.lines).toEqual([
      { kind: 'added', text: '博丽神社的清晨', baseLine: null, incomingLine: 1 },
      { kind: 'added', text: '雾雨魔理沙推开了门', baseLine: null, incomingLine: 2 },
    ]);

    const removed = diffLines('仅本库保留的一行', '');
    expect(removed.hasChanges).toBe(true);
    expect(removed.added).toBe(0);
    expect(removed.removed).toBe(1);
    expect(removed.lines).toEqual([
      { kind: 'removed', text: '仅本库保留的一行', baseLine: 1, incomingLine: null },
    ]);
  });

  it('长中文正文局部修改时按上下文折叠为独立 Hunk', () => {
    const baseLines = [
      '第 1 段：开篇',
      '第 2 段：平静日常',
      '第 3 段：原版对话',
      '第 4 段：过渡',
      '第 5 段：中段一',
      '第 6 段：中段二',
      '第 7 段：中段三',
      '第 8 段：中段四',
      '第 9 段：中段五',
      '第 10 段：旧结尾',
    ];
    const incomingLines = [
      '第 1 段：开篇',
      '第 2 段：平静日常',
      '第 3 段：修订后的对话',
      '第 3.5 段：补充描写',
      '第 4 段：过渡',
      '第 5 段：中段一',
      '第 6 段：中段二',
      '第 7 段：中段三',
      '第 8 段：中段四',
      '第 9 段：中段五',
      '第 10 段：新结尾',
    ];

    const result = diffLines(baseLines.join('\n'), incomingLines.join('\n'), { contextLines: 1 });
    expect(result.hasChanges).toBe(true);
    expect(result.truncated).toBe(false);
    expect(result.removed).toBe(2);
    expect(result.added).toBe(3);
    // 两处改动间隔超过 2*contextLines，拆成两个独立 hunk
    expect(result.hunks).toHaveLength(2);
    expect(result.hunks[0]?.lines.map((line) => `${line.kind}:${line.text}`)).toEqual([
      'context:第 2 段：平静日常',
      'removed:第 3 段：原版对话',
      'added:第 3 段：修订后的对话',
      'added:第 3.5 段：补充描写',
      'context:第 4 段：过渡',
    ]);
    expect(result.hunks[1]?.lines.map((line) => `${line.kind}:${line.text}`)).toEqual([
      'context:第 9 段：中段五',
      'removed:第 10 段：旧结尾',
      'added:第 10 段：新结尾',
    ]);
  });

  it('超出 maxEditDistance 时安全回退为整块替换并标记 truncated', () => {
    const base = Array.from({ length: 20 }, (_, i) => `旧行 ${i}`).join('\n');
    const incoming = Array.from({ length: 20 }, (_, i) => `新行 ${i}`).join('\n');
    const result = diffLines(base, incoming, { maxEditDistance: 5 });
    expect(result.truncated).toBe(true);
    expect(result.hasChanges).toBe(true);
    expect(result.removed).toBe(20);
    expect(result.added).toBe(20);
  });

  it('buildConflictTextDiffs 仅返回实际有文本差异的字段（标题、简介、正文）', () => {
    const baseArticle = makeArticle({
      id: 'a_diff000000000001',
      title: '红魔馆的午后',
      summary: '旧简介第一行\n旧简介第二行',
      sourceUrl: 'https://example.com/same',
    });
    const incomingArticle = {
      ...baseArticle,
      title: '红魔馆的午后（修订版）',
      summary: '旧简介第一行\n新简介第二行',
    };
    const conflict: Conflict = {
      conflictId: `articles:${baseArticle.id}`,
      collection: 'articles',
      id: baseArticle.id,
      kind: 'same-time-different-content',
      baseLabel: baseArticle.title,
      incomingLabel: incomingArticle.title,
      fields: ['title', 'summary', 'content'],
    };

    const diffs = buildConflictTextDiffs(conflict, baseArticle, incomingArticle, {
      baseContent: '第一行\n本地正文',
      incomingContent: '第一行\n对方正文',
    });
    expect(diffs.map((item) => item.field)).toEqual(['title', 'summary', 'content']);
    expect(diffs.find((item) => item.field === 'content')?.diff.added).toBe(1);
    expect(diffs.find((item) => item.field === 'content')?.diff.removed).toBe(1);
    // sourceUrl 相同，不应出现在结果中
    expect(diffs.find((item) => item.field === 'sourceUrl')).toBeUndefined();
  });
});
