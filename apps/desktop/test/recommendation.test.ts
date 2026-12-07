import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { RecommendationList } from '../src/components/Recommendation.js';

const render = (recommendations: Array<{ author?: string; text: string }>) =>
  renderToStaticMarkup(createElement(RecommendationList, { recommendations }));

describe('RecommendationList', () => {
  test('按 Markdown 渲染行内标记，不注入 HTML', () => {
    const html = render([{ text: '**粗体** 与 `code` 与 [示例](https://example.com)' }]);

    expect(html).toMatch(/<strong[^>]*>粗体<\/strong>/);
    expect(html).toMatch(/<code[^>]*>code<\/code>/);
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).not.toContain('<b>');
  });

  test('列表与段落内换行', () => {
    const html = render([{ text: '- 甲\n- 乙' }, { text: '第一行\n第二行' }]);

    expect(html).toContain('<ul class="ml-5 space-y-1 list-disc">');
    expect(html).toContain('<li>甲</li>');
    expect(html).toContain('<li>乙</li>');
    expect(html).toContain('第一行<br/>第二行');
  });

  test('署名独占一行，正文带上段距类名', () => {
    const html = render([{ author: '青', text: '推荐' }]);

    expect(html).toContain('<p class="mt-1 text-xs text-muted-foreground">@青</p>');
    expect(html).toContain('space-y-1.5 text-sm leading-6');
    expect(html).toContain('rounded-lg border-l-2 border-accent/60');
  });

  test('没有署名时不渲染署名行，dense 用更小字号', () => {
    const html = renderToStaticMarkup(
      createElement(RecommendationList, {
        recommendations: [{ text: '只有正文' }],
        dense: true,
      }),
    );

    expect(html).not.toContain('text-muted-foreground">@');
    expect(html).toContain('space-y-1 text-xs leading-5');
  });
});
