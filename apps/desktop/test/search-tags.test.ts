import { makeTag } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import {
  canonicalQuery,
  readTagIntent,
  resolveTagAck,
  type SearchRequestIdentity,
  tagSearchState,
} from '../src/search/tagIntent.js';
import {
  filterSearchTags,
  normalizeSelectedTags,
  TAG_CATEGORY_LABEL,
  tagDisplayName,
  toggleSelectedTag,
} from '../src/search/tags.js';

describe('搜索多标签辅助函数（Goal 25）', () => {
  it('归一化、去空并去重，保留首次出现顺序', () => {
    expect(normalizeSelectedTags([' 红魔馆 ', '红魔馆', 'REIMU', '  ', 'reimu'])).toEqual([
      '红魔馆',
      'reimu',
    ]);
    expect(normalizeSelectedTags([])).toEqual([]);
  });

  it('点选新增归一化标签，再次点选可移除（大小写不敏感）', () => {
    const once = toggleSelectedTag([], ' 博丽灵梦 ');
    expect(once).toEqual(['博丽灵梦']);
    expect(toggleSelectedTag(once, '博丽灵梦')).toEqual([]);
    const mixed = toggleSelectedTag(['Reimu'], 'reimu');
    expect(mixed).toEqual([]);
    expect(toggleSelectedTag(['红魔馆'], '')).toEqual(['红魔馆']);
  });

  it('按名称、别名和分类名匹配标签', () => {
    const tags = [
      makeTag({ category: 'character', name: '雾雨魔理沙', aliases: ['魔理沙', 'Marisa'] }),
      makeTag({ category: 'plot', name: '红魔馆' }),
      makeTag({ category: 'general', name: '日常' }),
    ];

    expect(filterSearchTags(tags, 'marisa').items.map((tag) => tag.name)).toEqual(['雾雨魔理沙']);
    expect(filterSearchTags(tags, '情节').items.map((tag) => tag.name)).toEqual(['红魔馆']);
    expect(filterSearchTags(tags, '魔理沙').items.map((tag) => tag.name)).toEqual(['雾雨魔理沙']);
    expect(filterSearchTags(tags, '').total).toBe(3);
  });

  it('按角色→情节→系列→主题排序，同分类按名称稳定排序', () => {
    const tags = [
      makeTag({ category: 'general', name: 'B' }),
      makeTag({ category: 'plot', name: 'B' }),
      makeTag({ category: 'character', name: 'B' }),
      makeTag({ category: 'character', name: 'A' }),
      makeTag({ category: 'series', name: 'B' }),
    ];

    expect(filterSearchTags(tags, '').items.map((tag) => `${tag.category}:${tag.name}`)).toEqual([
      'character:A',
      'character:B',
      'plot:B',
      'series:B',
      'general:B',
    ]);
    expect(TAG_CATEGORY_LABEL.plot).toBe('情节');
  });

  it('限制返回数量但保留完整匹配数，供界面提示', () => {
    const tags = Array.from({ length: 5 }, (_, index) =>
      makeTag({ category: 'general', name: `标签${index}` }),
    );
    const result = filterSearchTags(tags, '', 2);
    expect(result.items).toHaveLength(2);
    expect(result.total).toBe(5);
  });

  it('展示名优先使用库里的原始写法，找不到时退回归一化名', () => {
    const tags = [makeTag({ category: 'character', name: 'Reimu' })];
    expect(tagDisplayName('reimu', tags)).toBe('Reimu');
    expect(tagDisplayName('未知标签', tags)).toBe('未知标签');
  });
});

const request = (overrides: Partial<SearchRequestIdentity> = {}): SearchRequestIdentity => ({
  seq: 3,
  query: '博丽灵梦',
  filter: 'all',
  tags: [],
  ...overrides,
});

const ackInput = (overrides: Partial<Parameters<typeof resolveTagAck>[0]> = {}) => ({
  intent: readTagIntent(tagSearchState({ id: 't_0000000000a1', name: '博丽灵梦' })),
  navigationType: 'PUSH',
  locationKey: 'key-1',
  path: '/search?q=%E5%8D%9A%E4%B8%BD%E7%81%B5%E6%A2%A6',
  previousPath: '/articles',
  consumedKey: null,
  status: 'done',
  request: request(),
  total: 12,
  ...overrides,
});

describe('标签跳转搜索的意图与确认（Task 3）', () => {
  it('标签链接的状态只带来源与预期查询，不冒充搜索参数', () => {
    expect(tagSearchState({ id: 't_0000000000a1', name: '博丽灵梦' })).toEqual({
      search: { source: 'tag', tagId: 't_0000000000a1', tagName: '博丽灵梦', query: '博丽灵梦' },
    });
  });

  it('畸形或非标签状态一律当作没有意图', () => {
    expect(readTagIntent(null)).toBeNull();
    expect(readTagIntent({})).toBeNull();
    expect(readTagIntent({ search: null })).toBeNull();
    expect(
      readTagIntent({ search: { source: 'author', tagId: 't', tagName: '标签', query: '标签' } }),
    ).toBeNull();
    expect(
      readTagIntent({ search: { source: 'tag', tagId: 't', tagName: '  ', query: '标签' } }),
    ).toBeNull();
    expect(readTagIntent({ search: { source: 'tag', tagId: 't', tagName: '标签' } })).toBeNull();
  });

  it('与预期查询一致的结果确认一次，重复消费不再触发', () => {
    expect(resolveTagAck(ackInput())).toEqual({ key: 'key-1:3', kind: 'results', total: 12 });
    expect(resolveTagAck(ackInput({ consumedKey: 'key-1:3' }))).toBeNull();
  });

  it('零结果仍然确认，但归到空态标题', () => {
    expect(resolveTagAck(ackInput({ total: 0, request: request({ seq: 7 }) }))).toEqual({
      key: 'key-1:7',
      kind: 'zero',
      total: 0,
    });
  });

  it('非 PUSH、未完成、无请求身份都不确认', () => {
    expect(resolveTagAck(ackInput({ navigationType: 'POP' }))).toBeNull();
    expect(resolveTagAck(ackInput({ navigationType: 'REPLACE' }))).toBeNull();
    expect(resolveTagAck(ackInput({ status: 'running' }))).toBeNull();
    expect(resolveTagAck(ackInput({ status: 'error' }))).toBeNull();
    expect(resolveTagAck(ackInput({ request: null }))).toBeNull();
    expect(resolveTagAck(ackInput({ intent: null }))).toBeNull();
  });

  it('手工改关键词、切筛选或勾选标签后意图作废', () => {
    expect(resolveTagAck(ackInput({ request: request({ query: '雾雨魔理沙' }) }))).toBeNull();
    expect(resolveTagAck(ackInput({ request: request({ filter: 'short' }) }))).toBeNull();
    expect(resolveTagAck(ackInput({ request: request({ tags: ['日常'] }) }))).toBeNull();
  });

  it('慢返回的旧查询不会确认新页面（A→B 后 A 才回来）', () => {
    const stale = ackInput({ intent: readTagIntent(tagSearchState({ id: 't_a', name: '标签A' })) });
    expect(resolveTagAck({ ...stale, request: request({ query: '标签B' }) })).toBeNull();
  });

  it('查询比较忽略首尾空白，换一次导航可以再确认', () => {
    expect(canonicalQuery('  博丽灵梦 ')).toBe('博丽灵梦');
    expect(resolveTagAck(ackInput({ request: request({ query: ' 博丽灵梦 ' }) }))).not.toBeNull();
    expect(resolveTagAck(ackInput({ consumedKey: 'key-0:9' }))).not.toBeNull();
  });

  it('同一查询原地再点一次不重新创建过渡', () => {
    const path = '/search?q=tag';
    expect(resolveTagAck(ackInput({ path, previousPath: path }))).toBeNull();
    expect(resolveTagAck(ackInput({ path, previousPath: null }))).not.toBeNull();
    expect(resolveTagAck(ackInput({ path, previousPath: '/search?q=other' }))).not.toBeNull();
  });
});
