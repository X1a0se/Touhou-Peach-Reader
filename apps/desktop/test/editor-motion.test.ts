import { describe, expect, it } from 'vitest';
import { editorEnter, resolveEditorEnter } from '../src/motion/editorMotion.js';

describe('编辑器入场意图（Task 4）', () => {
  it('键由动作类型、目标 id 与 token 组成', () => {
    expect(editorEnter('article', 'a_one', 3)).toEqual({
      key: 'article:a_one:3',
      kind: 'article',
      id: 'a_one',
    });
    expect(editorEnter('notice', 'series-1', 1).key).toBe('notice:series-1:1');
  });

  it('首次打开（没有上一个键）会播放', () => {
    const next = editorEnter('author', 'p_1', 1);
    expect(resolveEditorEnter(null, next, false)).toEqual(next);
  });

  it('同一目标的重复渲染不重播', () => {
    const next = editorEnter('author', 'p_1', 1);
    expect(resolveEditorEnter(next.key, next, false)).toBeNull();
  });

  it('同项重复点击但界面未变（token 不变）不重播', () => {
    const first = editorEnter('tag', 't_1', 4);
    const again = editorEnter('tag', 't_1', 4);
    expect(resolveEditorEnter(first.key, again, false)).toBeNull();
  });

  it('新建之后再打开同一实体（token 递增）会重新播放', () => {
    const created = editorEnter('article', 'a_1', 1);
    const reopened = editorEnter('article', 'a_1', 2);
    expect(resolveEditorEnter(created.key, reopened, false)).toEqual(reopened);
  });

  it('取消表单后再打开（token 递增）会重新播放', () => {
    const opened = editorEnter('tag', 't_1', 7);
    const reopened = editorEnter('tag', 't_1', 8);
    expect(resolveEditorEnter(opened.key, reopened, false)).toEqual(reopened);
  });

  it('跨分类定位只播最终落点：目标 id 或类型变化都算新键', () => {
    const author = editorEnter('author', 'p_1', 9);
    const series = editorEnter('series', 's_1', 9);
    expect(resolveEditorEnter(author.key, series, false)).toEqual(series);
  });

  it('同样文案连续保存两次会各自播放（token 递增）', () => {
    const first = editorEnter('notice', 'a_1', 1);
    const second = editorEnter('notice', 'a_1', 2);
    expect(resolveEditorEnter(first.key, second, false)).toEqual(second);
  });

  it('减少动效时不播放', () => {
    expect(resolveEditorEnter(null, editorEnter('article', 'a_1', 1), true)).toBeNull();
  });

  it('没有目标（关闭表单）时不播放', () => {
    expect(resolveEditorEnter('article:a_1:1', null, false)).toBeNull();
  });
});
