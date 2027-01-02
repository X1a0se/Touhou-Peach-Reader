import type { TagRef } from '@tpr/core';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

let stateHarness: ((initial: unknown) => [unknown, (next: unknown) => void]) | null = null;

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const defaultState = actual.useState;
  return {
    ...actual,
    useState: (initial: unknown) => (stateHarness ? stateHarness(initial) : defaultState(initial)),
  };
});

import { DualTagList } from '../src/components/work/DualTagList.js';

const SAMPLE_TAGS: TagRef[] = [
  { id: 'c1', name: '博丽灵梦', category: 'character' },
  { id: 'c2', name: '雾雨魔理沙', category: 'character' },
  { id: 'c3', name: '十六夜咲夜', category: 'character' },
  { id: 'p1', name: '日常', category: 'plot' },
  { id: 'p2', name: '甜文', category: 'plot' },
  { id: 'p3', name: '治愈', category: 'plot' },
];

function renderHtml(props: Parameters<typeof DualTagList>[0]): string {
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(DualTagList, props)));
}

function collectElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>>[] {
  const results: ReactElement<Record<string, unknown>>[] = [];
  const visit = (current: ReactNode) => {
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }
    if (!isValidElement<Record<string, unknown>>(current)) return;
    if (predicate(current)) results.push(current);
    if ('children' in current.props) {
      visit(current.props.children as ReactNode);
    }
  };
  visit(node);
  return results;
}

describe('DualTagList', () => {
  it('空标签列表不渲染任何内容', () => {
    expect(renderHtml({ tags: [] })).toBe('');
  });

  it('默认非 compact 模式不带 tpr-tag-chip--sm，超出 maxVisible 时折叠并显示 +N', () => {
    const html = renderHtml({ tags: SAMPLE_TAGS, maxVisible: 4 });
    expect(html).not.toContain('tpr-tag-chip--sm');
    // maxVisible=4 时角色配额 2 + 剧情配额 2，剩余 2 个折叠
    expect(html).toContain('博丽灵梦');
    expect(html).toContain('雾雨魔理沙');
    expect(html).not.toContain('十六夜咲夜');
    expect(html).toContain('日常');
    expect(html).toContain('甜文');
    expect(html).not.toContain('治愈');
    expect(html).toContain('>+2</button>');
    expect(html).toContain('aria-expanded="false"');
  });

  it('compact 模式为标签胶囊和 +N 切换按钮同时应用 tpr-tag-chip--sm', () => {
    const html = renderHtml({ tags: SAMPLE_TAGS, maxVisible: 4, compact: true });
    // 4 个可见标签 + 1 个 +2 切换按钮 = 5 处 tpr-tag-chip--sm
    expect(html.match(/tpr-tag-chip--sm/g)).toHaveLength(5);
    expect(html).toMatch(/class="[^"]*tpr-tag-chip--toggle[^"]*tpr-tag-chip--sm[^"]*"/);
  });

  it('maxVisible 为 Infinity 时全量展示所有标签且不渲染折叠按钮', () => {
    const html = renderHtml({ tags: SAMPLE_TAGS, maxVisible: Number.POSITIVE_INFINITY });
    for (const tag of SAMPLE_TAGS) {
      expect(html).toContain(tag.name);
    }
    expect(html).not.toContain('tpr-tag-chip--toggle');
  });

  it('点击 +N 展开全部标签、点击收起恢复折叠，且点击标签与按钮均阻止冒泡', () => {
    let expandedState = false;
    stateHarness = (initial) => {
      const value = expandedState ?? Boolean(initial);
      return [
        value,
        (next) => {
          expandedState =
            typeof next === 'function'
              ? (next as (prev: boolean) => boolean)(value)
              : Boolean(next);
        },
      ];
    };

    const clickAndCheckStopPropagation = (
      el: ReactElement<Record<string, unknown>> | undefined,
    ) => {
      expect(el).toBeDefined();
      const handler = el?.props.onClick;
      expect(typeof handler).toBe('function');
      const event = { stopPropagation: vi.fn() };
      (handler as (e: typeof event) => void)(event);
      expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    };

    try {
      const renderTree = () => DualTagList({ tags: SAMPLE_TAGS, maxVisible: 4, compact: true });

      // 1. 初始折叠态
      const collapsedTree = renderTree();
      const collapsedLinks = collectElements(
        collapsedTree,
        (el) => typeof el.props.to === 'string',
      );
      const expandButtons = collectElements(collapsedTree, (el) => el.type === 'button');
      expect(collapsedLinks).toHaveLength(4);
      expect(expandButtons).toHaveLength(1);
      expect(expandButtons[0]?.props.children).toEqual(['+', 2]);
      expect(expandButtons[0]?.props['aria-expanded']).toBe('false');
      expect(String(expandButtons[0]?.props.className)).toContain('tpr-tag-chip--sm');

      // 点击标签链接不冒泡
      clickAndCheckStopPropagation(collapsedLinks[0]);

      // 2. 点击 +2 展开全部标签且不冒泡
      clickAndCheckStopPropagation(expandButtons[0]);

      const expandedTree = renderTree();
      const expandedLinks = collectElements(expandedTree, (el) => typeof el.props.to === 'string');
      const collapseButtons = collectElements(expandedTree, (el) => el.type === 'button');
      expect(expandedLinks).toHaveLength(SAMPLE_TAGS.length);
      for (const link of expandedLinks) {
        expect(String(link.props.className)).toContain('tpr-tag-chip--sm');
      }
      expect(collapseButtons).toHaveLength(1);
      expect(collapseButtons[0]?.props.children).toBe('收起');
      expect(collapseButtons[0]?.props['aria-expanded']).toBe('true');
      expect(String(collapseButtons[0]?.props.className)).toContain('tpr-tag-chip--sm');

      // 3. 点击收起恢复折叠且不冒泡
      clickAndCheckStopPropagation(collapseButtons[0]);

      const recollapsedTree = renderTree();
      const recollapsedLinks = collectElements(
        recollapsedTree,
        (el) => typeof el.props.to === 'string',
      );
      const reExpandButtons = collectElements(recollapsedTree, (el) => el.type === 'button');
      expect(recollapsedLinks).toHaveLength(4);
      expect(reExpandButtons).toHaveLength(1);
      expect(reExpandButtons[0]?.props.children).toEqual(['+', 2]);
    } finally {
      stateHarness = null;
    }
  });
});
