import { describe, expect, it } from 'vitest';
import { personSearchState, readPersonIntent } from '../src/search/personIntent.js';

const person = { id: 'p_0000000000a1', name: '雾雨魔理沙' };

describe('人物跳转搜索的导航状态（design §11.7）', () => {
  it('人物链接只带来源、人物与预期查询，不写进 URL', () => {
    expect(personSearchState(person, 'author')).toEqual({
      search: {
        source: 'person',
        personId: person.id,
        personName: person.name,
        role: 'author',
        query: person.name,
      },
    });
    expect(personSearchState(person, 'translator').search.role).toBe('translator');
  });

  it('合法的作者/译者状态能还原意图', () => {
    const state = personSearchState(person, 'translator');
    expect(readPersonIntent(state)).toEqual(state.search);
    expect(readPersonIntent({ search: state.search })).toEqual(state.search);
  });

  it('畸形或非人物状态一律当作没有意图', () => {
    expect(readPersonIntent(null)).toBeNull();
    expect(readPersonIntent(undefined)).toBeNull();
    expect(readPersonIntent({})).toBeNull();
    expect(readPersonIntent({ search: null })).toBeNull();
    expect(
      readPersonIntent({
        search: { source: 'tag', personId: 'p', personName: '名字', role: 'author', query: '名字' },
      }),
    ).toBeNull();
    expect(
      readPersonIntent({
        search: {
          source: 'person',
          personId: 'p',
          personName: '名字',
          role: 'editor',
          query: '名字',
        },
      }),
    ).toBeNull();
    expect(
      readPersonIntent({
        search: {
          source: 'person',
          personId: 'p',
          personName: '  ',
          role: 'author',
          query: '名字',
        },
      }),
    ).toBeNull();
    expect(
      readPersonIntent({
        search: { source: 'person', personId: 'p', personName: '名字', role: 'author' },
      }),
    ).toBeNull();
  });
});
