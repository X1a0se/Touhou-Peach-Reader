import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { FeaturedRecommendations } from '../src/components/FeaturedRecommendations.js';

const recs = [{ author: '青', text: '**值得一读**' }, { text: '第二条' }];

describe('FeaturedRecommendations', () => {
  test('默认折叠', () => {
    const html = renderToStaticMarkup(
      createElement(FeaturedRecommendations, { recommendations: recs }),
    );

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls=');
    expect(html).toContain('推荐语（2）');
    expect(html).toContain('展开');
    expect(html).toContain('hidden=""');
    expect(html).toMatch(/<strong[^>]*>值得一读<\/strong>/);
  });

  test('defaultExpanded 时展开', () => {
    const html = renderToStaticMarkup(
      createElement(FeaturedRecommendations, { recommendations: recs, defaultExpanded: true }),
    );

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('收起');
    expect(html).not.toContain('hidden=""');
  });

  test('没有推荐语时不渲染折叠按钮', () => {
    const html = renderToStaticMarkup(
      createElement(FeaturedRecommendations, { recommendations: [] }),
    );

    expect(html).not.toContain('<button');
    expect(html).toContain('（暂无推荐语）');
  });

  test('折叠面板与标题行用 useId 关联', () => {
    const html = renderToStaticMarkup(
      createElement(FeaturedRecommendations, { recommendations: recs }),
    );

    const controls = /aria-controls="([^"]+)"/.exec(html)?.[1];
    expect(controls).toBeTruthy();
    expect(html).toContain(`id="${controls}"`);
  });
});
