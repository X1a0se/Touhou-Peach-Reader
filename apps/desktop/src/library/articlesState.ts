import { WORD_COUNT_RANGES, type WordCountRange } from '@tpr/core';

export type StatusFilter = 'all' | 'short' | 'ongoing' | 'completed';
export type ProgressFilter = 'all' | 'unread' | 'reading' | 'done';
export type SortMode = 'updated' | 'recent' | 'title-asc' | 'words-asc' | 'words-desc';
export type ViewMode = 'card' | 'list';
export type PageSize = 12 | 24 | 999;

export interface ArticlesFilterState {
  readonly query: string;
  readonly statusFilter: StatusFilter;
  readonly progressFilter: ProgressFilter;
  readonly wordCountRange: WordCountRange;
  readonly onlyTranslated: boolean;
  readonly showR18: boolean;
  readonly sortMode: SortMode;
  readonly pageSize: PageSize;
  readonly page: number;
}

export interface ArticlesSessionState extends ArticlesFilterState {
  readonly expandedSeries: readonly string[];
}

export const DEFAULT_ARTICLES_FILTER_STATE: ArticlesFilterState = {
  query: '',
  statusFilter: 'all',
  progressFilter: 'all',
  wordCountRange: 'all',
  onlyTranslated: false,
  showR18: true,
  sortMode: 'updated',
  pageSize: 12,
  page: 1,
};

export const DEFAULT_VIEW_MODE: ViewMode = 'card';

const VIEW_MODE_STORAGE_KEY = 'tpr_articles_view_mode_v1';
const SESSION_STORAGE_PREFIX = 'tpr_articles_session_v1:';

const VALID_STATUS_FILTERS: ReadonlySet<string> = new Set<StatusFilter>([
  'all',
  'short',
  'ongoing',
  'completed',
]);
const VALID_PROGRESS_FILTERS: ReadonlySet<string> = new Set<ProgressFilter>([
  'all',
  'unread',
  'reading',
  'done',
]);
const VALID_WORD_COUNT_RANGES: ReadonlySet<string> = new Set<WordCountRange>(
  WORD_COUNT_RANGES.map((option) => option.value),
);
const VALID_SORT_MODES: ReadonlySet<string> = new Set<SortMode>([
  'updated',
  'recent',
  'title-asc',
  'words-asc',
  'words-desc',
]);
const VALID_PAGE_SIZES: ReadonlySet<number> = new Set<PageSize>([12, 24, 999]);

const URL_PARAM_KEYS = [
  'q',
  'status',
  'progress',
  'words',
  'translated',
  'r18',
  'sort',
  'pageSize',
  'page',
] as const;

function parseWordCountRange(value: unknown): WordCountRange {
  return typeof value === 'string' && VALID_WORD_COUNT_RANGES.has(value)
    ? (value as WordCountRange)
    : DEFAULT_ARTICLES_FILTER_STATE.wordCountRange;
}

function parseStatusFilter(value: unknown): StatusFilter {
  return typeof value === 'string' && VALID_STATUS_FILTERS.has(value)
    ? (value as StatusFilter)
    : DEFAULT_ARTICLES_FILTER_STATE.statusFilter;
}

function parseProgressFilter(value: unknown): ProgressFilter {
  return typeof value === 'string' && VALID_PROGRESS_FILTERS.has(value)
    ? (value as ProgressFilter)
    : DEFAULT_ARTICLES_FILTER_STATE.progressFilter;
}

function parseSortMode(value: unknown): SortMode {
  return typeof value === 'string' && VALID_SORT_MODES.has(value)
    ? (value as SortMode)
    : DEFAULT_ARTICLES_FILTER_STATE.sortMode;
}

export function parsePageSize(value: unknown): PageSize {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(numeric) && VALID_PAGE_SIZES.has(numeric)
    ? (numeric as PageSize)
    : DEFAULT_ARTICLES_FILTER_STATE.pageSize;
}

function parsePage(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(numeric) || numeric < 1) return DEFAULT_ARTICLES_FILTER_STATE.page;
  return numeric;
}

function parseExpandedSeries(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function hasArticlesUrlParams(params: URLSearchParams): boolean {
  return URL_PARAM_KEYS.some((key) => params.has(key));
}

export function parseArticlesSearchParams(params: URLSearchParams): ArticlesFilterState {
  const query = params.get('q') ?? DEFAULT_ARTICLES_FILTER_STATE.query;
  const translatedRaw = params.get('translated');
  const r18Raw = params.get('r18');

  return {
    query,
    statusFilter: parseStatusFilter(params.get('status')),
    progressFilter: parseProgressFilter(params.get('progress')),
    wordCountRange: parseWordCountRange(params.get('words')),
    onlyTranslated: translatedRaw === '1' || translatedRaw === 'true',
    showR18: !(r18Raw === '0' || r18Raw === 'false'),
    sortMode: parseSortMode(params.get('sort')),
    pageSize: parsePageSize(params.get('pageSize')),
    page: parsePage(params.get('page')),
  };
}

export function serializeArticlesSearchParams(state: ArticlesFilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.query.length > 0) params.set('q', state.query);
  if (state.statusFilter !== DEFAULT_ARTICLES_FILTER_STATE.statusFilter) {
    params.set('status', state.statusFilter);
  }
  if (state.progressFilter !== DEFAULT_ARTICLES_FILTER_STATE.progressFilter) {
    params.set('progress', state.progressFilter);
  }
  if (state.wordCountRange !== DEFAULT_ARTICLES_FILTER_STATE.wordCountRange) {
    params.set('words', state.wordCountRange);
  }
  if (state.onlyTranslated) params.set('translated', '1');
  if (!state.showR18) params.set('r18', '0');
  if (state.sortMode !== DEFAULT_ARTICLES_FILTER_STATE.sortMode) {
    params.set('sort', state.sortMode);
  }
  if (state.pageSize !== DEFAULT_ARTICLES_FILTER_STATE.pageSize) {
    params.set('pageSize', String(state.pageSize));
  }
  if (state.page > 1) params.set('page', String(state.page));
  return params;
}

export function computeTotalPages(totalRows: number, pageSize: PageSize): number {
  if (pageSize >= 999) return 1;
  if (!Number.isFinite(totalRows) || totalRows <= 0) return 1;
  return Math.max(1, Math.ceil(totalRows / pageSize));
}

export function clampPage(page: number, totalPages: number): number {
  const safeTotal = Number.isFinite(totalPages) && totalPages >= 1 ? Math.floor(totalPages) : 1;
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), safeTotal);
}

export function resolveArticlesState(
  searchParams: URLSearchParams,
  sessionState: ArticlesSessionState | null,
): ArticlesSessionState {
  if (hasArticlesUrlParams(searchParams)) {
    return {
      ...parseArticlesSearchParams(searchParams),
      expandedSeries: sessionState?.expandedSeries ?? [],
    };
  }
  if (sessionState) return sessionState;
  return {
    ...DEFAULT_ARTICLES_FILTER_STATE,
    expandedSeries: [],
  };
}

function sessionStorageKey(databaseId: string): string {
  return `${SESSION_STORAGE_PREFIX}${databaseId}`;
}

export function loadArticlesSessionState(
  databaseId: string | undefined,
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined'
    ? window.sessionStorage
    : null,
): ArticlesSessionState | null {
  if (!databaseId || !storage) return null;
  try {
    const raw = storage.getItem(sessionStorageKey(databaseId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    return {
      query: typeof obj.query === 'string' ? obj.query : DEFAULT_ARTICLES_FILTER_STATE.query,
      statusFilter: parseStatusFilter(obj.statusFilter),
      progressFilter: parseProgressFilter(obj.progressFilter),
      wordCountRange: parseWordCountRange(obj.wordCountRange),
      onlyTranslated:
        typeof obj.onlyTranslated === 'boolean'
          ? obj.onlyTranslated
          : DEFAULT_ARTICLES_FILTER_STATE.onlyTranslated,
      showR18:
        typeof obj.showR18 === 'boolean' ? obj.showR18 : DEFAULT_ARTICLES_FILTER_STATE.showR18,
      sortMode: parseSortMode(obj.sortMode),
      pageSize: parsePageSize(obj.pageSize),
      page: parsePage(obj.page),
      expandedSeries: parseExpandedSeries(obj.expandedSeries),
    };
  } catch {
    return null;
  }
}

export function saveArticlesSessionState(
  databaseId: string | undefined,
  state: ArticlesSessionState,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof window !== 'undefined'
    ? window.sessionStorage
    : null,
): void {
  if (!databaseId || !storage) return;
  try {
    storage.setItem(sessionStorageKey(databaseId), JSON.stringify(state));
  } catch {
    // 隐私模式或存储受限时静默降级，不中断浏览体验
  }
}

export function loadArticlesViewMode(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): ViewMode {
  if (!storage) return DEFAULT_VIEW_MODE;
  try {
    const raw = storage.getItem(VIEW_MODE_STORAGE_KEY);
    return raw === 'list' ? 'list' : DEFAULT_VIEW_MODE;
  } catch {
    return DEFAULT_VIEW_MODE;
  }
}

export function saveArticlesViewMode(
  mode: ViewMode,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // 隐私模式或存储受限时静默降级
  }
}
