import {
  type Author,
  normalizeName,
  type RawDatabase,
  type Tag,
  type TagCategory,
} from '@tpr/schema';

export interface MergedTagGroup {
  name: string;
  category: TagCategory;
  targetId: string;
  removedIds: string[];
}

export interface MergedAuthorGroup {
  canonicalName: string;
  targetId: string;
  removedIds: string[];
}

export interface AmbiguousAliasMatch {
  collection: 'tags' | 'authors';
  sourceId: string;
  sourceName: string;
  category?: TagCategory;
  candidateIds: string[];
  candidateNames: string[];
}

export interface CoalesceOptions {
  /** 优先保留为目标的 ID 集合（如多库合并时的本地基线 ID），同主名归并时减少本地引用重写。 */
  preferredIds?: ReadonlySet<string>;
  /** 锁定不参与跨 ID 归并的 ID 集合（如当前处于未决名称冲突中的实体）。 */
  pinnedIds?: ReadonlySet<string>;
}

export interface TagMergeResult {
  db: RawDatabase;
  groups: MergedTagGroup[];
  ambiguous: AmbiguousAliasMatch[];
}

export interface AuthorMergeResult {
  db: RawDatabase;
  groups: MergedAuthorGroup[];
  ambiguous: AmbiguousAliasMatch[];
}

export interface TagRefHolder {
  characterTagIds: string[];
  plotTagIds: string[];
}

export interface AuthorRefHolder {
  authorIds: string[];
  translatorIds: string[];
}

export interface CoalesceTagsResult<A extends TagRefHolder, S extends TagRefHolder> {
  tags: Tag[];
  articles: A[];
  series: S[];
  groups: MergedTagGroup[];
  ambiguous: AmbiguousAliasMatch[];
  idMap: Map<string, string>;
}

export interface CoalesceAuthorsResult<A extends AuthorRefHolder, S extends AuthorRefHolder> {
  authors: Author[];
  articles: A[];
  series: S[];
  groups: MergedAuthorGroup[];
  ambiguous: AmbiguousAliasMatch[];
  idMap: Map<string, string>;
}

function collectNormalizedAliases(primaryName: string, rawAliases?: readonly string[]): string[] {
  const seen = new Set<string>();
  const normPrimary = normalizeName(primaryName);
  if (normPrimary) seen.add(normPrimary);
  const out: string[] = [];
  for (const raw of rawAliases ?? []) {
    const trimmed = raw.trim();
    const norm = normalizeName(trimmed);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(trimmed);
  }
  return out;
}

function hasEffectiveAliases(primaryName: string, rawAliases?: readonly string[]): boolean {
  return collectNormalizedAliases(primaryName, rawAliases).length > 0;
}

function pickGroupTarget<T extends { id: string }>(
  siblings: readonly T[],
  hasAliases: (item: T) => boolean,
  preferredIds?: ReadonlySet<string>,
): T {
  if (preferredIds && preferredIds.size > 0) {
    const preferred = siblings.filter((item) => preferredIds.has(item.id));
    if (preferred.length > 0) {
      return preferred.find(hasAliases) ?? (preferred[0] as T);
    }
  }
  return siblings.find(hasAliases) ?? (siblings[0] as T);
}

function rewriteIds(ids: readonly string[], idMap: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const target = idMap.get(id) ?? id;
    if (seen.has(target)) continue;
    seen.add(target);
    out.push(target);
  }
  return out;
}

function resolveTransitiveMap(
  stage1: ReadonlyMap<string, string>,
  stage2: ReadonlyMap<string, string>,
): Map<string, string> {
  const combined = new Map<string, string>();
  for (const [from, to] of stage1) {
    combined.set(from, stage2.get(to) ?? to);
  }
  for (const [from, to] of stage2) {
    combined.set(from, to);
  }
  return combined;
}

/**
 * 两阶段同分类标签跨 ID 智能归并（纯函数，不修改入参）：
 * 1. 阶段一：同分类、归一化主名相同的标签归并为一条，吸收全部去重别名。
 *    多库合并时传入 `preferredIds` 优先保留本地主键；整库导入时优先保留带非空别名的条目。
 * 2. 阶段二：无别名标签的归一化主名若唯一命中同分类另一存活标签的 aliases，
 *    一律归结到该有别名的规范标签；命中多个候选（歧义）时不自动合并并记入 `ambiguous`。
 * 3. 同步改写 articles 与 series 的 `characterTagIds`、`plotTagIds` 并保序去重。
 */
export function coalesceTagEntities<A extends TagRefHolder, S extends TagRefHolder>(
  tags: readonly Tag[],
  articles: readonly A[],
  series: readonly S[],
  options: CoalesceOptions = {},
): CoalesceTagsResult<A, S> {
  const pinnedIds = options.pinnedIds;
  const byId = new Map<string, Tag>();
  for (const tag of tags) {
    if (!byId.has(tag.id)) byId.set(tag.id, tag);
  }
  const uniqueTags = [...byId.values()];

  // 阶段一：同分类、同归一化主名分组（跳过 pinnedIds）
  const byName = new Map<string, Tag[]>();
  for (const tag of uniqueTags) {
    if (pinnedIds?.has(tag.id)) continue;
    const key = `${tag.category}\0${normalizeName(tag.name)}`;
    const list = byName.get(key);
    if (list) list.push(tag);
    else byName.set(key, [tag]);
  }

  const stage1RemovedToTarget = new Map<string, string>();
  const stage1GroupsByTarget = new Map<string, MergedTagGroup>();
  const stage1Tags: Tag[] = [];
  const emittedGroupKeys = new Set<string>();

  for (const tag of uniqueTags) {
    if (pinnedIds?.has(tag.id)) {
      stage1Tags.push({ ...tag });
      continue;
    }
    const key = `${tag.category}\0${normalizeName(tag.name)}`;
    if (emittedGroupKeys.has(key)) continue;
    emittedGroupKeys.add(key);

    const siblings = byName.get(key) ?? [tag];
    const target = pickGroupTarget(
      siblings,
      (item) => hasEffectiveAliases(item.name, item.aliases),
      options.preferredIds,
    );

    const aliasSeen = new Set<string>([normalizeName(target.name)]);
    const aliases: string[] = [];
    const addAlias = (raw: string): void => {
      const trimmed = raw.trim();
      const normalized = normalizeName(trimmed);
      if (!normalized || aliasSeen.has(normalized)) return;
      aliasSeen.add(normalized);
      aliases.push(trimmed);
    };

    for (const alias of target.aliases ?? []) addAlias(alias);
    const removedIds: string[] = [];
    for (const sibling of siblings) {
      if (sibling.id === target.id) continue;
      addAlias(sibling.name);
      for (const alias of sibling.aliases ?? []) addAlias(alias);
      stage1RemovedToTarget.set(sibling.id, target.id);
      removedIds.push(sibling.id);
    }

    const mergedTag: Tag = aliases.length > 0 ? { ...target, aliases } : { ...target };
    if (aliases.length === 0 && mergedTag.aliases !== undefined) {
      // 保留原有空数组或去除仅余自身主名的无效别名
      mergedTag.aliases = [];
    }
    stage1Tags.push(mergedTag);

    if (removedIds.length > 0) {
      stage1GroupsByTarget.set(target.id, {
        name: target.name,
        category: target.category,
        targetId: target.id,
        removedIds,
      });
    }
  }

  // 阶段二：无别名标签主名唯一命中同分类另一存活标签的 aliases
  const stage2RemovedToTarget = new Map<string, string>();
  const ambiguous: AmbiguousAliasMatch[] = [];
  const mutableById = new Map<string, Tag>(stage1Tags.map((tag) => [tag.id, tag]));

  for (const tag of stage1Tags) {
    if (pinnedIds?.has(tag.id)) continue;
    if (hasEffectiveAliases(tag.name, tag.aliases)) continue;
    const normName = normalizeName(tag.name);
    if (!normName) continue;

    const candidates = stage1Tags.filter((cand) => {
      if (cand.id === tag.id) return false;
      if (pinnedIds?.has(cand.id)) return false;
      if (cand.category !== tag.category) return false;
      return (cand.aliases ?? []).some((alias) => normalizeName(alias) === normName);
    });

    if (candidates.length === 1) {
      const target = candidates[0] as Tag;
      stage2RemovedToTarget.set(tag.id, target.id);

      // 确保原短名留在目标 aliases 中（归一化已命中，无需重复添加）
      const targetObj = mutableById.get(target.id);
      if (targetObj) {
        const existingAliases = collectNormalizedAliases(targetObj.name, targetObj.aliases);
        if (!existingAliases.some((a) => normalizeName(a) === normName)) {
          existingAliases.push(tag.name.trim());
        }
        mutableById.set(target.id, { ...targetObj, aliases: existingAliases });
      }
    } else if (candidates.length > 1) {
      ambiguous.push({
        collection: 'tags',
        sourceId: tag.id,
        sourceName: tag.name,
        category: tag.category,
        candidateIds: candidates.map((cand) => cand.id),
        candidateNames: candidates.map((cand) => cand.name),
      });
    }
  }

  const idMap = resolveTransitiveMap(stage1RemovedToTarget, stage2RemovedToTarget);

  // 合并阶段一与阶段二的分组报告
  const groupsByTarget = new Map<string, MergedTagGroup>();
  for (const [oldTargetId, group] of stage1GroupsByTarget) {
    const finalTargetId = stage2RemovedToTarget.get(oldTargetId) ?? oldTargetId;
    const targetTag = mutableById.get(finalTargetId);
    const existing = groupsByTarget.get(finalTargetId);
    if (existing) {
      existing.removedIds.push(...group.removedIds);
    } else {
      groupsByTarget.set(finalTargetId, {
        name: targetTag?.name ?? group.name,
        category: targetTag?.category ?? group.category,
        targetId: finalTargetId,
        removedIds: [...group.removedIds],
      });
    }
  }
  for (const [removedId, targetId] of stage2RemovedToTarget) {
    const targetTag = mutableById.get(targetId);
    const existing = groupsByTarget.get(targetId);
    if (existing) {
      if (!existing.removedIds.includes(removedId)) existing.removedIds.push(removedId);
    } else if (targetTag) {
      groupsByTarget.set(targetId, {
        name: targetTag.name,
        category: targetTag.category,
        targetId,
        removedIds: [removedId],
      });
    }
  }

  const nextTags = stage1Tags
    .filter((tag) => !stage2RemovedToTarget.has(tag.id))
    .map((tag) => mutableById.get(tag.id) ?? tag);
  const groups = [...groupsByTarget.values()];

  if (idMap.size === 0) {
    return {
      tags: nextTags,
      articles: [...articles],
      series: [...series],
      groups,
      ambiguous,
      idMap,
    };
  }

  const nextArticles = articles.map((article) => ({
    ...article,
    characterTagIds: rewriteIds(article.characterTagIds, idMap),
    plotTagIds: rewriteIds(article.plotTagIds, idMap),
  }));
  const nextSeries = series.map((item) => ({
    ...item,
    characterTagIds: rewriteIds(item.characterTagIds, idMap),
    plotTagIds: rewriteIds(item.plotTagIds, idMap),
  }));

  return {
    tags: nextTags,
    articles: nextArticles,
    series: nextSeries,
    groups,
    ambiguous,
    idMap,
  };
}

/**
 * 导入前清理同类别重复标签（含主名归一化相同与无别名主名唯一命中别名）。
 * 纯函数：不修改入参。
 */
export function mergeDuplicateTags(db: RawDatabase, options: CoalesceOptions = {}): TagMergeResult {
  const result = coalesceTagEntities(db.tags, db.articles, db.series, options);
  return {
    db: {
      ...db,
      tags: result.tags,
      articles: result.articles,
      series: result.series,
    },
    groups: result.groups,
    ambiguous: result.ambiguous,
  };
}

function hasConflictingAuthorMeta(a: Author, b: Author): boolean {
  const aNotes = a.notes?.trim() ?? '';
  const bNotes = b.notes?.trim() ?? '';
  if (aNotes && bNotes && aNotes !== bNotes) return true;
  const aUrl = a.sourceUrl?.trim() ?? '';
  const bUrl = b.sourceUrl?.trim() ?? '';
  if (aUrl && bUrl && aUrl !== bUrl) return true;
  return false;
}

function absorbAuthorMeta(target: Author, source: Author): Author {
  const aliasSeen = new Set<string>([normalizeName(target.canonicalName)]);
  const aliases: string[] = [];
  const addAlias = (raw: string): void => {
    const trimmed = raw.trim();
    const normalized = normalizeName(trimmed);
    if (!normalized || aliasSeen.has(normalized)) return;
    aliasSeen.add(normalized);
    aliases.push(trimmed);
  };

  for (const alias of target.aliases ?? []) addAlias(alias);
  addAlias(source.canonicalName);
  for (const alias of source.aliases ?? []) addAlias(alias);

  const notes = target.notes?.trim()
    ? target.notes
    : source.notes?.trim()
      ? source.notes
      : target.notes;
  const sourceUrl = target.sourceUrl?.trim()
    ? target.sourceUrl
    : source.sourceUrl?.trim()
      ? source.sourceUrl
      : target.sourceUrl;

  const next: Author = {
    ...target,
    ...(aliases.length > 0 ? { aliases } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
  };
  if (aliases.length === 0 && next.aliases !== undefined) {
    next.aliases = [];
  }
  return next;
}

/**
 * 两阶段作者跨 ID 智能归并（纯函数，不修改入参）：
 * 1. 阶段一：归一化 `canonicalName` 相同的作者归并为一条，吸收去重 `aliases` 并对 `notes`/`sourceUrl` 做空字段互补。
 * 2. 阶段二：无别名且与候选无非空异值 `notes`/`sourceUrl` 冲突的作者，若其归一化主名唯一命中某位存活作者的 `aliases`，
 *    一律归结到该有别名的规范作者；命中多个候选（歧义）时不自动合并并记入 `ambiguous`。
 * 3. 同步改写 articles 与 series 的 `authorIds`、`translatorIds` 并保序去重。
 */
export function coalesceAuthorEntities<A extends AuthorRefHolder, S extends AuthorRefHolder>(
  authors: readonly Author[],
  articles: readonly A[],
  series: readonly S[],
  options: CoalesceOptions = {},
): CoalesceAuthorsResult<A, S> {
  const pinnedIds = options.pinnedIds;
  const idCounts = new Map<string, number>();
  for (const author of authors) {
    idCounts.set(author.id, (idCounts.get(author.id) ?? 0) + 1);
  }
  const isLocked = (id: string): boolean =>
    Boolean(pinnedIds?.has(id)) || (idCounts.get(id) ?? 0) > 1;
  const uniqueAuthors = [...authors];

  const byName = new Map<string, Author[]>();
  for (const author of uniqueAuthors) {
    if (isLocked(author.id)) continue;
    const key = normalizeName(author.canonicalName);
    const list = byName.get(key);
    if (list) list.push(author);
    else byName.set(key, [author]);
  }

  const stage1RemovedToTarget = new Map<string, string>();
  const stage1GroupsByTarget = new Map<string, MergedAuthorGroup>();
  const stage1Authors: Author[] = [];
  const emittedKeys = new Set<string>();

  for (const author of uniqueAuthors) {
    if (isLocked(author.id)) {
      stage1Authors.push({ ...author });
      continue;
    }
    const key = normalizeName(author.canonicalName);
    if (emittedKeys.has(key)) continue;
    emittedKeys.add(key);

    const siblings = byName.get(key) ?? [author];
    const target = pickGroupTarget(
      siblings,
      (item) => hasEffectiveAliases(item.canonicalName, item.aliases),
      options.preferredIds,
    );

    let mergedAuthor: Author = { ...target };
    const removedIds: string[] = [];
    for (const sibling of siblings) {
      if (sibling.id === target.id) continue;
      mergedAuthor = absorbAuthorMeta(mergedAuthor, sibling);
      stage1RemovedToTarget.set(sibling.id, target.id);
      removedIds.push(sibling.id);
    }
    stage1Authors.push(mergedAuthor);

    if (removedIds.length > 0) {
      stage1GroupsByTarget.set(target.id, {
        canonicalName: mergedAuthor.canonicalName,
        targetId: target.id,
        removedIds,
      });
    }
  }

  // 阶段二：无别名作者主名唯一命中存活作者 aliases
  const stage2RemovedToTarget = new Map<string, string>();
  const ambiguous: AmbiguousAliasMatch[] = [];
  const mutableById = new Map<string, Author>(stage1Authors.map((item) => [item.id, item]));

  for (const author of stage1Authors) {
    if (isLocked(author.id)) continue;
    if (hasEffectiveAliases(author.canonicalName, author.aliases)) continue;
    const normName = normalizeName(author.canonicalName);
    if (!normName) continue;

    const candidates = stage1Authors.filter((cand) => {
      if (cand.id === author.id) return false;
      if (isLocked(cand.id)) return false;
      return (cand.aliases ?? []).some((alias) => normalizeName(alias) === normName);
    });

    if (candidates.length === 1) {
      const target = candidates[0] as Author;
      const currentTarget = mutableById.get(target.id) ?? target;
      if (hasConflictingAuthorMeta(author, currentTarget)) continue;
      stage2RemovedToTarget.set(author.id, target.id);
      mutableById.set(target.id, absorbAuthorMeta(currentTarget, author));
    } else if (candidates.length > 1) {
      ambiguous.push({
        collection: 'authors',
        sourceId: author.id,
        sourceName: author.canonicalName,
        candidateIds: candidates.map((cand) => cand.id),
        candidateNames: candidates.map((cand) => cand.canonicalName),
      });
    }
  }

  const idMap = resolveTransitiveMap(stage1RemovedToTarget, stage2RemovedToTarget);

  const groupsByTarget = new Map<string, MergedAuthorGroup>();
  for (const [oldTargetId, group] of stage1GroupsByTarget) {
    const finalTargetId = stage2RemovedToTarget.get(oldTargetId) ?? oldTargetId;
    const targetAuthor = mutableById.get(finalTargetId);
    const existing = groupsByTarget.get(finalTargetId);
    if (existing) {
      existing.removedIds.push(...group.removedIds);
    } else {
      groupsByTarget.set(finalTargetId, {
        canonicalName: targetAuthor?.canonicalName ?? group.canonicalName,
        targetId: finalTargetId,
        removedIds: [...group.removedIds],
      });
    }
  }
  for (const [removedId, targetId] of stage2RemovedToTarget) {
    const targetAuthor = mutableById.get(targetId);
    const existing = groupsByTarget.get(targetId);
    if (existing) {
      if (!existing.removedIds.includes(removedId)) existing.removedIds.push(removedId);
    } else if (targetAuthor) {
      groupsByTarget.set(targetId, {
        canonicalName: targetAuthor.canonicalName,
        targetId,
        removedIds: [removedId],
      });
    }
  }

  const nextAuthors = stage1Authors
    .filter((item) => !stage2RemovedToTarget.has(item.id))
    .map((item) => mutableById.get(item.id) ?? item);
  const groups = [...groupsByTarget.values()];

  if (idMap.size === 0) {
    return {
      authors: nextAuthors,
      articles: [...articles],
      series: [...series],
      groups,
      ambiguous,
      idMap,
    };
  }

  const nextArticles = articles.map((article) => ({
    ...article,
    authorIds: rewriteIds(article.authorIds, idMap),
    translatorIds: rewriteIds(article.translatorIds, idMap),
  }));
  const nextSeries = series.map((item) => ({
    ...item,
    authorIds: rewriteIds(item.authorIds, idMap),
    translatorIds: rewriteIds(item.translatorIds, idMap),
  }));

  return {
    authors: nextAuthors,
    articles: nextArticles,
    series: nextSeries,
    groups,
    ambiguous,
    idMap,
  };
}

/**
 * 导入前清理重复作者（含主名归一化相同与无别名主名唯一命中别名）。
 * 纯函数：不修改入参。
 */
export function mergeDuplicateAuthors(
  db: RawDatabase,
  options: CoalesceOptions = {},
): AuthorMergeResult {
  const result = coalesceAuthorEntities(db.authors, db.articles, db.series, options);
  return {
    db: {
      ...db,
      authors: result.authors,
      articles: result.articles,
      series: result.series,
    },
    groups: result.groups,
    ambiguous: result.ambiguous,
  };
}
