import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import {
  FeaturedTargetPicker,
  filterTargetOptions,
  type TargetOption,
} from '../src/components/FeaturedTargetPicker.js';

const options: TargetOption[] = [
  { id: 'a_1', label: '幻想乡的春天' },
  { id: 'a_2', label: '永远亭的月' },
  { id: 's_1', label: '红魔馆系列' },
];

describe('filterTargetOptions', () => {
  test('空查询返回全部', () => {
    const result = filterTargetOptions(options, '');
    expect(result.matches).toHaveLength(3);
    expect(result.truncated).toBe(false);
  });

  test('按标题子串匹配', () => {
    expect(filterTargetOptions(options, '春天').matches.map((option) => option.id)).toEqual([
      'a_1',
    ]);
  });

  test('按 id 匹配', () => {
    expect(filterTargetOptions(options, 's_1').matches.map((option) => option.id)).toEqual(['s_1']);
  });

  test('全角与大小写归一化', () => {
    expect(filterTargetOptions(options, 'Ａ_１').matches.map((option) => option.id)).toEqual([
      'a_1',
    ]);
  });

  test('多关键词取交集', () => {
    expect(filterTargetOptions(options, '幻想 春天').matches.map((option) => option.id)).toEqual([
      'a_1',
    ]);
    expect(filterTargetOptions(options, '幻想 永远亭').matches).toHaveLength(0);
  });

  test('超过 limit 时截断并标记', () => {
    const result = filterTargetOptions(options, '', 2);
    expect(result.matches).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });
});

describe('FeaturedTargetPicker', () => {
  test('渲染类型切换与已选目标', () => {
    const html = renderToStaticMarkup(
      createElement(FeaturedTargetPicker, {
        targetType: 'series',
        targetId: 's_1',
        options,
        onTypeChange: () => {},
        onPick: () => {},
        onClear: () => {},
      }),
    );

    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('已选：红魔馆系列');
    expect(html).toContain('清空');
    expect(html).toContain('搜索目标标题或 id');
  });

  test('候选列表列出 id 与标题', () => {
    const html = renderToStaticMarkup(
      createElement(FeaturedTargetPicker, {
        targetType: 'article',
        targetId: '',
        options,
        onTypeChange: () => {},
        onPick: () => {},
        onClear: () => {},
      }),
    );

    expect(html).toContain('幻想乡的春天');
    expect(html).toContain('a_2');
    expect(html).not.toContain('已选：');
  });
});
