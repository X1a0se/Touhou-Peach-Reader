/**
 * 多库合并（design §10）：纯函数部分。
 *
 * 规则一句话：按 id 归并，`updatedAt` 新者胜；时间戳相同但内容（含正文）不同才是冲突，
 * 默认保留 base，等用户裁决；图片比较字节哈希，不同绝不自动换图。
 *
 * 标签与作者支持无损别名并集与两阶段跨 ID 智能归并；系列目录在合并与跳过重复后保持双向自洽。
 * `applyConflicts` 为纯函数：始终在草稿副本上运算，不原地修改入参 `draft`。
 */
import {
  type Author,
  type CreditsEntry,
  type FeaturedEntry,
  type Issue,
  normalizeName,
  type Tag,
} from '@tpr/schema';
import type { DBSnapshot } from '../db/snapshot.js';
import {
  type AmbiguousAliasMatch,
  coalesceAuthorEntities,
  coalesceTagEntities,
} from '../db/tag-merge.js';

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

export type DuplicateReason = 'name' | 'title' | 'sourceUrl' | 'contentHash' | 'author';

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
  /** 是否默认勾选跳过导入（仅非空正文一致的文章或同名同源系列为 true）。 */
  defaultSkip?: boolean;
  /** 当跳过重复系列时，未跳过的新增章节自动并入的本地系列 ID。 */
  mergeIntoBaseId?: string;
}

export interface FindDuplicatesOptions {
  /** 文章 ID → 正文 SHA-256 哈希映射（用于检测同正文不同 ID 的文章）。 */
  articleContentHashes?: ReadonlyMap<string, string>;
  /** 本地基线快照中已存在的文章 ID 集合。 */
  baseArticleIds?: ReadonlySet<string>;
  /** 本地基线快照中已存在的系列 ID 集合。 */
  baseSeriesIds?: ReadonlySet<string>;
  /** 空白正文（trim 后为空）的文章 ID 集合，不参与正文哈希判重。 */
  blankContentArticleIds?: ReadonlySet<string>;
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
  /** 读入对方包时跳过的实体等告警（schema 解析失败、缺图、缺正文、归并歧义等）。 */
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
  /** trim 后为空的正文 ID 集合（纯图贴等），避免空白正文哈希互相撞车。 */
  blankArticleIds?: ReadonlySet<string>;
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

/** 可选数组字段：undefined 与 [] 视为等价，消除 SQLite 与 JSON 往返幽灵差异。 */
const OPTIONAL_ARRAY_KEYS = new Set(['aliases', 'illustrationImageIds']);

/** 缺失/非法时间戳按"最旧"参与比较，避免 undefined 混进字符串比较。 */
function stampOf(value: string | undefined): string {
  return value && ISO_DATE.test(value) ? value : '';
}

function maxTimestamp(a: string | undefined, b: string | undefined): string | undefined {
  const sa = stampOf(a);
  const sb = stampOf(b);
  if (sb > sa) return b;
  if (sa > sb) return a;
  return a ?? b;
}

/**
 * 规范化序列化：丢弃 `updatedAt`，将可选数组字段的 `undefined` 与 `[]` 归一化，并按 key 排序。
 * 两个包可能是用不同工具导出的，同一实体在 JSON 里的键序会不同，
 * 直接用 `JSON.stringify` 比较会把内容相同的实体判成差异。
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (key === 'updatedAt') continue;
      const raw = source[key];
      if (OPTIONAL_ARRAY_KEYS.has(key)) {
        if (raw === undefined || (Array.isArray(raw) && raw.length === 0)) continue;
      } else if (raw === undefined) {
        continue;
      }
      out[key] = canonicalize(raw);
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
    let rawLeft = (a as Record<string, unknown>)[key];
    let rawRight = (b as Record<string, unknown>)[key];
    if (OPTIONAL_ARRAY_KEYS.has(key)) {
      if (rawLeft === undefined) rawLeft = [];
      if (rawRight === undefined) rawRight = [];
    }
    const left = canonicalize(rawLeft);
    const right = canonicalize(rawRight);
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
  /** 本地基线文章 ID → 正文 SHA-256（用于声明式统计重算与裁决切换）。 */
  baseArticleContentHashes?: Map<string, string>;
  /** 导入包文章 ID → 正文 SHA-256（用于裁决切换时同步哈希）。 */
  incomingArticleContentHashes?: Map<string, string>;
  /** trim 后为空的文章 ID 集合（不参与正文哈希判重）。 */
  blankContentArticleIds?: Set<string>;
  /** 合并阶段收集到的告警（含读包告警、缺正文、标签/作者归并歧义等）。 */
  warnings?: string[];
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

function mergeAliasUnion(
  primaryName: string,
  first: readonly string[] | undefined,
  second: readonly string[] | undefined,
  extra: readonly string[] = [],
): string[] {
  const seen = new Set<string>();
  const normPrimary = normalizeName(primaryName);
  if (normPrimary) seen.add(normPrimary);
  const out: string[] = [];
  for (const list of [first ?? [], second ?? [], extra]) {
    for (const raw of list) {
      const trimmed = raw.trim();
      const norm = normalizeName(trimmed);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push(trimmed);
    }
  }
  return out;
}

function withOptionalAliases<T extends { aliases?: string[] | undefined }>(
  entity: T,
  aliases: string[],
  hadAliasesField: boolean,
): T {
  const copy = { ...entity };
  if (aliases.length > 0) {
    copy.aliases = aliases;
  } else if (hadAliasesField) {
    copy.aliases = [];
  } else {
    delete copy.aliases;
  }
  return copy;
}

/**
 * 同 ID 标签无损合并：
 * - 同主名（归一化后相等）：直接取两侧 aliases 归一化去重并集，绝不因一方无别名冲掉已有别名，
 *   也不因同时间戳/缺时间戳产生仅别名的假冲突；
 * - 异主名但一侧主名已在另一侧 aliases 中：采用规范主名 + 别名并集；
 * - 两侧主名均不在对方 aliases 中且时间戳相同/缺失时才产生 Conflict，且所有路径均保留非冲突别名。
 */
function mergeTagsCollection(baseItems: Tag[], incomingItems: Tag[], draft: MergeDraft): Tag[] {
  const baseMap = new Map(baseItems.map((item) => [item.id, item]));
  const incomingMap = new Map(incomingItems.map((item) => [item.id, item]));
  const result: Tag[] = [];

  for (const [id, baseItem] of baseMap) {
    const incomingItem = incomingMap.get(id);
    if (!incomingItem) {
      result.push(baseItem);
      continue;
    }

    const baseAt = stampOf(baseItem.updatedAt);
    const incomingAt = stampOf(incomingItem.updatedAt);
    const hadAliasesField = baseItem.aliases !== undefined || incomingItem.aliases !== undefined;
    const sameCategory = baseItem.category === incomingItem.category;
    const normBaseName = normalizeName(baseItem.name);
    const normIncomingName = normalizeName(incomingItem.name);

    if (sameCategory && normBaseName === normIncomingName) {
      const winner = incomingAt > baseAt ? incomingItem : baseItem;
      const mergedAliases = mergeAliasUnion(winner.name, baseItem.aliases, incomingItem.aliases);
      const updatedAt = maxTimestamp(baseItem.updatedAt, incomingItem.updatedAt);
      const mergedTag = withOptionalAliases(
        {
          ...winner,
          ...(updatedAt !== undefined ? { updatedAt } : {}),
        },
        mergedAliases,
        hadAliasesField,
      );
      result.push(mergedTag);
      continue;
    }

    if (sameCategory) {
      const baseAliasesNorm = new Set((baseItem.aliases ?? []).map((a) => normalizeName(a)));
      const incomingAliasesNorm = new Set(
        (incomingItem.aliases ?? []).map((a) => normalizeName(a)),
      );
      const baseInIncoming = incomingAliasesNorm.has(normBaseName);
      const incomingInBase = baseAliasesNorm.has(normIncomingName);

      if (baseInIncoming && !incomingInBase) {
        const mergedAliases = mergeAliasUnion(
          incomingItem.name,
          incomingItem.aliases,
          baseItem.aliases,
          [baseItem.name],
        );
        const updatedAt = maxTimestamp(baseItem.updatedAt, incomingItem.updatedAt);
        result.push(
          withOptionalAliases(
            { ...incomingItem, ...(updatedAt !== undefined ? { updatedAt } : {}) },
            mergedAliases,
            hadAliasesField,
          ),
        );
        continue;
      }

      if (incomingInBase && !baseInIncoming) {
        const mergedAliases = mergeAliasUnion(
          baseItem.name,
          baseItem.aliases,
          incomingItem.aliases,
          [incomingItem.name],
        );
        const updatedAt = maxTimestamp(baseItem.updatedAt, incomingItem.updatedAt);
        result.push(
          withOptionalAliases(
            { ...baseItem, ...(updatedAt !== undefined ? { updatedAt } : {}) },
            mergedAliases,
            hadAliasesField,
          ),
        );
        continue;
      }
    }

    // 真实主名或分类差异：按时间戳胜出，或进入冲突，任何路径均保留非冲突别名并集
    const incomingWithAliases = withOptionalAliases(
      incomingItem,
      mergeAliasUnion(incomingItem.name, incomingItem.aliases, baseItem.aliases),
      hadAliasesField,
    );
    const baseWithAliases = withOptionalAliases(
      baseItem,
      mergeAliasUnion(baseItem.name, baseItem.aliases, incomingItem.aliases),
      hadAliasesField,
    );

    const recordConflict = (kind: Conflict['kind']): void => {
      const conflictId = `tags:${id}`;
      draft.conflicts.push({
        conflictId,
        collection: 'tags',
        id,
        kind,
        baseLabel: baseItem.name,
        incomingLabel: incomingItem.name,
        fields: changedFields(baseItem, incomingItem),
        ...timestampFields(baseItem, incomingItem),
      });
      draft.resolutions.set(conflictId, {
        collection: 'tags',
        id,
        value: structuredClone(incomingWithAliases),
      });
      draft.baseValues.set(conflictId, structuredClone(baseWithAliases));
      result.push(baseItem);
    };

    if (incomingAt > baseAt) {
      result.push(incomingWithAliases);
    } else if (incomingAt < baseAt) {
      if (!incomingAt) recordConflict('missing-timestamp-different-content');
      else result.push(baseWithAliases);
    } else {
      recordConflict('same-time-different-content');
    }
  }

  for (const [id, incomingItem] of incomingMap) {
    if (baseMap.has(id)) continue;
    result.push(incomingItem);
  }
  return result;
}

/**
 * 同 ID 作者无损合并：
 * - `aliases` 始终取去重并集；
 * - `notes` 与 `sourceUrl` 做空字段互补（一侧为空另一侧非空时保留非空值）；
 * - 仅在主名或两侧均非空的异值 `notes`/`sourceUrl` 无法按时间戳决出胜负时才产生 Conflict。
 */
function mergeAuthorsCollection(
  baseItems: Author[],
  incomingItems: Author[],
  draft: MergeDraft,
): Author[] {
  const baseMap = new Map(baseItems.map((item) => [item.id, item]));
  const incomingMap = new Map(incomingItems.map((item) => [item.id, item]));
  const result: Author[] = [];

  for (const [id, baseItem] of baseMap) {
    const incomingItem = incomingMap.get(id);
    if (!incomingItem) {
      result.push(baseItem);
      continue;
    }

    const baseAt = stampOf(baseItem.updatedAt);
    const incomingAt = stampOf(incomingItem.updatedAt);
    const hadAliasesField = baseItem.aliases !== undefined || incomingItem.aliases !== undefined;

    const baseNotes = baseItem.notes?.trim() ?? '';
    const incomingNotes = incomingItem.notes?.trim() ?? '';
    const notesConflict = Boolean(baseNotes && incomingNotes && baseNotes !== incomingNotes);
    const complementedNotes = !notesConflict
      ? baseNotes
        ? baseItem.notes
        : incomingNotes
          ? incomingItem.notes
          : baseItem.notes
      : undefined;

    const baseUrl = baseItem.sourceUrl?.trim() ?? '';
    const incomingUrl = incomingItem.sourceUrl?.trim() ?? '';
    const urlConflict = Boolean(baseUrl && incomingUrl && baseUrl !== incomingUrl);
    const complementedUrl = !urlConflict
      ? baseUrl
        ? baseItem.sourceUrl
        : incomingUrl
          ? incomingItem.sourceUrl
          : baseItem.sourceUrl
      : undefined;

    const normBaseName = normalizeName(baseItem.canonicalName);
    const normIncomingName = normalizeName(incomingItem.canonicalName);
    let resolvedName: string | undefined;
    let extraAliases: string[] = [];

    if (normBaseName === normIncomingName) {
      resolvedName = incomingAt > baseAt ? incomingItem.canonicalName : baseItem.canonicalName;
    } else {
      const baseAliasesNorm = new Set((baseItem.aliases ?? []).map((a) => normalizeName(a)));
      const incomingAliasesNorm = new Set(
        (incomingItem.aliases ?? []).map((a) => normalizeName(a)),
      );
      const baseInIncoming = incomingAliasesNorm.has(normBaseName);
      const incomingInBase = baseAliasesNorm.has(normIncomingName);
      if (baseInIncoming && !incomingInBase) {
        resolvedName = incomingItem.canonicalName;
        extraAliases = [baseItem.canonicalName];
      } else if (incomingInBase && !baseInIncoming) {
        resolvedName = baseItem.canonicalName;
        extraAliases = [incomingItem.canonicalName];
      }
    }

    const nameConflict = resolvedName === undefined;

    const buildMerged = (
      primary: Author,
      other: Author,
      nameOverride?: string,
      keepPrimaryTimestamp = false,
    ): Author => {
      const finalName = nameOverride ?? primary.canonicalName;
      const mergedAliases = mergeAliasUnion(
        finalName,
        primary.aliases,
        other.aliases,
        extraAliases,
      );
      const finalNotes = notesConflict ? primary.notes : complementedNotes;
      const finalUrl = urlConflict ? primary.sourceUrl : complementedUrl;
      const updatedAt = keepPrimaryTimestamp
        ? primary.updatedAt
        : maxTimestamp(baseItem.updatedAt, incomingItem.updatedAt);

      const next: Author = {
        ...primary,
        canonicalName: finalName,
      };
      if (finalNotes !== undefined) next.notes = finalNotes;
      else delete next.notes;
      if (finalUrl !== undefined) next.sourceUrl = finalUrl;
      else delete next.sourceUrl;
      if (updatedAt !== undefined) next.updatedAt = updatedAt;
      else delete next.updatedAt;
      return withOptionalAliases(next, mergedAliases, hadAliasesField);
    };

    if (!nameConflict && !notesConflict && !urlConflict) {
      const primary = incomingAt > baseAt ? incomingItem : baseItem;
      const other = primary === incomingItem ? baseItem : incomingItem;
      result.push(buildMerged(primary, other, resolvedName));
      continue;
    }

    const incomingCandidate = buildMerged(incomingItem, baseItem, undefined, true);
    const baseCandidate = buildMerged(baseItem, incomingItem, undefined, true);

    const conflictFields: string[] = [];
    if (nameConflict) conflictFields.push('canonicalName');
    if (notesConflict) conflictFields.push('notes');
    if (urlConflict) conflictFields.push('sourceUrl');
    const fields =
      conflictFields.length > 0 ? conflictFields.sort() : changedFields(baseItem, incomingItem);

    const recordConflict = (kind: Conflict['kind']): void => {
      const conflictId = `authors:${id}`;
      draft.conflicts.push({
        conflictId,
        collection: 'authors',
        id,
        kind,
        baseLabel: baseItem.canonicalName,
        incomingLabel: incomingItem.canonicalName,
        fields,
        ...timestampFields(baseItem, incomingItem),
      });
      draft.resolutions.set(conflictId, {
        collection: 'authors',
        id,
        value: structuredClone(incomingCandidate),
      });
      draft.baseValues.set(conflictId, structuredClone(baseCandidate));
      result.push(baseItem);
    };

    if (incomingAt > baseAt) {
      result.push(incomingCandidate);
    } else if (incomingAt < baseAt) {
      if (!incomingAt) recordConflict('missing-timestamp-different-content');
      else result.push(baseCandidate);
    } else {
      recordConflict('same-time-different-content');
    }
  }

  for (const [id, incomingItem] of incomingMap) {
    if (baseMap.has(id)) continue;
    result.push(incomingItem);
  }
  return result;
}

/** 通用集合（文章/系列）：较新胜出，同时间戳内容不同则冲突（默认保留 base）。 */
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
  const usesContent = collection === 'articles';
  const markSource = (id: string): void => {
    if (usesContent) sources.add(id);
  };

  for (const [id, baseItem] of baseMap) {
    const incomingItem = incomingMap.get(id);
    if (!incomingItem) {
      result.push(baseItem);
      continue;
    }
    const baseAt = stampOf(baseItem.updatedAt);
    const incomingAt = stampOf(incomingItem.updatedAt);
    const contentDiff = contentDiffers(id);
    const differs = contentDiff || !deepEqualIgnoringUpdatedAt(baseItem, incomingItem);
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
      draft.baseValues.set(conflictId, structuredClone(baseItem));
      result.push(baseItem);
    };

    if (incomingAt > baseAt) {
      result.push(incomingItem);
      markSource(id);
    } else if (incomingAt < baseAt) {
      if (!incomingAt && differs) recordConflict('missing-timestamp-different-content');
      else result.push(baseItem);
    } else if (!differs) {
      result.push(baseItem);
    } else {
      recordConflict('same-time-different-content');
    }
  }

  for (const [id, incomingItem] of incomingMap) {
    if (baseMap.has(id)) continue;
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
    draft.baseValues.set(conflictId, structuredClone(existing));
  };

  for (const image of incoming.snapshot.images) {
    const existing = baseMap.get(image.id);
    if (!existing) {
      sources.add(image.id);
      result.push(image);
      continue;
    }
    const [baseHash, incomingHash] = await Promise.all([
      base.hashImage(image.id),
      incoming.hashImage(image.id),
    ]);
    if (baseHash && incomingHash && baseHash !== incomingHash) {
      conflict(image.id, 'binary-different', ['file', 'updatedAt'], existing, image);
      continue;
    }
    const baseAt = stampOf(existing.updatedAt);
    const incomingAt = stampOf(image.updatedAt);
    const differs = !deepEqualIgnoringUpdatedAt(existing, image);
    if (incomingAt > baseAt) {
      replaceImage(result, image);
      if (incomingHash) sources.add(image.id);
    } else if (!differs) {
      // unchanged
    } else if (incomingAt < baseAt) {
      if (!incomingAt)
        conflict(
          image.id,
          'missing-timestamp-different-content',
          changedFields(existing, image),
          existing,
          image,
        );
    } else if (baseHash && incomingHash) {
      conflict(
        image.id,
        'same-time-different-content',
        changedFields(existing, image),
        existing,
        image,
      );
    } else {
      conflict(image.id, 'binary-different', ['file', 'updatedAt'], existing, image);
    }
  }
  return result;
}

/** 精选：按 targetType + targetId 合并推荐语（并集保序），updatedAt 取较新者。 */
function mergeFeatured(
  baseEntries: FeaturedEntry[],
  incomingEntries: FeaturedEntry[],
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
      continue;
    }
    const seen = new Set(
      existing.recommendations.map((item) => `${item.author ?? ''}\u0000${item.text}`),
    );
    for (const item of entry.recommendations) {
      const itemKey = `${item.author ?? ''}\u0000${item.text}`;
      if (seen.has(itemKey)) continue;
      seen.add(itemKey);
      existing.recommendations.push({ ...item });
    }
    if (stampOf(entry.updatedAt) > stampOf(existing.updatedAt)) {
      existing.updatedAt = entry.updatedAt;
    }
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
      continue;
    }
    const existing = result[position] as CreditsEntry;
    const baseNote = existing.note?.trim() ? existing.note : undefined;
    const incomingNote = entry.note?.trim() ? entry.note : undefined;
    if (!incomingNote || baseNote === incomingNote) {
      continue;
    }
    if (!baseNote) {
      existing.note = incomingNote;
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
  }
  return result;
}

/** 找一个集合在当前工作对象里的数组。 */
function arrayOf(
  target: Pick<
    MergeDraft,
    'authors' | 'tags' | 'articles' | 'series' | 'images' | 'featured' | 'credits'
  >,
  collection: CollectionKey,
): unknown[] {
  switch (collection) {
    case 'authors':
      return target.authors;
    case 'tags':
      return target.tags;
    case 'articles':
      return target.articles;
    case 'series':
      return target.series;
    case 'images':
      return target.images;
    case 'featured':
      return target.featured;
    case 'credits':
      return target.credits;
  }
}

function idOfEntity(collection: CollectionKey, entity: unknown): string {
  if (collection === 'credits') return creditKey(entity as CreditsEntry);
  if (collection === 'featured') return featuredKey(entity as FeaturedEntry);
  return (entity as { id: string }).id;
}

/** 用实体覆盖集合里的同 id 项；不存在时追加。 */
function replaceEntity(
  target: Pick<
    MergeDraft,
    'authors' | 'tags' | 'articles' | 'series' | 'images' | 'featured' | 'credits'
  >,
  collection: CollectionKey,
  entity: unknown,
): void {
  const list = arrayOf(target, collection);
  const id = idOfEntity(collection, entity);
  const index = list.findIndex((item) => idOfEntity(collection, item) === id);
  if (index >= 0) list[index] = entity;
  else list.push(entity);
}

function mergeOrderedArticleIds(
  primary: readonly string[],
  secondary: readonly string[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of primary) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  for (const id of secondary) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * 系列：同 ID 系列合并时，两侧 `articleIds` 按胜出方顺序优先 + 另一方独有章节保序追加合并；
 * 最终由 `reconcileSeriesAndArticles` 保障与文章 `seriesId` 双向自洽。
 */
function mergeSeries(
  base: MergeSide,
  incoming: MergeSide,
  draft: MergeDraft,
  sources: Set<string>,
): DBSnapshot['series'] {
  const baseMap = new Map(base.snapshot.series.map((s) => [s.id, s]));
  const incomingMap = new Map(incoming.snapshot.series.map((s) => [s.id, s]));
  const merged = mergeEntityCollection(
    'series',
    base.snapshot.series,
    incoming.snapshot.series,
    draft,
    sources,
  );

  // 对同 ID 系列，合并两侧 articleIds（胜出方顺序优先 + 另一方独有章节保序追加）
  return merged.map((item) => {
    const baseItem = baseMap.get(item.id);
    const incomingItem = incomingMap.get(item.id);
    if (!baseItem || !incomingItem) return { ...item, articleIds: [...item.articleIds] };
    const isIncomingWinner = stampOf(incomingItem.updatedAt) > stampOf(baseItem.updatedAt);
    const combinedIds = isIncomingWinner
      ? mergeOrderedArticleIds(incomingItem.articleIds, baseItem.articleIds)
      : mergeOrderedArticleIds(baseItem.articleIds, incomingItem.articleIds);
    return { ...item, articleIds: combinedIds };
  });
}

/**
 * 系列与文章双向自洽收尾：
 * 1. 所有 `article.seriesId` 指向当前存在系列 S 的文章，保证 `article.type = 'series-entry'`
 *    且 `article.id` 包含于唯一 `S.articleIds` 中（缺失则追加至末尾）；
 * 2. 所有 `S.articleIds` 仅保留实际存在且 `article.seriesId === S.id` 的不重复文章
 *    （根绝 `E_SERIES_ORDER` 与 `W_SERIES_MEMBERSHIP` / `E_ARTICLE_IN_MULTIPLE_SERIES`）。
 */
export function reconcileSeriesAndArticles(
  articles: DBSnapshot['articles'],
  series: DBSnapshot['series'],
): { articles: DBSnapshot['articles']; series: DBSnapshot['series'] } {
  const existingSeriesIds = new Set(series.map((item) => item.id));
  const nextArticles = articles.map((article) => {
    if (
      article.seriesId &&
      existingSeriesIds.has(article.seriesId) &&
      article.type !== 'series-entry'
    ) {
      return { ...article, type: 'series-entry' as const };
    }
    return article;
  });

  const articleById = new Map(nextArticles.map((article) => [article.id, article]));

  // 第一步：过滤每个系列中不存在或不再属于该系列的文章并去重
  const nextSeries = series.map((item) => {
    const seen = new Set<string>();
    const filtered: string[] = [];
    for (const id of item.articleIds) {
      if (seen.has(id)) continue;
      const article = articleById.get(id);
      if (!article || article.seriesId !== item.id) continue;
      seen.add(id);
      filtered.push(id);
    }
    return { ...item, articleIds: filtered };
  });

  // 第二步：补齐指向已存在系列但尚未列入该系列 articleIds 的文章
  const seriesById = new Map(nextSeries.map((item) => [item.id, item]));
  for (const article of nextArticles) {
    if (!article.seriesId) continue;
    const owner = seriesById.get(article.seriesId);
    if (!owner) continue;
    if (!owner.articleIds.includes(article.id)) {
      owner.articleIds.push(article.id);
    }
  }

  return { articles: nextArticles, series: nextSeries };
}

/** 声明式统计重算：由最终快照与本地基线快照直接推导 added / updated / kept。 */
function computeMergeCounts(
  baseSnapshot: DBSnapshot,
  merged: Pick<
    MergeDraft,
    'authors' | 'tags' | 'articles' | 'series' | 'images' | 'featured' | 'credits' | 'sources'
  >,
  baseArticleContentHashes?: ReadonlyMap<string, string>,
  mergedArticleContentHashes?: ReadonlyMap<string, string>,
): {
  added: Record<CollectionKey, number>;
  updated: Record<CollectionKey, number>;
  kept: Record<CollectionKey, number>;
} {
  const added = emptyCounts();
  const updated = emptyCounts();
  const kept = emptyCounts();

  const tallySimple = <T extends { id: string }>(
    col: 'authors' | 'tags' | 'series',
    baseList: readonly T[],
    mergedList: readonly T[],
  ): void => {
    const baseMap = new Map(baseList.map((item) => [item.id, item]));
    for (const item of mergedList) {
      const baseItem = baseMap.get(item.id);
      if (!baseItem) {
        added[col] += 1;
      } else if (!deepEqualIgnoringUpdatedAt(baseItem, item)) {
        updated[col] += 1;
      } else {
        kept[col] += 1;
      }
    }
  };

  tallySimple('authors', baseSnapshot.authors, merged.authors);
  tallySimple('tags', baseSnapshot.tags, merged.tags);
  tallySimple('series', baseSnapshot.series, merged.series);

  // articles: 除元数据外还考虑正文变化
  const baseArticles = new Map(baseSnapshot.articles.map((item) => [item.id, item]));
  for (const article of merged.articles) {
    const baseItem = baseArticles.get(article.id);
    if (!baseItem) {
      added.articles += 1;
      continue;
    }
    const metaChanged = !deepEqualIgnoringUpdatedAt(baseItem, article);
    let bodyChanged = false;
    if (merged.sources.articleContent.has(article.id)) {
      const baseHash = baseArticleContentHashes?.get(article.id);
      const mergedHash = mergedArticleContentHashes?.get(article.id);
      if (baseHash && mergedHash) bodyChanged = baseHash !== mergedHash;
      else bodyChanged = true;
    }
    if (metaChanged || bodyChanged) updated.articles += 1;
    else kept.articles += 1;
  }

  // images: 元数据变化或字节来源切换为 incoming
  const baseImages = new Map(baseSnapshot.images.map((item) => [item.id, item]));
  for (const image of merged.images) {
    const baseItem = baseImages.get(image.id);
    if (!baseItem) {
      added.images += 1;
    } else if (
      !deepEqualIgnoringUpdatedAt(baseItem, image) ||
      merged.sources.imageBytes.has(image.id)
    ) {
      updated.images += 1;
    } else {
      kept.images += 1;
    }
  }

  // featured
  const baseFeatured = new Map(baseSnapshot.featured.map((item) => [featuredKey(item), item]));
  for (const entry of merged.featured) {
    const baseItem = baseFeatured.get(featuredKey(entry));
    if (!baseItem) {
      added.featured += 1;
    } else if (!deepEqualIgnoringUpdatedAt(baseItem, entry)) {
      updated.featured += 1;
    } else {
      kept.featured += 1;
    }
  }

  // credits
  const baseCredits = new Map(baseSnapshot.credits.map((item) => [creditKey(item), item]));
  for (const entry of merged.credits) {
    const baseItem = baseCredits.get(creditKey(entry));
    if (!baseItem) {
      added.credits += 1;
    } else if (!deepEqualIgnoringUpdatedAt(baseItem, entry)) {
      updated.credits += 1;
    } else {
      kept.credits += 1;
    }
  }

  return { added, updated, kept };
}

function formatAmbiguousWarnings(ambiguous: readonly AmbiguousAliasMatch[]): string[] {
  return ambiguous.map(
    (item) =>
      `${item.collection === 'tags' ? '标签' : '作者'}「${item.sourceName}」同时命中多个候选别名（${item.candidateNames.join('、')}），已保留未自动归并`,
  );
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
  if (a === null || b === null) return false;
  return a !== b;
}

/**
 * 合并 base 与 incoming：
 * 1. 逐个集合按 id 归并（标签/作者别名无损并集与空字段互补）；
 * 2. 两阶段跨 ID 标签与作者智能归并（避开未决冲突 ID）；
 * 3. 系列目录与文章双向自洽；
 * 4. 声明式重算统计、maps、悬空引用与跨库疑似重复。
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
    warnings: [...(base.warnings ?? []), ...(incoming.warnings ?? [])],
  };

  draft.authors = mergeAuthorsCollection(base.snapshot.authors, incoming.snapshot.authors, draft);
  draft.tags = mergeTagsCollection(base.snapshot.tags, incoming.snapshot.tags, draft);
  draft.series = mergeSeries(base, incoming, draft, draft.sources.articleContent);

  // 文章先判元数据，同时间戳或对方缺时间戳时也检查正文差异
  const contentDiffers = new Set<string>();
  const incomingArticles = new Map(incoming.snapshot.articles.map((item) => [item.id, item]));
  for (const article of base.snapshot.articles) {
    const other = incomingArticles.get(article.id);
    if (!other) continue;
    const baseAt = stampOf(article.updatedAt);
    const otherAt = stampOf(other.updatedAt);
    if (baseAt !== otherAt && otherAt !== '') continue;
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
  draft.featured = mergeFeatured(base.snapshot.featured, incoming.snapshot.featured);
  draft.credits = mergeCredits(base.snapshot.credits, incoming.snapshot.credits, draft);

  // 跨 ID 标签与作者两阶段智能归并（避开当前处于未决冲突中的 ID）
  const pinnedTagIds = new Set(
    draft.conflicts.filter((c) => c.collection === 'tags').map((c) => c.id),
  );
  const pinnedAuthorIds = new Set(
    draft.conflicts.filter((c) => c.collection === 'authors').map((c) => c.id),
  );
  const baseTagIds = new Set(base.snapshot.tags.map((t) => t.id));
  const baseAuthorIds = new Set(base.snapshot.authors.map((a) => a.id));

  const tagCoalesced = coalesceTagEntities(draft.tags, draft.articles, draft.series, {
    preferredIds: baseTagIds,
    pinnedIds: pinnedTagIds,
  });
  draft.tags = tagCoalesced.tags;
  draft.articles = tagCoalesced.articles;
  draft.series = tagCoalesced.series;

  const authorCoalesced = coalesceAuthorEntities(draft.authors, draft.articles, draft.series, {
    preferredIds: baseAuthorIds,
    pinnedIds: pinnedAuthorIds,
  });
  draft.authors = authorCoalesced.authors;
  draft.articles = authorCoalesced.articles;
  draft.series = authorCoalesced.series;

  const ambiguousWarnings = formatAmbiguousWarnings([
    ...tagCoalesced.ambiguous,
    ...authorCoalesced.ambiguous,
  ]);
  for (const msg of ambiguousWarnings) {
    if (!draft.warnings?.includes(msg)) draft.warnings?.push(msg);
  }

  // 系列与文章双向自洽
  const reconciled = reconcileSeriesAndArticles(draft.articles, draft.series);
  draft.articles = reconciled.articles;
  draft.series = reconciled.series;

  // 收集正文哈希与空白正文标记
  const blankIds = new Set<string>();
  const isBlankSide = (targetSide: MergeSide, articleId: string): boolean => {
    if (targetSide.blankArticleIds?.has(articleId)) return true;
    const text = targetSide.content?.get(articleId);
    return text !== undefined && text.trim() === '';
  };

  if (base.hashArticleContent || incoming.hashArticleContent) {
    const baseHashes = new Map<string, string>();
    const incomingHashes = new Map<string, string>();
    const effectiveHashes = new Map<string, string>();

    await Promise.all(
      draft.articles.map(async (article) => {
        const useIncoming = draft.sources.articleContent.has(article.id);
        const [bHash, iHash] = await Promise.all([
          base.hashArticleContent ? base.hashArticleContent(article.id) : Promise.resolve(null),
          incoming.hashArticleContent
            ? incoming.hashArticleContent(article.id)
            : Promise.resolve(null),
        ]);
        if (bHash) baseHashes.set(article.id, bHash);
        if (iHash) incomingHashes.set(article.id, iHash);

        const activeHash = useIncoming ? iHash : bHash;
        const activeBlank = useIncoming
          ? isBlankSide(incoming, article.id)
          : isBlankSide(base, article.id);
        if (activeBlank) blankIds.add(article.id);
        if (activeHash) effectiveHashes.set(article.id, activeHash);
      }),
    );

    draft.baseArticleContentHashes = baseHashes;
    draft.incomingArticleContentHashes = incomingHashes;
    draft.articleContentHashes = effectiveHashes;
  }
  if (blankIds.size > 0) draft.blankContentArticleIds = blankIds;

  draft.counts = computeMergeCounts(
    draft.baseSnapshot,
    draft,
    draft.baseArticleContentHashes,
    draft.articleContentHashes,
  );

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

  const warnings: string[] = [];
  for (const msg of [
    ...(draft.warnings ?? []),
    ...(base?.warnings ?? []),
    ...(incoming?.warnings ?? []),
  ]) {
    if (!warnings.includes(msg)) warnings.push(msg);
  }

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
      ...(draft.blankContentArticleIds
        ? { blankContentArticleIds: draft.blankContentArticleIds }
        : {}),
      baseArticleIds,
      baseSeriesIds,
    }),
    warnings,
  };
  return { merged, report, sources: draft.sources, draft };
}

/**
 * 合并后的悬空引用清单：作者、译者、标签、系列/文章互相引用、插图与封面、精选目标。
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
    return `${protocol}//${host}${pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/u, '');
  }
}

function sharesAuthor(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const setA = new Set(a);
  return b.some((id) => setA.has(id));
}

function checkAssociation(
  a: { authorIds: readonly string[]; sourceUrl?: string | undefined },
  b: { authorIds: readonly string[]; sourceUrl?: string | undefined },
): { matched: boolean; commonAuthor: boolean; sameUrl: boolean; bothEmpty: boolean } {
  const commonAuthor = sharesAuthor(a.authorIds, b.authorIds);
  const urlA = normalizeSourceUrl(a.sourceUrl);
  const urlB = normalizeSourceUrl(b.sourceUrl);
  const sameUrl = Boolean(urlA && urlB && urlA === urlB);
  const bothEmpty = a.authorIds.length === 0 && b.authorIds.length === 0 && !urlA && !urlB;
  return {
    matched: commonAuthor || sameUrl || bothEmpty,
    commonAuthor,
    sameUrl,
    bothEmpty,
  };
}

/**
 * 疑似重复检测（跨库精准判重与分级默认跳过）：
 * - 作者 / 标签：归一化名称相同但 ID 不同（同分类）；
 * - 文章：合并模式下严格要求同时包含 base 与 incomingOnly：
 *   1. 非空正文哈希一致 → `defaultSkip: true`；
 *   2. 归一化标题相同 + 系列上下文相容 +（共同作者 / 同出处 / 两侧均无作者与出处）→ 若正文不同则 `defaultSkip: false`；
 *   3. 仅 `sourceUrl` 相同但标题与正文均不同 → 绝不判为重复（放行同贴连载追更与合集贴）。
 * - 系列：合并模式下严格要求同时包含 base 与 incomingOnly：
 *   1. 归一化系列名相同且（共同作者 / 同出处 / 两侧均无作者与出处）→ `defaultSkip: true`，唯一本地匹配时填入 `mergeIntoBaseId`；
 *   2. 仅系列名相同但作者与出处均不同，或仅同出处异名 → `defaultSkip: false`。
 */
export function findDuplicates(
  snapshot: DBSnapshot,
  options: FindDuplicatesOptions = {},
): Duplicate[] {
  const groups: Duplicate[] = [];

  const scanSimple = (
    collection: 'authors' | 'tags',
    items: { id: string; name: string; bucketPrefix?: string }[],
  ): void => {
    const buckets = new Map<string, { normalizedName: string; ids: string[] }>();
    const labelById = new Map<string, string>();
    for (const item of items) {
      labelById.set(item.id, item.name);
      const norm = normalizeTextKey(item.name);
      if (!norm) continue;
      const key = item.bucketPrefix ? `${item.bucketPrefix}\0${norm}` : norm;
      const bucket = buckets.get(key);
      if (bucket) bucket.ids.push(item.id);
      else buckets.set(key, { normalizedName: norm, ids: [item.id] });
    }
    for (const bucket of buckets.values()) {
      if (bucket.ids.length > 1) {
        const labels: Record<string, string> = {};
        for (const id of bucket.ids) labels[id] = labelById.get(id) ?? id;
        groups.push({
          collection,
          ids: bucket.ids,
          normalizedName: bucket.normalizedName,
          reasons: ['name'],
          labels,
        });
      }
    }
  };

  scanSimple(
    'authors',
    snapshot.authors.map((author) => ({ id: author.id, name: author.canonicalName })),
  );
  scanSimple(
    'tags',
    snapshot.tags.map((tag) => ({ id: tag.id, name: tag.name, bucketPrefix: tag.category })),
  );

  // --- 文章判重 ---
  {
    const baseIdsSet = options.baseArticleIds;
    const contentHashes = options.articleContentHashes;
    const blankIds = options.blankContentArticleIds;
    const labelById = new Map(snapshot.articles.map((a) => [a.id, a.title]));

    const seriesContextKey = (article: DBSnapshot['articles'][number]): string => {
      if (!article.seriesId) return '__short__';
      const s = snapshot.maps.series.get(article.seriesId);
      const titleKey = s ? normalizeTextKey(s.title) : '';
      return titleKey ? `series:${titleKey}` : `seriesId:${article.seriesId}`;
    };

    const mergedByIds = new Map<
      string,
      {
        ids: string[];
        reasons: DuplicateReason[];
        normalizedName: string;
        defaultSkip: boolean;
      }
    >();

    const addArticleGroup = (
      ids: string[],
      reasons: DuplicateReason[],
      normalizedName: string,
      defaultSkip: boolean,
    ): void => {
      const uniqueIds = [...new Set(ids)];
      if (uniqueIds.length <= 1) return;
      if (baseIdsSet) {
        const bIds = uniqueIds.filter((id) => baseIdsSet.has(id));
        const iIds = uniqueIds.filter((id) => !baseIdsSet.has(id));
        if (bIds.length === 0 || iIds.length === 0) return;
      }
      const signature = [...uniqueIds].sort().join('\u0000');
      const existing = mergedByIds.get(signature);
      if (existing) {
        for (const r of reasons) {
          if (!existing.reasons.includes(r)) existing.reasons.push(r);
        }
        if (defaultSkip) existing.defaultSkip = true;
      } else {
        mergedByIds.set(signature, {
          ids: uniqueIds,
          reasons: [...reasons],
          normalizedName,
          defaultSkip,
        });
      }
    };

    // 规则 1：非空正文哈希一致 → defaultSkip: true
    if (contentHashes) {
      const hashBuckets = new Map<string, string[]>();
      for (const article of snapshot.articles) {
        if (blankIds?.has(article.id)) continue;
        const hash = contentHashes.get(article.id);
        if (!hash || hash === EMPTY_CONTENT_SHA256) continue;
        const list = hashBuckets.get(hash);
        if (list) list.push(article.id);
        else hashBuckets.set(hash, [article.id]);
      }
      for (const [hash, ids] of hashBuckets) {
        addArticleGroup(ids, ['contentHash'], `sha256:${hash.slice(0, 12)}`, true);
      }
    }

    // 规则 2：归一化标题相同 + 系列上下文相容 +（共同作者 / 同出处 / 两侧均无作者与出处）
    const titleContextBuckets = new Map<string, DBSnapshot['articles'][number][]>();
    for (const article of snapshot.articles) {
      const titleKey = normalizeTextKey(article.title);
      if (!titleKey) continue;
      const ctxKey = `${titleKey}\u0000${seriesContextKey(article)}`;
      const list = titleContextBuckets.get(ctxKey);
      if (list) list.push(article);
      else titleContextBuckets.set(ctxKey, [article]);
    }

    for (const [ctxKey, items] of titleContextBuckets) {
      if (items.length <= 1) continue;
      const titleKey = ctxKey.split('\u0000')[0] ?? '';

      const basePool = baseIdsSet ? items.filter((a) => baseIdsSet.has(a.id)) : items;
      const incPool = baseIdsSet ? items.filter((a) => !baseIdsSet.has(a.id)) : items;
      if (baseIdsSet && (basePool.length === 0 || incPool.length === 0)) continue;

      const matchedIds = new Set<string>();
      const reasons: DuplicateReason[] = ['title'];
      let hasCommonAuthor = false;
      let hasSameUrl = false;

      for (const b of basePool) {
        for (const inc of incPool) {
          if (b.id === inc.id) continue;
          const assoc = checkAssociation(b, inc);
          if (!assoc.matched) continue;
          matchedIds.add(b.id);
          matchedIds.add(inc.id);
          if (assoc.commonAuthor) hasCommonAuthor = true;
          if (assoc.sameUrl) hasSameUrl = true;
        }
      }

      if (matchedIds.size <= 1) continue;
      if (hasCommonAuthor) reasons.push('author');
      if (hasSameUrl) reasons.push('sourceUrl');

      const orderedIds = items.map((a) => a.id).filter((id) => matchedIds.has(id));
      addArticleGroup(orderedIds, reasons, titleKey, false);
    }

    for (const entry of mergedByIds.values()) {
      const labels: Record<string, string> = {};
      for (const id of entry.ids) labels[id] = labelById.get(id) ?? id;
      const dup: Duplicate = {
        collection: 'articles',
        ids: entry.ids,
        normalizedName: entry.normalizedName,
        reasons: entry.reasons,
        labels,
        defaultSkip: entry.defaultSkip,
      };
      if (baseIdsSet) {
        dup.baseIds = entry.ids.filter((id) => baseIdsSet.has(id));
        dup.incomingOnlyIds = entry.ids.filter((id) => !baseIdsSet.has(id));
      }
      groups.push(dup);
    }
  }

  // --- 系列判重 ---
  {
    const baseIdsSet = options.baseSeriesIds;
    const labelById = new Map(snapshot.series.map((s) => [s.id, s.title]));

    const mergedByIds = new Map<
      string,
      {
        ids: string[];
        reasons: DuplicateReason[];
        normalizedName: string;
        defaultSkip: boolean;
        mergeIntoBaseId?: string;
      }
    >();

    const addSeriesGroup = (
      ids: string[],
      reasons: DuplicateReason[],
      normalizedName: string,
      defaultSkip: boolean,
    ): void => {
      const uniqueIds = [...new Set(ids)];
      if (uniqueIds.length <= 1) return;
      let bIds: string[] = [];
      if (baseIdsSet) {
        bIds = uniqueIds.filter((id) => baseIdsSet.has(id));
        const iIds = uniqueIds.filter((id) => !baseIdsSet.has(id));
        if (bIds.length === 0 || iIds.length === 0) return;
      }
      const signature = [...uniqueIds].sort().join('\u0000');
      const existing = mergedByIds.get(signature);
      const mergeIntoBaseId = defaultSkip && baseIdsSet && bIds.length === 1 ? bIds[0] : undefined;
      if (existing) {
        for (const r of reasons) {
          if (!existing.reasons.includes(r)) existing.reasons.push(r);
        }
        if (defaultSkip) {
          existing.defaultSkip = true;
          if (mergeIntoBaseId) existing.mergeIntoBaseId = mergeIntoBaseId;
        }
      } else {
        mergedByIds.set(signature, {
          ids: uniqueIds,
          reasons: [...reasons],
          normalizedName,
          defaultSkip,
          ...(mergeIntoBaseId ? { mergeIntoBaseId } : {}),
        });
      }
    };

    // 规则 1：归一化系列名相同
    const titleBuckets = new Map<string, DBSnapshot['series'][number][]>();
    for (const s of snapshot.series) {
      const titleKey = normalizeTextKey(s.title);
      if (!titleKey) continue;
      const list = titleBuckets.get(titleKey);
      if (list) list.push(s);
      else titleBuckets.set(titleKey, [s]);
    }
    for (const [titleKey, items] of titleBuckets) {
      if (items.length <= 1) continue;
      const basePool = baseIdsSet ? items.filter((s) => baseIdsSet.has(s.id)) : items;
      const incPool = baseIdsSet ? items.filter((s) => !baseIdsSet.has(s.id)) : items;
      if (baseIdsSet && (basePool.length === 0 || incPool.length === 0)) continue;

      let anyAssociated = false;
      let hasCommonAuthor = false;
      let hasSameUrl = false;
      for (const b of basePool) {
        for (const inc of incPool) {
          if (b.id === inc.id) continue;
          const assoc = checkAssociation(b, inc);
          if (assoc.matched) anyAssociated = true;
          if (assoc.commonAuthor) hasCommonAuthor = true;
          if (assoc.sameUrl) hasSameUrl = true;
        }
      }

      const reasons: DuplicateReason[] = ['title'];
      if (hasCommonAuthor) reasons.push('author');
      if (hasSameUrl) reasons.push('sourceUrl');

      addSeriesGroup(
        items.map((s) => s.id),
        reasons,
        titleKey,
        anyAssociated,
      );
    }

    // 规则 2：同非空 sourceUrl 但异名的系列（仅提醒，defaultSkip: false）
    const urlBuckets = new Map<string, DBSnapshot['series'][number][]>();
    for (const s of snapshot.series) {
      const urlKey = normalizeSourceUrl(s.sourceUrl);
      if (!urlKey) continue;
      const list = urlBuckets.get(urlKey);
      if (list) list.push(s);
      else urlBuckets.set(urlKey, [s]);
    }
    for (const [urlKey, items] of urlBuckets) {
      if (items.length <= 1) continue;
      addSeriesGroup(
        items.map((s) => s.id),
        ['sourceUrl'],
        urlKey,
        false,
      );
    }

    for (const entry of mergedByIds.values()) {
      const labels: Record<string, string> = {};
      for (const id of entry.ids) labels[id] = labelById.get(id) ?? id;
      const dup: Duplicate = {
        collection: 'series',
        ids: entry.ids,
        normalizedName: entry.normalizedName,
        reasons: entry.reasons,
        labels,
        defaultSkip: entry.defaultSkip,
        ...(entry.mergeIntoBaseId ? { mergeIntoBaseId: entry.mergeIntoBaseId } : {}),
      };
      if (baseIdsSet) {
        dup.baseIds = entry.ids.filter((id) => baseIdsSet.has(id));
        dup.incomingOnlyIds = entry.ids.filter((id) => !baseIdsSet.has(id));
      }
      groups.push(dup);
    }
  }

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
 * 把用户的裁决写进草稿副本并重算派生信息（纯函数：绝不原地修改入参 `draft`）。
 * - 选中 take-incoming 的实体整条替换；
 * - 选 keep-base 的恢复成 base 侧实体并移除对应的 sources 标记；
 * - 裁决完成后再次执行跨 ID 标签/作者归并；
 * - 跳过重复新增系列时，若存在唯一本地对应系列则将未跳过的新增章节自动追更并入本地系列（精选推荐语同步并入），
 *   否则将残留章节安全降级为独立短篇；
 * - 最终执行系列双向自洽与声明式统计重算。
 */
export function applyConflicts(
  draft: MergeDraft,
  decisions: Readonly<Record<string, Decision>>,
  options?: ApplyMergeOptions,
): AppliedConflicts {
  const working: MergeDraft = {
    base: structuredClone(draft.base),
    baseSnapshot: draft.baseSnapshot,
    incomingSnapshot: draft.incomingSnapshot,
    authors: structuredClone(draft.authors),
    tags: structuredClone(draft.tags),
    articles: structuredClone(draft.articles),
    series: structuredClone(draft.series),
    images: structuredClone(draft.images),
    featured: structuredClone(draft.featured),
    credits: structuredClone(draft.credits),
    sources: {
      articleContent: new Set(draft.sources.articleContent),
      imageBytes: new Set(draft.sources.imageBytes),
    },
    counts: {
      added: { ...draft.counts.added },
      updated: { ...draft.counts.updated },
      kept: { ...draft.counts.kept },
    },
    conflicts: [],
    resolutions: draft.resolutions,
    baseValues: draft.baseValues,
    ...(draft.articleContentHashes
      ? { articleContentHashes: new Map(draft.articleContentHashes) }
      : {}),
    ...(draft.baseArticleContentHashes
      ? { baseArticleContentHashes: draft.baseArticleContentHashes }
      : {}),
    ...(draft.incomingArticleContentHashes
      ? { incomingArticleContentHashes: draft.incomingArticleContentHashes }
      : {}),
    ...(draft.blankContentArticleIds
      ? { blankContentArticleIds: new Set(draft.blankContentArticleIds) }
      : {}),
    warnings: [...(draft.warnings ?? [])],
  };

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
      replaceEntity(working, conflict.collection, structuredClone(resolution.value));
      if (conflict.collection === 'articles') {
        working.sources.articleContent.add(conflict.id);
        const incHash = working.incomingArticleContentHashes?.get(conflict.id);
        if (incHash) working.articleContentHashes?.set(conflict.id, incHash);
      }
      if (conflict.collection === 'images') working.sources.imageBytes.add(conflict.id);
      appliedIds.push(conflict.conflictId);
    } else {
      if (baseValue !== undefined) {
        replaceEntity(working, conflict.collection, structuredClone(baseValue));
      }
      if (conflict.collection === 'articles') {
        working.sources.articleContent.delete(conflict.id);
        const baseHash = working.baseArticleContentHashes?.get(conflict.id);
        if (baseHash) working.articleContentHashes?.set(conflict.id, baseHash);
      }
      if (conflict.collection === 'images') {
        working.sources.imageBytes.delete(conflict.id);
      }
    }
  }

  // 裁决落地后（所有冲突已解），再次执行跨 ID 标签/作者归并
  const baseTagIds = new Set(working.baseSnapshot.tags.map((t) => t.id));
  const baseAuthorIds = new Set(working.baseSnapshot.authors.map((a) => a.id));
  const tagCoalesced = coalesceTagEntities(working.tags, working.articles, working.series, {
    preferredIds: baseTagIds,
  });
  working.tags = tagCoalesced.tags;
  working.articles = tagCoalesced.articles;
  working.series = tagCoalesced.series;

  const authorCoalesced = coalesceAuthorEntities(
    working.authors,
    working.articles,
    working.series,
    { preferredIds: baseAuthorIds },
  );
  working.authors = authorCoalesced.authors;
  working.articles = authorCoalesced.articles;
  working.series = authorCoalesced.series;

  for (const msg of formatAmbiguousWarnings([
    ...tagCoalesced.ambiguous,
    ...authorCoalesced.ambiguous,
  ])) {
    if (!working.warnings?.includes(msg)) working.warnings?.push(msg);
  }

  // 跳过维护者勾选的疑似重复新增文章/系列（仅对本地基线中不存在的新增项生效）
  const skipArticleIds = toIdSet(options?.skipIncoming?.articleIds);
  const skipSeriesIds = toIdSet(options?.skipIncoming?.seriesIds);
  if (skipArticleIds.size > 0 || skipSeriesIds.size > 0) {
    const baseArticleIds = new Set(working.baseSnapshot.articles.map((item) => item.id));
    const baseSeriesIds = new Set(working.baseSnapshot.series.map((item) => item.id));
    const baseFeaturedKeys = new Set(
      working.baseSnapshot.featured.map((item) => featuredKey(item)),
    );

    // 1. 剔除跳过的新增文章
    const removedArticles = new Set<string>();
    if (skipArticleIds.size > 0) {
      const nextArticles: DBSnapshot['articles'] = [];
      for (const article of working.articles) {
        if (skipArticleIds.has(article.id) && !baseArticleIds.has(article.id)) {
          removedArticles.add(article.id);
          working.sources.articleContent.delete(article.id);
          working.articleContentHashes?.delete(article.id);
          continue;
        }
        nextArticles.push(article);
      }
      working.articles = nextArticles;
    }

    // 2. 剔除跳过的新增系列，并处理其下未跳过的新增章节（自动追更并入本地目标系列，或安全降级为短篇）
    const removedSeries = new Map<string, DBSnapshot['series'][number]>();
    if (skipSeriesIds.size > 0) {
      // 先基于当前工作快照定位每个被跳过系列对应的唯一本地系列
      const preSkipSnapshot: DBSnapshot = {
        manifest: working.base,
        authors: working.authors,
        tags: working.tags,
        articles: working.articles,
        series: working.series,
        images: working.images,
        featured: working.featured,
        credits: working.credits,
        maps: {
          authors: mapOf(working.authors),
          tags: mapOf(working.tags),
          images: mapOf(working.images),
          articles: mapOf(working.articles),
          series: mapOf(working.series),
        },
      };
      const preSkipDups = findDuplicates(preSkipSnapshot, {
        baseArticleIds,
        baseSeriesIds,
      });
      const mergeTargetByIncomingSeries = new Map<string, string>();
      for (const dup of preSkipDups) {
        if (dup.collection !== 'series' || !dup.mergeIntoBaseId) continue;
        for (const incId of dup.incomingOnlyIds ?? []) {
          mergeTargetByIncomingSeries.set(incId, dup.mergeIntoBaseId);
        }
      }

      const nextSeries: DBSnapshot['series'] = [];
      for (const item of working.series) {
        if (skipSeriesIds.has(item.id) && !baseSeriesIds.has(item.id)) {
          removedSeries.set(item.id, item);
          continue;
        }
        nextSeries.push(item);
      }
      working.series = nextSeries;

      const survivingSeriesById = new Map(working.series.map((s) => [s.id, s]));

      // 为每个被跳过系列找回本地目标系列（先查 mergeIntoBaseId，再兜底查唯一同名同源本地系列）
      const resolveBaseSeriesTarget = (
        skipped: DBSnapshot['series'][number],
      ): DBSnapshot['series'][number] | undefined => {
        const directId = mergeTargetByIncomingSeries.get(skipped.id);
        if (directId && survivingSeriesById.has(directId)) {
          return survivingSeriesById.get(directId);
        }
        const normTitle = normalizeTextKey(skipped.title);
        if (!normTitle) return undefined;
        const candidates = working.series.filter(
          (cand) =>
            baseSeriesIds.has(cand.id) &&
            normalizeTextKey(cand.title) === normTitle &&
            checkAssociation(cand, skipped).matched,
        );
        return candidates.length === 1 ? candidates[0] : undefined;
      };

      const seriesFeaturedRemap = new Map<string, string>();

      for (const [skippedId, skippedSeries] of removedSeries) {
        const targetSeries = resolveBaseSeriesTarget(skippedSeries);
        const childArticles = working.articles.filter((a) => a.seriesId === skippedId);

        if (targetSeries) {
          seriesFeaturedRemap.set(skippedId, targetSeries.id);
          // 按原系列目录顺序优先排列待追更章节
          const orderIndex = new Map(skippedSeries.articleIds.map((id, idx) => [id, idx]));
          const orderedChildren = [...childArticles].sort((a, b) => {
            const ia = orderIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER;
            const ib = orderIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER;
            return ia - ib;
          });
          for (const child of orderedChildren) {
            child.seriesId = targetSeries.id;
            child.type = 'series-entry';
            if (!targetSeries.articleIds.includes(child.id)) {
              targetSeries.articleIds.push(child.id);
            }
          }
        } else {
          // 无唯一本地目标系列：将残留章节安全降级为独立短篇
          for (const child of childArticles) {
            child.type = 'short';
            delete child.seriesId;
          }
        }
      }

      // 将已并入本地系列的精选推荐语去重合并至目标本地系列
      if (seriesFeaturedRemap.size > 0) {
        const movedEntries: FeaturedEntry[] = [];
        const remainingFeatured: FeaturedEntry[] = [];
        for (const entry of working.featured) {
          if (entry.targetType === 'series' && seriesFeaturedRemap.has(entry.targetId)) {
            const targetId = seriesFeaturedRemap.get(entry.targetId) as string;
            movedEntries.push({
              ...entry,
              targetId,
              recommendations: entry.recommendations.map((r) => ({ ...r })),
            });
            continue;
          }
          remainingFeatured.push(entry);
        }
        working.featured = mergeFeatured(remainingFeatured, movedEntries);
      }
    }

    // 3. 清理指向已跳过文章/系列的仅来自 incoming 的精选条目
    if (removedArticles.size > 0 || removedSeries.size > 0) {
      working.featured = working.featured.filter((entry) => {
        if (baseFeaturedKeys.has(featuredKey(entry))) return true;
        const skipped =
          (entry.targetType === 'article' && removedArticles.has(entry.targetId)) ||
          (entry.targetType === 'series' && removedSeries.has(entry.targetId));
        return !skipped;
      });
    }
  }

  // 系列与文章双向自洽
  const reconciled = reconcileSeriesAndArticles(working.articles, working.series);
  working.articles = reconciled.articles;
  working.series = reconciled.series;

  // 声明式重算统计
  working.counts = computeMergeCounts(
    working.baseSnapshot,
    working,
    working.baseArticleContentHashes,
    working.articleContentHashes,
  );

  const merged = materialize(working);
  return { ...merged, appliedIds, appliedConflicts: appliedIds.length };
}
