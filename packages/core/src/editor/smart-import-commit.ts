import type { Platform, SqlBulkStatement } from '@tpr/platform';
import {
  type ImageAsset,
  type RawDatabase,
  authorIdFor,
  isR18Tag,
  newArticleId,
  newImageId,
  newSeriesId,
  normalizeName,
  tagIdFor,
} from '@tpr/schema';
import { articleMd } from '../db/layout.js';
import type { Library } from '../db/library.js';
import { imageContentType, type ImageExt } from './document-import.js';
import type { ImportChapter, ImportPlan } from './smart-import.js';

export interface StagedImportImage {
  /** 预览里引用的图片 id（ImportSource/ImportChapter 的 imageIds）。 */
  sourceId: string;
  ext: string;
  /** 暂存到磁盘的原图路径；事务成功后由调用方清理。 */
  stagedFile: string;
}

export type ConfirmedAuthor = { existingId: string } | { newName: string };

export interface ConfirmedImport {
  databaseId: string;
  /** 同一次确认的幂等键：重复提交同一批内容必须返回同一份回执。 */
  importId: string;
  plan: ImportPlan;
  images: readonly StagedImportImage[];
  author: ConfirmedAuthor | null;
  status: 'ongoing' | 'completed';
  r18: boolean;
}

export interface ImportReceipt {
  articleIds: string[];
  seriesId?: string;
  imageCount: number;
}

const RECEIPT_TABLE =
  'CREATE TABLE IF NOT EXISTS import_receipts(import_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, receipt_json TEXT NOT NULL)';

/** 稳定的短哈希：同一批内容在任何平台算出同一个值（不依赖 crypto，core 要能跑在浏览器预览里）。 */
function hashText(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 16777619) >>> 0;
    b = Math.imul(b + code, 2246822519) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/** 指纹只覆盖「会改变写入结果」的输入，不含时间戳与暂存路径。 */
export function fingerprintOf(input: ConfirmedImport): string {
  const plan = input.plan;
  const body = {
    title: plan.title,
    mode: plan.mode,
    sourceUrl: plan.sourceUrl ?? null,
    authorName: plan.authorName ?? null,
    coverId: plan.coverId ?? null,
    chapters: plan.chapters.map((chapter) => ({
      key: chapter.key,
      title: chapter.title,
      markdown: chapter.markdown,
      blockIds: chapter.blockIds,
      imageIds: chapter.imageIds,
      characterTagIds: chapter.characterTagIds,
      plotTagIds: chapter.plotTagIds,
    })),
    images: input.images.map((image) => ({ sourceId: image.sourceId, ext: image.ext })),
    author: input.author,
    status: input.status,
    r18: input.r18,
  };
  return hashText(JSON.stringify(body));
}

interface StoredReceipt {
  fingerprint: string;
  receipt: ImportReceipt;
}

/** 回执表可能还不存在（这是第一次导入），查询失败就当没有。 */
async function readReceipt(
  platform: Platform,
  dbPath: string,
  importId: string,
): Promise<StoredReceipt | null> {
  let rows: readonly Record<string, unknown>[];
  try {
    rows = await platform.sql.query(
      dbPath,
      'SELECT fingerprint, receipt_json FROM import_receipts WHERE import_id = ?',
      [importId],
    );
  } catch {
    return null;
  }
  const row = rows[0];
  if (!row) return null;
  return {
    fingerprint: String(row.fingerprint),
    receipt: JSON.parse(String(row.receipt_json)) as ImportReceipt,
  };
}

const IMAGE_EXTS: readonly ImageExt[] = ['png', 'jpg', 'jpeg', 'webp', 'gif'];

function normalizeExt(ext: string): ImageExt {
  const lower = ext.toLowerCase().replace(/^\./, '');
  if ((IMAGE_EXTS as readonly string[]).includes(lower)) return lower as ImageExt;
  throw new Error(`暂存图片的格式不受支持：${ext}`);
}

/** 只用库里已有的标签：类别不符或已被删除都在写入前失败。 */
function validateTags(database: RawDatabase, chapters: readonly ImportChapter[]): void {
  const byId = new Map(database.tags.map((tag) => [tag.id, tag]));
  const check = (ids: readonly string[], category: 'character' | 'plot'): void => {
    for (const id of ids) {
      const tag = byId.get(id);
      if (!tag) throw new Error(`标签 ${id} 已不在书库里，请重新选择`);
      if (tag.category !== category) {
        throw new Error(
          `标签 ${id} 不是${category === 'character' ? '人物' : '情节'}标签，请重新选择`,
        );
      }
    }
  };
  for (const chapter of chapters) {
    check(chapter.characterTagIds, 'character');
    check(chapter.plotTagIds, 'plot');
  }
}

/**
 * 把一份确认过的预览写进书库：一次事务、一张回执。
 *
 * - 目标是快照里的书库 id 对不上就直接失败（预览期间用户可能换了书库）。
 * - 同一 importId 且指纹相同的重复确认返回原回执，不重复写入。
 * - 正文、原图、元数据、回执同进同出；任何一步失败整批回滚。
 */
export async function commitImport(library: Library, input: ConfirmedImport): Promise<ImportReceipt> {
  const fingerprint = fingerprintOf(input);
  const staged: StagedImportImage[] = [];
  let platform: Platform | null = null;

  const receipt = await library.withTransaction(async (tx) => {
    platform = tx.platform;
    if (input.databaseId !== tx.databaseId) {
      throw new Error('目标书库已经切换，请重新确认导入');
    }
    const existing = await readReceipt(tx.platform, tx.dbPath, input.importId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new Error('importId ' + input.importId + ' 已用于另一批内容，请重新生成预览');
      }
      return { next: tx.previous, statements: [], result: existing.receipt };
    }

    const plan = input.plan;
    const chapters = plan.chapters;
    if (chapters.length === 0) throw new Error('没有可导入的章节，请重新生成预览');
    const isSeries = plan.mode === 'series';
    if (!isSeries && chapters.length !== 1) {
      throw new Error('短篇只能有一章；要发系列请重新生成预览');
    }

    const now = new Date().toISOString();
    const next = structuredClone(tx.previous);
    validateTags(next, chapters);

    let r18TagId: string | null = null;
    if (input.r18) {
      const existingR18 = next.tags.find((tag) => tag.category === 'plot' && isR18Tag(tag));
      if (existingR18) {
        r18TagId = existingR18.id;
      } else {
        r18TagId = await tagIdFor('plot', 'R18');
        next.tags.push({ id: r18TagId, category: 'plot', name: 'R18', aliases: [], updatedAt: now });
      }
    }

    let authorIds: string[] = [];
    const authorInput = input.author;
    if (authorInput) {
      if ('existingId' in authorInput) {
        const existingId = authorInput.existingId;
        const found = next.authors.find((author) => author.id === existingId);
        if (!found) throw new Error('选中的作者已不在书库里，请重新选择');
        authorIds = [found.id];
      } else {
        const name = authorInput.newName.trim();
        if (!name) throw new Error('作者名不能为空');
        const normalized = normalizeName(name);
        const found = next.authors.find((author) => normalizeName(author.canonicalName) === normalized);
        if (found) {
          authorIds = [found.id];
        } else {
          const id = await authorIdFor(name);
          next.authors.push({ id, canonicalName: name, aliases: [], updatedAt: now });
          authorIds = [id];
        }
      }
    }

    const stagedBySource = new Map(input.images.map((image) => [image.sourceId, image]));
    const usedSourceIds: string[] = [];
    const use = (sourceId?: string): void => {
      if (sourceId && !usedSourceIds.includes(sourceId)) usedSourceIds.push(sourceId);
    };
    use(plan.coverId);
    for (const chapter of chapters) for (const imageId of chapter.imageIds) use(imageId);

    const imageIdBySource = new Map<string, string>();
    const imageStatements: SqlBulkStatement[] = [];
    const images: ImageAsset[] = [];
    for (const sourceId of usedSourceIds) {
      const asset = stagedBySource.get(sourceId);
      if (!asset) throw new Error('图片 ' + sourceId + ' 的暂存文件不见了，请重新导入');
      const ext = normalizeExt(asset.ext);
      const id = newImageId();
      const stat = await tx.platform.fs.stat(asset.stagedFile);
      if (!stat.isFile) throw new Error('图片 ' + sourceId + ' 的暂存文件不见了，请重新导入');
      imageIdBySource.set(sourceId, id);
      images.push({
        id,
        file: id + '.' + ext,
        kind: sourceId === plan.coverId ? 'cover' : 'illustration',
        updatedAt: now,
      });
      imageStatements.push({
        sql: 'UPDATE images SET data = ? WHERE id = ?',
        params: [id],
        source: { file: asset.stagedFile, kind: 'blob' },
      });
      imageStatements.push({
        sql: 'UPDATE images SET byte_size = ? WHERE id = ?',
        params: [stat.size, id],
      });
      staged.push(asset);
    }
    next.images.push(...images);

    const articleIds: string[] = [];
    const contentStatements: SqlBulkStatement[] = [];
    const seriesCharacterTags = new Set<string>();
    const seriesPlotTags = new Set<string>();
    const seriesId = isSeries ? newSeriesId() : undefined;

    for (const chapter of chapters) {
      const id = newArticleId();
      articleIds.push(id);
      const chapterImages = chapter.imageIds
        .map((sourceId) => imageIdBySource.get(sourceId))
        .filter((imageId): imageId is string => Boolean(imageId));
      const coverImageId = chapterImages[0];
      const illustrationImageIds = chapterImages.slice(1);
      const plotTagIds = [...chapter.plotTagIds];
      if (r18TagId && !plotTagIds.includes(r18TagId)) plotTagIds.push(r18TagId);
      for (const tagId of chapter.characterTagIds) seriesCharacterTags.add(tagId);
      for (const tagId of plotTagIds) seriesPlotTags.add(tagId);
      next.articles.push({
        id,
        type: isSeries ? 'series-entry' : 'short',
        title: chapter.title.trim() || plan.title,
        summary: '',
        content: { file: articleMd(id) },
        authorIds,
        translatorIds: [],
        characterTagIds: [...chapter.characterTagIds],
        plotTagIds,
        ...(seriesId ? { seriesId } : {}),
        ...(coverImageId ? { coverImageId } : {}),
        ...(illustrationImageIds.length > 0 ? { illustrationImageIds } : {}),
        ...(plan.sourceUrl ? { sourceUrl: plan.sourceUrl } : {}),
        createdAt: now,
        updatedAt: now,
      });
      contentStatements.push({
        sql: 'INSERT INTO article_contents(article_id, markdown) VALUES (?, ?) ON CONFLICT(article_id) DO UPDATE SET markdown = excluded.markdown',
        params: [id, chapter.markdown],
      });
    }

    if (seriesId) {
      const seriesCoverId = plan.coverId ? imageIdBySource.get(plan.coverId) : undefined;
      next.series.push({
        id: seriesId,
        title: plan.title,
        summary: '',
        status: input.status,
        articleIds,
        authorIds,
        translatorIds: [],
        characterTagIds: [...seriesCharacterTags],
        plotTagIds: [...seriesPlotTags],
        autoFillFields: [],
        ...(seriesCoverId ? { coverImageId: seriesCoverId } : {}),
        ...(plan.sourceUrl ? { sourceUrl: plan.sourceUrl } : {}),
        createdAt: now,
        updatedAt: now,
      });
    }

    const result: ImportReceipt = {
      articleIds,
      ...(seriesId ? { seriesId } : {}),
      imageCount: images.length,
    };
    const statements: SqlBulkStatement[] = [
      ...imageStatements,
      ...contentStatements,
      { sql: RECEIPT_TABLE },
      {
        sql: 'INSERT INTO import_receipts(import_id, fingerprint, receipt_json) VALUES (?, ?, ?) ON CONFLICT(import_id) DO UPDATE SET fingerprint = excluded.fingerprint, receipt_json = excluded.receipt_json',
        params: [input.importId, fingerprint, JSON.stringify(result)],
      },
    ];
    return { next, statements, result };
  });

  if (platform) {
    const fs = (platform as Platform).fs;
    for (const asset of staged) {
      try {
        await fs.remove(asset.stagedFile);
      } catch {
        // 暂存文件清不掉不影响已经提交的书库。
      }
    }
  }
  return receipt;
}

