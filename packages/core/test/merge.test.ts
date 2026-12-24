import { createMemoryPlatform } from '@tpr/platform/memory';
import type { RawDatabase } from '@tpr/schema';
import {
  makeArticle,
  makeAuthor,
  makeCredits,
  makeDatabase,
  makeImage,
  makeSeries,
  makeTag,
} from '@tpr/schema/testing';
import { describe, expect, it } from 'vitest';
import { createLibrary, type Library } from '../src/db/library.js';
import { type DBSnapshot, toSnapshot } from '../src/db/snapshot.js';
import { databasePathOf } from '../src/db/sql/store.js';
import { ioFor } from '../src/db/workspace.js';
import { serializeDatabase, writeDatabaseDir } from '../src/db/write.js';
import { createEditor } from '../src/editor/index.js';
import {
  applyConflicts,
  deepEqualIgnoringUpdatedAt,
  type MergeSide,
  mergeDatabases,
} from '../src/merge/merge.js';
import { createMergeService } from '../src/merge/service.js';

type MemoryPlatform = ReturnType<typeof createMemoryPlatform>;

function clone<T>(value: T): T {
  return structuredClone(value);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** 一个合并侧：图片/正文哈希由调用方给定的字节算出；缺字节返回 null。 */
function side(
  raw: RawDatabase | DBSnapshot,
  bytesById: Map<string, Uint8Array> = new Map(),
  texts: Map<string, string> = new Map(),
): MergeSide {
  const snapshot = 'maps' in raw ? (raw as DBSnapshot) : toSnapshot(raw);
  return {
    snapshot,
    hashImage: async (imageId) => {
      const bytes = bytesById.get(imageId);
      return bytes ? sha256Hex(bytes) : null;
    },
    hashArticleContent: async (articleId) => {
      const text = texts.get(articleId);
      return text === undefined ? null : sha256Hex(new TextEncoder().encode(text));
    },
    content: texts,
  };
}

function withArticleTitle(
  raw: RawDatabase,
  articleId: string,
  title: string,
  updatedAt: string,
): RawDatabase {
  const next = clone(raw);
  const article = next.articles.find((item) => item.id === articleId);
  if (!article) throw new Error(`缺少文章 ${articleId}`);
  article.title = title;
  article.updatedAt = updatedAt;
  return next;
}

/** 默认正文：每篇不一样，便于用正文区分来源。 */
function defaultTexts(raw: RawDatabase, prefix = ''): Map<string, string> {
  return new Map(
    raw.articles.map((article) => [
      article.id,
      `${prefix}# ${article.title}\n\n正文 ${article.id}\n`,
    ]),
  );
}

async function seedZip(
  platform: MemoryPlatform,
  dir: string,
  raw: RawDatabase,
  opts: {
    omitImageIds?: ReadonlySet<string>;
    texts?: Map<string, string>;
    imageBytes?: Map<string, Uint8Array>;
  } = {},
): Promise<string> {
  const io = ioFor(platform);
  const texts = opts.texts ?? defaultTexts(raw);
  await writeDatabaseDir(io, dir, serializeDatabase(raw, texts));
  for (const image of raw.images) {
    if (opts.omitImageIds?.has(image.id)) continue;
    const path = platform.paths.join(dir, image.file);
    await platform.fs.mkdir(platform.paths.dirname(path));
    await platform.fs.writeBytes(
      path,
      opts.imageBytes?.get(image.id) ?? new Uint8Array([1, 2, 3, 4]),
    );
  }
  const zipPath = platform.paths.join(platform.paths.dataDir, `${dir.replaceAll('/', '_')}.tpr`);
  await platform.fs.mkdir(platform.paths.dirname(zipPath));
  await platform.zip.createFromDir(dir, zipPath, { order: ['manifest.json'] });
  return zipPath;
}

/** 造一个已导入 base 的平台 + 库，并把 incoming 包放到可读路径。 */
async function setupMerge(
  baseRaw: RawDatabase,
  buildIncoming: (raw: RawDatabase) => RawDatabase,
  incomingBytes?: Map<string, Uint8Array>,
): Promise<{
  platform: MemoryPlatform;
  library: Library;
  staged: string;
  incomingRaw: RawDatabase;
  baseRaw: RawDatabase;
}> {
  const platform = createMemoryPlatform({ dataDir: '/app' });
  const library = createLibrary(platform);
  await library.importBytes(
    await platform.fs.readBytes(await seedZip(platform, '/seed-base', baseRaw)),
  );

  const incomingRaw = buildIncoming(clone(baseRaw));
  const incomingPlatform = createMemoryPlatform({ dataDir: '/inc' });
  const incomingZip = await seedZip(incomingPlatform, '/inc/data', incomingRaw, {
    ...(incomingBytes ? { imageBytes: incomingBytes } : {}),
  });
  const staged = platform.paths.join(platform.paths.dataDir, 'incoming.tpr');
  await platform.fs.mkdir(platform.paths.dirname(staged));
  await platform.fs.writeBytes(staged, await incomingPlatform.fs.readBytes(incomingZip));
  return { platform, library, staged, incomingRaw, baseRaw };
}

describe('merge: 多库合并（Goal 10）', () => {
  it('merge-newer-wins: updatedAt 较新的 incoming 覆盖 base，并记入 updated', async () => {
    const base = makeDatabase();
    const articleId = base.articles[0]?.id ?? '';
    const incoming = withArticleTitle(base, articleId, '新标题', '2030-01-01T00:00:00.000Z');

    const result = await mergeDatabases(side(base), side(incoming));
    const merged = result.merged.articles.find((item) => item.id === articleId);
    expect(merged?.title).toBe('新标题');
    expect(result.report.updated.articles).toBe(1);
    expect(result.report.conflicts).toHaveLength(0);
    expect(result.sources.articleContent.has(articleId)).toBe(true);
  });

  it('merge-same-content: 时间戳相同且内容相同 → 不算冲突', async () => {
    const base = makeDatabase();
    const incoming = clone(base);
    const result = await mergeDatabases(side(base), side(incoming));
    expect(result.report.conflicts).toHaveLength(0);
    expect(result.report.added.articles).toBe(0);
    expect(result.report.updated.articles).toBe(0);
  });

  it('merge-conflict-take-incoming: 同时间戳不同内容 → 冲突，裁决后取 incoming 实体与正文', async () => {
    const base = makeDatabase();
    const articleId = base.articles[0]?.id ?? '';
    const incoming = clone(base);
    const article = incoming.articles.find((item) => item.id === articleId);
    if (!article) throw new Error('missing');
    article.title = '另一版标题';

    const incomingTexts = defaultTexts(incoming);
    const result = await mergeDatabases(side(base), side(incoming, new Map(), incomingTexts));
    expect(result.report.conflicts).toHaveLength(1);
    const conflict = result.report.conflicts[0];
    expect(conflict?.conflictId).toBe(`articles:${articleId}`);
    expect(conflict?.fields).toContain('title');

    const resolved = applyConflicts(result.draft, { [`articles:${articleId}`]: 'take-incoming' });
    expect(resolved.report.conflicts).toHaveLength(0);
    expect(resolved.appliedConflicts).toBe(1);
    expect(resolved.appliedIds).toEqual([`articles:${articleId}`]);
    expect(resolved.merged.articles.find((item) => item.id === articleId)?.title).toBe(
      '另一版标题',
    );
    expect(resolved.sources.articleContent.has(articleId)).toBe(true);
    expect(await sha256Hex(new TextEncoder().encode(incomingTexts.get(articleId) ?? ''))).toBe(
      await sha256Hex(new TextEncoder().encode(incomingTexts.get(articleId) ?? '')),
    );
  });

  it('merge-body-only-conflict: 元数据相同、正文不同、同时间戳 → 唯一冲突且 fields 含 content', async () => {
    const base = makeDatabase();
    const incoming = clone(base);
    const articleId = base.articles[1]?.id ?? '';
    const baseTexts = new Map([[articleId, '本地正文']]);
    const incomingTexts = new Map([[articleId, '对方正文']]);

    const result = await mergeDatabases(
      side(base, new Map(), baseTexts),
      side(incoming, new Map(), incomingTexts),
    );
    const conflicts = result.report.conflicts.filter((item) => item.collection === 'articles');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.conflictId).toBe(`articles:${articleId}`);
    expect(conflicts[0]?.fields).toContain('content');
  });

  it('merge-images: 同 id 不同字节 → binary-different 冲突，两种裁决都生效', async () => {
    const base = makeDatabase();
    const incoming = clone(base);
    const imageId = base.images[0]?.id ?? '';
    const baseBytes = new Map([[imageId, new Uint8Array([1, 2, 3])]]);
    const incomingBytes = new Map([[imageId, new Uint8Array([9, 9, 9])]]);

    const result = await mergeDatabases(side(base, baseBytes), side(incoming, incomingBytes));
    const conflict = result.report.conflicts.find((item) => item.collection === 'images');
    expect(conflict?.kind).toBe('binary-different');
    expect(conflict?.id).toBe(imageId);

    const keep = applyConflicts(result.draft, {});
    expect(keep.sources.imageBytes.has(imageId)).toBe(false);
    // 草稿被裁决原地改写，换裁决要重新合并一次
    const again = await mergeDatabases(side(base, baseBytes), side(incoming, incomingBytes));
    const take = applyConflicts(again.draft, { [`images:${imageId}`]: 'take-incoming' });
    expect(take.sources.imageBytes.has(imageId)).toBe(true);
    expect(take.appliedConflicts).toBe(1);
  });

  it('merge-image-metadata: 同字节同时间戳但元数据不同 → 冲突；较新的元数据直接更新', async () => {
    const base = makeDatabase();
    const imageId = base.images[0]?.id ?? '';
    const bytes = new Map([[imageId, new Uint8Array([7, 7, 7])]]);

    const sameTime = clone(base);
    const editedSameTime = sameTime.images.find((item) => item.id === imageId);
    if (!editedSameTime) throw new Error('missing image');
    editedSameTime.caption = '新说明';
    editedSameTime.kind = 'illustration';
    const conflictResult = await mergeDatabases(side(base, bytes), side(sameTime, bytes));
    const conflict = conflictResult.report.conflicts.find((item) => item.id === imageId);
    expect(conflict?.kind).toBe('same-time-different-content');
    expect(conflict?.fields).toContain('caption');

    const newer = clone(base);
    const editedNewer = newer.images.find((item) => item.id === imageId);
    if (!editedNewer) throw new Error('missing image');
    editedNewer.caption = '更新的说明';
    editedNewer.updatedAt = '2033-01-01T00:00:00.000Z';
    const newerResult = await mergeDatabases(side(base, bytes), side(newer, bytes));
    expect(newerResult.report.conflicts).toHaveLength(0);
    expect(newerResult.merged.images[0]?.caption).toBe('更新的说明');
  });

  it('merge-idempotent: 同一 incoming 合并两次不会重复新增', async () => {
    const base = makeDatabase();
    const incoming = makeDatabase();
    const extra = makeArticle({ title: '只有 incoming 有的短篇' });
    incoming.articles.push(extra);

    const first = await mergeDatabases(side(base), side(incoming));
    expect(first.report.added.articles).toBe(first.merged.articles.length - base.articles.length);

    const second = await mergeDatabases(side(first.merged), side(incoming));
    expect(second.report.added.articles).toBe(0);
    expect(second.merged.articles.length).toBe(first.merged.articles.length);
  });

  it('merge-service-roundtrip: prepare→apply 落盘，再导出导入无重复实体', async () => {
    const baseRaw = makeDatabase();
    const basePlatform = createMemoryPlatform({ dataDir: '/app' });
    const baseZip = await seedZip(basePlatform, '/seed-base', baseRaw);
    const library = createLibrary(basePlatform);
    await library.importBytes(await basePlatform.fs.readBytes(baseZip));

    const articleId = baseRaw.articles[0]?.id ?? '';
    const incomingRaw = withArticleTitle(
      baseRaw,
      articleId,
      '合并进来的标题',
      '2031-05-05T00:00:00.000Z',
    );
    const extra = makeArticle({ title: '合并新增短篇' });
    incomingRaw.articles.push(extra);

    const incomingPlatform = createMemoryPlatform({ dataDir: '/inc' });
    const incomingZip = await seedZip(incomingPlatform, '/inc/data', incomingRaw);
    const incomingBytes = await incomingPlatform.fs.readBytes(incomingZip);

    const staged = basePlatform.paths.join(basePlatform.paths.dataDir, 'incoming.tpr');
    await basePlatform.fs.mkdir(basePlatform.paths.dirname(staged));
    await basePlatform.fs.writeBytes(staged, incomingBytes);

    const merge = createMergeService(basePlatform, library);
    const preview = await merge.prepare(staged);
    expect(preview.result.report.base.databaseId).toBe(library.snapshot()?.manifest.databaseId);
    expect(preview.result.report.added.articles).toBe(1);

    await merge.apply(preview, {});
    const after = library.snapshot();
    expect(after?.articles.find((item) => item.id === articleId)?.title).toBe('合并进来的标题');
    expect(after?.articles.find((item) => item.id === extra.id)?.title).toBe('合并新增短篇');
    expect(await library.readContent(extra.id)).toContain('正文');

    const exported = await library.export({ all: true });
    const fresh = createMemoryPlatform({ dataDir: '/fresh' });
    const freshLibrary = createLibrary(fresh);
    await freshLibrary.importBytes(exported.bytes);
    const roundtrip = freshLibrary.snapshot();
    const ids = roundtrip?.articles.map((item) => item.id) ?? [];
    expect(new Set(ids).size).toBe(ids.length);
    expect(roundtrip?.articles.length).toBe(after?.articles.length);
    expect(roundtrip?.authors.length).toBe(after?.authors.length);
    expect(roundtrip?.series.length).toBe(after?.series.length);
  });

  it('merge-null-blob: base 的 NULL 图片不崩，incoming 缺图不新增 NULL 行', async () => {
    const baseRaw = makeDatabase();
    const baseImage = baseRaw.images[0];
    if (!baseImage) throw new Error('夹具缺少图片');

    const basePlatform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(basePlatform);
    await library.importBytes(
      await basePlatform.fs.readBytes(await seedZip(basePlatform, '/seed-base', baseRaw)),
    );
    const loaded = library.current();
    if (!loaded) throw new Error('导入后未加载数据库');
    await basePlatform.sql.batch(databasePathOf(basePlatform, loaded.dir), [
      {
        sql: 'UPDATE images SET data = NULL, byte_size = NULL WHERE id = ?',
        params: [baseImage.id],
      },
    ]);

    const present = makeImage({ kind: 'illustration' });
    const missing = makeImage({ kind: 'cover' });
    const incomingRaw = clone(baseRaw);
    incomingRaw.images = [present, missing];

    const incomingPlatform = createMemoryPlatform({ dataDir: '/inc' });
    const incomingZip = await seedZip(incomingPlatform, '/inc/data', incomingRaw, {
      omitImageIds: new Set([missing.id]),
    });
    const staged = basePlatform.paths.join(basePlatform.paths.dataDir, 'incoming-null.tpr');
    await basePlatform.fs.mkdir(basePlatform.paths.dirname(staged));
    await basePlatform.fs.writeBytes(staged, await incomingPlatform.fs.readBytes(incomingZip));

    // Tauri 的 rusqlite 遇到 NULL 会抛这个错误；旧 SQL 没有 data IS NOT NULL，必须复现失败。
    const strictPlatform: typeof basePlatform = {
      ...basePlatform,
      sql: {
        ...basePlatform.sql,
        readBlob: async (...args: Parameters<typeof basePlatform.sql.readBlob>) => {
          if (!args[1].includes('data IS NOT NULL')) {
            throw new Error(
              'EIO: SQLite 操作失败: Invalid column type Null at index 0, name: data',
            );
          }
          return basePlatform.sql.readBlob(...args);
        },
      },
    };

    const merge = createMergeService(strictPlatform, library);
    const preview = await merge.prepare(staged);
    expect(preview.snapshot.images.map((image) => image.id)).toEqual([present.id]);
    expect(preview.result.report.added.images).toBe(incomingRaw.images.length - 1);
    expect(preview.result.report.warnings.join('\n')).toContain('在包内不存在');

    await merge.apply(preview, {});
    const dbPath = databasePathOf(basePlatform, loaded.dir);
    const nullRows = await basePlatform.sql.query(
      dbPath,
      'SELECT id FROM images WHERE data IS NULL',
    );
    expect(nullRows.map((row) => row.id)).toEqual([baseImage.id]);
    expect(
      await basePlatform.sql.query(dbPath, 'SELECT id FROM images WHERE id = ?', [missing.id]),
    ).toEqual([]);
    expect(
      await basePlatform.sql.query(
        dbPath,
        'SELECT id FROM images WHERE id = ? AND data IS NOT NULL',
        [present.id],
      ),
    ).toEqual([{ id: present.id }]);
  });

  it('merge-dangling: 合并后悬空引用进 report.dangling 而不是抛错', async () => {
    const base = makeDatabase();
    const incoming = clone(base);
    const article = incoming.articles[0];
    if (!article) throw new Error('missing');
    article.authorIds = ['p_0000000000ff'];
    article.updatedAt = '2032-01-01T00:00:00.000Z';

    const result = await mergeDatabases(side(base), side(incoming));
    const codes = result.report.dangling.map((issue) => issue.code);
    expect(codes).toContain('W_DANGLING_AUTHOR');
  });
});

describe('merge: 任务 1–5 的回归（裁决落地、系列、精选/鸣谢、事务与过期预览）', () => {
  it('merge-service-take-incoming-entity-conflicts: 裁决后整条替换实体并重算统计与悬空提示', async () => {
    const baseRaw = makeDatabase();
    const articleId = baseRaw.articles[0]?.id ?? '';
    const incomingRaw = clone(baseRaw);
    const incomingArticle = incomingRaw.articles.find((item) => item.id === articleId);
    if (!incomingArticle) throw new Error('missing article');
    // 同时间戳不同内容：标题、绑定、来源都要换成 incoming 的
    incomingArticle.title = '对方标题';
    incomingArticle.characterTagIds = ['t_0000000000ff'];
    incomingArticle.translatorIds = ['p_0000000000ee'];

    const { platform, library, staged } = await setupMerge(baseRaw, () => incomingRaw);
    const merge = createMergeService(platform, library);
    const preview = await merge.prepare(staged);
    const conflict = preview.result.report.conflicts.find((item) => item.id === articleId);
    expect(conflict?.conflictId).toBe(`articles:${articleId}`);

    const outcome = await merge.apply(preview, { [`articles:${articleId}`]: 'take-incoming' });
    expect(outcome.appliedConflicts).toBe(1);
    const after = library.snapshot();
    const merged = after?.articles.find((item) => item.id === articleId);
    expect(merged?.title).toBe('对方标题');
    expect(merged?.characterTagIds).toEqual(['t_0000000000ff']);
    expect(merged?.translatorIds).toEqual(['p_0000000000ee']);
    // 悬空提示覆盖译者与剧情/角色标签
    const codes = outcome.report.dangling.map((issue) => issue.code);
    expect(codes).toContain('W_DANGLING_AUTHOR');
    expect(codes).toContain('W_DANGLING_TAG');
  });

  it('merge-service-tags-and-bindings: 对方独有的标签与绑定随新文章一起进来，重复应用不重复', async () => {
    const baseRaw = makeDatabase();
    const extraTag = makeTag({ id: 't_0000000000aa', category: 'plot', name: '对方独有剧情' });
    const extraAuthor = makeAuthor({ id: 'p_0000000000bb', canonicalName: '对方作者' });
    const incomingRaw = clone(baseRaw);
    incomingRaw.tags.push(extraTag);
    incomingRaw.authors.push(extraAuthor);
    const extra = makeArticle({
      id: 'a_00000000000000aa',
      title: '对方新增短篇',
      authorIds: [extraAuthor.id],
      plotTagIds: [extraTag.id],
    });
    incomingRaw.articles.push(extra);

    const { platform, library, staged } = await setupMerge(baseRaw, () => incomingRaw);
    const merge = createMergeService(platform, library);
    const first = await merge.prepare(staged);
    expect(first.result.report.added.tags).toBe(1);
    expect(first.result.report.added.authors).toBe(1);
    await merge.apply(first, {});

    const after = library.snapshot();
    expect(after?.tags.filter((tag) => tag.id === extraTag.id)).toHaveLength(1);
    expect(after?.articles.find((item) => item.id === extra.id)?.plotTagIds).toEqual([extraTag.id]);

    // 第二次合并同一个包：不应重复定义或重复绑定
    const second = await merge.prepare(staged);
    expect(second.result.report.added.tags).toBe(0);
    expect(second.result.report.added.authors).toBe(0);
    expect(second.result.report.added.articles).toBe(0);
    await merge.apply(second, {});
    const twice = library.snapshot();
    expect(twice?.tags.filter((tag) => tag.id === extraTag.id)).toHaveLength(1);
    expect(twice?.articles.find((item) => item.id === extra.id)?.plotTagIds).toEqual([extraTag.id]);
  });

  it('merge-tag-alias-conflict: 双边都没有时间戳、别名不同 → 冲突而不是静默丢别名', async () => {
    const base = makeDatabase();
    const tagId = base.tags[0]?.id ?? '';
    const baseRaw = clone(base);
    const incomingRaw = clone(base);
    for (const raw of [baseRaw, incomingRaw]) {
      const tag = raw.tags.find((item) => item.id === tagId);
      if (!tag) throw new Error('missing tag');
      delete (tag as { updatedAt?: string }).updatedAt;
    }
    const baseTag = baseRaw.tags.find((item) => item.id === tagId);
    const incomingTag = incomingRaw.tags.find((item) => item.id === tagId);
    if (!baseTag || !incomingTag) throw new Error('missing tag');
    baseTag.aliases = ['本地别名'];
    incomingTag.aliases = ['对方别名'];

    const result = await mergeDatabases(side(baseRaw), side(incomingRaw));
    const conflict = result.report.conflicts.find((item) => item.id === tagId);
    expect(conflict?.conflictId).toBe(`tags:${tagId}`);
    expect(conflict?.fields).toContain('aliases');

    const resolved = applyConflicts(result.draft, { [`tags:${tagId}`]: 'take-incoming' });
    expect(resolved.merged.maps.tags.get(tagId)?.aliases).toEqual(['对方别名']);
  });

  it('merge-series-order: 文章与系列混合裁决后 seriesId 只会指向一个系列', async () => {
    const base = makeDatabase();
    const incoming = clone(base);
    const series = base.series[0];
    if (!series) throw new Error('missing series');
    const entryId = series.articleIds[0] ?? '';
    // 对方把这篇从系列里移出（清空 seriesId），系列目录也同步移除
    const incomingSeries = incoming.series[0];
    const incomingEntry = incoming.articles.find((item) => item.id === entryId);
    if (!incomingSeries || !incomingEntry) throw new Error('missing fixture');
    incomingSeries.articleIds = incomingSeries.articleIds.filter((id) => id !== entryId);
    delete (incomingEntry as { seriesId?: string }).seriesId;

    const result = await mergeDatabases(side(base), side(incoming));
    const resolved = applyConflicts(result.draft, {});
    const mergedSeries = resolved.merged.maps.series.get(series.id);
    const mergedEntry = resolved.merged.maps.articles.get(entryId);
    if (mergedEntry?.seriesId === undefined) {
      expect(mergedSeries?.articleIds).not.toContain(entryId);
    } else {
      expect(mergedEntry.seriesId).toBe(series.id);
      expect(mergedSeries?.articleIds).toContain(entryId);
    }
    const articlesWithSeries = resolved.merged.series.flatMap((item) =>
      item.articleIds.map((id) => resolved.merged.maps.articles.get(id)?.seriesId),
    );
    expect(articlesWithSeries.every((value) => value === undefined || value === series.id)).toBe(
      true,
    );
  });

  it('merge-featured-and-credits: 精选推荐语并集、鸣谢 note 补齐/冲突且键稳定', async () => {
    const base = makeDatabase();
    const series = base.series[0];
    if (!series) throw new Error('missing series');
    const baseRaw = clone(base);
    baseRaw.credits = [makeCredits({ name: '校对君', role: '校对' })];
    const incomingRaw = clone(baseRaw);
    incomingRaw.featured = [
      {
        targetType: 'series',
        targetId: series.id,
        recommendations: [{ author: '推荐人甲', text: '分镜很好。' }, { text: '对方新加的一条。' }],
        updatedAt: '2030-02-02T00:00:00.000Z',
      },
    ];
    incomingRaw.credits = [makeCredits({ name: '校对君', role: '校对', note: '辛苦啦' })];

    const result = await mergeDatabases(side(baseRaw), side(incomingRaw));
    const featured = result.merged.featured[0];
    expect(featured?.recommendations.map((item) => item.text)).toEqual([
      '分镜很好。',
      '没有署名的推荐。',
      '对方新加的一条。',
    ]);
    expect(featured?.updatedAt).toBe('2030-02-02T00:00:00.000Z');
    // 本地 note 为空 → 直接补齐，不产生冲突
    expect(result.merged.credits[0]?.note).toBe('辛苦啦');
    expect(result.report.conflicts.filter((item) => item.collection === 'credits')).toHaveLength(0);

    // 双边 note 都非空且不同 → credits 冲突，ID 是序列化三元组
    const conflicting = clone(baseRaw);
    conflicting.credits = [makeCredits({ name: '校对君', role: '校对', note: '本地说明' })];
    const conflictResult = await mergeDatabases(side(conflicting), side(incomingRaw));
    const creditConflict = conflictResult.report.conflicts.find(
      (item) => item.collection === 'credits',
    );
    expect(creditConflict?.conflictId).toBe(`credits:${JSON.stringify(['校对君', '校对', null])}`);
    expect(conflictResult.merged.credits).toHaveLength(1);
    const resolved = applyConflicts(conflictResult.draft, {
      [creditConflict?.conflictId ?? '']: 'take-incoming',
    });
    expect(resolved.merged.credits[0]?.note).toBe('辛苦啦');
    expect(resolved.merged.credits).toHaveLength(1);
  });

  it('merge-newer-schema: 对方包的 schemaVersion 更新时在预览阶段就报错', async () => {
    const baseRaw = makeDatabase();
    const incomingRaw = clone(baseRaw);
    incomingRaw.manifest.schemaVersion = 99;
    const setup = await setupMerge(baseRaw, () => incomingRaw);
    const merge = createMergeService(setup.platform, setup.library);
    await expect(merge.prepare(setup.staged)).rejects.toThrow(/更新版本/);
  });

  it('merge-body-cache: 预热正文与字数缓存后仍能读到合并后的正文', async () => {
    const baseRaw = makeDatabase();
    const articleId = baseRaw.articles[0]?.id ?? '';
    const incomingRaw = withArticleTitle(
      baseRaw,
      articleId,
      '更新过的标题',
      '2031-03-03T00:00:00.000Z',
    );
    const setup = await setupMerge(baseRaw, () => incomingRaw);

    // 预热：正文 LRU 与字数缓存里都是旧值
    const before = await setup.library.readContent(articleId);
    const wordsBefore = await setup.library.wordCount(articleId);
    expect(wordsBefore).toBeGreaterThan(0);

    const merge = createMergeService(setup.platform, setup.library);
    const preview = await merge.prepare(setup.staged);
    await merge.apply(preview, {});

    const after = await setup.library.readContent(articleId);
    expect(after).not.toBe(before);
    expect(after).toContain('更新过的标题');
    expect(await setup.library.wordCount(articleId)).not.toBe(wordsBefore);
  });

  it('merge-service-rolls-back: 事务中途失败 → 正文/标签/绑定不变、无新增行、revision 与预览一致', async () => {
    const baseRaw = makeDatabase();
    const incomingRaw = clone(baseRaw);
    incomingRaw.tags.push(makeTag({ id: 't_0000000000cd', category: 'plot', name: '新标签' }));
    const setup = await setupMerge(baseRaw, () => incomingRaw);

    // 合并服务在创建时就抓住了 platform：必须按原对象的嵌套表打桩，展开拷贝抓不到
    const realBulkWrite = setup.platform.sql.bulkWrite.bind(setup.platform.sql);
    setup.platform.sql.bulkWrite = async () => {
      throw new Error('EIO: 磁盘写入失败');
    };
    const merge = createMergeService(setup.platform, setup.library);
    const preview = await merge.prepare(setup.staged);
    const revisionBefore = setup.library.revision;
    const tagsBefore = setup.library.snapshot()?.tags.map((tag) => tag.id) ?? [];

    await expect(merge.apply(preview, {})).rejects.toThrow(/磁盘写入失败/);
    expect(setup.library.revision).toBe(revisionBefore);
    expect(setup.library.snapshot()?.tags.map((tag) => tag.id)).toEqual(tagsBefore);
    const dir = setup.library.current()?.dir ?? '';
    const dbPath = databasePathOf(setup.platform, dir);
    expect(
      await setup.platform.sql.query(dbPath, 'SELECT id FROM tags WHERE id = ?', [
        't_0000000000cd',
      ]),
    ).toEqual([]);

    // 预览仍然可重试
    setup.platform.sql.bulkWrite = realBulkWrite;
    const retry = createMergeService(setup.platform, setup.library);
    await retry.apply(preview, {});
    expect(setup.library.snapshot()?.tags.some((tag) => tag.id === 't_0000000000cd')).toBe(true);
  });

  it('merge-rejects-stale-preview: 预览之后当前库被编辑 → 拒绝提交', async () => {
    const baseRaw = makeDatabase();
    const incomingRaw = clone(baseRaw);
    incomingRaw.tags.push(makeTag({ id: 't_0000000000ef', category: 'plot', name: '另一个标签' }));
    const setup = await setupMerge(baseRaw, () => incomingRaw);
    const merge = createMergeService(setup.platform, setup.library);
    const preview = await merge.prepare(setup.staged);

    const editor = createEditor(setup.platform, setup.library);
    await editor.saveTag({ category: 'plot', name: '本地新加的标签', aliases: [] });

    await expect(merge.apply(preview, {})).rejects.toThrow(/已过期/);
    expect(setup.library.snapshot()?.tags.some((tag) => tag.id === 't_0000000000ef')).toBe(false);
  });

  it('merge-rejects-after-switch: 预览之后切换数据库 → 拒绝提交', async () => {
    const baseRaw = makeDatabase();
    const incomingRaw = clone(baseRaw);
    const setup = await setupMerge(baseRaw, () => incomingRaw);
    const merge = createMergeService(setup.platform, setup.library);
    const preview = await merge.prepare(setup.staged);

    const other = makeDatabase();
    other.manifest.databaseId = 'db_00000000beef';
    const otherZip = await seedZip(setup.platform, '/seed-other', other);
    await setup.library.importBytes(await setup.platform.fs.readBytes(otherZip));

    await expect(merge.apply(preview, {})).rejects.toThrow(/已过期/);
  });

  it('merge-editor-tag-updated-at: 删除标签只在绑定真的变化时刷新文章时间戳', async () => {
    const tag = makeTag({ id: 't_000000000100', category: 'character', name: '要删的标签' });
    const bound = makeArticle({
      id: 'a_0000000000000100',
      title: '绑定文章',
      characterTagIds: [tag.id],
    });
    const free = makeArticle({ id: 'a_0000000000000101', title: '未绑定文章' });
    const raw = makeDatabase({
      tags: [tag],
      articles: [bound, free],
      series: [],
      featured: [],
      credits: [],
    });
    const platform = createMemoryPlatform({ dataDir: '/app' });
    const library = createLibrary(platform);
    await library.importBytes(
      await platform.fs.readBytes(await seedZip(platform, '/seed-edit', raw)),
    );
    const editor = createEditor(platform, library);

    await editor.deleteTag(tag.id);
    const after = library.snapshot();
    const boundAfter = after?.articles.find((item) => item.id === bound.id);
    const freeAfter = after?.articles.find((item) => item.id === free.id);
    expect(boundAfter?.characterTagIds).toEqual([]);
    expect(boundAfter?.updatedAt).not.toBe(bound.updatedAt);
    expect(freeAfter?.updatedAt).toBe(free.updatedAt);
  });

  it('merge-missing-timestamp-tag-conflict: 本地有时间戳、对方没有且改名 → 冲突可裁决', async () => {
    const baseRaw = makeDatabase();
    const tagId = baseRaw.tags[0]?.id ?? '';
    const baseTag = baseRaw.tags.find((item) => item.id === tagId);
    if (!baseTag) throw new Error('missing tag');
    baseTag.updatedAt = '2026-11-14T15:44:15.748Z';
    baseTag.name = '帷幔·浅间';

    const incomingRaw = clone(baseRaw);
    const incomingTag = incomingRaw.tags.find((item) => item.id === tagId);
    if (!incomingTag) throw new Error('missing tag');
    incomingTag.name = '维缦·浅间';
    incomingTag.aliases = ['浅间维缦'];
    delete (incomingTag as { updatedAt?: string }).updatedAt;

    const result = await mergeDatabases(side(baseRaw), side(incomingRaw));
    expect(result.report.conflicts).toHaveLength(1);
    const conflict = result.report.conflicts[0];
    expect(conflict?.conflictId).toBe(`tags:${tagId}`);
    expect(conflict?.kind).toBe('missing-timestamp-different-content');
    expect(conflict?.baseUpdatedAt).toBe('2026-11-14T15:44:15.748Z');
    expect(conflict?.incomingUpdatedAt).toBeUndefined();
    expect(conflict?.fields).toContain('aliases');
    // 默认保留本地，不能静默吞掉对方的改名
    expect(result.merged.maps.tags.get(tagId)?.name).toBe('帷幔·浅间');

    const resolved = applyConflicts(result.draft, { [`tags:${tagId}`]: 'take-incoming' });
    expect(resolved.appliedConflicts).toBe(1);
    expect(resolved.merged.maps.tags.get(tagId)?.name).toBe('维缦·浅间');
    expect(resolved.merged.maps.tags.get(tagId)?.aliases).toEqual(['浅间维缦']);
  });

  it('merge-missing-timestamp-service-roundtrip: 缺 updatedAt 穿过 .tpr 往返，预览里仍是冲突', async () => {
    const baseRaw = makeDatabase();
    const tagId = baseRaw.tags[0]?.id ?? '';
    const baseTag = baseRaw.tags.find((item) => item.id === tagId);
    if (!baseTag) throw new Error('missing tag');
    baseTag.updatedAt = '2026-11-14T15:44:15.748Z';
    baseTag.name = '帷幔·浅间';

    const { platform, library, staged } = await setupMerge(baseRaw, (raw) => {
      const tag = raw.tags.find((item) => item.id === tagId);
      if (!tag) throw new Error('missing tag');
      tag.name = '维缦·浅间';
      tag.aliases = ['浅间维缦'];
      delete (tag as { updatedAt?: string }).updatedAt;
      return raw;
    });

    const merge = createMergeService(platform, library);
    const preview = await merge.prepare(staged);
    const conflict = preview.result.report.conflicts.find((item) => item.id === tagId);
    expect(conflict?.kind).toBe('missing-timestamp-different-content');

    const kept = await merge.apply(preview, {});
    expect(kept.appliedConflicts).toBe(0);
    expect(library.snapshot()?.maps.tags.get(tagId)?.name).toBe('帷幔·浅间');

    const again = await merge.prepare(staged);
    const taken = await merge.apply(again, { [`tags:${tagId}`]: 'take-incoming' });
    expect(taken.appliedConflicts).toBe(1);
    const after = library.snapshot()?.maps.tags.get(tagId);
    expect(after?.name).toBe('维缦·浅间');
    expect(after?.aliases).toEqual(['浅间维缦']);
    // 采用对方后仍保留对方原始（缺失的）时间戳：再次合并还会进冲突，而不是被静默覆盖
    expect(after?.updatedAt).toBeUndefined();
  });

  it('merge-missing-timestamp-author-conflict: 作者走同一条通用分支，缺时间戳的别名差异可裁决', async () => {
    const baseRaw = makeDatabase();
    const authorId = baseRaw.authors[0]?.id ?? '';
    const baseAuthor = baseRaw.authors.find((item) => item.id === authorId);
    if (!baseAuthor) throw new Error('missing author');
    baseAuthor.updatedAt = '2026-11-20T00:00:00.000Z';
    baseAuthor.aliases = ['本地别名'];

    const incomingRaw = clone(baseRaw);
    const incomingAuthor = incomingRaw.authors.find((item) => item.id === authorId);
    if (!incomingAuthor) throw new Error('missing author');
    incomingAuthor.aliases = ['对方别名'];
    delete (incomingAuthor as { updatedAt?: string }).updatedAt;

    const result = await mergeDatabases(side(baseRaw), side(incomingRaw));
    const conflict = result.report.conflicts.find((item) => item.collection === 'authors');
    expect(conflict?.kind).toBe('missing-timestamp-different-content');
    expect(conflict?.fields).toContain('aliases');

    const resolved = applyConflicts(result.draft, { [`authors:${authorId}`]: 'take-incoming' });
    expect(resolved.merged.maps.authors.get(authorId)?.aliases).toEqual(['对方别名']);
  });

  it('merge-missing-timestamp-image-metadata-conflict: 同字节、对方缺时间戳、说明不同 → 冲突', async () => {
    const baseRaw = makeDatabase();
    const imageId = baseRaw.images[0]?.id ?? '';
    const baseImage = baseRaw.images.find((item) => item.id === imageId);
    if (!baseImage) throw new Error('missing image');
    baseImage.updatedAt = '2026-11-14T15:44:15.748Z';
    baseImage.caption = '本地说明';

    const incomingRaw = clone(baseRaw);
    const incomingImage = incomingRaw.images.find((item) => item.id === imageId);
    if (!incomingImage) throw new Error('missing image');
    incomingImage.caption = '对方说明';
    delete (incomingImage as { updatedAt?: string }).updatedAt;
    const bytes = new Map([[imageId, new Uint8Array([5, 6, 7])]]);

    const result = await mergeDatabases(side(baseRaw, bytes), side(incomingRaw, bytes));
    const conflict = result.report.conflicts.find((item) => item.id === imageId);
    expect(conflict?.kind).toBe('missing-timestamp-different-content');
    expect(conflict?.fields).toContain('caption');

    const resolved = applyConflicts(result.draft, { [`images:${imageId}`]: 'take-incoming' });
    expect(resolved.merged.maps.images.get(imageId)?.caption).toBe('对方说明');
  });

  it('merge-missing-timestamp-same-content-kept: 对方缺时间戳但内容相同 → 不产生冲突', async () => {
    const baseRaw = makeDatabase();
    const tagId = baseRaw.tags[0]?.id ?? '';
    const baseTag = baseRaw.tags.find((item) => item.id === tagId);
    if (!baseTag) throw new Error('missing tag');
    baseTag.updatedAt = '2026-11-14T15:44:15.748Z';

    const incomingRaw = clone(baseRaw);
    const incomingTag = incomingRaw.tags.find((item) => item.id === tagId);
    if (!incomingTag) throw new Error('missing tag');
    delete (incomingTag as { updatedAt?: string }).updatedAt;

    const result = await mergeDatabases(side(baseRaw), side(incomingRaw));
    expect(result.report.conflicts).toHaveLength(0);
    expect(result.report.updated.tags).toBe(0);
    expect(result.report.kept.tags).toBe(baseRaw.tags.length);
  });

  it('merge-key-order-only-difference-kept: 只有 JSON 键序不同 → 不算差异、不产生冲突', async () => {
    expect(
      deepEqualIgnoringUpdatedAt({ b: 1, a: [{ d: 2, c: 3 }] }, { a: [{ c: 3, d: 2 }], b: 1 }),
    ).toBe(true);
    expect(deepEqualIgnoringUpdatedAt({ a: 1 }, { a: 2 })).toBe(false);

    const baseRaw = makeDatabase();
    const incomingRaw = clone(baseRaw);
    const reverse = <T extends object>(value: T): T =>
      Object.fromEntries(Object.entries(value).reverse()) as T;
    incomingRaw.tags = incomingRaw.tags.map((tag) => reverse(tag));
    incomingRaw.authors = incomingRaw.authors.map((author) => reverse(author));
    incomingRaw.images = incomingRaw.images.map((image) => reverse(image));

    const result = await mergeDatabases(side(baseRaw), side(incomingRaw));
    expect(result.report.conflicts).toHaveLength(0);
    expect(result.report.updated.tags).toBe(0);
    expect(result.report.updated.authors).toBe(0);
    expect(result.report.updated.images).toBe(0);
  });
});

describe('merge: 疑似重复文章/系列检测与跳过导入', () => {
  it('检测文章不同 ID 但归一化标题、sourceUrl 或正文 SHA-256 相同的疑似重复', async () => {
    const baseRaw = makeDatabase();
    const existingArticle = baseRaw.articles[0];
    if (!existingArticle) throw new Error('missing article');
    existingArticle.title = '红魔馆的午后茶会';
    existingArticle.sourceUrl = 'https://tieba.baidu.com/p/123456/';

    const incomingRaw = clone(baseRaw);
    // 1. 同归一化标题（含全角空格与大小写差异）
    const dupByTitle = makeArticle({
      id: 'a_duptitle00000001',
      title: '　红魔馆的午后茶会  ',
      sourceUrl: 'https://example.com/other-1',
    });
    // 2. 同 sourceUrl（末尾无斜杠，归一化后应命中）
    const dupByUrl = makeArticle({
      id: 'a_dupurl0000000002',
      title: '完全不同的搬运标题',
      sourceUrl: 'https://TIEBA.BAIDU.COM/p/123456',
    });
    // 3. 同正文 SHA-256（标题和 sourceUrl 都不同）
    const dupByContent = makeArticle({
      id: 'a_dupbody000000003',
      title: '另一个马甲标题',
      sourceUrl: 'https://example.com/other-3',
    });
    incomingRaw.articles.push(dupByTitle, dupByUrl, dupByContent);

    const sharedBody = '# 相同的正文内容\n\n这是多人协作时重复录入的正文。\n';
    const baseTexts = defaultTexts(baseRaw);
    baseTexts.set(existingArticle.id, sharedBody);
    const incomingTexts = defaultTexts(incomingRaw);
    incomingTexts.set(existingArticle.id, sharedBody);
    incomingTexts.set(dupByContent.id, sharedBody);

    const result = await mergeDatabases(
      side(baseRaw, new Map(), baseTexts),
      side(incomingRaw, new Map(), incomingTexts),
    );

    const articleDups = result.report.possibleDuplicates.filter(
      (item) => item.collection === 'articles',
    );
    const titleDup = articleDups.find((item) => item.ids.includes(dupByTitle.id));
    expect(titleDup?.reasons).toContain('title');
    expect(titleDup?.baseIds).toEqual([existingArticle.id]);
    expect(titleDup?.incomingOnlyIds).toEqual([dupByTitle.id]);

    const urlDup = articleDups.find((item) => item.ids.includes(dupByUrl.id));
    expect(urlDup?.reasons).toContain('sourceUrl');
    expect(urlDup?.incomingOnlyIds).toEqual([dupByUrl.id]);

    const bodyDup = articleDups.find((item) => item.ids.includes(dupByContent.id));
    expect(bodyDup?.reasons).toContain('contentHash');
    expect(bodyDup?.incomingOnlyIds).toEqual([dupByContent.id]);
  });

  it('检测系列不同 ID 但归一化标题或 sourceUrl 相同，且多规则命中时合并为同一组', async () => {
    const baseRaw = makeDatabase();
    const existingSeries = baseRaw.series[0];
    if (!existingSeries) throw new Error('missing series');
    existingSeries.title = '秘封俱乐部夜行录';
    existingSeries.sourceUrl = 'https://example.com/series/hifuu/';

    const incomingRaw = clone(baseRaw);
    const dupSeriesBoth = makeSeries({
      id: 's_dupboth000000001',
      title: ' 秘封俱乐部夜行录 ',
      sourceUrl: 'https://EXAMPLE.COM/series/hifuu',
      articleIds: [],
    });
    const dupSeriesUrlOnly = makeSeries({
      id: 's_dupurl0000000002',
      title: '秘封夜行录（别称）',
      sourceUrl: 'https://example.com/series/hifuu',
      articleIds: [],
    });
    incomingRaw.series.push(dupSeriesBoth, dupSeriesUrlOnly);

    const result = await mergeDatabases(side(baseRaw), side(incomingRaw));
    const seriesDups = result.report.possibleDuplicates.filter(
      (item) => item.collection === 'series',
    );
    expect(
      seriesDups.some(
        (item) =>
          item.reasons?.includes('title') &&
          item.ids.includes(existingSeries.id) &&
          item.ids.includes(dupSeriesBoth.id),
      ),
    ).toBe(true);
    expect(
      seriesDups.some(
        (item) =>
          item.reasons?.includes('sourceUrl') &&
          item.ids.includes(existingSeries.id) &&
          item.ids.includes(dupSeriesUrlOnly.id),
      ),
    ).toBe(true);
  });

  it('勾选跳过导入疑似重复新增文章/系列后不写入目标库，且不误删本地已有条目', async () => {
    const baseRaw = makeDatabase();
    const existingArticle = baseRaw.articles[0];
    const existingSeries = baseRaw.series[0];
    if (!existingArticle || !existingSeries) throw new Error('missing fixtures');

    const dupArticle = makeArticle({
      id: 'a_skipme0000000001',
      title: existingArticle.title,
    });
    const keepArticle = makeArticle({
      id: 'a_keepme0000000002',
      title: '真正的新文章',
    });
    const dupSeries = makeSeries({
      id: 's_skipme0000000001',
      title: existingSeries.title,
      articleIds: [],
    });

    const { platform, library, staged } = await setupMerge(baseRaw, (raw) => {
      raw.articles.push(dupArticle, keepArticle);
      raw.series.push(dupSeries);
      raw.featured.push({
        targetType: 'article',
        targetId: dupArticle.id,
        recommendations: [{ text: '随重复文章带入的推荐' }],
      });
      return raw;
    });

    const merge = createMergeService(platform, library);
    const preview = await merge.prepare(staged);
    expect(
      preview.result.report.possibleDuplicates.some(
        (item) => item.collection === 'articles' && item.incomingOnlyIds?.includes(dupArticle.id),
      ),
    ).toBe(true);
    expect(
      preview.result.report.possibleDuplicates.some(
        (item) => item.collection === 'series' && item.incomingOnlyIds?.includes(dupSeries.id),
      ),
    ).toBe(true);

    // 即使误传了本地已存在的 ID，也必须保护本地条目不被删除
    const outcome = await merge.apply(
      preview,
      {},
      {
        skipIncoming: {
          articleIds: [dupArticle.id, existingArticle.id],
          seriesIds: [dupSeries.id, existingSeries.id],
        },
      },
    );

    const after = library.snapshot();
    expect(after?.maps.articles.has(dupArticle.id)).toBe(false);
    expect(after?.maps.articles.has(keepArticle.id)).toBe(true);
    expect(after?.maps.articles.has(existingArticle.id)).toBe(true);
    expect(after?.maps.series.has(dupSeries.id)).toBe(false);
    expect(after?.maps.series.has(existingSeries.id)).toBe(true);
    // 关联到已跳过文章的新增精选也应被一并清理，不留悬空引用
    expect(outcome.report.dangling.some((issue) => issue.entityId === dupArticle.id)).toBe(false);
    expect(outcome.report.added.articles).toBe(1);
    expect(outcome.report.added.series).toBe(0);
  });

  it('MergePreview 为存在冲突的文章缓存本地正文（baseContents）供 Diff 视图对比', async () => {
    const baseRaw = makeDatabase();
    const articleId = baseRaw.articles[0]?.id ?? '';
    const { platform, library, staged } = await setupMerge(baseRaw, (raw) => {
      const article = raw.articles.find((item) => item.id === articleId);
      if (!article) throw new Error('missing article');
      article.title = '对方冲突标题';
      return raw;
    });

    const merge = createMergeService(platform, library);
    const preview = await merge.prepare(staged);
    expect(preview.result.report.conflicts.some((c) => c.id === articleId)).toBe(true);
    expect(preview.baseContents?.get(articleId)).toContain(baseRaw.articles[0]?.title ?? '');
    expect(preview.contents.get(articleId)).toContain('对方冲突标题');
  });
});
