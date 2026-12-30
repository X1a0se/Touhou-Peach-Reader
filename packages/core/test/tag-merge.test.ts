import { makeArticle, makeAuthor, makeDatabase, makeSeries, makeTag } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { mergeDuplicateAuthors, mergeDuplicateTags } from '../src/db/tag-merge.js';

describe('mergeDuplicateTags', () => {
  it('合并同类别、归一化同名的标签，并入别名并改写引用', () => {
    const a = makeTag({ id: 't_000000000001', category: 'plot', name: 'R18', aliases: ['18+'] });
    const b = makeTag({
      id: 't_000000000002',
      category: 'plot',
      name: 'ｒ１８',
      aliases: ['成人', '18+'],
    });
    const character = makeTag({ id: 't_000000000003', category: 'character', name: 'R18' });
    const normal = makeTag({ id: 't_000000000004', category: 'general', name: '日常' });
    const article = makeArticle({
      id: 'a_0000000000000001',
      plotTagIds: [a.id, b.id, character.id, normal.id],
      characterTagIds: [character.id],
    });
    const series = makeSeries({ id: 's_0000000000000001', plotTagIds: [b.id, a.id] });
    const db = makeDatabase(
      { tags: [a, b, character, normal], articles: [article], series: [series] },
      { withFiles: false },
    );
    const before = JSON.stringify(db);

    const result = mergeDuplicateTags(db);

    expect(result.groups).toEqual([
      { name: 'R18', category: 'plot', targetId: a.id, removedIds: [b.id] },
    ]);
    expect(result.db.tags.map((tag) => tag.id)).toEqual([a.id, character.id, normal.id]);
    const merged = result.db.tags.find((tag) => tag.id === a.id);
    expect(merged?.aliases).toEqual(['18+', '成人']);
    expect(result.db.articles[0]?.plotTagIds).toEqual([a.id, character.id, normal.id]);
    expect(result.db.articles[0]?.characterTagIds).toEqual([character.id]);
    expect(result.db.series[0]?.plotTagIds).toEqual([a.id]);
    expect(JSON.stringify(db)).toBe(before);
  });

  it('整库导入同主名归并时，即使无别名标签排在前面也优先保留带别名的标签', () => {
    const plain = makeTag({ id: 't_plain0000001', category: 'character', name: '博丽灵梦' });
    const rich = makeTag({
      id: 't_rich00000002',
      category: 'character',
      name: '博丽灵梦',
      aliases: ['灵梦', '红白'],
    });
    const article = makeArticle({
      id: 'a_0000000000000010',
      characterTagIds: [plain.id],
    });
    const db = makeDatabase({ tags: [plain, rich], articles: [article] }, { withFiles: false });

    const result = mergeDuplicateTags(db);
    expect(result.db.tags).toHaveLength(1);
    expect(result.db.tags[0]?.id).toBe(rich.id);
    expect(result.db.tags[0]?.aliases).toEqual(['灵梦', '红白']);
    expect(result.db.articles[0]?.characterTagIds).toEqual([rich.id]);
  });

  it('传入 preferredIds 时同主名归并优先保留本地主键并吸收对方别名', () => {
    const localPlain = makeTag({ id: 't_local0000001', category: 'character', name: '雾雨魔理沙' });
    const incRich = makeTag({
      id: 't_incom0000002',
      category: 'character',
      name: '雾雨魔理沙',
      aliases: ['魔理沙', '黑白'],
    });
    const db = makeDatabase({ tags: [localPlain, incRich] }, { withFiles: false });

    const result = mergeDuplicateTags(db, { preferredIds: new Set([localPlain.id]) });
    expect(result.db.tags).toHaveLength(1);
    expect(result.db.tags[0]?.id).toBe(localPlain.id);
    expect(result.db.tags[0]?.aliases).toEqual(['魔理沙', '黑白']);
  });

  it('阶段二：无别名标签主名唯一命中同分类另一标签的别名时，无论先后一律归结到有别名的规范标签', () => {
    const shortFirst = makeTag({ id: 't_short0000001', category: 'character', name: '灵梦' });
    const canonical = makeTag({
      id: 't_canon0000002',
      category: 'character',
      name: '博丽灵梦',
      aliases: ['灵梦', '红白'],
    });
    const article = makeArticle({
      id: 'a_0000000000000020',
      characterTagIds: [shortFirst.id],
    });
    const series = makeSeries({
      id: 's_0000000000000020',
      characterTagIds: [shortFirst.id, canonical.id],
    });
    const db = makeDatabase(
      { tags: [shortFirst, canonical], articles: [article], series: [series] },
      { withFiles: false },
    );

    const result = mergeDuplicateTags(db, { preferredIds: new Set([shortFirst.id]) });
    expect(result.db.tags.map((t) => t.id)).toEqual([canonical.id]);
    expect(result.db.tags[0]?.name).toBe('博丽灵梦');
    expect(result.db.tags[0]?.aliases).toEqual(['灵梦', '红白']);
    expect(result.db.articles[0]?.characterTagIds).toEqual([canonical.id]);
    expect(result.db.series[0]?.characterTagIds).toEqual([canonical.id]);
    expect(result.ambiguous).toEqual([]);
  });

  it('阶段二歧义：无别名标签主名同时命中两个同分类标签的别名时，不自动合并并记录 ambiguous', () => {
    const shortTag = makeTag({ id: 't_amb000000001', category: 'character', name: '小恶魔' });
    const candA = makeTag({
      id: 't_canda0000002',
      category: 'character',
      name: '蕾米莉亚',
      aliases: ['小恶魔'],
    });
    const candB = makeTag({
      id: 't_candb0000003',
      category: 'character',
      name: '图书馆小恶魔',
      aliases: ['小恶魔'],
    });
    const db = makeDatabase({ tags: [shortTag, candA, candB] }, { withFiles: false });

    const result = mergeDuplicateTags(db);
    expect(result.db.tags).toHaveLength(3);
    expect(result.groups).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]?.sourceId).toBe(shortTag.id);
    expect(result.ambiguous[0]?.candidateIds).toEqual([candA.id, candB.id]);
  });

  it('跨类别同名不合并', () => {
    const plot = makeTag({ id: 't_000000000011', category: 'plot', name: 'R18' });
    const general = makeTag({ id: 't_000000000012', category: 'general', name: 'R18' });
    const db = makeDatabase({ tags: [plot, general] }, { withFiles: false });
    const result = mergeDuplicateTags(db);
    expect(result.groups).toEqual([]);
    expect(result.db.tags).toHaveLength(2);
  });

  it('同 id 重复条目去重，不产生多余引用改写', () => {
    const tag = makeTag({ id: 't_000000000021', category: 'plot', name: 'R18' });
    const article = makeArticle({ id: 'a_0000000000000002', plotTagIds: [tag.id] });
    const db = makeDatabase({ tags: [tag, { ...tag }], articles: [article] }, { withFiles: false });
    const result = mergeDuplicateTags(db);
    expect(result.groups).toEqual([]);
    expect(result.db.tags).toHaveLength(1);
    expect(result.db.articles[0]?.plotTagIds).toEqual([tag.id]);
  });

  it('无重复时返回等价数据', () => {
    const db = makeDatabase({}, { withFiles: false });
    const result = mergeDuplicateTags(db);
    expect(result.groups).toEqual([]);
    expect(result.db.tags).toEqual(db.tags);
  });
});

describe('mergeDuplicateAuthors', () => {
  it('合并同规范名作者（互补空 notes/sourceUrl）并归结无别名主名唯一命中别名的作者', () => {
    const canonical = makeAuthor({
      id: 'p_canon0000001',
      canonicalName: '博丽神主',
      aliases: ['ZUN', '太田顺也'],
      notes: '原作作者',
    });
    const sameNameBlank = makeAuthor({
      id: 'p_same00000002',
      canonicalName: ' 博丽神主 ',
      sourceUrl: 'https://example.com/zun',
    });
    const aliasOnly = makeAuthor({
      id: 'p_alias0000003',
      canonicalName: 'ZUN',
    });
    const article = makeArticle({
      id: 'a_0000000000000030',
      authorIds: [aliasOnly.id, sameNameBlank.id],
      translatorIds: [aliasOnly.id],
    });
    const series = makeSeries({
      id: 's_0000000000000030',
      authorIds: [sameNameBlank.id],
    });
    const db = makeDatabase(
      { authors: [aliasOnly, sameNameBlank, canonical], articles: [article], series: [series] },
      { withFiles: false },
    );

    const result = mergeDuplicateAuthors(db);
    expect(result.db.authors).toHaveLength(1);
    const kept = result.db.authors[0];
    expect(kept?.id).toBe(canonical.id);
    expect(kept?.aliases).toEqual(['ZUN', '太田顺也']);
    expect(kept?.notes).toBe('原作作者');
    expect(kept?.sourceUrl).toBe('https://example.com/zun');
    expect(result.db.articles[0]?.authorIds).toEqual([canonical.id]);
    expect(result.db.articles[0]?.translatorIds).toEqual([canonical.id]);
    expect(result.db.series[0]?.authorIds).toEqual([canonical.id]);
  });

  it('无别名作者若与规范作者存在非空异值 notes 冲突则不自动归并', () => {
    const canonical = makeAuthor({
      id: 'p_canon0000011',
      canonicalName: '红魔馆主',
      aliases: ['大小姐'],
      notes: '本地备注',
    });
    const shortAuthor = makeAuthor({
      id: 'p_short0000012',
      canonicalName: '大小姐',
      notes: '完全不同的备注',
    });
    const db = makeDatabase({ authors: [canonical, shortAuthor] }, { withFiles: false });

    const result = mergeDuplicateAuthors(db);
    expect(result.db.authors).toHaveLength(2);
    expect(result.groups).toEqual([]);
  });
});
