/**
 * 统一的实体屏蔽判定与过滤纯函数（屏蔽标签按 ID 精确排除 + R18 分级过滤 + 折叠/隐藏双模式分流）。
 *
 * 下沉至 `@tpr/core`，供文章库、搜索、抽卡、精选、顶栏快捷搜索与详情直达拦截等所有入口复用。
 * - 标签屏蔽严格按实体 ID 匹配，标签重命名或修改别名后仍精准生效；
 * - 属于系列的章节文章会自动合并所属系列的标签进行判定，避免系列级屏蔽标签在章节卡片/抽卡中漏网。
 */
import { type ArticleMeta, isR18Tag, type Series, type Tag } from '@tpr/schema';
import type { FeaturedCard } from './db/featured.js';
import type { DBSnapshot } from './db/snapshot.js';
import { hasR18PlotTag, type TagRef } from './db/view.js';
import type { BlockedDisplayMode } from './settings/index.js';

export interface EntityFilterOptions {
  /** 需要屏蔽的标签实体 ID（精确按 ID 匹配，标签重命名或别名变更不影响） */
  blockedTagIds?: ReadonlySet<string> | readonly string[] | undefined;
  /** 是否隐藏含 R18 情节标签的内容 */
  hideR18?: boolean | undefined;
}

export interface TaggedEntity {
  readonly characterTagIds: readonly string[];
  readonly plotTagIds: readonly string[];
  readonly seriesId?: string | undefined;
}

export type WorkBlockReasonKind = 'none' | 'r18-only' | 'tags-only' | 'r18-and-tags';

export interface WorkBlockStatus {
  blocked: boolean;
  byR18: boolean;
  matchedBlockedTags: readonly TagRef[];
  /** 可选：搜索页临时排除标签命中列表 */
  matchedTempExcludedTags?: readonly TagRef[];
  reasonKind: WorkBlockReasonKind;
}

export interface EvaluateWorkBlockOptions {
  blockedTagIds: ReadonlySet<string> | readonly string[];
  hideR18: boolean;
  tempExcludedTagNames?: ReadonlySet<string> | readonly string[] | undefined;
}

export interface PartitionWorkOptions extends EvaluateWorkBlockOptions {
  displayMode: BlockedDisplayMode;
}

export interface BlockedWorkItem<T> {
  item: T;
  blockStatus: WorkBlockStatus;
}

export interface BlockedCountsSummary {
  blockedCount: number;
  blockedByR18Count: number;
}

export interface PartitionedWorks<T> extends BlockedCountsSummary {
  visibleItems: BlockedWorkItem<T>[];
}

const EMPTY_SET: ReadonlySet<string> = new Set();

function normalizeTagKey(raw: string): string {
  return raw.trim().replace(/^#+/, '').normalize('NFKC').toLowerCase();
}

export function toBlockedTagIdSet(
  blockedTagIds?: ReadonlySet<string> | readonly string[] | undefined,
): ReadonlySet<string> {
  if (!blockedTagIds) return EMPTY_SET;
  if (!Array.isArray(blockedTagIds)) return blockedTagIds as ReadonlySet<string>;
  if (blockedTagIds.length === 0) return EMPTY_SET;
  const set = new Set<string>();
  for (const id of blockedTagIds) {
    const trimmed = id.trim();
    if (trimmed.length > 0) set.add(trimmed);
  }
  return set;
}

function toNormalizedTagNameSet(
  tagNames?: ReadonlySet<string> | readonly string[] | undefined,
): ReadonlySet<string> {
  if (!tagNames) return EMPTY_SET;
  const set = new Set<string>();
  for (const raw of tagNames) {
    const key = normalizeTagKey(raw);
    if (key.length > 0) set.add(key);
  }
  return set;
}

function effectiveTagIdsOf(
  snapshot: DBSnapshot,
  entity: TaggedEntity,
): { characterTagIds: string[]; plotTagIds: string[] } {
  const parentSeries = entity.seriesId ? snapshot.maps.series.get(entity.seriesId) : undefined;
  if (!parentSeries) {
    return {
      characterTagIds: [...entity.characterTagIds],
      plotTagIds: [...entity.plotTagIds],
    };
  }
  const charSeen = new Set<string>(entity.characterTagIds);
  for (const id of parentSeries.characterTagIds) charSeen.add(id);
  const plotSeen = new Set<string>(entity.plotTagIds);
  for (const id of parentSeries.plotTagIds) plotSeen.add(id);
  return {
    characterTagIds: [...charSeen],
    plotTagIds: [...plotSeen],
  };
}

function isR18PlotTagEntity(snapshot: DBSnapshot, tagId: string): boolean {
  const tag = snapshot.maps.tags.get(tagId);
  return tag !== undefined && tag.category === 'plot' && isR18Tag(tag);
}

export function hasBlockedTagId(
  tagIds: readonly string[] | undefined,
  blocked: ReadonlySet<string>,
): boolean {
  if (!tagIds || blocked.size === 0) return false;
  for (const id of tagIds) {
    if (blocked.has(id)) return true;
  }
  return false;
}

/**
 * 评估单篇作品（ArticleMeta 或 Series）的屏蔽状态。
 * - 自动合并系列章节所属系列的标签，修复系列级屏蔽标签漏网的问题；
 * - 若用户主动拉黑的标签本身就是 R18 情节标签，也会准确标记 `byR18 = true` 避免误导。
 */
export function evaluateWorkBlockStatus(
  entity: ArticleMeta | Series | TaggedEntity,
  snapshot: DBSnapshot,
  options: EvaluateWorkBlockOptions,
): WorkBlockStatus {
  const { characterTagIds, plotTagIds } = effectiveTagIdsOf(snapshot, entity);
  const blockedSet = toBlockedTagIdSet(options.blockedTagIds);
  const tempExcludedSet = toNormalizedTagNameSet(options.tempExcludedTagNames);

  const allIds: string[] = [];
  const seen = new Set<string>();
  for (const id of characterTagIds) {
    if (!seen.has(id)) {
      seen.add(id);
      allIds.push(id);
    }
  }
  for (const id of plotTagIds) {
    if (!seen.has(id)) {
      seen.add(id);
      allIds.push(id);
    }
  }

  const matchedBlockedTags: TagRef[] = [];
  let blockedTagIncludesR18 = false;
  let hasNonR18BlockedTag = false;

  if (blockedSet.size > 0) {
    for (const id of allIds) {
      if (!blockedSet.has(id)) continue;
      const tag = snapshot.maps.tags.get(id);
      const ref: TagRef = tag
        ? { id: tag.id, name: tag.name, category: tag.category }
        : { id, name: id, category: 'general' };
      matchedBlockedTags.push(ref);
      if (isR18PlotTagEntity(snapshot, id)) {
        blockedTagIncludesR18 = true;
      } else {
        hasNonR18BlockedTag = true;
      }
    }
  }

  const matchedTempExcludedTags: TagRef[] = [];
  if (tempExcludedSet.size > 0) {
    for (const id of allIds) {
      const tag = snapshot.maps.tags.get(id);
      if (!tag) continue;
      const names = [tag.name, ...(tag.aliases ?? [])];
      if (names.some((name) => tempExcludedSet.has(normalizeTagKey(name)))) {
        matchedTempExcludedTags.push({ id: tag.id, name: tag.name, category: tag.category });
        if (tag.category === 'plot' && isR18Tag(tag)) {
          blockedTagIncludesR18 = true;
        } else {
          hasNonR18BlockedTag = true;
        }
      }
    }
  }

  const hasR18 = hasR18PlotTag(snapshot, plotTagIds);
  const byR18 = (options.hideR18 && hasR18) || blockedTagIncludesR18;
  const blocked = byR18 || hasNonR18BlockedTag;

  let reasonKind: WorkBlockReasonKind = 'none';
  if (byR18 && hasNonR18BlockedTag) reasonKind = 'r18-and-tags';
  else if (byR18) reasonKind = 'r18-only';
  else if (hasNonR18BlockedTag) reasonKind = 'tags-only';

  const result: WorkBlockStatus = {
    blocked,
    byR18,
    matchedBlockedTags,
    reasonKind,
  };
  if (matchedTempExcludedTags.length > 0) {
    result.matchedTempExcludedTags = matchedTempExcludedTags;
  }
  return result;
}

/** 汇总统计被屏蔽总数及其中因 R18 屏蔽的数量。 */
export function summarizeBlockedCounts(
  items: readonly (WorkBlockStatus | { readonly blockStatus: WorkBlockStatus })[],
): BlockedCountsSummary {
  let blockedCount = 0;
  let blockedByR18Count = 0;
  for (const entry of items) {
    const status = 'blockStatus' in entry ? entry.blockStatus : entry;
    if (status.blocked) {
      blockedCount += 1;
      if (status.byR18) blockedByR18Count += 1;
    }
  }
  return { blockedCount, blockedByR18Count };
}

/**
 * 按 `displayMode` 对作品列表分流：
 * - `'placeholder'`：保留全部条目并附带 `WorkBlockStatus` 供渲染屏蔽态占位；
 * - `'hide'`：仅保留未屏蔽条目；
 * 无论哪种模式都返回准确的 `blockedCount` 与 `blockedByR18Count`。
 */
export function partitionBlockedWorks<T extends ArticleMeta | Series | TaggedEntity>(
  items: readonly T[],
  snapshot: DBSnapshot,
  options: PartitionWorkOptions,
): PartitionedWorks<T> {
  const evaluated: BlockedWorkItem<T>[] = items.map((item) => ({
    item,
    blockStatus: evaluateWorkBlockStatus(item, snapshot, options),
  }));
  const { blockedCount, blockedByR18Count } = summarizeBlockedCounts(evaluated);
  const visibleItems =
    options.displayMode === 'hide'
      ? evaluated.filter((entry) => !entry.blockStatus.blocked)
      : evaluated;
  return { visibleItems, blockedCount, blockedByR18Count };
}

export function shouldHideTaggedEntity(
  snapshot: DBSnapshot,
  entity: TaggedEntity,
  opts: EntityFilterOptions,
): boolean {
  return evaluateWorkBlockStatus(entity, snapshot, {
    blockedTagIds: opts.blockedTagIds ?? EMPTY_SET,
    hideR18: opts.hideR18 === true,
  }).blocked;
}

export function isArticleAllowed(
  snapshot: DBSnapshot,
  article: ArticleMeta,
  opts: EntityFilterOptions,
): boolean {
  return !shouldHideTaggedEntity(snapshot, article, opts);
}

export function isSeriesAllowed(
  snapshot: DBSnapshot,
  series: Series,
  opts: EntityFilterOptions,
): boolean {
  return !shouldHideTaggedEntity(snapshot, series, opts);
}

/** 按 `blockedTagIds` 与 `hideR18` 过滤文章列表（不修改原数组；系列章节自动继承所属系列标签）。 */
export function filterArticles(
  snapshot: DBSnapshot,
  articles: readonly ArticleMeta[],
  opts: EntityFilterOptions,
): ArticleMeta[] {
  const blocked = toBlockedTagIdSet(opts.blockedTagIds);
  const hideR18 = opts.hideR18 === true;
  if (blocked.size === 0 && !hideR18) return articles.slice();
  return articles.filter(
    (article) =>
      !evaluateWorkBlockStatus(article, snapshot, { blockedTagIds: blocked, hideR18 }).blocked,
  );
}

/** 按 `blockedTagIds` 与 `hideR18` 过滤系列列表（不修改原数组）。 */
export function filterSeries(
  snapshot: DBSnapshot,
  seriesList: readonly Series[],
  opts: EntityFilterOptions,
): Series[] {
  const blocked = toBlockedTagIdSet(opts.blockedTagIds);
  const hideR18 = opts.hideR18 === true;
  if (blocked.size === 0 && !hideR18) return seriesList.slice();
  return seriesList.filter(
    (series) =>
      !evaluateWorkBlockStatus(series, snapshot, { blockedTagIds: blocked, hideR18 }).blocked,
  );
}

/** 按 `blockedTagIds` 与 `hideR18` 过滤标签列表（用于常用标签/推荐标签展示）。 */
export function filterTags(tags: readonly Tag[], opts: EntityFilterOptions): Tag[] {
  const blocked = toBlockedTagIdSet(opts.blockedTagIds);
  const hideR18 = opts.hideR18 === true;
  if (blocked.size === 0 && !hideR18) return tags.slice();
  return tags.filter((tag) => {
    if (blocked.has(tag.id)) return false;
    if (hideR18 && tag.category === 'plot' && isR18Tag(tag)) return false;
    return true;
  });
}

/** 按 `blockedTagIds` 与 `hideR18` 过滤精选卡片列表（优先查快照实体 ID，失效条目保留）。 */
export function filterFeaturedCards(
  snapshot: DBSnapshot,
  cards: readonly FeaturedCard[],
  opts: EntityFilterOptions,
): FeaturedCard[] {
  const blocked = toBlockedTagIdSet(opts.blockedTagIds);
  const hideR18 = opts.hideR18 === true;
  if (blocked.size === 0 && !hideR18) return cards.slice();
  return cards.filter((card) => {
    if (card.targetType === 'article') {
      const article = snapshot.maps.articles.get(card.targetId);
      if (article) {
        return !evaluateWorkBlockStatus(article, snapshot, { blockedTagIds: blocked, hideR18 })
          .blocked;
      }
    } else {
      const series = snapshot.maps.series.get(card.targetId);
      if (series) {
        return !evaluateWorkBlockStatus(series, snapshot, { blockedTagIds: blocked, hideR18 })
          .blocked;
      }
    }
    if (blocked.size > 0 && card.tags.some((tag) => blocked.has(tag.id))) return false;
    if (hideR18 && card.r18) return false;
    return true;
  });
}
