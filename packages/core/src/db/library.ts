import type { Platform, SqlBulkStatement } from '@tpr/platform';
import { type RawDatabase, validateDatabase } from '@tpr/schema';
import type { ProgressOptions } from '../progress.js';
import { countWords } from '../text/word-count.js';
import { type ContentStore, createContentStore } from './content-store.js';
import {
  type ExportResult,
  type ExportSelection,
  type ExportSummary,
  exportDatabase,
  exportDatabaseToPath,
} from './export.js';
import type { ImportOutcome } from './import.js';
import { importDatabaseFromBytes, importDatabaseFromPath } from './import.js';
import {
  EMPTY_LOCAL_EDIT_STATE,
  hasUnexportedLocalEdits,
  type LocalEditState,
  readLocalEditState,
  recordFullExport,
  recordFullImport,
  recordLocalEdit,
  writeLocalEditState,
} from './local-edit-state.js';
import { ensureLocalDatabase } from './migrate.js';
import { computeCounts } from './normalize.js';
import { type DBSnapshot, toSnapshot } from './snapshot.js';
import {
  databaseDiffStatements,
  databasePathOf,
  readSqliteFromFile,
  saveDatabase,
} from './sql/store.js';
import { cleanupStaleArtifacts, migrateUserData, readActive, workspacePath } from './workspace.js';

/** 语句按操作的表分组：主表 DELETE 一定要排在针对该表的附加写（UPSERT/回执）之前。 */
const DELETED_TABLE = /^DELETE\s+FROM\s+([A-Za-z_][A-Za-z0-9_]*)/i;

/** 保持相对顺序地把附加语句提前到「删除这些主表行」之前，避免撞唯一键。 */
function orderStatements(statements: readonly SqlBulkStatement[]): SqlBulkStatement[] {
  const deleted = new Set<string>();
  for (const statement of statements) {
    const match = DELETED_TABLE.exec(statement.sql.trim());
    if (match?.[1]) deleted.add(match[1].toLowerCase());
  }
  if (deleted.size === 0) return [...statements];
  const early: SqlBulkStatement[] = [];
  const rest: SqlBulkStatement[] = [];
  for (const statement of statements) {
    const match = DELETED_TABLE.exec(statement.sql.trim());
    if (!match?.[1] || !deleted.has(match[1].toLowerCase())) {
      // 普通语句：如果它写的是稍后会被整行删掉的主表，就必须排在 DELETE 之后
      const target = /^\s*(?:INSERT\s+INTO|UPDATE|REPLACE\s+INTO)\s+([A-Za-z_][A-Za-z0-9_]*)/i.exec(
        statement.sql,
      );
      if (target?.[1] && deleted.has(target[1].toLowerCase())) {
        rest.push(statement);
        continue;
      }
    }
    if (match?.[1]) rest.push(statement);
    else early.push(statement);
  }
  return [...early, ...rest];
}

export interface LoadedDatabase {
  readonly databaseId: string;
  readonly dir: string;
  readonly db: RawDatabase;
  readonly contents: ContentStore;
}

/** 事务上下文：一次 withTransaction 调用的只读现场信息。 */
export interface LibraryTransaction {
  readonly platform: Platform;
  readonly databaseId: string;
  readonly dir: string;
  readonly dbPath: string;
  /** 事务开始时的库内容；只读，要改请基于它构造 next。 */
  readonly previous: RawDatabase;
}

/** 事务产出：写回的库内容 + 差异语句之外的附加语句。 */
export interface TransactionWrite<T> {
  /** 事务成功后替换内存态的库内容；manifest.counts / updatedAt 由库自己补。 */
  next: RawDatabase;
  /** 差异语句之后执行的语句：正文行、图片 BLOB、回执等。 */
  statements?: readonly SqlBulkStatement[];
  result: T;
}

export interface ImportLibraryOptions extends ProgressOptions {
  /** 已校验的 .tpr 文件 SHA-256（记录在本地编辑状态里，供后续精确判断是否需要更新） */
  readonly sha256?: string | null;
  /** 若用户确认跨 databaseId 迁移个人数据，传入旧 databaseId */
  readonly migrateUserDataFrom?: string | null;
}

export interface Library {
  /** 当前内存中的库；未加载时为 null。 */
  current(): LoadedDatabase | null;
  snapshot(): DBSnapshot | null;
  /** 从 `active.json` 指向的 workspace 目录重新载入（启动时调用）。 */
  restore(): Promise<DBSnapshot | null>;
  importBytes(bytes: Uint8Array, opts?: ImportLibraryOptions): Promise<ImportOutcome>;
  importZip(zipPath: string, opts?: ImportLibraryOptions): Promise<ImportOutcome>;
  export(selection: ExportSelection, opts?: ProgressOptions): Promise<ExportResult>;
  /** 桌面端：直接写到用户选定的路径，ZIP 字节不回传 JS。 */
  exportToPath(
    selection: ExportSelection,
    targetPath: string,
    opts?: ProgressOptions,
  ): Promise<ExportSummary>;
  readContent(articleId: string): Promise<string>;
  /** 批量字数；正文缺失按 0 处理，结果按数据库内容缓存。 */
  wordCounts(articleIds: readonly string[]): Promise<Map<string, number>>;
  wordCount(articleId: string): Promise<number>;
  saveContent(articleId: string, markdown: string): Promise<void>;
  /** 每次从磁盘载入或写完正文都 +1；搜索索引靠它判断是否需要重建。 */
  readonly revision: number;
  /**
   * 编辑器专用：在结构化克隆出来的草稿上改，校验通过才替换内存态并整体落盘。
   * 所有写入串行执行，避免快速连点造成 SQLite 事务交错（design §9.5）。
   */
  applyEdit(build: (draft: RawDatabase) => void): Promise<void>;
  /**
   * 一条队列里的一次性写入：差异语句、正文行、图片 BLOB 与回执同属一个 SQLite 事务。
   * run 抛错、校验失败或事务回滚时，内存态与磁盘都不会留下半成品。
   */
  withTransaction<T>(run: (tx: LibraryTransaction) => Promise<TransactionWrite<T>>): Promise<T>;
  /**
   * 丢掉正文与字数的内存缓存。事务里直接改过 `article_contents`（如合并）之后必须调用，
   * 否则 LRU 里的旧正文会盖住刚写入的新正文。
   */
  invalidateCaches(): void;
  /**
   * 只改显示用的 `manifest.name`（数据库包名），与 applyEdit 共用校验与落盘路径。
   * 不改变 databaseId、目录结构或任何实体数据。
   */
  rename(name: string): Promise<void>;
  /** 当前本地书库的编辑/导出/导入时间戳元数据（持久化在本机 user 目录）。 */
  localEditState(): LocalEditState;
  /** 是否存在尚未全库导出的本地编辑改动。 */
  hasUnexportedLocalEdits(): boolean;
  /** 订阅本地编辑状态变更（编辑、全库导出、整库导入、恢复书库时触发）。 */
  subscribeLocalEditState(listener: () => void): () => void;
}

export interface LibraryOptions {
  /** 可注入时钟（测试用），默认 `() => new Date().toISOString()`。 */
  readonly now?: () => string;
}

/**
 * 库服务：把 disk 上的 workspace 目录当作唯一真相（design §9.1）。
 * 导入完成后一律重新从磁盘读，这样"导入 → 重启 → 数据还在"天然被覆盖。
 */
export function createLibrary(platform: Platform, options?: LibraryOptions): Library {
  const now = options?.now ?? (() => new Date().toISOString());
  let loaded: LoadedDatabase | null = null;
  let revision = 0;
  let cachedSnapshot: { loaded: LoadedDatabase; revision: number; value: DBSnapshot } | null = null;
  let writeQueue: Promise<void> = Promise.resolve();
  let editState: LocalEditState = EMPTY_LOCAL_EDIT_STATE;
  const editStateListeners = new Set<() => void>();

  function notifyEditState(): void {
    for (const listener of editStateListeners) listener();
  }

  async function updateEditState(databaseId: string, next: LocalEditState): Promise<void> {
    editState = next;
    await writeLocalEditState(platform, databaseId, next);
    notifyEditState();
  }

  const wordCountCache = new Map<string, number>();
  let wordCountGeneration = 0;
  const pendingWordCounts = new Map<
    string,
    { resolve: (count: number) => void; reject: (error: unknown) => void }[]
  >();
  let wordFlushScheduled = false;

  /** 同一微任务里的字数请求合并成一次 IN 查询，避免系列页每行各查一次。 */
  function flushWordCounts(): void {
    wordFlushScheduled = false;
    if (pendingWordCounts.size === 0) return;
    const batch = [...pendingWordCounts.keys()];
    const waiters = new Map(pendingWordCounts);
    pendingWordCounts.clear();
    const current = loaded;
    const generation = wordCountGeneration;
    if (!current) {
      for (const list of waiters.values()) {
        for (const waiter of list) waiter.reject(new Error('尚未打开数据库'));
      }
      return;
    }
    void current.contents.readMany(batch).then(
      (texts) => {
        const counts = new Map<string, number>();
        for (const id of batch) counts.set(id, countWords(texts.get(id) ?? ''));
        if (loaded === current && generation === wordCountGeneration) {
          for (const [id, count] of counts) wordCountCache.set(id, count);
        }
        for (const [id, list] of waiters) {
          for (const waiter of list) waiter.resolve(counts.get(id) ?? 0);
        }
      },
      (error) => {
        for (const list of waiters.values()) {
          for (const waiter of list) waiter.reject(error);
        }
      },
    );
  }

  function requestWordCount(articleId: string): Promise<number> {
    const cached = wordCountCache.get(articleId);
    if (cached !== undefined) return Promise.resolve(cached);
    return new Promise((resolve, reject) => {
      const list = pendingWordCounts.get(articleId) ?? [];
      list.push({ resolve, reject });
      pendingWordCounts.set(articleId, list);
      if (!wordFlushScheduled) {
        wordFlushScheduled = true;
        queueMicrotask(flushWordCounts);
      }
    });
  }

  function invalidateWordCount(articleId?: string): void {
    if (articleId === undefined) wordCountCache.clear();
    else wordCountCache.delete(articleId);
    wordCountGeneration += 1;
  }

  /**
   * 打开一个 workspace。导入刚写完时读回校验已经拿到整库内容，
   * 传进来就能省掉紧接着的第二次全库读取（几十 MB 时是几十毫秒）。
   */
  async function loadFrom(
    dir: string,
    databaseId: string,
    preloaded?: RawDatabase,
  ): Promise<LoadedDatabase> {
    await ensureLocalDatabase(platform, dir);
    const dbPath = databasePathOf(platform, dir);
    const db = preloaded ?? (await readSqliteFromFile(platform, dbPath));
    loaded = {
      databaseId,
      dir,
      db,
      contents: createContentStore(platform, dbPath),
    };
    editState = await readLocalEditState(platform, databaseId);
    invalidateWordCount();
    revision += 1;
    notifyEditState();
    return loaded;
  }

  /** 在草稿上改、校验，再用差异事务写回 SQLite；所有写操作共用同一条队列。 */
  async function persist(build: (draft: RawDatabase) => void): Promise<void> {
    const current = loaded;
    if (!current) throw new Error('尚未打开数据库，无法编辑');
    const draft = structuredClone(current.db);
    build(draft);
    draft.manifest.updatedAt = new Date().toISOString();
    // computeCounts 返回新对象（不改入参），必须回写，否则首页计数永远停在导入时的值
    draft.manifest.counts = computeCounts(draft);
    // SQLite 路径下没有独立文件可校验；正文行由 content store 保证，图片字节由编辑器/合并写入。
    delete draft.filePaths;
    const report = validateDatabase(draft);
    const error = report.errors[0];
    if (error) throw new Error(`${error.code}: ${error.message}`);

    // 正文独立存表：仅对本次新增的文章补空行，避免每次元数据编辑都对全库文章串行执行 N 次 SQL 查询。
    const existingArticleIds = new Set(current.db.articles.map((article) => article.id));
    for (const article of draft.articles) {
      if (existingArticleIds.has(article.id)) continue;
      if (!(await current.contents.has(article.id))) await current.contents.write(article.id, '');
    }
    await saveDatabase(platform, current.dir, current.db, draft);

    adopt(current, draft);
    await updateEditState(current.databaseId, recordLocalEdit(editState, now()));
  }

  /** 落盘成功后把内存态换成新库（persist 与 withTransaction 共用）。 */
  function adopt(current: LoadedDatabase, next: RawDatabase): void {
    const nextIds = new Set(next.articles.map((article) => article.id));
    for (const article of current.db.articles) {
      if (!nextIds.has(article.id)) {
        current.contents.invalidate(article.id);
        invalidateWordCount(article.id);
      }
    }
    current.db.manifest.counts = next.manifest.counts;
    // 改名也必须回写，否则 snapshot 与首页仍显示旧名
    current.db.manifest.name = next.manifest.name;
    Object.assign(current.db, {
      authors: next.authors,
      tags: next.tags,
      images: next.images,
      articles: next.articles,
      series: next.series,
      featured: next.featured,
      credits: next.credits,
    });
    current.db.manifest.updatedAt = next.manifest.updatedAt;
    current.db.filePaths = new Set([
      ...next.articles
        .map((article) =>
          typeof article.content === 'object' && article.content !== null
            ? article.content.file
            : '',
        )
        .filter((file) => file.length > 0),
      ...next.images.map((image) => image.file),
    ]);
    revision += 1;
  }

  /** 事务式写入：补齐计数、校验，再把差异 + 附加语句放进一个事务。 */
  async function runTransaction<T>(
    run: (tx: LibraryTransaction) => Promise<TransactionWrite<T>>,
  ): Promise<T> {
    const current = loaded;
    if (!current) throw new Error('尚未打开数据库，无法编辑');
    const dbPath = databasePathOf(platform, current.dir);
    const write = await run({
      platform,
      databaseId: current.databaseId,
      dir: current.dir,
      dbPath,
      previous: current.db,
    });
    const next = write.next;
    next.manifest.updatedAt = new Date().toISOString();
    next.manifest.counts = computeCounts(next);
    delete next.filePaths;
    const report = validateDatabase(next);
    const error = report.errors[0];
    if (error) throw new Error(`${error.code}: ${error.message}`);
    // 同一数据库里必然先删子表（article_authors/tag_aliases/图片 BLOB 等）再删主表，
    // 任何调用方的附加语句都必须排在主表 DELETE 之后，否则会撞唯一键、把整个事务回滚。
    const ordered = orderStatements([
      ...(write.statements ?? []),
      ...databaseDiffStatements(current.db, next),
    ]);

    const statements: SqlBulkStatement[] = [...ordered];
    // bulkWrite 是单个事务（见 ISql 文档）：正文行、图片 BLOB 与回执要么全成、要么全无。
    await platform.sql.bulkWrite(dbPath, statements);
    adopt(current, next);
    await updateEditState(current.databaseId, recordLocalEdit(editState, now()));
    return write.result;
  }

  /** 所有写操作串行入队，避免快速连点造成 SQLite 事务交错（design §9.5）。 */
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = writeQueue.then(task, task);
    // 队列本身只关心「上一个写完了」；前一个失败不能堵住后面的写。
    writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function enqueueEdit(build: (draft: RawDatabase) => void): Promise<void> {
    return enqueue(() => persist(build));
  }

  return {
    current: () => loaded,

    snapshot: () => {
      if (!loaded) {
        cachedSnapshot = null;
        return null;
      }
      if (
        cachedSnapshot !== null &&
        cachedSnapshot.loaded === loaded &&
        cachedSnapshot.revision === revision
      ) {
        return cachedSnapshot.value;
      }
      const value = toSnapshot(loaded.db);
      cachedSnapshot = { loaded, revision, value };
      return value;
    },

    async restore(): Promise<DBSnapshot | null> {
      void cleanupStaleArtifacts(platform).catch(() => undefined);
      const active = await readActive(platform);
      if (!active) return null;
      const dir = workspacePath(platform, active.databaseId);
      if (!(await platform.fs.exists(dir))) return null;
      const db = await loadFrom(dir, active.databaseId);
      return toSnapshot(db.db);
    },

    async importBytes(bytes: Uint8Array, opts?: ImportLibraryOptions): Promise<ImportOutcome> {
      const outcome = await importDatabaseFromBytes(platform, bytes, opts);
      const databaseId = outcome.snapshot.manifest.databaseId;
      if (opts?.migrateUserDataFrom && opts.migrateUserDataFrom !== databaseId) {
        await migrateUserData(platform, opts.migrateUserDataFrom, databaseId);
      }
      await loadFrom(workspacePath(platform, databaseId), databaseId, outcome.db);
      await updateEditState(databaseId, recordFullImport(editState, now(), opts?.sha256));
      return outcome;
    },

    async importZip(zipPath: string, opts?: ImportLibraryOptions): Promise<ImportOutcome> {
      const outcome = await importDatabaseFromPath(platform, zipPath, opts);
      const databaseId = outcome.snapshot.manifest.databaseId;
      if (opts?.migrateUserDataFrom && opts.migrateUserDataFrom !== databaseId) {
        await migrateUserData(platform, opts.migrateUserDataFrom, databaseId);
      }
      await loadFrom(workspacePath(platform, databaseId), databaseId, outcome.db);
      await updateEditState(databaseId, recordFullImport(editState, now(), opts?.sha256));
      return outcome;
    },

    async export(selection: ExportSelection, opts?: ProgressOptions): Promise<ExportResult> {
      if (!loaded) throw new Error('尚未打开数据库，无法导出');
      const result = await exportDatabase(
        platform,
        { dir: loaded.dir, db: loaded.db, contents: loaded.contents },
        selection,
        opts,
      );
      if ('all' in selection && selection.all) {
        await updateEditState(loaded.databaseId, recordFullExport(editState, now()));
      }
      return result;
    },

    async exportToPath(
      selection: ExportSelection,
      targetPath: string,
      opts?: ProgressOptions,
    ): Promise<ExportSummary> {
      if (!loaded) throw new Error('尚未打开数据库，无法导出');
      const summary = await exportDatabaseToPath(
        platform,
        { dir: loaded.dir, db: loaded.db, contents: loaded.contents },
        selection,
        targetPath,
        opts,
      );
      if ('all' in selection && selection.all) {
        await updateEditState(loaded.databaseId, recordFullExport(editState, now()));
      }
      return summary;
    },

    async readContent(articleId: string): Promise<string> {
      if (!loaded) throw new Error('尚未打开数据库');
      return loaded.contents.read(articleId);
    },

    async wordCounts(articleIds: readonly string[]): Promise<Map<string, number>> {
      if (!loaded) throw new Error('尚未打开数据库');
      const ids = [...new Set(articleIds)];
      const counts = await Promise.all(ids.map(requestWordCount));
      return new Map(ids.map((id, index) => [id, counts[index] ?? 0]));
    },

    async wordCount(articleId: string): Promise<number> {
      if (!loaded) throw new Error('尚未打开数据库');
      return requestWordCount(articleId);
    },

    async saveContent(articleId: string, markdown: string): Promise<void> {
      if (!loaded) throw new Error('尚未打开数据库');
      await loaded.contents.write(articleId, markdown);
      invalidateWordCount(articleId);
      revision += 1;
      await updateEditState(loaded.databaseId, recordLocalEdit(editState, now()));
    },

    get revision() {
      return revision;
    },

    applyEdit(build) {
      return enqueueEdit(build);
    },

    withTransaction(run) {
      return enqueue(() => runTransaction(run));
    },

    invalidateCaches(): void {
      loaded?.contents.clear();
      invalidateWordCount();
    },

    async rename(name) {
      const trimmed = name.trim();
      if (trimmed.length === 0) throw new Error('数据库名称不能为空');
      if (trimmed.length > 200) throw new Error('数据库名称不能超过 200 个字符');
      await enqueueEdit((draft) => {
        draft.manifest.name = trimmed;
      });
    },

    localEditState: () => editState,

    hasUnexportedLocalEdits: () => hasUnexportedLocalEdits(editState),

    subscribeLocalEditState(listener) {
      editStateListeners.add(listener);
      return () => {
        editStateListeners.delete(listener);
      };
    },
  };
}
