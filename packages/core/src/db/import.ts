import type { Platform, RejectedEntry } from '@tpr/platform';
import {
  type Issue,
  migrateDatabase,
  type RawDatabase,
  type ValidateResult,
  validateDatabase,
} from '@tpr/schema';
import { type ProgressOptions, type ProgressPhase, ProgressRun } from '../progress.js';
import { articleMd } from './layout.js';
import { computeCounts, normalizeDatabase } from './normalize.js';
import { readDatabaseDir } from './read.js';
import { type DBSnapshot, toSnapshot } from './snapshot.js';
import {
  databasePathOf,
  isSqliteFileName,
  type MarkdownSource,
  writeSqliteDatabase,
} from './sql/store.js';
import { mergeDuplicateAuthors, mergeDuplicateTags } from './tag-merge.js';
import { commitWorkspace, DB_LAYOUT, ioFor, removeTree } from './workspace.js';

export interface ImportOutcome {
  snapshot: DBSnapshot;
  report: ValidateResult;
  migrations: number[];
  rejected: RejectedEntry[];
  /** 导入时自动合并的同类别同名标签组数 */
  mergedTags: number;
  /**
   * 刚写好的数据库（读回校验那一次的结果）。调用方可以直接拿它当初始状态，
   * 省掉导入后立刻再整库读一遍的开销。
   */
  db?: RawDatabase;
}

/** 导入各阶段的相对权重：解压与写库是真正的耗时大头。 */
export const IMPORT_PHASES: readonly ProgressPhase[] = [
  { key: 'extract', label: '正在解压数据包', weight: 0.45 },
  { key: 'read', label: '正在读取与校验数据', weight: 0.15 },
  { key: 'write', label: '正在写入本地数据库', weight: 0.3 },
  { key: 'commit', label: '正在收尾', weight: 0.1 },
];

export class ImportError extends Error {
  constructor(
    message: string,
    readonly report: ValidateResult,
  ) {
    super(message);
    this.name = 'ImportError';
  }
}

async function runImport(
  platform: Platform,
  zipPath: string,
  stamp: number,
  cleanupZip: boolean,
  opts: ProgressOptions = {},
): Promise<ImportOutcome> {
  const io = ioFor(platform);
  const staging = platform.paths.join(platform.paths.dataDir, DB_LAYOUT.importsDir, String(stamp));
  const run = new ProgressRun('import', IMPORT_PHASES, opts.onProgress, 'extract');
  try {
    const extracted = await platform.zip.extractAll(zipPath, staging, {
      onProgress: (done, total) => run.progress(done, total),
    });

    run.begin('read');
    const raw = await readDatabaseDir(io, staging, {
      onProgress: (done, total) => run.progress(done, total),
    });
    const { db: migrated, applied } = migrateDatabase(raw, raw.manifest.schemaVersion);
    // 注意：migrate 可能改形状，所以先迁移、再归一化正文、最后校验
    const { db: normalizedInput, markdown } = normalizeDatabase(migrated);
    // 导入前合并同类别同名/别名命中标签与作者：别名并入目标、引用改写、实体去重。
    const tagMerge = mergeDuplicateTags(normalizedInput);
    const authorMerge = mergeDuplicateAuthors(tagMerge.db);
    const normalized = authorMerge.db;
    // 内联正文归一化后变成虚拟的 articles/{id}.md，校验前补进文件集合。
    const filePaths = new Set(normalized.filePaths ?? []);
    for (const [id] of markdown) filePaths.add(articleMd(id));
    for (const article of normalized.articles) {
      if (typeof article.content === 'object' && article.content !== null)
        filePaths.add(article.content.file);
    }
    // 旧版导出包可能包含“有元数据但没有 BLOB”的图片：导出端当时只记警告，
    // images.json 仍指向不存在的文件。这里在校验前剔除这些条目并补一条导入警告，
    // 让坏包仍可导入；不保留 NULL BLOB 行（Tauri 侧读 NULL 会报错），相关引用降级为
    // W_DANGLING_IMAGE 警告。
    const missingImages = normalized.images.filter((image) => !filePaths.has(image.file));
    const images =
      missingImages.length === 0
        ? normalized.images
        : normalized.images.filter((image) => filePaths.has(image.file));
    const ready: RawDatabase = {
      ...normalized,
      images,
      manifest: {
        ...normalized.manifest,
        counts: computeCounts({ ...normalized, images }),
        updatedAt: normalized.manifest.updatedAt,
      },
      filePaths,
    };

    const report = validateDatabase(ready);
    const missingImageIssues: Issue[] = missingImages.map((image) => ({
      code: 'W_IMAGE_FILE_MISSING',
      severity: 'warning',
      entity: 'image',
      entityId: image.id,
      field: 'file',
      message: `图片文件「${image.file}」在包内不存在，已跳过该图片`,
    }));
    report.warnings.unshift(...missingImageIssues);
    if (tagMerge.groups.length > 0) {
      const removed = tagMerge.groups.reduce((sum, group) => sum + group.removedIds.length, 0);
      const names = tagMerge.groups
        .slice(0, 5)
        .map((group) => group.name)
        .join('、');
      report.warnings.unshift({
        code: 'W_IMPORT_TAG_MERGED',
        severity: 'warning',
        entity: 'tag',
        message: `导入时已自动合并 ${tagMerge.groups.length} 组同类别重复标签（共 ${removed} 个）${names ? `：${names}${tagMerge.groups.length > 5 ? ' 等' : ''}` : ''}`,
      });
    }
    if (authorMerge.groups.length > 0) {
      const removed = authorMerge.groups.reduce((sum, group) => sum + group.removedIds.length, 0);
      const names = authorMerge.groups
        .slice(0, 5)
        .map((group) => group.canonicalName)
        .join('、');
      report.warnings.unshift({
        code: 'W_IMPORT_AUTHOR_MERGED',
        severity: 'warning',
        entity: 'author',
        message: `导入时已自动合并 ${authorMerge.groups.length} 组重复作者（共 ${removed} 个）${names ? `：${names}${authorMerge.groups.length > 5 ? ' 等' : ''}` : ''}`,
      });
    }
    for (const amb of [...tagMerge.ambiguous, ...authorMerge.ambiguous]) {
      report.warnings.unshift({
        code: amb.collection === 'tags' ? 'W_IMPORT_TAG_AMBIGUOUS' : 'W_IMPORT_AUTHOR_AMBIGUOUS',
        severity: 'warning',
        entity: amb.collection === 'tags' ? 'tag' : 'author',
        entityId: amb.sourceId,
        message: `${amb.collection === 'tags' ? '标签' : '作者'}「${amb.sourceName}」同时命中多个候选别名（${amb.candidateNames.join('、')}），已保留未自动合并`,
      });
    }
    if (!report.ok) {
      throw new ImportError(`导入失败：数据库校验未通过（${report.errors.length} 个错误）`, report);
    }

    // 正文不再读进 JS：把文件位置交给平台，写入时 Rust 直接从 staging 读。
    const sources: Map<string, MarkdownSource> = new Map(markdown);
    for (const article of ready.articles) {
      if (sources.has(article.id)) continue;
      if (typeof article.content !== 'object' || article.content === null) continue;
      sources.set(article.id, { file: io.join(staging, article.content.file) });
    }

    // 所有实体、正文与图片 BLOB 一次性写成 staging/database.sqlite；解压出来的
    // JSON/Markdown/图片只是原料，写完即删，提交后的 workspace 只保留 SQLite 文件。
    const imageSources = new Map<string, { file: string }>();
    for (const image of ready.images)
      imageSources.set(image.id, { file: io.join(staging, image.file) });
    run.begin('write');
    const stagingDbPath = databasePathOf(platform, staging);
    const db = await writeSqliteDatabase(platform, stagingDbPath, ready, sources, imageSources, {
      onProgress: (done, total) => run.progress(done, total),
    });
    run.begin('commit');
    // 读回校验会在桌面端缓存 SQLite WAL 连接，清理临时文件与切换目录前必须先 checkpoint 并释放句柄。
    await platform.sql.close(stagingDbPath);
    for (const entry of await platform.fs.listDir(staging)) {
      if (isSqliteFileName(entry.name)) continue;
      await platform.fs.remove(entry.path, { recursive: true });
    }
    await commitWorkspace(platform, staging, ready.manifest.databaseId);
    run.finish();

    return {
      snapshot: toSnapshot(ready),
      report,
      migrations: applied,
      rejected: extracted.rejected,
      mergedTags: tagMerge.groups.length,
      db,
    };
  } finally {
    await removeTree(platform, staging);
    if (cleanupZip) await removeTree(platform, zipPath);
  }
}

/** `/goal` 3 的字节入口：桌面端把字节落成临时 .tpr，仍然走 Rust 流式解压。 */
export async function importDatabaseFromBytes(
  platform: Platform,
  bytes: Uint8Array,
  opts: ProgressOptions = {},
): Promise<ImportOutcome> {
  const stamp = Date.now();
  const importsRoot = platform.paths.join(platform.paths.dataDir, DB_LAYOUT.importsDir);
  await platform.fs.mkdir(importsRoot);
  const zipPath = platform.paths.join(importsRoot, `${stamp}.tpr`);
  await platform.fs.writeBytes(zipPath, bytes);
  return runImport(platform, zipPath, stamp, true, opts);
}

/** 路径入口：拖入/选择的是用户自己的文件，绝不删除。 */
export async function importDatabaseFromPath(
  platform: Platform,
  zipPath: string,
  opts: ProgressOptions = {},
): Promise<ImportOutcome> {
  return runImport(platform, zipPath, Date.now(), false, opts);
}
