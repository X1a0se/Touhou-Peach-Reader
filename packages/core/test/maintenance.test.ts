import { createMemoryPlatform } from '@tpr/platform/memory';
import type { RawDatabase } from '@tpr/schema';
import {
  makeArticle,
  makeAuthor,
  makeDatabase,
  makeImage,
  makeSeries,
  makeTag,
} from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { createLibrary, type Library } from '../src/db/library.js';
import { toSnapshot } from '../src/db/snapshot.js';
import { readImageBlob } from '../src/db/sql/store.js';
import { ioFor } from '../src/db/workspace.js';
import { serializeDatabase, writeDatabaseDir } from '../src/db/write.js';
import {
  applyBatchArticleEdit,
  applyBatchDeleteArticles,
  countAuthorImpact,
  createEditor,
  DEFAULT_IMAGE_BYTES_BY_KIND,
  type Editor,
  findOrphanImages,
  mergeAuthors,
} from '../src/editor/index.js';

async function openDatabase(
  source: RawDatabase = makeDatabase(),
  contents?: Map<string, string>,
): Promise<{
  platform: ReturnType<typeof createMemoryPlatform>;
  library: Library;
  editor: Editor;
  db: RawDatabase;
}> {
  const db = source;
  const seed = createMemoryPlatform({ dataDir: '/seed' });
  const io = ioFor(seed);
  const markdown =
    contents ??
    new Map(
      db.articles.map((article) => [article.id, `# ${article.title}\n\n正文：${article.id}\n`]),
    );
  await writeDatabaseDir(io, '/seed', serializeDatabase(db, markdown));
  for (const image of db.images) {
    const path = seed.paths.join('/seed', image.file);
    await seed.fs.mkdir(seed.paths.dirname(path));
    await seed.fs.writeBytes(path, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
  }
  await seed.zip.createFromDir('/seed', '/seed/out.tpr', { order: ['manifest.json'] });
  const bytes = await seed.fs.readBytes('/seed/out.tpr');

  const platform = createMemoryPlatform({ dataDir: '/app' });
  const library = createLibrary(platform);
  await library.importBytes(bytes);
  return { platform, library, editor: createEditor(platform, library), db };
}

describe('findOrphanImages: 孤儿图片扫描与空间估算', () => {
  it('识别未被封面/插图/正文引用的图片并按用途估算字节数', () => {
    const cover = makeImage({ id: 'i_cover00000000001', kind: 'cover' });
    const illus = makeImage({ id: 'i_illus00000000002', kind: 'illustration' });
    const seriesCover = makeImage({ id: 'i_scovr00000000003', kind: 'cover' });
    const seriesIllus = makeImage({ id: 'i_sillu00000000004', kind: 'illustration' });
    const embeddedMd = makeImage({ id: 'i_embmd00000000005', kind: 'captioned' });
    const embeddedHtml = makeImage({ id: 'i_embht00000000006', kind: 'other' });
    const orphanA = makeImage({ id: 'i_orpha00000000007', kind: 'cover' });
    const orphanB = makeImage({ id: 'i_orphb00000000008', kind: 'illustration' });

    const article = makeArticle({
      id: 'a_art0000000000001',
      coverImageId: cover.id,
      illustrationImageIds: [illus.id],
    });
    const series = makeSeries({
      id: 's_ser0000000000001',
      articleIds: [],
      coverImageId: seriesCover.id,
      illustrationImageIds: [seriesIllus.id],
    });

    const snapshot = toSnapshot(
      makeDatabase({
        images: [
          cover,
          illus,
          seriesCover,
          seriesIllus,
          embeddedMd,
          embeddedHtml,
          orphanA,
          orphanB,
        ],
        articles: [article],
        series: [series],
      }),
    );

    // 仅传 snapshot（不含正文与字节数）时，内嵌图尚不可见，按估算值计算
    const metaOnly = findOrphanImages(snapshot);
    expect(metaOnly.orphans.map((item) => item.image.id)).toEqual([
      embeddedMd.id,
      embeddedHtml.id,
      orphanA.id,
      orphanB.id,
    ]);
    expect(metaOnly.hasEstimated).toBe(true);
    expect(metaOnly.totalBytes).toBe(
      DEFAULT_IMAGE_BYTES_BY_KIND.captioned +
        DEFAULT_IMAGE_BYTES_BY_KIND.other +
        DEFAULT_IMAGE_BYTES_BY_KIND.cover +
        DEFAULT_IMAGE_BYTES_BY_KIND.illustration,
    );

    // 传入正文与精确字节数：排除 Markdown 与 HTML 内嵌图，只剩真正孤儿图
    const withContent = findOrphanImages(snapshot, {
      articleContents: new Map([
        [
          article.id,
          `开头段落\n\n![插图](./${embeddedMd.file})\n\n<img src="${embeddedHtml.file}?v=1" alt="x" />\n`,
        ],
      ]),
      imageByteSizes: new Map([
        [orphanA.id, 12345],
        [orphanB.id, 67890],
      ]),
    });

    expect(withContent.orphans.map((item) => item.image.id)).toEqual([orphanA.id, orphanB.id]);
    expect(withContent.hasEstimated).toBe(false);
    expect(withContent.totalBytes).toBe(12345 + 67890);
    expect(withContent.scannedArticles).toBe(1);
  });

  it('editor.scanOrphanImages 与 deleteImages 端到端扫描并安全清理 SQLite 图片', async () => {
    const { platform, library, editor } = await openDatabase();
    const articleId = library.snapshot()?.articles[0]?.id ?? '';
    expect(articleId).toBeTruthy();

    const embeddedId = await editor.saveImage({
      bytes: new Uint8Array(100),
      ext: 'png',
      kind: 'illustration',
      caption: '正文内嵌图',
    });
    const orphanId = await editor.saveImage({
      bytes: new Uint8Array(256),
      ext: 'png',
      kind: 'other',
      caption: '孤儿图',
    });
    const embeddedFile =
      library.snapshot()?.images.find((image) => image.id === embeddedId)?.file ?? '';
    await library.saveContent(articleId, `正文里嵌入了一张图：\n\n![图](${embeddedFile})\n`);

    const report = await editor.scanOrphanImages();
    expect(report.orphans.map((item) => item.image.id)).toContain(orphanId);
    expect(report.orphans.map((item) => item.image.id)).not.toContain(embeddedId);
    const orphanItem = report.orphans.find((item) => item.image.id === orphanId);
    expect(orphanItem?.bytes).toBe(256);
    expect(orphanItem?.estimated).toBe(false);

    const deleted = await editor.deleteImages([orphanId]);
    expect(deleted).toBe(1);

    const dir = library.current()?.dir ?? '';
    expect(await readImageBlob(platform, dir, orphanId)).toBeNull();
    expect(await readImageBlob(platform, dir, embeddedId)).not.toBeNull();

    const restored = createLibrary(platform);
    await restored.restore();
    expect(restored.snapshot()?.images.some((image) => image.id === orphanId)).toBe(false);
    expect(restored.snapshot()?.images.some((image) => image.id === embeddedId)).toBe(true);
  });
});

describe('mergeAuthors: 重复作者一键合并', () => {
  it('合并主名与别名并去重，替换所有文章与系列的 authorIds/translatorIds 后删除源作者', () => {
    const source = makeAuthor({
      id: 'p_source000001',
      canonicalName: '旧笔名',
      aliases: ['重复别名', '独特旧名'],
    });
    const target = makeAuthor({
      id: 'p_target000002',
      canonicalName: '新规范名',
      aliases: ['重复别名'],
    });
    const untouchedAuthor = makeAuthor({
      id: 'p_other0000003',
      canonicalName: '其他作者',
      aliases: [],
    });

    const art1 = makeArticle({
      id: 'a_merge00000000001',
      authorIds: [source.id, target.id],
      translatorIds: [source.id],
      updatedAt: '2025-01-01T00:00:00.000Z',
    });
    const art2 = makeArticle({
      id: 'a_merge00000000002',
      authorIds: [untouchedAuthor.id],
      translatorIds: [],
      updatedAt: '2025-01-01T00:00:00.000Z',
    });
    const ser1 = makeSeries({
      id: 's_merge00000000001',
      articleIds: [],
      authorIds: [source.id],
      translatorIds: [target.id, source.id],
      updatedAt: '2025-01-01T00:00:00.000Z',
    });

    const db = makeDatabase({
      authors: [source, target, untouchedAuthor],
      articles: [art1, art2],
      series: [ser1],
    });

    const snapshot = toSnapshot(db);
    expect(countAuthorImpact(snapshot, source.id)).toEqual({
      articleCount: 1,
      seriesCount: 1,
      articleAuthorRefs: 1,
      articleTranslatorRefs: 1,
      seriesAuthorRefs: 1,
      seriesTranslatorRefs: 1,
    });

    const stamp = '2026-12-24T00:00:00.000Z';
    const { db: merged, impact } = mergeAuthors(db, source.id, target.id, stamp);

    // 不修改入参
    expect(db.authors).toHaveLength(3);
    expect(impact.articleCount).toBe(1);
    expect(impact.seriesCount).toBe(1);

    // 源作者已删除，目标作者吸收主名与去重后的别名
    expect(merged.authors.map((a) => a.id)).toEqual([target.id, untouchedAuthor.id]);
    const mergedTarget = merged.authors.find((a) => a.id === target.id);
    expect(mergedTarget?.aliases).toEqual(['重复别名', '旧笔名', '独特旧名']);
    expect(mergedTarget?.updatedAt).toBe(stamp);

    // 文章与系列的 authorIds / translatorIds 均替换并去重
    const nextArt1 = merged.articles.find((a) => a.id === art1.id);
    expect(nextArt1?.authorIds).toEqual([target.id]);
    expect(nextArt1?.translatorIds).toEqual([target.id]);
    expect(nextArt1?.updatedAt).toBe(stamp);

    // 无关文章时间戳不被触动
    const nextArt2 = merged.articles.find((a) => a.id === art2.id);
    expect(nextArt2?.updatedAt).toBe('2025-01-01T00:00:00.000Z');

    const nextSer1 = merged.series.find((s) => s.id === ser1.id);
    expect(nextSer1?.authorIds).toEqual([target.id]);
    expect(nextSer1?.translatorIds).toEqual([target.id]);
    expect(nextSer1?.updatedAt).toBe(stamp);
  });

  it('拒绝自合并与不存在的作者，且 editor.mergeAuthors 落盘可恢复', async () => {
    const db = makeDatabase();
    const authorId = db.authors[0]?.id ?? '';
    expect(() => mergeAuthors(db, authorId, authorId)).toThrow(/自身/);
    expect(() => mergeAuthors(db, 'p_missing00001', authorId)).toThrow(/不存在/);

    const { platform, library, editor } = await openDatabase();
    const targetId = library.snapshot()?.authors[0]?.id ?? '';
    const sourceId = await editor.saveAuthor({ canonicalName: '重复笔名A', aliases: ['马甲A'] });
    const artId = await editor.saveArticle({
      type: 'short',
      title: '测试作者合并文章',
      summary: '',
      content: '正文',
      authorIds: [sourceId],
      translatorIds: [sourceId],
      characterTagIds: [],
      plotTagIds: [],
      illustrationImageIds: [],
    });

    const impact = await editor.mergeAuthors(sourceId, targetId);
    expect(impact.articleCount).toBe(1);

    const restored = createLibrary(platform);
    await restored.restore();
    expect(restored.snapshot()?.authors.some((a) => a.id === sourceId)).toBe(false);
    const savedTarget = restored.snapshot()?.authors.find((a) => a.id === targetId);
    expect(savedTarget?.aliases).toContain('重复笔名A');
    expect(savedTarget?.aliases).toContain('马甲A');
    const savedArt = restored.snapshot()?.articles.find((a) => a.id === artId);
    expect(savedArt?.authorIds).toEqual([targetId]);
    expect(savedArt?.translatorIds).toEqual([targetId]);
  });
});

describe('batchEditArticles & batchDeleteArticles: 文章批量编辑与批量删除', () => {
  it('支持批量追加/移除标签、设置/追加作者译者、按序移入系列与批量删除', () => {
    const a1 = makeAuthor({ id: 'p_auth00000001', canonicalName: '作者甲', aliases: [] });
    const a2 = makeAuthor({ id: 'p_auth00000002', canonicalName: '作者乙', aliases: [] });
    const tChar1 = makeTag({ id: 't_char00000001', category: 'character', name: '博丽灵梦' });
    const tChar2 = makeTag({ id: 't_char00000002', category: 'character', name: '雾雨魔理沙' });
    const tPlot1 = makeTag({ id: 't_plot00000001', category: 'plot', name: '日常' });
    const tPlot2 = makeTag({ id: 't_plot00000002', category: 'plot', name: '治愈' });

    const sOld = makeSeries({
      id: 's_old0000000000001',
      title: '旧系列',
      articleIds: ['a_batch00000000001'],
    });
    const sTarget = makeSeries({
      id: 's_new0000000000002',
      title: '目标系列',
      articleIds: ['a_exist00000000000'],
    });

    const artExisting = makeArticle({
      id: 'a_exist00000000000',
      type: 'series-entry',
      seriesId: sTarget.id,
      title: '已有章节',
    });
    const art1 = makeArticle({
      id: 'a_batch00000000001',
      type: 'series-entry',
      seriesId: sOld.id,
      title: '第一篇',
      authorIds: [a1.id],
      translatorIds: [],
      characterTagIds: [tChar1.id],
      plotTagIds: [tPlot1.id],
    });
    const art2 = makeArticle({
      id: 'a_batch00000000002',
      type: 'short',
      title: '第二篇',
      authorIds: [],
      translatorIds: [a1.id],
      characterTagIds: [],
      plotTagIds: [tPlot1.id],
    });

    const db = makeDatabase({
      authors: [a1, a2],
      tags: [tChar1, tChar2, tPlot1, tPlot2],
      series: [sOld, sTarget],
      articles: [artExisting, art1, art2],
      featured: [{ targetType: 'article', targetId: art1.id, recommendations: [{ text: '好文' }] }],
    });

    // 1. 批量标签追加/移除 + 作者追加 + 译者替换 + 按序移入目标系列
    const { db: edited, result } = applyBatchArticleEdit(
      db,
      [art2.id, art1.id],
      {
        addCharacterTagIds: [tChar2.id],
        removeCharacterTagIds: [tChar1.id],
        addPlotTagIds: [tPlot2.id],
        removePlotTagIds: [tPlot1.id],
        authors: { mode: 'add', ids: [a2.id] },
        translators: { mode: 'set', ids: [a2.id] },
        seriesId: sTarget.id,
      },
      '2026-12-24T01:00:00.000Z',
    );

    expect(result.updatedCount).toBe(2);
    expect(result.updatedIds).toEqual([art2.id, art1.id]);

    const nextArt1 = edited.articles.find((a) => a.id === art1.id);
    const nextArt2 = edited.articles.find((a) => a.id === art2.id);
    expect(nextArt1?.characterTagIds).toEqual([tChar2.id]);
    expect(nextArt1?.plotTagIds).toEqual([tPlot2.id]);
    expect(nextArt1?.authorIds).toEqual([a1.id, a2.id]);
    expect(nextArt1?.translatorIds).toEqual([a2.id]);
    expect(nextArt1?.seriesId).toBe(sTarget.id);
    expect(nextArt1?.type).toBe('series-entry');

    expect(nextArt2?.authorIds).toEqual([a2.id]);
    expect(nextArt2?.translatorIds).toEqual([a2.id]);
    expect(nextArt2?.seriesId).toBe(sTarget.id);

    // 旧系列已迁出，目标系列按 [art2, art1] 顺序追加至末尾
    expect(edited.series.find((s) => s.id === sOld.id)?.articleIds).toEqual([]);
    expect(edited.series.find((s) => s.id === sTarget.id)?.articleIds).toEqual([
      artExisting.id,
      art2.id,
      art1.id,
    ]);

    // 2. 批量删除同步清理系列目录与精选推荐
    const deleted = applyBatchDeleteArticles(edited, [art1.id, art2.id]);
    expect(deleted.deletedCount).toBe(2);
    expect(deleted.db.articles.map((a) => a.id)).toEqual([artExisting.id]);
    expect(deleted.db.series.find((s) => s.id === sTarget.id)?.articleIds).toEqual([
      artExisting.id,
    ]);
    expect(deleted.db.featured).toHaveLength(0);
  });

  it('editor.batchEditArticles 与 batchDeleteArticles 端到端落盘生效', async () => {
    const { platform, library, editor } = await openDatabase();
    const tagId = await editor.saveTag({ category: 'plot', name: '批量标签测试' });
    const seriesId = await editor.saveSeries({
      title: '批量测试系列',
      summary: '',
      status: 'ongoing',
      articleIds: [],
      authorIds: [],
      translatorIds: [],
      characterTagIds: [],
      plotTagIds: [],
    });
    const idA = await editor.saveArticle({
      type: 'short',
      title: '批量文章 A',
      summary: '',
      content: 'A',
      authorIds: [],
      translatorIds: [],
      characterTagIds: [],
      plotTagIds: [],
      illustrationImageIds: [],
    });
    const idB = await editor.saveArticle({
      type: 'short',
      title: '批量文章 B',
      summary: '',
      content: 'B',
      authorIds: [],
      translatorIds: [],
      characterTagIds: [],
      plotTagIds: [],
      illustrationImageIds: [],
    });

    const editRes = await editor.batchEditArticles([idA, idB], {
      addPlotTagIds: [tagId],
      seriesId,
    });
    expect(editRes.updatedCount).toBe(2);

    const restored = createLibrary(platform);
    await restored.restore();
    expect(restored.snapshot()?.series.find((s) => s.id === seriesId)?.articleIds).toEqual([
      idA,
      idB,
    ]);
    expect(restored.snapshot()?.articles.find((a) => a.id === idA)?.plotTagIds).toContain(tagId);

    const deletedCount = await editor.batchDeleteArticles([idA, idB]);
    expect(deletedCount).toBe(2);
    expect(library.snapshot()?.series.find((s) => s.id === seriesId)?.articleIds).toEqual([]);
  });
});
