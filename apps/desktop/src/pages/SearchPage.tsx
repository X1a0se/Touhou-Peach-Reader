import {
  type BlockedDisplayMode,
  evaluateWorkBlockStatus,
  type FilterKind,
  filterByWordCountRange,
  filterTags,
  type SearchItem,
  type SearchPersonRef,
  sortByWordCount,
  summarizeBlockedCounts,
  sumWordCounts,
  WORD_COUNT_RANGES,
  type WorkBlockStatus,
  type WordCountRange,
} from '@tpr/core';
import { isR18Tag } from '@tpr/schema';
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router';
import { useBlocklist } from '../blocklist/BlocklistProvider.js';
import { useReportRouteLoading } from '../components/motion/RouteLoadingContext.js';
import { BlockedHiddenEmptyState } from '../components/work/BlockedWorkState.js';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useWordCounts } from '../library/useWordCounts.js';
import { canonicalPath } from '../motion/interaction.js';
import { useDelayedFlag } from '../motion/useDelayedFlag.js';
import { useLocalFlash } from '../motion/useLocalEnter.js';
import { useReducedMotion } from '../motion/useReducedMotion.js';
import { type PersonSearchIntent, readPersonIntent } from '../search/personIntent.js';
import { SearchResults, type SearchViewMode } from '../search/SearchResults.js';
import {
  DelayedSearchResultsSkeleton,
  SearchResultsSkeleton,
} from '../search/SearchResultsSkeleton.js';
import { SearchTagFilter } from '../search/SearchTagFilter.js';
import {
  applyTagSuggestion,
  computeTagSuggestions,
  type TagSuggestion,
} from '../search/suggest.js';
import { canonicalQuery, readTagIntent, resolveTagAck, type TagAck } from '../search/tagIntent.js';
import { normalizeSelectedTags, toggleSelectedTag } from '../search/tags.js';
import { useSearch } from '../search/useSearch.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

type SearchSortMode = 'relevance' | 'words-asc' | 'words-desc';

const FILTERS: ReadonlyArray<{ value: FilterKind; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'short', label: '短篇' },
  { value: 'series', label: '系列' },
  { value: 'author', label: '作者' },
  { value: 'translator', label: '译者' },
  { value: 'tag-character', label: '角色' },
  { value: 'tag-plot', label: '情节' },
];

export function SearchPage() {
  const services = useServices();
  const { status: libraryStatus, snapshot } = useLibraryContext();
  const blocklist = useBlocklist();
  const { settings } = useSettingsContext();
  const [applyBlocklist, setApplyBlocklist] = useState(true);
  const [displayModeOverride, setDisplayModeOverride] = useState<BlockedDisplayMode | null>(null);
  const [viewMode, setViewMode] = useState<SearchViewMode>('list');
  const [wordCountRange, setWordCountRange] = useState<WordCountRange>('all');
  const [sortMode, setSortMode] = useState<SearchSortMode>('relevance');
  const displayMode = displayModeOverride ?? settings.blockedDisplayMode;
  const search = useSearch(services, libraryStatus === 'ready');
  const [params, setParams] = useSearchParams();
  const queryParam = params.get('q') ?? '';
  const tagParamKey = JSON.stringify(params.getAll('tag'));
  const tagParams = useMemo(
    () => normalizeSelectedTags(JSON.parse(tagParamKey) as string[]),
    [tagParamKey],
  );
  const tagSelectionKey = JSON.stringify(tagParams);
  const location = useLocation();
  const navigationType = useNavigationType();

  const path = canonicalPath(location.pathname, location.search);
  const nav = useRef<{ key: string; path: string; previousPath: string | null } | null>(null);
  if (nav.current === null || nav.current.key !== location.key) {
    nav.current = { key: location.key, path, previousPath: nav.current?.path ?? null };
  }
  const reduced = useReducedMotion(settings.reduceMotion);
  const personIntent = useMemo(() => readPersonIntent(location.state), [location.state]);
  const [activePerson, setActivePerson] = useState<PersonSearchIntent | null>(null);
  const consumedPersonKey = useRef<string | null>(null);
  const intent = useMemo(() => readTagIntent(location.state), [location.state]);
  const [consumedKey, setConsumedKey] = useState<string | null>(null);
  const [ack, setAck] = useState<TagAck | null>(null);
  const nextAck = resolveTagAck({
    intent,
    navigationType,
    locationKey: location.key,
    path: nav.current.path,
    previousPath: nav.current.previousPath,
    consumedKey,
    status: search.status,
    request: search.request,
    total: search.total,
  });
  useEffect(() => {
    if (nextAck === null) return;
    setConsumedKey(nextAck.key);
    setAck(nextAck);
  }, [nextAck]);
  const countRef = useLocalFlash<HTMLSpanElement>(
    ack?.kind === 'results' ? ack.key : null,
    reduced,
  );
  const emptyTitleRef = useLocalFlash<HTMLHeadingElement>(
    ack?.kind === 'zero' ? ack.key : null,
    reduced,
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);

  // URL -> 搜索状态
  const appliedUrl = useRef<string | null>(null);
  useEffect(() => {
    const urlKey = JSON.stringify([queryParam, tagParamKey]);
    if (appliedUrl.current === urlKey) return;
    appliedUrl.current = urlKey;
    if (queryParam !== search.query) search.setQuery(queryParam);
    if (tagSelectionKey !== JSON.stringify(search.tags)) search.setTags(tagParams);
  }, [
    queryParam,
    tagParamKey,
    tagParams,
    tagSelectionKey,
    search.query,
    search.tags,
    search.setQuery,
    search.setTags,
  ]);

  const syncParams = useCallback(
    (nextQuery: string, nextTags: readonly string[]) => {
      const next = new URLSearchParams();
      if (nextQuery) next.set('q', nextQuery);
      for (const tag of nextTags) next.append('tag', tag);
      setParams(next, { replace: true });
    },
    [setParams],
  );

  const changeQuery = (value: string) => {
    search.setQuery(value);
    syncParams(value, search.tags);
  };

  const changeTags = (values: readonly string[]) => {
    const next = normalizeSelectedTags(values);
    search.setTags(next);
    syncParams(search.query, next);
  };

  useEffect(() => {
    if (personIntent === null || navigationType !== 'PUSH') return;
    if (location.key.length === 0 || consumedPersonKey.current === location.key) return;
    consumedPersonKey.current = location.key;
    setActivePerson(personIntent);
    search.setFilter(personIntent.role);
    if (canonicalQuery(search.query) !== canonicalQuery(personIntent.query)) {
      search.setQuery(personIntent.query);
      syncParams(personIntent.query, search.tags);
    }
  }, [
    personIntent,
    navigationType,
    location.key,
    search.query,
    search.tags,
    search.setFilter,
    search.setQuery,
    syncParams,
  ]);

  const suggestion = useMemo(
    () => computeTagSuggestions(search.query, caret, snapshot?.tags ?? []),
    [search.query, caret, snapshot],
  );
  const groupedSuggestions = useMemo(() => {
    if (!suggestion) return { groups: [], flat: [] as TagSuggestion[] };
    const chars = suggestion.items.filter((item) => item.category === 'character');
    const plots = suggestion.items.filter((item) => item.category === 'plot');
    const others = suggestion.items.filter(
      (item) => item.category !== 'character' && item.category !== 'plot',
    );
    const groups: Array<{
      key: 'character' | 'plot' | 'other';
      label: string;
      items: TagSuggestion[];
      offset: number;
    }> = [];
    let offset = 0;
    if (chars.length > 0) {
      groups.push({ key: 'character', label: '角色标签（character）', items: chars, offset });
      offset += chars.length;
    }
    if (plots.length > 0) {
      groups.push({ key: 'plot', label: '剧情标签（plot）', items: plots, offset });
      offset += plots.length;
    }
    if (others.length > 0) {
      groups.push({ key: 'other', label: '状态与其他标签', items: others, offset });
    }
    return { groups, flat: [...chars, ...plots, ...others] };
  }, [suggestion]);
  const open = focused && suggestion !== null;
  const activeIndex =
    groupedSuggestions.flat.length > 0 ? Math.min(active, groupedSuggestions.flat.length - 1) : 0;

  const applySuggestion = (item: TagSuggestion) => {
    if (!suggestion) return;
    const next = applyTagSuggestion(search.query, caret, suggestion, item.name);
    changeQuery(next.query);
    setActive(0);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };

  const triggerHashSuggest = () => {
    const base = search.query.endsWith('#')
      ? search.query
      : search.query.length === 0 || search.query.endsWith(' ')
        ? `${search.query}#`
        : `${search.query} #`;
    changeQuery(base);
    setFocused(true);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(base.length, base.length);
      setCaret(base.length);
    });
  };

  const selectPerson = useCallback(
    (person: SearchPersonRef) => {
      setActivePerson({
        source: 'person',
        personId: person.id,
        personName: person.name,
        role: person.role,
        query: person.name,
      });
      search.setFilter(person.role);
    },
    [search.setFilter],
  );

  const personBanner =
    activePerson !== null &&
    canonicalQuery(search.query) === canonicalQuery(activePerson.query) &&
    search.filter === activePerson.role
      ? activePerson
      : null;

  const missingPerson =
    (search.filter === 'author' || search.filter === 'translator') &&
    canonicalQuery(search.query).length > 0 &&
    search.status === 'done' &&
    search.total === 0 &&
    search.people.length === 0;

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!open || !suggestion || groupedSuggestions.flat.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((value) => (value + 1) % groupedSuggestions.flat.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(
        (value) => (value - 1 + groupedSuggestions.flat.length) % groupedSuggestions.flat.length,
      );
    } else if (event.key === 'Enter') {
      const item = groupedSuggestions.flat[activeIndex];
      if (!item) return;
      event.preventDefault();
      applySuggestion(item);
    } else if (event.key === 'Escape') {
      setFocused(false);
    }
  };

  const discoveryTags = useMemo(() => {
    const allTags = filterTags(snapshot?.tags ?? [], {
      blockedTagIds: applyBlocklist ? blocklist.ids : undefined,
    });
    const chars = allTags.filter((t) => t.category === 'character').slice(0, 12);
    const plots = allTags.filter((t) => t.category === 'plot').slice(0, 14);
    return { chars, plots };
  }, [snapshot, applyBlocklist, blocklist.ids]);

  const hasCriteria = search.query.trim().length > 0 || search.tags.length > 0;
  const isIndexing = libraryStatus === 'ready' && search.status === 'indexing';
  const isResultLoading =
    libraryStatus === 'ready' &&
    hasCriteria &&
    (search.status === 'running' || search.status === 'indexing');

  // 超过 150ms 才驱动主区顶部极细加载条与结果骨架屏，避免本地毫秒级检索闪烁
  useReportRouteLoading(isIndexing || isResultLoading);
  const showDelayedResultSkeleton = useDelayedFlag(isResultLoading, 150);

  // 仅当新一轮检索完成时，对结果列表施加轻量淡入上浮过渡（不重挂载输入框与筛选栏）
  const [resultsEntering, setResultsEntering] = useState(false);
  const lastAnimatedSeqRef = useRef<number | null>(null);
  const currentSeq = search.request?.seq ?? null;

  useEffect(() => {
    if (reduced || search.status !== 'done' || currentSeq === null || search.total === 0) {
      setResultsEntering(false);
      return;
    }
    if (lastAnimatedSeqRef.current === currentSeq) return;
    lastAnimatedSeqRef.current = currentSeq;
    setResultsEntering(true);
    const timer = setTimeout(() => setResultsEntering(false), 420);
    return () => clearTimeout(timer);
  }, [reduced, search.status, currentSeq, search.total]);

  const isDiscovery =
    search.status === 'idle' &&
    search.query.trim().length === 0 &&
    search.tags.length === 0 &&
    libraryStatus === 'ready';

  const evaluatedSearch = useMemo(() => {
    const statusByKey = new Map<string, WorkBlockStatus>();
    const evaluatedItems: { item: SearchItem; blockStatus: WorkBlockStatus }[] = [];
    const emptySet: ReadonlySet<string> = new Set();
    const blockedTagIds = applyBlocklist ? blocklist.idSet : emptySet;
    const hideR18 = !settings.showR18;

    for (const item of search.items) {
      const key = `${item.kind}:${item.id}`;
      let blockStatus: WorkBlockStatus = {
        blocked: false,
        byR18: false,
        matchedBlockedTags: [],
        reasonKind: 'none',
      };
      if (snapshot && item.kind === 'article') {
        const article = snapshot.maps.articles.get(item.id);
        if (article) {
          blockStatus = evaluateWorkBlockStatus(article, snapshot, { blockedTagIds, hideR18 });
        }
      } else if (snapshot && item.kind === 'series') {
        const series = snapshot.maps.series.get(item.id);
        if (series) {
          blockStatus = evaluateWorkBlockStatus(series, snapshot, { blockedTagIds, hideR18 });
        }
      } else if (snapshot && item.kind === 'tag') {
        const tag = snapshot.maps.tags.get(item.id);
        const byTag = blockedTagIds.has(item.id);
        const byR18Tag = Boolean(tag && tag.category === 'plot' && isR18Tag(tag));
        const byR18 = (hideR18 && byR18Tag) || (byTag && byR18Tag);
        if (byTag || byR18) {
          blockStatus = {
            blocked: true,
            byR18,
            matchedBlockedTags: tag ? [{ id: tag.id, name: tag.name, category: tag.category }] : [],
            reasonKind: byR18 && !byTag ? 'r18-only' : byR18 ? 'r18-only' : 'tags-only',
          };
        }
      }
      statusByKey.set(key, blockStatus);
      evaluatedItems.push({ item, blockStatus });
    }

    // 也为折叠后的系列组头补充系列级屏蔽状态
    if (snapshot) {
      for (const item of search.items) {
        if (item.series?.id) {
          const sKey = `series:${item.series.id}`;
          if (!statusByKey.has(sKey)) {
            const series = snapshot.maps.series.get(item.series.id);
            if (series) {
              statusByKey.set(
                sKey,
                evaluateWorkBlockStatus(series, snapshot, { blockedTagIds, hideR18 }),
              );
            }
          }
        }
      }
    }

    const { blockedCount, blockedByR18Count } = summarizeBlockedCounts(evaluatedItems);
    const visibleItems =
      displayMode === 'hide'
        ? evaluatedItems.filter((entry) => !entry.blockStatus.blocked).map((entry) => entry.item)
        : evaluatedItems.map((entry) => entry.item);

    return { visibleItems, statusByKey, blockedCount, blockedByR18Count };
  }, [search.items, snapshot, applyBlocklist, blocklist.idSet, settings.showR18, displayMode]);

  const needsWordCounts =
    wordCountRange !== 'all' || sortMode === 'words-asc' || sortMode === 'words-desc';

  const resultArticleIds = useMemo(() => {
    if (!needsWordCounts || !snapshot) return [] as string[];
    const ids: string[] = [];
    for (const item of evaluatedSearch.visibleItems) {
      if (item.kind === 'article') {
        ids.push(item.id);
      } else if (item.kind === 'series') {
        const series = snapshot.maps.series.get(item.id);
        if (series) ids.push(...series.articleIds);
      }
    }
    return ids;
  }, [needsWordCounts, evaluatedSearch.visibleItems, snapshot]);

  const { counts: wordCounts, loading: wordCountsLoading } = useWordCounts(
    resultArticleIds,
    needsWordCounts,
  );

  const displayedItems = useMemo(() => {
    if (!needsWordCounts || !snapshot) return evaluatedSearch.visibleItems;
    const itemWordCount = (item: SearchItem): number | undefined => {
      if (item.kind === 'article') return wordCounts.get(item.id);
      if (item.kind === 'series') {
        const series = snapshot.maps.series.get(item.id);
        return series ? sumWordCounts(series.articleIds, wordCounts) : undefined;
      }
      return undefined;
    };
    const ranged =
      wordCountRange === 'all' || wordCountsLoading
        ? evaluatedSearch.visibleItems
        : filterByWordCountRange(evaluatedSearch.visibleItems, wordCountRange, itemWordCount);
    if (sortMode === 'words-asc') return sortByWordCount(ranged, 'asc', itemWordCount);
    if (sortMode === 'words-desc') return sortByWordCount(ranged, 'desc', itemWordCount);
    return ranged;
  }, [
    needsWordCounts,
    evaluatedSearch.visibleItems,
    snapshot,
    sortMode,
    wordCountRange,
    wordCounts,
    wordCountsLoading,
  ]);

  const resetSearch = () => {
    changeQuery('');
    changeTags([]);
    search.setFilter('all');
    setWordCountRange('all');
    setSortMode('relevance');
    setActivePerson(null);
    setDisplayModeOverride(null);
  };

  return (
    <div className="flex flex-col gap-5">
      {/* ==================== 页头 ==================== */}
      <section
        aria-labelledby="searchPageHeading"
        className="flex flex-wrap items-end justify-between gap-4"
      >
        <div className="min-w-0">
          <p className="tpr-font-mono-num m-0 text-[11.5px] font-semibold tracking-[0.12em] text-[var(--tpr-meta)] uppercase">
            全文检索与多维筛选 · FULL-TEXT SEARCH
          </p>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-3">
            <h1
              id="searchPageHeading"
              className="tpr-font-display m-0 text-[28px] font-bold leading-[1.3] text-[var(--tpr-fg)]"
            >
              全文搜索
            </h1>
            <p className="m-0 text-[13.5px] text-[var(--tpr-muted)]">
              {search.status === 'indexing'
                ? '正在建立全文索引…'
                : '毫秒级检索标题、简介、正文、作者、译者、别名与双类标签'}
            </p>
          </div>
        </div>
      </section>

      {/* ==================== 一、顶部主搜索栏 + # 标签联想浮层 ==================== */}
      <section aria-label="主搜索与多条件筛选" className="flex flex-col gap-3.5">
        <div className="relative">
          <label htmlFor="main-search-input" className="sr-only">
            搜索标题、正文、作者、译者，或输入 # 联想标签
          </label>
          <div className="tpr-search-hero-box">
            <svg
              className="pointer-events-none absolute left-4 h-[18px] w-[18px] text-[var(--tpr-muted)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7.5" />
              <path d="M20 20l-3.8-3.8" />
            </svg>

            <input
              id="main-search-input"
              // biome-ignore lint/a11y/noAutofocus: 搜索页的主输入框
              autoFocus
              ref={inputRef}
              value={search.query}
              onChange={(event) => {
                changeQuery(event.target.value);
                setCaret(event.target.selectionStart ?? event.target.value.length);
              }}
              onKeyDown={onKeyDown}
              onKeyUp={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
              onClick={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
              onFocus={() => setFocused(true)}
              onBlur={() => window.setTimeout(() => setFocused(false), 120)}
              placeholder="搜索标题、正文、作者、译者，输入 # 筛选或 -# 临时排除标签…"
              role="combobox"
              aria-label="搜索关键词"
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls="search-tag-suggestions"
              className="tpr-search-hero-input"
            />

            <div className="absolute right-3 flex items-center gap-1.5">
              {search.query.length > 0 ? (
                <button
                  type="button"
                  aria-label="清空输入内容"
                  onClick={() => {
                    changeQuery('');
                    inputRef.current?.focus();
                  }}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border-0 bg-transparent text-[var(--tpr-muted)] hover:bg-[var(--tpr-surface-hover)] hover:text-[var(--tpr-fg)]"
                >
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              ) : null}

              <button
                type="button"
                onClick={triggerHashSuggest}
                className="tpr-font-mono-num inline-flex h-7 items-center gap-1 rounded-md border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-2 text-[11.5px] font-medium text-[var(--tpr-fg-2)] transition-colors hover:border-[var(--tpr-accent-border)] hover:text-[var(--tpr-accent-text)]"
                title="输入 # 打开角色与剧情标签联想"
              >
                <span>#</span>
                <span>联想标签</span>
              </button>
            </div>
          </div>

          {open && suggestion ? (
            <div
              id="search-tag-suggestions"
              role="listbox"
              aria-label="标签联想"
              className="tpr-tag-suggest-popover"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-3.5 py-2 text-[12px] text-[var(--tpr-muted)]">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="tpr-font-mono-num font-semibold text-[var(--tpr-accent-text)]">
                    {suggestion.exclude ? `-#${suggestion.fragment}` : `#${suggestion.fragment}`}
                  </span>
                  <span>
                    {suggestion.exclude
                      ? '临时排除标签（仅本次搜索生效，不改动全局屏蔽）'
                      : '已按角色、剧情与状态标签实时联想 · 支持 -#标签名 临时排除'}
                  </span>
                </div>
                <div className="tpr-font-mono-num flex items-center gap-2 text-[11px]">
                  <span className="rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-1.5 py-0.5">
                    ↑ ↓ 选择
                  </span>
                  <span className="rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-1.5 py-0.5">
                    Enter 填入
                  </span>
                  <span className="rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-1.5 py-0.5">
                    Esc 收起
                  </span>
                </div>
              </div>
              <div className="max-h-[320px] overflow-y-auto">
                {groupedSuggestions.groups.map((group) => (
                  <div key={group.key}>
                    <div className="tpr-suggest-group-head">
                      <span
                        className={`inline-flex items-center gap-1.5 ${
                          group.key === 'character'
                            ? 'text-[var(--tpr-tag-char-fg)]'
                            : 'text-[var(--tpr-fg-2)]'
                        }`}
                      >
                        {group.key === 'character' ? (
                          <svg
                            className="h-[13px] w-[13px] shrink-0"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.9"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <circle cx="12" cy="8" r="4" />
                            <path d="M5 20a7 7 0 0 1 14 0" />
                          </svg>
                        ) : (
                          <svg
                            className="h-[13px] w-[13px] shrink-0"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.9"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <line x1="4" y1="9" x2="20" y2="9" />
                            <line x1="4" y1="15" x2="20" y2="15" />
                            <line x1="10" y1="3" x2="8" y2="21" />
                            <line x1="16" y1="3" x2="14" y2="21" />
                          </svg>
                        )}
                        <span>{group.label}</span>
                      </span>
                      <span className="tpr-font-mono-num">{group.items.length} 项</span>
                    </div>
                    {group.items.map((item, localIndex) => {
                      const flatIndex = group.offset + localIndex;
                      const isChar = item.category === 'character';
                      return (
                        <button
                          key={`${item.category}:${item.name}`}
                          type="button"
                          role="option"
                          aria-selected={flatIndex === activeIndex}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setActive(flatIndex)}
                          onClick={() => applySuggestion(item)}
                          className={`tpr-suggest-item ${flatIndex === activeIndex ? 'is-highlighted' : ''}`}
                        >
                          <span className="flex items-center gap-2">
                            <span
                              className={`tpr-tag-chip ${
                                isChar ? 'tpr-tag-chip--character' : 'tpr-tag-chip--plot'
                              }`}
                            >
                              {isChar ? (
                                <svg
                                  className="h-[11px] w-[11px] shrink-0"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <circle cx="12" cy="8" r="4" />
                                  <path d="M5 20a7 7 0 0 1 14 0" />
                                </svg>
                              ) : (
                                <span className="tpr-tag-hash" aria-hidden="true">
                                  #
                                </span>
                              )}
                              <span>{item.name}</span>
                            </span>
                          </span>
                          <span className="text-[12px] text-[var(--tpr-muted)]">{item.hint}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {/* Category Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <fieldset className="tpr-seg-group flex-wrap border-0" aria-label="按检索范围筛选">
            {FILTERS.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={search.filter === item.value}
                onClick={() => search.setFilter(item.value)}
                className={`tpr-seg-btn ${search.filter === item.value ? 'is-active' : ''}`}
              >
                {item.label}
              </button>
            ))}
          </fieldset>

          {blocklist.tags.length > 0 ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-pressed={applyBlocklist}
                onClick={() => setApplyBlocklist((v) => !v)}
                className={`tpr-filter-toggle min-h-[32px] text-[12px] ${applyBlocklist ? 'is-active' : ''}`}
              >
                <span className="tpr-filter-toggle-dot" aria-hidden="true" />
                <span>排除屏蔽标签（{blocklist.tags.length}）</span>
              </button>
              <Link
                to="/settings"
                className="text-[12px] text-[var(--tpr-accent-text)] hover:underline"
              >
                管理屏蔽
              </Link>
            </div>
          ) : null}
        </div>

        {/* Multi-Tag AND Filter */}
        <SearchTagFilter
          tags={snapshot?.tags ?? []}
          selected={search.tags}
          onToggle={(name) => changeTags(toggleSelectedTag(search.tags, name))}
          onClear={() => changeTags([])}
        />
      </section>

      {/* Person Intent Banner */}
      {personBanner ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[var(--tpr-tag-creator-border)] bg-[var(--tpr-tag-creator-bg)] px-4 py-2.5 text-[13.5px]">
          <span className="font-semibold text-[var(--tpr-tag-creator-fg)]">
            人物检索：{personBanner.personName}（{personBanner.role === 'author' ? '作者' : '译者'}
            ）
          </span>
          <span className="text-[12.5px] text-[var(--tpr-muted)]">
            只看带有该{personBanner.role === 'author' ? '作者' : '译者'}标识的作品；同名标签请用 #
            或「角色 / 情节」筛选。
          </span>
        </div>
      ) : null}

      {/* Library Loading State (150ms anti-flicker delay) */}
      {libraryStatus === 'loading' ? (
        <DelayedSearchResultsSkeleton active viewMode={viewMode} count={3} />
      ) : null}

      {/* No Database State */}
      {libraryStatus === 'empty' ? (
        <div className="tpr-paper-card flex flex-col items-center gap-3 p-10 text-center">
          <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
            还没有可搜索的数据库
          </h2>
          <p className="m-0 text-[13.5px] text-[var(--tpr-muted)]">
            先去首页导入一个 .tpr 数据库包后再进行全文检索。
          </p>
          <Link to="/" className="tpr-btn-primary mt-1 min-h-[36px] px-4 text-[13px]">
            回到首页
          </Link>
        </div>
      ) : null}

      {/* Search Error */}
      {search.error ? (
        <p className="m-0 rounded-xl border border-[var(--tpr-danger-border)] bg-[var(--tpr-danger-soft)] px-4 py-3 text-[13.5px] text-[var(--tpr-danger-fg)]">
          {search.error}
        </p>
      ) : null}

      {/* ==================== 状态一：初始发现态 ==================== */}
      {isDiscovery ? (
        <section aria-label="初始搜索发现" className="flex flex-col gap-5">
          {discoveryTags.chars.length > 0 || discoveryTags.plots.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="tpr-paper-card flex flex-col gap-3 p-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <svg
                      className="h-[15px] w-[15px] text-[var(--tpr-tag-char-fg)]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.85"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="8" r="4" />
                      <path d="M5 20a7 7 0 0 1 14 0" />
                    </svg>
                    <h2 className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]">
                      常用角色标签
                    </h2>
                  </div>
                  <span className="text-[11.5px] text-[var(--tpr-muted)]">点击加入交集筛选</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {discoveryTags.chars.map((tag) => (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => changeTags(toggleSelectedTag(search.tags, tag.name))}
                      className="tpr-tag-chip tpr-tag-chip--character"
                    >
                      <svg
                        className="h-[11px] w-[11px] shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="8" r="4" />
                        <path d="M5 20a7 7 0 0 1 14 0" />
                      </svg>
                      <span>{tag.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="tpr-paper-card flex flex-col gap-3 p-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <svg
                      className="h-[15px] w-[15px] text-[var(--tpr-muted)]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.85"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <line x1="4" y1="9" x2="20" y2="9" />
                      <line x1="4" y1="15" x2="20" y2="15" />
                      <line x1="10" y1="3" x2="8" y2="21" />
                      <line x1="16" y1="3" x2="14" y2="21" />
                    </svg>
                    <h2 className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]">
                      常用剧情标签
                    </h2>
                  </div>
                  <span className="text-[11.5px] text-[var(--tpr-muted)]">支持多标签叠加</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {discoveryTags.plots.map((tag) => (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => changeTags(toggleSelectedTag(search.tags, tag.name))}
                      className="tpr-tag-chip tpr-tag-chip--plot"
                    >
                      <span className="tpr-tag-hash">#</span>
                      <span>{tag.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-3.5 text-[12.5px] text-[var(--tpr-fg-2)]">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <span className="inline-flex items-center gap-1.5">
                <kbd className="tpr-font-mono-num rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-1.5 py-0.5 text-[11px] text-[var(--tpr-accent-text)]">
                  #
                </kbd>
                <span>
                  输入 <strong className="font-semibold text-[var(--tpr-fg)]">#已完结</strong>、
                  <strong className="font-semibold text-[var(--tpr-fg)]">#连载中</strong>{' '}
                  或角色名自动联想
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="tpr-font-mono-num rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-1.5 py-0.5 text-[11px] text-[var(--tpr-accent-text)]">
                  -#
                </kbd>
                <span>
                  输入 <strong className="font-semibold text-[var(--tpr-fg)]">-#标签名</strong>{' '}
                  临时排除指定标签（不改动全局屏蔽列表）
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--tpr-accent)]" />
                <span>已选多个标签默认按「同时包含」交集缩小范围</span>
              </span>
            </div>
          </div>
        </section>
      ) : null}

      {/* ==================== 状态二：结果区与控制条（仅刷新下方结果区，顶栏与筛选保持稳定） ==================== */}
      {showDelayedResultSkeleton ||
      (libraryStatus === 'ready' &&
        hasCriteria &&
        evaluatedSearch.visibleItems.length > 0 &&
        (search.status === 'done' || search.status === 'running')) ? (
        <section aria-label="搜索结果区" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tpr-border)] pb-3">
            <div className="flex flex-wrap items-baseline gap-2.5">
              {showDelayedResultSkeleton ? (
                <span className="tpr-font-mono-num text-[14.5px] font-semibold text-[var(--tpr-fg)]">
                  正在检索全文索引…
                </span>
              ) : (
                <>
                  <span
                    ref={countRef}
                    className="tpr-font-mono-num text-[14.5px] font-semibold text-[var(--tpr-fg)]"
                  >
                    {wordCountRange !== 'all' && !wordCountsLoading
                      ? `筛选后 ${displayedItems.length} / 共 ${evaluatedSearch.visibleItems.length} 条结果`
                      : `找到 ${evaluatedSearch.visibleItems.length} 条结果`}
                  </span>
                  {wordCountsLoading ? (
                    <span className="text-[12px] text-[var(--tpr-muted)]">正在统计字数…</span>
                  ) : null}
                  {evaluatedSearch.blockedCount > 0 ? (
                    <span className="tpr-stats-chip-blocked">
                      <span>
                        {evaluatedSearch.blockedCount} 篇
                        {displayMode === 'hide' ? '已彻底隐藏' : '处于屏蔽状态'}（含{' '}
                        {evaluatedSearch.blockedByR18Count} 篇 R18）
                      </span>
                    </span>
                  ) : null}
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex items-center">
                <label htmlFor="search-word-range" className="sr-only">
                  按字数区间筛选
                </label>
                <select
                  id="search-word-range"
                  value={wordCountRange}
                  onChange={(event) => setWordCountRange(event.target.value as WordCountRange)}
                  aria-label="按字数区间筛选"
                  className="tpr-paper-select min-h-[32px] text-[12.5px]"
                >
                  {WORD_COUNT_RANGES.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <svg
                  className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </div>

              <div className="relative flex items-center">
                <label htmlFor="search-sort" className="sr-only">
                  结果排序方式
                </label>
                <select
                  id="search-sort"
                  value={sortMode}
                  onChange={(event) => setSortMode(event.target.value as SearchSortMode)}
                  aria-label="结果排序方式"
                  className="tpr-paper-select min-h-[32px] text-[12.5px]"
                >
                  <option value="relevance">默认相关度</option>
                  <option value="words-asc">字数从少到多</option>
                  <option value="words-desc">字数从多到少</option>
                </select>
                <svg
                  className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </div>

              <fieldset className="tpr-seg-group border-0" aria-label="切换结果视图">
                <button
                  type="button"
                  aria-pressed={viewMode === 'list'}
                  onClick={() => setViewMode('list')}
                  className={`tpr-seg-btn flex items-center gap-1.5 ${viewMode === 'list' ? 'is-active' : ''}`}
                >
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.85"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <line x1="8" y1="6" x2="21" y2="6" />
                    <line x1="8" y1="12" x2="21" y2="12" />
                    <line x1="8" y1="18" x2="21" y2="18" />
                    <circle cx="4" cy="6" r="1" />
                    <circle cx="4" cy="12" r="1" />
                    <circle cx="4" cy="18" r="1" />
                  </svg>
                  <span>列表</span>
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === 'grid'}
                  onClick={() => setViewMode('grid')}
                  className={`tpr-seg-btn flex items-center gap-1.5 ${viewMode === 'grid' ? 'is-active' : ''}`}
                >
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.85"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
                    <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
                    <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
                    <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
                  </svg>
                  <span>网格</span>
                </button>
              </fieldset>
            </div>
          </div>

          {showDelayedResultSkeleton ? (
            <SearchResultsSkeleton viewMode={viewMode} count={3} />
          ) : displayedItems.length === 0 ? (
            <div className="tpr-paper-card flex flex-col items-center gap-3 px-6 py-10 text-center">
              <p className="m-0 text-[14px] text-[var(--tpr-muted)]">
                当前字数区间下没有符合条件的检索结果。
              </p>
              <button
                type="button"
                onClick={() => setWordCountRange('all')}
                className="tpr-btn-secondary-accent min-h-[34px] px-3.5 text-[12.5px]"
              >
                清除字数筛选
              </button>
            </div>
          ) : (
            <div
              className={resultsEntering ? 'tpr-search-results-entering' : undefined}
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget) {
                  setResultsEntering(false);
                }
              }}
            >
              <SearchResults
                items={displayedItems}
                snapshot={snapshot}
                viewMode={viewMode}
                onPersonSelect={selectPerson}
                blockStatusByKey={evaluatedSearch.statusByKey}
              />
            </div>
          )}
        </section>
      ) : null}

      {/* ==================== 状态三：无匹配空状态 ==================== */}
      {!showDelayedResultSkeleton &&
      libraryStatus === 'ready' &&
      search.status === 'done' &&
      evaluatedSearch.visibleItems.length === 0 ? (
        displayMode === 'hide' && evaluatedSearch.blockedCount > 0 ? (
          <BlockedHiddenEmptyState
            blockedCount={evaluatedSearch.blockedCount}
            blockedByR18Count={evaluatedSearch.blockedByR18Count}
            onTempShowPlaceholder={() => setDisplayModeOverride('placeholder')}
          />
        ) : (
          <div className="tpr-paper-card flex flex-col items-center gap-4 px-6 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[var(--tpr-muted)]">
              <svg
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7.5" />
                <path d="M20 20l-3.8-3.8" />
                <line x1="8.5" y1="11" x2="13.5" y2="11" />
              </svg>
            </div>
            <div className="flex max-w-[460px] flex-col gap-1.5">
              <h2
                ref={emptyTitleRef}
                className="tpr-font-display m-0 text-[20px] font-bold text-[var(--tpr-fg)]"
              >
                {missingPerson ? '没有找到这位作者/译者' : '未找到同时满足全部条件的作品'}
              </h2>
              <p className="m-0 text-[13.5px] leading-relaxed text-[var(--tpr-muted)]">
                {missingPerson
                  ? `「${search.query.trim()}」不是库里的${search.filter === 'author' ? '作者' : '译者'}名字。可以改用完整名字，或切到「全部」按内容搜索。`
                  : '当前筛选条件按「同时包含（交集）」匹配，条件组合过严时可能返回 0 项结果。您可以减少标签，或重置后重新检索。'}
              </p>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2.5">
              {search.tags.length > 0 ? (
                <button
                  type="button"
                  onClick={() => changeTags([])}
                  className="tpr-btn-secondary-accent min-h-[36px] px-4 text-[13px]"
                >
                  清除已选标签
                </button>
              ) : null}
              <button
                type="button"
                onClick={resetSearch}
                className="tpr-btn-primary min-h-[36px] px-4 text-[13px]"
              >
                重置搜索
              </button>
            </div>
          </div>
        )
      ) : null}
    </div>
  );
}
