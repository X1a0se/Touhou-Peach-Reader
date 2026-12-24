import {
  addIncludeFilter,
  type BlockedDisplayMode,
  computeTagWorkCounts,
  evaluateWorkBlockStatus,
  type FilterKind,
  filterByWordCountRange,
  filterPillKey,
  filterTags,
  getDefaultQuickTags,
  normalizeTagName,
  type QuickTagCategory,
  recordSearchHistory,
  relaxSearchCriteria,
  removeIncludeFilter,
  removeSearchHistoryItem,
  resolveQuickTags,
  type SearchFilterPill,
  type SearchHistoryEntry,
  type SearchItem,
  type SearchPersonRef,
  type SearchSortBy,
  sortByWordCount,
  sortSearchItems,
  summarizeBlockedCounts,
  sumWordCounts,
  toggleIncludeFilter,
  toggleTempExcludeTag,
  WORD_COUNT_RANGES,
  type WorkBlockStatus,
  type WordCountRange,
} from '@tpr/core';
import { isR18Tag, normalizeName } from '@tpr/schema';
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
import { CustomQuickTagsDialog } from '../search/CustomQuickTagsDialog.js';
import { DiscoveryView } from '../search/DiscoveryView.js';
import { type PersonSearchIntent, readPersonIntent } from '../search/personIntent.js';
import { SearchResults, type SearchViewMode } from '../search/SearchResults.js';
import {
  DelayedSearchResultsSkeleton,
  SearchResultsSkeleton,
} from '../search/SearchResultsSkeleton.js';
import {
  type CustomQuickTagsStorage,
  loadCustomQuickTags,
  loadSearchHistory,
  saveCustomQuickTags,
  saveSearchHistory,
} from '../search/storage.js';
import {
  applyTagSuggestion,
  computeTagSuggestions,
  removeTagFragment,
  type TagSuggestion,
} from '../search/suggest.js';
import { TempExcludeRow } from '../search/TempExcludeRow.js';
import { canonicalQuery, readTagIntent, resolveTagAck, type TagAck } from '../search/tagIntent.js';
import { normalizeSelectedTags } from '../search/tags.js';
import { useSearch } from '../search/useSearch.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

const SCOPE_TABS: ReadonlyArray<{ value: FilterKind; label: string; hint: string }> = [
  { value: 'all', label: '全部', hint: '当前检索标题、正文、作者、译者与全部标签' },
  { value: 'short', label: '短篇', hint: '仅在独立短篇作品中检索' },
  { value: 'series', label: '系列', hint: '仅在连载与已完结系列中检索' },
  { value: 'author', label: '作者', hint: '按作者规范名或别名筛选作品' },
  { value: 'translator', label: '译者', hint: '按译者规范名或别名筛选作品' },
  { value: 'tag-character', label: '角色', hint: '仅匹配角色标签实体' },
  { value: 'tag-plot', label: '情节', hint: '仅匹配剧情标签实体' },
];

type SearchSortOption = SearchSortBy | 'words-asc' | 'words-desc';

const UNDO_TIMEOUT_SEC = 8;

interface ToastState {
  message: string;
  linkTo?: string;
  linkLabel?: string;
}

export function SearchPage() {
  const services = useServices();
  const { status: libraryStatus, snapshot } = useLibraryContext();
  const blocklist = useBlocklist();
  const databaseId = snapshot?.manifest.databaseId ?? null;

  const { settings } = useSettingsContext();
  const [viewMode, setViewMode] = useState<SearchViewMode>('list');
  const [sortBy, setSortBy] = useState<SearchSortOption>('relevance');
  const [wordCountRange, setWordCountRange] = useState<WordCountRange>('all');
  const [displayModeOverride, setDisplayModeOverride] = useState<BlockedDisplayMode | null>(null);
  const displayMode = displayModeOverride ?? settings.blockedDisplayMode;
  const [activeFilters, setActiveFilters] = useState<SearchFilterPill[]>([]);
  const [tempExcludedTags, setTempExcludedTags] = useState<string[]>([]);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((next: ToastState) => {
    setToast(next);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // 全局屏蔽集合（不修改 BlocklistProvider）
  const blockedTagIds = blocklist.idSet;
  const blockedTagNames = useMemo(
    () => new Set(blocklist.tags.map((t) => normalizeTagName(t.name))),
    [blocklist.tags],
  );
  const allowedTags = useMemo(
    () =>
      snapshot
        ? filterTags(snapshot.tags, {
            blockedTagIds: blocklist.ids,
            hideR18: !settings.showR18,
          })
        : [],
    [snapshot, blocklist.ids, settings.showR18],
  );

  // 书库标签索引与作品计数
  const tagCounts = useMemo(() => computeTagWorkCounts(snapshot), [snapshot]);
  const tagByNorm = useMemo(() => {
    const map = new Map<string, NonNullable<typeof snapshot>['tags'][number]>();
    for (const tag of snapshot?.tags ?? []) {
      map.set(normalizeTagName(tag.name), tag);
    }
    return map;
  }, [snapshot]);
  const authorIdByNorm = useMemo(() => {
    const map = new Map<string, string>();
    for (const author of snapshot?.authors ?? []) {
      map.set(normalizeName(author.canonicalName), author.id);
      for (const alias of author.aliases) {
        map.set(normalizeName(alias), author.id);
      }
    }
    return map;
  }, [snapshot]);

  // 从 activeFilters 派生出引擎参数（标签交集 + 作者/译者 ID 交集）
  const selectedTagNames = useMemo(
    () =>
      normalizeSelectedTags(
        activeFilters
          .filter((f) => f.type === 'character' || f.type === 'plot')
          .map((f) => f.value),
      ),
    [activeFilters],
  );
  const selectedAuthorIds = useMemo(() => {
    const ids: string[] = [];
    for (const f of activeFilters) {
      if (f.type !== 'author') continue;
      const id = f.id ?? authorIdByNorm.get(normalizeName(f.value));
      if (id) ids.push(id);
    }
    return ids;
  }, [activeFilters, authorIdByNorm]);
  const selectedTranslatorIds = useMemo(() => {
    const ids: string[] = [];
    for (const f of activeFilters) {
      if (f.type !== 'translator') continue;
      const id = f.id ?? authorIdByNorm.get(normalizeName(f.value));
      if (id) ids.push(id);
    }
    return ids;
  }, [activeFilters, authorIdByNorm]);
  const tempExcludeTagIds = useMemo(() => {
    const ids: string[] = [];
    for (const name of tempExcludedTags) {
      const tag = tagByNorm.get(normalizeTagName(name));
      if (tag) ids.push(tag.id);
    }
    return ids;
  }, [tempExcludedTags, tagByNorm]);

  // 全局屏蔽与 R18 过滤交由 evaluatedSearch 按 blockedDisplayMode（占位/隐藏）统一裁决；
  // 搜索引擎仅执行本次临时排除、作者/译者交集与仅排除模式。
  const search = useSearch(
    services,
    libraryStatus === 'ready',
    tempExcludedTags,
    tempExcludeTagIds,
    {
      authorIds: selectedAuthorIds,
      translatorIds: selectedTranslatorIds,
      allowExcludeOnly: tempExcludedTags.length > 0,
    },
  );

  // 同步 activeFilters 中的标签到 useSearch.tags
  const selectedTagsKey = JSON.stringify(selectedTagNames);
  const searchTagsKey = JSON.stringify(search.tags);
  useEffect(() => {
    if (selectedTagsKey !== searchTagsKey) {
      search.setTags(selectedTagNames);
    }
  }, [selectedTagsKey, searchTagsKey, selectedTagNames, search.setTags]);

  const [params, setParams] = useSearchParams();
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
  const activePillsRef = useRef<HTMLDivElement | null>(null);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [activeSuggestIndex, setActiveSuggestIndex] = useState(0);

  // ==================== 最近搜索历史 & 8 秒撤销清空 ====================
  const [history, setHistory] = useState<SearchHistoryEntry[]>([]);
  const [undoSnapshot, setUndoSnapshot] = useState<SearchHistoryEntry[] | null>(null);
  const [undoRemainingSec, setUndoRemainingSec] = useState(0);
  const [undoPaused, setUndoPaused] = useState(false);

  // 自定义常用标签状态
  const [customQuick, setCustomQuick] = useState<CustomQuickTagsStorage>({
    character: null,
    plot: null,
  });
  const [customDialogState, setCustomDialogState] = useState<{
    open: boolean;
    kind: QuickTagCategory;
    trigger: HTMLButtonElement | null;
  }>({ open: false, kind: 'character', trigger: null });

  useEffect(() => {
    setHistory(loadSearchHistory(databaseId));
    setCustomQuick(loadCustomQuickTags(databaseId));
    setUndoSnapshot(null);
    setUndoRemainingSec(0);
  }, [databaseId]);

  useEffect(() => {
    if (!undoSnapshot || undoPaused) return;
    if (undoRemainingSec <= 0) {
      setUndoSnapshot(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setUndoRemainingSec((prev) => {
        if (prev <= 1) {
          setUndoSnapshot(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [undoSnapshot, undoPaused, undoRemainingSec]);

  const pushHistory = useCallback(
    (entry: { query: string; scope: FilterKind; filters: readonly SearchFilterPill[] }) => {
      setHistory((prev) => {
        const next = recordSearchHistory(prev, entry);
        saveSearchHistory(databaseId, next);
        return next;
      });
      setUndoSnapshot(null);
      setUndoRemainingSec(0);
    },
    [databaseId],
  );

  const handleRemoveHistory = useCallback(
    (id: string) => {
      setHistory((prev) => {
        const next = removeSearchHistoryItem(prev, id);
        saveSearchHistory(databaseId, next);
        return next;
      });
    },
    [databaseId],
  );

  const handleClearHistory = useCallback(() => {
    if (history.length === 0) return;
    setUndoSnapshot(history);
    setUndoRemainingSec(UNDO_TIMEOUT_SEC);
    setUndoPaused(false);
    setHistory([]);
    saveSearchHistory(databaseId, []);
  }, [history, databaseId]);

  const handleUndoClearHistory = useCallback(() => {
    if (!undoSnapshot) return;
    setHistory(undoSnapshot);
    saveSearchHistory(databaseId, undoSnapshot);
    setUndoSnapshot(null);
    setUndoRemainingSec(0);
  }, [undoSnapshot, databaseId]);

  // ==================== 全局快捷键 `/` 聚焦搜索框 ====================
  useEffect(() => {
    const onGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (customDialogState.open) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [customDialogState.open]);

  // ==================== URL 查询参数同步（兼容 q / tag / char / plot / author / translator） ====================
  const syncParams = useCallback(
    (nextQuery: string, nextFilters: readonly SearchFilterPill[]) => {
      const next = new URLSearchParams();
      if (nextQuery) next.set('q', nextQuery);
      for (const f of nextFilters) {
        if (f.type === 'character' || f.type === 'plot') {
          next.append('tag', normalizeTagName(f.value));
        } else if (f.type === 'author') {
          next.append('author', f.value);
        } else if (f.type === 'translator') {
          next.append('translator', f.value);
        }
      }
      setParams(next, { replace: true });
    },
    [setParams],
  );

  const urlSyncKey = location.search;
  const appliedUrlRef = useRef<string | null>(null);
  useEffect(() => {
    if (appliedUrlRef.current === urlSyncKey) return;
    appliedUrlRef.current = urlSyncKey;

    const q = params.get('q') ?? '';
    const nextFilters: SearchFilterPill[] = [];
    const seen = new Set<string>();
    const appendFilter = (pill: SearchFilterPill) => {
      const key = filterPillKey(pill);
      if (seen.has(key)) return;
      seen.add(key);
      nextFilters.push(pill);
    };

    for (const raw of params.getAll('char')) {
      const val = raw.trim();
      if (!val) continue;
      const tag = tagByNorm.get(normalizeTagName(val));
      appendFilter({ type: 'character', value: tag?.name ?? val, ...(tag ? { id: tag.id } : {}) });
    }
    for (const raw of params.getAll('plot')) {
      const val = raw.trim();
      if (!val) continue;
      const tag = tagByNorm.get(normalizeTagName(val));
      appendFilter({ type: 'plot', value: tag?.name ?? val, ...(tag ? { id: tag.id } : {}) });
    }
    for (const raw of params.getAll('tag')) {
      const val = raw.trim();
      if (!val) continue;
      const tag = tagByNorm.get(normalizeTagName(val));
      const type = tag?.category === 'character' ? 'character' : 'plot';
      appendFilter({ type, value: tag?.name ?? val, ...(tag ? { id: tag.id } : {}) });
    }
    for (const raw of params.getAll('author')) {
      const val = raw.trim();
      if (!val) continue;
      const id = authorIdByNorm.get(normalizeName(val));
      appendFilter({ type: 'author', value: val, ...(id ? { id } : {}) });
    }
    for (const raw of params.getAll('translator')) {
      const val = raw.trim();
      if (!val) continue;
      const id = authorIdByNorm.get(normalizeName(val));
      appendFilter({ type: 'translator', value: val, ...(id ? { id } : {}) });
    }

    if (q !== search.query) search.setQuery(q);
    if (
      nextFilters.length > 0 ||
      params.has('tag') ||
      params.has('char') ||
      params.has('plot') ||
      params.has('author') ||
      params.has('translator')
    ) {
      setActiveFilters(nextFilters);
    }
  }, [urlSyncKey, params, tagByNorm, authorIdByNorm, search.query, search.setQuery]);

  const changeQuery = useCallback(
    (value: string) => {
      search.setQuery(value);
      syncParams(value, activeFilters);
    },
    [search.setQuery, syncParams, activeFilters],
  );

  // 兼容 personSearchState 导航进入
  useEffect(() => {
    if (personIntent === null || navigationType !== 'PUSH') return;
    if (location.key.length === 0 || consumedPersonKey.current === location.key) return;
    consumedPersonKey.current = location.key;
    setActivePerson(personIntent);
    search.setFilter(personIntent.role);
    if (canonicalQuery(search.query) !== canonicalQuery(personIntent.query)) {
      search.setQuery(personIntent.query);
      syncParams(personIntent.query, activeFilters);
    }
  }, [
    personIntent,
    navigationType,
    location.key,
    search.query,
    search.setFilter,
    search.setQuery,
    syncParams,
    activeFilters,
  ]);

  // ==================== 包含筛选 & 临时排除（含互斥提示） ====================
  const handleAddFilter = useCallback(
    (pill: SearchFilterPill, recordToHistory = false) => {
      const res = addIncludeFilter(activeFilters, tempExcludedTags, pill);
      setActiveFilters(res.filters);
      setTempExcludedTags(res.excludedTags);
      syncParams(search.query, res.filters);
      if (res.removedFromExclude) {
        showToast({ message: `已将「#${pill.value}」从本次排除移出并加入筛选` });
      }
      if (recordToHistory) {
        pushHistory({ query: search.query, scope: search.filter, filters: res.filters });
      }
    },
    [
      activeFilters,
      tempExcludedTags,
      syncParams,
      search.query,
      search.filter,
      showToast,
      pushHistory,
    ],
  );

  const handleToggleFilter = useCallback(
    (pill: SearchFilterPill) => {
      const res = toggleIncludeFilter(activeFilters, tempExcludedTags, pill);
      setActiveFilters(res.filters);
      setTempExcludedTags(res.excludedTags);
      syncParams(search.query, res.filters);
      if (res.removedFromExclude) {
        showToast({ message: `已将「#${pill.value}」从本次排除移出并加入筛选` });
      }
    },
    [activeFilters, tempExcludedTags, syncParams, search.query, showToast],
  );

  const handleRemoveFilter = useCallback(
    (pill: SearchFilterPill, idx: number) => {
      const next = removeIncludeFilter(activeFilters, pill);
      setActiveFilters(next);
      syncParams(search.query, next);
      requestAnimationFrame(() => {
        const container = activePillsRef.current;
        if (!container || next.length === 0) {
          inputRef.current?.focus();
          return;
        }
        const buttons = container.querySelectorAll<HTMLButtonElement>('.tpr-filter-pill');
        const target = buttons[Math.min(idx, buttons.length - 1)];
        target?.focus();
      });
    },
    [activeFilters, syncParams, search.query],
  );

  const handleClearFilters = useCallback(() => {
    setActiveFilters([]);
    syncParams(search.query, []);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [syncParams, search.query]);

  const handleToggleExclude = useCallback(
    (tagName: string) => {
      const res = toggleTempExcludeTag(activeFilters, tempExcludedTags, tagName);
      setActiveFilters(res.filters);
      setTempExcludedTags(res.excludedTags);
      if (res.removedFromInclude) {
        syncParams(search.query, res.filters);
        showToast({ message: `已将「#${tagName}」从「同时包含」移出并加入本次排除` });
      }
    },
    [activeFilters, tempExcludedTags, syncParams, search.query, showToast],
  );

  const handleClearExcludes = useCallback(() => {
    setTempExcludedTags([]);
  }, []);

  // ==================== `#` / `-#` 标签分组联想 ====================
  const suggestion = useMemo(
    () => computeTagSuggestions(search.query, caret, allowedTags, 12),
    [search.query, caret, allowedTags],
  );

  const activeFilterKeys = useMemo(
    () => new Set(activeFilters.map((f) => filterPillKey(f))),
    [activeFilters],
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

  const suggestOpen = focused && suggestion !== null;
  const clampedSuggestIndex =
    groupedSuggestions.flat.length > 0
      ? Math.min(activeSuggestIndex, groupedSuggestions.flat.length - 1)
      : 0;

  const applySuggestion = (item: TagSuggestion) => {
    if (!suggestion) return;
    // `-#` 临时排除：角色/剧情标签直接加入本次排除胶囊并清理输入框中的 -#fragment
    if (suggestion.exclude && (item.category === 'character' || item.category === 'plot')) {
      const cleaned = removeTagFragment(search.query, caret, suggestion);
      const alreadyExcluded = tempExcludedTags.some(
        (name) => normalizeTagName(name) === normalizeTagName(item.name),
      );
      if (!alreadyExcluded) {
        const res = toggleTempExcludeTag(activeFilters, tempExcludedTags, item.name);
        setActiveFilters(res.filters);
        setTempExcludedTags(res.excludedTags);
        syncParams(cleaned.query, res.filters);
        if (res.removedFromInclude) {
          showToast({ message: `已将「#${item.name}」从「同时包含」移出并加入本次排除` });
        }
      } else {
        syncParams(cleaned.query, activeFilters);
      }
      search.setQuery(cleaned.query);
      setActiveSuggestIndex(0);
      requestAnimationFrame(() => {
        const input = inputRef.current;
        if (!input) return;
        input.focus();
        input.setSelectionRange(cleaned.caret, cleaned.caret);
        setCaret(cleaned.caret);
      });
      return;
    }

    // 角色 / 剧情标签直接加入下方「同时包含」胶囊并清理输入框末尾的 #fragment
    if (item.category === 'character' || item.category === 'plot') {
      const cleaned = removeTagFragment(search.query, caret, suggestion);
      const pill: SearchFilterPill = {
        type: item.category,
        value: item.name,
        ...(item.tagId ? { id: item.tagId } : {}),
      };
      const res = addIncludeFilter(activeFilters, tempExcludedTags, pill);
      search.setQuery(cleaned.query);
      setActiveFilters(res.filters);
      setTempExcludedTags(res.excludedTags);
      syncParams(cleaned.query, res.filters);
      if (res.removedFromExclude) {
        showToast({ message: `已将「#${item.name}」从本次排除移出并加入筛选` });
      }
      pushHistory({ query: cleaned.query, scope: search.filter, filters: res.filters });
      setActiveSuggestIndex(0);
      requestAnimationFrame(() => {
        const input = inputRef.current;
        if (!input) return;
        input.focus();
        input.setSelectionRange(cleaned.caret, cleaned.caret);
        setCaret(cleaned.caret);
      });
      return;
    }

    // 虚拟状态标签（如 #已完结 / #连载中）继续保留在查询串中兼容引擎解析
    const next = applyTagSuggestion(search.query, caret, suggestion, item.name);
    changeQuery(next.query);
    setActiveSuggestIndex(0);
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

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (suggestOpen && suggestion && groupedSuggestions.flat.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveSuggestIndex((value) => (value + 1) % groupedSuggestions.flat.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveSuggestIndex(
          (value) => (value - 1 + groupedSuggestions.flat.length) % groupedSuggestions.flat.length,
        );
        return;
      }
      if (event.key === 'Enter') {
        const item = groupedSuggestions.flat[clampedSuggestIndex];
        if (!item) return;
        event.preventDefault();
        applySuggestion(item);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setFocused(false);
        return;
      }
    }

    if (event.key === 'Enter') {
      pushHistory({ query: search.query, scope: search.filter, filters: activeFilters });
    } else if (event.key === 'Escape') {
      inputRef.current?.blur();
      setFocused(false);
    }
  };

  // ==================== 发现态常用标签计算 ====================
  const defaultCharNames = useMemo(
    () => getDefaultQuickTags(snapshot, 'character', blockedTagIds, blockedTagNames),
    [snapshot, blockedTagIds, blockedTagNames],
  );
  const defaultPlotNames = useMemo(
    () => getDefaultQuickTags(snapshot, 'plot', blockedTagIds, blockedTagNames),
    [snapshot, blockedTagIds, blockedTagNames],
  );

  const validCharByNorm = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of allowedTags) {
      if (t.category === 'character') map.set(normalizeTagName(t.name), t.name);
    }
    return map;
  }, [allowedTags]);
  const validPlotByNorm = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of allowedTags) {
      if (t.category === 'plot') map.set(normalizeTagName(t.name), t.name);
    }
    return map;
  }, [allowedTags]);

  const resolvedCharQuick = useMemo(
    () =>
      resolveQuickTags(customQuick.character, defaultCharNames, validCharByNorm, blockedTagNames),
    [customQuick.character, defaultCharNames, validCharByNorm, blockedTagNames],
  );
  const resolvedPlotQuick = useMemo(
    () => resolveQuickTags(customQuick.plot, defaultPlotNames, validPlotByNorm, blockedTagNames),
    [customQuick.plot, defaultPlotNames, validPlotByNorm, blockedTagNames],
  );

  const charQuickDisplay = useMemo(
    () =>
      resolvedCharQuick.names.map((name) => {
        const tag = tagByNorm.get(normalizeTagName(name));
        return { name, count: tag ? (tagCounts.get(tag.id) ?? 0) : 0 };
      }),
    [resolvedCharQuick.names, tagByNorm, tagCounts],
  );
  const plotQuickDisplay = useMemo(
    () =>
      resolvedPlotQuick.names.map((name) => {
        const tag = tagByNorm.get(normalizeTagName(name));
        return { name, count: tag ? (tagCounts.get(tag.id) ?? 0) : 0 };
      }),
    [resolvedPlotQuick.names, tagByNorm, tagCounts],
  );

  const handleSaveCustomQuickTags = (nextNames: string[] | null) => {
    const updated: CustomQuickTagsStorage = {
      ...customQuick,
      [customDialogState.kind]: nextNames,
    };
    setCustomQuick(updated);
    saveCustomQuickTags(databaseId, updated);
    showToast({
      message:
        nextNames === null
          ? `已恢复默认常用${customDialogState.kind === 'character' ? '角色' : '剧情'}标签`
          : `已保存常用${customDialogState.kind === 'character' ? '角色' : '剧情'}标签`,
    });
  };

  const handleCloseCustomDialog = () => {
    const trigger = customDialogState.trigger;
    setCustomDialogState((prev) => ({ ...prev, open: false }));
    if (trigger && document.body.contains(trigger)) {
      requestAnimationFrame(() => trigger.focus());
    }
  };

  // ==================== 历史条目与快捷标签点击 ====================
  const handleSelectHistory = (entry: SearchHistoryEntry) => {
    search.setQuery(entry.query);
    search.setFilter(entry.scope);
    setActiveFilters(entry.filters);
    syncParams(entry.query, entry.filters);
    pushHistory(entry);
  };

  const handleSelectQuickTag = (category: QuickTagCategory, tagName: string) => {
    const tag = tagByNorm.get(normalizeTagName(tagName));
    handleAddFilter({ type: category, value: tagName, ...(tag ? { id: tag.id } : {}) }, true);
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
    activeFilters.length === 0 &&
    search.status === 'done' &&
    search.total === 0 &&
    search.people.length === 0;

  // ==================== 状态判定与结果排序 ====================
  const hasCriteria =
    search.query.trim().length > 0 || activeFilters.length > 0 || tempExcludedTags.length > 0;
  const isIndexing = libraryStatus === 'ready' && search.status === 'indexing';
  const isResultLoading =
    libraryStatus === 'ready' &&
    hasCriteria &&
    (search.status === 'running' || search.status === 'indexing');

  useReportRouteLoading(isIndexing || isResultLoading);
  const showDelayedResultSkeleton = useDelayedFlag(isResultLoading, 150);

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
    const timer = window.setTimeout(() => setResultsEntering(false), 420);
    return () => window.clearTimeout(timer);
  }, [reduced, search.status, currentSeq, search.total]);

  const evaluatedSearch = useMemo(() => {
    const statusByKey = new Map<string, WorkBlockStatus>();
    const evaluatedItems: { item: SearchItem; blockStatus: WorkBlockStatus }[] = [];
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
  }, [search.items, snapshot, blockedTagIds, settings.showR18, displayMode]);

  const needsWordCounts =
    wordCountRange !== 'all' || sortBy === 'words-asc' || sortBy === 'words-desc';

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

  const sortedItems = useMemo(() => {
    const base =
      sortBy === 'relevance' || sortBy === 'updated'
        ? sortSearchItems(evaluatedSearch.visibleItems, sortBy)
        : evaluatedSearch.visibleItems;
    if (!needsWordCounts || !snapshot) return base;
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
        ? base
        : filterByWordCountRange(base, wordCountRange, itemWordCount);
    if (sortBy === 'words-asc') return sortByWordCount(ranged, 'asc', itemWordCount);
    if (sortBy === 'words-desc') return sortByWordCount(ranged, 'desc', itemWordCount);
    return ranged;
  }, [
    evaluatedSearch.visibleItems,
    needsWordCounts,
    snapshot,
    sortBy,
    wordCountRange,
    wordCounts,
    wordCountsLoading,
  ]);

  const isDiscovery = libraryStatus === 'ready' && !hasCriteria;
  const showResultsArea = libraryStatus === 'ready' && hasCriteria;

  const syncedWorkType: 'all' | 'short' | 'series' =
    search.filter === 'short' ? 'short' : search.filter === 'series' ? 'series' : 'all';

  const handleWorkTypeChange = (type: 'all' | 'short' | 'series') => {
    search.setFilter(type);
  };

  const resetSearch = () => {
    search.setQuery('');
    setActiveFilters([]);
    setTempExcludedTags([]);
    search.setFilter('all');
    setWordCountRange('all');
    setSortBy('relevance');
    setDisplayModeOverride(null);
    setActivePerson(null);
    syncParams('', []);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const handleRelaxFilters = () => {
    const next = relaxSearchCriteria(activeFilters, tempExcludedTags);
    setActiveFilters(next.filters);
    setTempExcludedTags(next.excludedTags);
    syncParams(search.query, next.filters);
  };

  const currentScopeHint =
    SCOPE_TABS.find((t) => t.value === search.filter)?.hint ?? SCOPE_TABS[0]?.hint ?? '';

  return (
    <div className="flex flex-col gap-5">
      {/* ==================== 精简页头 ==================== */}
      <section
        aria-labelledby="searchPageHeading"
        className="flex items-baseline justify-between gap-4"
      >
        <h1
          id="searchPageHeading"
          className="tpr-font-display m-0 text-[26px] font-bold leading-[1.3] text-[var(--tpr-fg)]"
        >
          全文搜索
        </h1>
      </section>

      {/* ==================== 一、主搜索栏 + # 标签分组联想 + 范围 Tab + 筛选与临时排除 ==================== */}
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
              // biome-ignore lint/a11y/noAutofocus: 搜索页主输入框
              autoFocus
              ref={inputRef}
              value={search.query}
              onChange={(event) => {
                changeQuery(event.target.value);
                setCaret(event.target.selectionStart ?? event.target.value.length);
              }}
              onKeyDown={onInputKeyDown}
              onKeyUp={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
              onClick={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
              onFocus={() => setFocused(true)}
              onBlur={() => window.setTimeout(() => setFocused(false), 140)}
              placeholder="搜索标题、正文、作者、译者，或输入 # 联想标签…"
              role="combobox"
              aria-label="搜索关键词"
              aria-autocomplete="list"
              aria-expanded={suggestOpen}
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

          {/* `#` 分组标签联想浮层 */}
          {suggestOpen && suggestion ? (
            <div
              id="search-tag-suggestions"
              role="listbox"
              aria-label="# 标签分组联想列表"
              className="tpr-tag-suggest-popover"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-3.5 py-2 text-[12px] text-[var(--tpr-muted)]">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="tpr-font-mono-num font-semibold text-[var(--tpr-accent-text)]">
                    #{suggestion.fragment}
                  </span>
                  <span>已按角色、剧情与常见别名实时联想</span>
                </div>
                <div className="tpr-font-mono-num flex items-center gap-2 text-[11px]">
                  <span className="rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-1.5 py-0.5">
                    ↑ ↓ 选择
                  </span>
                  <span className="rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-1.5 py-0.5">
                    Enter 添加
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
                      const count = item.tagId ? (tagCounts.get(item.tagId) ?? 0) : null;
                      const alreadySelected =
                        (item.category === 'character' || item.category === 'plot') &&
                        activeFilterKeys.has(
                          filterPillKey({ type: item.category, value: item.name }),
                        );
                      return (
                        <button
                          key={`${item.category}:${item.name}`}
                          type="button"
                          role="option"
                          aria-selected={flatIndex === clampedSuggestIndex}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setActiveSuggestIndex(flatIndex)}
                          onClick={() => applySuggestion(item)}
                          className={`tpr-suggest-item ${
                            flatIndex === clampedSuggestIndex ? 'is-highlighted' : ''
                          }`}
                        >
                          <span className="flex min-w-0 flex-wrap items-center gap-2">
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
                            {item.aliasMatch ? (
                              <span className="tpr-alias-badge">别名命中：#{item.aliasMatch}</span>
                            ) : null}
                          </span>
                          <span className="flex shrink-0 items-center gap-2 text-[12px] text-[var(--tpr-muted)]">
                            {alreadySelected ? (
                              <span className="text-[11.5px] font-medium text-[var(--tpr-accent-text)]">
                                已在筛选中
                              </span>
                            ) : null}
                            {count !== null ? (
                              <span className="tpr-font-mono-num">{count} 篇</span>
                            ) : (
                              <span>{item.hint}</span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {/* 检索范围下划线 Tab 条 */}
        <div className="tpr-scope-filter-row">
          <fieldset className="tpr-scope-seg-bar m-0 border-0 p-0" aria-label="按检索范围筛选">
            {SCOPE_TABS.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={search.filter === item.value}
                onClick={() => search.setFilter(item.value)}
                className={`tpr-scope-seg-btn ${search.filter === item.value ? 'is-active' : ''}`}
              >
                {item.label}
              </button>
            ))}
          </fieldset>
          <span className="hidden pb-1 text-[12px] text-[var(--tpr-muted)] md:inline">
            {currentScopeHint}
          </span>
        </div>

        {/* 无边框「同时包含（AND）」已选筛选胶囊行 */}
        {activeFilters.length > 0 ? (
          <section className="tpr-active-filters-bar" aria-label="已选筛选条件">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <span
                className="tpr-and-logic-tag"
                title="所有已选标签与作者/译者条件均按 AND 交集同时生效"
              >
                <span>同时包含</span>
              </span>
              <div ref={activePillsRef} className="flex flex-wrap items-center gap-1.5">
                {activeFilters.map((pill, idx) => {
                  const pillClass =
                    pill.type === 'character'
                      ? 'tpr-filter-pill--character'
                      : pill.type === 'plot'
                        ? 'tpr-filter-pill--plot'
                        : 'tpr-filter-pill--creator';
                  const prefix =
                    pill.type === 'author' ? '作者：' : pill.type === 'translator' ? '译者：' : '#';
                  return (
                    <button
                      key={filterPillKey(pill)}
                      type="button"
                      onClick={() => handleRemoveFilter(pill, idx)}
                      className={`tpr-filter-pill ${pillClass}`}
                      title={`点击移除筛选「${prefix}${pill.value}」`}
                      aria-label={`移除筛选 ${prefix}${pill.value}`}
                    >
                      {pill.type === 'character' ? (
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
                      ) : null}
                      <span>
                        {prefix}
                        {pill.value}
                      </span>
                      <span className="tpr-filter-pill-remove" aria-hidden="true">
                        ×
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={handleClearFilters}
              className="shrink-0 rounded border-0 bg-transparent px-1.5 py-0.5 text-[12px] text-[var(--tpr-muted)] transition-colors hover:text-[var(--tpr-accent-text)]"
            >
              清空筛选
            </button>
          </section>
        ) : null}

        {/* 本次临时排除行与实色多选浮层 */}
        <TempExcludeRow
          tags={allowedTags}
          tagCounts={tagCounts}
          excludedTags={tempExcludedTags}
          activeFilters={activeFilters}
          blockedTagIds={blockedTagIds}
          blockedTagNames={blockedTagNames}
          onToggleExclude={handleToggleExclude}
          onClearExcludes={handleClearExcludes}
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
        <DiscoveryView
          history={history}
          undoState={
            undoSnapshot ? { remainingSec: undoRemainingSec, count: undoSnapshot.length } : null
          }
          charTags={charQuickDisplay}
          charCustomized={resolvedCharQuick.isCustomized}
          plotTags={plotQuickDisplay}
          plotCustomized={resolvedPlotQuick.isCustomized}
          onSelectHistory={handleSelectHistory}
          onRemoveHistory={handleRemoveHistory}
          onClearHistory={handleClearHistory}
          onUndoClearHistory={handleUndoClearHistory}
          onDismissUndo={() => {
            setUndoSnapshot(null);
            setUndoRemainingSec(0);
          }}
          onUndoPauseChange={setUndoPaused}
          onSelectQuickTag={handleSelectQuickTag}
          onOpenCustomize={(kind, trigger) => setCustomDialogState({ open: true, kind, trigger })}
        />
      ) : null}

      {/* ==================== 状态二 & 三：结果控制条、结果列表与无匹配空状态 ==================== */}
      {showResultsArea ? (
        <section aria-label="搜索结果区" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tpr-border)] pb-3">
            {/* Left: Hit Count + Latency + Type Switcher */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-baseline gap-2">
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
                        ? `筛选后 ${sortedItems.length} / 共 ${evaluatedSearch.visibleItems.length} 项结果`
                        : `找到 ${evaluatedSearch.visibleItems.length} 项结果`}
                    </span>
                    {wordCountsLoading ? (
                      <span className="text-[12px] text-[var(--tpr-muted)]">正在统计字数…</span>
                    ) : null}
                    <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                      {Math.max(1, Math.round(search.tookMs))} ms · 全文索引
                    </span>
                  </>
                )}
              </div>

              <fieldset className="tpr-seg-group m-0 border-0" aria-label="按作品类型筛选">
                {(
                  [
                    { value: 'all', label: '全部' },
                    { value: 'short', label: '短篇' },
                    { value: 'series', label: '系列' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={syncedWorkType === item.value}
                    onClick={() => handleWorkTypeChange(item.value)}
                    className={`tpr-seg-btn ${syncedWorkType === item.value ? 'is-active' : ''}`}
                  >
                    {item.label}
                  </button>
                ))}
              </fieldset>
            </div>

            {/* Right: Quiet Blocked Notice + Word Count + Sort + View Switcher */}
            <div className="flex flex-wrap items-center gap-2.5">
              {evaluatedSearch.blockedCount > 0 || blocklist.tags.length > 0 ? (
                <button
                  type="button"
                  onClick={() =>
                    showToast({
                      message:
                        evaluatedSearch.blockedCount > 0
                          ? `当前屏蔽与 R18 规则已${displayMode === 'hide' ? '隐藏' : '折叠'} ${evaluatedSearch.blockedCount} 项结果（含 ${evaluatedSearch.blockedByR18Count} 项 R18）。`
                          : `全局屏蔽列表已生效（共 ${blocklist.tags.length} 个屏蔽标签）。`,
                      linkTo: '/settings',
                      linkLabel: '管理屏蔽',
                    })
                  }
                  className="inline-flex h-[32px] items-center gap-1.5 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-2.5 text-[12px] text-[var(--tpr-muted)] transition-colors hover:border-[var(--tpr-border)] hover:text-[var(--tpr-fg-2)]"
                  title="点击查看屏蔽与 R18 过滤说明"
                >
                  <svg
                    className="h-[13px] w-[13px] text-[var(--tpr-muted)]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                  <span>
                    {evaluatedSearch.blockedCount > 0
                      ? `${evaluatedSearch.blockedCount} 项${displayMode === 'hide' ? '已隐藏' : '处于屏蔽状态'}${evaluatedSearch.blockedByR18Count > 0 ? `（含 ${evaluatedSearch.blockedByR18Count} 项 R18）` : ''}`
                      : `已启用屏蔽列表（${blocklist.tags.length} 个标签）`}
                  </span>
                </button>
              ) : null}

              <div className="relative inline-flex items-center">
                <label htmlFor="tpr-search-word-range" className="sr-only">
                  按字数区间筛选
                </label>
                <select
                  id="tpr-search-word-range"
                  value={wordCountRange}
                  onChange={(event) => setWordCountRange(event.target.value as WordCountRange)}
                  className="tpr-paper-select-sm"
                >
                  {WORD_COUNT_RANGES.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <svg
                  className="pointer-events-none absolute right-2.5 h-[13px] w-[13px] text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </div>

              <div className="relative inline-flex items-center">
                <label htmlFor="tpr-search-sort-select" className="sr-only">
                  排序方式
                </label>
                <select
                  id="tpr-search-sort-select"
                  value={sortBy}
                  onChange={(event) => setSortBy(event.target.value as SearchSortOption)}
                  className="tpr-paper-select-sm"
                >
                  <option value="relevance">按相关度排序</option>
                  <option value="updated">按最近更新</option>
                  <option value="words-asc">字数从少到多</option>
                  <option value="words-desc">字数从多到少</option>
                </select>
                <svg
                  className="pointer-events-none absolute right-2.5 h-[13px] w-[13px] text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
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
                  className={`tpr-seg-btn flex items-center gap-1.5 ${
                    viewMode === 'list' ? 'is-active' : ''
                  }`}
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
                  className={`tpr-seg-btn flex items-center gap-1.5 ${
                    viewMode === 'grid' ? 'is-active' : ''
                  }`}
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
          ) : search.status === 'done' && sortedItems.length === 0 ? (
            evaluatedSearch.visibleItems.length === 0 &&
            displayMode === 'hide' &&
            evaluatedSearch.blockedCount > 0 ? (
              <BlockedHiddenEmptyState
                blockedCount={evaluatedSearch.blockedCount}
                blockedByR18Count={evaluatedSearch.blockedByR18Count}
                onTempShowPlaceholder={() => setDisplayModeOverride('placeholder')}
              />
            ) : evaluatedSearch.visibleItems.length > 0 && wordCountRange !== 'all' ? (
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
              /* ==================== 状态三：无匹配空状态（居中留白、无外框） ==================== */
              <div className="flex flex-col items-center gap-3.5 px-4 py-16 text-center">
                <div className="flex max-w-[440px] flex-col gap-1.5">
                  <h2
                    ref={emptyTitleRef}
                    className="tpr-font-display m-0 text-[20px] font-bold text-[var(--tpr-fg)]"
                  >
                    {missingPerson ? '没有找到这位作者/译者' : '未找到同时满足全部条件的作品'}
                  </h2>
                  <p className="m-0 text-[13.5px] leading-relaxed text-[var(--tpr-muted)]">
                    {missingPerson
                      ? `「${search.query.trim()}」不是库里的${search.filter === 'author' ? '作者' : '译者'}名字。可以改用完整名字，或切到「全部」按内容搜索。`
                      : '当前筛选条件按「同时包含（交集）」匹配，条件组合过严或临时排除过多时可能返回 0 项结果。'}
                  </p>
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
                  {activeFilters.length > 0 || tempExcludedTags.length > 0 ? (
                    <button
                      type="button"
                      onClick={handleRelaxFilters}
                      className="tpr-btn-secondary-accent min-h-[36px] px-4 text-[13px]"
                    >
                      移除部分筛选条件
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
          ) : sortedItems.length > 0 ? (
            <div
              className={resultsEntering ? 'tpr-search-results-entering' : undefined}
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget) {
                  setResultsEntering(false);
                }
              }}
            >
              <SearchResults
                items={sortedItems}
                snapshot={snapshot}
                viewMode={viewMode}
                query={search.query}
                activeFilters={activeFilters}
                onToggleFilter={handleToggleFilter}
                onPersonSelect={selectPerson}
                blockStatusByKey={evaluatedSearch.statusByKey}
              />
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 自定义常用标签原生 <dialog> 弹窗 */}
      <CustomQuickTagsDialog
        open={customDialogState.open}
        kind={customDialogState.kind}
        initialSelected={
          customDialogState.kind === 'character' ? resolvedCharQuick.names : resolvedPlotQuick.names
        }
        defaultNames={customDialogState.kind === 'character' ? defaultCharNames : defaultPlotNames}
        tags={allowedTags}
        tagCounts={tagCounts}
        blockedTagIds={blockedTagIds}
        blockedTagNames={blockedTagNames}
        onSave={handleSaveCustomQuickTags}
        onClose={handleCloseCustomDialog}
      />

      {/* 轻量实色 Toast（冲突提示 / 屏蔽说明） */}
      {toast ? (
        <div className="tpr-search-toast" role="status" aria-live="polite">
          <span>{toast.message}</span>
          {toast.linkTo && toast.linkLabel ? (
            <Link
              to={toast.linkTo}
              className="shrink-0 font-semibold underline underline-offset-2"
              onClick={() => setToast(null)}
            >
              {toast.linkLabel}
            </Link>
          ) : null}
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="关闭提示"
            className="ml-1 border-0 bg-transparent p-0 text-current opacity-75 hover:opacity-100"
          >
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}
