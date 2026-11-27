import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HomeEmptyState } from '../src/components/HomeEmptyState.js';

const noop = () => undefined;
const render = (busy: boolean) =>
  renderToStaticMarkup(
    createElement(HomeEmptyState, { busy, onDownload: noop, onPick: noop, onFiles: noop }),
  );

describe('首页空状态', () => {
  it('先给在线下载，再给本地导入', () => {
    const html = render(false);
    const download = html.indexOf('下载官方数据库');
    expect(download).toBeGreaterThan(-1);
    expect(html.indexOf('选择本地 .tpr 文件')).toBeGreaterThan(download);
  });

  it('忙碌时两个按钮都禁用', () => {
    expect(render(true).match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
