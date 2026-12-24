export {
  type BuildSearchOptions,
  type BuildSearchResult,
  buildSearchIndex,
  resolveHit,
} from './build.js';
export {
  createSearchEngine,
  FIELD_NAMES,
  FIELD_WEIGHTS,
  type FieldName,
  type FilterKind,
  type HitKind,
  type SearchDoc,
  type SearchEngine,
  type SearchFieldTokens,
  type SearchHit,
  type SearchOptions,
} from './engine.js';
export { groupSearchItems, SERIES_GROUP_MIN, type SearchResultRow } from './group.js';
export {
  isEmptyQuery,
  normalizeTagName,
  type ParsedQuery,
  parseQuery,
  VIRTUAL_TAG_LABELS,
  type VirtualTagLabel,
} from './parse-query.js';
export {
  type PeopleFilter,
  type PersonMatch,
  type PersonRole,
  resolvePeopleByName,
  type SearchPersonRef,
} from './people.js';
export {
  createSearchService,
  type SearchItem,
  type SearchResponse,
  type SearchSeriesRef,
  type SearchService,
} from './service.js';
export {
  buildSnippets,
  flattenSnippet,
  type SnippetOptions,
  type SnippetPart,
} from './snippet.js';
export {
  addIncludeFilter,
  buildHistorySignature,
  computeTagWorkCounts,
  DEFAULT_QUICK_TAGS_LIMIT,
  filterPillKey,
  formatHistoryEntryLabel,
  getDefaultQuickTags,
  type IncludeFilterMutation,
  MAX_CUSTOM_QUICK_TAGS,
  moveListItem,
  normalizeFilterValue,
  type QuickTagCategory,
  recordSearchHistory,
  relaxSearchCriteria,
  removeIncludeFilter,
  removeSearchHistoryItem,
  reorderList,
  resolveQuickTags,
  SEARCH_HISTORY_MAX,
  type SearchFilterPill,
  type SearchFilterType,
  type SearchHistoryEntry,
  type SearchSortBy,
  sortSearchItems,
  type TempExcludeMutation,
  toggleIncludeFilter,
  toggleTempExcludeTag,
} from './state.js';
export { bigramsOnly, toIndexText, tokenizeZh } from './tokenize.js';
