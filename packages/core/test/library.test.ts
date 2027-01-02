import { createMemoryPlatform } from '@tpr/platform/memory';
import type { RawDatabase } from '@tpr/schema';
import { makeArticle, makeDatabase, makeTag } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { createLibrary } from '../src/db/library.js';
import { ioFor } from '../src/db/workspace.js';
import { serializeDatabase, writeDatabaseDir } from '../src/db/write.js';
import { createEditor } from '../src/editor/index.js';
import { countWords } from '../src/text/word-count.js';

const markdownFor = (db: RawDatabase): Map<string, string> =>
  new Map(db.articles.map((a) => [a.id, `# ${a.title}\n\n正文内容：${a.id}\n`]));

/** 把库物化成一个源目录，再打成 .tpr —— 模拟"别人做的包"。 */
async function packDatabase(
  db: RawDatabase,
  workDir: string,
): Promise<{ bytes: Uint8Array; markdown: Map<string, string> }> {
  const platform = createMemoryPlatform({ dataDir: workDir });
  const io = ioFor(platform);
  const markdown = markdownFor(db);
  await writeDatabaseDir(io, workDir, serializeDatabase(db, markdown));
  for (const image of db.images) {
    const path = platform.paths.join(workDir, image.file);
    await platform.fs.mkdir(platform.paths.dirname(path));
    await platform.fs.writeBytes(path, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  }
  const zipPath = `${workDir}/out.tpr`;
  await platform.zip.createFromDir(workDir, zipPath, { order: ['manifest.json'] });
  return { bytes: await platform.fs.readBytes(zipPath), markdown };
}

const bodyOf = (db: RawDatabase): string =>
  JSON.stringify({
    authors: db.authors,
    tags: db.tags,
    images: db.images,
    articles: db.articles,
    series: db.series,
    featured: db.featured,
    credits: db.credits,
  });

describe('library: 导入 / 持久化 / 导出 round-trip', () => {
  it('import-snapshot: 导入后 snapshot 可用、计数正确、警告为空', async () => {
    const db = makeDatabase();
    const { bytes } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);

    const outcome = await library.importBytes(bytes);
    expect(outcome.report.ok).toBe(true);
    expect(outcome.report.errors).toEqual([]);
    expect(outcome.snapshot.manifest.databaseId).toBe(db.manifest.databaseId);
    expect(outcome.snapshot.articles.length).toBe(db.articles.length);
    expect(outcome.snapshot.manifest.counts.articles).toBe(db.articles.length);
  });

  it('import-tag-merge: 同类别同名标签自动合并、改写引用并报告', async () => {
    const target = makeTag({ id: 't_000000000001', category: 'plot', name: 'R18' });
    const duplicate = makeTag({
      id: 't_000000000002',
      category: 'plot',
      name: 'ｒ１８',
      aliases: ['成人'],
    });
    const article = makeArticle({
      id: 'a_0000000000000001',
      title: '合并测试',
      plotTagIds: [target.id, duplicate.id],
    });
    const db = makeDatabase(
      { tags: [target, duplicate], articles: [article], series: [], featured: [], credits: [] },
      { withFiles: true },
    );
    const { bytes } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const outcome = await createLibrary(platform).importBytes(bytes);

    expect(outcome.report.ok).toBe(true);
    expect(outcome.mergedTags).toBe(1);
    expect(outcome.snapshot.tags).toHaveLength(1);
    // 整库导入时优先保留带非空 aliases 的条目作为目标
    expect(outcome.snapshot.tags[0]?.id).toBe(duplicate.id);
    expect(outcome.snapshot.tags[0]?.aliases).toContain('成人');
    expect(outcome.snapshot.articles[0]?.plotTagIds).toEqual([duplicate.id]);
    expect(outcome.report.warnings.some((issue) => issue.code === 'W_IMPORT_TAG_MERGED')).toBe(
      true,
    );
    expect(outcome.report.warnings.some((issue) => issue.code === 'W_DUPLICATE_NAME')).toBe(false);
  });

  it('import-restart: 重新建库对象后 restore() 仍能读回同一份数据', async () => {
    const db = makeDatabase();
    const { bytes } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });

    await createLibrary(platform).importBytes(bytes);
    const restored = await createLibrary(platform).restore();

    expect(restored).not.toBeNull();
    expect(restored?.articles.length).toBe(db.articles.length);
    expect(restored?.manifest.databaseId).toBe(db.manifest.databaseId);
  });

  it('import-content: 正文按需读取，内容与包内一致', async () => {
    const db = makeDatabase();
    const { bytes, markdown } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);
    await library.importBytes(bytes);

    for (const article of db.articles) {
      await expect(library.readContent(article.id)).resolves.toBe(markdown.get(article.id));
    }
  });

  it('import-reject: 校验失败时抛 ImportError，不覆盖已有库', async () => {
    const broken = makeDatabase();
    // 重复 id 是 error 级问题（E_DUPLICATE_ID）
    const { bytes } = await packDatabase(
      { ...broken, authors: [...broken.authors, ...broken.authors] },
      '/seed',
    );
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);

    await expect(library.importBytes(bytes)).rejects.toMatchObject({ name: 'ImportError' });
    expect(library.current()).toBeNull();
  });

  it('export-roundtrip: 导出全库再导入，实体逐字段相等', async () => {
    const db = makeDatabase();
    const { bytes } = await packDatabase(db, '/seed');

    const platformA = createMemoryPlatform({ dataDir: '/appA' });
    const libraryA = createLibrary(platformA);
    await libraryA.importBytes(bytes);

    const exported = await libraryA.export({ all: true });
    expect(exported.warnings).toEqual([]);
    expect(exported.fileName.endsWith('.tpr')).toBe(true);
    expect(exported.counts.articles).toBe(db.articles.length);

    const platformB = createMemoryPlatform({ dataDir: '/appB' });
    const libraryB = createLibrary(platformB);
    await libraryB.importBytes(exported.bytes);

    const a = libraryA.current();
    const b = libraryB.current();
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(bodyOf(b?.db as RawDatabase)).toBe(bodyOf(a?.db as RawDatabase));
  });

  it('export-direct: exportToPath 直写目标、不把 ZIP 读回 JS，且清理临时目录', async () => {
    const db = makeDatabase();
    const { bytes } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);
    await library.importBytes(bytes);

    await platform.fs.mkdir('/out');
    const target = '/out/backup.tpr';
    const readPaths: string[] = [];
    const readBytes = platform.fs.readBytes.bind(platform.fs);
    platform.fs.readBytes = async (path: string) => {
      readPaths.push(path);
      return readBytes(path);
    };

    const summary = await library.exportToPath({ all: true }, target);
    expect(summary.fileName).toBe('backup.tpr');
    expect(summary.warnings).toEqual([]);
    expect(summary.counts.articles).toBe(db.articles.length);
    expect(await platform.fs.exists(target)).toBe(true);
    expect(readPaths).not.toContain(target);

    const exportsDir = platform.paths.join(platform.paths.dataDir, 'exports');
    if (await platform.fs.exists(exportsDir)) {
      expect(await platform.fs.listDir(exportsDir)).toEqual([]);
    }

    const reopened = await createLibrary(createMemoryPlatform({ dataDir: '/appB' })).importBytes(
      await platform.fs.readBytes(target),
    );
    expect(reopened.snapshot.articles.length).toBe(db.articles.length);
  });

  it('export-subset: 只导出一篇时系列不随包，作者/标签按引用裁剪', async () => {
    const db = makeDatabase();
    const { bytes } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);
    await library.importBytes(bytes);

    const short = db.articles.find((a) => a.type === 'short');
    const exported = await library.export({ articles: [short?.id ?? ''] });
    const platformB = createMemoryPlatform({ dataDir: '/appB' });
    const outcome = await createLibrary(platformB).importBytes(exported.bytes);

    expect(outcome.snapshot.articles.length).toBe(1);
    expect(outcome.snapshot.series.length).toBe(0);
    expect(outcome.report.warnings.some((w) => w.code === 'W_DANGLING_SERIES')).toBe(false);
  });

  it('counts-after-edit: 编辑后 manifest.counts 随数组更新，重启后仍正确', async () => {
    const db = makeDatabase();
    const { bytes } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);
    await library.importBytes(bytes);
    const editor = createEditor(platform, library);

    const before = library.snapshot()?.manifest.counts;
    await editor.saveTag({ category: 'character', name: '计数测试标签' });
    await editor.saveAuthor({ canonicalName: '计数测试作者', aliases: [] });
    await editor.deleteArticle(db.articles[0]?.id ?? '');

    const after = library.snapshot();
    expect(after?.manifest.counts.tags).toBe((before?.tags ?? 0) + 1);
    expect(after?.manifest.counts.authors).toBe((before?.authors ?? 0) + 1);
    expect(after?.manifest.counts.articles).toBe((before?.articles ?? 0) - 1);
    expect(after?.manifest.counts.tags).toBe(after?.tags.length);
    expect(after?.manifest.counts.authors).toBe(after?.authors.length);
    expect(after?.manifest.counts.articles).toBe(after?.articles.length);
    expect(after?.manifest.counts.series).toBe(after?.series.length);

    // 落盘后重新打开仍然一致（旧 workspace 也不能显示旧计数）
    const reopened = await createLibrary(platform).restore();
    expect(reopened?.manifest.counts.tags).toBe(after?.manifest.counts.tags);
    expect(reopened?.manifest.counts.articles).toBe(after?.manifest.counts.articles);
  });

  it('rename: 改名写入磁盘、snapshot 与导出文件名同步，重启后仍在', async () => {
    const db = makeDatabase();
    const { bytes } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);
    await library.importBytes(bytes);

    await library.rename('  雾雨图书馆  ');
    expect(library.snapshot()?.manifest.name).toBe('雾雨图书馆');

    // 改名不影响实体数据，后续编辑也不会把名字改回去
    const editor = createEditor(platform, library);
    await editor.saveTag({ category: 'character', name: '改名后标签' });
    expect(library.snapshot()?.manifest.name).toBe('雾雨图书馆');

    const exported = await library.export({ all: true });
    expect(exported.fileName.startsWith('雾雨图书馆-')).toBe(true);

    const reopened = await createLibrary(platform).restore();
    expect(reopened?.manifest.name).toBe('雾雨图书馆');
  });

  it('rename-reject: 空名与超长名被拒绝，原名称与 updatedAt 不变', async () => {
    const db = makeDatabase();
    const { bytes } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);
    await library.importBytes(bytes);
    const before = library.snapshot()?.manifest;

    await expect(library.rename('   ')).rejects.toThrow('数据库名称不能为空');
    await expect(library.rename('x'.repeat(201))).rejects.toThrow('数据库名称不能超过 200 个字符');

    const after = library.snapshot()?.manifest;
    expect(after?.name).toBe(before?.name);
    expect(after?.updatedAt).toBe(before?.updatedAt);

    // 200 字符是允许的上界
    await library.rename('x'.repeat(200));
    expect(library.snapshot()?.manifest.name).toBe('x'.repeat(200));
  });

  it('word-count: 批量统计正文、空输入与缓存失效', async () => {
    const db = makeDatabase();
    const { bytes, markdown } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);
    await library.importBytes(bytes);
    const ids = db.articles.map((article) => article.id);

    const counts = await library.wordCounts(ids);
    expect([...counts.keys()]).toEqual(ids);
    for (const id of ids) {
      expect(counts.get(id)).toBe(countWords(markdown.get(id) ?? ''));
    }
    expect(await library.wordCounts([])).toEqual(new Map());
    expect(await library.wordCount('a_missing_article')).toBe(0);

    const target = ids[0] ?? '';
    expect(await library.wordCount(target)).toBe(countWords(markdown.get(target) ?? ''));
    await library.saveContent(target, '改过的正文');
    expect(await library.wordCount(target)).toBe(countWords('改过的正文'));
    expect((await library.wordCounts([target])).get(target)).toBe(countWords('改过的正文'));
  });

  it('import-commit-wal-companions: 导入 commit 先关闭连接且不删除 database.sqlite 及 -wal/-shm', async () => {
    const db = makeDatabase();
    const { bytes } = await packDatabase(db, '/seed');
    const platform = createMemoryPlatform({ dataDir: '/app' });

    const events: string[] = [];
    const removedPaths: string[] = [];
    let stagingDbPath = '';

    const origBulkWrite = platform.sql.bulkWrite.bind(platform.sql);
    platform.sql.bulkWrite = async (path, statements, opts) => {
      const result = await origBulkWrite(path, statements, opts);
      // 模拟桌面端 WAL 模式在 staging 目录生成伴生文件
      stagingDbPath = path;
      await platform.fs.writeBytes(`${path}-wal`, new Uint8Array([1, 2, 3]));
      await platform.fs.writeBytes(`${path}-shm`, new Uint8Array([4, 5, 6]));
      return result;
    };

    const origClose = platform.sql.close.bind(platform.sql);
    platform.sql.close = async (path) => {
      events.push(`close:${path}`);
      return origClose(path);
    };

    const origRemove = platform.fs.remove.bind(platform.fs);
    platform.fs.remove = async (path, opts) => {
      events.push(`remove:${path}`);
      removedPaths.push(path);
      return origRemove(path, opts);
    };

    const origRename = platform.fs.rename.bind(platform.fs);
    platform.fs.rename = async (from, to) => {
      events.push(`rename:${from}->${to}`);
      return origRename(from, to);
    };

    const outcome = await createLibrary(platform).importBytes(bytes);
    expect(outcome.report.ok).toBe(true);
    expect(stagingDbPath).toMatch(/\/imports\/\d+\/database\.sqlite$/);

    // 不得尝试删除 SQLite 主文件或其 -wal/-shm 伴生文件
    expect(removedPaths).not.toContain(stagingDbPath);
    expect(removedPaths).not.toContain(`${stagingDbPath}-wal`);
    expect(removedPaths).not.toContain(`${stagingDbPath}-shm`);

    // 必须在清理 staging 文件及重命名 staging 目录之前调用 sql.close(stagingDbPath)
    const closeIdx = events.indexOf(`close:${stagingDbPath}`);
    expect(closeIdx).toBeGreaterThanOrEqual(0);
    const stagingDir = platform.paths.dirname(stagingDbPath);
    const firstStagingCleanupIdx = events.findIndex((entry) =>
      entry.startsWith(`remove:${stagingDir}/`),
    );
    expect(firstStagingCleanupIdx).toBeGreaterThan(closeIdx);
    const commitRenameIdx = events.findIndex((entry) => entry.startsWith(`rename:${stagingDir}->`));
    expect(commitRenameIdx).toBeGreaterThan(closeIdx);
  });

  it('import-overwrite-same-database-id: 覆盖导入同 databaseId 前关闭新旧库连接', async () => {
    const dbV1 = makeDatabase();
    const dbV2: RawDatabase = {
      ...dbV1,
      manifest: { ...dbV1.manifest, name: '覆盖后的新库名' },
    };
    const packV1 = await packDatabase(dbV1, '/seed1');
    const packV2 = await packDatabase(dbV2, '/seed2');
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);

    await library.importBytes(packV1.bytes);

    const events: string[] = [];
    const origClose = platform.sql.close.bind(platform.sql);
    platform.sql.close = async (path) => {
      events.push(`close:${path}`);
      return origClose(path);
    };
    const origRename = platform.fs.rename.bind(platform.fs);
    platform.fs.rename = async (from, to) => {
      events.push(`rename:${from}->${to}`);
      return origRename(from, to);
    };

    const outcome = await library.importBytes(packV2.bytes);
    expect(outcome.snapshot.manifest.name).toBe('覆盖后的新库名');

    const targetDir = `/app/workspace/${dbV1.manifest.databaseId}`;
    const targetDb = `${targetDir}/database.sqlite`;
    const closeOldIdx = events.indexOf(`close:${targetDb}`);
    const renameOldToBakIdx = events.findIndex((entry) =>
      entry.startsWith(`rename:${targetDir}->${targetDir}.bak-`),
    );
    expect(closeOldIdx).toBeGreaterThanOrEqual(0);
    expect(renameOldToBakIdx).toBeGreaterThan(closeOldIdx);

    const restored = await createLibrary(platform).restore();
    expect(restored?.manifest.name).toBe('覆盖后的新库名');
  });
});
