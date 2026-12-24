import {
  type DBSnapshot,
  type FeaturedCard,
  type FeaturedPage as FeaturedPageKind,
  filterFeaturedCards,
  getFeaturedCards,
} from '@tpr/core';
import type { Recommendation } from '@tpr/schema';
import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useBlocklist } from '../blocklist/BlocklistProvider.js';
import { DelayedSkeleton } from '../components/motion/PaperSkeletons.js';
import { RecommendationBody } from '../components/Recommendation.js';
import { WordCount } from '../components/WordCount.js';
import { BookCover } from '../components/work/BookCover.js';
import { DualTagList } from '../components/work/DualTagList.js';
import {
  firstAuthorName,
  handleCardKeyDown,
  shouldTriggerCardClick,
} from '../components/work/helpers.js';
import { WorkStatusBadge } from '../components/work/WorkStatusBadge.js';
import { useServices } from '../context.js';
import { useFavorites } from '../favorites/FavoritesProvider.js';
import { imageSource } from '../lib/images.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useReading } from '../reading/ReadingProvider.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

const TITLE: Record<FeaturedPageKind, string> = {
  short: '精选短文',
  series: '精选系列',
};

interface ChapterItem {
  id: string;
  index: number;
  title: string;
  status: 'read' | 'current' | 'unread';
}

interface CardMeta {
  authors: string[];
  translators: string[];
  seriesStatus: 'ongoing' | 'completed' | null;
  chapters: ChapterItem[];
  progressPct: number;
  isUnread: boolean;
  allRead: boolean;
  readCount: number;
  currentChapter: ChapterItem | null;
}

function resolveCardMeta(
  card: FeaturedCard,
  snapshot: DBSnapshot | null,
  reading: ReturnType<typeof useReading>,
): CardMeta {
  if (!snapshot || card.status !== 'ok') {
    return {
      authors: [],
      translators: [],
      seriesStatus: null,
      chapters: [],
      progressPct: 0,
      isUnread: true,
      allRead: false,
      readCount: 0,
      currentChapter: null,
    };
  }

  if (card.targetType === 'article') {
    const article = snapshot.maps.articles.get(card.targetId);
    const authors = (article?.authorIds ?? [])
      .map((id) => snapshot.maps.authors.get(id)?.canonicalName)
      .filter((name): name is string => Boolean(name));
    const translators = (article?.translatorIds ?? [])
      .map((id) => snapshot.maps.authors.get(id)?.canonicalName)
      .filter((name): name is string => Boolean(name));
    const rec = reading.article(card.targetId);
    const progressPct = rec ? Math.round(Math.max(0, Math.min(1, rec.progress)) * 100) : 0;
    return {
      authors,
      translators,
      seriesStatus: null,
      chapters: [],
      progressPct,
      isUnread: !rec || progressPct === 0,
      allRead: progressPct >= 100,
      readCount: progressPct >= 100 ? 1 : 0,
      currentChapter: null,
    };
  }

  const series = snapshot.maps.series.get(card.targetId);
  const authors = (series?.authorIds ?? [])
    .map((id) => snapshot.maps.authors.get(id)?.canonicalName)
    .filter((name): name is string => Boolean(name));
  const translators = (series?.translatorIds ?? [])
    .map((id) => snapshot.maps.authors.get(id)?.canonicalName)
    .filter((name): name is string => Boolean(name));

  const seriesRec = reading.series(card.targetId);
  const articleIds = series?.articleIds ?? [];
  const chapters: ChapterItem[] = articleIds.map((id, idx) => {
    const art = snapshot.maps.articles.get(id);
    const artRec = reading.article(id);
    const pct = artRec ? Math.round(Math.max(0, Math.min(1, artRec.progress)) * 100) : 0;
    let chStatus: 'read' | 'current' | 'unread' = 'unread';
    if (pct >= 100) chStatus = 'read';
    else if (seriesRec?.articleId === id || (artRec && pct > 0)) chStatus = 'current';
    return {
      id,
      index: idx + 1,
      title: art?.title ?? id,
      status: chStatus,
    };
  });

  const totalCh = chapters.length;
  const readCount = chapters.filter((c) => c.status === 'read').length;
  const currentChapter = chapters.find((c) => c.status === 'current') ?? null;
  const allRead = totalCh > 0 && readCount === totalCh;
  const progressPct =
    totalCh === 0
      ? 0
      : allRead
        ? 100
        : Math.round(((readCount + (currentChapter ? 0.5 : 0)) / totalCh) * 100);
  const isUnread = readCount === 0 && !currentChapter;

  return {
    authors,
    translators,
    seriesStatus: series?.status === 'completed' ? 'completed' : 'ongoing',
    chapters,
    progressPct,
    isUnread,
    allRead,
    readCount,
    currentChapter,
  };
}

function RecommendationShowcase({
  recommendations,
  onLink,
}: {
  recommendations: Recommendation[];
  onLink: (url: string) => void;
}) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [expandedAll, setExpandedAll] = useState(false);

  if (recommendations.length === 0) {
    return (
      <div className="tpr-rec-stage flex flex-col">
        <div className="mb-2.5 flex items-center gap-2 border-b border-[var(--tpr-border)] pb-2.5">
          <svg
            className="h-[14px] w-[14px] shrink-0 text-[var(--tpr-accent-text)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3l2.2 5.4L20 9.2l-4.4 3.8 1.3 5.7L12 15.8 7.1 18.7l1.3-5.7L4 9.2l5.8-.8L12 3z" />
          </svg>
          <span className="text-[12px] font-semibold tracking-wide text-[var(--tpr-accent-text)]">
            荐书评语
          </span>
        </div>
        <p className="m-0 text-[13px] text-[var(--tpr-muted)]">（暂无推荐语）</p>
      </div>
    );
  }

  const isMulti = recommendations.length > 1;
  const safeIndex = Math.max(0, Math.min(recommendations.length - 1, currentIndex));
  const activeRec = recommendations[safeIndex];
  const formatAuthor = (rec: Recommendation) =>
    rec.author?.trim() ? rec.author.trim() : '编者推荐';

  return (
    <div className="tpr-rec-stage flex flex-col">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border)] pb-2.5">
        <div className="flex items-center gap-2">
          <svg
            className="h-[14px] w-[14px] shrink-0 text-[var(--tpr-accent-text)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3l2.2 5.4L20 9.2l-4.4 3.8 1.3 5.7L12 15.8 7.1 18.7l1.3-5.7L4 9.2l5.8-.8L12 3z" />
          </svg>
          <span className="text-[12px] font-semibold tracking-wide text-[var(--tpr-accent-text)]">
            荐书评语
          </span>
          <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
            ({recommendations.length})
          </span>
        </div>

        {isMulti ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {!expandedAll ? (
              <>
                <button
                  type="button"
                  className="tpr-rec-nav-pill"
                  aria-label="上一条推荐语"
                  title="上一条推荐语"
                  onClick={() =>
                    setCurrentIndex(
                      (safeIndex - 1 + recommendations.length) % recommendations.length,
                    )
                  }
                >
                  <svg
                    className="h-3 w-3 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="15 18 9 12 15 6" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="tpr-rec-nav-pill"
                  aria-label="下一条推荐语"
                  title="下一条推荐语"
                  onClick={() => setCurrentIndex((safeIndex + 1) % recommendations.length)}
                >
                  <svg
                    className="h-3 w-3 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              </>
            ) : null}
            <button
              type="button"
              className={`tpr-rec-nav-pill ${expandedAll ? 'is-active' : ''}`}
              aria-expanded={expandedAll}
              onClick={() => setExpandedAll((prev) => !prev)}
            >
              <span>
                {expandedAll ? '收起为单条' : `还有 ${recommendations.length - 1} 条 · 展开全部`}
              </span>
            </button>
          </div>
        ) : (
          <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">单条荐语</span>
        )}
      </div>

      {expandedAll && isMulti ? (
        <div>
          {recommendations.map((rec, idx) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: 推荐语没有 id，同文本允许重复
              key={idx}
              className="tpr-rec-item"
            >
              <div className="flex items-start gap-2.5">
                <span className="tpr-rec-quote-glyph" aria-hidden="true">
                  “
                </span>
                <div className="min-w-0 flex-1">
                  <div className="tpr-rec-text">
                    <RecommendationBody text={rec.text} onLink={onLink} />
                  </div>
                  <div className="mt-2.5 flex items-center justify-between gap-2 text-[12.5px] text-[var(--tpr-muted)]">
                    <span className="font-medium text-[var(--tpr-fg-2)]">
                      —— {formatAuthor(rec)}
                    </span>
                    <span className="tpr-font-mono-num text-[11.5px]">
                      {idx + 1} / {recommendations.length}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : activeRec ? (
        <div className="tpr-rec-item">
          <div className="flex items-start gap-2.5">
            <span className="tpr-rec-quote-glyph" aria-hidden="true">
              “
            </span>
            <div className="min-w-0 flex-1">
              <div className="tpr-rec-text">
                <RecommendationBody text={activeRec.text} onLink={onLink} />
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                <span className="font-medium text-[var(--tpr-fg-2)]">
                  —— {formatAuthor(activeRec)}
                </span>
                {isMulti ? (
                  <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                    第 {safeIndex + 1} / {recommendations.length} 条推荐语
                  </span>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {isMulti && !expandedAll ? (
        <fieldset
          className="m-0 mt-3 flex flex-wrap items-center gap-1.5 border-0 border-t border-[var(--tpr-border)] p-0 pt-2.5"
          aria-label="切换推荐人"
        >
          <span className="mr-1 text-[11.5px] text-[var(--tpr-muted)]">推荐人：</span>
          {recommendations.map((rec, idx) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: 推荐语没有 id，同文本允许重复
              key={idx}
              type="button"
              className={`tpr-rec-nav-pill ${idx === safeIndex ? 'is-active' : ''}`}
              aria-pressed={idx === safeIndex}
              onClick={() => setCurrentIndex(idx)}
            >
              {formatAuthor(rec)}
            </button>
          ))}
        </fieldset>
      ) : null}
    </div>
  );
}

function SecondarySummaryDisclosure({ summary, r18 }: { summary: string; r18: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [r18Revealed, setR18Revealed] = useState(false);

  if (!summary) return null;

  if (r18 && !r18Revealed) {
    return (
      <div className="pt-1">
        <button
          type="button"
          className="tpr-r18-summary-gate"
          aria-expanded="false"
          onClick={(e) => {
            e.stopPropagation();
            setR18Revealed(true);
            setExpanded(true);
          }}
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
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          <span>含 R18 分级内容 · 点击展开作品简介</span>
        </button>
      </div>
    );
  }

  return (
    <div className="pt-1">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-[12.5px] font-medium text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]"
          aria-expanded={expanded}
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((prev) => !prev);
          }}
        >
          <svg
            className="h-[13px] w-[13px] shrink-0 transition-transform"
            style={{ transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)' }}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
          <span>{expanded ? '收起作品简介' : '查看作品简介（次级摘要）'}</span>
        </button>
        {r18 ? (
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] text-[var(--tpr-r18-fg)] hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              setR18Revealed(false);
              setExpanded(false);
            }}
          >
            重新折叠 R18
          </button>
        ) : null}
      </div>
      {expanded ? (
        <p className="mt-2 mb-0 border-l border-[var(--tpr-border)] pl-4 text-[13.5px] leading-relaxed text-[var(--tpr-fg-2)]">
          {summary}
        </p>
      ) : null}
    </div>
  );
}

export function FeaturedPage({ page }: { page: FeaturedPageKind }) {
  const services = useServices();
  const navigate = useNavigate();
  const { snapshot, status } = useLibraryContext();
  const favorites = useFavorites();
  const reading = useReading();
  const blocklist = useBlocklist();
  const { settings } = useSettingsContext();
  const loaded = services.library.current();

  const shortCards = useMemo(
    () =>
      snapshot && loaded
        ? filterFeaturedCards(
            snapshot,
            getFeaturedCards(
              snapshot,
              { dir: loaded.dir, join: services.platform.paths.join },
              'short',
            ),
            { blockedTagIds: blocklist.ids },
          )
        : [],
    [snapshot, loaded, services.platform.paths.join, blocklist.ids],
  );
  const seriesCards = useMemo(
    () =>
      snapshot && loaded
        ? filterFeaturedCards(
            snapshot,
            getFeaturedCards(
              snapshot,
              { dir: loaded.dir, join: services.platform.paths.join },
              'series',
            ),
            { blockedTagIds: blocklist.ids },
          )
        : [],
    [snapshot, loaded, services.platform.paths.join, blocklist.ids],
  );

  const cards = page === 'short' ? shortCards : seriesCards;

  const imageUrl = (image: { id: string; file: string }) =>
    loaded ? imageSource(services.platform, loaded.dir, image) : '';

  const [actionError, setActionError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [r18Override, setR18Override] = useState<boolean | null>(null);
  const showR18 = r18Override ?? settings.showR18;
  const isR18Overridden = r18Override !== null && r18Override !== settings.showR18;
  const [selectedAuthor, setSelectedAuthor] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [expandedChapters, setExpandedChapters] = useState<Set<string>>(() => new Set());

  const openExternal = useCallback(
    (url: string) => {
      setActionError(null);
      void services.platform.opener.openExternal(url).catch((cause) => {
        setActionError(cause instanceof Error ? cause.message : String(cause));
      });
    },
    [services],
  );

  const enriched = useMemo(
    () =>
      cards.map((card) => ({
        card,
        meta: resolveCardMeta(card, snapshot, reading),
      })),
    [cards, snapshot, reading],
  );

  const quickTags = useMemo(() => {
    const charCounts = new Map<string, number>();
    const plotCounts = new Map<string, number>();
    for (const { card } of enriched) {
      if (card.status !== 'ok') continue;
      if (!showR18 && card.r18) continue;
      for (const tag of card.tags) {
        if (tag.category === 'character') {
          charCounts.set(tag.name, (charCounts.get(tag.name) ?? 0) + 1);
        } else {
          plotCounts.set(tag.name, (plotCounts.get(tag.name) ?? 0) + 1);
        }
      }
    }
    const topChars = [...charCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([name]) => ({ name, kind: 'character' as const }));
    const topPlots = [...plotCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name]) => ({ name, kind: 'plot' as const }));
    return [...topChars, ...topPlots];
  }, [enriched, showR18]);

  const filtered = useMemo(() => {
    const q = keyword.trim().replace(/^#/, '').toLowerCase();
    return enriched.filter(({ card, meta }) => {
      if (!showR18 && card.r18) return false;
      if (unreadOnly && !meta.isUnread) return false;
      if (selectedAuthor && !meta.authors.includes(selectedAuthor)) return false;
      if (selectedTag && !card.tags.some((t) => t.name === selectedTag)) return false;
      if (q) {
        const recText = card.recommendations.map((r) => `${r.author ?? ''} ${r.text}`).join(' ');
        const chText = meta.chapters.map((c) => c.title).join(' ');
        const haystack = [
          card.title,
          ...meta.authors,
          ...meta.translators,
          card.summary,
          ...card.tags.map((t) => t.name),
          recText,
          chText,
          card.r18 ? 'r18' : '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [enriched, keyword, unreadOnly, showR18, selectedAuthor, selectedTag]);

  const valid = filtered.filter((item) => item.card.status === 'ok');
  const broken = filtered.filter((item) => item.card.status === 'missing');

  const hasActiveFilters =
    keyword.trim().length > 0 ||
    unreadOnly ||
    isR18Overridden ||
    Boolean(selectedAuthor) ||
    Boolean(selectedTag);

  const resetFilters = () => {
    setKeyword('');
    setUnreadOnly(false);
    setR18Override(null);
    setSelectedAuthor('');
    setSelectedTag('');
  };

  const toggleChapterExpand = (id: string) => {
    setExpandedChapters((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="flex flex-col gap-6">
      {/* 一、策展页头与 Tab 切换 */}
      <section aria-labelledby="featuredHeading" className="flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0 max-w-[720px]">
            <p className="tpr-font-mono-num m-0 text-[11.5px] font-semibold tracking-[0.12em] uppercase text-[var(--tpr-meta)]">
              编者策展书单 · EDITORIAL PICKS
            </p>
            <h1
              id="featuredHeading"
              className="tpr-font-display mt-1.5 mb-0 text-[28px] font-bold leading-tight text-[var(--tpr-fg)]"
            >
              精选荐书
            </h1>
            <p className="mt-1.5 mb-0 text-[13.5px] text-[var(--tpr-muted)]">
              推荐语全部来自当前数据库的 <span className="tpr-inline-code-pill">featured.json</span>
              。
            </p>
          </div>
          <div className="tpr-font-mono-num flex shrink-0 items-center gap-2 text-[12.5px] text-[var(--tpr-muted)]">
            <span>本期收录</span>
            <span className="rounded border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-2 py-0.5 text-[var(--tpr-fg-2)]">
              短篇 {shortCards.length} · 系列 {seriesCards.length}
            </span>
          </div>
        </div>

        {/* Primary Tab Switcher: 精选短篇 / 精选系列 */}
        <div
          className="tpr-editorial-tabs tpr-editorial-tabs--full"
          role="tablist"
          aria-label="精选分类切换"
        >
          <Link
            to="/featured/short"
            role="tab"
            aria-selected={page === 'short'}
            className={`tpr-editorial-tab ${page === 'short' ? 'is-active' : ''}`}
          >
            <span>精选短篇</span>
            <span className="tpr-editorial-tab-count">{shortCards.length}</span>
          </Link>
          <Link
            to="/featured/series"
            role="tab"
            aria-selected={page === 'series'}
            className={`tpr-editorial-tab ${page === 'series' ? 'is-active' : ''}`}
          >
            <span>精选系列</span>
            <span className="tpr-editorial-tab-count">{seriesCards.length}</span>
          </Link>
        </div>

        {/* Lightweight Filter Bar */}
        {cards.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-[240px] flex-1 flex-wrap items-center gap-2.5">
              <div className="relative w-full max-w-[300px]">
                <label htmlFor="featuredQuickFilter" className="sr-only">
                  按关键词、作者或标签快速过滤当前精选
                </label>
                <svg
                  className="pointer-events-none absolute top-1/2 left-3 h-[14px] w-[14px] -translate-y-1/2 text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
                </svg>
                <input
                  id="featuredQuickFilter"
                  type="text"
                  autoComplete="off"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="快速过滤标题、作者、推荐语或标签…"
                  className="h-[34px] w-full rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface)] pr-7 pl-8 text-[13px] text-[var(--tpr-fg)] placeholder:text-[var(--tpr-muted)] focus:border-[var(--tpr-accent)] focus:outline-none"
                />
                {keyword ? (
                  <button
                    type="button"
                    aria-label="清空快速过滤"
                    onClick={() => setKeyword('')}
                    className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer border-0 bg-transparent p-0.5 text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]"
                  >
                    <svg
                      className="h-3 w-3"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                ) : null}
              </div>

              {quickTags.length > 0 ? (
                <div className="hidden flex-wrap items-center gap-1.5 md:flex">
                  {quickTags.map((t) => {
                    const active = selectedTag === t.name;
                    return (
                      <button
                        key={`${t.kind}:${t.name}`}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedTag(active ? '' : t.name)}
                        className={`tpr-tag-chip ${
                          t.kind === 'character' ? 'tpr-tag-chip--character' : 'tpr-tag-chip--plot'
                        } ${active ? '!border-[var(--tpr-accent)] !bg-[var(--tpr-accent-soft)] !font-semibold !text-[var(--tpr-accent-text)]' : ''}`}
                      >
                        {t.kind === 'plot' ? <span className="tpr-tag-hash">#</span> : null}
                        <span>{t.name}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              <button
                type="button"
                className={`tpr-filter-toggle ${showR18 ? 'is-active' : ''}`}
                aria-pressed={showR18}
                title={`全局设置：${settings.showR18 ? '默认显示 R18' : '默认隐藏 R18'}；点击可本次临时覆盖`}
                onClick={() => {
                  const next = !showR18;
                  setR18Override(next === settings.showR18 ? null : next);
                }}
              >
                <span className="tpr-filter-toggle-dot" aria-hidden="true" />
                <span>
                  {isR18Overridden
                    ? showR18
                      ? '含 R18（本次）'
                      : '隐藏 R18（本次）'
                    : showR18
                      ? '含 R18'
                      : '隐藏 R18（全局）'}
                </span>
              </button>

              <div className="tpr-seg-group" role="tablist" aria-label="阅读状态过滤">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!unreadOnly}
                  className={`tpr-seg-btn ${!unreadOnly ? 'is-active' : ''}`}
                  onClick={() => setUnreadOnly(false)}
                >
                  全部
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={unreadOnly}
                  className={`tpr-seg-btn ${unreadOnly ? 'is-active' : ''}`}
                  onClick={() => setUnreadOnly(true)}
                >
                  未读
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Active Filter Pills */}
        {hasActiveFilters ? (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {keyword.trim() ? (
                <span className="tpr-active-pill">
                  <span>关键词：{keyword.trim()}</span>
                  <button
                    type="button"
                    className="tpr-active-pill-remove"
                    aria-label="移除关键词筛选"
                    onClick={() => setKeyword('')}
                  >
                    ×
                  </button>
                </span>
              ) : null}
              {unreadOnly ? (
                <span className="tpr-active-pill">
                  <span>仅看未读</span>
                  <button
                    type="button"
                    className="tpr-active-pill-remove"
                    aria-label="移除仅看未读筛选"
                    onClick={() => setUnreadOnly(false)}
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
                    className="tpr-active-pill-remove"
                    aria-label="恢复全局 R18 设置"
                    onClick={() => setR18Override(null)}
                  >
                    ×
                  </button>
                </span>
              ) : null}
              {selectedAuthor ? (
                <span className="tpr-active-pill">
                  <span>作者：{selectedAuthor}</span>
                  <button
                    type="button"
                    className="tpr-active-pill-remove"
                    aria-label="移除作者筛选"
                    onClick={() => setSelectedAuthor('')}
                  >
                    ×
                  </button>
                </span>
              ) : null}
              {selectedTag ? (
                <span className="tpr-active-pill">
                  <span>标签：{selectedTag}</span>
                  <button
                    type="button"
                    className="tpr-active-pill-remove"
                    aria-label="移除标签筛选"
                    onClick={() => setSelectedTag('')}
                  >
                    ×
                  </button>
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={resetFilters}
              className="cursor-pointer whitespace-nowrap border-0 bg-transparent p-0 text-[12.5px] font-medium text-[var(--tpr-accent-text)] hover:underline"
            >
              清空筛选
            </button>
          </div>
        ) : null}
      </section>

      {/* External Link Error Banner */}
      {actionError ? (
        <div className="tpr-error-banner" role="alert" aria-live="assertive">
          <div className="flex min-w-0 items-start gap-2.5">
            <svg
              className="mt-0.5 h-[17px] w-[17px] shrink-0 text-[var(--tpr-danger)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold leading-snug">打开链接失败</div>
              <p className="mt-1 mb-0 break-words text-[13px] opacity-90">{actionError}</p>
            </div>
          </div>
          <button
            type="button"
            className="tpr-error-dismiss-btn"
            aria-label="关闭错误提示"
            onClick={() => setActionError(null)}
          >
            <svg
              className="h-[15px] w-[15px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      ) : null}

      {/* Loading */}
      {status === 'loading' ? (
        <DelayedSkeleton active variant="grid" count={4} showHeader={false} />
      ) : null}

      {/* Empty Database Featured */}
      {status === 'ready' && cards.length === 0 ? (
        <section className="tpr-paper-card flex flex-col items-center gap-3 p-10 text-center">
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
              <path d="M12 3l2.2 5.4L20 9.2l-4.4 3.8 1.3 5.7L12 15.8 7.1 18.7l1.3-5.7L4 9.2l5.8-.8L12 3z" />
            </svg>
          </div>
          <div>
            <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
              这个数据库还没有{TITLE[page]}
            </h2>
            <p className="mt-1 mb-0 text-[13.5px] text-[var(--tpr-muted)]">
              可以在编辑器「推荐语」页签里添加。
            </p>
          </div>
          <Link to="/editor" className="tpr-btn-primary mt-1 min-h-[36px] px-4 text-[13px]">
            打开编辑器
          </Link>
        </section>
      ) : null}

      {/* Filtered Empty State */}
      {status === 'ready' && cards.length > 0 && valid.length === 0 && broken.length === 0 ? (
        <section className="tpr-paper-card flex flex-col items-center gap-3 p-10 text-center">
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
              <path d="M12 3l2.2 5.4L20 9.2l-4.4 3.8 1.3 5.7L12 15.8 7.1 18.7l1.3-5.7L4 9.2l5.8-.8L12 3z" />
            </svg>
          </div>
          <div>
            <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
              当前筛选下暂无匹配的精选作品
            </h2>
            <p className="mt-1 mb-0 text-[13.5px] text-[var(--tpr-muted)]">
              试试放宽关键词、切换「全部」或清空已选的作者与标签条件。
            </p>
          </div>
          <button
            type="button"
            onClick={resetFilters}
            className="tpr-btn-secondary-accent mt-1 min-h-[36px] px-4 text-[13px]"
          >
            重置全部筛选
          </button>
        </section>
      ) : null}

      {/* 二、精选主内容区（有效条目） */}
      <div className="flex flex-col gap-5">
        {valid.map(({ card, meta }) => {
          const isSeries = card.targetType === 'series';
          const isFav = favorites.isFavorite(isSeries ? 'series' : 'article', card.targetId);
          const coverUrl = card.cover ? imageUrl(card.cover) : null;
          const coverAuthor = snapshot
            ? firstAuthorName(
                snapshot,
                isSeries
                  ? (snapshot.maps.series.get(card.targetId)?.authorIds ?? [])
                  : (snapshot.maps.articles.get(card.targetId)?.authorIds ?? []),
              )
            : '';

          const wordCountIds = isSeries
            ? (snapshot?.maps.series.get(card.targetId)?.articleIds ?? [])
            : [card.targetId];

          // Series CTA target
          let seriesTargetRoute = card.to ?? '#';
          let seriesCtaLabel = '查看系列';
          if (isSeries && meta.chapters.length > 0) {
            if (meta.currentChapter) {
              seriesTargetRoute = `/article/${meta.currentChapter.id}`;
              seriesCtaLabel = `从第 ${meta.currentChapter.index} 篇续读`;
            } else if (meta.allRead) {
              seriesTargetRoute = `/article/${meta.chapters[0]?.id ?? ''}`;
              seriesCtaLabel = '重温第 1 篇';
            } else if (meta.readCount > 0 && meta.readCount < meta.chapters.length) {
              const nextCh = meta.chapters[meta.readCount];
              seriesTargetRoute = nextCh ? `/article/${nextCh.id}` : (card.to ?? '#');
              seriesCtaLabel = `从第 ${meta.readCount + 1} 篇续读`;
            } else {
              seriesTargetRoute = `/article/${meta.chapters[0]?.id ?? ''}`;
              seriesCtaLabel = '从第 1 篇开始';
            }
          }

          const cardTarget = isSeries ? (card.to ?? seriesTargetRoute) : (card.to ?? '#');
          const shortCtaLabel =
            meta.progressPct >= 100 ? '重新阅读' : meta.progressPct > 0 ? '继续阅读' : '开始阅读';
          const shortProgressText =
            meta.progressPct >= 100
              ? '已读完'
              : meta.progressPct > 0
                ? `已读 ${meta.progressPct}%`
                : '未读';
          const shortProgressTone =
            meta.progressPct >= 100
              ? 'text-[var(--tpr-success)]'
              : meta.progressPct > 0
                ? 'text-[var(--tpr-accent-text)]'
                : 'text-[var(--tpr-muted)]';

          const seriesProgressLabel = meta.allRead
            ? `已读完全部 ${meta.chapters.length} 篇`
            : meta.currentChapter
              ? `上次读到第 ${meta.currentChapter.index} 篇 · 共 ${meta.chapters.length} 篇`
              : meta.readCount > 0
                ? `已读 ${meta.readCount} / ${meta.chapters.length} 篇`
                : `未读 · 共 ${meta.chapters.length} 篇`;
          const seriesProgressTone = meta.allRead
            ? 'text-[var(--tpr-success)]'
            : meta.readCount > 0 || meta.currentChapter
              ? 'text-[var(--tpr-accent-text)]'
              : 'text-[var(--tpr-muted)]';

          const isChExpanded = expandedChapters.has(card.targetId);
          const visibleChapters = isChExpanded ? meta.chapters : meta.chapters.slice(0, 3);
          const hiddenChaptersCount = meta.chapters.length - visibleChapters.length;

          return (
            <article
              key={card.key}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: DESIGN.md §4.2 整卡点击与键盘可达性规范
              tabIndex={0}
              aria-label={`${isSeries ? '精选系列' : '精选短篇'}：${card.title}`}
              className="tpr-featured-card is-clickable flex flex-col"
              onClick={(e) => {
                if (!shouldTriggerCardClick(e)) return;
                void navigate(cardTarget);
              }}
              onKeyDown={(e) => handleCardKeyDown(e, () => void navigate(cardTarget))}
            >
              {/* Upper Curated Section */}
              <div className="flex flex-col gap-5 p-5 sm:p-6">
                <div className="tpr-featured-body-grid">
                  {/* Left Column: Work Identity & Metadata */}
                  <div className="flex min-w-0 flex-col gap-3.5">
                    <div className="flex items-start gap-4">
                      <div className="shrink-0">
                        <BookCover
                          title={card.title}
                          author={coverAuthor}
                          isSeries={isSeries}
                          r18={card.r18}
                          coverUrl={coverUrl}
                          size="featured"
                        />
                      </div>

                      <div className="flex min-w-0 flex-1 flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <WorkStatusBadge
                            kind={isSeries ? (meta.seriesStatus ?? 'ongoing') : 'oneshot'}
                            r18={card.r18}
                            compact
                          />
                          {isSeries ? (
                            <span className="tpr-badge-count">共 {meta.chapters.length} 篇</span>
                          ) : null}
                          <WordCount
                            ids={wordCountIds}
                            className="tpr-font-mono-num whitespace-nowrap text-[12px] text-[var(--tpr-muted)]"
                          />
                          {!coverUrl ? (
                            <span className="text-[11.5px] text-[var(--tpr-muted)]">· 素笺</span>
                          ) : null}
                        </div>

                        <h2
                          className="tpr-featured-card-title tpr-font-display m-0 text-[20px] font-bold leading-snug text-[var(--tpr-fg)]"
                          style={{ overflowWrap: 'anywhere' }}
                        >
                          <Link
                            to={cardTarget}
                            className="text-inherit no-underline"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {card.title}
                          </Link>
                        </h2>

                        {meta.authors.length > 0 || meta.translators.length > 0 ? (
                          <div className="flex flex-wrap items-center text-[13px] leading-normal">
                            {meta.authors.length > 0 ? (
                              <>
                                <span className="text-[var(--tpr-muted)]">作者：</span>
                                {meta.authors.map((name, idx) => (
                                  <span key={name} className="inline-flex items-center">
                                    {idx > 0 ? (
                                      <span className="mx-1 text-[var(--tpr-muted)]">、</span>
                                    ) : null}
                                    <button
                                      type="button"
                                      className={`tpr-author-link ${selectedAuthor === name ? 'is-selected' : ''}`}
                                      title={`按作者筛选：${name}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedAuthor(selectedAuthor === name ? '' : name);
                                      }}
                                    >
                                      {name}
                                    </button>
                                  </span>
                                ))}
                              </>
                            ) : null}
                            {meta.translators.length > 0 ? (
                              <>
                                {meta.authors.length > 0 ? (
                                  <span
                                    className="mx-2 select-none text-[var(--tpr-border)]"
                                    aria-hidden="true"
                                  >
                                    ·
                                  </span>
                                ) : null}
                                <span className="text-[var(--tpr-muted)]">译者：</span>
                                <span className="text-[var(--tpr-fg-2)]">
                                  {meta.translators.join('、')}
                                </span>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <DualTagList tags={card.tags} maxVisible={5} />

                    <SecondarySummaryDisclosure summary={card.summary} r18={card.r18} />
                  </div>

                  {/* Right Column: Editorial Recommendation Highlight */}
                  <div className="min-w-0">
                    <RecommendationShowcase
                      recommendations={card.recommendations}
                      onLink={openExternal}
                    />
                  </div>
                </div>

                {/* Short Article Footer */}
                {!isSeries ? (
                  <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--tpr-border-soft)] pt-4">
                    <div className="flex min-w-[200px] max-w-[340px] flex-1 items-center gap-3">
                      <span
                        className={`tpr-font-mono-num whitespace-nowrap text-[12.5px] font-semibold ${shortProgressTone}`}
                      >
                        {shortProgressText}
                      </span>
                      <div
                        className="tpr-progress-track flex-1"
                        role="progressbar"
                        aria-label={`${card.title} 阅读进度`}
                        aria-valuenow={meta.progressPct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <div
                          className={`tpr-progress-fill ${meta.progressPct >= 100 ? 'is-done' : ''}`}
                          style={{ width: `${meta.progressPct}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        className={`tpr-btn-fav-pill ${isFav ? 'is-fav' : ''}`}
                        aria-pressed={isFav}
                        onClick={(e) => {
                          e.stopPropagation();
                          void favorites.toggle('article', card.targetId);
                        }}
                      >
                        <svg
                          className="h-[14px] w-[14px] shrink-0"
                          viewBox="0 0 24 24"
                          fill={isFav ? 'currentColor' : 'none'}
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                        </svg>
                        <span>{isFav ? '已收藏' : '收藏'}</span>
                      </button>

                      <Link
                        to={cardTarget}
                        onClick={(e) => e.stopPropagation()}
                        className="tpr-btn-primary min-h-[38px] px-4 text-[13.5px]"
                      >
                        <span>{shortCtaLabel}</span>
                        <svg
                          className="h-[14px] w-[14px] shrink-0"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <line x1="5" y1="12" x2="19" y2="12" />
                          <polyline points="12 5 19 12 12 19" />
                        </svg>
                      </Link>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Lower Series Chapter Directory Preview & Continue Reading Bar */}
              {isSeries ? (
                <div className="tpr-chapter-panel flex flex-col gap-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                      <span className="text-[12.5px] font-semibold text-[var(--tpr-fg)]">
                        章节目录预览
                      </span>
                      <span
                        className={`tpr-font-mono-num text-[12px] font-medium ${seriesProgressTone}`}
                      >
                        {seriesProgressLabel}
                      </span>
                      {!isChExpanded && meta.currentChapter && meta.currentChapter.index > 3 ? (
                        <span className="text-[12px] font-medium text-[var(--tpr-accent-text)]">
                          上次进度在第 {meta.currentChapter.index} 篇（可展开查看或直接续读）
                        </span>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-2.5">
                      <button
                        type="button"
                        className={`tpr-btn-fav-pill ${isFav ? 'is-fav' : ''}`}
                        aria-pressed={isFav}
                        onClick={(e) => {
                          e.stopPropagation();
                          void favorites.toggle('series', card.targetId);
                        }}
                      >
                        <svg
                          className="h-[14px] w-[14px] shrink-0"
                          viewBox="0 0 24 24"
                          fill={isFav ? 'currentColor' : 'none'}
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                        </svg>
                        <span>{isFav ? '已收藏系列' : '收藏整部系列'}</span>
                      </button>

                      <Link
                        to={seriesTargetRoute}
                        onClick={(e) => e.stopPropagation()}
                        className="tpr-btn-primary min-h-[38px] px-4 text-[13.5px]"
                      >
                        <span>{seriesCtaLabel}</span>
                        <svg
                          className="h-[14px] w-[14px] shrink-0"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <line x1="5" y1="12" x2="19" y2="12" />
                          <polyline points="12 5 19 12 12 19" />
                        </svg>
                      </Link>
                    </div>
                  </div>

                  {/* Slim Series Progress Track */}
                  <div
                    className="tpr-progress-track"
                    role="progressbar"
                    aria-label={`${card.title} 系列阅读进度`}
                    aria-valuenow={meta.progressPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div
                      className={`tpr-progress-fill ${meta.allRead ? 'is-done' : ''}`}
                      style={{ width: `${meta.progressPct}%` }}
                    />
                  </div>

                  {/* Chapter List */}
                  {visibleChapters.length > 0 ? (
                    <div className="flex flex-col">
                      {visibleChapters.map((ch) => {
                        const isCurrent = ch.status === 'current';
                        const isRead = ch.status === 'read';
                        return (
                          <Link
                            key={ch.id}
                            to={`/article/${ch.id}`}
                            onClick={(e) => e.stopPropagation()}
                            className={`tpr-chapter-row ${isCurrent ? 'is-current' : ''}`}
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <span
                                className={`tpr-font-mono-num w-6 shrink-0 text-[12px] font-semibold ${
                                  isCurrent
                                    ? 'text-[var(--tpr-accent-text)]'
                                    : 'text-[var(--tpr-muted)]'
                                }`}
                              >
                                {String(ch.index).padStart(2, '0')}
                              </span>
                              <span
                                className={`tpr-truncate text-[13.5px] ${
                                  isCurrent
                                    ? 'font-semibold text-[var(--tpr-fg)]'
                                    : 'text-[var(--tpr-fg-2)]'
                                }`}
                              >
                                {ch.title}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                              <WordCount
                                ids={[ch.id]}
                                className="tpr-font-mono-num hidden text-[12px] text-[var(--tpr-muted)] sm:inline"
                              />
                              {isCurrent ? (
                                <span className="whitespace-nowrap rounded bg-[var(--tpr-accent)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--tpr-accent-on)]">
                                  上次读到
                                </span>
                              ) : isRead ? (
                                <span className="whitespace-nowrap text-[11.5px] font-medium text-[var(--tpr-success)]">
                                  已读
                                </span>
                              ) : (
                                <span className="whitespace-nowrap text-[11.5px] text-[var(--tpr-muted)]">
                                  未读
                                </span>
                              )}
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  ) : null}

                  {meta.chapters.length > 3 ? (
                    <div className="flex items-center justify-between pt-1">
                      <button
                        type="button"
                        aria-expanded={isChExpanded}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleChapterExpand(card.targetId);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-[12.5px] font-medium text-[var(--tpr-accent-text)] hover:underline"
                      >
                        <span>
                          {isChExpanded
                            ? '收起章节目录'
                            : `展开全部 ${meta.chapters.length} 篇章节（还有 ${hiddenChaptersCount} 篇）`}
                        </span>
                        <svg
                          className="h-[13px] w-[13px] shrink-0 transition-transform"
                          style={{ transform: isChExpanded ? 'rotate(180deg)' : 'rotate(0deg)' }}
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
                      <span className="text-[11.5px] text-[var(--tpr-muted)]">
                        点击任意章节即可直接进入阅读
                      </span>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      {/* 三、失效条目（保留目标 id、原因与推荐语） */}
      {broken.length > 0 ? (
        <section className="flex flex-col gap-3.5" aria-label="已失效的精选条目">
          <h2 className="tpr-font-display m-0 text-[15px] font-semibold text-[var(--tpr-warn-fg)]">
            条目已失效（{broken.length}）
          </h2>
          {broken.map(({ card }) => (
            <article
              key={card.key}
              className="tpr-featured-card tpr-featured-card--stale flex flex-col gap-4 p-5 sm:p-6"
              aria-label={`已失效条目：${card.title}`}
            >
              <div className="tpr-featured-body-grid">
                <div className="flex min-w-0 flex-col gap-3">
                  <div className="flex items-start gap-4">
                    <div className="shrink-0">
                      <BookCover
                        title={card.title}
                        isSeries={card.targetType === 'series'}
                        r18={card.r18}
                        coverUrl={card.cover ? imageUrl(card.cover) : null}
                        size="featured"
                      />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="tpr-badge-stale-warn">当前库中未找到</span>
                        <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-stale-fg)]">
                          {card.targetId}
                        </span>
                      </div>
                      <h3 className="tpr-featured-card-title tpr-font-display m-0 text-[19px] font-bold leading-snug">
                        {card.title}
                      </h3>
                      {card.reason ? (
                        <p className="m-0 text-[13px] leading-relaxed text-[var(--tpr-stale-fg)]">
                          {card.reason}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </div>

                <div className="min-w-0">
                  <RecommendationShowcase
                    recommendations={card.recommendations}
                    onLink={openExternal}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--tpr-border-soft)] pt-3.5">
                {card.to ? (
                  <Link
                    to={card.to}
                    className="tpr-btn-secondary-accent min-h-[36px] px-3.5 text-[13px]"
                  >
                    仍然打开这篇文章
                  </Link>
                ) : (
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    className="tpr-btn-disabled-read"
                    title="该作品已从当前本地库移除，暂不可打开"
                  >
                    当前库中未找到
                  </button>
                )}
              </div>
            </article>
          ))}
        </section>
      ) : null}
    </div>
  );
}
