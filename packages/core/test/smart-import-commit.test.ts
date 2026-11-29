import { createMemoryPlatform } from '@tpr/platform/memory';
import type { Platform } from '@tpr/platform';
import type { RawDatabase } from '@tpr/schema';
import { makeDatabase } from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { createLibrary, type Library } from '../src/db/library.js';
import { ioFor } from '../src/db/workspace.js';
import { databasePathOf } from '../src/db/sql/store.js';
import { serializeDatabase, writeDatabaseDir } from '../src/db/write.js';
import { createEditor } from '../src/editor/index.js';
import type { ImportPlan } from '../src/editor/smart-import.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const emptyDatabase = (): RawDatabase =>
  makeDatabase({ authors: [], tags: [], images: [], articles: [], series: [], featured: [], credits: [] });

/** 把一个 RawDatabase 物化成 .tpr，再 importBytes 打开，得到真实 SQLite 工作区。 */
async function openLibrary(platform: Platform, db: RawDatabase) {
  const seedPlatform = createMemoryPlatform({ dataDir: '/seed' });
  const io = ioFor(seedPlatform);
  const markdown = new Map(db.articles.map((article) => [article.id, '# ' + article.title + '\n\n正文\n']));
  await writeDatabaseDir(io, '/seed', serializeDatabase(db, markdown));
  await seedPlatform.zip.createFromDir('/seed', '/seed/out.tpr', { order: ['manifest.json'] });
  const bytes = await seedPlatform.fs.readBytes('/seed/out.tpr');
  const library = createLibrary(platform);
  const outcome = await library.importBytes(bytes);
  const editor = createEditor(platform, library);
  return { library, editor, databaseId: outcome.snapshot.manifest.databaseId };
}

function dbFileOf(library: Library, platform: Platform): string {
  const current = library.current();
  if (!current) throw new Error('工作区没有打开');
  return databasePathOf(platform, current.dir);
}

const seriesPlan = (): ImportPlan => ({
  title: '月面旅行记',
  mode: 'series',
  sourceUrl: 'https://example.com/thread',
  authorName: '桃作者',
  coverId: 'src-cover',
  warnings: [],
  chapters: [
    {
      key: 'chapter-1',
      title: '第一章 出发',
      markdown: '# 第一章 出发\n\n灵梦出发了。',
      blockIds: ['b1'],
      imageIds: ['src-cover', 'src-ill'],
      characterTagIds: [],
      plotTagIds: [],
    },
    {
      key: 'chapter-2',
      title: '第二章 抵达',
      markdown: '# 第二章 抵达\n\n她们到了月面。',
      blockIds: ['b2'],
      imageIds: [],
      characterTagIds: [],
      plotTagIds: [],
    },
  ],
});

async function stageImages(platform: Platform) {
  await platform.fs.mkdir('/app/imports');
  await platform.fs.writeBytes('/app/imports/cover.png', PNG);
  await platform.fs.writeBytes('/app/imports/ill.png', PNG);
  return [
    { sourceId: 'src-cover', ext: 'png', stagedFile: '/app/imports/cover.png' },
    { sourceId: 'src-ill', ext: 'png', stagedFile: '/app/imports/ill.png' },
  ];
}

describe('editor: 智能导入一次性提交', () => {
  it('storesSeriesInPreviewOrder: 按预览顺序建系列、正文、封面与作者', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const { library, editor, databaseId } = await openLibrary(platform, emptyDatabase());
    const images = await stageImages(platform);

    const receipt = await editor.commitImport({
      databaseId,
      importId: 'imp-1',
      plan: seriesPlan(),
      images,
      author: { newName: '桃作者' },
      status: 'ongoing',
      r18: false,
    });

    expect(receipt.articleIds).toHaveLength(2);
    expect(receipt.imageCount).toBe(2);
    expect(receipt.seriesId).toBeTruthy();

    const snapshot = library.snapshot()!;
    const series = snapshot.series.find((item) => item.id === receipt.seriesId)!;
    expect(series.title).toBe('月面旅行记');
    expect(series.status).toBe('ongoing');
    expect(series.articleIds).toEqual(receipt.articleIds);
    expect(series.sourceUrl).toBe('https://example.com/thread');

    const first = snapshot.articles.find((item) => item.id === receipt.articleIds[0])!;
    const second = snapshot.articles.find((item) => item.id === receipt.articleIds[1])!;
    expect(first.title).toBe('第一章 出发');
    expect(first.type).toBe('series-entry');
    expect(first.seriesId).toBe(series.id);
    expect(second.title).toBe('第二章 抵达');
    expect(await library.readContent(first.id)).toContain('灵梦出发了');

    const author = snapshot.authors.find((item) => item.canonicalName === '桃作者')!;
    expect(author).toBeTruthy();
    expect(first.authorIds).toContain(author.id);

    expect(snapshot.images).toHaveLength(2);
    expect(first.coverImageId).toBeDefined();
    expect(first.illustrationImageIds).toHaveLength(1);
  });


  it('rollsBackBodyAndBlobWhenBatchFails: 事务末尾失败时正文、图片与元数据全量回滚', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const { library, editor, databaseId } = await openLibrary(platform, emptyDatabase());
    const images = await stageImages(platform);
    const dbPath = dbFileOf(library, platform);

    const realBulkWrite = platform.sql.bulkWrite.bind(platform.sql);
    platform.sql.bulkWrite = (path, statements, opts) =>
      realBulkWrite(path, [...statements, { sql: 'INSERT INTO no_such_table VALUES (1)' }], opts);

    await expect(
      editor.commitImport({
        databaseId,
        importId: 'imp-boom',
        plan: seriesPlan(),
        images,
        author: { newName: '桃作者' },
        status: 'ongoing',
        r18: false,
      }),
    ).rejects.toThrow();

    const after = library.snapshot()!;
    expect(after.articles).toHaveLength(0);
    expect(after.series).toHaveLength(0);
    expect(after.images).toHaveLength(0);
    expect(after.authors).toHaveLength(0);
    expect(await platform.sql.query(dbPath, 'SELECT article_id FROM article_contents', [])).toHaveLength(0);
  });

  it('sameImportIdReturnsSameReceipt: 同一 importId 与指纹重复确认返回原回执且不重复写入', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const { library, editor, databaseId } = await openLibrary(platform, emptyDatabase());
    const images = await stageImages(platform);
    const input = {
      databaseId,
      importId: 'imp-same',
      plan: seriesPlan(),
      images,
      author: { newName: '桃作者' },
      status: 'ongoing' as const,
      r18: false,
    };

    const first = await editor.commitImport(input);
    const second = await editor.commitImport(input);

    expect(second).toEqual(first);
    expect(library.snapshot()!.articles).toHaveLength(2);
  });

  it('rejectsWrongLibraryBeforeFirstWrite: 目标库不是当前库时在第一次写入前失败', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const { library, editor, databaseId } = await openLibrary(platform, emptyDatabase());
    const images = await stageImages(platform);

    await expect(
      editor.commitImport({
        databaseId: databaseId + '-other',
        importId: 'imp-wrong',
        plan: seriesPlan(),
        images,
        author: null,
        status: 'ongoing',
        r18: false,
      }),
    ).rejects.toThrow(/书库/);

    expect(library.snapshot()!.articles).toHaveLength(0);
  });

  it('rejectsStaleTagAndDifferentPayloadWithSameId: 过期标签与同 importId 不同内容都被拒绝', async () => {
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const { library, editor, databaseId } = await openLibrary(platform, emptyDatabase());
    const images = await stageImages(platform);

    const stale = seriesPlan();
    stale.chapters[0]!.plotTagIds = ['t_ffffffffffffffff'];
    await expect(
      editor.commitImport({
        databaseId,
        importId: 'imp-stale',
        plan: stale,
        images,
        author: null,
        status: 'ongoing',
        r18: false,
      }),
    ).rejects.toThrow(/标签/);
    expect(library.snapshot()!.articles).toHaveLength(0);

    const first = await editor.commitImport({
      databaseId,
      importId: 'imp-conflict',
      plan: seriesPlan(),
      images,
      author: null,
      status: 'ongoing',
      r18: false,
    });
    expect(first.articleIds).toHaveLength(2);

    const changed = seriesPlan();
    changed.title = '换了标题的导入';
    await expect(
      editor.commitImport({
        databaseId,
        importId: 'imp-conflict',
        plan: changed,
        images,
        author: null,
        status: 'ongoing',
        r18: false,
      }),
    ).rejects.toThrow(/imp-conflict|不一致|冲突|指纹/);
  });
});

