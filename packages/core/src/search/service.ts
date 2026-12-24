/**
 * 搜索服务（design §11.7）：把「快照 + 正文」编成索引，并把命中翻译成可直接渲染的结果。
 *
 * 索引是懒构建的：第一次搜索或显式 `ready()` 时建好；库的 `revision` 变了就重建。
 * 结果里的片段优先来自正文（只在命中正文时读），否则退回简介，最后才读正文前 20 篇。
 */

import type { Library } from '../db/library.js';
import type { DBSnapshot } from '../db/snapshot.js';
import { articleSeriesPosition } from '../db/view.js';
import { buildSearchIndex } from './build.js';
import type { FilterKind, HitKind, SearchEngine, SearchHit } from './engine.js';
import { parseQuery } from './parse-query.js';
import {
  type PersonMatch,
  type PersonRole,
  resolvePeopleByName,
  type SearchPersonRef,
} from './people.js';
import { buildSnippets, type SnippetPart } from './snippet.js';

export interface SearchSeriesRef {
  id: string;
  title: string;
  status: 'ongoing' | 'completed';
  /** 文章在系列目录中的 1 基编号 */
  index: number;
  /** 系列目录总篇数 */
  total: number;
}

export interface SearchItem {
  kind: HitKind;
  id: string;
  title: string;
  subtitle: string;
  updatedAt: string;
  score: number;
  matchedFields: string[];
  badges: string[];
  snippets: SnippetPart[][];
  /** 命中文章/系列实际关联的、与本次查询匹配的人物 */
  matchedPeople?: SearchPersonRef[];
  /** 仅文章条目有：所属系列与篇号，供结果页按系列折叠 */
  series?: SearchSeriesRef;
}

export interface SearchResponse {
  items: SearchItem[];
  total: number;
  tookMs: number;
  indexSize: number;
  /** 查询串解析出的作者/译者；没有人物意图时为空数组 */
  people: PersonMatch[];
  /** 建索引时读不到正文的篇数（只用于日志/诊断） */
  missingContent: number;
  /** 本次检索被全局屏蔽列表隐藏的候选数量（非破坏性可选字段） */
  blockedCount?: number;
}

export interface SearchService {
  /** 构建/重建索引；并发调用共享同一次构建。 */
  ready(): Promise<void>;
  search(
    query: string,
    opts?: {
      filter?: FilterKind;
      limit?: number;
      tags?: readonly string[];
      excludeTags?: readonly string[];
      excludeTagIds?: readonly string[];
      blockedTags?: readonly string[];
      blockedTagIds?: readonly string[];
      authorIds?: readonly string[];
      translatorIds?: readonly string[];
      allowExcludeOnly?: boolean;
    },
  ): Promise<SearchResponse>;
  /** 强制下次搜索重建索引（导入/编辑后调用）。 */
  invalidate(): void;
  readonly indexSize: number;
}

const BODY_READ_LIMIT = 20;
const SNIPPET_LIMIT = 120;

const KIND_LABEL: Record<HitKind, string> = {
  article: '文章',
  series: '系列',
  tag: '标签',
};

/** 结果行上的人物 chip：只列出本次解析到、且确实关联该作品的人。 */
function matchedPeopleFor(
  hit: SearchHit,
  snapshot: DBSnapshot,
  people: readonly PersonMatch[],
  role: PersonRole | 'any',
): SearchPersonRef[] {
  if (people.length === 0 || hit.kind === 'tag') return [];
  const entity =
    hit.kind === 'article' ? snapshot.maps.articles.get(hit.id) : snapshot.maps.series.get(hit.id);
  if (!entity) return [];
  const authorIds = new Set(entity.authorIds);
  const translatorIds = new Set(entity.translatorIds);
  const out: SearchPersonRef[] = [];
  if (role !== 'translator') {
    for (const person of people) {
      if (authorIds.has(person.id)) out.push({ id: person.id, name: person.name, role: 'author' });
    }
  }
  if (role !== 'author') {
    for (const person of people) {
      if (translatorIds.has(person.id))
        out.push({ id: person.id, name: person.name, role: 'translator' });
    }
  }
  return out;
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}

export function createSearchService(library: Library): SearchService {
  let engine: SearchEngine | null = null;
  let snapshot: DBSnapshot | null = null;
  let builtRevision = -1;
  let missingContent = 0;
  let building: Promise<void> | null = null;

  const rebuild = async (): Promise<void> => {
    const current = library.snapshot();
    const loaded = library.current();
    if (!current || !loaded) {
      engine?.dispose();
      engine = null;
      snapshot = null;
      builtRevision = -1;
      return;
    }
    engine?.dispose();
    const built = await buildSearchIndex(current, { content: loaded.contents });
    engine = built.engine;
    snapshot = current;
    missingContent = built.missingContent;
    builtRevision = library.revision;
  };

  const ready = (): Promise<void> => {
    if (engine && builtRevision === library.revision) return Promise.resolve();
    building ??= rebuild().finally(() => {
      building = null;
    });
    return building;
  };

  const badgesFor = (hit: SearchHit, snap: DBSnapshot): string[] => {
    if (hit.kind === 'article') {
      const article = snap.maps.articles.get(hit.id);
      const out = [article?.type === 'series-entry' ? '系列文' : '短篇文'];
      const series = article?.seriesId ? snap.maps.series.get(article.seriesId) : undefined;
      if (series) out.push(series.status === 'completed' ? '已完结' : '连载中');
      return out;
    }
    if (hit.kind === 'series') {
      const series = snap.maps.series.get(hit.id);
      return [series?.status === 'completed' ? '已完结' : '连载中'];
    }
    if (hit.kind === 'tag') {
      const tag = snap.maps.tags.get(hit.id);
      const label =
        tag?.category === 'character'
          ? '角色'
          : tag?.category === 'plot'
            ? '情节'
            : tag?.category === 'series'
              ? '系列'
              : '主题';
      return [label];
    }
    return [];
  };

  const titleFor = (hit: SearchHit, snap: DBSnapshot): { title: string; subtitle: string } => {
    switch (hit.kind) {
      case 'article': {
        const article = snap.maps.articles.get(hit.id);
        return { title: article?.title ?? hit.id, subtitle: article?.summary ?? '' };
      }
      case 'series': {
        const series = snap.maps.series.get(hit.id);
        return { title: series?.title ?? hit.id, subtitle: series?.summary ?? '' };
      }
      case 'tag': {
        const tag = snap.maps.tags.get(hit.id);
        return {
          title: tag?.name ?? hit.id,
          subtitle: tag?.aliases?.length ? `别名：${tag.aliases.join('、')}` : KIND_LABEL.tag,
        };
      }
    }
  };

  const seriesRefFor = (hit: SearchHit, snap: DBSnapshot): SearchSeriesRef | undefined => {
    if (hit.kind !== 'article') return undefined;
    const position = articleSeriesPosition(snap, hit.id);
    if (!position) return undefined;
    return {
      id: position.series.id,
      title: position.series.title,
      status: position.series.status,
      index: position.index,
      total: position.series.articleIds.length,
    };
  };

  const search = async (
    query: string,
    opts: {
      filter?: FilterKind;
      limit?: number;
      tags?: readonly string[];
      excludeTags?: readonly string[];
      excludeTagIds?: readonly string[];
      blockedTags?: readonly string[];
      blockedTagIds?: readonly string[];
      authorIds?: readonly string[];
      translatorIds?: readonly string[];
      allowExcludeOnly?: boolean;
    } = {},
  ): Promise<SearchResponse> => {
    await ready();
    const snap = snapshot;
    if (!snap || !engine) {
      return {
        items: [],
        total: 0,
        tookMs: 0,
        indexSize: 0,
        missingContent: 0,
        people: [],
        blockedCount: 0,
      };
    }

    const started = performance.now();
    const limit = opts.limit ?? 50;
    const filter = opts.filter ?? 'all';
    const role: PersonRole | 'any' =
      filter === 'author' ? 'author' : filter === 'translator' ? 'translator' : 'any';
    const hasExplicitCreators =
      (opts.authorIds?.length ?? 0) > 0 || (opts.translatorIds?.length ?? 0) > 0;
    // 角色/情节筛选是标签检索，不能把同名作者误当成筛选条件。
    const peopleEnabled = filter !== 'tag-character' && filter !== 'tag-plot';
    let people: PersonMatch[] = peopleEnabled ? resolvePeopleByName(snap, query) : [];
    if (people.length === 0 && peopleEnabled && role !== 'any') {
      people = resolvePeopleByName(snap, query, { match: 'contains' });
    }
    if (role !== 'any') {
      people = people.filter((person) => person.roles.includes(role));
    }
    if (role !== 'any' && people.length === 0 && !hasExplicitCreators) {
      return {
        items: [],
        total: 0,
        tookMs: Math.round((performance.now() - started) * 10) / 10,
        indexSize: engine.size,
        missingContent,
        people: [],
        blockedCount: 0,
      };
    }
    let blockedCount = 0;
    const searchOptions = {
      ...(opts.filter ? { filter: opts.filter } : {}),
      ...(people.length > 0 ? { people: { ids: people.map((person) => person.id), role } } : {}),
      ...(opts.tags && opts.tags.length > 0 ? { tags: opts.tags } : {}),
      ...(opts.excludeTags && opts.excludeTags.length > 0 ? { excludeTags: opts.excludeTags } : {}),
      ...(opts.excludeTagIds && opts.excludeTagIds.length > 0
        ? { excludeTagIds: opts.excludeTagIds }
        : {}),
      ...(opts.blockedTags && opts.blockedTags.length > 0 ? { blockedTags: opts.blockedTags } : {}),
      ...(opts.blockedTagIds && opts.blockedTagIds.length > 0
        ? { blockedTagIds: opts.blockedTagIds }
        : {}),
      ...(opts.authorIds && opts.authorIds.length > 0 ? { authorIds: opts.authorIds } : {}),
      ...(opts.translatorIds && opts.translatorIds.length > 0
        ? { translatorIds: opts.translatorIds }
        : {}),
      ...(opts.allowExcludeOnly ? { allowExcludeOnly: true } : {}),
      onBlockedCount: (count: number) => {
        blockedCount = count;
      },
      limit,
    };
    const hits = engine.search(query, searchOptions);
    const parsed = parseQuery(query);
    const terms = [...parsed.phrases, ...parsed.terms].filter((term) => term.length > 0);

    // 先算出非正文片段，收集需要读正文的条目一次性 readMany，避免 20 次串行 IPC。
    const precomputed = hits.map((hit, index) => {
      const { title, subtitle } = titleFor(hit, snap);
      if (hit.kind !== 'article') {
        return {
          hit,
          title,
          subtitle,
          snippets: subtitle ? buildSnippets(subtitle, terms) : [],
          needBody: false,
        };
      }
      if (index >= BODY_READ_LIMIT) {
        return { hit, title, subtitle, snippets: [] as SnippetPart[][], needBody: false };
      }
      const article = snap.maps.articles.get(hit.id);
      const summary = article?.summary ?? '';
      const fromSummary = summary ? buildSnippets(summary, terms) : [];
      if (fromSummary.length > 0) {
        return { hit, title, subtitle, snippets: fromSummary, needBody: false };
      }
      return {
        hit,
        title,
        subtitle,
        snippets: [] as SnippetPart[][],
        needBody: hit.matchedFields.includes('body'),
      };
    });

    const needBodyIds = precomputed.filter((entry) => entry.needBody).map((entry) => entry.hit.id);
    let bodies = new Map<string, string>();
    if (needBodyIds.length > 0) {
      const loaded = library.current();
      if (loaded) {
        try {
          bodies = await loaded.contents.readMany(needBodyIds);
        } catch {
          bodies = new Map();
        }
      }
    }

    const items: SearchItem[] = precomputed.map(({ hit, title, subtitle, snippets, needBody }) => {
      let resolvedSnippets = snippets;
      if (needBody) {
        const body = bodies.get(hit.id);
        if (body) resolvedSnippets = buildSnippets(body, terms, { max: 2, radius: 40 });
      }
      const series = seriesRefFor(hit, snap);
      const peopleRefs = matchedPeopleFor(hit, snap, people, role);
      return {
        kind: hit.kind,
        id: hit.id,
        title,
        subtitle: truncate(subtitle, SNIPPET_LIMIT),
        updatedAt:
          hit.kind === 'article'
            ? (snap.maps.articles.get(hit.id)?.updatedAt ?? snap.manifest.updatedAt)
            : hit.kind === 'series'
              ? (snap.maps.series.get(hit.id)?.updatedAt ?? snap.manifest.updatedAt)
              : snap.manifest.updatedAt,
        score: hit.score,
        matchedFields: hit.matchedFields,
        badges: badgesFor(hit, snap),
        snippets: resolvedSnippets,
        ...(series ? { series } : {}),
        ...(peopleRefs.length > 0 ? { matchedPeople: peopleRefs } : {}),
      };
    });

    return {
      items,
      total: items.length,
      tookMs: Math.round((performance.now() - started) * 10) / 10,
      indexSize: engine.size,
      missingContent,
      people,
      blockedCount,
    };
  };

  return {
    ready,
    search,
    invalidate() {
      builtRevision = -1;
    },
    get indexSize() {
      return engine?.size ?? 0;
    },
  };
}
