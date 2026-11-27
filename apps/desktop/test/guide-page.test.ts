import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { GuideContent } from '../src/pages/GuidePage.js';

const render = (): string => {
  const router = createMemoryRouter([
    { path: '/', element: createElement(GuideContent, { onReplay: () => undefined }) },
  ]);
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
};

describe('新手教程页', () => {
  it('两章共 9 步，按顺序渲染步骤标题', () => {
    const html = render();
    const headings = [...html.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map((m) => m[1]);
    expect(headings).toHaveLength(9);
    expect(headings.slice(0, 6)).toEqual([
      '欢迎来到东方桃图吧大书库',
      '第一步：导入数据库',
      '找文章',
      '不知道看什么？',
      '收藏与足迹',
      '调成你喜欢的样子',
    ]);
    expect(headings.slice(6)).toEqual(['自己录入和整理', '导出与分享', '合并别人的数据库']);
  });

  it('两个章节标题与两个「重新播放」按钮', () => {
    const html = render();
    expect([...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((m) => m[1])).toEqual([
      '基础',
      '进阶功能',
    ]);
    expect([...html.matchAll(/重新播放/g)]).toHaveLength(2);
  });

  it('「去看看」链接指向对应页面', () => {
    const html = render();
    expect(html).toContain('href="#/import"');
    expect(html).toContain('href="#/merge"');
  });
});
