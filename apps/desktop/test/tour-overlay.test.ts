import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TUTORIAL } from '../src/onboarding/steps.js';
import { TourOverlay } from '../src/onboarding/TourOverlay.js';

const noop = () => undefined;
const centered = { highlight: null, card: { top: 0, left: 0 }, centered: true };
const props = (chapter: 'basic' | 'advanced', index: number) => ({
  tour: { open: true, chapter, index } as const,
  step: TUTORIAL[chapter][index]!,
  total: TUTORIAL[chapter].length,
  placement: centered,
  onNext: noop,
  onPrev: noop,
  onClose: noop,
  onContinueAdvanced: noop,
});

describe('引导浮层', () => {
  it('关闭时不渲染', () => {
    const html = renderToStaticMarkup(
      createElement(TourOverlay, { ...props('basic', 0), tour: { open: false }, step: null }),
    );
    expect(html).toBe('');
  });

  it('第一步：对话框语义、进度、跳过，没有上一步', () => {
    const html = renderToStaticMarkup(createElement(TourOverlay, props('basic', 0)));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('1 / 6');
    expect(html).toContain('跳过');
    expect(html).not.toContain('上一步');
  });

  it('基础章最后一步：开始使用 + 继续了解进阶功能', () => {
    const html = renderToStaticMarkup(createElement(TourOverlay, props('basic', 5)));
    expect(html).toContain('开始使用');
    expect(html).toContain('继续了解进阶功能');
  });

  it('进阶章最后一步没有「继续了解进阶功能」', () => {
    const html = renderToStaticMarkup(createElement(TourOverlay, props('advanced', 2)));
    expect(html).toContain('3 / 3');
    expect(html).not.toContain('继续了解进阶功能');
  });
});
