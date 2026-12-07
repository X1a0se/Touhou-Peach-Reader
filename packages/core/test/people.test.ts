import { makeArticle, makeAuthor, makeDatabase, makeSeries } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { toSnapshot } from '../src/db/snapshot.js';
import { resolvePeopleByName } from '../src/search/people.js';

function snapshotOf(
  authors: ReturnType<typeof makeAuthor>[],
  articles: ReturnType<typeof makeArticle>[] = [],
  series: ReturnType<typeof makeSeries>[] = [],
) {
  const raw = makeDatabase({ authors, articles, series, tags: [] }, { withFiles: false });
  return toSnapshot(raw);
}

describe('resolvePeopleByName', () => {
  it('完整名字与别名都能精确匹配', () => {
    const author = makeAuthor({ canonicalName: '雾雨魔理沙', aliases: ['魔理沙', 'Marisa'] });
    const snapshot = snapshotOf([author]);

    expect(resolvePeopleByName(snapshot, '雾雨魔理沙').map((person) => person.id)).toEqual([
      author.id,
    ]);
    expect(resolvePeopleByName(snapshot, '魔理沙').map((person) => person.id)).toEqual([author.id]);
    expect(resolvePeopleByName(snapshot, 'Marisa').map((person) => person.id)).toEqual([author.id]);
  });

  it('被空格拆开的名字拼起来也能精确匹配', () => {
    const author = makeAuthor({ canonicalName: '雾雨魔理沙' });
    const snapshot = snapshotOf([author]);
    expect(resolvePeopleByName(snapshot, '雾雨 魔理沙').map((person) => person.id)).toEqual([
      author.id,
    ]);
  });

  it('exact 不做子串匹配，contains 才做', () => {
    const author = makeAuthor({ canonicalName: '雾雨魔理沙' });
    const snapshot = snapshotOf([author]);
    expect(resolvePeopleByName(snapshot, '魔理')).toEqual([]);
    expect(resolvePeopleByName(snapshot, '魔理', { match: 'contains' }).map((p) => p.id)).toEqual([
      author.id,
    ]);
    expect(
      resolvePeopleByName(snapshot, '雾雨 魔理', { match: 'contains' }).map((p) => p.id),
    ).toEqual([author.id]);
    expect(resolvePeopleByName(snapshot, '雾雨 茶会', { match: 'contains' })).toEqual([]);
  });

  it('引号短语与 # 标签不参与人物识别', () => {
    const author = makeAuthor({ canonicalName: '雾雨魔理沙' });
    const snapshot = snapshotOf([author]);
    expect(resolvePeopleByName(snapshot, '"雾雨魔理沙"')).toEqual([]);
    expect(resolvePeopleByName(snapshot, '#雾雨魔理沙')).toEqual([]);
  });

  it('角色来自文章与系列的实际引用，未引用则为空', () => {
    const author = makeAuthor({ canonicalName: '作者甲' });
    const translator = makeAuthor({ canonicalName: '译者乙' });
    const both = makeAuthor({ canonicalName: '双职丙' });
    const unused = makeAuthor({ canonicalName: '闲置丁' });
    const article = makeArticle({
      authorIds: [author.id, both.id],
      translatorIds: [translator.id, both.id],
    });
    const series = makeSeries({ authorIds: [author.id], translatorIds: [both.id] });
    const snapshot = snapshotOf([author, translator, both, unused], [article], [series]);

    expect(resolvePeopleByName(snapshot, '作者甲')[0]?.roles).toEqual(['author']);
    expect(resolvePeopleByName(snapshot, '译者乙')[0]?.roles).toEqual(['translator']);
    expect(resolvePeopleByName(snapshot, '双职丙')[0]?.roles).toEqual(['author', 'translator']);
    expect(resolvePeopleByName(snapshot, '闲置丁')[0]?.roles).toEqual([]);
  });

  it('同名实体全部返回并按 id 稳定排序', () => {
    const first = makeAuthor({ id: 'p_000000000001', canonicalName: '同名作者' });
    const second = makeAuthor({ id: 'p_000000000002', canonicalName: '同名作者' });
    const snapshot = snapshotOf([second, first]);
    expect(resolvePeopleByName(snapshot, '同名作者').map((person) => person.id)).toEqual([
      first.id,
      second.id,
    ]);
  });

  it('空查询与普通人名之外的词不返回人物', () => {
    const author = makeAuthor({ canonicalName: '雾雨魔理沙' });
    const snapshot = snapshotOf([author]);
    expect(resolvePeopleByName(snapshot, '')).toEqual([]);
    expect(resolvePeopleByName(snapshot, '   ')).toEqual([]);
    expect(resolvePeopleByName(snapshot, '茶会')).toEqual([]);
  });
});
