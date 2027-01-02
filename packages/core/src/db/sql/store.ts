import {
  type BlobSource,
  type Platform,
  PlatformError,
  type SqlBulkResult,
  type SqlBulkStatement,
  type SqlFileSource,
  type SqlRow,
  type SqlStatement,
} from '@tpr/platform';
import {
  type ArticleFile,
  type ArticleType,
  type Author,
  type CreditsEntry,
  type FeaturedEntry,
  type ImageAsset,
  type Manifest,
  parseRawDatabase,
  type RawDatabase,
  SERIES_AUTO_FILL_FIELDS,
  type Series,
  type SeriesAutoFillField,
  type Tag,
  type TagCategory,
} from '@tpr/schema';
import { articleMd, LAYOUT } from '../layout.js';
import {
  canonicalDatabase,
  mimeOf,
  rowBool,
  rowInt,
  rowNullableText,
  rowText,
  stableStringify,
} from './codec.js';
import { SQL_SCHEMA_STATEMENTS, SQL_SCHEMA_VERSION } from './schema.js';

const INSERT_IMAGE_WITH_DATA =
  'INSERT OR REPLACE INTO images(position,id,file,kind,caption,mime,byte_size,updated_at,data) VALUES (?,?,?,?,?,?,?,?,?)';
const INSERT_IMAGE_WITHOUT_DATA =
  'INSERT OR REPLACE INTO images(position,id,file,kind,caption,mime,byte_size,updated_at,data) VALUES (?,?,?,?,?,?,NULL,?,NULL)';
const UPSERT_IMAGE =
  'INSERT INTO images(position,id,file,kind,caption,mime,byte_size,updated_at,data) VALUES (?,?,?,?,?,?,NULL,?,NULL) ' +
  'ON CONFLICT(id) DO UPDATE SET position=excluded.position, file=excluded.file, kind=excluded.kind, caption=excluded.caption, mime=excluded.mime, updated_at=excluded.updated_at';

const dbPathOf = (platform: Platform, dir: string): string =>
  platform.paths.join(dir, LAYOUT.database);

export function databasePathOf(platform: Platform, dir: string): string {
  return dbPathOf(platform, dir);
}

/** SQLite WAL/日志伴生文件后缀。 */
const SQLITE_SIDE_SUFFIXES = ['-wal', '-shm', '-journal'] as const;

/** 判断目录条目名是否为 SQLite 主文件或其 `-wal`/`-shm`/`-journal` 伴生文件。 */
export function isSqliteFileName(name: string, baseName: string = LAYOUT.database): boolean {
  const lower = name.toLowerCase();
  const baseLower = baseName.toLowerCase();
  if (lower === baseLower) return true;
  return SQLITE_SIDE_SUFFIXES.some((suffix) => lower === `${baseLower}${suffix}`);
}

/** 先关闭并 checkpoint 连接，再尽力删除 SQLite 主文件及其 `-wal`/`-shm`/`-journal` 伴生文件。 */
export async function removeSqliteFiles(platform: Platform, dbPath: string): Promise<void> {
  await platform.sql.close(dbPath).catch(() => undefined);
  for (const path of [dbPath, ...SQLITE_SIDE_SUFFIXES.map((suffix) => `${dbPath}${suffix}`)]) {
    if (await platform.fs.exists(path).catch(() => false)) {
      await platform.fs.remove(path, { recursive: true }).catch(() => undefined);
    }
  }
}

/** 按 parent id 分组；调用方已按 (parent, position) 排序。 */
function groupText(rows: readonly { parent: string; value: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const row of rows) {
    const values = out.get(row.parent);
    if (values) values.push(row.value);
    else out.set(row.parent, [row.value]);
  }
  return out;
}

/** auto_fill_fields 是 JSON 数组文本；NULL、坏 JSON、未知值一律当空。 */
function parseAutoFillFields(row: SqlRow): SeriesAutoFillField[] {
  const text = rowNullableText(row, 'auto_fill_fields');
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return [];
    const known = SERIES_AUTO_FILL_FIELDS as readonly string[];
    return [
      ...new Set(
        parsed.filter(
          (item): item is SeriesAutoFillField => typeof item === 'string' && known.includes(item),
        ),
      ),
    ];
  } catch {
    return [];
  }
}

/** 读取 SQLite 元数据（不加载正文和图片 BLOB）。 */
export async function readSqliteFromFile(platform: Platform, dbPath: string): Promise<RawDatabase> {
  let versionRows: SqlRow[];
  try {
    versionRows = await platform.sql.query(dbPath, 'PRAGMA user_version');
  } catch (error) {
    throw new PlatformError('EIO', '无法读取 database.sqlite：' + String(error), error);
  }
  const version = versionRows[0] ? rowInt(versionRows[0], 'user_version') : 0;
  if (version !== SQL_SCHEMA_VERSION) {
    throw new PlatformError('EIO', '不支持的本地数据库版本：' + String(version));
  }

  const manifestRows = await platform.sql.query(
    dbPath,
    'SELECT id, schema_version, database_id, name, version, updated_at, source_url, description, counts_json FROM manifest WHERE id = 1',
  );
  const manifestRow = manifestRows[0];
  if (!manifestRow) throw new PlatformError('EIO', 'database.sqlite 缺少 manifest 行');

  let counts: Record<string, number> = {};
  try {
    const parsed = JSON.parse(rowText(manifestRow, 'counts_json')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      counts = parsed as Record<string, number>;
    }
  } catch {
    counts = {};
  }
  const sourceUrl = rowNullableText(manifestRow, 'source_url');
  const description = rowNullableText(manifestRow, 'description');
  const manifest: Manifest = {
    schemaVersion: rowInt(manifestRow, 'schema_version'),
    databaseId: rowText(manifestRow, 'database_id'),
    name: rowText(manifestRow, 'name'),
    version: rowText(manifestRow, 'version'),
    updatedAt: rowText(manifestRow, 'updated_at'),
    counts,
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
    ...(description !== undefined ? { description } : {}),
  };

  // 元数据表之间无依赖，并行发出查询减少冷启动串行 IPC 往返。
  const [
    authorRows,
    authorAliasRows,
    tagRows,
    tagAliasRows,
    imageRows,
    articleRows,
    articleAuthorRows,
    articleTagRows,
    articleIllustrationRows,
    seriesRows,
    seriesArticleRows,
    seriesAuthorRows,
    seriesTagRows,
    seriesIllustrationRows,
    featuredRows,
    recommendationRows,
    creditRows,
  ] = await Promise.all([
    platform.sql.query(
      dbPath,
      'SELECT position, id, canonical_name, notes, source_url, updated_at FROM authors ORDER BY position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT author_id AS parent, alias AS value FROM author_aliases ORDER BY author_id, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT position, id, category, name, aliases_present, updated_at FROM tags ORDER BY position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT tag_id AS parent, alias AS value FROM tag_aliases ORDER BY tag_id, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT position, id, file, kind, caption, updated_at FROM images ORDER BY position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT position, id, type, title, summary, series_id, cover_image_id, source_url, created_at, updated_at, illustration_ids_present FROM articles ORDER BY position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT article_id AS parent, author_id AS id, role AS role FROM article_authors ORDER BY article_id, role, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT article_id AS parent, tag_id AS id, category AS category FROM article_tags ORDER BY article_id, category, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT article_id AS parent, image_id AS id FROM article_illustrations ORDER BY article_id, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT position, id, title, summary, status, cover_image_id, source_url, created_at, updated_at, illustration_ids_present, auto_fill_fields FROM series ORDER BY position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT series_id AS parent, article_id AS value FROM series_articles ORDER BY series_id, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT series_id AS parent, author_id AS id, role AS role FROM series_authors ORDER BY series_id, role, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT series_id AS parent, tag_id AS id, category AS category FROM series_tags ORDER BY series_id, category, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT series_id AS parent, image_id AS id FROM series_illustrations ORDER BY series_id, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT position, target_type, target_id, updated_at FROM featured ORDER BY position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT target_type, target_id, position, author, text FROM featured_recommendations ORDER BY target_type, target_id, position',
    ),
    platform.sql.query(
      dbPath,
      'SELECT position, name, role, link, note FROM credits ORDER BY position',
    ),
  ]);

  const authorAliases = groupText(
    authorAliasRows as unknown as { parent: string; value: string }[],
  );
  const authors: Author[] = authorRows.map((row) => {
    const id = rowText(row, 'id');
    const notes = rowNullableText(row, 'notes');
    const url = rowNullableText(row, 'source_url');
    const updatedAt = rowNullableText(row, 'updated_at');
    return {
      id,
      canonicalName: rowText(row, 'canonical_name'),
      aliases: authorAliases.get(id) ?? [],
      ...(notes !== undefined ? { notes } : {}),
      ...(url !== undefined ? { sourceUrl: url } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
  });

  const tagAliases = groupText(tagAliasRows as unknown as { parent: string; value: string }[]);
  const tags: Tag[] = tagRows.map((row) => {
    const id = rowText(row, 'id');
    const aliases = tagAliases.get(id);
    const present = rowBool(row, 'aliases_present') || aliases !== undefined;
    const updatedAt = rowNullableText(row, 'updated_at');
    return {
      id,
      category: rowText(row, 'category') as TagCategory,
      name: rowText(row, 'name'),
      ...(present ? { aliases: aliases ?? [] } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
  });

  const images: ImageAsset[] = imageRows.map((row) => {
    const caption = rowNullableText(row, 'caption');
    const updatedAt = rowNullableText(row, 'updated_at');
    return {
      id: rowText(row, 'id'),
      file: rowText(row, 'file'),
      kind: rowText(row, 'kind') as ImageAsset['kind'],
      ...(caption !== undefined ? { caption } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
  });

  const articleAuthors = new Map<string, { author: string[]; translator: string[] }>();
  for (const row of articleAuthorRows) {
    const parent = rowText(row, 'parent');
    const role = rowText(row, 'role');
    const entry = articleAuthors.get(parent) ?? { author: [], translator: [] };
    if (role === 'author') entry.author.push(rowText(row, 'id'));
    else if (role === 'translator') entry.translator.push(rowText(row, 'id'));
    articleAuthors.set(parent, entry);
  }
  const articleTags = new Map<string, { character: string[]; plot: string[] }>();
  for (const row of articleTagRows) {
    const parent = rowText(row, 'parent');
    const category = rowText(row, 'category');
    const entry = articleTags.get(parent) ?? { character: [], plot: [] };
    if (category === 'character') entry.character.push(rowText(row, 'id'));
    else if (category === 'plot') entry.plot.push(rowText(row, 'id'));
    articleTags.set(parent, entry);
  }
  const articleIllustrations = groupText(
    articleIllustrationRows.map((row) => ({
      parent: rowText(row, 'parent'),
      value: rowText(row, 'id'),
    })),
  );

  const articles: ArticleFile[] = articleRows.map((row) => {
    const id = rowText(row, 'id');
    const seriesId = rowNullableText(row, 'series_id');
    const coverImageId = rowNullableText(row, 'cover_image_id');
    const url = rowNullableText(row, 'source_url');
    const authorsForArticle = articleAuthors.get(id) ?? { author: [], translator: [] };
    const tagsForArticle = articleTags.get(id) ?? { character: [], plot: [] };
    const illustrations = articleIllustrations.get(id);
    const present = rowBool(row, 'illustration_ids_present') || illustrations !== undefined;
    return {
      id,
      type: rowText(row, 'type') as ArticleType,
      title: rowText(row, 'title'),
      summary: rowText(row, 'summary'),
      content: { file: articleMd(id) },
      authorIds: authorsForArticle.author,
      translatorIds: authorsForArticle.translator,
      characterTagIds: tagsForArticle.character,
      plotTagIds: tagsForArticle.plot,
      ...(seriesId !== undefined ? { seriesId } : {}),
      ...(coverImageId !== undefined ? { coverImageId } : {}),
      ...(present ? { illustrationImageIds: illustrations ?? [] } : {}),
      ...(url !== undefined ? { sourceUrl: url } : {}),
      createdAt: rowText(row, 'created_at'),
      updatedAt: rowText(row, 'updated_at'),
    };
  });

  const seriesArticles = groupText(
    seriesArticleRows.map((row) => ({
      parent: rowText(row, 'parent'),
      value: rowText(row, 'value'),
    })),
  );
  const seriesAuthors = new Map<string, { author: string[]; translator: string[] }>();
  for (const row of seriesAuthorRows) {
    const parent = rowText(row, 'parent');
    const role = rowText(row, 'role');
    const entry = seriesAuthors.get(parent) ?? { author: [], translator: [] };
    if (role === 'author') entry.author.push(rowText(row, 'id'));
    else if (role === 'translator') entry.translator.push(rowText(row, 'id'));
    seriesAuthors.set(parent, entry);
  }
  const seriesTags = new Map<string, { character: string[]; plot: string[] }>();
  for (const row of seriesTagRows) {
    const parent = rowText(row, 'parent');
    const category = rowText(row, 'category');
    const entry = seriesTags.get(parent) ?? { character: [], plot: [] };
    if (category === 'character') entry.character.push(rowText(row, 'id'));
    else if (category === 'plot') entry.plot.push(rowText(row, 'id'));
    seriesTags.set(parent, entry);
  }
  const seriesIllustrations = groupText(
    seriesIllustrationRows.map((row) => ({
      parent: rowText(row, 'parent'),
      value: rowText(row, 'id'),
    })),
  );

  const series: Series[] = seriesRows.map((row) => {
    const id = rowText(row, 'id');
    const coverImageId = rowNullableText(row, 'cover_image_id');
    const url = rowNullableText(row, 'source_url');
    const authorsForSeries = seriesAuthors.get(id) ?? { author: [], translator: [] };
    const tagsForSeries = seriesTags.get(id) ?? { character: [], plot: [] };
    const illustrations = seriesIllustrations.get(id);
    const present = rowBool(row, 'illustration_ids_present') || illustrations !== undefined;
    return {
      id,
      title: rowText(row, 'title'),
      summary: rowText(row, 'summary'),
      status: rowText(row, 'status') as Series['status'],
      articleIds: seriesArticles.get(id) ?? [],
      authorIds: authorsForSeries.author,
      translatorIds: authorsForSeries.translator,
      characterTagIds: tagsForSeries.character,
      plotTagIds: tagsForSeries.plot,
      autoFillFields: parseAutoFillFields(row),
      ...(coverImageId !== undefined ? { coverImageId } : {}),
      ...(present ? { illustrationImageIds: illustrations ?? [] } : {}),
      ...(url !== undefined ? { sourceUrl: url } : {}),
      createdAt: rowText(row, 'created_at'),
      updatedAt: rowText(row, 'updated_at'),
    };
  });

  const recommendations = new Map<string, { author?: string; text: string }[]>();
  for (const row of recommendationRows) {
    const key = rowText(row, 'target_type') + '\u0000' + rowText(row, 'target_id');
    const author = rowNullableText(row, 'author');
    const list = recommendations.get(key) ?? [];
    list.push({ ...(author !== undefined ? { author } : {}), text: rowText(row, 'text') });
    recommendations.set(key, list);
  }
  const featured: FeaturedEntry[] = featuredRows.map((row) => {
    const targetType = rowText(row, 'target_type') as FeaturedEntry['targetType'];
    const targetId = rowText(row, 'target_id');
    const updatedAt = rowNullableText(row, 'updated_at');
    return {
      targetType,
      targetId,
      recommendations: recommendations.get(targetType + '\u0000' + targetId) ?? [],
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
  });

  const credits: CreditsEntry[] = creditRows.map((row) => {
    const role = rowNullableText(row, 'role');
    const link = rowNullableText(row, 'link');
    const note = rowNullableText(row, 'note');
    return {
      name: rowText(row, 'name'),
      ...(role !== undefined ? { role } : {}),
      ...(link !== undefined ? { link } : {}),
      ...(note !== undefined ? { note } : {}),
    };
  });

  const filePaths = new Set<string>();
  for (const article of articles) filePaths.add(articleMd(article.id));
  for (const image of images) filePaths.add(image.file);

  const parsed = parseRawDatabase({
    manifest,
    authors,
    tags,
    images,
    articles,
    series,
    featured,
    credits,
  });
  return { ...parsed, filePaths };
}

export async function readSqliteDatabase(platform: Platform, dir: string): Promise<RawDatabase> {
  try {
    return await readSqliteFromFile(platform, dbPathOf(platform, dir));
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError('EIO', 'database.sqlite 读取失败：' + String(error), error);
  }
}

async function imageSourceInfo(
  platform: Platform,
  source: BlobSource | undefined,
): Promise<{ source: BlobSource; size: number } | null> {
  if (!source) return null;
  if (source instanceof Uint8Array) return { source, size: source.byteLength };
  try {
    const stat = await platform.fs.stat(source.file);
    if (!stat.isFile) return null;
    return { source, size: stat.size };
  } catch {
    return null;
  }
}

/** 正文来源：已在内存里的文本，或让平台直接从磁盘读的文件。 */
export type MarkdownSource = string | { file: string };

async function verifySqlite(
  platform: Platform,
  dbPath: string,
  expected: RawDatabase,
  markdown: Map<string, MarkdownSource>,
  imageSources: Map<string, BlobSource>,
  written: SqlBulkResult,
): Promise<RawDatabase> {
  const actual = await readSqliteFromFile(platform, dbPath);
  if (canonicalDatabase(actual) !== canonicalDatabase(expected)) {
    throw new PlatformError('EIO', 'SQLite 读回校验失败：实体数据与写入输入不一致');
  }

  const quick = await platform.sql.query(dbPath, 'PRAGMA quick_check');
  if (quick[0]?.['quick_check'] !== 'ok') {
    throw new PlatformError('EIO', 'SQLite quick_check 未通过');
  }

  const contentStats = await platform.sql.query(
    dbPath,
    'SELECT COUNT(*) AS n, COALESCE(SUM(length(CAST(markdown AS BLOB))),0) AS bytes FROM article_contents',
  );
  const contentRow = contentStats[0];
  const encoder = new TextEncoder();
  let expectedContents = 0;
  let expectedContentBytes = written.textBytes;
  for (const value of markdown.values()) {
    if (typeof value !== 'string') continue;
    expectedContents += 1;
    expectedContentBytes += encoder.encode(value).byteLength;
  }
  expectedContents += written.textCount;
  if (
    !contentRow ||
    rowInt(contentRow, 'n') !== expectedContents ||
    rowInt(contentRow, 'bytes') !== expectedContentBytes
  ) {
    throw new PlatformError('EIO', 'SQLite 读回校验失败：正文数量或长度不一致');
  }

  let expectedImages = 0;
  let expectedImageBytes = 0;
  for (const image of expected.images) {
    const info = await imageSourceInfo(platform, imageSources.get(image.id));
    if (info) {
      expectedImages += 1;
      expectedImageBytes += info.size;
    }
  }
  const imageStats = await platform.sql.query(
    dbPath,
    'SELECT COUNT(data) AS n, COALESCE(SUM(length(data)),0) AS bytes FROM images',
  );
  const imageRow = imageStats[0];
  if (
    !imageRow ||
    rowInt(imageRow, 'n') !== expectedImages ||
    rowInt(imageRow, 'bytes') !== expectedImageBytes
  ) {
    throw new PlatformError('EIO', 'SQLite 读回校验失败：图片数量或字节数不一致');
  }

  return actual;
}

/**
 * 全量写入（仅导入/迁移使用）。目标通常是临时文件或 staging。
 * 图片按 source 走平台 BLOB 写入；大批图片不会经过 JS 内存。
 */
export async function writeSqliteDatabase(
  platform: Platform,
  targetPath: string,
  db: RawDatabase,
  markdown: Map<string, MarkdownSource>,
  imageSources: Map<string, BlobSource> = new Map(),
  opts: { onProgress?: (done: number, total: number) => void } = {},
): Promise<RawDatabase> {
  if (await platform.fs.exists(targetPath)) await platform.fs.remove(targetPath);
  try {
    // 建表、灌数据、建索引全部走同一个事务（一次 IPC）：索引放到最后建，
    // 免得每插一行都去维护 6 个 B-tree —— 上千篇文章时这是实打实的差别。
    const schema = [...SQL_SCHEMA_STATEMENTS];
    const tables = schema.filter((statement) => statement.sql.startsWith('CREATE TABLE'));
    const indexes = schema.filter((statement) => statement.sql.startsWith('CREATE INDEX'));
    const trailing = schema.filter(
      (statement) =>
        !statement.sql.startsWith('CREATE TABLE') && !statement.sql.startsWith('CREATE INDEX'),
    );

    const statements: SqlBulkStatement[] = [...tables];
    // 内存里的图片字节（测试/工具给的内存来源）没有文件可读，批量写完后单独补上。
    const memoryImages: { params: SqlValueLike[]; bytes: Uint8Array }[] = [];
    const add = (sql: string, params?: SqlValueLike[], source?: SqlFileSource): void => {
      statements.push(
        source
          ? { sql, source, ...(params ? { params } : {}) }
          : params
            ? { sql, params }
            : { sql },
      );
    };

    add(
      'INSERT INTO manifest(id,schema_version,database_id,name,version,updated_at,source_url,description,counts_json) VALUES (1,?,?,?,?,?,?,?,?)',
      [
        db.manifest.schemaVersion,
        db.manifest.databaseId,
        db.manifest.name,
        db.manifest.version,
        db.manifest.updatedAt,
        db.manifest.sourceUrl ?? null,
        db.manifest.description ?? null,
        JSON.stringify(db.manifest.counts),
      ],
    );

    for (const [position, author] of db.authors.entries()) {
      add(
        'INSERT INTO authors(position,id,canonical_name,notes,source_url,updated_at) VALUES (?,?,?,?,?,?)',
        [
          position,
          author.id,
          author.canonicalName,
          author.notes ?? null,
          author.sourceUrl ?? null,
          author.updatedAt ?? null,
        ],
      );
      for (const [index, alias] of author.aliases.entries()) {
        add('INSERT INTO author_aliases(author_id,position,alias) VALUES (?,?,?)', [
          author.id,
          index,
          alias,
        ]);
      }
    }

    for (const [position, tag] of db.tags.entries()) {
      add(
        'INSERT INTO tags(position,id,category,name,aliases_present,updated_at) VALUES (?,?,?,?,?,?)',
        [
          position,
          tag.id,
          tag.category,
          tag.name,
          tag.aliases !== undefined ? 1 : 0,
          tag.updatedAt ?? null,
        ],
      );
      for (const [index, alias] of (tag.aliases ?? []).entries()) {
        add('INSERT INTO tag_aliases(tag_id,position,alias) VALUES (?,?,?)', [
          tag.id,
          index,
          alias,
        ]);
      }
    }

    for (const [position, article] of db.articles.entries()) {
      add(
        'INSERT INTO articles(position,id,type,title,summary,series_id,cover_image_id,source_url,created_at,updated_at,illustration_ids_present) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [
          position,
          article.id,
          article.type,
          article.title,
          article.summary,
          article.seriesId ?? null,
          article.coverImageId ?? null,
          article.sourceUrl ?? null,
          article.createdAt,
          article.updatedAt,
          article.illustrationImageIds !== undefined ? 1 : 0,
        ],
      );
      const body = markdown.get(article.id);
      if (typeof body === 'string') {
        add('INSERT INTO article_contents(article_id,markdown) VALUES (?,?)', [article.id, body]);
      } else if (body !== undefined) {
        add('INSERT INTO article_contents(article_id,markdown) VALUES (?,?)', [article.id], {
          file: body.file,
          kind: 'text',
        });
      }
      for (const [index, id] of article.authorIds.entries()) {
        add('INSERT INTO article_authors(article_id,author_id,role,position) VALUES (?,?,?,?)', [
          article.id,
          id,
          'author',
          index,
        ]);
      }
      for (const [index, id] of article.translatorIds.entries()) {
        add('INSERT INTO article_authors(article_id,author_id,role,position) VALUES (?,?,?,?)', [
          article.id,
          id,
          'translator',
          index,
        ]);
      }
      for (const [index, id] of article.characterTagIds.entries()) {
        add('INSERT INTO article_tags(article_id,tag_id,category,position) VALUES (?,?,?,?)', [
          article.id,
          id,
          'character',
          index,
        ]);
      }
      for (const [index, id] of article.plotTagIds.entries()) {
        add('INSERT INTO article_tags(article_id,tag_id,category,position) VALUES (?,?,?,?)', [
          article.id,
          id,
          'plot',
          index,
        ]);
      }
      for (const [index, id] of (article.illustrationImageIds ?? []).entries()) {
        add('INSERT INTO article_illustrations(article_id,image_id,position) VALUES (?,?,?)', [
          article.id,
          id,
          index,
        ]);
      }
    }

    for (const [position, series] of db.series.entries()) {
      add(
        'INSERT INTO series(position,id,title,summary,status,cover_image_id,source_url,created_at,updated_at,illustration_ids_present,auto_fill_fields) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [
          position,
          series.id,
          series.title,
          series.summary,
          series.status,
          series.coverImageId ?? null,
          series.sourceUrl ?? null,
          series.createdAt,
          series.updatedAt,
          series.illustrationImageIds !== undefined ? 1 : 0,
          // 早期调用方还没有这个字段（编辑器策略尚未接入），NULL 与 '[]' 同义。
          JSON.stringify(series.autoFillFields ?? []),
        ],
      );
      for (const [index, id] of series.articleIds.entries()) {
        add('INSERT INTO series_articles(series_id,article_id,position) VALUES (?,?,?)', [
          series.id,
          id,
          index,
        ]);
      }
      for (const [index, id] of (series.illustrationImageIds ?? []).entries()) {
        add('INSERT INTO series_illustrations(series_id,image_id,position) VALUES (?,?,?)', [
          series.id,
          id,
          index,
        ]);
      }
      for (const [index, id] of series.authorIds.entries()) {
        add('INSERT INTO series_authors(series_id,author_id,role,position) VALUES (?,?,?,?)', [
          series.id,
          id,
          'author',
          index,
        ]);
      }
      for (const [index, id] of series.translatorIds.entries()) {
        add('INSERT INTO series_authors(series_id,author_id,role,position) VALUES (?,?,?,?)', [
          series.id,
          id,
          'translator',
          index,
        ]);
      }
      for (const [index, id] of series.characterTagIds.entries()) {
        add('INSERT INTO series_tags(series_id,tag_id,category,position) VALUES (?,?,?,?)', [
          series.id,
          id,
          'character',
          index,
        ]);
      }
      for (const [index, id] of series.plotTagIds.entries()) {
        add('INSERT INTO series_tags(series_id,tag_id,category,position) VALUES (?,?,?,?)', [
          series.id,
          id,
          'plot',
          index,
        ]);
      }
    }

    for (const [position, entry] of db.featured.entries()) {
      add('INSERT INTO featured(position,target_type,target_id,updated_at) VALUES (?,?,?,?)', [
        position,
        entry.targetType,
        entry.targetId,
        entry.updatedAt ?? null,
      ]);
      for (const [index, recommendation] of entry.recommendations.entries()) {
        add(
          'INSERT INTO featured_recommendations(target_type,target_id,position,author,text) VALUES (?,?,?,?,?)',
          [
            entry.targetType,
            entry.targetId,
            index,
            recommendation.author ?? null,
            recommendation.text,
          ],
        );
      }
    }

    for (const [position, entry] of db.credits.entries()) {
      add('INSERT INTO credits(position,name,role,link,note) VALUES (?,?,?,?,?)', [
        position,
        entry.name,
        entry.role ?? null,
        entry.link ?? null,
        entry.note ?? null,
      ]);
    }

    for (const [position, image] of db.images.entries()) {
      const source = imageSources.get(image.id);
      const info = await imageSourceInfo(platform, source);
      if (source !== undefined && !info) {
        // 调用方明确给了来源却读不到：宁可让整次导入/迁移失败，也不能静默丢图。
        throw new PlatformError('EIO', `图片文件缺失：${image.file}`);
      }
      if (!info) {
        add(INSERT_IMAGE_WITHOUT_DATA, [
          position,
          image.id,
          image.file,
          image.kind,
          image.caption ?? null,
          mimeOf(image.file),
          image.updatedAt ?? null,
        ]);
        continue;
      }
      if (info.source instanceof Uint8Array) {
        memoryImages.push({
          params: [
            position,
            image.id,
            image.file,
            image.kind,
            image.caption ?? null,
            mimeOf(image.file),
            info.size,
            image.updatedAt ?? null,
          ],
          bytes: info.source,
        });
        continue;
      }
      add(
        INSERT_IMAGE_WITH_DATA,
        [
          position,
          image.id,
          image.file,
          image.kind,
          image.caption ?? null,
          mimeOf(image.file),
          info.size,
          image.updatedAt ?? null,
        ],
        { file: info.source.file, kind: 'blob' },
      );
    }

    statements.push(...indexes, ...trailing);
    const written = await platform.sql.bulkWrite(
      targetPath,
      statements,
      opts.onProgress ? { onProgress: opts.onProgress } : {},
    );
    for (const image of memoryImages) {
      await platform.sql.writeBlob(targetPath, INSERT_IMAGE_WITH_DATA, image.params, image.bytes);
      written.blobCount += 1;
      written.blobBytes += image.bytes.byteLength;
    }
    return await verifySqlite(platform, targetPath, db, markdown, imageSources, written);
  } catch (error) {
    await removeSqliteFiles(platform, targetPath);
    if (error instanceof PlatformError) throw error;
    throw new PlatformError('EIO', '写入 database.sqlite 失败：' + String(error), error);
  }
}

type SqlValueLike = string | number | null;

function idsChangedOrder<T extends { id: string }>(
  previous: readonly T[],
  next: readonly T[],
): boolean {
  const nextIds = new Set(next.map((item) => item.id));
  const prevIds = new Set(previous.map((item) => item.id));
  const before = previous.filter((item) => nextIds.has(item.id)).map((item) => item.id);
  const after = next.filter((item) => prevIds.has(item.id)).map((item) => item.id);
  return stableStringify(before) !== stableStringify(after);
}

function addDeleteChildren(
  statements: SqlStatement[],
  table: string,
  column: string,
  id: string,
): void {
  statements.push({ sql: 'DELETE FROM ' + table + ' WHERE ' + column + ' = ?', params: [id] });
}

/**
 * 写入一次编辑的差异。整个调用是一个事务；图片 data 和正文由各自的
 * 专用路径维护，这里只处理实体/关系元数据。
 */
/**
 * 只生成差异语句、不执行：正文与图片 BLOB 需要和这些差异放进同一个事务，
 * 所以拆出来给 library.withTransaction 复用（saveDatabase 仍然走这里）。
 */
export function databaseDiffStatements(previous: RawDatabase, next: RawDatabase): SqlStatement[] {
  const statements: SqlStatement[] = [];

  const prevAuthors = new Map(previous.authors.map((item) => [item.id, item]));
  const nextAuthors = new Map(next.authors.map((item) => [item.id, item]));
  for (const old of previous.authors) {
    if (nextAuthors.has(old.id)) continue;
    addDeleteChildren(statements, 'author_aliases', 'author_id', old.id);
    statements.push({ sql: 'DELETE FROM authors WHERE id = ?', params: [old.id] });
  }
  for (const [position, author] of next.authors.entries()) {
    const before = prevAuthors.get(author.id);
    if (before && stableStringify(before) === stableStringify(author)) continue;
    statements.push({
      sql: 'INSERT INTO authors(position,id,canonical_name,notes,source_url,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET position=excluded.position, canonical_name=excluded.canonical_name, notes=excluded.notes, source_url=excluded.source_url, updated_at=excluded.updated_at',
      params: [
        position,
        author.id,
        author.canonicalName,
        author.notes ?? null,
        author.sourceUrl ?? null,
        author.updatedAt ?? null,
      ],
    });
    addDeleteChildren(statements, 'author_aliases', 'author_id', author.id);
    for (const [index, alias] of author.aliases.entries()) {
      statements.push({
        sql: 'INSERT INTO author_aliases(author_id,position,alias) VALUES (?,?,?)',
        params: [author.id, index, alias],
      });
    }
  }
  if (idsChangedOrder(previous.authors, next.authors)) {
    for (const [position, author] of next.authors.entries()) {
      statements.push({
        sql: 'UPDATE authors SET position = ? WHERE id = ?',
        params: [position, author.id],
      });
    }
  }

  const prevTags = new Map(previous.tags.map((item) => [item.id, item]));
  const nextTags = new Map(next.tags.map((item) => [item.id, item]));
  for (const old of previous.tags) {
    if (nextTags.has(old.id)) continue;
    addDeleteChildren(statements, 'tag_aliases', 'tag_id', old.id);
    statements.push({ sql: 'DELETE FROM tags WHERE id = ?', params: [old.id] });
  }
  for (const [position, tag] of next.tags.entries()) {
    const before = prevTags.get(tag.id);
    if (before && stableStringify(before) === stableStringify(tag)) continue;
    statements.push({
      sql: 'INSERT INTO tags(position,id,category,name,aliases_present,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET position=excluded.position, category=excluded.category, name=excluded.name, aliases_present=excluded.aliases_present, updated_at=excluded.updated_at',
      params: [
        position,
        tag.id,
        tag.category,
        tag.name,
        tag.aliases !== undefined ? 1 : 0,
        tag.updatedAt ?? null,
      ],
    });
    addDeleteChildren(statements, 'tag_aliases', 'tag_id', tag.id);
    for (const [index, alias] of (tag.aliases ?? []).entries()) {
      statements.push({
        sql: 'INSERT INTO tag_aliases(tag_id,position,alias) VALUES (?,?,?)',
        params: [tag.id, index, alias],
      });
    }
  }
  if (idsChangedOrder(previous.tags, next.tags)) {
    for (const [position, tag] of next.tags.entries()) {
      statements.push({
        sql: 'UPDATE tags SET position = ? WHERE id = ?',
        params: [position, tag.id],
      });
    }
  }

  const prevImages = new Map(previous.images.map((item) => [item.id, item]));
  const nextImages = new Map(next.images.map((item) => [item.id, item]));
  for (const old of previous.images) {
    if (!nextImages.has(old.id))
      statements.push({ sql: 'DELETE FROM images WHERE id = ?', params: [old.id] });
  }
  for (const [position, image] of next.images.entries()) {
    const before = prevImages.get(image.id);
    if (before && stableStringify(before) === stableStringify(image)) continue;
    statements.push({
      sql: UPSERT_IMAGE,
      params: [
        position,
        image.id,
        image.file,
        image.kind,
        image.caption ?? null,
        mimeOf(image.file),
        image.updatedAt ?? null,
      ],
    });
  }
  if (idsChangedOrder(previous.images, next.images)) {
    for (const [position, image] of next.images.entries()) {
      statements.push({
        sql: 'UPDATE images SET position = ? WHERE id = ?',
        params: [position, image.id],
      });
    }
  }

  const prevArticles = new Map(previous.articles.map((item) => [item.id, item]));
  const nextArticles = new Map(next.articles.map((item) => [item.id, item]));
  for (const old of previous.articles) {
    if (nextArticles.has(old.id)) continue;
    statements.push({ sql: 'DELETE FROM article_contents WHERE article_id = ?', params: [old.id] });
    addDeleteChildren(statements, 'article_authors', 'article_id', old.id);
    addDeleteChildren(statements, 'article_tags', 'article_id', old.id);
    addDeleteChildren(statements, 'article_illustrations', 'article_id', old.id);
    statements.push({ sql: 'DELETE FROM articles WHERE id = ?', params: [old.id] });
  }
  for (const [position, article] of next.articles.entries()) {
    const before = prevArticles.get(article.id);
    if (before && stableStringify(before) === stableStringify(article)) continue;
    statements.push({
      sql: 'INSERT INTO articles(position,id,type,title,summary,series_id,cover_image_id,source_url,created_at,updated_at,illustration_ids_present) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET position=excluded.position, type=excluded.type, title=excluded.title, summary=excluded.summary, series_id=excluded.series_id, cover_image_id=excluded.cover_image_id, source_url=excluded.source_url, created_at=excluded.created_at, updated_at=excluded.updated_at, illustration_ids_present=excluded.illustration_ids_present',
      params: [
        position,
        article.id,
        article.type,
        article.title,
        article.summary,
        article.seriesId ?? null,
        article.coverImageId ?? null,
        article.sourceUrl ?? null,
        article.createdAt,
        article.updatedAt,
        article.illustrationImageIds !== undefined ? 1 : 0,
      ],
    });
    addDeleteChildren(statements, 'article_authors', 'article_id', article.id);
    addDeleteChildren(statements, 'article_tags', 'article_id', article.id);
    addDeleteChildren(statements, 'article_illustrations', 'article_id', article.id);
    for (const [index, id] of article.authorIds.entries()) {
      statements.push({
        sql: 'INSERT INTO article_authors(article_id,author_id,role,position) VALUES (?,?,?,?)',
        params: [article.id, id, 'author', index],
      });
    }
    for (const [index, id] of article.translatorIds.entries()) {
      statements.push({
        sql: 'INSERT INTO article_authors(article_id,author_id,role,position) VALUES (?,?,?,?)',
        params: [article.id, id, 'translator', index],
      });
    }
    for (const [index, id] of article.characterTagIds.entries()) {
      statements.push({
        sql: 'INSERT INTO article_tags(article_id,tag_id,category,position) VALUES (?,?,?,?)',
        params: [article.id, id, 'character', index],
      });
    }
    for (const [index, id] of article.plotTagIds.entries()) {
      statements.push({
        sql: 'INSERT INTO article_tags(article_id,tag_id,category,position) VALUES (?,?,?,?)',
        params: [article.id, id, 'plot', index],
      });
    }
    for (const [index, id] of (article.illustrationImageIds ?? []).entries()) {
      statements.push({
        sql: 'INSERT INTO article_illustrations(article_id,image_id,position) VALUES (?,?,?)',
        params: [article.id, id, index],
      });
    }
  }
  if (idsChangedOrder(previous.articles, next.articles)) {
    for (const [position, article] of next.articles.entries()) {
      statements.push({
        sql: 'UPDATE articles SET position = ? WHERE id = ?',
        params: [position, article.id],
      });
    }
  }

  const prevSeries = new Map(previous.series.map((item) => [item.id, item]));
  const nextSeries = new Map(next.series.map((item) => [item.id, item]));
  for (const old of previous.series) {
    if (nextSeries.has(old.id)) continue;
    addDeleteChildren(statements, 'series_articles', 'series_id', old.id);
    addDeleteChildren(statements, 'series_authors', 'series_id', old.id);
    addDeleteChildren(statements, 'series_tags', 'series_id', old.id);
    addDeleteChildren(statements, 'series_illustrations', 'series_id', old.id);
    statements.push({ sql: 'DELETE FROM series WHERE id = ?', params: [old.id] });
  }
  for (const [position, series] of next.series.entries()) {
    const before = prevSeries.get(series.id);
    if (before && stableStringify(before) === stableStringify(series)) continue;
    statements.push({
      sql: 'INSERT INTO series(position,id,title,summary,status,cover_image_id,source_url,created_at,updated_at,illustration_ids_present,auto_fill_fields) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET position=excluded.position, title=excluded.title, summary=excluded.summary, status=excluded.status, cover_image_id=excluded.cover_image_id, source_url=excluded.source_url, created_at=excluded.created_at, updated_at=excluded.updated_at, illustration_ids_present=excluded.illustration_ids_present, auto_fill_fields=excluded.auto_fill_fields',
      params: [
        position,
        series.id,
        series.title,
        series.summary,
        series.status,
        series.coverImageId ?? null,
        series.sourceUrl ?? null,
        series.createdAt,
        series.updatedAt,
        series.illustrationImageIds !== undefined ? 1 : 0,
        JSON.stringify(series.autoFillFields ?? []),
      ],
    });
    addDeleteChildren(statements, 'series_articles', 'series_id', series.id);
    addDeleteChildren(statements, 'series_authors', 'series_id', series.id);
    addDeleteChildren(statements, 'series_tags', 'series_id', series.id);
    addDeleteChildren(statements, 'series_illustrations', 'series_id', series.id);
    for (const [index, id] of series.articleIds.entries()) {
      statements.push({
        sql: 'INSERT INTO series_articles(series_id,article_id,position) VALUES (?,?,?)',
        params: [series.id, id, index],
      });
    }
    for (const [index, id] of (series.illustrationImageIds ?? []).entries()) {
      statements.push({
        sql: 'INSERT INTO series_illustrations(series_id,image_id,position) VALUES (?,?,?)',
        params: [series.id, id, index],
      });
    }
    for (const [index, id] of series.authorIds.entries()) {
      statements.push({
        sql: 'INSERT INTO series_authors(series_id,author_id,role,position) VALUES (?,?,?,?)',
        params: [series.id, id, 'author', index],
      });
    }
    for (const [index, id] of series.translatorIds.entries()) {
      statements.push({
        sql: 'INSERT INTO series_authors(series_id,author_id,role,position) VALUES (?,?,?,?)',
        params: [series.id, id, 'translator', index],
      });
    }
    for (const [index, id] of series.characterTagIds.entries()) {
      statements.push({
        sql: 'INSERT INTO series_tags(series_id,tag_id,category,position) VALUES (?,?,?,?)',
        params: [series.id, id, 'character', index],
      });
    }
    for (const [index, id] of series.plotTagIds.entries()) {
      statements.push({
        sql: 'INSERT INTO series_tags(series_id,tag_id,category,position) VALUES (?,?,?,?)',
        params: [series.id, id, 'plot', index],
      });
    }
  }
  if (idsChangedOrder(previous.series, next.series)) {
    for (const [position, series] of next.series.entries()) {
      statements.push({
        sql: 'UPDATE series SET position = ? WHERE id = ?',
        params: [position, series.id],
      });
    }
  }

  if (stableStringify(previous.featured) !== stableStringify(next.featured)) {
    statements.push({ sql: 'DELETE FROM featured_recommendations' });
    statements.push({ sql: 'DELETE FROM featured' });
    for (const [position, entry] of next.featured.entries()) {
      statements.push({
        sql: 'INSERT INTO featured(position,target_type,target_id,updated_at) VALUES (?,?,?,?)',
        params: [position, entry.targetType, entry.targetId, entry.updatedAt ?? null],
      });
      for (const [index, recommendation] of entry.recommendations.entries()) {
        statements.push({
          sql: 'INSERT INTO featured_recommendations(target_type,target_id,position,author,text) VALUES (?,?,?,?,?)',
          params: [
            entry.targetType,
            entry.targetId,
            index,
            recommendation.author ?? null,
            recommendation.text,
          ],
        });
      }
    }
  }

  if (stableStringify(previous.credits) !== stableStringify(next.credits)) {
    statements.push({ sql: 'DELETE FROM credits' });
    for (const [position, entry] of next.credits.entries()) {
      statements.push({
        sql: 'INSERT INTO credits(position,name,role,link,note) VALUES (?,?,?,?,?)',
        params: [position, entry.name, entry.role ?? null, entry.link ?? null, entry.note ?? null],
      });
    }
  }

  statements.push({
    sql: 'UPDATE manifest SET schema_version=?, database_id=?, name=?, version=?, updated_at=?, source_url=?, description=?, counts_json=? WHERE id=1',
    params: [
      next.manifest.schemaVersion,
      next.manifest.databaseId,
      next.manifest.name,
      next.manifest.version,
      next.manifest.updatedAt,
      next.manifest.sourceUrl ?? null,
      next.manifest.description ?? null,
      JSON.stringify(next.manifest.counts),
    ],
  });

  return statements;
}

/** 一次编辑的差异写入：必须是单个事务（design §9.5）。 */
export async function saveDatabase(
  platform: Platform,
  dir: string,
  previous: RawDatabase,
  next: RawDatabase,
): Promise<void> {
  await platform.sql.batch(dbPathOf(platform, dir), databaseDiffStatements(previous, next));
}

const INSERT_IMAGE_BLOB =
  'INSERT INTO images(position,id,file,kind,caption,mime,byte_size,updated_at,data) ' +
  'VALUES ((SELECT COALESCE(MAX(position), -1) + 1 FROM images),?,?,?,?,?,?,?,?) ' +
  'ON CONFLICT(id) DO UPDATE SET file=excluded.file, kind=excluded.kind, caption=excluded.caption, ' +
  'mime=excluded.mime, byte_size=excluded.byte_size, updated_at=excluded.updated_at, data=excluded.data';

/** 编辑器写入图片 BLOB；元数据随后由 saveDatabase 的差异事务补齐。 */
export async function writeImageBlob(
  platform: Platform,
  dir: string,
  image: ImageAsset,
  bytes: Uint8Array,
): Promise<void> {
  await platform.sql.writeBlob(
    dbPathOf(platform, dir),
    INSERT_IMAGE_BLOB,
    [
      image.id,
      image.file,
      image.kind,
      image.caption ?? null,
      mimeOf(image.file),
      bytes.byteLength,
      image.updatedAt ?? null,
    ],
    bytes,
  );
}

/** 导出/合并读取图片 BLOB；行不存在或 data 为 NULL 时返回 null。 */
export async function readImageBlob(
  platform: Platform,
  dir: string,
  imageId: string,
): Promise<Uint8Array | null> {
  return platform.sql.readBlob(
    dbPathOf(platform, dir),
    'SELECT data FROM images WHERE id = ? AND data IS NOT NULL',
    [imageId],
  );
}

/** 导出时把图片 BLOB 直接落成 .tpr 里的文件，避免大图经过 JS。 */
export async function readImageBlobToFile(
  platform: Platform,
  dir: string,
  imageId: string,
  targetPath: string,
): Promise<boolean> {
  return platform.sql.readBlobToFile(
    dbPathOf(platform, dir),
    'SELECT data FROM images WHERE id = ? AND data IS NOT NULL',
    [imageId],
    targetPath,
  );
}

/** 读取所有已知字节数的图片大小（用于孤儿图片扫描释放空间估算）。 */
export async function readImageByteSizes(
  platform: Platform,
  dir: string,
): Promise<Map<string, number>> {
  const rows = await platform.sql.query(
    dbPathOf(platform, dir),
    'SELECT id, COALESCE(byte_size, length(data)) AS bytes FROM images',
  );
  const sizes = new Map<string, number>();
  for (const row of rows) {
    const raw = row.bytes;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      sizes.set(rowText(row, 'id'), raw);
    }
  }
  return sizes;
}
