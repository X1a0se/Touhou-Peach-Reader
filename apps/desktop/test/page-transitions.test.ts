import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PageTransition } from '../src/components/motion/PageTransition.js';
import {
  CardGridSkeleton,
  DetailPageSkeleton,
  ReaderPageSkeleton,
} from '../src/components/motion/PaperSkeletons.js';
import { TopLoadingBar } from '../src/components/motion/TopLoadingBar.js';
import {
  DelayedSearchResultsSkeleton,
  SearchResultsSkeleton,
} from '../src/search/SearchResultsSkeleton.js';

const tokensCss = readFileSync(
  fileURLToPath(new URL('../src/styles/tokens.css', import.meta.url)),
  'utf8',
);
const transitionsCss = readFileSync(
  fileURLToPath(new URL('../src/styles/transitions.css', import.meta.url)),
  'utf8',
);

describe('纸感骨架屏（3 套结构）', () => {
  it('卡片网格骨架屏按 count 渲染且带 aria-busy', () => {
    const html = renderToStaticMarkup(createElement(CardGridSkeleton, { count: 4 }));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('tpr-skel-block');
    expect(html).toContain('tpr-skel-pill');
    expect(html.match(/tpr-paper-card/g)).toHaveLength(4);
  });

  it('详情页骨架屏包含头图区与章节目录占位', () => {
    const html = renderToStaticMarkup(createElement(DetailPageSkeleton, { chapterRows: 5 }));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('tpr-series-page');
    expect(html).toContain('tpr-skel-block--framed');
  });

  it('长文阅读器骨架屏支持完整模式与正文内嵌模式', () => {
    const fullHtml = renderToStaticMarkup(createElement(ReaderPageSkeleton));
    expect(fullHtml).toContain('tpr-skel-reader-sheet');
    expect(fullHtml).toContain('tpr-skel-indent');

    const embeddedHtml = renderToStaticMarkup(
      createElement(ReaderPageSkeleton, { embedded: true }),
    );
    expect(embeddedHtml).not.toContain('tpr-skel-reader-sheet');
    expect(embeddedHtml).toContain('tpr-skel-indent');
  });

  it('搜索结果骨架屏自适应 list / grid 布局且延迟包装首帧不闪烁', () => {
    const listHtml = renderToStaticMarkup(
      createElement(SearchResultsSkeleton, { viewMode: 'list', count: 3 }),
    );
    expect(listHtml).toContain('aria-busy="true"');
    expect(listHtml).toContain('tpr-search-results-list');
    expect(listHtml.match(/tpr-search-skel-card/g)).toHaveLength(3);

    const gridHtml = renderToStaticMarkup(
      createElement(SearchResultsSkeleton, { viewMode: 'grid', count: 2 }),
    );
    expect(gridHtml).toContain('tpr-search-results-grid');
    expect(gridHtml.match(/tpr-search-skel-card/g)).toHaveLength(2);

    const delayedHtml = renderToStaticMarkup(
      createElement(DelayedSearchResultsSkeleton, { active: true, viewMode: 'list' }),
    );
    expect(delayedHtml).toBe('');
  });
});

describe('顶部极细加载条与页面切换包装', () => {
  it('TopLoadingBar 首帧默认隐藏（防 150ms 内闪烁）', () => {
    const html = renderToStaticMarkup(createElement(TopLoadingBar, { loading: true }));
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('is-visible');
  });

  it('PageTransition 初始挂载不触发多余位移，直接渲染子内容', () => {
    const html = renderToStaticMarkup(
      createElement(
        PageTransition,
        { transitionKey: '/articles', reducedMotion: false },
        createElement('div', null, '正文内容'),
      ),
    );
    expect(html).toContain('tpr-page-transition-stage');
    expect(html).not.toContain('is-entering');
    expect(html).toContain('正文内容');
  });
});

describe('动效与 5 套配色 Token 契约', () => {
  it('tokens.css 定义 180ms 页面进入、150ms 延迟与 5 套配色', () => {
    expect(tokensCss).toContain('--tpr-motion-page-enter: 180ms');
    expect(tokensCss).toContain('--tpr-loading-delay: 150ms');
    expect(tokensCss).toContain('--tpr-loading-bar-height: 2.5px');
    expect(tokensCss).toContain('--tpr-skeleton-bg:');
    for (const palette of ['bamboo', 'moon', 'scarlet', 'ink']) {
      expect(tokensCss).toContain(`[data-palette="${palette}"]`);
    }
  });

  it('transitions.css 在 reduceMotion 与系统偏好下关闭动画与呼吸效果', () => {
    expect(transitionsCss).toContain(
      '[data-reduce-motion="true"] .tpr-page-transition-stage.is-entering',
    );
    expect(transitionsCss).toContain('[data-reduce-motion="true"] .tpr-skel-block');
    expect(transitionsCss).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
