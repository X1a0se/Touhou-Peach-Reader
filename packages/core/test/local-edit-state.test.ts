import { createMemoryPlatform } from '@tpr/platform/memory';
import type { RawDatabase } from '@tpr/schema';
import { makeDatabase } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { createLibrary } from '../src/db/library.js';
import {
  EMPTY_LOCAL_EDIT_STATE,
  hasUnexportedLocalEdits,
  normalizeLocalEditState,
  recordFullExport,
  recordFullImport,
  recordLocalEdit,
  resolveAutoUpdateAction,
} from '../src/db/local-edit-state.js';
import { ioFor } from '../src/db/workspace.js';
import { serializeDatabase, writeDatabaseDir } from '../src/db/write.js';
import { createEditor } from '../src/editor/index.js';

async function packDatabase(db: RawDatabase, workDir: string): Promise<Uint8Array> {
  const platform = createMemoryPlatform({ dataDir: workDir });
  const io = ioFor(platform);
  const markdown = new Map(db.articles.map((a) => [a.id, `# ${a.title}\n\n正文：${a.id}\n`]));
  await writeDatabaseDir(io, workDir, serializeDatabase(db, markdown));
  for (const image of db.images) {
    const path = platform.paths.join(workDir, image.file);
    await platform.fs.mkdir(platform.paths.dirname(path));
    await platform.fs.writeBytes(path, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  }
  const zipPath = `${workDir}/out.tpr`;
  await platform.zip.createFromDir(workDir, zipPath, { order: ['manifest.json'] });
  return platform.fs.readBytes(zipPath);
}

describe('local-edit-state: 纯函数脏状态推导与自动更新降级策略', () => {
  it('hasUnexportedLocalEdits 正确推导各时间组合', () => {
    expect(hasUnexportedLocalEdits(EMPTY_LOCAL_EDIT_STATE)).toBe(false);
    expect(
      hasUnexportedLocalEdits({
        lastEditedAt: null,
        lastExportedAt: null,
        lastImportedAt: '2026-12-01T00:00:00.000Z',
      }),
    ).toBe(false);

    // 编辑后未导出、未重导
    expect(
      hasUnexportedLocalEdits({
        lastEditedAt: '2026-12-02T00:00:00.000Z',
        lastExportedAt: null,
        lastImportedAt: '2026-12-01T00:00:00.000Z',
      }),
    ).toBe(true);

    // 全库导出晚于或等于最后编辑时间 -> 清除脏标记
    expect(
      hasUnexportedLocalEdits({
        lastEditedAt: '2026-12-02T00:00:00.000Z',
        lastExportedAt: '2026-12-02T00:00:00.000Z',
        lastImportedAt: '2026-12-01T00:00:00.000Z',
      }),
    ).toBe(false);

    // 导出后再次编辑 -> 重新标脏
    expect(
      hasUnexportedLocalEdits({
        lastEditedAt: '2026-12-03T00:00:00.000Z',
        lastExportedAt: '2026-12-02T00:00:00.000Z',
        lastImportedAt: '2026-12-01T00:00:00.000Z',
      }),
    ).toBe(true);

    // 整库导入晚于最后编辑时间 -> 清除脏标记
    expect(
      hasUnexportedLocalEdits({
        lastEditedAt: '2026-12-02T00:00:00.000Z',
        lastExportedAt: null,
        lastImportedAt: '2026-12-03T00:00:00.000Z',
      }),
    ).toBe(false);
  });

  it('recordLocalEdit 在同毫秒内紧跟导入/导出后依然正确标记为未导出', () => {
    const t = '2026-12-24T12:00:00.000Z';
    const afterImport = recordFullImport(EMPTY_LOCAL_EDIT_STATE, t);
    expect(hasUnexportedLocalEdits(afterImport)).toBe(false);

    const afterEdit = recordLocalEdit(afterImport, t);
    expect(hasUnexportedLocalEdits(afterEdit)).toBe(true);

    const afterExport = recordFullExport(afterEdit, t);
    expect(hasUnexportedLocalEdits(afterExport)).toBe(false);
  });

  it('normalizeLocalEditState 宽容处理损坏或旧结构数据', () => {
    expect(normalizeLocalEditState(null)).toEqual(EMPTY_LOCAL_EDIT_STATE);
    expect(normalizeLocalEditState({ lastEditedAt: 'not-a-date', extra: 123 })).toEqual(
      EMPTY_LOCAL_EDIT_STATE,
    );
    expect(
      normalizeLocalEditState({
        lastEditedAt: '2026-12-24T10:00:00.000Z',
        lastExportedAt: null,
      }),
    ).toEqual({
      lastEditedAt: '2026-12-24T10:00:00.000Z',
      lastExportedAt: null,
      lastImportedAt: null,
    });
  });

  it('resolveAutoUpdateAction 在存在未导出本地改动时将自动导入降级为弹窗拦截', () => {
    expect(
      resolveAutoUpdateAction({
        hasUpdate: false,
        autoImportEnabled: true,
        hasUnexportedLocalEdits: true,
      }),
    ).toBe('none');

    expect(
      resolveAutoUpdateAction({
        hasUpdate: true,
        autoImportEnabled: false,
        hasUnexportedLocalEdits: false,
      }),
    ).toBe('prompt');

    expect(
      resolveAutoUpdateAction({
        hasUpdate: true,
        autoImportEnabled: true,
        hasUnexportedLocalEdits: false,
      }),
    ).toBe('auto-import');

    expect(
      resolveAutoUpdateAction({
        hasUpdate: true,
        autoImportEnabled: true,
        hasUnexportedLocalEdits: true,
      }),
    ).toBe('prompt-dirty-guard');
  });
});

describe('library: 本地编辑脏状态流转与持久化', () => {
  it('导入 -> 编辑 -> 重启保留 -> 部分导出不清除 -> 全库导出清除 -> 再次编辑 -> 整库覆盖重置', async () => {
    const db = makeDatabase();
    const bytes = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });

    let tick = Date.parse('2026-12-24T10:00:00.000Z');
    const nextClock = () => {
      tick += 1000;
      return new Date(tick).toISOString();
    };

    const library = createLibrary(platform, { now: nextClock });
    const editor = createEditor(platform, library);
    let notifications = 0;
    const unsubscribe = library.subscribeLocalEditState(() => {
      notifications += 1;
    });

    // 1. 首次导入：干净状态
    await library.importBytes(bytes);
    expect(library.hasUnexportedLocalEdits()).toBe(false);
    expect(library.localEditState().lastImportedAt).not.toBeNull();
    expect(library.localEditState().lastEditedAt).toBeNull();
    expect(notifications).toBeGreaterThan(0);

    // 2. 编辑器写入：标记为未导出本地改动
    await editor.saveTag({ category: 'plot', name: '脏状态测试标签' });
    expect(library.hasUnexportedLocalEdits()).toBe(true);
    const editedAt = library.localEditState().lastEditedAt;
    expect(editedAt).not.toBeNull();

    // 3. 模拟重启恢复：未导出标记依然保留
    const restarted = createLibrary(platform, { now: nextClock });
    await restarted.restore();
    expect(restarted.hasUnexportedLocalEdits()).toBe(true);
    expect(restarted.localEditState().lastEditedAt).toBe(editedAt);

    // 4. 部分导出（单篇）不清除未导出标记
    const shortArticle = db.articles.find((a) => a.type === 'short');
    expect(shortArticle).toBeDefined();
    await restarted.export({ articles: [shortArticle?.id ?? ''] });
    expect(restarted.hasUnexportedLocalEdits()).toBe(true);

    // 5. 全库导出成功后清除未导出警告标记，并持久化
    await restarted.export({ all: true });
    expect(restarted.hasUnexportedLocalEdits()).toBe(false);
    expect(restarted.localEditState().lastExportedAt).not.toBeNull();

    const afterExportRestart = createLibrary(platform, { now: nextClock });
    await afterExportRestart.restore();
    expect(afterExportRestart.hasUnexportedLocalEdits()).toBe(false);

    // 6. 再次编辑正文 -> 重新标脏
    await afterExportRestart.saveContent(shortArticle?.id ?? '', '# 修改后的正文\n');
    expect(afterExportRestart.hasUnexportedLocalEdits()).toBe(true);

    // 7. 导入失败回滚不清除未导出标记
    const brokenBytes = await packDatabase(
      { ...db, authors: [...db.authors, ...db.authors] },
      '/seed-broken',
    );
    await expect(afterExportRestart.importBytes(brokenBytes)).rejects.toMatchObject({
      name: 'ImportError',
    });
    expect(afterExportRestart.hasUnexportedLocalEdits()).toBe(true);

    // 8. 确认覆盖导入成功后清除未导出标记
    await afterExportRestart.importBytes(bytes);
    expect(afterExportRestart.hasUnexportedLocalEdits()).toBe(false);

    unsubscribe();
  });

  it('exportToPath 全库直写导出成功后同样清除未导出标记', async () => {
    const db = makeDatabase();
    const bytes = await packDatabase(db, '/seed-direct');
    const platform = createMemoryPlatform({ dataDir: '/app-direct' });
    const library = createLibrary(platform);

    await library.importBytes(bytes);
    await library.rename('修改后的书库名');
    expect(library.hasUnexportedLocalEdits()).toBe(true);

    await platform.fs.mkdir('/out');
    await library.exportToPath({ all: true }, '/out/full-backup.tpr');
    expect(library.hasUnexportedLocalEdits()).toBe(false);
  });
});
