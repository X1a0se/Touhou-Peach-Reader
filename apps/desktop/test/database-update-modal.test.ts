import type { UpdateCheck } from '@tpr/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DatabaseUpdateModalView,
  type DatabaseUpdateModalViewProps,
  formatPublishedDate,
  formatSourceLabel,
} from '../src/components/DatabaseUpdateModal.js';

const SAMPLE_UPDATE: UpdateCheck = {
  owner: 'X1a0se',
  repo: 'Touhou-Peach-Reader',
  current: 'v2026.10.12',
  tag: 'v2026.12.01',
  latest: 'v2026.12.01',
  publishedAt: '2026-12-01T08:30:00Z',
  upToDate: false,
  assetName: 'touhou-peach-2026.12.01.tpr',
  assetUrl: 'https://github.com/X1a0se/Touhou-Peach-Reader/releases/download/v2026.12.01/db.tpr',
};

function renderModal(overrides: Partial<DatabaseUpdateModalViewProps> = {}): string {
  const props: DatabaseUpdateModalViewProps = {
    status: 'available',
    update: SAMPLE_UPDATE,
    currentVersion: SAMPLE_UPDATE.current,
    sourceLabel: 'GitHub · X1a0se/Touhou-Peach-Reader',
    progress: null,
    errorMessage: null,
    isRechecking: false,
    busy: false,
    onPrimary: () => {},
    onDismiss: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(createElement(DatabaseUpdateModalView, props));
}

describe('DatabaseUpdateModalView', () => {
  it('状态 A（发现新版）渲染版本对比、包元信息、安心提示与两个按钮', () => {
    const html = renderModal();
    expect(html).toContain('数据库有更新');
    expect(html).toContain('v2026.10.12');
    expect(html).toContain('v2026.12.01');
    expect(html).toContain('touhou-peach-2026.12.01.tpr');
    expect(html).toContain('GitHub · X1a0se/Touhou-Peach-Reader');
    expect(html).toContain('2026-12-01');
    expect(html).toContain('本地收藏夹与阅读足迹独立保存，更新数据库不会丢失');
    expect(html).toContain('稍后');
    expect(html).toContain('立即更新');
  });

  it('状态 A 兼容本地「未导入」态并使用虚线空态样式', () => {
    const html = renderModal({
      update: { ...SAMPLE_UPDATE, current: null },
      currentVersion: null,
    });
    expect(html).toContain('未导入');
    expect(html).toContain('tpr-update-version-old is-empty');
  });

  it('状态 B（更新中）渲染下载进度与导入写入索引双阶段，并禁用关闭与按钮', () => {
    const downloading = renderModal({
      status: 'updating',
      progress: { text: '正在下载 18.4 / 42.6 MB…', percent: 43, phaseLabel: '43%' },
    });
    expect(downloading).toContain('正在下载 18.4 / 42.6 MB…');
    expect(downloading).toContain('43%');
    expect(downloading).toContain('aria-valuenow="43"');
    expect(downloading).toContain('更新中…');
    expect(downloading).toContain('更新进行中，暂不可关闭');

    const importing = renderModal({
      status: 'updating',
      progress: { text: '正在导入…', percent: null, phaseLabel: '写入索引' },
    });
    expect(importing).toContain('正在导入…');
    expect(importing).toContain('写入索引');
    expect(importing).toContain('tpr-update-progress-fill is-indeterminate');
  });

  it('状态 C（更新失败）渲染错误提示与「重试更新」按钮', () => {
    const html = renderModal({
      status: 'error',
      errorMessage: '网络请求超时，未能下载最新数据包',
    });
    expect(html).toContain('网络请求超时，未能下载最新数据包');
    expect(html).toContain('重试更新');
    expect(html).toContain('稍后');
  });

  it('状态 D（更新完成）切换绿色成功态、隐藏安心提示与次按钮并显示「开始阅读」', () => {
    const html = renderModal({ status: 'success' });
    expect(html).toContain('数据库已更新');
    expect(html).toContain('tpr-update-modal-icon-box is-success');
    expect(html).toContain('tpr-update-version-new is-success');
    expect(html).toContain('已成功导入');
    expect(html).toContain('本地收藏夹与阅读足迹完好保留，书库索引已同步完成');
    expect(html).toContain('开始阅读');
    expect(html).not.toContain('更新数据库不会丢失');
    expect(html).not.toContain('>稍后<');
  });

  it('状态 E（检查失败）渲染红色错误态、本地版本与源状态卡，并支持重试中态', () => {
    const failed = renderModal({
      status: 'check-error',
      update: null,
      currentVersion: 'v2026.10.12',
      errorMessage: 'GitHub API 请求失败（HTTP 403）',
    });
    expect(failed).toContain('检查更新失败');
    expect(failed).toContain('tpr-update-modal-icon-box is-danger');
    expect(failed).toContain('当前本地版本');
    expect(failed).toContain('v2026.10.12');
    expect(failed).toContain('无法连接');
    expect(failed).toContain('GitHub API 请求失败（HTTP 403）');
    expect(failed).toContain('本地已导入书库可继续离线阅读');
    expect(failed).toContain('关闭');
    expect(failed).toContain('重新检查');

    const rechecking = renderModal({
      status: 'check-error',
      update: null,
      currentVersion: null,
      isRechecking: true,
    });
    expect(rechecking).toContain('正在重试…');
    expect(rechecking).toContain('检查中…');
    expect(rechecking).toContain('手动导入本地 .tpr 文件');
  });

  it('检测到本地未导出编辑改动且自动导入降级时展示高优先级警告提醒', () => {
    const html = renderModal({
      status: 'available',
      hasUnexportedLocalEdits: true,
      lastEditedAt: '2026-12-24T05:30:00.000Z',
      autoImportPaused: true,
    });
    expect(html).toContain('已暂停自动导入更新：检测到本地有未导出的编辑改动');
    expect(html).toContain('上次编辑时间');
    expect(html).toContain('先导出全库备份');
  });
});

describe('DatabaseUpdateModal helpers', () => {
  it('formatPublishedDate 提取 YYYY-MM-DD', () => {
    expect(formatPublishedDate('2026-12-01T08:30:00Z')).toBe('2026-12-01');
    expect(formatPublishedDate(null)).toBeNull();
  });

  it('formatSourceLabel 格式化 GitHub 源地址', () => {
    expect(formatSourceLabel('https://github.com/X1a0se/Touhou-Peach-Reader/releases/latest')).toBe(
      'GitHub · X1a0se/Touhou-Peach-Reader',
    );
    expect(formatSourceLabel('  ')).toBe('未配置更新源');
  });
});
