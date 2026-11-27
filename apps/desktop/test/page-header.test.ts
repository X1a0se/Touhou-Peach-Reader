import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IconHome, PageHeader, Skeleton } from '@tpr/ui';

describe('PageHeader', () => {
  it('渲染标题、说明与操作区', () => {
    const html = renderToStaticMarkup(
      createElement(PageHeader, { title: '文章库', description: '全部作品', actions: 'X' }),
    );
    expect(html).toContain('<h1');
    expect(html).toContain('tpr-heading');
    expect(html).toContain('全部作品');
    expect(html).toContain('X');
  });

  it('没有说明时不渲染空段落', () => {
    expect(renderToStaticMarkup(createElement(PageHeader, { title: '收藏' }))).not.toContain('<p');
  });
});

describe('图标与骨架屏', () => {
  it('图标无 title 时对读屏隐藏，有 title 时带 <title>', () => {
    expect(renderToStaticMarkup(createElement(IconHome))).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(createElement(IconHome, { title: '首页' }))).toContain(
      '<title>首页</title>',
    );
  });

  it('骨架屏按 lines 渲染行数且对读屏隐藏', () => {
    const html = renderToStaticMarkup(createElement(Skeleton, { lines: 3 }));
    expect(html).toContain('aria-hidden="true"');
    expect(html.match(/tpr-shimmer/g)).toHaveLength(3);
  });
});
