import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { Sidebar } from '../src/shell/Sidebar.js';

/** 侧边栏里有 NavLink，需要路由上下文；用内存路由把它渲染成静态 HTML。 */
function render(collapsed: boolean): string {
  const router = createMemoryRouter([
    { path: '/', element: createElement(Sidebar, { collapsed }) },
  ]);
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

describe('侧边栏', () => {
  it('有主导航语义与四个分组标题', () => {
    const html = render(false);
    expect(html).toContain('aria-label="主导航"');
    for (const label of ['阅读', '我的', '创作与管理', '其他']) expect(html).toContain(label);
  });

  it('关键条目带引导锚点', () => {
    const html = render(false);
    expect(html).toContain('data-tour="nav-import"');
    expect(html).toContain('data-tour="nav-merge"');
  });

  it('收起时文字标签保留给读屏，不做删除', () => {
    const html = render(true);
    expect(html).toContain('sr-only');
    expect(html).toContain('文章库');
  });
});
