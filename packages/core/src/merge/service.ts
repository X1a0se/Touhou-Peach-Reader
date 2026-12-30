/**
 * 合并服务：把"另一个 .tpr"解到临时目录、算出预览，确认后写进当前 workspace。
 *
 * 纯计算在 `merge.ts`；这里只做 IO 编排。预览阶段**绝不改动**当前库，
 * 用户点"取消"只需要删临时目录（design §10.6）。
 *
 * 提交是一次 `library.withTransaction`：实体差异、正文 UPSERT 与图片 BLOB 同属一个
 * SQLite 事务，中途失败整笔回滚，正文缓存与字数缓存不会留下半成品。
 */
import type { Platform, SqlBulkStatement } from '@tpr/platform';
import { migrateDatabase } from '@tpr/schema';
import type { Library } from '../db/library.js';
import { normalizeDatabase } from '../db/normalize.js';
import { readDatabaseDir } from '../db/read.js';
import { type DBSnapshot, toSnapshot } from '../db/snapshot.js';
import { mimeOf } from '../db/sql/codec.js';
import { readImageBlob, readImageByteSizes } from '../db/sql/store.js';
import { ioFor } from '../db/workspace.js';
import { type ProgressOptions, type ProgressPhase, ProgressRun } from '../progress.js';
import {
  applyConflicts,
  type Decision,
  type MergeReport,
  type MergeSide,
  mergeDatabases,
  type SkipIncomingSelection,
} from './merge.js';

export interface MergePreview {
  /** 临时目录名，用于取消时清理。 */
  id: string;
  dir: string;
  snapshot: DBSnapshot;
  /** 对方包里可读到的正文（含归一化出来的内联正文）。 */
  contents: Map<string, string>;
  /** 仅包含存在冲突的本地文章正文，供冲突 Diff 面板即时对比。 */
  baseContents?: Map<string, string>;
  /** 本地书库各图片的字节数（供图片冲突卡片展示本地体积）。 */
  baseImageSizes?: Map<string, number>;
  imageFiles: Map<string, { file: string }>;
  /** 预览时的库身份与版本：提交前核对，库变了就拒绝这次预览。 */
  target: { databaseId: string; workspaceDir: string; revision: number };
  /** 合并草稿：`applyConflicts` 的输入，预览与提交共用同一份。 */
  draft: MergeResult['draft'];
  /** 默认（未裁决）合并结果。 */
  result: MergeResult;
}

type MergeResult = Awaited<ReturnType<typeof mergeDatabases>>;

export interface MergeOutcome {
  report: MergeReport;
  /** 实际按「采用对方」落地的冲突数。 */
  appliedConflicts: number;
  /** 临时目录没删掉时的提示（合并本身已成功）。 */
  cleanupWarning?: string | undefined;
}

/** 合并预览阶段：解压与读包占大头，图片/正文哈希在内容多时也不便宜。 */
export const MERGE_PREPARE_PHASES: readonly ProgressPhase[] = [
  { key: 'extract', label: '正在解压待合并的包', weight: 0.45 },
  { key: 'read', label: '正在读取与校验数据', weight: 0.2 },
  { key: 'hash', label: '正在校验图片与正文', weight: 0.2 },
  { key: 'compare', label: '正在比对冲突', weight: 0.15 },
];

/** 合并应用阶段：正文写入、图片写入、整体落盘。 */
export const MERGE_APPLY_PHASES: readonly ProgressPhase[] = [
  { key: 'content', label: '正在写入正文', weight: 0.35 },
  { key: 'images', label: '正在写入图片', weight: 0.25 },
  { key: 'save', label: '正在保存数据库', weight: 0.4 },
];

export interface MergeApplyOptions extends ProgressOptions {
  /** 合并前由维护者勾选跳过的疑似重复新增项（不写入目标库）。 */
  skipIncoming?: SkipIncomingSelection;
}

export interface MergeService {
  prepare(zipPath: string, opts?: ProgressOptions): Promise<MergePreview>;
  /** decisions: conflictId → 裁决；未列出的冲突一律保留本地。 */
  apply(
    preview: MergePreview,
    decisions: Record<string, Decision>,
    opts?: MergeApplyOptions,
  ): Promise<MergeOutcome>;
  discard(preview: MergePreview): Promise<void>;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** 仅用于哈希比对的换行符归一化（落盘仍保留原始正文）。 */
function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/gu, '\n');
}

/** 与 store.ts 的 INSERT_IMAGE_BLOB 同构：字节与元数据一次写入，保证不会出现 data 为 NULL 的新图行。 */
const INSERT_IMAGE_BLOB =
  'INSERT INTO images(position,id,file,kind,caption,mime,byte_size,updated_at,data) ' +
  'VALUES ((SELECT COALESCE(MAX(position), -1) + 1 FROM images),?,?,?,?,?,?,?,?) ' +
  'ON CONFLICT(id) DO UPDATE SET file=excluded.file, kind=excluded.kind, caption=excluded.caption, ' +
  'mime=excluded.mime, byte_size=excluded.byte_size, updated_at=excluded.updated_at, data=excluded.data';

const CONTENT_UPSERT =
  'INSERT INTO article_contents(article_id, markdown) VALUES (?, ?) ' +
  'ON CONFLICT(article_id) DO UPDATE SET markdown = excluded.markdown';

export function createMergeService(platform: Platform, library: Library): MergeService {
  const io = ioFor(platform);

  async function readIfExists(path: string): Promise<Uint8Array | null> {
    try {
      return await platform.fs.readBytes(path);
    } catch {
      return null;
    }
  }

  /** 删除临时目录；失败只记录，不拖累已经成功的合并。 */
  async function discardQuietly(preview: MergePreview): Promise<string | undefined> {
    try {
      if (await platform.fs.exists(preview.dir)) {
        await platform.fs.remove(preview.dir, { recursive: true });
      }
      return undefined;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return `合并已完成，但临时目录没能清理：${reason}`;
    }
  }

  return {
    async prepare(zipPath: string, opts: ProgressOptions = {}): Promise<MergePreview> {
      const run = new ProgressRun('merge', MERGE_PREPARE_PHASES, opts.onProgress, 'extract');
      const current = library.current();
      const baseSnapshot = library.snapshot();
      if (!current || !baseSnapshot) throw new Error('尚未打开数据库，无法合并');

      const target = {
        databaseId: current.databaseId,
        workspaceDir: current.dir,
        revision: library.revision,
      };

      const id = `merge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const dir = platform.paths.join(platform.paths.dataDir, 'imports', id);
      await platform.fs.mkdir(dir);
      await platform.zip.extractAll(zipPath, dir, {
        onProgress: (done, total) => run.progress(done, total),
      });

      run.begin('read');
      // 与直接导入共用同一条读包路径：逐条收集告警、复用 schema 迁移检查（较新的包直接报错）
      const warnings: string[] = [];
      const raw = await readDatabaseDir(io, dir, {
        onProgress: (done, total) => run.progress(done, total),
        onWarning: (message) => warnings.push(message),
      });
      const { db: migrated } = migrateDatabase(raw, raw.manifest.schemaVersion);
      const { db, markdown } = normalizeDatabase(migrated);

      // 图片元数据存在但包内文件缺失/不可读时，不能让它进入合并结果：
      // 否则提交只写元数据，SQLite 里会多出 data 为 NULL 的图片行。
      run.begin('hash');
      const keptImages: typeof db.images = [];
      const incomingHashes = new Map<string, string>();
      for (const [index, image] of db.images.entries()) {
        const bytes = await readIfExists(io.join(dir, image.file));
        if (!bytes) {
          warnings.push(`图片文件「${image.file}」在包内不存在，已跳过该图片`);
          run.progress(index + 1, db.images.length);
          continue;
        }
        keptImages.push(image);
        incomingHashes.set(image.id, await sha256Hex(bytes));
        run.progress(index + 1, db.images.length);
      }

      // 正文：先取归一化出来的内联正文，再读外置文件；
      // 缺 .md 文件容错：纯新增坏条目从待合并包剔除并记告警；本地已有条目记告警并在合并时保留本地正文。
      const baseArticleIds = new Set(baseSnapshot.articles.map((item) => item.id));
      const contents = new Map<string, string>(markdown);
      const incomingContents = new Map<string, string>();
      const incomingContentHashes = new Map<string, string | null>();
      const incomingBlankArticleIds = new Set<string>();
      const missingNewArticleIds = new Set<string>();

      for (const article of db.articles) {
        let text = markdown.get(article.id);
        if (text === undefined) {
          const file =
            typeof article.content === 'object' && article.content !== null
              ? article.content.file
              : '';
          if (file) {
            try {
              text = await platform.fs.readText(io.join(dir, file));
              contents.set(article.id, text);
            } catch {
              text = undefined;
            }
          }
        }
        if (text === undefined) {
          if (!baseArticleIds.has(article.id)) {
            missingNewArticleIds.add(article.id);
            warnings.push(
              `文章「${article.title}」（${article.id}）的正文文件在包内不存在，已跳过该文章`,
            );
          } else {
            warnings.push(
              `导入包中文章「${article.title}」（${article.id}）缺少正文文件，合并时将保留本地正文`,
            );
            incomingContentHashes.set(article.id, null);
          }
          continue;
        }
        incomingContents.set(article.id, text);
        if (text.trim() === '') incomingBlankArticleIds.add(article.id);
        const normalized = normalizeLineEndings(text);
        incomingContentHashes.set(
          article.id,
          await sha256Hex(new TextEncoder().encode(normalized)),
        );
      }

      const cleanedDb =
        missingNewArticleIds.size === 0
          ? { ...db, images: keptImages }
          : {
              ...db,
              images: keptImages,
              articles: db.articles.filter((article) => !missingNewArticleIds.has(article.id)),
              series: db.series.map((series) =>
                series.articleIds.some((articleId) => missingNewArticleIds.has(articleId))
                  ? {
                      ...series,
                      articleIds: series.articleIds.filter(
                        (articleId) => !missingNewArticleIds.has(articleId),
                      ),
                    }
                  : series,
              ),
              featured: db.featured.filter(
                (entry) =>
                  !(entry.targetType === 'article' && missingNewArticleIds.has(entry.targetId)),
              ),
            };
      const snapshot = toSnapshot(cleanedDb);
      const imageFiles = new Map(keptImages.map((image) => [image.id, { file: image.file }]));

      // 本地正文与图片哈希：图片走 SQL 读回字节，正文走 content store（含缓存），计算哈希前统一换行符
      const baseHashes = new Map<string, string | null>();
      for (const image of baseSnapshot.images) {
        const bytes = await readImageBlob(platform, current.dir, image.id);
        baseHashes.set(image.id, bytes ? await sha256Hex(bytes) : null);
      }
      const baseImageSizes = await readImageByteSizes(platform, current.dir);

      const baseContentHashes = new Map<string, string | null>();
      const baseBlankArticleIds = new Set<string>();
      for (const article of baseSnapshot.articles) {
        try {
          const text = await current.contents.read(article.id);
          if (text.trim() === '') baseBlankArticleIds.add(article.id);
          const normalized = normalizeLineEndings(text);
          baseContentHashes.set(article.id, await sha256Hex(new TextEncoder().encode(normalized)));
        } catch {
          baseContentHashes.set(article.id, null);
        }
      }
      const baseSide: MergeSide = {
        snapshot: baseSnapshot,
        hashImage: (imageId) => Promise.resolve(baseHashes.get(imageId) ?? null),
        hashArticleContent: (articleId) =>
          Promise.resolve(baseContentHashes.get(articleId) ?? null),
        blankArticleIds: baseBlankArticleIds,
        warnings: [],
      };
      const incomingSide: MergeSide = {
        snapshot,
        hashImage: (imageId) => Promise.resolve(incomingHashes.get(imageId) ?? null),
        hashArticleContent: (articleId) =>
          Promise.resolve(incomingContentHashes.get(articleId) ?? null),
        content: incomingContents,
        blankArticleIds: incomingBlankArticleIds,
        warnings,
      };

      run.begin('compare');
      const result = await mergeDatabases(baseSide, incomingSide);

      // 为存在冲突的文章缓存本地正文，供界面「查看差异对比」面板同步渲染 Diff
      const baseContents = new Map<string, string>();
      for (const conflict of result.report.conflicts) {
        if (conflict.collection !== 'articles') continue;
        try {
          baseContents.set(conflict.id, await current.contents.read(conflict.id));
        } catch {
          // 读不到本地正文时省略，Diff 面板按空文本兜底
        }
      }

      run.finish();
      return {
        id,
        dir,
        snapshot,
        contents,
        baseContents,
        baseImageSizes,
        imageFiles,
        target,
        draft: result.draft,
        result,
      };
    },

    async apply(
      preview: MergePreview,
      decisions: Record<string, Decision>,
      opts: MergeApplyOptions = {},
    ): Promise<MergeOutcome> {
      const run = new ProgressRun('merge', MERGE_APPLY_PHASES, opts.onProgress, 'content');
      // 库可能还没被任何界面载入过（例如脚本里直接 importBytes 后合并），先确保内存态就位
      if (!library.current()) await library.restore();
      const current = library.current();
      if (!current) throw new Error('尚未打开数据库，无法合并');
      if (
        current.databaseId !== preview.target.databaseId ||
        library.revision !== preview.target.revision
      ) {
        throw new Error('合并预览已过期：当前库已变化（或已切换数据库），请重新选择文件后再合并');
      }

      const applied = applyConflicts(
        preview.draft,
        decisions,
        opts.skipIncoming ? { skipIncoming: opts.skipIncoming } : undefined,
      );
      const merged = applied.merged;

      // 1. 正文：新增/更新/裁决为采用对方的文章。
      // 本地已有该文章而对方包缺正文时，保留本地正文不覆盖；仅纯新增文章缺正文才报错。
      const contentIds = [...applied.sources.articleContent];
      const contents = new Map<string, string>();
      const missing: string[] = [];
      for (const [index, articleId] of contentIds.entries()) {
        const text = preview.contents.get(articleId);
        if (text === undefined) {
          if (!preview.draft.baseSnapshot.maps.articles.has(articleId)) {
            const article = merged.maps.articles.get(articleId);
            missing.push(article ? `「${article.title}」（${articleId}）` : articleId);
          }
        } else {
          contents.set(articleId, text);
        }
        run.progress(index + 1, contentIds.length);
      }
      if (missing.length > 0) {
        throw new Error(
          `对方数据库里读不到这些文章的正文，无法采用对方版本：${missing.join('、')}`,
        );
      }

      // 2. 图片：新增/更新/裁决为采用对方的，直接以文件为来源写进 BLOB
      run.begin('images');
      const imageIds = [...applied.sources.imageBytes];
      const missingImages: string[] = [];
      for (const [index, imageId] of imageIds.entries()) {
        if (!preview.imageFiles.has(imageId)) missingImages.push(imageId);
        run.progress(index + 1, imageIds.length);
      }
      if (missingImages.length > 0) {
        throw new Error(
          `对方数据库里缺少这些图片的文件，无法采用对方版本：${missingImages.join('、')}`,
        );
      }

      // 3. 一次事务：实体差异 + 正文 UPSERT + 图片 BLOB（用 stat 读字节数，避免整图读进 JS 内存）
      run.begin('save');
      const statements: SqlBulkStatement[] = [];
      for (const [articleId, text] of contents) {
        statements.push({ sql: CONTENT_UPSERT, params: [articleId, text] });
      }
      for (const imageId of imageIds) {
        const source = preview.imageFiles.get(imageId);
        if (!source) continue;
        const file = io.join(preview.dir, source.file);
        let byteSize: number;
        try {
          const st = await platform.fs.stat(file);
          byteSize = st.size;
        } catch {
          continue;
        }
        const image = merged.maps.images.get(imageId);
        statements.push({
          sql: INSERT_IMAGE_BLOB,
          params: [
            imageId,
            source.file,
            image?.kind ?? 'other',
            image?.caption ?? null,
            mimeOf(source.file),
            byteSize,
            image?.updatedAt ?? null,
          ],
          source: { file, kind: 'blob' },
        });
      }

      await library.withTransaction(async (tx) => {
        if (tx.databaseId !== preview.target.databaseId) {
          throw new Error('合并预览已过期：当前库已变化（或已切换数据库），请重新选择文件后再合并');
        }
        const next = structuredClone(tx.previous);
        next.authors = merged.authors as typeof next.authors;
        next.tags = merged.tags as typeof next.tags;
        next.images = merged.images as typeof next.images;
        // snapshot 里的文章不含 content，落盘前补回 `{ file }`
        next.articles = merged.articles.map((article) => {
          const existing = tx.previous.articles.find((item) => item.id === article.id);
          const fallback = { file: `articles/${article.id}.md` };
          return {
            ...article,
            content:
              existing && typeof existing.content === 'object' && existing.content !== null
                ? existing.content
                : fallback,
          };
        }) as typeof next.articles;
        next.series = merged.series as typeof next.series;
        next.featured = merged.featured as typeof next.featured;
        next.credits = merged.credits as typeof next.credits;
        return { next, statements, result: undefined };
      });

      // 4. 缓存失效：事务已经把正文写进 SQLite，LRU 里的旧正文必须丢掉
      library.invalidateCaches();

      const cleanupWarning = await discardQuietly(preview);
      run.finish();
      return { report: applied.report, appliedConflicts: applied.appliedConflicts, cleanupWarning };
    },

    async discard(preview: MergePreview): Promise<void> {
      const warning = await discardQuietly(preview);
      if (warning) throw new Error(warning);
    },
  };
}
