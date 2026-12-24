import type {
  DBSnapshot,
  SearchFilterPill,
  SearchItem,
  SearchPersonRef,
  SearchResultRow,
  TagRef,
  WorkBlockStatus,
} from '@tpr/core';
import {
  buildSnippets,
  filterPillKey,
  groupSearchItems,
  hasR18PlotTag,
  parseQuery,
  resolveTags,
} from '@tpr/core';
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
import { FavButton } from '../components/work/FavButton.js';
import {
  firstAuthorName,
  handleCardKeyDown,
  resolveCoverUrl,
  shouldTriggerCardClick,
} from '../components/work/helpers.js';
import { WorkStatusBadge } from '../components/work/WorkStatusBadge.js';
import { useServices } from '../context.js';
import { useFavorites } from '../favorites/FavoritesProvider.js';
import { useReading } from '../reading/ReadingProvider.js';

export type SearchViewMode = 'list' | 'grid';

const FIELD_REASON_LABEL: Record<string, string> = {
  title: '标题命中',
  body: '正文命中',
  summary: '简介命中',
  people: '作者/译者命中',
  tags: '标签命中',
};

function formatDateShort(iso: string | undefined): string {
  if (!iso) return '';
  const match = /^\d{4}-\d{2}-\d{2}/u.exec(iso);
  return match ? match[0] : iso.slice(0, 10);
}

/** 轻量高亮标题文本（复用 @tpr/core 的 buildSnippets 切分逻辑） */
function HighlightedTitle({ text, terms }: { text: string; terms: readonly string[] }) {
  if (terms.length === 0) return <>{text}</>;
  const snippets = buildSnippets(text, terms, { max: 1, radius: Math.max(80, text.length) });
  const parts = snippets[0];
  if (!parts || parts.length === 0) return <>{text}</>;
  return <HighlightedText parts={parts} />;
}

/** 卡片底部的可点击双类标签行（支持直接追加/切换顶部「同时包含」筛选与 +N 展开） */
function InteractiveTagRow({
  tags,
  activeFilters,
  maxVisible,
  onToggleFilter,
}: {
  tags: readonly TagRef[];
  activeFilters: readonly SearchFilterPill[];
  maxVisible: number;
  onToggleFilter(pill: SearchFilterPill): void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (tags.length === 0) return null;

  const chars = tags.filter((tag) => tag.category === 'character');
  const plots = tags.filter((tag) => tag.category !== 'character');
  const all = [...chars, ...plots];

  let visible: TagRef[];
  if (expanded || all.length <= maxVisible) {
    visible = all;
  } else {
    const charQuota = maxVisible <= 3 ? 1 : 2;
    const pickedChars = chars.slice(0, charQuota);
    const remainingSlots = maxVisible - pickedChars.length;
    const pickedPlots = plots.slice(0, remainingSlots);
    visible = [...pickedChars, ...pickedPlots];
    if (visible.length < maxVisible) {
      const extraChars = chars.slice(
        pickedChars.length,
        pickedChars.length + (maxVisible - visible.length),
      );
      visible = [...pickedChars, ...extraChars, ...pickedPlots];
    }
  }

  const hiddenCount = all.length - visible.length;
  const activeKeySet = new Set(activeFilters.map((f) => filterPillKey(f)));

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {visible.map((tag) => {
        const isChar = tag.category === 'character';
        const pill: SearchFilterPill = {
          type: isChar ? 'character' : 'plot',
          value: tag.name,
          id: tag.id,
        };
        const selected = activeKeySet.has(filterPillKey(pill));
        return (
          <button
            key={tag.id}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onToggleFilter(pill);
            }}
            className={`tpr-tag-chip ${
              isChar ? 'tpr-tag-chip--character' : 'tpr-tag-chip--plot'
            } ${selected ? 'is-selected' : ''}`}
            title={
              selected
                ? `点击移除${isChar ? '角色' : '剧情'}筛选`
                : `点击加入${isChar ? '角色' : '剧情'}交集筛选`
            }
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
              <span className="tpr-tag-hash">#</span>
            )}
            <span>{isChar ? `#${tag.name}` : tag.name}</span>
          </button>
        );
      })}
      {hiddenCount > 0 ? (
        <button
          type="button"
          className="tpr-tag-chip tpr-tag-chip--toggle"
          aria-expanded="false"
          title={`展开全部 ${all.length} 个标签`}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded(true);
          }}
        >
          +{hiddenCount}
        </button>
      ) : expanded && all.length > maxVisible ? (
        <button
          type="button"
          className="tpr-tag-chip tpr-tag-chip--toggle"
          aria-expanded="true"
          onClick={(event) => {
            event.stopPropagation();
            setExpanded(false);
          }}
        >
          收起
        </button>
      ) : null}
    </div>
  );
}

/** 可点击的作者 / 译者按钮行（hover 显现 +筛选 / ✓，点击直接追加/切换顶部筛选胶囊） */
function CreatorFilterRow({
  snapshot,
  authorIds,
  translatorIds,
  activeFilters,
  highlightTerms,
  onToggleFilter,
}: {
  snapshot: DBSnapshot | null;
  authorIds: readonly string[];
  translatorIds: readonly string[];
  activeFilters: readonly SearchFilterPill[];
  highlightTerms: readonly string[];
  onToggleFilter(pill: SearchFilterPill): void;
}) {
  if (!snapshot) return null;
  const authors = authorIds
    .map((id) => snapshot.maps.authors.get(id))
    .filter((a): a is NonNullable<typeof a> => Boolean(a));
  const translators = translatorIds
    .map((id) => snapshot.maps.authors.get(id))
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  if (authors.length === 0 && translators.length === 0) return null;
  const activeKeySet = new Set(activeFilters.map((f) => filterPillKey(f)));

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-[var(--tpr-muted)]">
      {authors.map((author, idx) => {
        const pill: SearchFilterPill = {
          type: 'author',
          value: author.canonicalName,
          id: author.id,
        };
        const active = activeKeySet.has(filterPillKey(pill));
        return (
          <span key={`author:${author.id}`} className="inline-flex items-center gap-1.5">
            {idx > 0 ? (
              <span className="select-none text-[var(--tpr-border)]" aria-hidden="true">
                、
              </span>
            ) : null}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onToggleFilter(pill);
              }}
              className={`tpr-creator-filter-btn ${active ? 'is-active' : ''}`}
              title={active ? '已在筛选中，点击移除' : '点击按此作者追加筛选'}
            >
              {idx === 0 ? <span className="text-[var(--tpr-muted)]">作者：</span> : null}
              <span>
                <HighlightedTitle text={author.canonicalName} terms={highlightTerms} />
              </span>
              <span className="tpr-creator-add-hint">{active ? '✓' : '+筛选'}</span>
            </button>
          </span>
        );
      })}

      {authors.length > 0 && translators.length > 0 ? (
        <span className="select-none text-[var(--tpr-border)]" aria-hidden="true">
          ·
        </span>
      ) : null}

      {translators.map((translator, idx) => {
        const pill: SearchFilterPill = {
          type: 'translator',
          value: translator.canonicalName,
          id: translator.id,
        };
        const active = activeKeySet.has(filterPillKey(pill));
        return (
          <span key={`translator:${translator.id}`} className="inline-flex items-center gap-1.5">
            {idx > 0 ? (
              <span className="select-none text-[var(--tpr-border)]" aria-hidden="true">
                、
              </span>
            ) : null}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onToggleFilter(pill);
              }}
              className={`tpr-creator-filter-btn ${active ? 'is-active' : ''}`}
              title={active ? '已在筛选中，点击移除' : '点击按此译者追加筛选'}
            >
              {idx === 0 ? <span className="text-[var(--tpr-muted)]">译者：</span> : null}
              <span>
                <HighlightedTitle text={translator.canonicalName} terms={highlightTerms} />
              </span>
              <span className="tpr-creator-add-hint">{active ? '✓' : '+筛选'}</span>
            </button>
          </span>
        );
      })}
    </div>
  );
}

/** 阅读进度条与文字 */
function CardProgress({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const done = clamped >= 100;
  const label = done ? '已读完' : clamped > 0 ? `已读 ${clamped}%` : '未读';
  return (
    <div className="flex min-w-[140px] shrink-0 items-center gap-2.5">
      <div className="tpr-progress-track flex-1" aria-hidden="true">
        <div
          className={`tpr-progress-fill ${done ? 'is-done' : ''}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
      <span
        className={`tpr-font-mono-num whitespace-nowrap text-[11.5px] ${
          done ? 'font-semibold text-[var(--tpr-success)]' : 'text-[var(--tpr-muted)]'
        }`}
      >
        {label}
      </span>
    </div>
  );
}

/** 命中原因提示标签 */
function computeHitReasons(item: SearchItem): string[] {
  const reasons: string[] = [];
  for (const field of item.matchedFields) {
    const label = FIELD_REASON_LABEL[field];
    if (label && !reasons.includes(label)) reasons.push(label);
  }
  if (reasons.length === 0 && item.badges.length > 0) {
    return item.badges.slice(0, 2);
  }
  return reasons.slice(0, 3);
}

function ResultCard({
  item,
  snapshot,
  databaseDir,
  viewMode,
  index,
  nested = false,
  activeFilters,
  highlightTerms,
  onToggleFilter,
}: {
  item: SearchItem;
  snapshot: DBSnapshot | null;
  databaseDir: string | undefined;
  viewMode: SearchViewMode;
  index?: number | undefined;
  nested?: boolean;
  activeFilters: readonly SearchFilterPill[];
  highlightTerms: readonly string[];
  onToggleFilter(pill: SearchFilterPill): void;
}) {
  const services = useServices();
  const navigate = useNavigate();
  const favorites = useFavorites();
  const reading = useReading();
  const [r18Expanded, setR18Expanded] = useState(false);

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

  // 接入 useReading() 计算阅读进度百分比
  let progressPercent = 0;
  if (item.kind === 'article') {
    const rec = reading.article(item.id);
    if (rec) {
      progressPercent = Math.round(rec.progress * 100);
    }
  } else if (item.kind === 'series' && series && series.articleIds.length > 0) {
    let sum = 0;
    for (const aid of series.articleIds) {
      const rec = reading.article(aid);
      if (rec) sum += rec.progress;
    }
    progressPercent = Math.round((sum / series.articleIds.length) * 100);
  }

  const hitReasons = computeHitReasons(item);
  const updatedDate = formatDateShort(article?.updatedAt ?? series?.updatedAt ?? item.updatedAt);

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
          {r18 ? <span className="tpr-badge-r18">R18</span> : null}
          {to ? (
            <Link
              to={to}
              onClick={(event) => event.stopPropagation()}
              className="tpr-font-display tpr-truncate text-[15px] font-bold text-[var(--tpr-fg)] hover:text-[var(--tpr-accent-text)]"
            >
              <HighlightedTitle text={item.title} terms={highlightTerms} />
            </Link>
          ) : (
            <span className="tpr-font-display tpr-truncate text-[15px] font-bold text-[var(--tpr-fg)]">
              <HighlightedTitle text={item.title} terms={highlightTerms} />
            </span>
          )}
          {article ? (
            <WordCount
              ids={[article.id]}
              className="tpr-font-mono-num ml-auto shrink-0 text-[12px] text-[var(--tpr-muted)]"
            />
          ) : null}
        </div>

        {r18 && !r18Expanded ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setR18Expanded(true);
            }}
            className="tpr-r18-summary-gate self-start"
          >
            <span>含 R18 分级内容 · 点击展开简介与命中摘录</span>
          </button>
        ) : item.snippets.length > 0 ? (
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
      className={`tpr-result-card gap-3.5 ${to ? 'is-clickable' : ''}`}
    >
      <div className="flex min-w-0 items-start gap-4">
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
          {/* Row 1: Badges + Word Count + Updated Date + Favorite Button */}
          <div className="flex flex-wrap items-center justify-between gap-2">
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
              {item.kind === 'article' || item.kind === 'series' ? (
                <WordCount
                  ids={article ? [article.id] : (series?.articleIds ?? [])}
                  className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]"
                />
              ) : null}
              {updatedDate && (item.kind === 'article' || item.kind === 'series') ? (
                <>
                  <span
                    className="select-none text-[12px] text-[var(--tpr-border)]"
                    aria-hidden="true"
                  >
                    ·
                  </span>
                  <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                    更新 {updatedDate}
                  </span>
                </>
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

          {/* Row 2: Serif Work Title with Keyword Highlight */}
          <h3 className="tpr-result-card-title tpr-font-display tpr-clamp-2 m-0 text-[18.5px] font-bold leading-[1.38] text-[var(--tpr-fg)] transition-colors">
            {to ? (
              <Link to={to} onClick={(event) => event.stopPropagation()}>
                <HighlightedTitle text={item.title} terms={highlightTerms} />
              </Link>
            ) : (
              <HighlightedTitle text={item.title} terms={highlightTerms} />
            )}
          </h3>

          {/* Row 3: Clickable Author / Translator Filter Buttons */}
          {article ? (
            <CreatorFilterRow
              snapshot={snapshot}
              authorIds={article.authorIds}
              translatorIds={article.translatorIds}
              activeFilters={activeFilters}
              highlightTerms={highlightTerms}
              onToggleFilter={onToggleFilter}
            />
          ) : series ? (
            <CreatorFilterRow
              snapshot={snapshot}
              authorIds={series.authorIds}
              translatorIds={series.translatorIds ?? []}
              activeFilters={activeFilters}
              highlightTerms={highlightTerms}
              onToggleFilter={onToggleFilter}
            />
          ) : null}

          {/* Row 4: Hit Reason + Highlighted Context Snippet / R18 Gate */}
          <div className="mt-0.5">
            {r18 && !r18Expanded ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setR18Expanded(true);
                }}
                className="tpr-r18-summary-gate"
              >
                <svg
                  className="h-[13px] w-[13px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
                <span>含 R18 分级内容 · 点击展开简介与命中摘录</span>
              </button>
            ) : (
              <div className="tpr-snippet-box flex flex-col gap-1.5">
                {hitReasons.length > 0 || r18 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {hitReasons.map((reason) => (
                      <span key={reason} className="tpr-badge-hit-reason">
                        {reason}
                      </span>
                    ))}
                    {r18 ? (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          setR18Expanded(false);
                        }}
                        className="ml-auto border-0 bg-transparent text-[11.5px] text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]"
                      >
                        收起 R18 摘录
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {item.snippets.length > 0 ? (
                  <div className="tpr-clamp-2 flex flex-col gap-1">
                    {item.snippets.map((parts, snippetIndex) => (
                      <HighlightedText
                        // biome-ignore lint/suspicious/noArrayIndexKey: 片段无语义 id
                        key={snippetIndex}
                        parts={parts}
                      />
                    ))}
                  </div>
                ) : item.subtitle ? (
                  <p className="tpr-clamp-2 m-0 text-[13.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                    {item.subtitle}
                  </p>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Footer: Dual Tag Chips + Reading Progress */}
      {item.kind === 'article' || item.kind === 'series' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--tpr-border-soft)] pt-3">
          <InteractiveTagRow
            tags={tags}
            activeFilters={activeFilters}
            maxVisible={viewMode === 'grid' ? 4 : 6}
            onToggleFilter={onToggleFilter}
          />
          <CardProgress percent={progressPercent} />
        </div>
      ) : null}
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
  activeFilters,
  highlightTerms,
  onToggle,
  onToggleFilter,
}: {
  series: NonNullable<SearchItem['series']>;
  items: readonly SearchItem[];
  seriesItem: SearchItem | undefined;
  snapshot: DBSnapshot | null;
  databaseDir: string | undefined;
  viewMode: SearchViewMode;
  expanded: boolean;
  activeFilters: readonly SearchFilterPill[];
  highlightTerms: readonly string[];
  onToggle(): void;
  onToggleFilter(pill: SearchFilterPill): void;
}) {
  const services = useServices();
  const favorites = useFavorites();
  const reading = useReading();
  const [r18Expanded, setR18Expanded] = useState(false);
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
  const authorShort = snapshot && entity ? firstAuthorName(snapshot, entity.authorIds) : '';
  const isFav = favorites.isFavorite('series', series.id);
  const updatedDate = formatDateShort(entity?.updatedAt ?? seriesItem?.updatedAt);

  let progressPercent = 0;
  if (entity && entity.articleIds.length > 0) {
    let sum = 0;
    for (const aid of entity.articleIds) {
      const rec = reading.article(aid);
      if (rec) sum += rec.progress;
    }
    progressPercent = Math.round((sum / entity.articleIds.length) * 100);
  }

  return (
    <section className={`tpr-result-card gap-3.5 ${viewMode === 'grid' ? 'col-span-full' : ''}`}>
      <div className="flex min-w-0 items-start gap-4">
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
              <WordCount
                ids={entity?.articleIds ?? []}
                className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]"
              />
              {updatedDate ? (
                <>
                  <span
                    className="select-none text-[12px] text-[var(--tpr-border)]"
                    aria-hidden="true"
                  >
                    ·
                  </span>
                  <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                    更新 {updatedDate}
                  </span>
                </>
              ) : null}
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
                className="tpr-btn-ghost min-h-[30px] px-3 text-[12px]"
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
              <HighlightedTitle text={series.title} terms={highlightTerms} />
            </Link>
          </h3>

          {entity ? (
            <CreatorFilterRow
              snapshot={snapshot}
              authorIds={entity.authorIds}
              translatorIds={entity.translatorIds ?? []}
              activeFilters={activeFilters}
              highlightTerms={highlightTerms}
              onToggleFilter={onToggleFilter}
            />
          ) : null}

          {r18 && !r18Expanded ? (
            <button
              type="button"
              onClick={() => setR18Expanded(true)}
              className="tpr-r18-summary-gate self-start"
            >
              <span>含 R18 分级内容 · 点击展开简介与命中摘录</span>
            </button>
          ) : seriesItem && seriesItem.snippets.length > 0 ? (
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
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--tpr-border-soft)] pt-3">
        <InteractiveTagRow
          tags={tags}
          activeFilters={activeFilters}
          maxVisible={6}
          onToggleFilter={onToggleFilter}
        />
        <CardProgress percent={progressPercent} />
      </div>

      {expanded ? (
        <ul
          id={panelId}
          className="m-0 list-none rounded-lg border border-[var(--tpr-border-soft)] p-0 overflow-hidden"
        >
          {items.map((item) => (
            <ResultCard
              key={`${item.kind}:${item.id}`}
              item={item}
              snapshot={snapshot}
              databaseDir={databaseDir}
              viewMode={viewMode}
              index={item.series?.index}
              nested
              activeFilters={activeFilters}
              highlightTerms={highlightTerms}
              onToggleFilter={onToggleFilter}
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
  activeFilters,
  highlightTerms,
  onToggleFilter,
  blockStatusByKey,
}: {
  rows: readonly SearchResultRow[];
  snapshot: DBSnapshot | null;
  databaseDir: string | undefined;
  viewMode: SearchViewMode;
  activeFilters: readonly SearchFilterPill[];
  highlightTerms: readonly string[];
  onToggleFilter(pill: SearchFilterPill): void;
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
                  activeFilters={activeFilters}
                  highlightTerms={highlightTerms}
                  onToggleFilter={onToggleFilter}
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
                activeFilters={activeFilters}
                highlightTerms={highlightTerms}
                onToggle={() => toggle(row.series.id)}
                onToggleFilter={onToggleFilter}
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
 * 搜索结果列表（Goal 25 / 新版 search.html）：
 * - 列表模式采用细纸线分隔的编辑风宽行，网格模式采用双列实色纸面卡片；
 * - 保留同系列结果折叠组（SeriesGroupCard）；
 * - 支持关键词高亮、R18 摘录折叠、作者/译者与标签一键筛选、阅读进度条。
 */
export function SearchResults({
  items,
  snapshot,
  viewMode = 'list',
  query = '',
  activeFilters = [],
  onToggleFilter,
  onPersonSelect,
  blockStatusByKey,
}: {
  items: readonly SearchItem[];
  snapshot: DBSnapshot | null;
  viewMode?: SearchViewMode;
  query?: string;
  activeFilters?: readonly SearchFilterPill[];
  onToggleFilter?: (pill: SearchFilterPill) => void;
  onPersonSelect?: ((person: SearchPersonRef) => void) | undefined;
  blockStatusByKey?: ReadonlyMap<string, WorkBlockStatus> | undefined;
}) {
  const services = useServices();
  const databaseDir = services.library.current()?.dir;
  const rows = useMemo(() => groupSearchItems(items), [items]);
  const highlightTerms = useMemo(() => {
    const parsed = parseQuery(query);
    return [...parsed.phrases, ...parsed.terms].filter((t) => t.length > 0);
  }, [query]);
  const resultKey = useMemo(
    () =>
      rows
        .map((row) =>
          row.kind === 'item' ? `${row.item.kind}:${row.item.id}` : `series:${row.series.id}`,
        )
        .join('|'),
    [rows],
  );

  const handleToggleFilter = (pill: SearchFilterPill) => {
    if (onToggleFilter) {
      onToggleFilter(pill);
      return;
    }
    if ((pill.type === 'author' || pill.type === 'translator') && pill.id && onPersonSelect) {
      onPersonSelect({ id: pill.id, name: pill.value, role: pill.type });
    }
  };

  return (
    <SearchResultList
      key={resultKey}
      rows={rows}
      snapshot={snapshot}
      databaseDir={databaseDir}
      viewMode={viewMode}
      activeFilters={activeFilters}
      highlightTerms={highlightTerms}
      onToggleFilter={handleToggleFilter}
      blockStatusByKey={blockStatusByKey}
    />
  );
}
