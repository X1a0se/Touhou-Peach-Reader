/**
 * 编辑器（Goal 9）：所有写操作都走 `library.applyEdit`，先克隆草稿、校验、再整体落盘。
 * 图片二进制写入 SQLite BLOB，元数据由差异事务同步。
 */
import type { Platform } from '@tpr/platform';
import {
  type ArticleFile,
  type Author,
  authorIdFor,
  type CreditsEntry,
  type ImageAsset,
  type ImageKind,
  newArticleId,
  newImageId,
  newSeriesId,
  normalizeName,
  type Recommendation,
  type Series,
  type SeriesAutoFillField,
  type Tag,
  type TagCategory,
  tagIdFor,
} from '@tpr/schema';
import type { Library } from '../db/library.js';
import { readImageByteSizes, writeImageBlob } from '../db/sql/store.js';
import {
  type AuthorMergeImpact,
  applyBatchArticleEdit,
  applyBatchDeleteArticles,
  type BatchArticleEditPatch,
  type BatchArticleEditResult,
  findOrphanImages,
  mergeAuthors as mergeAuthorsInDb,
  type OrphanImagesReport,
} from './maintenance.js';

export * from './document-import.js';
export * from './maintenance.js';

export interface ArticleDraft {
  id?: string;
  type: 'short' | 'series-entry';
  title: string;
  summary: string;
  /** 不传表示保留现有正文（编辑元数据时不必重写正文） */
  content?: string;
  authorIds: string[];
  translatorIds: string[];
  characterTagIds: string[];
  plotTagIds: string[];
  seriesId?: string | null;
  coverImageId?: string | null;
  illustrationImageIds: string[];
  sourceUrl?: string | null;
}

export interface SeriesDraft {
  id?: string;
  title: string;
  summary: string;
  status: 'ongoing' | 'completed';
  articleIds: string[];
  authorIds: string[];
  translatorIds: string[];
  characterTagIds: string[];
  plotTagIds: string[];
  /** 新文章进入本系列时自动补空的字段；不传表示保留原值，传 `[]` 表示清空 */
  autoFillFields?: SeriesAutoFillField[];
  coverImageId?: string | null;
  illustrationImageIds?: string[];
  sourceUrl?: string | null;
}

/** 一次同步操作：把系列的某个字段写到某篇文章上。 */
export interface SeriesMetaSyncItem {
  articleId: string;
  field: SeriesAutoFillField;
}

export interface AuthorDraft {
  id?: string;
  canonicalName: string;
  aliases: string[];
  /** 不传表示保留原值，`null` / 空白表示清空 */
  notes?: string | null;
  /** 不传表示保留原值，`null` / 空白表示清空 */
  sourceUrl?: string | null;
}

export interface TagDraft {
  id?: string;
  category: TagCategory;
  name: string;
  aliases?: string[];
}

export interface ImageDraft {
  id?: string;
  bytes: Uint8Array;
  /** 不带点，例如 png / jpg / webp */
  ext: string;
  kind: ImageKind;
  caption?: string;
}

export interface Editor {
  saveArticle(draft: ArticleDraft): Promise<string>;
  deleteArticle(id: string): Promise<void>;
  /** 批量编辑多篇文章的标签、作者/译者或所属系列；单次事务落盘。 */
  batchEditArticles(
    articleIds: readonly string[],
    patch: BatchArticleEditPatch,
  ): Promise<BatchArticleEditResult>;
  /** 批量删除多篇文章，同步清理系列目录与精选推荐。 */
  batchDeleteArticles(articleIds: readonly string[]): Promise<number>;
  saveSeries(draft: SeriesDraft): Promise<string>;
  deleteSeries(id: string): Promise<void>;
  /** 按显式清单把系列当前值写到文章上；返回实际改动条数。 */
  applySeriesMetaSync(seriesId: string, items: readonly SeriesMetaSyncItem[]): Promise<number>;
  saveAuthor(draft: AuthorDraft): Promise<string>;
  deleteAuthor(id: string): Promise<void>;
  /** 将 sourceId 合并到 targetId：主名与别名并入 target.aliases，改写全库文章/系列引用后删除源作者。 */
  mergeAuthors(sourceId: string, targetId: string): Promise<AuthorMergeImpact>;
  saveTag(draft: TagDraft): Promise<string>;
  deleteTag(id: string): Promise<void>;
  /** 把同类别的一个或多个标签合并到目标标签；目标 id 不变，源标签被删除 */
  mergeTags(sourceIds: readonly string[], targetId: string): Promise<void>;
  saveImage(draft: ImageDraft): Promise<string>;
  updateImage(id: string, patch: { kind?: ImageKind; caption?: string }): Promise<void>;
  deleteImage(id: string): Promise<void>;
  /** 批量删除多张图片并清理可能残留的引用。 */
  deleteImages(ids: readonly string[]): Promise<number>;
  /** 扫描当前数据库中未被任何文章/系列封面、插图或正文内嵌图引用的图片。 */
  scanOrphanImages(): Promise<OrphanImagesReport>;
  saveFeatured(
    targetType: 'article' | 'series',
    targetId: string,
    recommendations: Recommendation[],
  ): Promise<void>;
  deleteFeatured(targetType: 'article' | 'series', targetId: string): Promise<void>;
  saveCredits(entries: CreditsEntry[]): Promise<void>;
}

const now = (): string => new Date().toISOString();
const trim = (value: string): string => value.trim();
const clean = (items: string[] | undefined): string[] => [
  ...new Set((items ?? []).map(trim).filter(Boolean)),
];

function requireTitle(title: string, label: string): string {
  const value = trim(title);
  if (!value) throw new Error(`${label}标题不能为空`);
  return value;
}

/** 两个 id 数组是否表示同一个集合（顺序不算差异）。 */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * 可选文本字段的清空：`undefined` 表示调用方没表态（保留原值），
 * `null` 或全空白表示用户要清空。
 *
 * 必须在 `Object.assign(existing, next)` 之后调用 —— `next` 里空值是被条件展开
 * 省掉的，而 `Object.assign` 只会覆盖、不会删键，旧值会原样留下。
 * 同一手法见 `updateImage` 的 caption 与 `saveArticle` 的 seriesId。
 */
function clearTextWhenEmpty<T extends object>(
  target: T,
  key: keyof T & string,
  value: string | null | undefined,
): void {
  if (value === undefined) return;
  if (value !== null && value.trim()) return;
  delete (target as Record<string, unknown>)[key];
}

/**
 * 把系列的某个字段写到文章上。系列该字段为空、或文章已是该值时返回 false。
 * 只负责复制，不判断「该不该填」—— 那由调用方按策略或清单决定。
 */
function copyField(article: ArticleFile, series: Series, field: SeriesAutoFillField): boolean {
  switch (field) {
    case 'author':
      if (series.authorIds.length === 0 || sameIds(article.authorIds, series.authorIds))
        return false;
      article.authorIds = [...series.authorIds];
      return true;
    case 'translator':
      if (series.translatorIds.length === 0 || sameIds(article.translatorIds, series.translatorIds))
        return false;
      article.translatorIds = [...series.translatorIds];
      return true;
    case 'cover':
      if (!series.coverImageId || article.coverImageId === series.coverImageId) return false;
      article.coverImageId = series.coverImageId;
      return true;
    case 'sourceUrl':
      if (!series.sourceUrl?.trim() || article.sourceUrl === series.sourceUrl) return false;
      article.sourceUrl = series.sourceUrl;
      return true;
  }
}

/** 文章的这个字段是否算「未填写」。 */
function isFieldEmpty(article: ArticleFile, field: SeriesAutoFillField): boolean {
  switch (field) {
    case 'author':
      return article.authorIds.length === 0;
    case 'translator':
      return article.translatorIds.length === 0;
    case 'cover':
      return !article.coverImageId;
    case 'sourceUrl':
      return !article.sourceUrl?.trim();
  }
}

/** 文章新进入系列时按策略补空字段：只填空，不覆盖。返回是否有改动。 */
function fillFromSeries(article: ArticleFile, series: Series): boolean {
  let changed = false;
  for (const field of series.autoFillFields) {
    if (!isFieldEmpty(article, field)) continue;
    if (copyField(article, series, field)) changed = true;
  }
  if (changed) article.updatedAt = now();
  return changed;
}

interface TagRefs {
  characterTagIds: string[];
  plotTagIds: string[];
}

/**
 * 标签合并时改写一个实体的两组标签引用。
 * 目标类别是角色/情节时把目标归位到对应数组，避免同一标签同时出现在两组里；
 * 目标类别是系列/通用时只移除源（调用方已保证此时实体没有源引用）。
 * 返回该实体是否引用了任一源标签。
 */
function rewriteMergedTagRefs(refs: TagRefs, sources: ReadonlySet<string>, target: Tag): boolean {
  const hadSource =
    refs.characterTagIds.some((id) => sources.has(id)) ||
    refs.plotTagIds.some((id) => sources.has(id));
  if (!hadSource) return false;

  let character = refs.characterTagIds.filter((id) => !sources.has(id));
  let plot = refs.plotTagIds.filter((id) => !sources.has(id));
  if (target.category === 'character') {
    plot = plot.filter((id) => id !== target.id);
    if (!character.includes(target.id)) character = [...character, target.id];
  } else if (target.category === 'plot') {
    character = character.filter((id) => id !== target.id);
    if (!plot.includes(target.id)) plot = [...plot, target.id];
  }
  refs.characterTagIds = [...new Set(character)];
  refs.plotTagIds = [...new Set(plot)];
  return true;
}

export function createEditor(platform: Platform, library: Library): Editor {
  const current = (): NonNullable<ReturnType<Library['current']>> => {
    const loaded = library.current();
    if (!loaded) throw new Error('尚未打开数据库，无法编辑');
    return loaded;
  };

  return {
    async saveArticle(draft) {
      const title = requireTitle(draft.title, '文章');
      const id = draft.id ?? newArticleId();
      const targetSeriesId = draft.seriesId ?? '';
      // 类型由系列决定（design §13.3）：要么在某个系列里，要么是短篇。
      if (draft.type === 'series-entry' && !targetSeriesId) {
        throw new Error('系列条目必须放在一个系列里');
      }
      if (draft.content !== undefined) await library.saveContent(id, draft.content);

      await library.applyEdit((db) => {
        const existing = db.articles.find((article) => article.id === id);
        // 必须在 Object.assign 覆盖 existing 之前抓「保存前状态」
        const entering = (existing?.seriesId ?? '') !== targetSeriesId;
        const next = {
          id,
          type: targetSeriesId ? ('series-entry' as const) : ('short' as const),
          title,
          content: existing?.content ?? { file: `articles/${id}.md` },
          summary: trim(draft.summary),
          authorIds: clean(draft.authorIds),
          translatorIds: clean(draft.translatorIds),
          characterTagIds: clean(draft.characterTagIds),
          plotTagIds: clean(draft.plotTagIds),
          ...(targetSeriesId ? { seriesId: targetSeriesId } : {}),
          ...(draft.coverImageId ? { coverImageId: draft.coverImageId } : {}),
          illustrationImageIds: clean(draft.illustrationImageIds),
          ...(draft.sourceUrl?.trim() ? { sourceUrl: draft.sourceUrl.trim() } : {}),
          createdAt: existing?.createdAt ?? now(),
          updatedAt: now(),
        } satisfies (typeof db.articles)[number];
        if (entering && targetSeriesId) {
          const host = db.series.find((series) => series.id === targetSeriesId);
          if (host) fillFromSeries(next, host);
        }
        if (existing) {
          Object.assign(existing, next);
          // 清空系列时必须删掉旧 seriesId，否则 Object.assign 会把它留下
          if (!targetSeriesId) delete existing.seriesId;
          // 同上：清空封面 / 原出处也要删键
          clearTextWhenEmpty(existing, 'coverImageId', draft.coverImageId);
          clearTextWhenEmpty(existing, 'sourceUrl', draft.sourceUrl);
        } else {
          db.articles.push(next);
        }

        // 从属双向自洽：目标系列把文章追加到目录末尾；其它系列把文章移出。
        for (const series of db.series) {
          const listed = series.articleIds.includes(id);
          if (series.id === targetSeriesId) {
            // 已在目录里就保持原位置，避免改标题时把顺序打乱
            if (!listed) {
              series.articleIds = [...series.articleIds, id];
              series.updatedAt = now();
            }
          } else if (listed) {
            series.articleIds = series.articleIds.filter((articleId) => articleId !== id);
            series.updatedAt = now();
          }
        }
      });
      return id;
    },

    async deleteArticle(id) {
      await library.applyEdit((db) => {
        db.articles = db.articles.filter((article) => article.id !== id);
        for (const series of db.series) {
          const articleIds = series.articleIds.filter((articleId) => articleId !== id);
          if (articleIds.length === series.articleIds.length) continue;
          series.articleIds = articleIds;
          series.updatedAt = now();
        }
        db.featured = db.featured.filter(
          (entry) => !(entry.targetType === 'article' && entry.targetId === id),
        );
      });
    },

    async batchEditArticles(articleIds, patch) {
      let result: BatchArticleEditResult = { updatedCount: 0, updatedIds: [] };
      await library.applyEdit((db) => {
        const outcome = applyBatchArticleEdit(db, articleIds, patch, now());
        Object.assign(db, {
          articles: outcome.db.articles,
          series: outcome.db.series,
        });
        result = outcome.result;
      });
      return result;
    },

    async batchDeleteArticles(articleIds) {
      let deletedCount = 0;
      await library.applyEdit((db) => {
        const outcome = applyBatchDeleteArticles(db, articleIds, now());
        Object.assign(db, {
          articles: outcome.db.articles,
          series: outcome.db.series,
          featured: outcome.db.featured,
        });
        deletedCount = outcome.deletedCount;
      });
      return deletedCount;
    },

    async saveSeries(draft) {
      const title = requireTitle(draft.title, '系列');
      const id = draft.id ?? newSeriesId();
      await library.applyEdit((db) => {
        const existing = db.series.find((series) => series.id === id);
        // 保存前的成员清单：只有不在其中的文章才算「新进入系列」
        const beforeIds = new Set(existing?.articleIds ?? []);
        const articleIds = clean(draft.articleIds);
        const next = {
          id,
          title,
          summary: trim(draft.summary),
          status: draft.status,
          articleIds,
          authorIds: clean(draft.authorIds),
          translatorIds: clean(draft.translatorIds),
          characterTagIds: clean(draft.characterTagIds),
          plotTagIds: clean(draft.plotTagIds),
          autoFillFields: [...new Set(draft.autoFillFields ?? existing?.autoFillFields ?? [])],
          ...(draft.coverImageId ? { coverImageId: draft.coverImageId } : {}),
          ...(draft.illustrationImageIds !== undefined
            ? { illustrationImageIds: clean(draft.illustrationImageIds) }
            : existing?.illustrationImageIds !== undefined
              ? { illustrationImageIds: existing.illustrationImageIds }
              : {}),
          ...(draft.sourceUrl?.trim() ? { sourceUrl: draft.sourceUrl.trim() } : {}),
          createdAt: existing?.createdAt ?? now(),
          updatedAt: now(),
        } satisfies Series;
        if (existing) {
          Object.assign(existing, next);
          // 清空封面 / 原出处要删键，Object.assign 不会删
          clearTextWhenEmpty(existing, 'coverImageId', draft.coverImageId);
          clearTextWhenEmpty(existing, 'sourceUrl', draft.sourceUrl);
        } else {
          db.series.push(next);
        }

        // 文章的 seriesId 必须与系列 articleIds 双向一致
        for (const article of db.articles) {
          if (article.id === id) continue;
          if (articleIds.includes(article.id)) {
            article.type = 'series-entry';
            article.seriesId = id;
            article.updatedAt = now();
            // 只有保存前不在目录里的文章才算新进入，老成员绝不被自动改
            if (!beforeIds.has(article.id)) fillFromSeries(article, next);
          } else if (article.seriesId === id) {
            article.type = 'short';
            delete article.seriesId;
            article.updatedAt = now();
          }
        }
      });
      return id;
    },

    async deleteSeries(id) {
      await library.applyEdit((db) => {
        db.series = db.series.filter((series) => series.id !== id);
        for (const article of db.articles) {
          if (article.seriesId === id) {
            article.type = 'short';
            delete article.seriesId;
            article.updatedAt = now();
          }
        }
        db.featured = db.featured.filter(
          (entry) => !(entry.targetType === 'series' && entry.targetId === id),
        );
      });
    },

    async applySeriesMetaSync(seriesId, items) {
      // 空清单直接返回：否则会白改一次 manifest.updatedAt、白加一次 revision、白刷一次界面
      if (items.length === 0) return 0;
      let changed = 0;
      await library.applyEdit((db) => {
        // 值一律从库里的系列现读，不信任调用方传进来的快照
        const series = db.series.find((item) => item.id === seriesId);
        if (!series) return;
        const touched = new Set<string>();
        for (const item of items) {
          if (!series.articleIds.includes(item.articleId)) continue;
          const article = db.articles.find((entry) => entry.id === item.articleId);
          if (!article) continue;
          // copyField 已经覆盖「系列该字段为空」「文章已是该值」两种跳过
          if (!copyField(article, series, item.field)) continue;
          changed += 1;
          touched.add(article.id);
        }
        // 同一次编辑共用一个时间戳，避免同一批文章时间参差
        const stamp = now();
        for (const article of db.articles) {
          if (touched.has(article.id)) article.updatedAt = stamp;
        }
      });
      return changed;
    },

    async saveAuthor(draft) {
      const canonicalName = trim(draft.canonicalName);
      if (!canonicalName) throw new Error('作者名不能为空');
      const aliases = clean(draft.aliases).filter(
        (alias) => normalizeName(alias) !== normalizeName(canonicalName),
      );

      let id = draft.id ?? '';
      if (!id) {
        // 别名已存在时复用原作者，不新建（/goal 9 明确要求）
        const key = normalizeName(canonicalName);
        const found = library
          .snapshot()
          ?.authors.find(
            (author) =>
              normalizeName(author.canonicalName) === key ||
              author.aliases.some((alias) => normalizeName(alias) === key),
          );
        id = found?.id ?? (await authorIdFor(canonicalName));
      }

      await library.applyEdit((db) => {
        const existing = db.authors.find((author) => author.id === id);
        const next: Author = {
          id,
          canonicalName,
          aliases,
          ...(draft.notes?.trim() ? { notes: draft.notes.trim() } : {}),
          ...(draft.sourceUrl?.trim() ? { sourceUrl: draft.sourceUrl.trim() } : {}),
          updatedAt: now(),
        };
        if (existing) {
          Object.assign(existing, next);
          // 清空备注 / 原出处要删键，Object.assign 不会删
          clearTextWhenEmpty(existing, 'notes', draft.notes);
          clearTextWhenEmpty(existing, 'sourceUrl', draft.sourceUrl);
        } else {
          db.authors.push(next);
        }
      });
      return id;
    },

    async deleteAuthor(id) {
      await library.applyEdit((db) => {
        db.authors = db.authors.filter((author) => author.id !== id);
        for (const article of db.articles) {
          article.authorIds = article.authorIds.filter((authorId) => authorId !== id);
          article.translatorIds = article.translatorIds.filter((authorId) => authorId !== id);
        }
        for (const series of db.series) {
          series.authorIds = series.authorIds.filter((authorId) => authorId !== id);
        }
      });
    },

    async mergeAuthors(sourceId, targetId) {
      let impact: AuthorMergeImpact = {
        articleCount: 0,
        seriesCount: 0,
        articleAuthorRefs: 0,
        articleTranslatorRefs: 0,
        seriesAuthorRefs: 0,
        seriesTranslatorRefs: 0,
      };
      await library.applyEdit((db) => {
        const outcome = mergeAuthorsInDb(db, sourceId, targetId, now());
        Object.assign(db, {
          authors: outcome.db.authors,
          articles: outcome.db.articles,
          series: outcome.db.series,
        });
        impact = outcome.impact;
      });
      return impact;
    },

    async saveTag(draft) {
      const name = trim(draft.name);
      if (!name) throw new Error('标签名不能为空');
      let id = draft.id ?? '';
      if (!id) {
        const key = normalizeName(name);
        const found = library
          .snapshot()
          ?.tags.find(
            (tag) =>
              tag.category === draft.category &&
              (normalizeName(tag.name) === key ||
                (tag.aliases ?? []).some((alias) => normalizeName(alias) === key)),
          );
        id = found?.id ?? (await tagIdFor(draft.category, name));
      }
      await library.applyEdit((db) => {
        const existing = db.tags.find((tag) => tag.id === id);
        // `undefined` = 保留原别名；`[]` = 清空；非空 = 覆盖
        const aliases = draft.aliases === undefined ? undefined : clean(draft.aliases);
        const next: Tag = {
          id,
          category: draft.category,
          name,
          ...(aliases && aliases.length > 0 ? { aliases } : {}),
          updatedAt: now(),
        };
        if (existing) {
          Object.assign(existing, next);
          // 清空别名要删键，Object.assign 不会删（同 mergeTags 的写法）
          if (aliases !== undefined) {
            if (aliases.length > 0) existing.aliases = aliases;
            else delete existing.aliases;
          }
        } else {
          db.tags.push(next);
        }
      });
      return id;
    },

    async deleteTag(id) {
      await library.applyEdit((db) => {
        db.tags = db.tags.filter((tag) => tag.id !== id);
        // 只有绑定确实被摘掉的文章/系列才刷新时间戳，避免无关实体在合并时撞出冲突
        const at = now();
        const unbound = (refs: string[]): string[] => {
          if (!refs.includes(id)) return refs;
          return refs.filter((tagId) => tagId !== id);
        };
        for (const article of db.articles) {
          const characterTagIds = unbound(article.characterTagIds);
          const plotTagIds = unbound(article.plotTagIds);
          if (characterTagIds === article.characterTagIds && plotTagIds === article.plotTagIds) {
            continue;
          }
          article.characterTagIds = characterTagIds;
          article.plotTagIds = plotTagIds;
          article.updatedAt = at;
        }
        for (const series of db.series) {
          const characterTagIds = unbound(series.characterTagIds);
          const plotTagIds = unbound(series.plotTagIds);
          if (characterTagIds === series.characterTagIds && plotTagIds === series.plotTagIds) {
            continue;
          }
          series.characterTagIds = characterTagIds;
          series.plotTagIds = plotTagIds;
          series.updatedAt = at;
        }
      });
    },

    async mergeTags(sourceIds, targetId) {
      const sources = [...new Set(sourceIds.map((id) => trim(id)).filter(Boolean))];
      if (sources.length === 0) throw new Error('请选择要合并的标签');
      if (sources.includes(targetId)) throw new Error('不能把标签合并到自身');

      await library.applyEdit((db) => {
        const target = db.tags.find((tag) => tag.id === targetId);
        if (!target) throw new Error(`标签 ${targetId} 不存在`);

        const sourceSet = new Set(sources);
        const sourceTags = db.tags.filter((tag) => sourceSet.has(tag.id));
        if (sourceTags.length !== sources.length) throw new Error('要合并的标签不存在');
        if (sourceTags.some((tag) => tag.category !== target.category)) {
          throw new Error('只能合并同一类别的标签');
        }

        // 系列/通用标签没有文章/系列挂接字段：若仍有引用，拒绝合并，避免静默丢数据
        if (target.category !== 'character' && target.category !== 'plot') {
          const referenced = (tagId: string): boolean =>
            db.articles.some(
              (article) =>
                article.characterTagIds.includes(tagId) || article.plotTagIds.includes(tagId),
            ) ||
            db.series.some(
              (series) =>
                series.characterTagIds.includes(tagId) || series.plotTagIds.includes(tagId),
            );
          if (sources.some((id) => referenced(id))) {
            throw new Error('该标签仍被文章或系列引用，不能合并到系列/通用标签');
          }
        }

        // 源标签的名称与别名并入目标别名（归一化去重、不覆盖目标主名）
        const targetKey = normalizeName(target.name);
        const aliasKeys = new Set((target.aliases ?? []).map((alias) => normalizeName(alias)));
        const aliases = [...(target.aliases ?? [])];
        for (const source of sourceTags) {
          for (const raw of [source.name, ...(source.aliases ?? [])]) {
            const value = trim(raw);
            const key = normalizeName(value);
            if (!value || key === targetKey || aliasKeys.has(key)) continue;
            aliasKeys.add(key);
            aliases.push(value);
          }
        }
        if (aliases.length > 0) target.aliases = aliases;
        else delete target.aliases;
        target.updatedAt = now();

        // 绑定真的被改写的实体才刷新时间戳（同一次操作共用一个时间戳）
        const at = now();
        for (const article of db.articles) {
          if (rewriteMergedTagRefs(article, sourceSet, target)) article.updatedAt = at;
        }
        for (const series of db.series) {
          if (rewriteMergedTagRefs(series, sourceSet, target)) series.updatedAt = at;
        }

        db.tags = db.tags.filter((tag) => !sourceSet.has(tag.id));
      });
    },

    async saveImage(draft) {
      const id = draft.id ?? newImageId();
      const ext = draft.ext.replace(/^\./, '').toLowerCase();
      if (!/^[a-z0-9]+$/.test(ext)) throw new Error('图片扩展名不合法');
      const loaded = current();
      const file = `images/${draft.kind}/${id}.${ext}`;
      const image: ImageAsset = {
        id,
        file,
        kind: draft.kind,
        ...(draft.caption?.trim() ? { caption: draft.caption.trim() } : {}),
        updatedAt: now(),
      };
      // 先写 BLOB 再写元数据：若随后校验失败，会留下一条未引用的图片记录，可在编辑器中删除。
      await writeImageBlob(platform, loaded.dir, image, draft.bytes);

      await library.applyEdit((db) => {
        const existing = db.images.find((item) => item.id === id);
        if (existing) Object.assign(existing, image);
        else db.images.push(image);
      });
      return id;
    },

    async updateImage(id, patch) {
      const existing = library.snapshot()?.images.find((image) => image.id === id);
      if (!existing) throw new Error(`图片 ${id} 不存在`);
      let file = existing.file;
      if (patch.kind && patch.kind !== existing.kind) {
        const ext = existing.file.split('.').pop() ?? 'bin';
        file = `images/${patch.kind}/${id}.${ext}`;
      }
      await library.applyEdit((db) => {
        const image = db.images.find((item) => item.id === id);
        if (!image) return;
        image.file = file;
        if (patch.kind) image.kind = patch.kind;
        if (patch.caption !== undefined) {
          if (patch.caption.trim()) image.caption = patch.caption.trim();
          else delete image.caption;
        }
        image.updatedAt = now();
      });
    },

    async deleteImage(id) {
      await library.applyEdit((db) => {
        db.images = db.images.filter((image) => image.id !== id);
        for (const article of db.articles) {
          if (article.coverImageId === id) delete article.coverImageId;
          article.illustrationImageIds = (article.illustrationImageIds ?? []).filter(
            (imageId) => imageId !== id,
          );
        }
        for (const series of db.series) {
          if (series.coverImageId === id) delete series.coverImageId;
          if (series.illustrationImageIds !== undefined) {
            series.illustrationImageIds = series.illustrationImageIds.filter(
              (imageId) => imageId !== id,
            );
          }
        }
      });
    },

    async deleteImages(ids) {
      const targetSet = new Set(ids.map(trim).filter(Boolean));
      if (targetSet.size === 0) return 0;
      let deletedCount = 0;
      await library.applyEdit((db) => {
        const before = db.images.length;
        db.images = db.images.filter((image) => !targetSet.has(image.id));
        deletedCount = before - db.images.length;
        if (deletedCount === 0) return;
        for (const article of db.articles) {
          if (article.coverImageId && targetSet.has(article.coverImageId)) {
            delete article.coverImageId;
          }
          if (article.illustrationImageIds !== undefined) {
            article.illustrationImageIds = article.illustrationImageIds.filter(
              (imageId) => !targetSet.has(imageId),
            );
          }
        }
        for (const series of db.series) {
          if (series.coverImageId && targetSet.has(series.coverImageId)) {
            delete series.coverImageId;
          }
          if (series.illustrationImageIds !== undefined) {
            series.illustrationImageIds = series.illustrationImageIds.filter(
              (imageId) => !targetSet.has(imageId),
            );
          }
        }
      });
      return deletedCount;
    },

    async scanOrphanImages() {
      const loaded = current();
      const snapshot = library.snapshot();
      if (!snapshot) throw new Error('尚未打开数据库，无法扫描');
      const [articleContents, imageByteSizes] = await Promise.all([
        loaded.contents.readMany(snapshot.articles.map((article) => article.id)),
        readImageByteSizes(platform, loaded.dir),
      ]);
      return findOrphanImages(snapshot, { articleContents, imageByteSizes });
    },

    async saveFeatured(targetType, targetId, recommendations) {
      await library.applyEdit((db) => {
        const entry = db.featured.find(
          (item) => item.targetType === targetType && item.targetId === targetId,
        );
        if (entry) {
          entry.recommendations = recommendations;
          entry.updatedAt = now();
        } else {
          db.featured.push({ targetType, targetId, recommendations, updatedAt: now() });
        }
      });
    },

    async deleteFeatured(targetType, targetId) {
      await library.applyEdit((db) => {
        db.featured = db.featured.filter(
          (entry) => !(entry.targetType === targetType && entry.targetId === targetId),
        );
      });
    },

    async saveCredits(entries) {
      await library.applyEdit((db) => {
        db.credits = entries;
      });
    },
  };
}

export type { TagCategory };
