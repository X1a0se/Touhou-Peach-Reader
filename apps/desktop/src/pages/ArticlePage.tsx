import {
  countWords,
  DEFAULT_SETTINGS,
  formatWordCount,
  getArticleNeighbors,
  getArticleView,
  hasR18PlotTag,
  type ImageRef,
  type ReadingFontFamily,
} from '@tpr/core';
import { Markdown } from '@tpr/ui';
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { DelayedSkeleton } from '../components/motion/PaperSkeletons.js';
import { useReportRouteLoading } from '../components/motion/RouteLoadingContext.js';
import { BookCover } from '../components/work/BookCover.js';
import { DualTagList } from '../components/work/DualTagList.js';
import { firstAuthorName } from '../components/work/helpers.js';
import { WorkStatusBadge } from '../components/work/WorkStatusBadge.js';
import { useServices } from '../context.js';
import { useFavorites } from '../favorites/FavoritesProvider.js';
import { imageSource } from '../lib/images.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { chapterIntent } from '../motion/interaction.js';
import { useEntryMotion, useLocalEnter } from '../motion/useLocalEnter.js';
import { canGoBack } from '../navigation.js';
import { readingProgress, scrollTargetForProgress } from '../reading/progress.js';
import { useReading } from '../reading/ReadingProvider.js';
import { personSearchState } from '../search/personIntent.js';
import { resolveDark, useSettingsContext } from '../settings/SettingsProvider.js';

type ColumnWidth = '34em' | '40em' | '46em';
type IllusLayout = 'gallery' | 'stream';

const LINE_HEIGHT_CHOICES = [1.65, 1.75, 1.85, 2.0, 2.15] as const;
const PARA_SPACING_CHOICES = [0.85, 1.0, 1.25, 1.5, 1.75] as const;
const WIDTH_CHOICES: ReadonlyArray<{ value: ColumnWidth; label: string; desc: string }> = [
  { value: '34em', label: '窄版', desc: '窄版（34em）' },
  { value: '40em', label: '标准', desc: '标准（40em）' },
  { value: '46em', label: '宽版', desc: '宽版（46em）' },
];

const FONT_CHOICES: ReadonlyArray<{
  value: ReadingFontFamily;
  label: string;
  sub: string;
  previewFont: string;
}> = [
  { value: 'serif', label: '宋体', sub: '书卷衬线', previewFont: 'var(--tpr-font-display)' },
  { value: 'sans', label: '黑体', sub: '清朗现代', previewFont: 'var(--tpr-font-ui)' },
  { value: 'kai', label: '楷体', sub: '手札温润', previewFont: 'var(--tpr-font-kai)' },
];

function containerContentRange(
  container: HTMLElement,
  element: HTMLElement,
): { top: number; height: number } {
  const cRect = container.getBoundingClientRect();
  const eRect = element.getBoundingClientRect();
  return {
    top: eRect.top - cRect.top + container.scrollTop,
    height: element.offsetHeight,
  };
}

export function ArticlePage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const services = useServices();
  const { snapshot, status } = useLibraryContext();
  const { settings, save } = useSettingsContext();
  const favorites = useFavorites();
  const {
    ready: readingReady,
    visit: visitReading,
    recordProgress,
    flush: flushReading,
    article: readingArticle,
  } = useReading();

  const [body, setBody] = useState<string | null>(null);
  const [bodyFor, setBodyFor] = useState<string | null>(null);
  const [bodyError, setBodyError] = useState<string | null>(null);
  const [errorFor, setErrorFor] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Reader UI states (matching reader.html)
  const [livePct, setLivePct] = useState(0);
  const [topbarHidden, setTopbarHidden] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [tocFilter, setTocFilter] = useState('');
  const [tocReverse, setTocReverse] = useState(false);
  const [typoOpen, setTypoOpen] = useState(false);
  const [columnWidth, setColumnWidth] = useState<ColumnWidth>('40em');
  const [textIndent, setTextIndent] = useState(true);
  const [illusLayout, setIllusLayout] = useState<IllusLayout>('gallery');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [lightboxZoomed, setLightboxZoomed] = useState(false);

  const restoredFor = useRef<string | null>(null);
  const scrollRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const illusSectionRef = useRef<HTMLElement | null>(null);
  const lightboxRef = useRef<HTMLDialogElement | null>(null);
  const lastProgressRef = useRef(0);
  const lastScrollRef = useRef(0);
  const prevScrollTopRef = useRef(0);

  const wordCount = useMemo(
    () => (body === null || bodyFor !== id ? null : countWords(body)),
    [body, bodyFor, id],
  );

  const loaded = services.library.current();
  const view =
    snapshot && loaded
      ? getArticleView(snapshot, id, { dir: loaded.dir, join: services.platform.paths.join })
      : null;
  const hasView = view !== null;
  const seriesId = view?.series?.id ?? null;
  const seriesIndex = view?.series?.index ?? null;
  const saved = readingArticle(id);
  const entryMotion = useEntryMotion('article', id, view !== null);
  const headerRef = useLocalEnter<HTMLDivElement>(entryMotion);
  const currentBody = bodyFor === id ? body : null;
  const currentError = errorFor === id ? bodyError : null;
  const isDark = resolveDark(settings.theme);

  useReportRouteLoading(hasView && currentBody === null && currentError === null);

  const neighbors = useMemo(
    () => (snapshot && view ? getArticleNeighbors(snapshot, view.article.id) : null),
    [snapshot, view],
  );

  const seriesEntity = useMemo(
    () => (snapshot && seriesId ? (snapshot.maps.series.get(seriesId) ?? null) : null),
    [snapshot, seriesId],
  );

  const tocChapters = useMemo(() => {
    if (!snapshot || !seriesEntity) return [];
    const list = seriesEntity.articleIds
      .map((aid, idx) => {
        const meta = snapshot.maps.articles.get(aid);
        if (!meta) return null;
        return {
          id: aid,
          index: idx + 1,
          title: meta.title,
          mark: readingArticle(aid),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    const needle = tocFilter.trim().toLowerCase();
    const filtered = needle
      ? list.filter((item) => item.title.toLowerCase().includes(needle))
      : list;
    return tocReverse ? filtered.slice().reverse() : filtered;
  }, [snapshot, seriesEntity, tocFilter, tocReverse, readingArticle]);

  const seriesReadCount = useMemo(() => {
    if (!seriesEntity) return 0;
    return seriesEntity.articleIds.filter((aid) => {
      const m = readingArticle(aid);
      return m !== null && m.progress >= 0.9;
    }).length;
  }, [seriesEntity, readingArticle]);

  const goBack = useCallback(() => {
    if (canGoBack(window.history.state)) navigate(-1);
    else navigate('/articles');
  }, [navigate]);

  // Load article body
  useEffect(() => {
    if (!hasView) return;
    let cancelled = false;
    setBody(null);
    setBodyFor(null);
    setBodyError(null);
    setErrorFor(null);
    setLivePct(0);
    setTopbarHidden(false);
    services.library
      .readContent(id)
      .then((text) => {
        if (cancelled) return;
        setBody(text);
        setBodyFor(id);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setBodyError(cause instanceof Error ? cause.message : String(cause));
        setErrorFor(id);
      });
    return () => {
      cancelled = true;
    };
  }, [hasView, id, services]);

  // Record reading visit
  useEffect(() => {
    if (!hasView || !readingReady) return;
    restoredFor.current = null;
    visitReading({ articleId: id, seriesId, seriesIndex });
  }, [hasView, readingReady, id, seriesId, seriesIndex, visitReading]);

  // Restore scroll position inside .tpr-reader-scroll
  useEffect(() => {
    if (!hasView || !readingReady || bodyFor !== id) return;
    if (restoredFor.current === id) return;
    restoredFor.current = id;
    let cancelled = false;
    const restore = () => {
      if (cancelled) return;
      const container = scrollRef.current;
      const element = bodyRef.current;
      if (!container || !element) return;
      const mark = readingArticle(id);
      const range = containerContentRange(container, element);
      let scrollY = 0;
      if (mark && mark.progress > 0) {
        scrollY = scrollTargetForProgress(
          mark.progress,
          range.top,
          range.height,
          container.clientHeight,
        );
      } else if (mark) {
        scrollY = mark.scrollY;
      }
      container.scrollTo(0, scrollY);
      prevScrollTopRef.current = scrollY;
      requestAnimationFrame(() => {
        const nextRange = containerContentRange(container, element);
        const progress = readingProgress(
          container.scrollTop,
          nextRange.top,
          nextRange.height,
          container.clientHeight,
        );
        lastProgressRef.current = progress;
        lastScrollRef.current = container.scrollTop;
        setLivePct(Math.round(progress * 100));
      });
    };
    void document.fonts.ready.then(() => requestAnimationFrame(restore));
    return () => {
      cancelled = true;
    };
  }, [hasView, readingReady, bodyFor, id, readingArticle]);

  // Track scroll progress + auto-hide topbar + flush on exit
  useEffect(() => {
    if (!hasView || !readingReady || bodyFor !== id) return;
    const container = scrollRef.current;
    if (!container) return;
    let frame = 0;
    const record = () => {
      frame = 0;
      recordProgress(id, lastProgressRef.current, lastScrollRef.current);
      setLivePct(Math.round(lastProgressRef.current * 100));
    };
    const onScroll = () => {
      const scrollTop = container.scrollTop;
      const delta = scrollTop - prevScrollTopRef.current;
      prevScrollTopRef.current = scrollTop;
      if (scrollTop > 120 && delta > 6 && !tocOpen && !typoOpen) {
        setTopbarHidden(true);
      } else if (delta < -6 || scrollTop <= 60) {
        setTopbarHidden(false);
      }
      const element = bodyRef.current;
      if (!element) return;
      const range = containerContentRange(container, element);
      const progress = readingProgress(scrollTop, range.top, range.height, container.clientHeight);
      lastProgressRef.current = progress;
      lastScrollRef.current = scrollTop;
      if (frame === 0) frame = requestAnimationFrame(record);
    };
    const saveNow = () => {
      recordProgress(id, lastProgressRef.current, lastScrollRef.current);
      void flushReading();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') saveNow();
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', saveNow);
    window.addEventListener('beforeunload', saveNow);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      container.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', saveNow);
      window.removeEventListener('beforeunload', saveNow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (frame !== 0) cancelAnimationFrame(frame);
      saveNow();
    };
  }, [hasView, readingReady, bodyFor, id, recordProgress, flushReading, tocOpen, typoOpen]);

  // Sync native <dialog> lightbox open/close
  useEffect(() => {
    const dialog = lightboxRef.current;
    if (!dialog) return;
    if (lightboxIndex !== null) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [lightboxIndex]);

  // Keyboard shortcuts: Alt+Left, Left/Right chapters, T, A, F, Esc
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        goBack();
        return;
      }

      if (lightboxIndex !== null && view) {
        if (event.key === 'ArrowLeft' && lightboxIndex > 0) {
          event.preventDefault();
          setLightboxIndex((i) => (i !== null ? Math.max(0, i - 1) : null));
          setLightboxZoomed(false);
        } else if (event.key === 'ArrowRight' && lightboxIndex < view.illustrations.length - 1) {
          event.preventDefault();
          setLightboxIndex((i) =>
            i !== null ? Math.min(view.illustrations.length - 1, i + 1) : null,
          );
          setLightboxZoomed(false);
        } else if (event.key === 'Escape') {
          setLightboxIndex(null);
          setLightboxZoomed(false);
        }
        return;
      }

      if (event.key === 'Escape') {
        if (tocOpen) setTocOpen(false);
        else if (typoOpen) setTypoOpen(false);
        else if (focusMode) setFocusMode(false);
        return;
      }

      if (typing || event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.key === 't' || event.key === 'T') {
        event.preventDefault();
        setTypoOpen(false);
        setTocOpen((v) => !v);
      } else if (event.key === 'a' || event.key === 'A') {
        event.preventDefault();
        setTocOpen(false);
        setTypoOpen((v) => !v);
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        setFocusMode((v) => !v);
      } else if (event.key === 'ArrowLeft' && neighbors?.previous) {
        event.preventDefault();
        navigate(`/article/${neighbors.previous.id}`, {
          state: chapterIntent('chapter-prev', neighbors.previous.id),
        });
      } else if (event.key === 'ArrowRight' && neighbors?.next) {
        event.preventDefault();
        navigate(`/article/${neighbors.next.id}`, {
          state: chapterIntent('chapter-next', neighbors.next.id),
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goBack, lightboxIndex, view, tocOpen, typoOpen, focusMode, neighbors, navigate]);

  const openExternal = (url: string) => {
    setActionError(null);
    void services.platform.opener.openExternal(url).catch((cause: unknown) => {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  const updateReading = (patch: Partial<typeof settings.reading>) => {
    void save({ reading: { ...settings.reading, ...patch } });
  };

  if (status === 'loading') {
    return (
      <div className="tpr-reader-shell px-6">
        <DelayedSkeleton active variant="reader" />
      </div>
    );
  }

  if (!view) {
    return (
      <div className="tpr-reader-shell flex items-center justify-center p-6">
        <div className="tpr-paper-card flex max-w-md flex-col items-center gap-4 p-8 text-center">
          <h1 className="tpr-font-display m-0 text-[20px] font-bold text-[var(--tpr-fg)]">
            找不到这篇文章
          </h1>
          <p className="m-0 text-[13.5px] text-[var(--tpr-muted)]">
            文章标识（{id}）不在当前书库中，可能已被移除或尚未导入。
          </p>
          <div className="flex items-center gap-2.5">
            <button type="button" onClick={goBack} className="tpr-btn-ghost">
              返回上一页
            </button>
            <Link to="/articles" className="tpr-btn-primary">
              前往文章库
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const { article } = view;
  const toUrl = (image: ImageRef) =>
    loaded ? imageSource(services.platform, loaded.dir, image) : '';
  const coverUrl = view.cover ? toUrl(view.cover) : null;
  const r18 = snapshot ? hasR18PlotTag(snapshot, article.plotTagIds) : false;
  const isFav = favorites.isFavorite('article', article.id);
  const authorShort = snapshot ? firstAuthorName(snapshot, article.authorIds) : '';
  const statusKind: 'oneshot' | 'ongoing' | 'completed' =
    view.series !== null
      ? view.series.status === 'completed'
        ? 'completed'
        : 'ongoing'
      : 'oneshot';
  const allTags = [...view.characterTags, ...view.plotTags];
  const progressComplete = livePct >= 99;

  const readerVars = {
    '--tpr-reader-max-width': columnWidth,
    '--tpr-reader-text-indent': textIndent ? '2em' : '0',
  } as CSSProperties;

  const currentLightboxImage =
    lightboxIndex !== null ? (view.illustrations[lightboxIndex] ?? null) : null;

  return (
    <div className={`tpr-reader-shell ${focusMode ? 'is-focus-mode' : ''}`} style={readerVars}>
      {/* Top 36px Hover Hotzone & Pinned 2px Progress Hairline */}
      <div
        className="tpr-reader-top-hotzone"
        aria-hidden="true"
        onMouseEnter={() => setTopbarHidden(false)}
      />
      <div className="tpr-reader-pinned-progress" aria-hidden="true">
        <div
          className={`tpr-topbar-progress-fill ${progressComplete ? 'is-complete' : ''}`}
          style={{ width: `${livePct}%` }}
        />
      </div>

      {/* Minimal Auto-Hiding Top Bar */}
      <header className={`tpr-reader-topbar ${topbarHidden ? 'is-auto-hidden' : ''}`}>
        <div className="tpr-reader-topbar-inner">
          {/* Left: BackButton + Work & Chapter Title */}
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <button
              type="button"
              onClick={goBack}
              className="tpr-back-btn shrink-0"
              aria-label="返回上一页（快捷键 Alt + ←）"
              title="返回上一页 (Alt + ←)"
            >
              <svg
                className="tpr-back-arrow h-4 w-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M19 12H5" />
                <path d="m12 19-7-7 7-7" />
              </svg>
              <span className="hidden sm:inline">返回</span>
            </button>

            <span className="h-4 w-px shrink-0 bg-[var(--tpr-border)]" aria-hidden="true" />

            <div className="flex min-w-0 flex-1 items-center gap-2">
              {view.series ? (
                <>
                  <Link
                    to={`/series/${view.series.id}`}
                    className="tpr-font-display tpr-truncate max-w-[220px] text-[14.5px] font-bold text-[var(--tpr-fg)] hover:text-[var(--tpr-accent-text)]"
                  >
                    {view.series.title}
                  </Link>
                  <span className="shrink-0 text-[var(--tpr-muted)]" aria-hidden="true">
                    ·
                  </span>
                </>
              ) : null}
              <span className="tpr-truncate text-[13.5px] font-medium text-[var(--tpr-fg-2)]">
                {article.title}
              </span>
            </div>
          </div>

          {/* Right: Progress % + TOC + Typography + Edit + Fav + Theme + Focus */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <span
              className="tpr-font-mono-num pr-1 text-[12.5px] text-[var(--tpr-muted)]"
              title="当前阅读进度"
            >
              {livePct}%
            </span>

            {seriesEntity ? (
              <button
                type="button"
                aria-expanded={tocOpen}
                onClick={() => {
                  setTypoOpen(false);
                  setTocOpen((v) => !v);
                }}
                className={`tpr-btn-tool ${tocOpen ? 'is-active' : ''}`}
              >
                <svg
                  className="h-[15px] w-[15px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="4" y1="6" x2="20" y2="6" />
                  <line x1="4" y1="12" x2="14" y2="12" />
                  <line x1="4" y1="18" x2="18" y2="18" />
                </svg>
                <span className="hidden md:inline">目录</span>
                <span className="tpr-kbd-hint" aria-hidden="true">
                  T
                </span>
              </button>
            ) : null}

            <button
              type="button"
              aria-expanded={typoOpen}
              onClick={() => {
                setTocOpen(false);
                setTypoOpen((v) => !v);
              }}
              className={`tpr-btn-tool ${typoOpen ? 'is-active' : ''}`}
            >
              <svg
                className="h-[15px] w-[15px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 7V4h16v3" />
                <path d="M9 20h6" />
                <path d="M12 4v16" />
              </svg>
              <span className="hidden md:inline">排版</span>
              <span className="tpr-kbd-hint" aria-hidden="true">
                A
              </span>
            </button>

            {settings.showArticleEditorLink ? (
              <Link
                to={`/editor?edit=${encodeURIComponent(article.id)}`}
                className="tpr-btn-tool"
                aria-label="在编辑器中编辑此文章"
                title="在编辑器中打开当前文章"
              >
                <svg
                  className="h-[15px] w-[15px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
                <span className="hidden md:inline">编辑</span>
              </Link>
            ) : null}

            <button
              type="button"
              onClick={() => void favorites.toggle('article', article.id)}
              aria-label={isFav ? '取消收藏' : '收藏此作品'}
              aria-pressed={isFav}
              title={isFav ? '已收藏' : '收藏此作品'}
              className={`tpr-btn-icon-only tpr-btn-fav ${isFav ? 'is-fav' : ''}`}
            >
              <svg
                className="h-[17px] w-[17px]"
                viewBox="0 0 24 24"
                fill={isFav ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
              </svg>
            </button>

            <button
              type="button"
              onClick={() => void save({ theme: isDark ? 'light' : 'dark' })}
              aria-label="切换日间宣纸或夜间墨韵主题"
              title={isDark ? '切换至日间宣纸' : '切换至夜间墨韵'}
              className="tpr-btn-icon-only"
            >
              {isDark ? (
                <svg
                  className="h-[17px] w-[17px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
                </svg>
              ) : (
                <svg
                  className="h-[17px] w-[17px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2m0 16v2m-7.07-2.93 1.41-1.41m11.32-11.32 1.41-1.41M2 12h2m16 0h2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41" />
                </svg>
              )}
            </button>

            <button
              type="button"
              onClick={() => setFocusMode(true)}
              aria-label="进入专注阅读模式"
              aria-pressed={focusMode}
              title="专注阅读 (F)"
              className="tpr-btn-icon-only"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 3H5a2 2 0 0 0-2 2v3" />
                <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
                <path d="M3 16v3a2 2 0 0 0 2 2h3" />
                <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
              </svg>
            </button>
          </div>
        </div>

        {/* 2px Hairline Reading Progress Bar */}
        <div
          className="tpr-topbar-progress-track"
          role="progressbar"
          aria-label="本章阅读进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={livePct}
        >
          <div
            className={`tpr-topbar-progress-fill ${progressComplete ? 'is-complete' : ''}`}
            style={{ width: `${livePct}%` }}
          />
        </div>
      </header>

      {/* Focus Mode Floating Exit Controls */}
      {focusMode ? (
        <>
          <div className="tpr-focus-progress-line">
            <div
              className={`tpr-topbar-progress-fill ${progressComplete ? 'is-complete' : ''}`}
              style={{ width: `${livePct}%` }}
            />
          </div>
          <div className="tpr-focus-exit-bar">
            {seriesEntity ? (
              <button
                type="button"
                onClick={() => {
                  setTypoOpen(false);
                  setTocOpen((v) => !v);
                }}
                className="tpr-btn-tool"
              >
                目录
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setTocOpen(false);
                setTypoOpen((v) => !v);
              }}
              className="tpr-btn-tool"
            >
              排版
            </button>
            <button
              type="button"
              onClick={() => setFocusMode(false)}
              className="tpr-btn-tool is-active"
              title="退出专注阅读 (F / Esc)"
            >
              <span>退出专注</span>
              <span className="tpr-kbd-hint" aria-hidden="true">
                F
              </span>
            </button>
          </div>
        </>
      ) : null}

      {/* Main Scrollable Reading Canvas */}
      <main ref={scrollRef} className="tpr-reader-scroll" tabIndex={-1}>
        <div className="tpr-reader-column">
          {/* Work Header Card */}
          <section ref={headerRef} className="tpr-work-header-card" aria-label="作品卷首信息">
            <div className="flex flex-wrap items-start gap-5">
              <BookCover
                title={article.title}
                author={authorShort}
                isSeries={view.series !== null}
                r18={r18}
                coverUrl={coverUrl}
                size="lg"
              />

              <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <WorkStatusBadge
                    kind={statusKind}
                    chapters={seriesEntity?.articleIds.length}
                    r18={r18}
                  />
                  {view.series ? (
                    <Link
                      to={`/series/${view.series.id}`}
                      className="inline-flex h-[22px] items-center rounded border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] px-2 text-[12px] font-medium text-[var(--tpr-accent-text)] hover:underline"
                    >
                      所属系列：《{view.series.title}》
                      {view.series.index !== null ? ` · 第 ${view.series.index} 话` : ''}
                    </Link>
                  ) : null}
                  <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                    {currentError !== null
                      ? '—'
                      : wordCount === null
                        ? '字数统计中…'
                        : `${formatWordCount(wordCount)} 字`}
                  </span>
                  <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                    · {article.updatedAt.slice(0, 10)}
                  </span>
                </div>

                <h1 className="tpr-font-display m-0 text-[25px] font-bold leading-[1.3] text-[var(--tpr-fg)]">
                  {article.title}
                </h1>

                {/* Authors & Translators */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px] text-[var(--tpr-muted)]">
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span>作者：</span>
                    {view.authors.length === 0 ? <span>佚名</span> : null}
                    {view.authors.map((person, idx) => (
                      <span key={person.id} className="inline-flex flex-wrap items-center gap-1">
                        {idx > 0 ? <span>/</span> : null}
                        <Link
                          to={`/search?q=${encodeURIComponent(person.name)}`}
                          state={personSearchState(person, 'author')}
                          className="font-medium text-[var(--tpr-fg-2)] hover:text-[var(--tpr-accent-text)] hover:underline"
                        >
                          {person.name}
                        </Link>
                        {person.aliases.length > 0 ? (
                          <details className="inline-block">
                            <summary className="cursor-pointer list-none text-[12px] text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]">
                              ({person.aliases.length} 个别名)
                            </summary>
                            <span className="ml-1 text-[12px] text-[var(--tpr-muted)]">
                              {person.aliases.join('、')}
                            </span>
                          </details>
                        ) : null}
                      </span>
                    ))}
                  </span>

                  {view.translators.length > 0 ? (
                    <span className="inline-flex flex-wrap items-center gap-1">
                      <span>· 译者：</span>
                      {view.translators.map((person, index) => (
                        <span key={person.id} className="inline-flex items-center">
                          {index > 0 ? <span>、</span> : null}
                          <Link
                            to={`/search?q=${encodeURIComponent(person.name)}`}
                            state={personSearchState(person, 'translator')}
                            className="font-medium text-[var(--tpr-fg-2)] hover:text-[var(--tpr-accent-text)] hover:underline"
                          >
                            {person.name}
                          </Link>
                        </span>
                      ))}
                    </span>
                  ) : null}
                </div>

                {article.summary ? (
                  <p className="m-0 text-[14px] leading-[1.65] text-[var(--tpr-fg-2)]">
                    {article.summary}
                  </p>
                ) : null}

                {saved && saved.progress > 0.01 ? (
                  <p className="tpr-font-mono-num m-0 text-[12px] text-[var(--tpr-muted)]">
                    上次读到 {Math.round(saved.progress * 100)}%
                  </p>
                ) : null}

                {view.sourceUrl ? (
                  <div className="flex items-center gap-1.5 text-[12.5px]">
                    <span className="shrink-0 text-[var(--tpr-muted)]">原出处：</span>
                    <button
                      type="button"
                      onClick={() => view.sourceUrl && openExternal(view.sourceUrl)}
                      className="tpr-truncate border-0 bg-transparent p-0 text-left text-[var(--tpr-accent-text)] underline underline-offset-2 hover:opacity-80"
                    >
                      {view.sourceUrl}
                    </button>
                  </div>
                ) : null}

                {allTags.length > 0 ? (
                  <DualTagList tags={allTags} maxVisible={6} className="mt-1" />
                ) : null}
              </div>
            </div>
          </section>

          {actionError !== null ? (
            <p className="mb-6 rounded-xl border border-[var(--tpr-danger-border)] bg-[var(--tpr-danger-soft)] px-4 py-2.5 text-[13.5px] text-[var(--tpr-danger-fg)]">
              {actionError}
            </p>
          ) : null}

          {/* Article Reading Sheet */}
          <article className="tpr-reader-article" aria-labelledby="chapter-title">
            <header className="tpr-chapter-header">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="tpr-font-mono-num text-[12px] font-semibold tracking-[0.08em] text-[var(--tpr-meta)]">
                    {view.series && view.series.index !== null && seriesEntity
                      ? `CHAPTER ${String(view.series.index).padStart(2, '0')} / ${String(seriesEntity.articleIds.length).padStart(2, '0')}`
                      : '短篇正文'}
                  </span>
                  {progressComplete ? <span className="tpr-badge-completed">已读完</span> : null}
                </div>

                <div className="flex items-center gap-2">
                  {view.illustrations.length > 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        illusSectionRef.current?.scrollIntoView({ behavior: 'smooth' })
                      }
                      className="tpr-illus-jump-pill"
                      title="跳转至本章文末插图"
                    >
                      <span>文末插图 · {view.illustrations.length} 幅</span>
                    </button>
                  ) : null}
                  {wordCount !== null ? (
                    <span className="tpr-font-mono-num text-[12.5px] text-[var(--tpr-muted)]">
                      {formatWordCount(wordCount)} 字
                    </span>
                  ) : null}
                </div>
              </div>

              <h2
                id="chapter-title"
                className="tpr-font-display m-0 text-[23px] font-bold leading-[1.35] text-[var(--tpr-fg)]"
              >
                {article.title}
              </h2>
            </header>

            {/* Prose Body */}
            {currentError !== null ? (
              <p className="m-0 text-[14px] text-[var(--tpr-danger-fg)]">
                正文文件缺失或无法读取：{currentError}
              </p>
            ) : currentBody === null ? (
              <DelayedSkeleton active variant="reader" embedded />
            ) : currentBody.trim() === '' ? (
              <p className="m-0 text-[14px] text-[var(--tpr-muted)]">（正文为空）</p>
            ) : (
              <div className="reading tpr-reader-prose" ref={bodyRef}>
                <Markdown source={currentBody} onLink={openExternal} />
              </div>
            )}

            {/* End-of-Chapter Illustrations */}
            {view.illustrations.length > 0 ? (
              <section
                ref={illusSectionRef}
                className="tpr-chapter-illustrations"
                aria-labelledby="illus-section-title"
              >
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <svg
                      className="h-4 w-4 text-[var(--tpr-accent-text)]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="3" y="3" width="18" height="18" rx="2" />
                      <circle cx="9" cy="9" r="2" />
                      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                    </svg>
                    <h3
                      id="illus-section-title"
                      className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]"
                    >
                      文末插图
                    </h3>
                    <span className="tpr-font-mono-num rounded-full border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-2 py-0.5 text-[11.5px] text-[var(--tpr-muted)]">
                      共 {view.illustrations.length} 幅
                    </span>
                  </div>

                  {view.illustrations.length > 1 ? (
                    <fieldset className="tpr-seg-group border-0" aria-label="插图排布方式">
                      <button
                        type="button"
                        aria-pressed={illusLayout === 'gallery'}
                        onClick={() => setIllusLayout('gallery')}
                        className={`tpr-seg-btn ${illusLayout === 'gallery' ? 'is-active' : ''}`}
                      >
                        画廊
                      </button>
                      <button
                        type="button"
                        aria-pressed={illusLayout === 'stream'}
                        onClick={() => setIllusLayout('stream')}
                        className={`tpr-seg-btn ${illusLayout === 'stream' ? 'is-active' : ''}`}
                      >
                        连看
                      </button>
                    </fieldset>
                  ) : null}
                </div>

                <div
                  className={
                    view.illustrations.length === 1
                      ? 'tpr-illus-list'
                      : illusLayout === 'gallery'
                        ? 'tpr-illus-list tpr-illus-list--gallery'
                        : 'tpr-illus-list tpr-illus-list--stream'
                  }
                >
                  {view.illustrations.map((image, idx) => (
                    <figure key={image.id} className="tpr-illus-figure">
                      <button
                        type="button"
                        onClick={() => {
                          setLightboxIndex(idx);
                          setLightboxZoomed(false);
                        }}
                        className="tpr-illus-trigger"
                        aria-label={`放大查看插图 ${idx + 1}${image.caption ? `：${image.caption}` : ''}`}
                      >
                        {view.illustrations.length > 1 ? (
                          <span className="tpr-illus-index-tag">
                            {idx + 1} / {view.illustrations.length}
                          </span>
                        ) : null}
                        <img
                          src={toUrl(image)}
                          alt={image.caption ?? `插图 ${idx + 1}`}
                          className="tpr-illus-img"
                          loading="lazy"
                        />
                      </button>
                      {image.caption ? (
                        <figcaption className="border-t border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3.5 py-2.5 text-[13px] text-[var(--tpr-fg-2)]">
                          {image.caption}
                        </figcaption>
                      ) : null}
                    </figure>
                  ))}
                </div>
              </section>
            ) : null}
          </article>

          {/* Chapter Footer & Prev/Next Switcher */}
          <footer className="tpr-chapter-footer">
            {view.series ? (
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <Link to={`/series/${view.series.id}`} className="tpr-btn-tool-plain text-[13px]">
                  返回《{view.series.title}》系列详情
                </Link>
                {seriesEntity ? (
                  <button
                    type="button"
                    onClick={() => setTocOpen(true)}
                    className="tpr-btn-tool-plain"
                  >
                    <svg
                      className="h-[15px] w-[15px]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <line x1="4" y1="6" x2="20" y2="6" />
                      <line x1="4" y1="12" x2="14" y2="12" />
                      <line x1="4" y1="18" x2="18" y2="18" />
                    </svg>
                    <span>查看全部目录</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {neighbors ? (
              <nav className="tpr-chapter-nav-grid" aria-label="上一话与下一话导航">
                {neighbors.previous ? (
                  <Link
                    to={`/article/${neighbors.previous.id}`}
                    state={chapterIntent('chapter-prev', neighbors.previous.id)}
                    className="tpr-chapter-nav-card"
                  >
                    <span className="flex items-center gap-1.5 text-[12px] text-[var(--tpr-muted)]">
                      <span>← 上一话</span>
                    </span>
                    <span className="tpr-font-display tpr-truncate text-[15.5px] font-bold">
                      {neighbors.previous.title}
                    </span>
                  </Link>
                ) : (
                  <div className="tpr-chapter-nav-card is-disabled" aria-disabled="true">
                    <span className="text-[12px]">← 上一话</span>
                    <span className="tpr-font-display text-[15px] font-bold">已是第一话</span>
                  </div>
                )}

                {neighbors.next ? (
                  <Link
                    to={`/article/${neighbors.next.id}`}
                    state={chapterIntent('chapter-next', neighbors.next.id)}
                    className="tpr-chapter-nav-card tpr-chapter-nav-card--next"
                  >
                    <span className="flex items-center gap-1.5 text-[12px] text-[var(--tpr-muted)]">
                      <span>下一话 →</span>
                    </span>
                    <span className="tpr-font-display tpr-truncate text-[15.5px] font-bold">
                      {neighbors.next.title}
                    </span>
                  </Link>
                ) : (
                  <div
                    className="tpr-chapter-nav-card tpr-chapter-nav-card--next is-disabled"
                    aria-disabled="true"
                  >
                    <span className="text-[12px]">下一话 →</span>
                    <span className="tpr-font-display text-[15px] font-bold">已是最后一话</span>
                  </div>
                )}
              </nav>
            ) : null}

            <p className="mt-6 mb-0 text-center text-[12px] text-[var(--tpr-muted)]">
              快捷键：<span className="tpr-font-mono-num">Alt + ←</span> 返回 ·{' '}
              <span className="tpr-font-mono-num">← / →</span> 切章 ·{' '}
              <span className="tpr-font-mono-num">T</span> 目录 ·{' '}
              <span className="tpr-font-mono-num">A</span> 排版 ·{' '}
              <span className="tpr-font-mono-num">F</span> 专注阅读
            </p>
          </footer>
        </div>
      </main>

      {/* Left TOC Drawer */}
      {tocOpen && seriesEntity ? (
        <>
          <div className="tpr-drawer-scrim" aria-hidden="true" onClick={() => setTocOpen(false)} />
          <aside
            className="tpr-toc-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="toc-drawer-title"
          >
            <div className="border-b border-[var(--tpr-border-soft)] px-4.5 py-4">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <div>
                  <h2
                    id="toc-drawer-title"
                    className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]"
                  >
                    章节目录
                  </h2>
                  <p className="tpr-font-mono-num m-0 text-[12px] text-[var(--tpr-muted)]">
                    已读 {seriesReadCount} / {seriesEntity.articleIds.length} 话 ·{' '}
                    {seriesEntity.articleIds.length > 0
                      ? Math.round((seriesReadCount / seriesEntity.articleIds.length) * 100)
                      : 0}
                    %
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTocOpen(false)}
                  aria-label="关闭目录抽屉"
                  className="tpr-btn-icon-only"
                >
                  ×
                </button>
              </div>
              <div className="tpr-progress-track">
                <div
                  className="tpr-progress-fill"
                  style={{
                    width: `${
                      seriesEntity.articleIds.length > 0
                        ? Math.round((seriesReadCount / seriesEntity.articleIds.length) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>

            <div className="flex items-center gap-2 border-b border-[var(--tpr-border-soft)] px-4 py-2.5">
              <div className="relative flex-1">
                <svg
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <input
                  type="search"
                  value={tocFilter}
                  onChange={(event) => setTocFilter(event.target.value)}
                  placeholder="筛选章节标题…"
                  aria-label="筛选章节标题"
                  className="tpr-drawer-input"
                />
              </div>
              <button
                type="button"
                onClick={() => setTocReverse((v) => !v)}
                className="tpr-btn-tool min-h-[34px] px-2.5 text-[12.5px]"
              >
                {tocReverse ? '倒序' : '正序'}
              </button>
            </div>

            <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-3">
              {tocChapters.map((chapter) => {
                const isCurrent = chapter.id === article.id;
                const readPct = chapter.mark ? Math.round(chapter.mark.progress * 100) : 0;
                return (
                  <Link
                    key={chapter.id}
                    to={`/article/${chapter.id}`}
                    onClick={() => setTocOpen(false)}
                    className={`tpr-toc-item ${isCurrent ? 'is-current' : ''}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="tpr-font-mono-num text-[11px] text-[var(--tpr-muted)]">
                        第 {chapter.index} 话
                      </div>
                      <div
                        className={`tpr-truncate text-[13.5px] ${
                          isCurrent
                            ? 'font-semibold text-[var(--tpr-accent-text)]'
                            : 'text-[var(--tpr-fg)]'
                        }`}
                      >
                        {chapter.title}
                      </div>
                    </div>
                    <span className="tpr-font-mono-num shrink-0 text-[11.5px] text-[var(--tpr-muted)]">
                      {isCurrent
                        ? '阅读中'
                        : readPct >= 99
                          ? '已读'
                          : readPct > 0
                            ? `${readPct}%`
                            : ''}
                    </span>
                  </Link>
                );
              })}
            </div>
          </aside>
        </>
      ) : null}

      {/* Collapsible Typography & Paragraph Settings Popover */}
      {typoOpen ? (
        <section className="tpr-typo-popover" role="dialog" aria-label="字体与段落排版设置">
          <div className="mb-3.5 flex items-center justify-between gap-2">
            <div>
              <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                字体与段落设置
              </h2>
              <p className="tpr-font-mono-num m-0 text-[11.5px] text-[var(--tpr-muted)]">
                实时生效并自动保存
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTypoOpen(false)}
              aria-label="收起排版设置"
              className="tpr-btn-icon-only h-[30px] w-[30px]"
            >
              ×
            </button>
          </div>

          {/* 1. Font Family */}
          <div className="tpr-setting-section">
            <div className="mb-2 flex items-center justify-between text-[12.5px]">
              <span className="font-semibold text-[var(--tpr-fg-2)]">正文字体</span>
              <span className="text-[12px] text-[var(--tpr-muted)]">
                {FONT_CHOICES.find((f) => f.value === settings.reading.fontFamily)?.label ?? '默认'}
              </span>
            </div>
            <fieldset className="tpr-choice-grid-3 border-0 p-0" aria-label="选择正文字体">
              {FONT_CHOICES.map((font) => (
                <button
                  key={font.value}
                  type="button"
                  onClick={() => updateReading({ fontFamily: font.value, customFontId: null })}
                  className={`tpr-choice-btn ${
                    settings.reading.customFontId === null &&
                    settings.reading.fontFamily === font.value
                      ? 'is-active'
                      : ''
                  }`}
                >
                  <span style={{ fontFamily: font.previewFont }} className="text-[15px]">
                    {font.label}
                  </span>
                  <span className="text-[11px] text-[var(--tpr-muted)]">{font.sub}</span>
                </button>
              ))}
            </fieldset>
          </div>

          {/* 2. Font Size */}
          <div className="tpr-setting-section">
            <div className="mb-2 flex items-center justify-between text-[12.5px]">
              <label htmlFor="reader-font-size" className="font-semibold text-[var(--tpr-fg-2)]">
                正文字号
              </label>
              <span className="tpr-font-mono-num font-semibold text-[var(--tpr-accent-text)]">
                {settings.reading.fontSize}px
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() =>
                  updateReading({ fontSize: Math.max(15, settings.reading.fontSize - 1) })
                }
                aria-label="减小字号"
                className="tpr-btn-tool min-h-[32px] px-2.5 text-[12.5px]"
              >
                A-
              </button>
              <input
                id="reader-font-size"
                type="range"
                min={15}
                max={24}
                step={1}
                value={settings.reading.fontSize}
                onChange={(event) => updateReading({ fontSize: Number(event.target.value) })}
                className="tpr-reader-range flex-1"
              />
              <button
                type="button"
                onClick={() =>
                  updateReading({ fontSize: Math.min(24, settings.reading.fontSize + 1) })
                }
                aria-label="增大字号"
                className="tpr-btn-tool min-h-[32px] px-2.5 text-[12.5px]"
              >
                A+
              </button>
            </div>
          </div>

          {/* 3. Line Height */}
          <div className="tpr-setting-section">
            <div className="mb-2 flex items-center justify-between text-[12.5px]">
              <span className="font-semibold text-[var(--tpr-fg-2)]">正文行高</span>
              <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                {settings.reading.lineHeight.toFixed(2)}
              </span>
            </div>
            <fieldset className="tpr-choice-grid-5 border-0 p-0" aria-label="选择正文行高">
              {LINE_HEIGHT_CHOICES.map((lh) => (
                <button
                  key={lh}
                  type="button"
                  onClick={() => updateReading({ lineHeight: lh })}
                  className={`tpr-choice-btn tpr-font-mono-num ${
                    Math.abs(settings.reading.lineHeight - lh) < 0.01 ? 'is-active' : ''
                  }`}
                >
                  {lh.toFixed(2)}
                </button>
              ))}
            </fieldset>
          </div>

          {/* 4. Paragraph Spacing */}
          <div className="tpr-setting-section">
            <div className="mb-2 flex items-center justify-between text-[12.5px]">
              <span className="font-semibold text-[var(--tpr-fg-2)]">段落间距</span>
              <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                {settings.reading.paragraphSpacing.toFixed(2)}em
              </span>
            </div>
            <fieldset className="tpr-choice-grid-5 border-0 p-0" aria-label="选择段落间距">
              {PARA_SPACING_CHOICES.map((ps) => (
                <button
                  key={ps}
                  type="button"
                  onClick={() => updateReading({ paragraphSpacing: ps })}
                  className={`tpr-choice-btn tpr-font-mono-num ${
                    Math.abs(settings.reading.paragraphSpacing - ps) < 0.01 ? 'is-active' : ''
                  }`}
                >
                  {ps.toFixed(2)}
                </button>
              ))}
            </fieldset>
          </div>

          {/* 5. Column Width */}
          <div className="tpr-setting-section">
            <div className="mb-2 flex items-center justify-between text-[12.5px]">
              <span className="font-semibold text-[var(--tpr-fg-2)]">版心行宽</span>
              <span className="text-[12px] text-[var(--tpr-muted)]">
                {WIDTH_CHOICES.find((w) => w.value === columnWidth)?.desc}
              </span>
            </div>
            <fieldset className="tpr-choice-grid-3 border-0 p-0" aria-label="选择版心行宽">
              {WIDTH_CHOICES.map((w) => (
                <button
                  key={w.value}
                  type="button"
                  onClick={() => setColumnWidth(w.value)}
                  className={`tpr-choice-btn ${columnWidth === w.value ? 'is-active' : ''}`}
                >
                  {w.label}
                </button>
              ))}
            </fieldset>
          </div>

          {/* 6. Text Indent & Reset */}
          <div className="tpr-setting-section">
            <div className="mb-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-medium text-[var(--tpr-fg)]">中文段首缩进两字</div>
                <div className="text-[11.5px] text-[var(--tpr-muted)]">
                  对话体或诗歌体可按需关闭
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={textIndent}
                aria-label="切换段首缩进两字"
                onClick={() => setTextIndent((v) => !v)}
                className="tpr-switch-btn"
              >
                <span className="tpr-switch-thumb" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                void save({ reading: DEFAULT_SETTINGS.reading });
                setColumnWidth('40em');
                setTextIndent(true);
              }}
              className="tpr-btn-tool w-full min-h-[34px] text-[12.5px]"
            >
              恢复默认书房排版
            </button>
          </div>
        </section>
      ) : null}

      {/* Native Illustration Lightbox Dialog */}
      <dialog
        ref={lightboxRef}
        className="tpr-illus-lightbox"
        aria-labelledby="lightbox-title"
        onClose={() => {
          setLightboxIndex(null);
          setLightboxZoomed(false);
        }}
      >
        {currentLightboxImage && lightboxIndex !== null ? (
          <>
            <div className="tpr-lightbox-bar">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="tpr-font-mono-num text-[12.5px] text-[var(--tpr-lightbox-counter)]">
                  图 {lightboxIndex + 1} / {view.illustrations.length}
                </span>
                <span
                  className="h-3.5 w-px bg-[var(--tpr-lightbox-btn-border)]"
                  aria-hidden="true"
                />
                <h2
                  id="lightbox-title"
                  className="tpr-font-display tpr-truncate m-0 text-[15px] font-semibold text-[var(--tpr-lightbox-fg)]"
                >
                  {currentLightboxImage.caption ?? `插图 ${lightboxIndex + 1}`}
                </h2>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  aria-pressed={lightboxZoomed}
                  onClick={() => setLightboxZoomed((v) => !v)}
                  className={`tpr-lightbox-btn ${lightboxZoomed ? 'is-active' : ''}`}
                >
                  {lightboxZoomed ? '适应屏幕' : '原始尺寸'}
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxIndex(null)}
                  className="tpr-lightbox-btn"
                >
                  关闭
                </button>
              </div>
            </div>

            <div className={`tpr-lightbox-stage ${lightboxZoomed ? 'is-zoomed' : ''}`}>
              {lightboxIndex > 0 ? (
                <button
                  type="button"
                  aria-label="上一幅插图"
                  onClick={() => {
                    setLightboxIndex((i) => (i !== null ? Math.max(0, i - 1) : null));
                    setLightboxZoomed(false);
                  }}
                  className="tpr-lightbox-nav-btn tpr-lightbox-nav-btn--prev"
                >
                  ‹
                </button>
              ) : null}

              {/* biome-ignore lint/a11y/useKeyWithClickEvents: 顶部已有缩放按钮与 Esc 键 */}
              <img
                src={toUrl(currentLightboxImage)}
                alt={currentLightboxImage.caption ?? `插图 ${lightboxIndex + 1}`}
                onClick={() => setLightboxZoomed((v) => !v)}
                className="tpr-lightbox-img"
              />

              {lightboxIndex < view.illustrations.length - 1 ? (
                <button
                  type="button"
                  aria-label="下一幅插图"
                  onClick={() => {
                    setLightboxIndex((i) =>
                      i !== null ? Math.min(view.illustrations.length - 1, i + 1) : null,
                    );
                    setLightboxZoomed(false);
                  }}
                  className="tpr-lightbox-nav-btn tpr-lightbox-nav-btn--next"
                >
                  ›
                </button>
              ) : null}
            </div>

            <div className="tpr-lightbox-footer">
              {currentLightboxImage.caption ? (
                <p className="m-0 text-center text-[13.5px] text-[var(--tpr-lightbox-fg-2)]">
                  {currentLightboxImage.caption}
                </p>
              ) : null}
              {view.illustrations.length > 1 ? (
                <div className="flex items-center justify-center gap-2 overflow-x-auto py-0.5">
                  {view.illustrations.map((img, idx) => (
                    <button
                      key={img.id}
                      type="button"
                      onClick={() => {
                        setLightboxIndex(idx);
                        setLightboxZoomed(false);
                      }}
                      className={`tpr-lightbox-thumb-btn ${idx === lightboxIndex ? 'is-current' : ''}`}
                      aria-label={`切换到第 ${idx + 1} 幅插图`}
                    >
                      <img
                        src={toUrl(img)}
                        alt=""
                        className="max-h-full max-w-full rounded-[3px] object-contain"
                      />
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </dialog>
    </div>
  );
}
