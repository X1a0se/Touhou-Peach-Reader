/**
 * 书库批量维护与数据清洗纯业务逻辑：
 * - 文章批量编辑 / 批量删除
 * - 孤儿图片扫描与可释放空间估算
 * - 重复作者一键合并与影响范围统计
 *
 * 全部为纯函数（不修改入参、不直接触碰 IO），供 Editor 服务与单元测试共用。
 */
import {
  type ArticleFile,
  type ImageAsset,
  type ImageKind,
  normalizeName,
  type RawDatabase,
} from '@tpr/schema';
import type { DBSnapshot } from '../db/snapshot.js';

/** 当缺少 SQLite 实际字节数时，按图片用途给出的保守估算字节数。 */
export const DEFAULT_IMAGE_BYTES_BY_KIND: Record<ImageKind, number> = {
  cover: 180 * 1024,
  illustration: 320 * 1024,
  captioned: 240 * 1024,
  other: 200 * 1024,
};

export interface FindOrphanImagesOptions {
  /** 文章正文映射（articleId -> markdown），用于检测正文内嵌图片引用 */
  articleContents?: ReadonlyMap<string, string> | Record<string, string>;
  /** 图片精确字节数映射（imageId -> bytes，例如来自 SQLite images.byte_size） */
  imageByteSizes?: ReadonlyMap<string, number> | Record<string, number>;
  /** 缺少精确字节数时按用途估算的回退字节数 */
  fallbackBytesByKind?: Partial<Record<ImageKind, number>>;
}

export interface OrphanImageItem {
  image: ImageAsset;
  /** 实际或估算的字节数 */
  bytes: number;
  /** true 表示该数值为按用途估算值，false 表示来自实际字节数 */
  estimated: boolean;
}

export interface OrphanImagesReport {
  orphans: OrphanImageItem[];
  totalBytes: number;
  hasEstimated: boolean;
  scannedArticles: number;
}

export interface AuthorMergeImpact {
  /** 受影响的文章数（作者或译者字段命中任一即计 1 篇） */
  articleCount: number;
  /** 受影响的系列数（作者或译者字段命中任一即计 1 个） */
  seriesCount: number;
  articleAuthorRefs: number;
  articleTranslatorRefs: number;
  seriesAuthorRefs: number;
  seriesTranslatorRefs: number;
}

export interface MergeAuthorsResult {
  db: RawDatabase;
  impact: AuthorMergeImpact;
}

export interface BatchArticleEditPatch {
  addCharacterTagIds?: readonly string[];
  removeCharacterTagIds?: readonly string[];
  addPlotTagIds?: readonly string[];
  removePlotTagIds?: readonly string[];
  authors?: { mode: 'set' | 'add'; ids: readonly string[] };
  translators?: { mode: 'set' | 'add'; ids: readonly string[] };
  /** 传系列 ID 按序追加至该系列末尾；传 '' 或 null 移出系列转为独立短篇 */
  seriesId?: string | null;
}

export interface BatchArticleEditResult {
  updatedCount: number;
  updatedIds: string[];
}

export interface BatchArticleEditOutcome {
  db: RawDatabase;
  result: BatchArticleEditResult;
}

export interface BatchDeleteArticlesOutcome {
  db: RawDatabase;
  deletedCount: number;
  deletedIds: string[];
}

const MD_IMAGE_RE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
const HTML_IMG_SRC_RE = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;

function normalizeAssetPath(raw: string): string {
  const withoutHash = raw.split('#')[0] ?? '';
  const withoutQuery = withoutHash.split('?')[0] ?? '';
  return withoutQuery
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/|\/)+/, '');
}

function readLookup<V>(
  source: ReadonlyMap<string, V> | Record<string, V> | undefined,
  key: string,
): V | undefined {
  if (!source) return undefined;
  if (source instanceof Map) return source.get(key);
  return (source as Record<string, V>)[key];
}

function iterateContents(
  source: ReadonlyMap<string, string> | Record<string, string> | undefined,
): string[] {
  if (!source) return [];
  if (source instanceof Map) return [...source.values()];
  return Object.values(source);
}

function cleanOrdered(items: readonly string[] | undefined): string[] {
  if (!items || items.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function replaceAuthorId(
  ids: readonly string[],
  sourceId: string,
  targetId: string,
): { next: string[]; changed: boolean } {
  if (!ids.includes(sourceId)) return { next: [...ids], changed: false };
  const next: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const mapped = id === sourceId ? targetId : id;
    if (seen.has(mapped)) continue;
    seen.add(mapped);
    next.push(mapped);
  }
  return { next, changed: true };
}

/**
 * 扫描未被任何文章/系列作为封面、插图或正文内嵌图引用的 ImageAsset，
 * 并汇总可释放的实际或估算字节数。
 */
export function findOrphanImages(
  snapshot: Pick<DBSnapshot, 'images' | 'articles' | 'series'>,
  options: FindOrphanImagesOptions = {},
): OrphanImagesReport {
  const referenced = new Set<string>();

  for (const article of snapshot.articles) {
    if (article.coverImageId) referenced.add(article.coverImageId);
    for (const imageId of article.illustrationImageIds ?? []) {
      referenced.add(imageId);
    }
  }
  for (const series of snapshot.series) {
    if (series.coverImageId) referenced.add(series.coverImageId);
    for (const imageId of series.illustrationImageIds ?? []) {
      referenced.add(imageId);
    }
  }

  const contents = iterateContents(options.articleContents);
  if (contents.length > 0 && snapshot.images.length > 0) {
    const byNormalizedFile = new Map<string, string>();
    const unreferencedImages: { id: string; file: string }[] = [];
    for (const image of snapshot.images) {
      if (referenced.has(image.id)) continue;
      const normalizedFile = normalizeAssetPath(image.file);
      byNormalizedFile.set(normalizedFile, image.id);
      unreferencedImages.push({ id: image.id, file: normalizedFile });
    }

    if (unreferencedImages.length > 0) {
      for (const markdown of contents) {
        if (!markdown) continue;
        const urls: string[] = [];
        MD_IMAGE_RE.lastIndex = 0;
        let match = MD_IMAGE_RE.exec(markdown);
        while (match !== null) {
          if (match[1]) urls.push(match[1]);
          match = MD_IMAGE_RE.exec(markdown);
        }
        HTML_IMG_SRC_RE.lastIndex = 0;
        match = HTML_IMG_SRC_RE.exec(markdown);
        while (match !== null) {
          const url = match[1] ?? match[2] ?? match[3];
          if (url) urls.push(url);
          match = HTML_IMG_SRC_RE.exec(markdown);
        }

        for (const rawUrl of urls) {
          const normalized = normalizeAssetPath(rawUrl);
          if (!normalized) continue;
          const exact = byNormalizedFile.get(normalized);
          if (exact) {
            referenced.add(exact);
            continue;
          }
          for (const candidate of unreferencedImages) {
            if (referenced.has(candidate.id)) continue;
            if (
              normalized.endsWith(`/${candidate.file}`) ||
              normalized === candidate.id ||
              normalized.includes(candidate.id)
            ) {
              referenced.add(candidate.id);
            }
          }
        }

        // 保守兜底：正文中直接包含图片相对路径（例如自定义语法或纯路径引用）时也视为已引用
        for (const candidate of unreferencedImages) {
          if (referenced.has(candidate.id)) continue;
          if (candidate.file && markdown.includes(candidate.file)) {
            referenced.add(candidate.id);
          }
        }
      }
    }
  }

  const orphans: OrphanImageItem[] = [];
  let totalBytes = 0;
  let hasEstimated = false;

  for (const image of snapshot.images) {
    if (referenced.has(image.id)) continue;
    const known = readLookup(options.imageByteSizes, image.id);
    const hasKnown = typeof known === 'number' && Number.isFinite(known) && known >= 0;
    const bytes = hasKnown
      ? known
      : (options.fallbackBytesByKind?.[image.kind] ?? DEFAULT_IMAGE_BYTES_BY_KIND[image.kind]);
    const estimated = !hasKnown;
    if (estimated) hasEstimated = true;
    totalBytes += bytes;
    orphans.push({ image, bytes, estimated });
  }

  return {
    orphans,
    totalBytes,
    hasEstimated,
    scannedArticles: contents.length,
  };
}

/** 统计指定作者在全库文章与系列中的引用影响范围。 */
export function countAuthorImpact(
  snapshot: Pick<DBSnapshot, 'articles' | 'series'>,
  authorId: string,
): AuthorMergeImpact {
  let articleCount = 0;
  let seriesCount = 0;
  let articleAuthorRefs = 0;
  let articleTranslatorRefs = 0;
  let seriesAuthorRefs = 0;
  let seriesTranslatorRefs = 0;

  for (const article of snapshot.articles) {
    const asAuthor = article.authorIds.includes(authorId);
    const asTranslator = article.translatorIds.includes(authorId);
    if (asAuthor) articleAuthorRefs += 1;
    if (asTranslator) articleTranslatorRefs += 1;
    if (asAuthor || asTranslator) articleCount += 1;
  }

  for (const series of snapshot.series) {
    const asAuthor = series.authorIds.includes(authorId);
    const asTranslator = series.translatorIds.includes(authorId);
    if (asAuthor) seriesAuthorRefs += 1;
    if (asTranslator) seriesTranslatorRefs += 1;
    if (asAuthor || asTranslator) seriesCount += 1;
  }

  return {
    articleCount,
    seriesCount,
    articleAuthorRefs,
    articleTranslatorRefs,
    seriesAuthorRefs,
    seriesTranslatorRefs,
  };
}

/**
 * 合并重复作者（纯函数）：
 * - 将 sourceId 的主名与全部别名并入 targetId 的 aliases（归一化去重，不重复 target 主名）
 * - 将全库所有文章与系列的 authorIds / translatorIds 中的 sourceId 替换为 targetId（去重）
 * - 删除 sourceId 实体
 */
export function mergeAuthors(
  db: RawDatabase,
  sourceId: string,
  targetId: string,
  nowIso: string = new Date().toISOString(),
): MergeAuthorsResult {
  const src = sourceId.trim();
  const dst = targetId.trim();
  if (!src || !dst) throw new Error('请选择要合并的源作者与目标作者');
  if (src === dst) throw new Error('不能把作者合并到自身');

  const next = structuredClone(db);
  const source = next.authors.find((author) => author.id === src);
  if (!source) throw new Error(`源作者 ${src} 不存在`);
  const target = next.authors.find((author) => author.id === dst);
  if (!target) throw new Error(`目标作者 ${dst} 不存在`);

  const targetKey = normalizeName(target.canonicalName);
  const seenKeys = new Set<string>([targetKey]);
  const nextAliases: string[] = [];
  const pushAlias = (raw: string): void => {
    const value = raw.trim();
    const key = normalizeName(value);
    if (!value || !key || seenKeys.has(key)) return;
    seenKeys.add(key);
    nextAliases.push(value);
  };

  for (const alias of target.aliases) pushAlias(alias);
  pushAlias(source.canonicalName);
  for (const alias of source.aliases) pushAlias(alias);

  target.aliases = nextAliases;
  target.updatedAt = nowIso;

  let articleCount = 0;
  let seriesCount = 0;
  let articleAuthorRefs = 0;
  let articleTranslatorRefs = 0;
  let seriesAuthorRefs = 0;
  let seriesTranslatorRefs = 0;

  for (const article of next.articles) {
    const authors = replaceAuthorId(article.authorIds, src, dst);
    const translators = replaceAuthorId(article.translatorIds, src, dst);
    if (authors.changed) {
      article.authorIds = authors.next;
      articleAuthorRefs += 1;
    }
    if (translators.changed) {
      article.translatorIds = translators.next;
      articleTranslatorRefs += 1;
    }
    if (authors.changed || translators.changed) {
      article.updatedAt = nowIso;
      articleCount += 1;
    }
  }

  for (const series of next.series) {
    const authors = replaceAuthorId(series.authorIds, src, dst);
    const translators = replaceAuthorId(series.translatorIds, src, dst);
    if (authors.changed) {
      series.authorIds = authors.next;
      seriesAuthorRefs += 1;
    }
    if (translators.changed) {
      series.translatorIds = translators.next;
      seriesTranslatorRefs += 1;
    }
    if (authors.changed || translators.changed) {
      series.updatedAt = nowIso;
      seriesCount += 1;
    }
  }

  next.authors = next.authors.filter((author) => author.id !== src);

  return {
    db: next,
    impact: {
      articleCount,
      seriesCount,
      articleAuthorRefs,
      articleTranslatorRefs,
      seriesAuthorRefs,
      seriesTranslatorRefs,
    },
  };
}

/**
 * 文章批量编辑（纯函数）：
 * - 批量追加/移除角色与剧情标签
 * - 批量设置/追加作者与译者
 * - 批量移入指定系列（按传入顺序追加至末尾）或移出系列
 */
export function applyBatchArticleEdit(
  db: RawDatabase,
  articleIds: readonly string[],
  patch: BatchArticleEditPatch,
  nowIso: string = new Date().toISOString(),
): BatchArticleEditOutcome {
  const orderedIds = cleanOrdered(articleIds);
  const next = structuredClone(db);
  if (orderedIds.length === 0) {
    return { db: next, result: { updatedCount: 0, updatedIds: [] } };
  }

  const addChar = cleanOrdered(patch.addCharacterTagIds);
  const removeChar = new Set(cleanOrdered(patch.removeCharacterTagIds));
  const addPlot = cleanOrdered(patch.addPlotTagIds);
  const removePlot = new Set(cleanOrdered(patch.removePlotTagIds));
  const authorPatch = patch.authors
    ? { mode: patch.authors.mode, ids: cleanOrdered(patch.authors.ids) }
    : null;
  const translatorPatch = patch.translators
    ? { mode: patch.translators.mode, ids: cleanOrdered(patch.translators.ids) }
    : null;

  const hasSeriesChange = patch.seriesId !== undefined;
  const targetSeriesId = hasSeriesChange ? (patch.seriesId ?? '').trim() : '';
  const targetSeries = targetSeriesId
    ? next.series.find((series) => series.id === targetSeriesId)
    : undefined;
  if (targetSeriesId && !targetSeries) {
    throw new Error(`目标系列 ${targetSeriesId} 不存在`);
  }

  const articlesById = new Map<string, ArticleFile>(
    next.articles.map((article) => [article.id, article]),
  );
  const touchedSeries = new Set<string>();
  const updatedIds: string[] = [];

  for (const id of orderedIds) {
    const article = articlesById.get(id);
    if (!article) continue;

    let changed = false;

    if (addChar.length > 0 || removeChar.size > 0) {
      const merged = cleanOrdered([...article.characterTagIds, ...addChar]).filter(
        (tagId) => !removeChar.has(tagId),
      );
      if (!arraysEqual(article.characterTagIds, merged)) {
        article.characterTagIds = merged;
        changed = true;
      }
    }

    if (addPlot.length > 0 || removePlot.size > 0) {
      const merged = cleanOrdered([...article.plotTagIds, ...addPlot]).filter(
        (tagId) => !removePlot.has(tagId),
      );
      if (!arraysEqual(article.plotTagIds, merged)) {
        article.plotTagIds = merged;
        changed = true;
      }
    }

    if (authorPatch) {
      const nextAuthors =
        authorPatch.mode === 'set'
          ? [...authorPatch.ids]
          : cleanOrdered([...article.authorIds, ...authorPatch.ids]);
      if (!arraysEqual(article.authorIds, nextAuthors)) {
        article.authorIds = nextAuthors;
        changed = true;
      }
    }

    if (translatorPatch) {
      const nextTranslators =
        translatorPatch.mode === 'set'
          ? [...translatorPatch.ids]
          : cleanOrdered([...article.translatorIds, ...translatorPatch.ids]);
      if (!arraysEqual(article.translatorIds, nextTranslators)) {
        article.translatorIds = nextTranslators;
        changed = true;
      }
    }

    if (hasSeriesChange) {
      const previousSeriesId = article.seriesId ?? '';
      if (targetSeriesId) {
        if (previousSeriesId !== targetSeriesId || article.type !== 'series-entry') {
          article.type = 'series-entry';
          article.seriesId = targetSeriesId;
          changed = true;
        }
        // 从其他系列中移除
        for (const series of next.series) {
          if (series.id === targetSeriesId) continue;
          if (!series.articleIds.includes(id)) continue;
          series.articleIds = series.articleIds.filter((item) => item !== id);
          touchedSeries.add(series.id);
        }
        // 按序追加到目标系列末尾（已在目标系列里则保持原位）
        if (targetSeries && !targetSeries.articleIds.includes(id)) {
          targetSeries.articleIds = [...targetSeries.articleIds, id];
          touchedSeries.add(targetSeries.id);
          changed = true;
        }
      } else {
        if (previousSeriesId || article.type !== 'short') {
          article.type = 'short';
          delete article.seriesId;
          changed = true;
        }
        for (const series of next.series) {
          if (!series.articleIds.includes(id)) continue;
          series.articleIds = series.articleIds.filter((item) => item !== id);
          touchedSeries.add(series.id);
          changed = true;
        }
      }
    }

    if (changed) {
      article.updatedAt = nowIso;
      updatedIds.push(id);
    }
  }

  for (const series of next.series) {
    if (touchedSeries.has(series.id)) {
      series.updatedAt = nowIso;
    }
  }

  return {
    db: next,
    result: {
      updatedCount: updatedIds.length,
      updatedIds,
    },
  };
}

/** 批量删除文章并同步清理系列目录与精选推荐（纯函数）。 */
export function applyBatchDeleteArticles(
  db: RawDatabase,
  articleIds: readonly string[],
  nowIso: string = new Date().toISOString(),
): BatchDeleteArticlesOutcome {
  const targetIds = new Set(cleanOrdered(articleIds));
  const next = structuredClone(db);
  if (targetIds.size === 0) {
    return { db: next, deletedCount: 0, deletedIds: [] };
  }

  const deletedIds: string[] = [];
  next.articles = next.articles.filter((article) => {
    if (targetIds.has(article.id)) {
      deletedIds.push(article.id);
      return false;
    }
    return true;
  });

  if (deletedIds.length === 0) {
    return { db: next, deletedCount: 0, deletedIds: [] };
  }

  const deletedSet = new Set(deletedIds);
  for (const series of next.series) {
    const filtered = series.articleIds.filter((id) => !deletedSet.has(id));
    if (filtered.length === series.articleIds.length) continue;
    series.articleIds = filtered;
    series.updatedAt = nowIso;
  }

  next.featured = next.featured.filter(
    (entry) => !(entry.targetType === 'article' && deletedSet.has(entry.targetId)),
  );

  return {
    db: next,
    deletedCount: deletedIds.length,
    deletedIds,
  };
}
