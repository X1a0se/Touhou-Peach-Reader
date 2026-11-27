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

  it('收起时只淡出文字，可访问名称由 aria-label 保留', () => {
    const expanded = render(false);
    const collapsed = render(true);
    expect(expanded).not.toContain('opacity-0');
    expect(collapsed).toContain('opacity-0');
    expect(collapsed).toContain('aria-label="文章库"');
    expect(collapsed).toContain('aria-hidden="true"');
    // 文字节点仍然存在，读屏与折叠动画都依赖它
    expect(collapsed).toContain('文章库');
  });

  it('折叠宽度只切两个端点，不做逐帧过渡', () => {
    expect(render(false)).toContain('w-60');
    expect(render(true)).toContain('w-14');
  });
});
