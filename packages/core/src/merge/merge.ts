/**
 * 多库合并（design §10）：纯函数部分。
 *
 * 规则一句话：按 id 归并，`updatedAt` 新者胜；时间戳相同但内容（含正文）不同才是冲突，
 * 默认保留 base，等用户裁决；图片比较字节哈希，不同绝不自动换图。
 *
 * 合并结果用"裁决草稿"表示（`MergeDraft`）：预览时草稿就等于按时间戳自动合并的结果，
 * 用户裁决后再由 `applyConflicts` 把选中的实体换成 incoming 版本并重算全部派生信息。
 * 这样预览、统计、悬空提示与最终提交用的永远是同一份草稿。
 */
import type { CreditsEntry, FeaturedEntry, Issue } from '@tpr/schema';
import type { DBSnapshot } from '../db/snapshot.js';

export type CollectionKey =
  | 'authors'
  | 'tags'
  | 'articles'
  | 'series'
  | 'images'
  | 'featured'
  | 'credits';

export interface Conflict {
  conflictId: string;
  collection: CollectionKey;
  id: string;
  /**
   * `missing-timestamp-different-content`：恰好一侧没有 `updatedAt`（导入/导出链路没写），
   * 无法按时间判定新旧，必须交给用户裁决，不能静默保留本地。
   */
  kind:
    | 'same-time-different-content'
    | 'missing-timestamp-different-content'
    | 'binary-different'
    | 'order-different'
    | 'note-different';
  baseLabel: string;
  incomingLabel: string;
  fields: string[];
  /** 两侧原始时间戳（缺失时不出现），界面据此显示「本库 … ｜ 对方：无记录」。 */
  baseUpdatedAt?: string;
  incomingUpdatedAt?: string;
}

export type DuplicateReason = 'name' | 'title' | 'sourceUrl' | 'contentHash';

export interface Duplicate {
  collection: 'authors' | 'tags' | 'articles' | 'series';
  ids: string[];
  normalizedName: string;
  /** 触发疑似重复的原因列表（如 ['title', 'sourceUrl', 'contentHash']）。 */
  reasons?: DuplicateReason[];
  /** 按实体 ID 映射的可读标题/名称，便于界面直接展示。 */
  labels?: Record<string, string>;
  /** 仅来自本次待合并包（本地基线中不存在）的新增 ID，可勾选跳过导入。 */
  incomingOnlyIds?: string[];
  /** 本地基线中已存在的 ID。 */
  baseIds?: string[];
}

export interface FindDuplicatesOptions {
  /** 文章 ID → 正文 SHA-256 哈希映射（用于检测同正文不同 ID 的文章）。 */
  articleContentHashes?: ReadonlyMap<string, string>;
  /** 本地基线快照中已存在的文章 ID 集合。 */
  baseArticleIds?: ReadonlySet<string>;
  /** 本地基线快照中已存在的系列 ID 集合。 */
  baseSeriesIds?: ReadonlySet<string>;
}

export interface SkipIncomingSelection {
  /** 维护者勾选跳过导入的新增文章 ID（仅对本地基线不存在的新增文章生效）。 */
  articleIds?: ReadonlySet<string> | readonly string[];
  /** 维护者勾选跳过导入的新增系列 ID（仅对本地基线不存在的新增系列生效）。 */
  seriesIds?: ReadonlySet<string> | readonly string[];
}

export interface ApplyMergeOptions {
  /** 合并前勾选跳过的疑似重复新增项（不写入目标库）。 */
  skipIncoming?: SkipIncomingSelection;
}

export interface MergeReport {
  base: { databaseId: string; name: string; version: string };
  incoming: { databaseId: string; name: string; version: string };
  added: Record<CollectionKey, number>;
  updated: Record<CollectionKey, number>;
  kept: Record<CollectionKey, number>;
  conflicts: Conflict[];
  /** 合并后仍然解析不了的引用（随裁决实时重算）。 */
  dangling: Issue[];
  possibleDuplicates: Duplicate[];
  /** 读入对方包时跳过的实体等告警（schema 解析失败、缺图等）。 */
  warnings: string[];
}

export type Decision = 'keep-base' | 'take-incoming';

export interface MergeSide {
  snapshot: DBSnapshot;
  /** 图片文件字节的 sha256；没有该 id 时返回 null（只应发生在悬空引用上）；没有字节也是 null。 */
  hashImage(id: string): Promise<string | null>;
  /** 正文的 sha256；null 表示读不到正文。合法空正文有真实的哈希。 */
  hashArticleContent?(id: string): Promise<string | null>;
  /** 归一化出的内联正文（旧包把正文写进文章 JSON），裁决取用时优先用它。 */
  content?: ReadonlyMap<string, string>;
  /** 读包时跳过的实体等告警，会汇总进合并报告。 */
  warnings?: string[];
}

export interface MergeSources {
  /** 合并结果里这些文章的正文来自 incoming（新增、被更新或裁决为采用对方）。 */
  articleContent: Set<string>;
  /** 合并结果里这些图片的文件字节来自 incoming。 */
  imageBytes: Set<string>;
}

export interface MergeResult {
  merged: DBSnapshot;
  report: MergeReport;
  sources: MergeSources;
  /** 未裁决的合并草稿；`applyConflicts` 需要它来落地用户裁决。 */
  draft: MergeDraft;
}

const COLLECTIONS: CollectionKey[] = [
  'authors',
  'tags',
  'articles',
  'series',
  'images',
  'featured',
  'credits',
];

const emptyCounts = (): Record<CollectionKey, number> => ({
  authors: 0,
  tags: 0,
  articles: 0,
  series: 0,
  images: 0,
  featured: 0,
  credits: 0,
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** 缺失/非法时间戳按"最旧"参与比较，避免 undefined 混进字符串比较。 */
function stampOf(value: string | undefined): string {
  return value && ISO_DATE.test(value) ? value : '';
}

/**
 * 规范化序列化：丢弃 `updatedAt`，并按 key 排序。
 * 两个包可能是用不同工具导出的，同一实体在 JSON 里的键序会不同（实测 1127 的 content 在 authorIds 前），
 * 直接用 `JSON.stringify` 比较会把内容相同的实体判成差异。
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (key === 'updatedAt') continue;
      out[key] = canonicalize(source[key]);
    }
    return out;
  }
  return value;
}

export function deepEqualIgnoringUpdatedAt(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
}

function changedFields(a: object, b: object, extra: readonly string[] = []): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const fields: string[] = [];
  for (const key of keys) {
    if (key === 'updatedAt' || key === 'content') continue;
    const left = canonicalize((a as Record<string, unknown>)[key]);
    const right = canonicalize((b as Record<string, unknown>)[key]);
    if (JSON.stringify(left) !== JSON.stringify(right)) fields.push(key);
  }
  for (const key of extra) if (!fields.includes(key)) fields.push(key);
  return fields.sort();
}

function labelOf(collection: CollectionKey, entity: unknown): string {
  const value = entity as {
    title?: string;
    name?: string;
    canonicalName?: string;
    id?: string;
  } | null;
  if (!value) return '';
  if (collection === 'authors') return value.canonicalName ?? value.id ?? '';
  return value.title ?? value.name ?? value.id ?? '';
}

/** 鸣谢没有 id：用序列化的 name/role/link 三元组当稳定键。 */
export function creditKey(entry: Pick<CreditsEntry, 'name' | 'role' | 'link'>): string {
  return JSON.stringify([entry.name, entry.role ?? null, entry.link ?? null]);
}

export function featuredKey(entry: Pick<FeaturedEntry, 'targetType' | 'targetId'>): string {
  return `${entry.targetType}:${entry.targetId}`;
}

/** 一条冲突的裁决内容：选中 take-incoming 时写入合并结果的实体。 */
export interface MergedEntity {
  collection: CollectionKey;
  id: string;
  /** 完整实体：替换时整条覆盖（含空数组表示的清空绑定）。 */
  value: unknown;
  /** 图片专用：对方包里的文件名。 */
  file?: string;
}

/** 合并草稿：自动合并出来的候选结果 + 每条冲突的候选与回退值。 */
export interface MergeDraft {
  base: DBSnapshot['manifest'];
  baseSnapshot: DBSnapshot;
  incomingSnapshot: DBSnapshot;
  authors: DBSnapshot['authors'];
  tags: DBSnapshot['tags'];
  articles: DBSnapshot['articles'];
  series: DBSnapshot['series'];
  images: DBSnapshot['images'];
  featured: FeaturedEntry[];
  credits: CreditsEntry[];
  sources: MergeSources;
  counts: {
    added: Record<CollectionKey, number>;
    updated: Record<CollectionKey, number>;
    kept: Record<CollectionKey, number>;
  };
  /** 未裁决的冲突（已裁决为 keep-base 的会从这里移除）。 */
  conflicts: Conflict[];
  /** conflictId → 选中 take-incoming 时写入的实体。 */
  resolutions: Map<string, MergedEntity>;
  /** conflictId → 冲突期间 base 侧的实体（回退用）。 */
  baseValues: Map<string, unknown>;
  /** 文章 ID → 合并后有效正文的 SHA-256（用于检测不同 ID 同正文的疑似重复文章）。 */
  articleContentHashes?: Map<string, string>;
}

/** 冲突里出现的正文差异需要正文来源；读不到正文时给可定位的错误。 */
export class MergeSourceError extends Error {
  constructor(
    message: string,
    readonly entity: { collection: CollectionKey; id: string; label: string },
  ) {
    super(message);
    this.name = 'MergeSourceError';
  }
}

/** 冲突里带上两侧原始时间戳（只带存在的），界面据此显示「本库 … ｜ 对方：无记录」。 */
function timestampFields(
  base: { updatedAt?: string | undefined },
  incoming: { updatedAt?: string | undefined },
): { baseUpdatedAt?: string; incomingUpdatedAt?: string } {
  return {
    ...(base.updatedAt ? { baseUpdatedAt: base.updatedAt } : {}),
    ...(incoming.updatedAt ? { incomingUpdatedAt: incoming.updatedAt } : {}),
  };
}

/** 作者/标签/文章/系列共用：较新胜出，同时间戳内容不同则冲突（默认保留 base）。 */
function mergeEntityCollection<T extends { id: string; updatedAt?: string | undefined }>(
  collection: CollectionKey,
  baseItems: T[],
  incomingItems: T[],
  draft: MergeDraft,
  sources: Set<string>,
  contentDiffers: (id: string) => boolean = () => false,
): T[] {
  const baseMap = new Map(baseItems.map((item) => [item.id, item]));
  const incomingMap = new Map(incomingItems.map((item) => [item.id, item]));
  const result: T[] = [];
  // 只有文章带正文；作者/标签/系列只需要各自的实体行
  const usesContent = collection === 'articles';
  const markSource = (id: string): void => {
    if (usesContent) sources.add(id);
  };

  for (const [id, baseItem] of baseMap) {
    const incomingItem = incomingMap.get(id);
    if (!incomingItem) {
      draft.counts.kept[collection] += 1;
      result.push(baseItem);
      continue;
    }
    const baseAt = stampOf(baseItem.updatedAt);
    const incomingAt = stampOf(incomingItem.updatedAt);
    const contentDiff = contentDiffers(id);
    const differs = contentDiff || !deepEqualIgnoringUpdatedAt(baseItem, incomingItem);
    // 冲突一律默认保留 base，等用户裁决
    const recordConflict = (kind: Conflict['kind']): void => {
      const conflictId = `${collection}:${id}`;
      draft.conflicts.push({
        conflictId,
        collection,
        id,
        kind,
        baseLabel: labelOf(collection, baseItem),
        incomingLabel: labelOf(collection, incomingItem),
        fields: changedFields(baseItem, incomingItem, contentDiff ? ['content'] : []),
        ...timestampFields(baseItem, incomingItem),
      });
      draft.resolutions.set(conflictId, { collection, id, value: structuredClone(incomingItem) });
      draft.baseValues.set(conflictId, baseItem);
      draft.counts.kept[collection] += 1;
      result.push(baseItem);
    };

    if (incomingAt > baseAt) {
      draft.counts.updated[collection] += 1;
      result.push(incomingItem);
      markSource(id);
    } else if (incomingAt < baseAt) {
      // 对方没有修改时间、内容又不同：无法判定新旧，交给用户裁决（否则对方的改名会被静默丢掉）
      if (!incomingAt && differs) recordConflict('missing-timestamp-different-content');
      else {
        draft.counts.kept[collection] += 1;
        result.push(baseItem);
      }
    } else if (!differs) {
      draft.counts.kept[collection] += 1;
      result.push(baseItem);
    } else {
      recordConflict('same-time-different-content');
    }
  }

  for (const [id, incomingItem] of incomingMap) {
    if (baseMap.has(id)) continue;
    draft.counts.added[collection] += 1;
    markSource(id);
    result.push(incomingItem);
  }
  return result;
}

function replaceImage(list: DBSnapshot['images'], image: DBSnapshot['images'][number]): void {
  const index = list.findIndex((item) => item.id === image.id);
  if (index >= 0) list[index] = image;
  else list.push(image);
}

/**
 * 图片：字节不同必须显式裁决；字节相同（或一侧没有字节）时按实体时间戳规则处理元数据。
 * 新图片一律带走对方字节。
 */
async function mergeImages(
  base: MergeSide,
  incoming: MergeSide,
  draft: MergeDraft,
): Promise<DBSnapshot['images']> {
  const baseMap = new Map(base.snapshot.images.map((image) => [image.id, image]));
  const result: DBSnapshot['images'] = [...base.snapshot.images];
  const sources = draft.sources.imageBytes;

  const conflict = (
    id: string,
    kind: Conflict['kind'],
    fields: string[],
    existing: DBSnapshot['images'][number],
    image: DBSnapshot['images'][number],
  ): void => {
    const conflictId = `images:${id}`;
    draft.conflicts.push({
      conflictId,
      collection: 'images',
      id,
      kind,
      baseLabel: existing.caption ?? existing.file,
      incomingLabel: image.caption ?? image.file,
      fields,
      ...timestampFields(existing, image),
    });
    draft.resolutions.set(conflictId, {
      collection: 'images',
      id,
      value: structuredClone(image),
      file: image.file,
    });
    draft.baseValues.set(conflictId, existing);
    draft.counts.kept.images += 1;
  };

  for (const image of incoming.snapshot.images) {
    const existing = baseMap.get(image.id);
    if (!existing) {
      draft.counts.added.images += 1;
      sources.add(image.id);
      result.push(image);
      continue;
    }
    const [baseHash, incomingHash] = await Promise.all([
      base.hashImage(image.id),
      incoming.hashImage(image.id),
    ]);
    if (baseHash && incomingHash && baseHash !== incomingHash) {
      // 字节不同：绝不自动换图
      conflict(image.id, 'binary-different', ['file', 'updatedAt'], existing, image);
      continue;
    }
    const baseAt = stampOf(existing.updatedAt);
    const incomingAt = stampOf(image.updatedAt);
    const differs = !deepEqualIgnoringUpdatedAt(existing, image);
    if (incomingAt > baseAt) {
      draft.counts.updated.images += 1;
      replaceImage(result, image);
      if (incomingHash) sources.add(image.id);
    } else if (!differs) {
      draft.counts.kept.images += 1;
    } else if (incomingAt < baseAt) {
      // 对方没有修改时间、元数据又不同：交给用户裁决，不能静默保留本地
      if (!incomingAt)
        conflict(
          image.id,
          'missing-timestamp-different-content',
          changedFields(existing, image),
          existing,
          image,
        );
      else draft.counts.kept.images += 1;
    } else if (baseHash && incomingHash) {
      // 字节相同、元数据同时间戳不同：普通实体规则
      conflict(
        image.id,
        'same-time-different-content',
        changedFields(existing, image),
        existing,
        image,
      );
    } else {
      // 至少一侧没有字节可比：只有时间戳能证明谁更新，否则交给用户裁决
      conflict(image.id, 'binary-different', ['file', 'updatedAt'], existing, image);
    }
  }
  return result;
}

/** 精选：按 targetType + targetId 合并推荐语（并集保序），updatedAt 取较新者。 */
function mergeFeatured(
  baseEntries: FeaturedEntry[],
  incomingEntries: FeaturedEntry[],
  draft: MergeDraft,
): FeaturedEntry[] {
  const result = baseEntries.map((entry) => ({
    ...entry,
    recommendations: entry.recommendations.map((item) => ({ ...item })),
  }));
  const index = new Map(result.map((entry) => [featuredKey(entry), entry]));

  for (const entry of incomingEntries) {
    const key = featuredKey(entry);
    const existing = index.get(key);
    if (!existing) {
      const copy = {
        ...entry,
        recommendations: entry.recommendations.map((item) => ({ ...item })),
      };
      result.push(copy);
      index.set(key, copy);
      draft.counts.added.featured += 1;
      continue;
    }
    let changed = false;
    const seen = new Set(
      existing.recommendations.map((item) => `${item.author ?? ''}\u0000${item.text}`),
    );
    for (const item of entry.recommendations) {
      const itemKey = `${item.author ?? ''}\u0000${item.text}`;
      if (seen.has(itemKey)) continue;
      seen.add(itemKey);
      existing.recommendations.push({ ...item });
      changed = true;
    }
    if (stampOf(entry.updatedAt) > stampOf(existing.updatedAt)) {
      existing.updatedAt = entry.updatedAt;
      changed = true;
    }
    if (changed) draft.counts.updated.featured += 1;
    else draft.counts.kept.featured += 1;
  }
  return result;
}

/**
 * 鸣谢：键 = 精确 name/role/link。同键只在 note 上有差异时：
 * 一侧为空则补齐，双边非空且不同才生成 credits 冲突。
 */
function mergeCredits(
  baseEntries: CreditsEntry[],
  incomingEntries: CreditsEntry[],
  draft: MergeDraft,
): CreditsEntry[] {
  const result = baseEntries.map((entry) => ({ ...entry }));
  const index = new Map(result.map((entry, position) => [creditKey(entry), position]));

  for (const entry of incomingEntries) {
    const key = creditKey(entry);
    const position = index.get(key);
    if (position === undefined) {
      result.push({ ...entry });
      index.set(key, result.length - 1);
      draft.counts.added.credits += 1;
      continue;
    }
    const existing = result[position] as CreditsEntry;
    const baseNote = existing.note?.trim() ? existing.note : undefined;
    const incomingNote = entry.note?.trim() ? entry.note : undefined;
    if (!incomingNote || baseNote === incomingNote) {
      draft.counts.kept.credits += 1;
      continue;
    }
    if (!baseNote) {
      existing.note = incomingNote;
      draft.counts.updated.credits += 1;
      continue;
    }
    const conflictId = `credits:${key}`;
    const label = (item: CreditsEntry): string =>
      `${item.name}${item.role ? `（${item.role}）` : ''}`;
    draft.conflicts.push({
      conflictId,
      collection: 'credits',
      id: key,
      kind: 'note-different',
      baseLabel: label(existing),
      incomingLabel: label(entry),
      fields: ['note'],
    });
    draft.resolutions.set(conflictId, { collection: 'credits', id: key, value: { ...entry } });
    draft.baseValues.set(conflictId, { ...existing });
    draft.counts.kept.credits += 1;
  }
  return result;
}

/** 找一个集合在当前草稿里的数组（map 复用）。 */
function arrayOf(draft: MergeDraft, collection: CollectionKey): unknown[] {
  switch (collection) {
    case 'authors':
      return draft.authors;
    case 'tags':
      return draft.tags;
    case 'articles':
      return draft.articles;
    case 'series':
      return draft.series;
    case 'images':
      return draft.images;
    case 'featured':
      return draft.featured;
    case 'credits':
      return draft.credits;
  }
}

function idOfEntity(collection: CollectionKey, entity: unknown): string {
  if (collection === 'credits') return creditKey(entity as CreditsEntry);
  if (collection === 'featured') return featuredKey(entity as FeaturedEntry);
  return (entity as { id: string }).id;
}

/** 用实体覆盖草稿里的同 id 项；不存在时追加（保证裁决结果总能落地）。 */
function replaceEntity(draft: MergeDraft, collection: CollectionKey, entity: unknown): void {
  const list = arrayOf(draft, collection);
  const id = idOfEntity(collection, entity);
  const index = list.findIndex((item) => idOfEntity(collection, item) === id);
  if (index >= 0) list[index] = entity;
  else list.push(entity);
}

/**
 * 系列：id 相同就走普通实体规则，但要先让文章列表自洽。
 * 合并后一篇文章的 seriesId 只可能指向一个系列，所以系列里的 articleIds 必须只保留
 * 「确实属于本系列」的文章——否则 validate 会报 E_SERIES_ORDER。
 */
function mergeSeries(
  base: MergeSide,
  incoming: MergeSide,
  draft: MergeDraft,
  sources: Set<string>,
): DBSnapshot['series'] {
  const owner = new Map<string, string>();
  for (const series of base.snapshot.series)
    for (const id of series.articleIds) owner.set(id, series.id);
  for (const series of incoming.snapshot.series)
    for (const id of series.articleIds) owner.set(id, series.id);

  const coherent = (series: DBSnapshot['series'][number]): DBSnapshot['series'][number] => ({
    ...series,
    articleIds: series.articleIds.filter((id) => owner.get(id) === series.id),
  });
  const baseItems = base.snapshot.series.map(coherent);
  const incomingItems = incoming.snapshot.series.map(coherent);
  return mergeEntityCollection('series', baseItems, incomingItems, draft, sources);
}

/** 文章正文是否不同：只有元数据一致时才值得比正文。 */
async function contentDiffersFor(
  articleId: string,
  baseItem: object,
  incomingItem: object,
  base: MergeSide,
  incoming: MergeSide,
): Promise<boolean> {
  if (!deepEqualIgnoringUpdatedAt(baseItem, incomingItem)) return true;
  if (!base.hashArticleContent || !incoming.hashArticleContent) return false;
  const [a, b] = await Promise.all([
    base.hashArticleContent(articleId),
    incoming.hashArticleContent(articleId),
  ]);
  // 一侧没有正文（读不到或没提供）就不算"内容不同"：不能凭缺失判定冲突。
  if (a === null || b === null) return false;
  return a !== b;
}

/**
 * 合并 base 与 incoming：
 * 1. 逐个集合归并（较新胜出），图片按字节放最后；
 * 2. 重算统计、maps 与悬空引用，形成可提交的合并结果。
 */
export async function mergeDatabases(base: MergeSide, incoming: MergeSide): Promise<MergeResult> {
  const counts = { added: emptyCounts(), updated: emptyCounts(), kept: emptyCounts() };
  const draft: MergeDraft = {
    base: structuredClone(base.snapshot.manifest),
    baseSnapshot: base.snapshot,
    incomingSnapshot: incoming.snapshot,
    authors: [],
    tags: [],
    articles: [],
    series: [],
    images: [],
    featured: [],
    credits: [],
    sources: {
      articleContent: new Set(),
      imageBytes: new Set(),
    },
    counts,
    conflicts: [],
    resolutions: new Map(),
    baseValues: new Map(),
  };

  draft.authors = mergeEntityCollection(
    'authors',
    base.snapshot.authors,
    incoming.snapshot.authors,
    draft,
    draft.sources.articleContent,
  );
  draft.tags = mergeEntityCollection(
    'tags',
    base.snapshot.tags,
    incoming.snapshot.tags,
    draft,
    draft.sources.articleContent,
  );
  draft.series = mergeSeries(base, incoming, draft, draft.sources.articleContent);

  // 文章先判元数据，同时间戳时才比正文
  const contentDiffers = new Set<string>();
  const incomingArticles = new Map(incoming.snapshot.articles.map((item) => [item.id, item]));
  for (const article of base.snapshot.articles) {
    const other = incomingArticles.get(article.id);
    if (!other) continue;
    if (stampOf(article.updatedAt) !== stampOf(other.updatedAt)) continue;
    if (await contentDiffersFor(article.id, article, other, base, incoming)) {
      contentDiffers.add(article.id);
    }
  }
  draft.articles = mergeEntityCollection(
    'articles',
    base.snapshot.articles,
    incoming.snapshot.articles,
    draft,
    draft.sources.articleContent,
    (id) => contentDiffers.has(id),
  );

  draft.images = await mergeImages(base, incoming, draft);
  draft.featured = mergeFeatured(base.snapshot.featured, incoming.snapshot.featured, draft);
  draft.credits = mergeCredits(base.snapshot.credits, incoming.snapshot.credits, draft);

  // 收集文章正文哈希用于检测「不同 ID 但正文相同」的疑似重复文章
  if (base.hashArticleContent || incoming.hashArticleContent) {
    const hashes = new Map<string, string>();
    await Promise.all(
      draft.articles.map(async (article) => {
        const useIncoming = draft.sources.articleContent.has(article.id);
        const hash = useIncoming
          ? ((await incoming.hashArticleContent?.(article.id)) ?? null)
          : ((await base.hashArticleContent?.(article.id)) ?? null);
        if (hash) hashes.set(article.id, hash);
      }),
    );
    draft.articleContentHashes = hashes;
  }

  return materialize(draft, base, incoming);
}

function mapOf<T extends { id: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

/** 按草稿重算 maps、悬空引用与疑似重复，产出最终快照与报告。 */
export function materialize(
  draft: MergeDraft,
  base?: MergeSide,
  incoming?: MergeSide,
): MergeResult {
  const merged: DBSnapshot = {
    manifest: { ...draft.base },
    authors: draft.authors,
    tags: draft.tags,
    articles: draft.articles,
    series: draft.series,
    images: draft.images,
    featured: draft.featured,
    credits: draft.credits,
    maps: {
      authors: mapOf(draft.authors),
      tags: mapOf(draft.tags),
      images: mapOf(draft.images),
      articles: mapOf(draft.articles),
      series: mapOf(draft.series),
    },
  };

  const summaryOf = (snapshot: DBSnapshot): MergeReport['base'] => ({
    databaseId: snapshot.manifest.databaseId,
    name: snapshot.manifest.name,
    version: snapshot.manifest.version,
  });

  const baseArticleIds = new Set(draft.baseSnapshot.articles.map((article) => article.id));
  const baseSeriesIds = new Set(draft.baseSnapshot.series.map((series) => series.id));

  const report: MergeReport = {
    base: summaryOf(draft.baseSnapshot),
    incoming: summaryOf(draft.incomingSnapshot),
    added: draft.counts.added,
    updated: draft.counts.updated,
    kept: draft.counts.kept,
    conflicts: [...draft.conflicts],
    dangling: findDangling(merged),
    possibleDuplicates: findDuplicates(merged, {
      ...(draft.articleContentHashes ? { articleContentHashes: draft.articleContentHashes } : {}),
      baseArticleIds,
      baseSeriesIds,
    }),
    warnings: [...(base?.warnings ?? []), ...(incoming?.warnings ?? [])],
  };
  return { merged, report, sources: draft.sources, draft };
}

/**
/**
 * 合并后的悬空引用清单：作者、译者、标签、系列/文章互相引用、插图与封面、精选目标。
 * 合并只按 id 归并、不替用户改写引用，所以这里只报告，不修复；
 * code 与校验器（@tpr/schema validate）保持一致，方便界面共用文案。
 */
export function findDangling(snapshot: DBSnapshot): Issue[] {
  const issues: Issue[] = [];
  const { authors, tags, images, articles, series } = snapshot.maps;
  const push = (
    code: string,
    entity: Issue['entity'],
    entityId: string,
    field: string,
    message: string,
  ): void => {
    issues.push({ code, severity: 'warning', entity, entityId, field, message });
  };

  for (const article of snapshot.articles) {
    for (const id of article.authorIds ?? []) {
      if (!authors.has(id))
        push('W_DANGLING_AUTHOR', 'article', article.id, 'authorIds', `作者引用「${id}」不存在`);
    }
    for (const id of article.translatorIds ?? []) {
      if (!authors.has(id))
        push(
          'W_DANGLING_AUTHOR',
          'article',
          article.id,
          'translatorIds',
          `译者引用「${id}」不存在`,
        );
    }
    for (const [field, ids] of [
      ['characterTagIds', article.characterTagIds ?? []],
      ['plotTagIds', article.plotTagIds ?? []],
    ] as const) {
      for (const id of ids) {
        if (!tags.has(id))
          push('W_DANGLING_TAG', 'article', article.id, field, `标签引用「${id}」不存在`);
      }
    }
    if (article.seriesId && !series.has(article.seriesId)) {
      push(
        'W_DANGLING_SERIES',
        'article',
        article.id,
        'seriesId',
        `所属系列「${article.seriesId}」不存在`,
      );
    }
  }

  for (const item of snapshot.series) {
    for (const id of item.articleIds) {
      if (!articles.has(id))
        push(
          'E_SERIES_ORDER',
          'series',
          item.id,
          'articleIds',
          `系列文章列表引用了不存在的文章「${id}」`,
        );
    }
    for (const id of item.authorIds ?? []) {
      if (!authors.has(id))
        push('W_DANGLING_AUTHOR', 'series', item.id, 'authorIds', `作者引用「${id}」不存在`);
    }
    for (const id of item.translatorIds ?? []) {
      if (!authors.has(id))
        push('W_DANGLING_AUTHOR', 'series', item.id, 'translatorIds', `译者引用「${id}」不存在`);
    }
    for (const [field, ids] of [
      ['characterTagIds', item.characterTagIds ?? []],
      ['plotTagIds', item.plotTagIds ?? []],
    ] as const) {
      for (const id of ids) {
        if (!tags.has(id))
          push('W_DANGLING_TAG', 'series', item.id, field, `标签引用「${id}」不存在`);
      }
    }
  }

  // 插图与封面：与校验器一样按 id 去重报告
  const referencedImages = new Set<string>();
  for (const article of snapshot.articles) {
    for (const id of [article.coverImageId, ...(article.illustrationImageIds ?? [])]) {
      if (id) referencedImages.add(id);
    }
  }
  for (const item of snapshot.series) {
    for (const id of [item.coverImageId, ...(item.illustrationImageIds ?? [])]) {
      if (id) referencedImages.add(id);
    }
  }
  for (const id of referencedImages) {
    if (!images.has(id)) push('W_DANGLING_IMAGE', 'image', id, 'id', `图片引用「${id}」不存在`);
  }

  for (const entry of snapshot.featured) {
    const exists =
      entry.targetType === 'article' ? articles.has(entry.targetId) : series.has(entry.targetId);
    if (!exists) {
      const kind = entry.targetType === 'article' ? '文章' : '系列';
      push(
        'W_DANGLING_FEATURED',
        'featured',
        entry.targetId,
        'targetId',
        `精选条目指向的${kind}「${entry.targetId}」不存在`,
      );
    }
  }
  return issues;
}

const EMPTY_CONTENT_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function normalizeTextKey(raw: string): string {
  return raw.trim().normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
}

function normalizeSourceUrl(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.host.toLowerCase();
    const pathname = parsed.pathname.replace(/\/+$/u, '') || '/';
    return `${protocol}//${host}${pathname}${parsed.search}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/u, '');
  }
}

/**
 * 疑似重复检测：
 * - 作者 / 标签：归一化名称相同但 ID 不同；
 * - 文章：不同 ID 但归一化标题相同，或 sourceUrl 相同，或正文 SHA-256 哈希相同；
 * - 系列：不同 ID 但归一化标题相同，或 sourceUrl 相同。
 * 合并不会自动去重，只产出结构化清单供维护者查看或跳过导入。
 */
export function findDuplicates(
  snapshot: DBSnapshot,
  options: FindDuplicatesOptions = {},
): Duplicate[] {
  const groups: Duplicate[] = [];

  const scanSimple = (
    collection: 'authors' | 'tags',
    items: { id: string; name: string }[],
  ): void => {
    const buckets = new Map<string, string[]>();
    const labelById = new Map<string, string>();
    for (const item of items) {
      labelById.set(item.id, item.name);
      const key = normalizeTextKey(item.name);
      if (!key) continue;
      const list = buckets.get(key);
      if (list) list.push(item.id);
      else buckets.set(key, [item.id]);
    }
    for (const [normalizedName, ids] of buckets) {
      if (ids.length > 1) {
        const labels: Record<string, string> = {};
        for (const id of ids) labels[id] = labelById.get(id) ?? id;
        groups.push({ collection, ids, normalizedName, reasons: ['name'], labels });
      }
    }
  };

  scanSimple(
    'authors',
    snapshot.authors.map((author) => ({ id: author.id, name: author.canonicalName })),
  );
  scanSimple('tags', snapshot.tags);

  const scanRich = (
    collection: 'articles' | 'series',
    items: ReadonlyArray<{ id: string; title: string; sourceUrl?: string | undefined }>,
    baseIdsSet: ReadonlySet<string> | undefined,
    contentHashes?: ReadonlyMap<string, string>,
  ): void => {
    const labelById = new Map<string, string>();
    const titleBuckets = new Map<string, string[]>();
    const urlBuckets = new Map<string, string[]>();
    const hashBuckets = new Map<string, string[]>();

    const pushBucket = (map: Map<string, string[]>, key: string, id: string): void => {
      if (!key) return;
      const list = map.get(key);
      if (list) list.push(id);
      else map.set(key, [id]);
    };

    for (const item of items) {
      labelById.set(item.id, item.title);
      pushBucket(titleBuckets, normalizeTextKey(item.title), item.id);
      pushBucket(urlBuckets, normalizeSourceUrl(item.sourceUrl), item.id);
      if (contentHashes) {
        const hash = contentHashes.get(item.id);
        if (hash && hash !== EMPTY_CONTENT_SHA256) {
          pushBucket(hashBuckets, hash, item.id);
        }
      }
    }

    // 同一组 ID 同时命中多种规则（如标题 + sourceUrl + 正文哈希）时合并为一条记录
    const mergedByIds = new Map<
      string,
      { ids: string[]; reasons: DuplicateReason[]; normalizedName: string }
    >();

    const collect = (
      buckets: Map<string, string[]>,
      reason: DuplicateReason,
      formatKey: (key: string) => string,
    ): void => {
      for (const [rawKey, ids] of buckets) {
        if (ids.length <= 1) continue;
        const uniqueIds = [...new Set(ids)];
        if (uniqueIds.length <= 1) continue;
        const signature = [...uniqueIds].sort().join('\u0000');
        const existing = mergedByIds.get(signature);
        if (existing) {
          if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
        } else {
          mergedByIds.set(signature, {
            ids: uniqueIds,
            reasons: [reason],
            normalizedName: formatKey(rawKey),
          });
        }
      }
    };

    collect(titleBuckets, 'title', (key) => key);
    collect(urlBuckets, 'sourceUrl', (key) => key);
    collect(hashBuckets, 'contentHash', (key) => `sha256:${key.slice(0, 12)}`);

    for (const entry of mergedByIds.values()) {
      const labels: Record<string, string> = {};
      for (const id of entry.ids) labels[id] = labelById.get(id) ?? id;
      const dup: Duplicate = {
        collection,
        ids: entry.ids,
        normalizedName: entry.normalizedName,
        reasons: entry.reasons,
        labels,
      };
      if (baseIdsSet) {
        dup.baseIds = entry.ids.filter((id) => baseIdsSet.has(id));
        dup.incomingOnlyIds = entry.ids.filter((id) => !baseIdsSet.has(id));
      }
      groups.push(dup);
    }
  };

  scanRich('articles', snapshot.articles, options.baseArticleIds, options.articleContentHashes);
  scanRich('series', snapshot.series, options.baseSeriesIds);

  return groups;
}

export interface AppliedConflicts {
  report: MergeReport;
  merged: DBSnapshot;
  sources: MergeSources;
  /** 实际按「采用对方」落地的冲突 id。 */
  appliedIds: string[];
  appliedConflicts: number;
}

function toIdSet(input?: ReadonlySet<string> | readonly string[]): Set<string> {
  if (!input) return new Set();
  return input instanceof Set ? new Set(input) : new Set(input);
}

/**
 * 把用户的裁决写进草稿并重算派生信息。
 * 选中 take-incoming 的实体整条替换（含空数组表示的清空绑定、图片的文件名与时间戳）；
 * 选 keep-base 的恢复成 base 侧实体；
 * 若指定了 `options.skipIncoming`，将对应的新增文章/系列从合并结果中剔除（不写入目标库）。
 *
 * 每个裁决都作用在合并前的原始草稿上，所以可以重复调用（换裁决不会叠加副作用）。
 */
export function applyConflicts(
  draft: MergeDraft,
  decisions: Readonly<Record<string, Decision>>,
  options?: ApplyMergeOptions,
): AppliedConflicts {
  const appliedIds: string[] = [];

  for (const conflict of draft.conflicts) {
    const decision: Decision = decisions[conflict.conflictId] ?? 'keep-base';
    const resolution = draft.resolutions.get(conflict.conflictId);
    const baseValue = draft.baseValues.get(conflict.conflictId);
    if (decision === 'take-incoming') {
      if (!resolution) {
        throw new MergeSourceError(`无法采用对方版本：冲突「${conflict.conflictId}」缺少来源数据`, {
          collection: conflict.collection,
          id: conflict.id,
          label: conflict.incomingLabel,
        });
      }
      replaceEntity(draft, conflict.collection, structuredClone(resolution.value));
      if (conflict.collection === 'articles') draft.sources.articleContent.add(conflict.id);
      if (conflict.collection === 'images') draft.sources.imageBytes.add(conflict.id);
      appliedIds.push(conflict.conflictId);
    } else if (baseValue !== undefined) {
      replaceEntity(draft, conflict.collection, structuredClone(baseValue));
    }
  }

  // 跳过维护者勾选的疑似重复新增文章/系列（仅对本地基线中不存在的新增项生效）
  const skipArticleIds = toIdSet(options?.skipIncoming?.articleIds);
  const skipSeriesIds = toIdSet(options?.skipIncoming?.seriesIds);
  if (skipArticleIds.size > 0 || skipSeriesIds.size > 0) {
    const baseArticleIds = new Set(draft.baseSnapshot.articles.map((item) => item.id));
    const baseSeriesIds = new Set(draft.baseSnapshot.series.map((item) => item.id));
    const baseFeaturedKeys = new Set(draft.baseSnapshot.featured.map((item) => featuredKey(item)));

    const removedArticles = new Set<string>();
    if (skipArticleIds.size > 0) {
      const nextArticles: DBSnapshot['articles'] = [];
      for (const article of draft.articles) {
        if (skipArticleIds.has(article.id) && !baseArticleIds.has(article.id)) {
          removedArticles.add(article.id);
          draft.sources.articleContent.delete(article.id);
          draft.articleContentHashes?.delete(article.id);
          continue;
        }
        nextArticles.push(article);
      }
      draft.articles = nextArticles;
      if (removedArticles.size > 0) {
        draft.counts.added.articles = Math.max(
          0,
          draft.counts.added.articles - removedArticles.size,
        );
      }
    }

    const removedSeries = new Set<string>();
    if (skipSeriesIds.size > 0) {
      const nextSeries: DBSnapshot['series'] = [];
      for (const series of draft.series) {
        if (skipSeriesIds.has(series.id) && !baseSeriesIds.has(series.id)) {
          removedSeries.add(series.id);
          continue;
        }
        nextSeries.push(series);
      }
      draft.series = nextSeries;
      if (removedSeries.size > 0) {
        draft.counts.added.series = Math.max(0, draft.counts.added.series - removedSeries.size);
      }
    }

    // 同步清理系列目录里指向已跳过文章的条目，避免产生 E_SERIES_ORDER
    if (removedArticles.size > 0) {
      draft.series = draft.series.map((series) =>
        series.articleIds.some((id) => removedArticles.has(id))
          ? { ...series, articleIds: series.articleIds.filter((id) => !removedArticles.has(id)) }
          : series,
      );
    }

    // 同步清理仅来自 incoming 的精选条目，避免指向已跳过文章/系列产生悬空推荐
    if (removedArticles.size > 0 || removedSeries.size > 0) {
      let removedFeatured = 0;
      draft.featured = draft.featured.filter((entry) => {
        if (baseFeaturedKeys.has(featuredKey(entry))) return true;
        const skipped =
          (entry.targetType === 'article' && removedArticles.has(entry.targetId)) ||
          (entry.targetType === 'series' && removedSeries.has(entry.targetId));
        if (skipped) removedFeatured += 1;
        return !skipped;
      });
      if (removedFeatured > 0) {
        draft.counts.added.featured = Math.max(0, draft.counts.added.featured - removedFeatured);
      }
    }
  }

  draft.conflicts = [];
  const merged = materialize(draft);
  return { ...merged, appliedIds, appliedConflicts: appliedIds.length };
}
