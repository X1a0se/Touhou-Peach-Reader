import { describe, expect, it } from 'vitest';
import {
  canonicalPath,
  chapterIntent,
  type EntryMotionInput,
  resolveEntryMotion,
} from '../src/motion/interaction.js';

function input(overrides: Partial<EntryMotionInput> = {}): EntryMotionInput {
  return {
    navigationType: 'PUSH',
    kind: 'article',
    targetId: 'a_one',
    locationKey: 'key-1',
    path: '/article/a_one',
    previousPath: '/articles',
    state: null,
    reduced: false,
    available: true,
    ...overrides,
  };
}

describe('resolveEntryMotion', () => {
  it('站内 PUSH 到存在的文章播放上浮', () => {
    expect(resolveEntryMotion(input())).toEqual({ key: 'key-1:article:a_one', variant: 'rise' });
  });

  it('系列详情同样上浮', () => {
    const motion = resolveEntryMotion(
      input({ kind: 'series', targetId: 's_one', path: '/series/s_one' }),
    );
    expect(motion?.variant).toBe('rise');
  });

  it('初始加载、历史返回与替换都不播', () => {
    for (const navigationType of ['POP', 'REPLACE']) {
      expect(resolveEntryMotion(input({ navigationType }))).toBeNull();
    }
  });

  it('减少动效不播', () => {
    expect(resolveEntryMotion(input({ reduced: true }))).toBeNull();
  });

  it('加载中或找不到文章等占位不播', () => {
    expect(resolveEntryMotion(input({ available: false }))).toBeNull();
  });

  it('空目标 ID 不播', () => {
    expect(resolveEntryMotion(input({ targetId: '' }))).toBeNull();
  });

  it('重复激活同一目的地不重播', () => {
    expect(resolveEntryMotion(input({ previousPath: '/article/a_one' }))).toBeNull();
    expect(
      resolveEntryMotion(
        input({ path: '/article/a_one?from=card', previousPath: '/article/a_one?from=card' }),
      ),
    ).toBeNull();
  });

  it('懒加载页面首次挂载（无上一路径）仍播放', () => {
    const motion = resolveEntryMotion(input({ previousPath: null }));
    expect(motion).not.toBeNull();
    expect(motion?.variant).toBe('rise');
  });

  it('同路由换文章可播放，且 key 随 location 变化', () => {
    const first = resolveEntryMotion(input());
    const second = resolveEntryMotion(
      input({ targetId: 'a_two', locationKey: 'key-2', path: '/article/a_two' }),
    );
    expect(first?.key).not.toBe(second?.key);
    expect(second?.variant).toBe('rise');
  });

  it('章节意图只对匹配的目标文章生效', () => {
    const next = resolveEntryMotion(input({ state: chapterIntent('chapter-next', 'a_one') }));
    expect(next?.variant).toBe('chapter-next');
    const prev = resolveEntryMotion(input({ state: chapterIntent('chapter-prev', 'a_one') }));
    expect(prev?.variant).toBe('chapter-prev');
  });

  it('意图指向别的文章时退回上浮，不误用方向', () => {
    const motion = resolveEntryMotion(
      input({ state: chapterIntent('chapter-next', 'a_other'), targetId: 'a_one' }),
    );
    expect(motion?.variant).toBe('rise');
  });

  it('系列详情忽略章节意图', () => {
    const motion = resolveEntryMotion(
      input({
        kind: 'series',
        targetId: 's_one',
        path: '/series/s_one',
        state: chapterIntent('chapter-next', 's_one'),
      }),
    );
    expect(motion?.variant).toBe('rise');
  });

  it('畸形状态不抛错也不改方向', () => {
    for (const state of [
      'chapter-next',
      42,
      {},
      { motion: null },
      { motion: { kind: 'chapter-next' } },
    ]) {
      const motion = resolveEntryMotion(input({ state }));
      expect(motion?.variant).toBe('rise');
    }
  });

  it('上一路径与当前路径相同判断用规范路径', () => {
    expect(canonicalPath('/article/a_one/')).toBe('/article/a_one');
    expect(canonicalPath('/article/a_one', '?')).toBe('/article/a_one');
    expect(canonicalPath('/search', '?q=%E4%B8%9C')).toBe('/search?q=%E4%B8%9C');
    expect(canonicalPath('/')).toBe('/');
  });
});
