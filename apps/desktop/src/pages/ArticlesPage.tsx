import {
  type ArticleListRow,
  type BlockedDisplayMode,
  type DBSnapshot,
  evaluateWorkBlockStatus,
  filterByWordCountRange,
  groupArticlesBySeries,
  hasR18PlotTag,
  partitionBlockedWorks,
  resolveTags,
  sortByWordCount,
  sumWordCounts,
  WORD_COUNT_RANGES,
  type WordCountRange,
  type WorkBlockStatus,
} from '@tpr/core';
import type { ArticleMeta } from '@tpr/schema';
import { memo, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useBlocklist } from '../blocklist/BlocklistProvider.js';
import { DelayedSkeleton } from '../components/motion/PaperSkeletons.js';
import { WordCount } from '../components/WordCount.js';
import {
  BlockedHiddenEmptyState,
  BlockedWorkCard,
  BlockedWorkCompactRow,
  TempExpandedBanner,
} from '../components/work/BlockedWorkState.js';
import { BookCover } from '../components/work/BookCover.js';
import { DualTagList } from '../components/work/DualTagList.js';
import { FavButton } from '../components/work/FavButton.js';
import {
  firstAuthorName,
  formatCreators,
  handleCardKeyDown,
  resolveCoverUrl,
  shouldTriggerCardClick,
} from '../components/work/helpers.js';
import { R18Summary } from '../components/work/R18Summary.js';
import { WorkStatusBadge } from '../components/work/WorkStatusBadge.js';
import { useServices } from '../context.js';
import { useFavorites } from '../favorites/FavoritesProvider.js';
import {
  clampPage,
  computeTotalPages,
  loadArticlesSessionState,
  loadArticlesViewMode,
  type PageSize,
  type ProgressFilter,
  parsePageSize,
  resolveArticlesState,
  type SortMode,
  type StatusFilter,
  saveArticlesSessionState,
  saveArticlesViewMode,
  serializeArticlesSearchParams,
  type ViewMode,
} from '../library/articlesState.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useWordCounts } from '../library/useWordCounts.js';
import { useReading } from '../reading/ReadingProvider.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

const STATUS_FILTERS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'short', label: '短篇' },
  { value: 'ongoing', label: '连载中' },
  { value: 'completed', label: '已完结' },
];

const PROGRESS_FILTERS: ReadonlyArray<{ value: ProgressFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unread', label: '未读' },
  { value: 'reading', label: '阅读中' },
  { value: 'done', label: '已读完' },
];

function articleStatusKind(
  article: ArticleMeta,
  snapshot: DBSnapshot,
): 'oneshot' | 'ongoing' | 'completed' {
  if (article.type === 'short') return 'oneshot';
  const series = article.seriesId ? snapshot.maps.series.get(article.seriesId) : undefined;
  return series?.status === 'completed' ? 'completed' : 'ongoing';
}

const LibraryArticleCard = memo(function LibraryArticleCard({
  article,
  position,
  snapshot,
  databaseDir,
}: {
  article: ArticleMeta;
  position: number | null;
  snapshot: DBSnapshot;
  databaseDir: string | undefined;
}) {
  const services = useServices();
  const navigate = useNavigate();
  const favorites = useFavorites();
  const reading = useReading();

  const series = article.seriesId ? snapshot.maps.series.get(article.seriesId) : undefined;
  const coverUrl = resolveCoverUrl(services.platform, databaseDir, snapshot, article.coverImageId);
  const tags = resolveTags(snapshot, [...article.characterTagIds, ...article.plotTagIds]);
  const r18 = hasR18PlotTag(snapshot, article.plotTagIds);
  const kind = articleStatusKind(article, snapshot);
  const creators = formatCreators(snapshot, article.authorIds, article.translatorIds);
  const authorShort = firstAuthorName(snapshot, article.authorIds);
  const isFav = favorites.isFavorite('article', article.id);
  const mark = reading.article(article.id);
  const pct = mark ? Math.round(mark.progress * 100) : 0;
  const target = `/article/${article.id}`;

  return (
    <article
      aria-label={`阅读《${article.title}》`}
      onClick={(event) => {
        if (!shouldTriggerCardClick(event)) return;
        navigate(target);
      }}
      onKeyDown={(event) => handleCardKeyDown(event, () => navigate(target))}
      className="tpr-paper-card tpr-work-card-interactive flex flex-col justify-between gap-3.5 p-5"
    >
      <div className="flex items-start gap-4">
        <BookCover
          title={article.title}
          author={authorShort}
          isSeries={article.type === 'series-entry'}
          r18={r18}
          coverUrl={coverUrl}
          size="md"
        />

        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {/* Top metadata row */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <WorkStatusBadge kind={kind} chapters={series?.articleIds.length} r18={r18} compact />
              {position !== null ? (
                <span className="inline-flex h-[22px] items-center rounded border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] px-1.5 text-[11.5px] font-medium text-[var(--tpr-accent-text)]">
                  第 {position} 话
                </span>
              ) : null}
              <WordCount
                ids={[article.id]}
                className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]"
              />
            </div>

            <FavButton
              active={isFav}
              onToggle={() => void favorites.toggle('article', article.id)}
            />
          </div>

          {/* Serif title */}
          <h3 className="tpr-font-display tpr-clamp-2 m-0 text-[17.5px] font-bold leading-snug text-[var(--tpr-fg)]">
            <Link
              to={target}
              onClick={(event) => event.stopPropagation()}
              className="hover:text-[var(--tpr-accent-text)]"
            >
              {article.title}
            </Link>
          </h3>

          {/* Creators + Series link */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-[var(--tpr-muted)]">
            {creators ? <span className="tpr-truncate">{creators}</span> : null}
            {series ? (
              <Link
                to={`/series/${series.id}`}
                onClick={(event) => event.stopPropagation()}
                className="tpr-truncate text-[12.5px] text-[var(--tpr-accent-text)] hover:underline"
              >
                所属系列：《{series.title}》
              </Link>
            ) : null}
          </div>

          {/* Summary / R18 gate */}
          {article.summary ? (
            <div className="mt-0.5">
              <R18Summary summary={article.summary} r18={r18} clampClass="tpr-clamp-2" />
            </div>
          ) : null}
        </div>
      </div>

      {/* Reading progress (when started) + DualTagList + Date */}
      <div className="flex flex-col gap-2.5 border-t border-[var(--tpr-border-soft)] pt-3">
        {pct > 0 ? (
          <div className="flex items-center gap-2.5">
            <div className="tpr-progress-track flex-1">
              <div
                className={`tpr-progress-fill ${pct >= 99 ? 'is-done' : ''}`}
                style={{ width: `${Math.min(100, pct)}%` }}
              />
            </div>
            <span className="tpr-font-mono-num shrink-0 text-[11.5px] text-[var(--tpr-muted)]">
              {pct >= 99 ? '已读完' : `已读 ${pct}%`}
            </span>
          </div>
        ) : null}

        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0 flex-1">
            <DualTagList tags={tags} maxVisible={4} />
          </div>
          <span className="tpr-font-mono-num shrink-0 text-[11.5px] text-[var(--tpr-muted)]">
            {article.updatedAt.slice(0, 10)}
          </span>
        </div>
      </div>
    </article>
  );
});

const LibraryArticleListRow = memo(function LibraryArticleListRow({
  article,
  position,
  snapshot,
  databaseDir,
}: {
  article: ArticleMeta;
  position: number | null;
  snapshot: DBSnapshot;
  databaseDir: string | undefined;
}) {
  const services = useServices();
  const navigate = useNavigate();
  const favorites = useFavorites();
  const reading = useReading();

  const series = article.seriesId ? snapshot.maps.series.get(article.seriesId) : undefined;
  const coverUrl = resolveCoverUrl(services.platform, databaseDir, snapshot, article.coverImageId);
  const r18 = hasR18PlotTag(snapshot, article.plotTagIds);
  const kind = articleStatusKind(article, snapshot);
  const creators = formatCreators(snapshot, article.authorIds, article.translatorIds);
  const isFav = favorites.isFavorite('article', article.id);
  const mark = reading.article(article.id);
  const pct = mark ? Math.round(mark.progress * 100) : 0;
  const target = `/article/${article.id}`;

  return (
    <article
      aria-label={`阅读《${article.title}》`}
      onClick={(event) => {
        if (!shouldTriggerCardClick(event)) return;
        navigate(target);
      }}
      onKeyDown={(event) => handleCardKeyDown(event, () => navigate(target))}
      className="tpr-library-list-row is-clickable"
    >
      <BookCover
        title={article.title}
        isSeries={article.type === 'series-entry'}
        r18={r18}
        coverUrl={coverUrl}
        size="xs"
      />

      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <WorkStatusBadge kind={kind} chapters={series?.articleIds.length} r18={r18} compact />
          {position !== null ? (
            <span className="inline-flex h-[22px] items-center rounded border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] px-1.5 text-[11px] font-medium text-[var(--tpr-accent-text)]">
              第 {position} 话
            </span>
          ) : null}
          <Link
            to={target}
            onClick={(event) => event.stopPropagation()}
            className="tpr-font-display tpr-truncate text-[15.5px] font-bold text-[var(--tpr-fg)] hover:text-[var(--tpr-accent-text)]"
          >
            {article.title}
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12.5px] text-[var(--tpr-muted)]">
          {creators ? <span className="tpr-truncate">{creators}</span> : null}
          <WordCount ids={[article.id]} className="tpr-font-mono-num" />
          <span className="tpr-font-mono-num">{article.updatedAt.slice(0, 10)}</span>
        </div>
      </div>

      {/* Progress column */}
      <div className="tpr-list-col-progress flex flex-col gap-1">
        <div className="flex items-center justify-between text-[11.5px] text-[var(--tpr-muted)]">
          <span>{pct >= 99 ? '已读完' : pct > 0 ? '阅读中' : '未读'}</span>
          <span className="tpr-font-mono-num">{pct}%</span>
        </div>
        <div className="tpr-progress-track">
          <div
            className={`tpr-progress-fill ${pct >= 99 ? 'is-done' : ''}`}
            style={{ width: `${Math.min(100, pct)}%` }}
          />
        </div>
      </div>

      <div className="flex items-center gap-1">
        <FavButton active={isFav} onToggle={() => void favorites.toggle('article', article.id)} />
      </div>
    </article>
  );
});

function LibrarySeriesGroup({
  row,
  snapshot,
  databaseDir,
  viewMode,
  expanded,
  onToggle,
  blockStatusByArticleId,
  tempExpandedIds,
  onToggleTempExpand,
}: {
  row: Extract<ArticleListRow, { kind: 'group' }>;
  snapshot: DBSnapshot;
  databaseDir: string | undefined;
  viewMode: ViewMode;
  expanded: boolean;
  onToggle(): void;
  blockStatusByArticleId: ReadonlyMap<string, WorkBlockStatus>;
  tempExpandedIds: ReadonlySet<string>;
  onToggleTempExpand(key: string): void;
}) {
  const services = useServices();
  const favorites = useFavorites();
  const panelId = `library-series-${row.series.id}`;
  const coverUrl = resolveCoverUrl(
    services.platform,
    databaseDir,
    snapshot,
    row.series.coverImageId,
  );
  const tags = resolveTags(snapshot, [...row.series.characterTagIds, ...row.series.plotTagIds]);
  const r18 = hasR18PlotTag(snapshot, row.series.plotTagIds);
  const creators = formatCreators(snapshot, row.series.authorIds);
  const authorShort = firstAuthorName(snapshot, row.series.authorIds);
  const isFav = favorites.isFavorite('series', row.series.id);

  return (
    <section className="tpr-paper-card flex flex-col overflow-hidden">
      <div className="flex flex-wrap items-start gap-4 p-5">
        <BookCover
          title={row.series.title}
          author={authorShort}
          isSeries
          r18={r18}
          coverUrl={coverUrl}
          size={viewMode === 'list' ? 'sm' : 'md'}
        />

        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <WorkStatusBadge
                kind={row.series.status === 'completed' ? 'completed' : 'ongoing'}
                chapters={row.items.length}
                r18={r18}
              />
              <WordCount
                ids={row.items.map((item) => item.article.id)}
                className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]"
              />
            </div>

            <div className="flex items-center gap-2">
              <FavButton
                active={isFav}
                onToggle={() => void favorites.toggle('series', row.series.id)}
              />
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={panelId}
                onClick={onToggle}
                className="tpr-btn-ghost min-h-[32px] px-3 text-[12.5px]"
              >
                <span>{expanded ? '收起章节' : `展开 ${row.items.length} 篇`}</span>
                <svg
                  className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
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
              </button>
            </div>
          </div>

          <h3 className="tpr-font-display m-0 text-[18.5px] font-bold leading-snug text-[var(--tpr-fg)]">
            <Link to={`/series/${row.series.id}`} className="hover:text-[var(--tpr-accent-text)]">
              {row.series.title}
            </Link>
          </h3>

          {creators ? <p className="m-0 text-[13px] text-[var(--tpr-muted)]">{creators}</p> : null}

          {row.series.summary ? (
            <R18Summary summary={row.series.summary} r18={r18} clampClass="tpr-clamp-2" />
          ) : null}

          <DualTagList tags={tags} maxVisible={5} className="mt-1" />
        </div>
      </div>

      {expanded ? (
        <div
          id={panelId}
          className="border-t border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-4"
        >
          {viewMode === 'card' ? (
            <div className="tpr-library-card-grid">
              {row.items.map((item) => {
                const key = `article:${item.article.id}`;
                const bs = blockStatusByArticleId.get(item.article.id);
                if (bs?.blocked && !tempExpandedIds.has(key)) {
                  return (
                    <BlockedWorkCard
                      key={item.article.id}
                      title={item.article.title}
                      blockStatus={bs}
                      onExpandTemp={() => onToggleTempExpand(key)}
                    />
                  );
                }
                return (
                  <div key={item.article.id} className="flex flex-col">
                    {bs?.blocked ? (
                      <TempExpandedBanner
                        blockStatus={bs}
                        onCollapse={() => onToggleTempExpand(key)}
                      />
                    ) : null}
                    <LibraryArticleCard
                      article={item.article}
                      position={item.position}
                      snapshot={snapshot}
                      databaseDir={databaseDir}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="tpr-paper-card overflow-hidden">
              {row.items.map((item) => {
                const key = `article:${item.article.id}`;
                const bs = blockStatusByArticleId.get(item.article.id);
                if (bs?.blocked && !tempExpandedIds.has(key)) {
                  return (
                    <BlockedWorkCompactRow
                      key={item.article.id}
                      title={item.article.title}
                      blockStatus={bs}
                      onExpandTemp={() => onToggleTempExpand(key)}
                    />
                  );
                }
                return (
                  <div key={item.article.id}>
                    {bs?.blocked ? (
                      <TempExpandedBanner
                        blockStatus={bs}
                        onCollapse={() => onToggleTempExpand(key)}
                      />
                    ) : null}
                    <LibraryArticleListRow
                      article={item.article}
                      position={item.position}
                      snapshot={snapshot}
                      databaseDir={databaseDir}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function ArticlesPage() {
  const services = useServices();
  const { snapshot, status } = useLibraryContext();
  const reading = useReading();
  const [searchParams, setSearchParams] = useSearchParams();
  const blocklist = useBlocklist();
  const { settings } = useSettingsContext();

  const databaseId = snapshot?.manifest.databaseId;

  const [initialState] = useState(() =>
    resolveArticlesState(searchParams, loadArticlesSessionState(databaseId)),
  );
  const [hydratedDbId, setHydratedDbId] = useState<string | undefined>(databaseId);

  const [query, setQuery] = useState(initialState.query);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(initialState.statusFilter);
  const [progressFilter, setProgressFilter] = useState<ProgressFilter>(initialState.progressFilter);
  const [wordCountRange, setWordCountRange] = useState<WordCountRange>(initialState.wordCountRange);
  const [onlyTranslated, setOnlyTranslated] = useState(initialState.onlyTranslated);
  const [r18Override, setR18Override] = useState<boolean | null>(() =>
    searchParams.has('r18') ? initialState.showR18 : null,
  );
  const [displayModeOverride, setDisplayModeOverride] = useState<BlockedDisplayMode | null>(null);
  const [tempExpandedIds, setTempExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [sortMode, setSortMode] = useState<SortMode>(initialState.sortMode);
  const [viewMode, setViewMode] = useState<ViewMode>(() => loadArticlesViewMode());
  const [pageSize, setPageSize] = useState<PageSize>(initialState.pageSize);
  const [page, setPage] = useState<number>(initialState.page);
  const [expandedSeries, setExpandedSeries] = useState<ReadonlySet<string>>(
    () => new Set(initialState.expandedSeries),
  );

  // 冷启动等待数据库就绪后补做一次 sessionStorage 恢复；切换数据库时隔离各库展开态。
  useEffect(() => {
    if (!databaseId || hydratedDbId === databaseId) return;
    const sessionState = loadArticlesSessionState(databaseId);
    if (hydratedDbId === undefined) {
      const resolved = resolveArticlesState(searchParams, sessionState);
      setQuery(resolved.query);
      setStatusFilter(resolved.statusFilter);
      setProgressFilter(resolved.progressFilter);
      setWordCountRange(resolved.wordCountRange);
      setOnlyTranslated(resolved.onlyTranslated);
      if (searchParams.has('r18')) {
        setR18Override(resolved.showR18);
      }
      setSortMode(resolved.sortMode);
      setPageSize(resolved.pageSize);
      setPage(resolved.page);
      setExpandedSeries(new Set(resolved.expandedSeries));
    } else {
      setExpandedSeries(new Set(sessionState?.expandedSeries ?? []));
    }
    setHydratedDbId(databaseId);
  }, [databaseId, hydratedDbId, searchParams]);

  const showR18 = r18Override ?? settings.showR18;
  const isR18Overridden = r18Override !== null && r18Override !== settings.showR18;
  const displayMode = displayModeOverride ?? settings.blockedDisplayMode;

  const toggleTempExpand = (key: string): void => {
    setTempExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const loaded = services.library.current();
  const databaseDir = loaded?.dir;

  const stats = useMemo(() => {
    if (!snapshot) return { total: 0, shorts: 0, seriesCount: 0 };
    const shorts = snapshot.articles.filter((a) => a.type === 'short').length;
    return {
      total: snapshot.articles.length,
      shorts,
      seriesCount: snapshot.series.length,
    };
  }, [snapshot]);

  const readingArticle = reading.article;
  const readingHistoryForFilter =
    progressFilter !== 'all' || sortMode === 'recent' ? reading.history : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: readingHistoryForFilter 仅在按阅读进度筛选或最近阅读排序时触发重算
  const candidates = useMemo(() => {
    if (!snapshot) return [];
    const needle = query.trim().toLowerCase();

    const filtered = snapshot.articles
      .filter((article) => {
        if (statusFilter === 'short') return article.type === 'short';
        if (statusFilter === 'ongoing' || statusFilter === 'completed') {
          if (article.type !== 'series-entry') return false;
          const series = article.seriesId ? snapshot.maps.series.get(article.seriesId) : undefined;
          return (series?.status ?? 'ongoing') === statusFilter;
        }
        return true;
      })
      .filter((article) => {
        if (onlyTranslated && article.translatorIds.length === 0) return false;
        return true;
      })
      .filter((article) => {
        if (progressFilter === 'all') return true;
        const mark = readingArticle(article.id);
        const pct = mark ? Math.round(mark.progress * 100) : 0;
        if (progressFilter === 'unread') return pct === 0;
        if (progressFilter === 'done') return pct >= 99;
        return pct > 0 && pct < 99;
      })
      .filter((article) => {
        if (!needle) return true;
        if (article.title.toLowerCase().includes(needle)) return true;
        if (article.summary.toLowerCase().includes(needle)) return true;
        if (
          formatCreators(snapshot, article.authorIds, article.translatorIds)
            .toLowerCase()
            .includes(needle)
        ) {
          return true;
        }
        return resolveTags(snapshot, [...article.characterTagIds, ...article.plotTagIds]).some(
          (tag) => tag.name.toLowerCase().includes(needle),
        );
      });

    return filtered.slice().sort((a, b) => {
      if (sortMode === 'title-asc') return a.title.localeCompare(b.title, 'zh-CN');
      if (sortMode === 'recent') {
        const ra = readingArticle(a.id)?.lastReadAt ?? '';
        const rb = readingArticle(b.id)?.lastReadAt ?? '';
        if (ra !== rb) return ra < rb ? 1 : -1;
      }
      return a.updatedAt < b.updatedAt
        ? 1
        : a.updatedAt > b.updatedAt
          ? -1
          : a.id.localeCompare(b.id);
    });
  }, [
    snapshot,
    query,
    statusFilter,
    progressFilter,
    onlyTranslated,
    sortMode,
    readingArticle,
    readingHistoryForFilter,
  ]);

  const partitioned = useMemo(() => {
    if (!snapshot) {
      return {
        visibleItems: [] as { item: ArticleMeta; blockStatus: WorkBlockStatus }[],
        blockedCount: 0,
        blockedByR18Count: 0,
      };
    }
    return partitionBlockedWorks(candidates, snapshot, {
      blockedTagIds: blocklist.idSet,
      hideR18: !showR18,
      displayMode,
    });
  }, [snapshot, candidates, blocklist.idSet, showR18, displayMode]);

  const articles = useMemo(
    () => partitioned.visibleItems.map((entry) => entry.item),
    [partitioned.visibleItems],
  );

  const blockStatusByArticleId = useMemo(() => {
    const map = new Map<string, WorkBlockStatus>();
    for (const entry of partitioned.visibleItems) {
      map.set(entry.item.id, entry.blockStatus);
    }
    return map;
  }, [partitioned.visibleItems]);

  const { blockedCount, blockedByR18Count } = partitioned;

  const baseRows = useMemo(
    () => (snapshot ? groupArticlesBySeries(snapshot, articles) : []),
    [snapshot, articles],
  );

  const needsWordCounts =
    wordCountRange !== 'all' || sortMode === 'words-asc' || sortMode === 'words-desc';
  const candidateArticleIds = useMemo(
    () => (needsWordCounts ? articles.map((article) => article.id) : []),
    [articles, needsWordCounts],
  );
  const { counts: wordCounts, loading: wordCountsLoading } = useWordCounts(
    candidateArticleIds,
    needsWordCounts,
  );

  const rows = useMemo(() => {
    if (!needsWordCounts) return baseRows;
    const rowWordCount = (row: ArticleListRow): number | undefined =>
      row.kind === 'article'
        ? wordCounts.get(row.item.article.id)
        : sumWordCounts(
            row.items.map((item) => item.article.id),
            wordCounts,
          );
    const ranged =
      wordCountRange === 'all' || wordCountsLoading
        ? baseRows
        : filterByWordCountRange(baseRows, wordCountRange, rowWordCount);
    if (sortMode === 'words-asc') return sortByWordCount(ranged, 'asc', rowWordCount);
    if (sortMode === 'words-desc') return sortByWordCount(ranged, 'desc', rowWordCount);
    return ranged;
  }, [baseRows, needsWordCounts, sortMode, wordCountRange, wordCounts, wordCountsLoading]);

  const matchedArticleCount = useMemo(
    () => rows.reduce((sum, row) => sum + (row.kind === 'article' ? 1 : row.items.length), 0),
    [rows],
  );

  const totalRows = rows.length;
  const totalPages = computeTotalPages(totalRows, pageSize);
  const safePage = clampPage(page, totalPages);
  const startIndex = pageSize >= 999 ? 0 : (safePage - 1) * pageSize;
  const visibleRows = pageSize >= 999 ? rows : rows.slice(startIndex, startIndex + pageSize);

  // 数据库就绪或切换后，若当前页码超出合法范围则安全钳制到合法页码。
  useEffect(() => {
    if (status !== 'ready' || !snapshot) return;
    if (page !== safePage) {
      setPage(safePage);
    }
  }, [status, snapshot, page, safePage]);

  const filterState = useMemo(
    () => ({
      query,
      statusFilter,
      progressFilter,
      wordCountRange,
      onlyTranslated,
      showR18,
      sortMode,
      pageSize,
      page: status === 'ready' && snapshot ? safePage : page,
    }),
    [
      query,
      statusFilter,
      progressFilter,
      wordCountRange,
      onlyTranslated,
      showR18,
      sortMode,
      pageSize,
      page,
      safePage,
      status,
      snapshot,
    ],
  );

  // 将筛选与分页状态同步至 URL searchParams（replace: true），并按 databaseId 写入 sessionStorage。
  useEffect(() => {
    if (databaseId && hydratedDbId !== databaseId) return;

    const nextParams = serializeArticlesSearchParams(filterState);
    if (nextParams.toString() !== searchParams.toString()) {
      setSearchParams(nextParams, { replace: true });
    }

    if (databaseId) {
      saveArticlesSessionState(databaseId, {
        ...filterState,
        expandedSeries: Array.from(expandedSeries),
      });
    }
  }, [databaseId, hydratedDbId, filterState, expandedSeries, searchParams, setSearchParams]);

  const changeViewMode = (mode: ViewMode): void => {
    setViewMode(mode);
    saveArticlesViewMode(mode);
  };

  const hasActiveFilters =
    query.trim().length > 0 ||
    statusFilter !== 'all' ||
    progressFilter !== 'all' ||
    wordCountRange !== 'all' ||
    onlyTranslated ||
    isR18Overridden;

  const resetFilters = () => {
    setQuery('');
    setStatusFilter('all');
    setProgressFilter('all');
    setWordCountRange('all');
    setOnlyTranslated(false);
    setR18Override(null);
    setDisplayModeOverride(null);
    setPage(1);
  };

  const toggleSeries = (id: string): void => {
    setExpandedSeries((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="flex flex-col gap-5">
      {/* ==================== 区块一：页头与馆藏概览 ==================== */}
      <section
        aria-labelledby="libraryHeading"
        className="flex flex-wrap items-end justify-between gap-4"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-3">
            <h1
              id="libraryHeading"
              className="tpr-font-display m-0 text-[26px] font-bold leading-[1.3] text-[var(--tpr-fg)]"
            >
              文章库
            </h1>
            <span className="tpr-font-mono-num rounded-md border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-2 py-0.5 text-[12.5px] text-[var(--tpr-fg-2)]">
              查询到 {matchedArticleCount} 篇
            </span>
            {wordCountsLoading ? (
              <span className="text-[12px] text-[var(--tpr-muted)]">正在统计字数…</span>
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13.5px] text-[var(--tpr-muted)]">
            <span className="tpr-font-mono-num">
              共 {stats.total} 篇馆藏 · 短篇 {stats.shorts} · 系列 {stats.seriesCount}（同系列 ≥2
              篇自动折叠）
            </span>
            {blockedCount > 0 ? (
              <span className="tpr-stats-chip-blocked">
                <span>
                  {blockedCount} 篇{displayMode === 'hide' ? '已彻底隐藏' : '处于屏蔽状态'}（含{' '}
                  {blockedByR18Count} 篇 R18）
                </span>
              </span>
            ) : null}
          </div>
        </div>

        {/* Sort & View Switcher */}
        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          <div className="relative flex items-center">
            <label htmlFor="library-sort" className="sr-only">
              排序方式
            </label>
            <select
              id="library-sort"
              value={sortMode}
              onChange={(event) => {
                setSortMode(event.target.value as SortMode);
                setPage(1);
              }}
              aria-label="排序方式"
              className="tpr-paper-select"
            >
              <option value="updated">按最近更新</option>
              <option value="recent">按最近阅读</option>
              <option value="title-asc">按题名排序</option>
              <option value="words-asc">按字数从少到多</option>
              <option value="words-desc">按字数从多到少</option>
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

          <div className="tpr-seg-group" role="tablist" aria-label="展示视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'card'}
              onClick={() => changeViewMode('card')}
              className={`tpr-seg-btn flex items-center gap-1.5 ${viewMode === 'card' ? 'is-active' : ''}`}
              title="卡片视图"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="8" height="8" rx="1.5" />
                <rect x="13" y="3" width="8" height="8" rx="1.5" />
                <rect x="3" y="13" width="8" height="8" rx="1.5" />
                <rect x="13" y="13" width="8" height="8" rx="1.5" />
              </svg>
              <span>卡片</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              onClick={() => changeViewMode('list')}
              className={`tpr-seg-btn flex items-center gap-1.5 ${viewMode === 'list' ? 'is-active' : ''}`}
              title="紧凑列表视图"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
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
          </div>
        </div>
      </section>

      {/* ==================== 区块二：多维实色筛选区 ==================== */}
      <section
        aria-label="文章库多维筛选"
        className="tpr-paper-card flex flex-col gap-3.5 p-4 sm:p-5"
      >
        {/* Local quick filter input */}
        <div className="relative flex items-center">
          <svg
            className="pointer-events-none absolute left-3.5 h-4 w-4 text-[var(--tpr-muted)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7.5" />
            <path d="M20 20l-3.8-3.8" />
          </svg>
          <input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
            placeholder="按标题、简介、作者或标签快速过滤当前书库…"
            aria-label="过滤文章"
            className="h-[38px] w-full rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] py-0 pr-9 pl-10 text-[13.5px] text-[var(--tpr-fg)] outline-none placeholder:text-[var(--tpr-muted)] focus:border-[var(--tpr-accent)]"
          />
          {query ? (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setPage(1);
              }}
              aria-label="清空过滤词"
              className="absolute right-2 flex h-6 w-6 items-center justify-center rounded text-[var(--tpr-muted)] hover:bg-[var(--tpr-surface-hover)] hover:text-[var(--tpr-fg)]"
            >
              ×
            </button>
          ) : null}
        </div>

        {/* Row 1: 形态 + 进度 + 快捷开关 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="whitespace-nowrap text-[12px] font-medium text-[var(--tpr-muted)]">
                形态
              </span>
              <div className="tpr-seg-group" role="tablist" aria-label="按作品形态筛选">
                {STATUS_FILTERS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === item.value}
                    onClick={() => {
                      setStatusFilter(item.value);
                      setPage(1);
                    }}
                    className={`tpr-seg-btn ${statusFilter === item.value ? 'is-active' : ''}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="whitespace-nowrap text-[12px] font-medium text-[var(--tpr-muted)]">
                进度
              </span>
              <div className="tpr-seg-group" role="tablist" aria-label="按阅读进度筛选">
                {PROGRESS_FILTERS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    role="tab"
                    aria-selected={progressFilter === item.value}
                    onClick={() => {
                      setProgressFilter(item.value);
                      setPage(1);
                    }}
                    className={`tpr-seg-btn ${progressFilter === item.value ? 'is-active' : ''}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="whitespace-nowrap text-[12px] font-medium text-[var(--tpr-muted)]">
                字数
              </span>
              <div className="tpr-seg-group" role="tablist" aria-label="按字数区间筛选">
                {WORD_COUNT_RANGES.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    role="tab"
                    aria-selected={wordCountRange === item.value}
                    onClick={() => {
                      setWordCountRange(item.value);
                      setPage(1);
                    }}
                    className={`tpr-seg-btn ${wordCountRange === item.value ? 'is-active' : ''}`}
                  >
                    {item.value === 'all' ? '全部' : item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={onlyTranslated}
              onClick={() => {
                setOnlyTranslated((v) => !v);
                setPage(1);
              }}
              className={`tpr-filter-toggle ${onlyTranslated ? 'is-active' : ''}`}
            >
              <span className="tpr-filter-toggle-dot" aria-hidden="true" />
              <span>仅看译文</span>
            </button>

            <button
              type="button"
              aria-pressed={showR18}
              onClick={() => {
                const next = !showR18;
                setR18Override(next === settings.showR18 ? null : next);
                setPage(1);
              }}
              className={`tpr-filter-toggle ${showR18 ? 'is-active' : ''}`}
              title={`全局设置：${settings.showR18 ? '默认显示 R18' : '默认隐藏 R18'}；点击可本次临时覆盖`}
            >
              <span className="tpr-filter-toggle-dot" aria-hidden="true" />
              <span>
                {isR18Overridden
                  ? showR18
                    ? '显示 R18（本次）'
                    : '隐藏 R18（本次）'
                  : showR18
                    ? '显示 R18'
                    : '隐藏 R18（全局）'}
              </span>
            </button>
          </div>
        </div>

        {/* Active filter pills */}
        {hasActiveFilters ? (
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--tpr-border-soft)] pt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {query.trim() ? (
                <span className="tpr-active-pill">
                  <span>关键词：{query.trim()}</span>
                  <button
                    type="button"
                    aria-label="移除关键词筛选"
                    onClick={() => {
                      setQuery('');
                      setPage(1);
                    }}
                    className="tpr-active-pill-remove"
                  >
                    ×
                  </button>
                </span>
              ) : null}
              {statusFilter !== 'all' ? (
                <span className="tpr-active-pill">
                  <span>形态：{STATUS_FILTERS.find((f) => f.value === statusFilter)?.label}</span>
                  <button
                    type="button"
                    aria-label="移除形态筛选"
                    onClick={() => {
                      setStatusFilter('all');
                      setPage(1);
                    }}
                    className="tpr-active-pill-remove"
                  >
                    ×
                  </button>
                </span>
              ) : null}
              {progressFilter !== 'all' ? (
                <span className="tpr-active-pill">
                  <span>
                    进度：{PROGRESS_FILTERS.find((f) => f.value === progressFilter)?.label}
                  </span>
                  <button
                    type="button"
                    aria-label="移除进度筛选"
                    onClick={() => {
                      setProgressFilter('all');
                      setPage(1);
                    }}
                    className="tpr-active-pill-remove"
                  >
                    ×
                  </button>
                </span>
              ) : null}
              {wordCountRange !== 'all' ? (
                <span className="tpr-active-pill">
                  <span>
                    字数：{WORD_COUNT_RANGES.find((f) => f.value === wordCountRange)?.label}
                  </span>
                  <button
                    type="button"
                    aria-label="移除字数筛选"
                    onClick={() => setWordCountRange('all')}
                    className="tpr-active-pill-remove"
                  >
                    ×
                  </button>
                </span>
              ) : null}
              {onlyTranslated ? (
                <span className="tpr-active-pill">
                  <span>仅看译文</span>
                  <button
                    type="button"
                    aria-label="移除仅看译文筛选"
                    onClick={() => {
                      setOnlyTranslated(false);
                      setPage(1);
                    }}
                    className="tpr-active-pill-remove"
                  >
                    ×
                  </button>
                </span>
              ) : null}
              {isR18Overridden ? (
                <span className="tpr-active-pill">
                  <span>{showR18 ? '本次临时显示 R18' : '本次临时隐藏 R18'}</span>
                  <button
                    type="button"
                    aria-label="恢复全局 R18 设置"
                    onClick={() => {
                      setR18Override(null);
                      setPage(1);
                    }}
                    className="tpr-active-pill-remove"
                  >
                    ×
                  </button>
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={resetFilters}
              className="whitespace-nowrap border-0 bg-transparent p-0 text-[12.5px] font-medium text-[var(--tpr-accent-text)] hover:underline"
            >
              清空全部筛选
            </button>
          </div>
        ) : null}
      </section>

      {/* ==================== 区块三：双视图书库列表 ==================== */}
      {status === 'loading' ? (
        <DelayedSkeleton active variant="grid" count={4} showHeader={false} />
      ) : null}

      {status === 'ready' && !snapshot ? (
        <div className="tpr-paper-card flex flex-col items-center gap-3 p-10 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[var(--tpr-muted)]">
            <svg
              className="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
            </svg>
          </div>
          <div>
            <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
              还没有导入数据库
            </h2>
            <p className="mt-1 mb-0 text-[13.5px] text-[var(--tpr-muted)]">
              先去首页拖入一个 .tpr 数据库包，或从 GitHub 下载书库。
            </p>
          </div>
          <Link to="/import" className="tpr-btn-primary mt-1 min-h-[36px] px-4 text-[13px]">
            前往导入数据库
          </Link>
        </div>
      ) : null}

      {status === 'ready' && snapshot && rows.length === 0 ? (
        articles.length === 0 && displayMode === 'hide' && blockedCount > 0 ? (
          <BlockedHiddenEmptyState
            blockedCount={blockedCount}
            blockedByR18Count={blockedByR18Count}
            onTempShowPlaceholder={() => setDisplayModeOverride('placeholder')}
          />
        ) : (
          <div className="tpr-paper-card flex flex-col items-center gap-3 p-10 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[var(--tpr-muted)]">
              <svg
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
                <line x1="9" y1="10" x2="15" y2="10" />
              </svg>
            </div>
            <div>
              <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
                {hasActiveFilters ? '未找到匹配的馆藏作品' : '这个数据库还没有文章'}
              </h2>
              <p className="mt-1 mb-0 text-[13.5px] text-[var(--tpr-muted)]">
                {hasActiveFilters
                  ? '当前筛选或过滤条件过严，没有符合全部条件的作品。'
                  : '可以在内置编辑器里新建一篇短篇或系列。'}
              </p>
            </div>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={resetFilters}
                className="tpr-btn-secondary-accent mt-1 min-h-[36px] px-4 text-[13px]"
              >
                重置全部筛选
              </button>
            ) : null}
          </div>
        )
      ) : null}

      {snapshot && visibleRows.length > 0 ? (
        <section aria-label="馆藏作品列表" aria-live="polite" className="flex flex-col gap-4">
          {viewMode === 'card' ? (
            <div className="tpr-library-card-grid">
              {visibleRows.map((row) => {
                if (row.kind === 'article') {
                  const key = `article:${row.item.article.id}`;
                  const bs = blockStatusByArticleId.get(row.item.article.id);
                  if (bs?.blocked && !tempExpandedIds.has(key)) {
                    return (
                      <BlockedWorkCard
                        key={row.item.article.id}
                        title={row.item.article.title}
                        blockStatus={bs}
                        onExpandTemp={() => toggleTempExpand(key)}
                      />
                    );
                  }
                  return (
                    <div key={row.item.article.id} className="flex flex-col">
                      {bs?.blocked ? (
                        <TempExpandedBanner
                          blockStatus={bs}
                          onCollapse={() => toggleTempExpand(key)}
                        />
                      ) : null}
                      <LibraryArticleCard
                        article={row.item.article}
                        position={row.item.position}
                        snapshot={snapshot}
                        databaseDir={databaseDir}
                      />
                    </div>
                  );
                }
                const seriesKey = `series:${row.series.id}`;
                const seriesBs = evaluateWorkBlockStatus(row.series, snapshot, {
                  blockedTagIds: blocklist.idSet,
                  hideR18: !showR18,
                });
                if (seriesBs.blocked && !tempExpandedIds.has(seriesKey)) {
                  return (
                    <div key={seriesKey} className="col-span-full">
                      <BlockedWorkCard
                        title={`系列：${row.series.title}`}
                        blockStatus={seriesBs}
                        onExpandTemp={() => toggleTempExpand(seriesKey)}
                      />
                    </div>
                  );
                }
                return (
                  <div key={seriesKey} className="col-span-full flex flex-col">
                    {seriesBs.blocked ? (
                      <TempExpandedBanner
                        blockStatus={seriesBs}
                        onCollapse={() => toggleTempExpand(seriesKey)}
                      />
                    ) : null}
                    <LibrarySeriesGroup
                      row={row}
                      snapshot={snapshot}
                      databaseDir={databaseDir}
                      viewMode="card"
                      expanded={expandedSeries.has(row.series.id)}
                      onToggle={() => toggleSeries(row.series.id)}
                      blockStatusByArticleId={blockStatusByArticleId}
                      tempExpandedIds={tempExpandedIds}
                      onToggleTempExpand={toggleTempExpand}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {visibleRows.map((row) => {
                if (row.kind === 'article') {
                  const key = `article:${row.item.article.id}`;
                  const bs = blockStatusByArticleId.get(row.item.article.id);
                  if (bs?.blocked && !tempExpandedIds.has(key)) {
                    return (
                      <BlockedWorkCompactRow
                        key={row.item.article.id}
                        title={row.item.article.title}
                        blockStatus={bs}
                        onExpandTemp={() => toggleTempExpand(key)}
                      />
                    );
                  }
                  return (
                    <div key={row.item.article.id} className="tpr-paper-card overflow-hidden">
                      {bs?.blocked ? (
                        <TempExpandedBanner
                          blockStatus={bs}
                          onCollapse={() => toggleTempExpand(key)}
                        />
                      ) : null}
                      <LibraryArticleListRow
                        article={row.item.article}
                        position={row.item.position}
                        snapshot={snapshot}
                        databaseDir={databaseDir}
                      />
                    </div>
                  );
                }
                const seriesKey = `series:${row.series.id}`;
                const seriesBs = evaluateWorkBlockStatus(row.series, snapshot, {
                  blockedTagIds: blocklist.idSet,
                  hideR18: !showR18,
                });
                if (seriesBs.blocked && !tempExpandedIds.has(seriesKey)) {
                  return (
                    <BlockedWorkCompactRow
                      key={seriesKey}
                      title={`系列：${row.series.title}`}
                      blockStatus={seriesBs}
                      onExpandTemp={() => toggleTempExpand(seriesKey)}
                    />
                  );
                }
                return (
                  <div key={seriesKey} className="flex flex-col">
                    {seriesBs.blocked ? (
                      <TempExpandedBanner
                        blockStatus={seriesBs}
                        onCollapse={() => toggleTempExpand(seriesKey)}
                      />
                    ) : null}
                    <LibrarySeriesGroup
                      row={row}
                      snapshot={snapshot}
                      databaseDir={databaseDir}
                      viewMode="list"
                      expanded={expandedSeries.has(row.series.id)}
                      onToggle={() => toggleSeries(row.series.id)}
                      blockStatusByArticleId={blockStatusByArticleId}
                      tempExpandedIds={tempExpandedIds}
                      onToggleTempExpand={toggleTempExpand}
                    />
                  </div>
                );
              })}
            </div>
          )}

          {/* ==================== 区块四：分页控制栏 ==================== */}
          <nav
            aria-label="文章库分页"
            className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--tpr-border-soft)] pt-3"
          >
            <div className="flex flex-wrap items-center gap-3 text-[13px] text-[var(--tpr-muted)]">
              <span className="tpr-font-mono-num">
                显示第 {startIndex + 1}–{Math.min(startIndex + visibleRows.length, totalRows)}{' '}
                项，共 {totalRows} 项
              </span>
              <div className="relative flex items-center">
                <label htmlFor="library-page-size" className="sr-only">
                  每页显示条数
                </label>
                <select
                  id="library-page-size"
                  value={pageSize}
                  onChange={(event) => {
                    setPageSize(parsePageSize(event.target.value));
                    setPage(1);
                  }}
                  aria-label="每页显示条数"
                  className="tpr-paper-select min-h-[32px] text-[12.5px]"
                >
                  <option value={12}>每页 12 项</option>
                  <option value={24}>每页 24 项</option>
                  <option value={999}>全部展开</option>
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
            </div>

            {totalPages > 1 ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="tpr-page-btn"
                >
                  上一页
                </button>
                <span className="tpr-font-mono-num px-2 text-[12.5px] text-[var(--tpr-muted)]">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="tpr-page-btn"
                >
                  下一页
                </button>
              </div>
            ) : null}
          </nav>
        </section>
      ) : null}
    </div>
  );
}
