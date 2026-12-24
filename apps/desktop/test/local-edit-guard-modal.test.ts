import { formatLocalEditTime } from '@tpr/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  LocalEditGuardModalView,
  type LocalEditGuardModalViewProps,
} from '../src/components/LocalEditGuardModal.js';

function renderGuard(overrides: Partial<LocalEditGuardModalViewProps> = {}): string {
  const props: LocalEditGuardModalViewProps = {
    sourceLabel: '在线自动更新数据库（v2026.12.01）',
    lastEditedAt: '2026-12-24T05:30:00.000Z',
    databaseName: '东方桃图吧大书库',
    busy: false,
    exporting: false,
    onExportBackup: () => {},
    onGoMerge: () => {},
    onDiscardAndProceed: () => {},
    onCancel: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(createElement(LocalEditGuardModalView, props));
}

describe('LocalEditGuardModalView', () => {
  it('展示未导出编辑警告、上次编辑时间、触发来源与三个明确操作按钮', () => {
    const editedAt = '2026-12-24T05:30:00.000Z';
    const html = renderGuard({ lastEditedAt: editedAt });
    expect(html).toContain('检测到本地有未导出的编辑改动');
    expect(html).toContain('东方桃图吧大书库');
    expect(html).toContain(formatLocalEditTime(editedAt));
    expect(html).toContain('在线自动更新数据库（v2026.12.01）');
    expect(html).toContain('先导出当前全库备份');
    expect(html).toContain('改去合并数据库（保留本地改动）');
    expect(html).toContain('放弃本地改动并继续覆盖');
  });

  it('导出备份进行中时禁用操作并展示进度文案', () => {
    const html = renderGuard({ exporting: true });
    expect(html).toContain('正在导出当前全库备份…');
    expect(html).toContain('操作进行中，暂不可关闭');
  });

  it('已载入本地书库但无未导出记录时，触发导入仍弹出覆盖确认弹窗', () => {
    const html = renderGuard({
      hasUnexportedLocalEdits: false,
      lastEditedAt: null,
      sourceLabel: '选择本地 .tpr 数据库覆盖当前书库',
    });
    expect(html).toContain('即将覆盖当前本地书库');
    expect(html).toContain('先导出当前全库备份');
    expect(html).toContain('改去合并数据库（保留本地改动）');
    expect(html).toContain('确认继续覆盖导入');
  });
});
