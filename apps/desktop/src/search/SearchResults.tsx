import type {
  DBSnapshot,
  SearchItem,
  SearchPersonRef,
  SearchResultRow,
  WorkBlockStatus,
} from '@tpr/core';
import { groupSearchItems, hasR18PlotTag, resolveTags } from '@tpr/core';
import { HighlightedText } from '@tpr/ui';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { WordCount } from '../components/WordCount.js';
import {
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
import { WorkStatusBadge } from '../components/work/WorkStatusBadge.js';
import { useServices } from '../context.js';
import { useFavorites } from '../favorites/FavoritesProvider.js';
import { personSearchState } from './personIntent.js';

export type SearchViewMode = 'list' | 'grid';

/** 结果行/系列组头共用的人物 chip，避免系列折叠后看不到命中原因。 */
function PersonChips({
  people,
  onSelect,
}: {
  people: readonly SearchPersonRef[] | undefined;
  onSelect?: ((person: SearchPersonRef) => void) | undefined;
}) {
  if (!people || people.length === 0) return null;
  return (
    <>
      {people.map((person) => (
        <Link
          key={`${person.role}:${person.id}`}
          to={`/search?q=${encodeURIComponent(person.name)}`}
          state={personSearchState(person, person.role)}
          onClick={(event) => {
            event.stopPropagation();
            onSelect?.(person);
          }}
          title={`${person.role === 'author' ? '作者' : '译者'}：${person.name}`}
          className="tpr-creator-pill"
        >
          <span>{person.role === 'author' ? '作者' : '译者'}</span>
          <span>·</span>
          <span>{person.name}</span>
        </Link>
      ))}
    </>
  );
}

function ResultCard({
  item,
  snapshot,
  databaseDir,
  viewMode,
  index,
  nested = false,
  onPersonSelect,
}: {
  item: SearchItem;
  snapshot: DBSnapshot | null;
  databaseDir: string | undefined;
  viewMode: SearchViewMode;
  index?: number | undefined;
  nested?: boolean;
  onPersonSelect?: ((person: SearchPersonRef) => void) | undefined;
}) {
  const services = useServices();
  const navigate = useNavigate();
  const favorites = useFavorites();

  const to =
    item.kind === 'article'
      ? `/article/${item.id}`
      : item.kind === 'series'
        ? `/series/${item.id}`
        : null;
  const article = item.kind === 'article' ? snapshot?.maps.articles.get(item.id) : undefined;
  const series = item.kind === 'series' ? snapshot?.maps.series.get(item.id) : undefined;
  const parentSeries = article?.seriesId ? snapshot?.maps.series.get(article.seriesId) : undefined;
  const tags =
    snapshot && article
      ? resolveTags(snapshot, [...article.characterTagIds, ...article.plotTagIds])
      : snapshot && series
        ? resolveTags(snapshot, [...series.characterTagIds, ...series.plotTagIds])
        : [];
  const r18 =
    snapshot && article
      ? hasR18PlotTag(snapshot, article.plotTagIds)
      : snapshot && series
        ? hasR18PlotTag(snapshot, series.plotTagIds)
        : false;
  const coverImageId = article?.coverImageId ?? series?.coverImageId;
  const coverUrl = snapshot
    ? resolveCoverUrl(services.platform, databaseDir, snapshot, coverImageId)
    : null;
  const creators =
    snapshot && article
      ? formatCreators(snapshot, article.authorIds, article.translatorIds)
      : snapshot && series
        ? formatCreators(snapshot, series.authorIds)
        : '';
  const authorShort =
    snapshot && article
      ? firstAuthorName(snapshot, article.authorIds)
      : snapshot && series
        ? firstAuthorName(snapshot, series.authorIds)
        : '';

  const statusKind: 'oneshot' | 'ongoing' | 'completed' | null =
    item.kind === 'series'
      ? series?.status === 'completed'
        ? 'completed'
        : 'ongoing'
      : item.kind === 'article'
        ? article?.type === 'series-entry'
          ? parentSeries?.status === 'completed'
            ? 'completed'
            : 'ongoing'
          : 'oneshot'
        : null;

  const isFav =
    item.kind === 'article'
      ? favorites.isFavorite('article', item.id)
      : item.kind === 'series'
        ? favorites.isFavorite('series', item.id)
        : false;

  if (nested) {
    return (
      <li
        tabIndex={to ? 0 : undefined}
        onClick={(event) => {
          if (!to || !shouldTriggerCardClick(event)) return;
          navigate(to);
        }}
        onKeyDown={(event) => {
          if (to) handleCardKeyDown(event, () => navigate(to));
        }}
        className={`flex flex-col gap-2 border-t border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-5 py-3.5 transition-colors ${
          to ? 'cursor-pointer hover:bg-[var(--tpr-surface-hover)]' : ''
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          {index !== undefined ? <span className="tpr-badge-hit-reason">第 {index} 话</span> : null}
          <PersonChips people={item.matchedPeople} onSelect={onPersonSelect} />
          {r18 ? <span className="tpr-badge-r18">R18</span> : null}
          {to ? (
            <Link
              to={to}
              onClick={(event) => event.stopPropagation()}
              className="tpr-font-display tpr-truncate text-[15px] font-bold text-[var(--tpr-fg)] hover:text-[var(--tpr-accent-text)]"
            >
              {item.title}
            </Link>
          ) : (
            <span className="tpr-font-display tpr-truncate text-[15px] font-bold text-[var(--tpr-fg)]">
              {item.title}
            </span>
          )}
          {article ? (
            <WordCount
              ids={[article.id]}
              className="tpr-font-mono-num ml-auto shrink-0 text-[12px] text-[var(--tpr-muted)]"
            />
          ) : null}
        </div>

        {item.snippets.length > 0 ? (
          <div className="tpr-snippet-box flex flex-col gap-1">
            {item.snippets.map((parts, snippetIndex) => (
              <HighlightedText
                // biome-ignore lint/suspicious/noArrayIndexKey: 片段无语义 id
                key={snippetIndex}
                parts={parts}
              />
            ))}
          </div>
        ) : item.subtitle ? (
          <p className="m-0 text-[13px] text-[var(--tpr-muted)]">{item.subtitle}</p>
        ) : null}
      </li>
    );
  }

  return (
    <article
      tabIndex={to ? 0 : undefined}
      aria-label={to ? `打开《${item.title}》` : item.title}
      onClick={(event) => {
        if (!to || !shouldTriggerCardClick(event)) return;
        navigate(to);
      }}
      onKeyDown={(event) => {
        if (to) handleCardKeyDown(event, () => navigate(to));
      }}
      className={`tpr-result-card p-5 ${to ? 'is-clickable' : ''}`}
    >
      <div className="flex items-start gap-4">
        {item.kind === 'article' || item.kind === 'series' ? (
          <BookCover
            title={item.title}
            author={authorShort}
            isSeries={item.kind === 'series' || article?.type === 'series-entry'}
            r18={r18}
            coverUrl={coverUrl}
            size={viewMode === 'grid' ? 'sm' : 'md'}
          />
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {statusKind ? (
                <WorkStatusBadge
                  kind={statusKind}
                  chapters={series?.articleIds.length ?? parentSeries?.articleIds.length}
                  r18={r18}
                  compact={viewMode === 'grid'}
                />
              ) : (
                <span className="tpr-badge-oneshot">标签</span>
              )}
              <PersonChips people={item.matchedPeople} onSelect={onPersonSelect} />
              {item.badges.map((badge) => (
                <span key={badge} className="tpr-badge-hit-reason">
                  {badge}
                </span>
              ))}
              {item.kind === 'article' || item.kind === 'series' ? (
                <WordCount
                  ids={article ? [article.id] : (series?.articleIds ?? [])}
                  className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]"
                />
              ) : null}
            </div>

            {item.kind === 'article' || item.kind === 'series' ? (
              <FavButton
                active={isFav}
                onToggle={() =>
                  void favorites.toggle(item.kind === 'series' ? 'series' : 'article', item.id)
                }
              />
            ) : null}
          </div>

          <h3 className="tpr-result-card-title tpr-font-display tpr-clamp-2 m-0 text-[18px] font-bold leading-snug text-[var(--tpr-fg)] transition-colors">
            {to ? (
              <Link to={to} onClick={(event) => event.stopPropagation()}>
                {item.title}
              </Link>
            ) : (
              <span>{item.title}</span>
            )}
          </h3>

          {creators ? <p className="m-0 text-[13px] text-[var(--tpr-muted)]">{creators}</p> : null}

          {item.snippets.length > 0 ? (
            <div className="tpr-snippet-box flex flex-col gap-1">
              {item.snippets.map((parts, snippetIndex) => (
                <HighlightedText
                  // biome-ignore lint/suspicious/noArrayIndexKey: 片段无语义 id
                  key={snippetIndex}
                  parts={parts}
                />
              ))}
            </div>
          ) : item.subtitle ? (
            <p className="tpr-clamp-2 m-0 text-[13.5px] text-[var(--tpr-fg-2)]">{item.subtitle}</p>
          ) : null}

          {tags.length > 0 ? (
            <DualTagList tags={tags} maxVisible={viewMode === 'grid' ? 4 : 6} className="mt-0.5" />
          ) : null}
        </div>
      </div>
    </article>
  );
}

function SeriesGroupCard({
  series,
  items,
  seriesItem,
  snapshot,
  databaseDir,
  viewMode,
  expanded,
  onToggle,
  onPersonSelect,
}: {
  series: NonNullable<SearchItem['series']>;
  items: readonly SearchItem[];
  seriesItem: SearchItem | undefined;
  snapshot: DBSnapshot | null;
  databaseDir: string | undefined;
  viewMode: SearchViewMode;
  expanded: boolean;
  onToggle(): void;
  onPersonSelect?: ((person: SearchPersonRef) => void) | undefined;
}) {
  const services = useServices();
  const favorites = useFavorites();
  const panelId = `search-series-${series.id}`;
  const entity = snapshot?.maps.series.get(series.id);
  const tags =
    snapshot && entity
      ? resolveTags(snapshot, [...entity.characterTagIds, ...entity.plotTagIds])
      : [];
  const r18 = snapshot && entity ? hasR18PlotTag(snapshot, entity.plotTagIds) : false;
  const coverUrl =
    snapshot && entity
      ? resolveCoverUrl(services.platform, databaseDir, snapshot, entity.coverImageId)
      : null;
  const creators = snapshot && entity ? formatCreators(snapshot, entity.authorIds) : '';
  const authorShort = snapshot && entity ? firstAuthorName(snapshot, entity.authorIds) : '';
  const isFav = favorites.isFavorite('series', series.id);
  const matchedPeople =
    seriesItem?.matchedPeople && seriesItem.matchedPeople.length > 0
      ? seriesItem.matchedPeople
      : items.find((item) => item.matchedPeople?.length)?.matchedPeople;

  return (
    <section className={`tpr-result-card ${viewMode === 'grid' ? 'col-span-full' : ''}`}>
      <div className="flex items-start gap-4 p-5">
        <BookCover
          title={series.title}
          author={authorShort}
          isSeries
          r18={r18}
          coverUrl={coverUrl}
          size="md"
        />

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <WorkStatusBadge
                kind={series.status === 'completed' ? 'completed' : 'ongoing'}
                chapters={series.total}
                r18={r18}
              />
              <span className="tpr-badge-hit-reason">命中 {items.length} 篇</span>
              <PersonChips people={matchedPeople} onSelect={onPersonSelect} />
              <WordCount
                ids={entity?.articleIds ?? []}
                className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]"
              />
            </div>

            <div className="flex items-center gap-2">
              <FavButton
                active={isFav}
                onToggle={() => void favorites.toggle('series', series.id)}
              />
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={panelId}
                onClick={onToggle}
                className="tpr-btn-ghost min-h-[32px] px-3 text-[12.5px]"
              >
                <span>{expanded ? '收起命中' : `展开 ${items.length} 篇`}</span>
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
            <Link to={`/series/${series.id}`} className="hover:text-[var(--tpr-accent-text)]">
              {series.title}
            </Link>
          </h3>

          {creators ? <p className="m-0 text-[13px] text-[var(--tpr-muted)]">{creators}</p> : null}

          {seriesItem && seriesItem.snippets.length > 0 ? (
            <div className="tpr-snippet-box flex flex-col gap-1">
              {seriesItem.snippets.map((parts, snippetIndex) => (
                <HighlightedText
                  // biome-ignore lint/suspicious/noArrayIndexKey: 片段无语义 id
                  key={snippetIndex}
                  parts={parts}
                />
              ))}
            </div>
          ) : seriesItem?.subtitle ? (
            <p className="tpr-clamp-2 m-0 text-[13.5px] text-[var(--tpr-fg-2)]">
              {seriesItem.subtitle}
            </p>
          ) : null}

          <DualTagList tags={tags} maxVisible={6} className="mt-0.5" />
        </div>
      </div>

      {expanded ? (
        <ul id={panelId} className="m-0 list-none p-0">
          {items.map((item) => (
            <ResultCard
              key={`${item.kind}:${item.id}`}
              item={item}
              snapshot={snapshot}
              databaseDir={databaseDir}
              viewMode={viewMode}
              index={item.series?.index}
              nested
              onPersonSelect={onPersonSelect}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

const RESULTS_PAGE_SIZE = 50;

function SearchResultList({
  rows,
  snapshot,
  databaseDir,
  viewMode,
  onPersonSelect,
  blockStatusByKey,
}: {
  rows: readonly SearchResultRow[];
  snapshot: DBSnapshot | null;
  databaseDir: string | undefined;
  viewMode: SearchViewMode;
  onPersonSelect?: ((person: SearchPersonRef) => void) | undefined;
  blockStatusByKey?: ReadonlyMap<string, WorkBlockStatus> | undefined;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [tempExpandedKeys, setTempExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [visibleCount, setVisibleCount] = useState(RESULTS_PAGE_SIZE);

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleTempExpand = (key: string) => {
    setTempExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const visibleRows = rows.slice(0, visibleCount);
  const remaining = rows.length - visibleRows.length;

  return (
    <div className="flex flex-col gap-4">
      <div className={viewMode === 'grid' ? 'tpr-results-grid' : 'tpr-results-list'}>
        {visibleRows.map((row) => {
          if (row.kind === 'item') {
            const key = `${row.item.kind}:${row.item.id}`;
            const bs = blockStatusByKey?.get(key);
            if (bs?.blocked && !tempExpandedKeys.has(key)) {
              return viewMode === 'list' ? (
                <BlockedWorkCompactRow
                  key={key}
                  title={row.item.title}
                  blockStatus={bs}
                  onExpandTemp={() => toggleTempExpand(key)}
                />
              ) : (
                <BlockedWorkCard
                  key={key}
                  title={row.item.title}
                  blockStatus={bs}
                  onExpandTemp={() => toggleTempExpand(key)}
                />
              );
            }
            return (
              <div key={key} className="flex flex-col">
                {bs?.blocked ? (
                  <TempExpandedBanner blockStatus={bs} onCollapse={() => toggleTempExpand(key)} />
                ) : null}
                <ResultCard
                  item={row.item}
                  snapshot={snapshot}
                  databaseDir={databaseDir}
                  viewMode={viewMode}
                  onPersonSelect={onPersonSelect}
                />
              </div>
            );
          }

          const seriesKey = `series:${row.series.id}`;
          const seriesBs = blockStatusByKey?.get(seriesKey);
          if (seriesBs?.blocked && !tempExpandedKeys.has(seriesKey)) {
            return viewMode === 'list' ? (
              <BlockedWorkCompactRow
                key={seriesKey}
                title={`系列：${row.series.title}`}
                blockStatus={seriesBs}
                onExpandTemp={() => toggleTempExpand(seriesKey)}
              />
            ) : (
              <BlockedWorkCard
                key={seriesKey}
                title={`系列：${row.series.title}`}
                blockStatus={seriesBs}
                onExpandTemp={() => toggleTempExpand(seriesKey)}
              />
            );
          }
          return (
            <div key={seriesKey} className="flex flex-col">
              {seriesBs?.blocked ? (
                <TempExpandedBanner
                  blockStatus={seriesBs}
                  onCollapse={() => toggleTempExpand(seriesKey)}
                />
              ) : null}
              <SeriesGroupCard
                series={row.series}
                items={row.items}
                seriesItem={row.seriesItem}
                snapshot={snapshot}
                databaseDir={databaseDir}
                viewMode={viewMode}
                expanded={expanded.has(row.series.id)}
                onToggle={() => toggle(row.series.id)}
                onPersonSelect={onPersonSelect}
              />
            </div>
          );
        })}
      </div>
      {remaining > 0 ? (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={() => setVisibleCount((count) => count + RESULTS_PAGE_SIZE)}
            className="tpr-btn-ghost min-h-[38px] px-5 text-[13px]"
          >
            加载更多结果（还有 {remaining} 项）
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 搜索结果列表（Goal 25 / search.html）：普通命中展示实色卡片；同一系列 >=2 篇时折叠成一组。
 */
export function SearchResults({
  items,
  snapshot,
  viewMode = 'list',
  onPersonSelect,
  blockStatusByKey,
}: {
  items: readonly SearchItem[];
  snapshot: DBSnapshot | null;
  viewMode?: SearchViewMode;
  onPersonSelect?: ((person: SearchPersonRef) => void) | undefined;
  blockStatusByKey?: ReadonlyMap<string, WorkBlockStatus> | undefined;
}) {
  const services = useServices();
  const databaseDir = services.library.current()?.dir;
  const rows = useMemo(() => groupSearchItems(items), [items]);
  const resultKey = useMemo(
    () =>
      rows
        .map((row) =>
          row.kind === 'item' ? `${row.item.kind}:${row.item.id}` : `series:${row.series.id}`,
        )
        .join('|'),
    [rows],
  );

  return (
    <SearchResultList
      key={resultKey}
      rows={rows}
      snapshot={snapshot}
      databaseDir={databaseDir}
      viewMode={viewMode}
      onPersonSelect={onPersonSelect}
      blockStatusByKey={blockStatusByKey}
    />
  );
}
