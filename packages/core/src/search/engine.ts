/**
 * 搜索引擎适配层（design §11.4）。
 *
 * 只有这个文件 import `flexsearch`；换成别的引擎只需重写 `createSearchEngine`。
 * 索引字段先用自己的分词器切好，FlexSearch 只负责召回。
 */
import type { TagCategory } from '@tpr/schema';
import { Index } from 'flexsearch';
import { isEmptyQuery, normalizeTagName, parseQuery } from './parse-query.js';
import type { PeopleFilter } from './people.js';
import { bigramsOnly, isCjk, tokenizeZh } from './tokenize.js';

export type HitKind = 'article' | 'series' | 'tag';

export type FilterKind =
  | 'all'
  | 'short'
  | 'series'
  | 'author'
  | 'translator'
  | 'tag-character'
  | 'tag-plot';

export const FIELD_NAMES = ['title', 'summary', 'body', 'people', 'tags'] as const;
export type FieldName = (typeof FIELD_NAMES)[number];

/** 字段权重：标题最高，正文最低（design §11.5） */
export const FIELD_WEIGHTS: Record<FieldName, number> = {
  title: 3,
  people: 2.2,
  tags: 2,
  summary: 1.2,
  body: 1,
};

export interface SearchFieldTokens {
  title?: readonly string[];
  summary?: readonly string[];
  body?: readonly string[];
  people?: readonly string[];
  tags?: readonly string[];
}

export interface SearchDoc {
  rid: string;
  kind: HitKind;
  id: string;
  updatedAt: string;
  /** 虚拟标签：`v:short` / `v:series-entry` / `v:completed` / `v:ongoing` */
  virtual: string[];
  /** 关联的角色/情节/主题标签归一化名，供 `#标签名` 精确检索 */
  tagNames: string[];
  /** 关联标签的实体 id，供「屏蔽标签」按 id 精确排除（重命名/别名不会漏） */
  tagIds?: readonly string[];
  /** 关联作者实体 id，供人物检索按 id 精确过滤 */
  authorIds?: readonly string[];
  /** 关联译者实体 id，供人物检索按 id 精确过滤 */
  translatorIds?: readonly string[];
  category?: TagCategory;
  tokens: SearchFieldTokens;
}

export interface SearchHit {
  kind: HitKind;
  id: string;
  score: number;
  matchedFields: string[];
}

export interface SearchOptions {
  filter?: FilterKind;
  limit?: number;
  /** 调用方显式选中的标签名（如多选筛选器），与查询串里的 `#标签` 一起按 AND 过滤。 */
  tags?: readonly string[];
  /** 需要排除的标签归一化名（设置里的屏蔽名单或本次临时排除）；命中任一即不返回。 */
  excludeTags?: readonly string[];
  /** 需要排除的标签实体 id；与 `excludeTags` 同时生效，优先按 id 精确匹配。 */
  excludeTagIds?: readonly string[];
  /** 仅用于统计被全局屏蔽列表隐藏的候选数量（同样会从结果中排除）。 */
  blockedTags?: readonly string[];
  /** 仅用于统计被全局屏蔽列表隐藏的候选数量（按 id 精确匹配，同样会从结果中排除）。 */
  blockedTagIds?: readonly string[];
  /** 当传入 blockedTags/blockedTagIds 时，回调本次被全局屏蔽隐藏的候选数。 */
  onBlockedCount?: (count: number) => void;
  /** 人物过滤；ids 为空表示显式要求「没有匹配人物」，结果应为空。 */
  people?: PeopleFilter;
  /** 显式作者过滤（AND 交集，文档必须包含全部指定作者 id）。 */
  authorIds?: readonly string[];
  /** 显式译者过滤（AND 交集，文档必须包含全部指定译者 id）。 */
  translatorIds?: readonly string[];
  /** 允许在查询词和显式包含条件均为空时，仅按临时排除返回剩余作品。 */
  allowExcludeOnly?: boolean;
}

export interface SearchEngine {
  add(docs: readonly SearchDoc[]): void;
  remove(rids: readonly string[]): void;
  search(query: string, opts?: SearchOptions): SearchHit[];
  readonly size: number;
  dispose(): void;
}

const MAX_QUERY_TOKENS = 64;
const MAX_DOC_TOKENS = 4096;
const MAX_TOKEN_LENGTH = 64;
const DEFAULT_LIMIT = 50;

interface FlexIndex {
  add(id: string, content: string): unknown;
  remove(id: string): unknown;
  search(query: string, options?: { limit?: number }): unknown;
}

/** 索引内部只留元数据与 O(1) 过滤集合，不保留 `tokens` 数组（design §11.3）。 */
interface IndexedDoc {
  rid: string;
  kind: HitKind;
  id: string;
  updatedAt: string;
  virtual: ReadonlySet<string>;
  tagNames: ReadonlySet<string>;
  tagIds: ReadonlySet<string>;
  authorIds: ReadonlySet<string>;
  translatorIds: ReadonlySet<string>;
  category?: TagCategory | undefined;
}

function createFieldIndex(): FlexIndex {
  return new Index({ tokenize: 'strict', resolution: 9 }) as unknown as FlexIndex;
}

function toIds(result: unknown): string[] {
  if (!Array.isArray(result)) return [];
  const ids: string[] = [];
  for (const item of result) {
    if (typeof item === 'string' || typeof item === 'number') ids.push(String(item));
  }
  return ids;
}

function sanitizeTokens(tokens: readonly string[], maxTokens: number): string[] {
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) continue;
    seen.add(token);
    if (seen.size >= maxTokens) break;
  }
  return [...seen];
}

export function createSearchEngine(): SearchEngine {
  const docs = new Map<string, IndexedDoc>();
  const indexes = new Map<FieldName, FlexIndex>();
  for (const field of FIELD_NAMES) indexes.set(field, createFieldIndex());

  const matchesFilter = (doc: IndexedDoc, filter: FilterKind): boolean => {
    switch (filter) {
      case 'all':
        return true;
      case 'short':
        return doc.kind === 'article' && doc.virtual.has('v:short');
      case 'series':
        return doc.kind === 'series';
      case 'author':
      case 'translator':
        return doc.kind === 'article' || doc.kind === 'series';
      case 'tag-character':
        return doc.kind === 'tag' && doc.category === 'character';
      case 'tag-plot':
        return doc.kind === 'tag' && doc.category === 'plot';
      default:
        return true;
    }
  };

  const hasOverlap = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean => {
    if (left.size === 0 || right.size === 0) return false;
    const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
    for (const value of smaller) {
      if (larger.has(value)) return true;
    }
    return false;
  };

  const matchesPeople = (
    doc: IndexedDoc,
    people: PeopleFilter | undefined,
    ids: ReadonlySet<string>,
  ): boolean => {
    if (!people) return true;
    if (ids.size === 0) return false;
    if (people.role === 'author') return hasOverlap(doc.authorIds, ids);
    if (people.role === 'translator') return hasOverlap(doc.translatorIds, ids);
    return hasOverlap(doc.authorIds, ids) || hasOverlap(doc.translatorIds, ids);
  };

  const add = (incoming: readonly SearchDoc[]) => {
    for (const doc of incoming) {
      docs.set(doc.rid, {
        rid: doc.rid,
        kind: doc.kind,
        id: doc.id,
        updatedAt: doc.updatedAt,
        virtual: new Set(doc.virtual),
        tagNames: new Set(doc.tagNames),
        tagIds: new Set(doc.tagIds ?? []),
        authorIds: new Set(doc.authorIds ?? []),
        translatorIds: new Set(doc.translatorIds ?? []),
        category: doc.category,
      });
      for (const field of FIELD_NAMES) {
        const tokens = doc.tokens[field];
        if (!tokens || tokens.length === 0) continue;
        const index = indexes.get(field);
        index?.add(doc.rid, sanitizeTokens(tokens, MAX_DOC_TOKENS).join(' '));
      }
    }
  };

  const remove = (rids: readonly string[]) => {
    for (const rid of rids) {
      if (!docs.has(rid)) continue;
      docs.delete(rid);
      for (const field of FIELD_NAMES) {
        const index = indexes.get(field);
        index?.remove(rid);
      }
    }
  };

  const run = (
    tokens: readonly string[],
    parsed: ReturnType<typeof parseQuery>,
    opts: SearchOptions,
    explicitTags: readonly string[],
  ): SearchHit[] => {
    const filter = opts.filter ?? 'all';
    const requiredAuthorIds = (opts.authorIds ?? []).filter((id) => id.length > 0);
    const requiredTranslatorIds = (opts.translatorIds ?? []).filter((id) => id.length > 0);
    const hasExplicitCreators = requiredAuthorIds.length > 0 || requiredTranslatorIds.length > 0;
    // 人物筛选必须有人物实体（或显式作者/译者筛选胶囊）；否则会把「所有文章」误当成人物结果。
    if ((filter === 'author' || filter === 'translator') && !opts.people && !hasExplicitCreators) {
      opts.onBlockedCount?.(0);
      return [];
    }
    const limit = opts.limit ?? DEFAULT_LIMIT;
    const peopleIds = new Set(opts.people?.ids ?? []);
    const scoreByRid = new Map<string, number>();
    const fieldsByRid = new Map<string, Set<string>>();

    for (const field of FIELD_NAMES) {
      const index = indexes.get(field);
      if (!index) continue;
      for (const token of tokens) {
        for (const rid of toIds(index.search(token, { limit: docs.size || 1 }))) {
          const doc = docs.get(rid);
          if (!doc) continue;
          if (!matchesFilter(doc, filter)) continue;
          if (!matchesPeople(doc, opts.people, peopleIds)) continue;
          scoreByRid.set(rid, (scoreByRid.get(rid) ?? 0) + FIELD_WEIGHTS[field]);
          const fields = fieldsByRid.get(rid) ?? new Set<string>();
          fields.add(field);
          fieldsByRid.set(rid, fields);
        }
      }
    }

    const requireVirtual = parsed.virtualTags;
    const excludeVirtual = new Set(parsed.excludeVirtualTags);
    const requireTags = [...new Set([...parsed.tagNames.map(normalizeTagName), ...explicitTags])];
    const excludeNames = new Set(
      [...(opts.excludeTags ?? []), ...parsed.excludeTagNames]
        .map(normalizeTagName)
        .filter((name) => name.length > 0),
    );
    const excludeIds = new Set((opts.excludeTagIds ?? []).filter((id) => id.length > 0));
    const blockedNames = new Set(
      (opts.blockedTags ?? []).map(normalizeTagName).filter((name) => name.length > 0),
    );
    const blockedIds = new Set((opts.blockedTagIds ?? []).filter((id) => id.length > 0));

    const matchesSet = (
      doc: IndexedDoc,
      ids: ReadonlySet<string>,
      names: ReadonlySet<string>,
    ): boolean => {
      if (ids.size === 0 && names.size === 0) return false;
      if (doc.kind === 'tag' && ids.has(doc.id)) return true;
      if (hasOverlap(doc.tagIds, ids)) return true;
      return hasOverlap(doc.tagNames, names);
    };

    const matchesCreators = (doc: IndexedDoc): boolean => {
      if (!hasExplicitCreators) return true;
      if (doc.kind === 'tag') return false;
      if (requiredAuthorIds.length > 0 && !requiredAuthorIds.every((id) => doc.authorIds.has(id))) {
        return false;
      }
      if (
        requiredTranslatorIds.length > 0 &&
        !requiredTranslatorIds.every((id) => doc.translatorIds.has(id))
      ) {
        return false;
      }
      return true;
    };

    const suppressTagDocs =
      tokens.length === 0 &&
      requireTags.length === 0 &&
      requireVirtual.length === 0 &&
      (hasExplicitCreators || opts.allowExcludeOnly === true) &&
      filter !== 'tag-character' &&
      filter !== 'tag-plot';

    let blockedCount = 0;
    const candidates: SearchHit[] = [];
    const consider = (doc: IndexedDoc, score: number) => {
      if (suppressTagDocs && doc.kind === 'tag') return;
      if (!matchesFilter(doc, filter)) return;
      if (!matchesPeople(doc, opts.people, peopleIds)) return;
      if (!matchesCreators(doc)) return;
      if (!requireVirtual.every((tag) => doc.virtual.has(tag))) return;
      if (requireTags.length > 0 && !requireTags.every((name) => doc.tagNames.has(name))) return;
      if (excludeVirtual.size > 0 && hasOverlap(doc.virtual, excludeVirtual)) return;
      if (matchesSet(doc, excludeIds, excludeNames)) return;
      if (matchesSet(doc, blockedIds, blockedNames)) {
        blockedCount += 1;
        return;
      }
      candidates.push({
        kind: doc.kind,
        id: doc.id,
        score,
        matchedFields: [...(fieldsByRid.get(doc.rid) ?? [])],
      });
    };

    if (tokens.length === 0) {
      for (const doc of docs.values()) consider(doc, 0);
    } else {
      for (const [rid, score] of scoreByRid) {
        const doc = docs.get(rid);
        if (doc) consider(doc, score);
      }
    }

    opts.onBlockedCount?.(blockedCount);

    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aTime = docs.get(ridOf(a))?.updatedAt ?? '';
      const bTime = docs.get(ridOf(b))?.updatedAt ?? '';
      if (bTime !== aTime) return bTime > aTime ? 1 : -1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    return candidates.slice(0, limit);
  };

  const search = (query: string, opts: SearchOptions = {}): SearchHit[] => {
    const parsed = parseQuery(query);
    const explicitTags = [
      ...new Set((opts.tags ?? []).map(normalizeTagName).filter((name) => name.length > 0)),
    ];
    const hasCreators = (opts.authorIds?.length ?? 0) > 0 || (opts.translatorIds?.length ?? 0) > 0;
    const hasTempExclude =
      opts.allowExcludeOnly === true &&
      ((opts.excludeTags?.length ?? 0) > 0 || (opts.excludeTagIds?.length ?? 0) > 0);
    if (isEmptyQuery(parsed) && explicitTags.length === 0 && !hasCreators && !hasTempExclude) {
      opts.onBlockedCount?.(0);
      return [];
    }

    // 索引里的 CJK 串存的是「整串 + 二元组」，查询串里的长 CJK 词必须同样拆成二元组，
    // 否则「魔理沙」这个 3 字词在索引中不存在，会漏召回。
    const queryTokens = [
      ...parsed.phrases.map((phrase) => phrase.normalize('NFKC').toLowerCase()),
      ...tokenizeZh(parsed.terms.join(' ')),
    ].flatMap((token) => (isCjk(token) && token.length > 2 ? bigramsOf(token) : [token]));
    const baseTokens = sanitizeTokens(queryTokens, MAX_QUERY_TOKENS);

    const first = run(baseTokens, parsed, opts, explicitTags);
    if (first.length > 0 || parsed.terms.length === 0) return first;

    // 第二段：只保留二元组，放宽召回
    const relaxed = sanitizeTokens(bigramsOnly(baseTokens), MAX_QUERY_TOKENS);
    if (relaxed.length === 0) return first;
    return run(relaxed, parsed, opts, explicitTags);
  };

  return {
    add,
    remove,
    search,
    get size() {
      return docs.size;
    },
    dispose() {
      docs.clear();
      indexes.clear();
    },
  };
}

function ridOf(hit: SearchHit): string {
  const prefix = hit.kind === 'article' ? 'a' : hit.kind === 'series' ? 's' : 't';
  return `${prefix}:${hit.id}`;
}

function bigramsOf(token: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < token.length; i++) out.push(token.slice(i, i + 2));
  return out;
}
