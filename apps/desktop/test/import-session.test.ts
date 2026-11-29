import { describe, expect, it } from 'vitest';
import {
  createImportSession,
  reduceImportSession,
  type ImportSession,
} from '../src/editor/import-session.js';
import type { ImportOptions, ImportPlan } from '@tpr/core';

const OPTIONS: ImportOptions = { mode: 'series', content: 'text', ocrPlacement: 'after' };

const PLAN: ImportPlan = {
  title: '月面旅行记',
  mode: 'series',
  warnings: [],
  chapters: [
    {
      key: 'chapter-1',
      title: '第一章',
      markdown: '# 第一章\n\n正文',
      blockIds: ['b1'],
      imageIds: [],
      characterTagIds: [],
      plotTagIds: [],
    },
  ],
};

/** 走到「预览」状态，后面的用例都从这里起跳。 */
function preview(databaseId = 'db-1'): ImportSession {
  const started = reduceImportSession(createImportSession(databaseId), {
    type: 'start',
    taskId: 1,
    options: OPTIONS,
  });
  return reduceImportSession(started, {
    type: 'resolved',
    taskId: 1,
    source: { title: '月面旅行记', blocks: [], warnings: [] },
    plan: PLAN,
    assets: [],
    warnings: [],
  });
}

describe('editor: 智能导入会话', () => {
  it('ignoresStaleResultAfterCancel: 取消后迟到的解析结果不覆盖当前任务', () => {
    let session = reduceImportSession(createImportSession('db-1'), {
      type: 'start',
      taskId: 1,
      options: OPTIONS,
    });
    expect(session.phase).toBe('resolving');

    session = reduceImportSession(session, { type: 'cancel' });
    expect(session.phase).toBe('idle');

    const stale = reduceImportSession(session, {
      type: 'resolved',
      taskId: 1,
      source: { title: '月面旅行记', blocks: [], warnings: [] },
      plan: PLAN,
      assets: [],
      warnings: [],
    });
    expect(stale.plan).toBeNull();
    expect(stale.phase).toBe('idle');

    // 新一代任务的结果仍然能进来。
    const started = reduceImportSession(stale, { type: 'start', taskId: 2, options: OPTIONS });
    const fresh = reduceImportSession(started, {
      type: 'resolved',
      taskId: 2,
      source: { title: '月面旅行记', blocks: [], warnings: [] },
      plan: PLAN,
      assets: [],
      warnings: [],
    });
    expect(fresh.phase).toBe('preview');
    expect(fresh.plan).toEqual(PLAN);
  });

  it('keepsPreviewOnApiFailure: AI 请求失败保留预览与正文，只记错误', () => {
    const session = reduceImportSession(preview(), {
      type: 'api-failed',
      message: 'DeepSeek 请求失败（HTTP 500）',
    });
    expect(session.phase).toBe('preview');
    expect(session.plan).toEqual(PLAN);
    expect(session.error).toContain('500');
  });

  it('locksDuplicateConfirm: 提交期间重复确认只发一次请求', () => {
    const confirming = reduceImportSession(preview(), {
      type: 'confirm',
      taskId: 2,
      importId: 'imp-1',
    });
    expect(confirming.phase).toBe('committing');
    expect(confirming.importId).toBe('imp-1');

    const again = reduceImportSession(confirming, {
      type: 'confirm',
      taskId: 3,
      importId: 'imp-2',
    });
    expect(again).toBe(confirming);
    expect(again.taskId).toBe(2);
    expect(again.importId).toBe('imp-1');

    // 提交成功后迟到的旧确认也不会写回。
    const done = reduceImportSession(confirming, {
      type: 'committed',
      taskId: 2,
      receipt: { articleIds: ['a_1'], imageCount: 0 },
    });
    expect(done.phase).toBe('done');
    expect(done.receipt?.articleIds).toEqual(['a_1']);
  });

  it('clearsPreviewOnLibraryChange: 切换书库清空预览与确认目标', () => {
    const session = reduceImportSession(preview('db-1'), {
      type: 'library',
      databaseId: 'db-2',
    });
    expect(session.databaseId).toBe('db-2');
    expect(session.phase).toBe('idle');
    expect(session.plan).toBeNull();
    expect(session.receipt).toBeNull();
  });
});
