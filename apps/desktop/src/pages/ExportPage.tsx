import { type DBSnapshot, hasR18PlotTag, suggestExportFileName } from '@tpr/core';
import type { Series } from '@tpr/schema';
import {
  type CSSProperties,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { useServices } from '../context.js';
import { filterByQuery, joinSearchParts } from '../editor/filter.js';
import { useLibraryContext } from '../library/LibraryProvider.js';

type ExportMode = 'all' | 'series' | 'articles';

const MAX_DB_NAME_LENGTH = 40;
const INVALID_DB_NAME_RE = /[\\/:*?"<>|]/;

const EXPORT_MODES: readonly {
  readonly key: ExportMode;
  readonly badge: string;
  readonly title: string;
  readonly desc: string;
}[] = [
  {
    key: 'all',
    badge: 'All',
    title: '全库完整备份',
    desc: '打包全部文章、系列、图片、精选推荐语与鸣谢，适合整库迁移与长期备份。',
  },
  {
    key: 'series',
    badge: 'Series',
    title: '按系列导出',
    desc: '多选一部或多部系列，自动连带打包所选系列下的全部章节与关联图片。',
  },
  {
    key: 'articles',
    badge: 'Articles',
    title: '按文章多选导出',
    desc: '自由勾选单篇或多篇文章打包分享，自动附带关联图片及完整作者与标签表。',
  },
];

function validateDbName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '数据库名称不能为空，请输入 1～40 个字符后保存。';
  }
  if (trimmed.length > MAX_DB_NAME_LENGTH) {
    return `数据库名称不能超过 ${MAX_DB_NAME_LENGTH} 个字符。`;
  }
  if (INVALID_DB_NAME_RE.test(trimmed)) {
    return '名称不能包含 \\ / : * ? " < > | 等文件名非法字符。';
  }
  return '';
}

function countSeriesImages(snapshot: DBSnapshot, series: Series): number {
  const ids = new Set<string>();
  if (series.coverImageId) ids.add(series.coverImageId);
  for (const aid of series.articleIds) {
    const article = snapshot.maps.articles.get(aid);
    if (!article) continue;
    if (article.coverImageId) ids.add(article.coverImageId);
    for (const iid of article.illustrationImageIds ?? []) ids.add(iid);
  }
  return ids.size;
}

function countArticleImages(article: DBSnapshot['articles'][number]): number {
  const ids = new Set<string>();
  if (article.coverImageId) ids.add(article.coverImageId);
  for (const iid of article.illustrationImageIds ?? []) ids.add(iid);
  return ids.size;
}

function joinPersonNames(snapshot: DBSnapshot, ids: readonly string[]): string {
  return ids
    .map((id) => snapshot.maps.authors.get(id)?.canonicalName)
    .filter((name): name is string => Boolean(name))
    .join('、');
}

function formatAuthorLine(
  snapshot: DBSnapshot,
  authorIds: readonly string[],
  translatorIds?: readonly string[],
): string {
  const authors = joinPersonNames(snapshot, authorIds);
  const translators = translatorIds ? joinPersonNames(snapshot, translatorIds) : '';
  if (authors && translators) return `作者：${authors} · 译者：${translators}`;
  if (authors) return `作者：${authors}`;
  if (translators) return `译者：${translators}`;
  return '';
}

function ExportActionIcon({ spinning }: { spinning: boolean }) {
  if (spinning) {
    return (
      <svg
        className="tpr-spin-icon h-4 w-4 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M21 12a9 9 0 1 1-6.219-8.56" />
      </svg>
    );
  }
  return (
    <svg
      className="h-4 w-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  );
}

function PickTagChips({
  snapshot,
  characterTagIds,
  plotTagIds,
}: {
  snapshot: DBSnapshot;
  characterTagIds: readonly string[];
  plotTagIds: readonly string[];
}) {
  const charNames = characterTagIds
    .map((id) => snapshot.maps.tags.get(id)?.name)
    .filter((name): name is string => Boolean(name))
    .slice(0, 2);
  const plotNames = plotTagIds
    .map((id) => snapshot.maps.tags.get(id)?.name)
    .filter((name): name is string => Boolean(name))
    .slice(0, 2);

  if (charNames.length === 0 && plotNames.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
      {charNames.map((name) => (
        <span key={`char-${name}`} className="tpr-tag-chip tpr-tag-chip--character">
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
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
            <circle cx="12" cy="7" r="4" />
          </svg>
          <span>{name}</span>
        </span>
      ))}
      {plotNames.map((name) => (
        <span key={`plot-${name}`} className="tpr-tag-chip tpr-tag-chip--plot">
          <span className="tpr-tag-hash">#</span>
          <span>{name}</span>
        </span>
      ))}
    </div>
  );
}

export function ExportPage() {
  const services = useServices();
  const library = useLibraryContext();
  const { snapshot, busy } = library;

  const [mode, setMode] = useState<ExportMode>('all');
  const [searchQueries, setSearchQueries] = useState<{ series: string; articles: string }>({
    series: '',
    articles: '',
  });
  const [selectedSeriesIds, setSelectedSeriesIds] = useState<Set<string>>(() => new Set());
  const [selectedArticleIds, setSelectedArticleIds] = useState<Set<string>>(() => new Set());
  const [expandedR18, setExpandedR18] = useState<Set<string>>(() => new Set());
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [dismissedError, setDismissedError] = useState<string | null>(null);

  // Database name editor state
  const currentDbName = snapshot?.manifest.name ?? '';
  const [dbNameInput, setDbNameInput] = useState(currentDbName);
  const [dbNameError, setDbNameError] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [dbNameSavedFlash, setDbNameSavedFlash] = useState(false);
  const dbNameInputRef = useRef<HTMLInputElement>(null);
  const modeBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    setDbNameInput(currentDbName);
    setDbNameError('');
  }, [currentDbName]);

  useEffect(() => {
    if (!dbNameSavedFlash) return;
    const timer = window.setTimeout(() => setDbNameSavedFlash(false), 2600);
    return () => window.clearTimeout(timer);
  }, [dbNameSavedFlash]);

  // Escape key closes clear-selection confirmation dialog
  useEffect(() => {
    if (!clearConfirmOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setClearConfirmOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clearConfirmOpen]);

  const activeSearchQuery = mode === 'series' ? searchQueries.series : searchQueries.articles;
  const setActiveSearchQuery = (next: string) => {
    if (mode === 'all') return;
    setSearchQueries((prev) => ({ ...prev, [mode]: next }));
  };

  // Database name editor derived state
  const dbNameTrimmed = dbNameInput.trim();
  const dbNameDirty = Boolean(snapshot) && dbNameTrimmed !== currentDbName;
  const dbNameValidationError = validateDbName(dbNameInput);
  const dbNameDisabled = !snapshot || busy || renaming;

  const commitDbName = async (): Promise<void> => {
    if (dbNameDisabled || !snapshot) return;
    const validationErr = validateDbName(dbNameInput);
    if (validationErr) {
      setDbNameError(validationErr);
      dbNameInputRef.current?.focus();
      return;
    }
    setDbNameError('');
    if (dbNameTrimmed === currentDbName) {
      setDbNameInput(currentDbName);
      return;
    }
    setRenaming(true);
    try {
      await services.library.rename(dbNameTrimmed);
      await library.refresh();
      setDbNameSavedFlash(true);
    } catch (cause) {
      setDbNameError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRenaming(false);
    }
  };

  const revertDbName = (): void => {
    setDbNameInput(currentDbName);
    setDbNameError('');
    setDbNameSavedFlash(false);
    dbNameInputRef.current?.focus();
  };

  // 过滤列表（保留已勾选项置顶）
  const seriesEntries = useMemo(() => {
    if (!snapshot) return null;
    const query = searchQueries.series;
    const matchedIds = new Set(
      filterByQuery(snapshot.series, query, (s) =>
        joinSearchParts([
          s.title,
          s.summary,
          ...s.authorIds.map((id) => snapshot.maps.authors.get(id)?.canonicalName ?? ''),
          ...(s.translatorIds ?? []).map(
            (id) => snapshot.maps.authors.get(id)?.canonicalName ?? '',
          ),
          ...s.characterTagIds.map((id) => snapshot.maps.tags.get(id)?.name ?? ''),
          ...s.plotTagIds.map((id) => snapshot.maps.tags.get(id)?.name ?? ''),
        ]),
      ).map((s) => s.id),
    );
    const hasQuery = query.trim().length > 0;
    const pinned = snapshot.series.filter(
      (s) => selectedSeriesIds.has(s.id) && hasQuery && !matchedIds.has(s.id),
    );
    const matched = snapshot.series.filter((s) => matchedIds.has(s.id));
    return {
      pinned,
      matched,
      matchedIds,
      total: snapshot.series.length,
    };
  }, [snapshot, searchQueries.series, selectedSeriesIds]);

  const articleEntries = useMemo(() => {
    if (!snapshot) return null;
    const query = searchQueries.articles;
    const matchedIds = new Set(
      filterByQuery(snapshot.articles, query, (a) => {
        const seriesTitle = a.seriesId ? (snapshot.maps.series.get(a.seriesId)?.title ?? '') : '';
        return joinSearchParts([
          a.title,
          a.summary,
          seriesTitle,
          ...a.authorIds.map((id) => snapshot.maps.authors.get(id)?.canonicalName ?? ''),
          ...(a.translatorIds ?? []).map(
            (id) => snapshot.maps.authors.get(id)?.canonicalName ?? '',
          ),
          ...a.characterTagIds.map((id) => snapshot.maps.tags.get(id)?.name ?? ''),
          ...a.plotTagIds.map((id) => snapshot.maps.tags.get(id)?.name ?? ''),
        ]);
      }).map((a) => a.id),
    );
    const hasQuery = query.trim().length > 0;
    const pinned = snapshot.articles.filter(
      (a) => selectedArticleIds.has(a.id) && hasQuery && !matchedIds.has(a.id),
    );
    const matched = snapshot.articles.filter((a) => matchedIds.has(a.id));
    return {
      pinned,
      matched,
      matchedIds,
      total: snapshot.articles.length,
    };
  }, [snapshot, searchQueries.articles, selectedArticleIds]);

  // 计算打包范围摘要（关联文章数 & 关联图片数）
  const packingSummary = useMemo(() => {
    if (!snapshot) return { count: 0, articleCount: 0, imageCount: 0 };
    const imageIds = new Set<string>();
    if (mode === 'series') {
      const articleIds = new Set<string>();
      for (const sid of selectedSeriesIds) {
        const s = snapshot.maps.series.get(sid);
        if (!s) continue;
        if (s.coverImageId) imageIds.add(s.coverImageId);
        for (const aid of s.articleIds) {
          articleIds.add(aid);
          const a = snapshot.maps.articles.get(aid);
          if (!a) continue;
          if (a.coverImageId) imageIds.add(a.coverImageId);
          for (const iid of a.illustrationImageIds ?? []) imageIds.add(iid);
        }
      }
      return {
        count: selectedSeriesIds.size,
        articleCount: articleIds.size,
        imageCount: imageIds.size,
      };
    }
    for (const aid of selectedArticleIds) {
      const a = snapshot.maps.articles.get(aid);
      if (!a) continue;
      if (a.coverImageId) imageIds.add(a.coverImageId);
      for (const iid of a.illustrationImageIds ?? []) imageIds.add(iid);
    }
    return {
      count: selectedArticleIds.size,
      articleCount: selectedArticleIds.size,
      imageCount: imageIds.size,
    };
  }, [snapshot, mode, selectedSeriesIds, selectedArticleIds]);

  const toggleSeries = (id: string) => {
    setSelectedSeriesIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleArticle = (id: string) => {
    setSelectedArticleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleR18Summary = (id: string) => {
    setExpandedR18((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllFiltered = () => {
    if (!snapshot) return;
    if (mode === 'series' && seriesEntries) {
      setSelectedSeriesIds((prev) => {
        const next = new Set(prev);
        for (const s of seriesEntries.matched) next.add(s.id);
        return next;
      });
    } else if (mode === 'articles' && articleEntries) {
      setSelectedArticleIds((prev) => {
        const next = new Set(prev);
        for (const a of articleEntries.matched) next.add(a.id);
        return next;
      });
    }
  };

  const confirmClearSelected = () => {
    if (mode === 'series') setSelectedSeriesIds(new Set());
    else if (mode === 'articles') setSelectedArticleIds(new Set());
    setClearConfirmOpen(false);
  };

  const triggerExport = () => {
    if (!snapshot || busy) return;
    setDismissedError(null);
    if (mode === 'all') {
      void library.exportAll();
    } else if (mode === 'series') {
      if (selectedSeriesIds.size === 0) return;
      void library.exportSelection({ series: [...selectedSeriesIds] });
    } else if (mode === 'articles') {
      if (selectedArticleIds.size === 0) return;
      void library.exportSelection({ articles: [...selectedArticleIds] });
    }
  };

  const handleModeKeyDown = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    if (!snapshot || busy) return;
    const currentIndex = EXPORT_MODES.findIndex((item) => item.key === mode);
    if (currentIndex === -1) return;
    let nextIndex = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % EXPORT_MODES.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + EXPORT_MODES.length) % EXPORT_MODES.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = EXPORT_MODES.length - 1;
    }
    if (nextIndex !== -1) {
      event.preventDefault();
      const target = EXPORT_MODES[nextIndex];
      if (target) {
        setMode(target.key);
        modeBtnRefs.current[nextIndex]?.focus();
      }
    }
  };

  const suggestedName = snapshot ? suggestExportFileName(snapshot.manifest.name) : 'database.tpr';
  const currentSelectedCount = mode === 'series' ? selectedSeriesIds.size : selectedArticleIds.size;
  const visibleError = library.error && library.error !== dismissedError ? library.error : null;

  const allMatchedSelected =
    mode === 'series'
      ? Boolean(
          seriesEntries &&
            seriesEntries.matched.length > 0 &&
            seriesEntries.matched.every((s) => selectedSeriesIds.has(s.id)),
        )
      : mode === 'articles'
        ? Boolean(
            articleEntries &&
              articleEntries.matched.length > 0 &&
              articleEntries.matched.every((a) => selectedArticleIds.has(a.id)),
          )
        : false;

  const noMatchedItems =
    mode === 'series'
      ? !seriesEntries || seriesEntries.matched.length === 0
      : mode === 'articles'
        ? !articleEntries || articleEntries.matched.length === 0
        : true;

  const matchCountSummary = (() => {
    if (mode === 'series' && seriesEntries) {
      if (searchQueries.series.trim().length > 0) {
        const pinnedNote =
          seriesEntries.pinned.length > 0 ? `（另置顶 ${seriesEntries.pinned.length} 项已选）` : '';
        return `匹配 ${seriesEntries.matched.length} / ${seriesEntries.total} 部系列${pinnedNote}`;
      }
      return `共 ${seriesEntries.total} 部系列 · 已选 ${selectedSeriesIds.size} 项`;
    }
    if (mode === 'articles' && articleEntries) {
      if (searchQueries.articles.trim().length > 0) {
        const pinnedNote =
          articleEntries.pinned.length > 0
            ? `（另置顶 ${articleEntries.pinned.length} 项已选）`
            : '';
        return `匹配 ${articleEntries.matched.length} / ${articleEntries.total} 篇文章${pinnedNote}`;
      }
      return `共 ${articleEntries.total} 篇文章 · 已选 ${selectedArticleIds.size} 项`;
    }
    return '';
  })();

  return (
    <div className="flex flex-col gap-6 pb-20">
      {/* ==================== 一、顶部标题 ==================== */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-[740px]">
          <div className="mb-1.5 flex items-center gap-2.5">
            <span className="tpr-font-mono-num text-[11.5px] font-semibold tracking-wider text-[var(--tpr-meta)] uppercase">
              DATABASE EXPORT
            </span>
            <span className="text-[var(--tpr-border)]" aria-hidden="true">
              ·
            </span>
            <span className="text-[12px] text-[var(--tpr-muted)]">离线归档与精选分享</span>
          </div>
          <h1 className="tpr-font-display m-0 text-[28px] leading-tight font-bold text-[var(--tpr-fg)]">
            导出数据库
          </h1>
          <p className="mt-2 mb-0 text-[14px] text-[var(--tpr-fg-2)]">
            将当前书库打包为 <code className="tpr-inline-code-pill">.tpr</code>{' '}
            文件用于备份或分享给他人；部分导出会自动附带所选作品的关联图片，以及完整的作者与标签表。
          </p>
        </div>
      </div>

      {/* Export Failure Banner */}
      {visibleError ? (
        <div
          className="tpr-status-banner tpr-status-banner--danger flex flex-wrap items-start justify-between gap-4"
          role="alert"
        >
          <div className="flex min-w-0 items-start gap-3">
            <svg
              className="mt-0.5 h-[18px] w-[18px] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <div className="min-w-0">
              <div className="text-[14px] font-semibold">导出失败</div>
              <p className="mt-1 mb-0 text-[13px] opacity-95">{visibleError}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={!snapshot || busy || (mode !== 'all' && currentSelectedCount === 0)}
              onClick={triggerExport}
              className="tpr-btn-ghost min-h-[32px] text-[12.5px]"
            >
              重新导出
            </button>
            <button
              type="button"
              onClick={() => setDismissedError(visibleError)}
              className="tpr-btn-icon-only text-current"
              aria-label="关闭错误提示"
            >
              <svg
                className="h-4 w-4"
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
        </div>
      ) : null}

      {/* Current Library Status Bar OR Empty State */}
      {snapshot ? (
        <section
          className="tpr-paper-card flex flex-wrap items-center justify-between gap-4 px-5 py-4"
          aria-label="当前书库状态"
        >
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[var(--tpr-accent-text)]">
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
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-[12.5px] text-[var(--tpr-muted)]">当前书库：</span>
                <span className="tpr-font-display text-[15px] font-semibold text-[var(--tpr-fg)]">
                  《{snapshot.manifest.name}》
                </span>
                <span className="text-[var(--tpr-border)]" aria-hidden="true">
                  ·
                </span>
                <span className="tpr-font-mono-num text-[13.5px] text-[var(--tpr-fg-2)]">
                  {snapshot.articles.length} 篇文章
                </span>
                <span className="text-[var(--tpr-border)]" aria-hidden="true">
                  ·
                </span>
                <span className="tpr-font-mono-num text-[13.5px] text-[var(--tpr-fg-2)]">
                  {snapshot.series.length} 个系列
                </span>
                <span className="text-[var(--tpr-border)]" aria-hidden="true">
                  ·
                </span>
                <span className="tpr-font-mono-num text-[13.5px] text-[var(--tpr-fg-2)]">
                  {snapshot.images.length} 张图片
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[var(--tpr-muted)]">
                <span className="tpr-font-mono-num">版本 {snapshot.manifest.version}</span>
                <span>更新于 {snapshot.manifest.updatedAt.slice(0, 10)}</span>
                <span className="inline-flex items-center gap-1 text-[var(--tpr-success)]">
                  <svg
                    className="h-[13px] w-[13px]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  </svg>
                  本地索引完整 · 可随时打包
                </span>
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Link to="/editor" className="tpr-btn-ghost no-underline">
              <svg
                className="h-[14px] w-[14px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
              </svg>
              <span>去编辑器整理作品</span>
            </Link>
          </div>
        </section>
      ) : (
        <section
          className="tpr-paper-stage flex flex-wrap items-center justify-between gap-4 p-5"
          aria-label="无书库空态提示"
        >
          <div className="flex min-w-0 max-w-[700px] items-start gap-3.5">
            <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface)] text-[var(--tpr-muted)]">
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
                <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="tpr-font-display text-[16px] font-bold text-[var(--tpr-fg)]">
                  当前尚未载入本地书库，无法导出
                </span>
                <span className="tpr-field-pill">空书库</span>
              </div>
              <p className="mt-1 mb-0 text-[13.5px] text-[var(--tpr-fg-2)]">
                请先前往「导入数据库」导入一份 <code className="tpr-inline-code-pill">.tpr</code>{' '}
                数据库包，或在「编辑器」中新建作品后再执行导出。以下导出选项已暂时禁用。
              </p>
            </div>
          </div>
          <Link to="/import" className="tpr-btn-primary shrink-0 no-underline">
            前往导入书库
          </Link>
        </section>
      )}

      {/* ==================== 一·五、修改数据库名称 ==================== */}
      <section
        className="tpr-paper-card flex flex-col gap-3 px-5 py-4"
        aria-labelledby="db-name-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <label
              id="db-name-heading"
              htmlFor="export-db-name-input"
              className="tpr-font-display m-0 cursor-pointer text-[16px] font-bold text-[var(--tpr-fg)]"
            >
              修改数据库名称
            </label>
            <span
              className={`tpr-field-pill ${
                dbNameSavedFlash
                  ? 'tpr-db-name-pill--saved tpr-count-badge-bump'
                  : dbNameDirty
                    ? 'tpr-db-name-pill--dirty'
                    : ''
              }`}
            >
              {dbNameSavedFlash ? '已保存' : dbNameDirty ? '有未保存更改' : '写入 .tpr 元数据'}
            </span>
          </div>
          <span className="tpr-font-mono-num whitespace-nowrap text-[12px] text-[var(--tpr-muted)]">
            {dbNameInput.length} / {MAX_DB_NAME_LENGTH}
          </span>
        </div>

        <div className="flex flex-col items-stretch gap-2.5 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <input
              ref={dbNameInputRef}
              id="export-db-name-input"
              type="text"
              maxLength={MAX_DB_NAME_LENGTH}
              autoComplete="off"
              disabled={dbNameDisabled}
              value={dbNameInput}
              placeholder="输入数据库名称，例如：东方桃子书库"
              aria-invalid={Boolean(dbNameError)}
              aria-describedby="export-db-name-help export-db-name-error"
              onChange={(event) => {
                const next = event.target.value;
                setDbNameInput(next);
                setDbNameSavedFlash(false);
                if (dbNameError && !validateDbName(next)) {
                  setDbNameError('');
                }
              }}
              onBlur={() => {
                if (dbNameDisabled) return;
                setDbNameError(validateDbName(dbNameInput));
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void commitDbName();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  revertDbName();
                }
              }}
              className={`tpr-paper-input tpr-db-name-input h-[40px] px-3.5 text-[14px] ${
                dbNameError ? 'is-invalid' : ''
              }`}
            />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={dbNameDisabled || !dbNameDirty || Boolean(dbNameValidationError)}
              onClick={() => void commitDbName()}
              className="tpr-btn-primary min-h-[40px] px-4"
            >
              <svg
                className="h-[15px] w-[15px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <span>{renaming ? '保存中…' : '保存名称'}</span>
            </button>
            <button
              type="button"
              disabled={dbNameDisabled || !dbNameDirty}
              onClick={revertDbName}
              className="tpr-btn-ghost min-h-[40px] px-3.5"
            >
              撤销修改
            </button>
          </div>
        </div>

        {dbNameError ? (
          <p
            id="export-db-name-error"
            role="alert"
            className="m-0 flex items-center gap-1.5 text-[12.5px] text-[var(--tpr-danger-fg)]"
          >
            <svg
              className="h-[14px] w-[14px] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <span>{dbNameError}</span>
          </p>
        ) : null}

        <p
          id="export-db-name-help"
          className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]"
        >
          保存后将同步更新当前书库显示名称，并写入本次导出的{' '}
          <code className="tpr-font-mono-num text-[12px]">.tpr</code> 文件名与数据库元信息；按 Enter
          快速保存，按 Esc 撤销未保存修改。
        </p>
      </section>

      {/* ==================== 二、三种导出模式切换（ExportSelection） ==================== */}
      <section aria-labelledby="mode-selector-heading" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2
            id="mode-selector-heading"
            className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]"
          >
            选择导出范围
          </h2>
          <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
            ExportSelection · All / Series / Articles
          </span>
        </div>

        <fieldset
          onKeyDown={handleModeKeyDown}
          className="m-0 grid grid-cols-1 gap-3.5 border-0 p-0 md:grid-cols-3"
        >
          <legend className="sr-only">导出模式</legend>
          {EXPORT_MODES.map((item, idx) => {
            const selected = mode === item.key;
            return (
              <button
                key={item.key}
                ref={(el) => {
                  modeBtnRefs.current[idx] = el;
                }}
                type="button"
                aria-pressed={selected}
                disabled={!snapshot || busy}
                onClick={() => setMode(item.key)}
                className={`tpr-mode-card ${selected ? 'is-selected' : ''}`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="tpr-mode-radio-dot" aria-hidden="true" />
                    <span className="tpr-font-display text-[16px] font-bold text-[var(--tpr-fg)]">
                      {item.title}
                    </span>
                  </div>
                  <span className="tpr-field-pill">{item.badge}</span>
                </div>
                <p className="m-0 text-[13px] leading-relaxed text-[var(--tpr-fg-2)]">
                  {item.desc}
                </p>
              </button>
            );
          })}
        </fieldset>
      </section>

      {/* ==================== 三、模式主内容区 ==================== */}

      {/* 视图 A：全库完整备份（All） */}
      {snapshot && mode === 'all' ? (
        <section
          key="panel-all"
          className="tpr-paper-card tpr-export-panel-enter flex flex-col gap-6 p-6"
          aria-labelledby="all-summary-heading"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--tpr-border-soft)] pb-4">
            <div>
              <h2
                id="all-summary-heading"
                className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
              >
                全库打包清单摘要
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                本次将按当前本地书库快照生成完整{' '}
                <code className="tpr-font-mono-num text-[12px]">.tpr</code> 归档，包含全部 7
                类核心集合与完整性校验。
              </p>
            </div>
            <span className="tpr-field-pill">{suggestedName}</span>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
            {(
              [
                ['文章', snapshot.articles.length, 'articles'],
                ['系列', snapshot.series.length, 'series'],
                ['作者', snapshot.authors.length, 'authors'],
                ['标签', snapshot.tags.length, 'tags'],
                ['图片', snapshot.images.length, 'images'],
                ['精选推荐语', snapshot.featured.length, 'featured'],
                ['鸣谢', snapshot.credits.length, 'credits'],
              ] as const
            ).map(([label, count, code], idx) => (
              <div
                key={code}
                style={{ '--tpr-stagger-index': Math.min(idx, 6) } as CSSProperties}
                className="tpr-export-item-stagger flex flex-col gap-1 rounded-xl border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5"
              >
                <span className="text-[12px] text-[var(--tpr-muted)]">{label}</span>
                <span className="tpr-font-mono-num text-[22px] leading-tight font-bold text-[var(--tpr-fg)]">
                  {count}
                </span>
                <span className="tpr-font-mono-num text-[11px] text-[var(--tpr-muted)]">
                  {code}
                </span>
              </div>
            ))}
          </div>

          <div className="tpr-paper-stage flex flex-wrap items-center justify-between gap-4 p-4">
            <div className="min-w-0 max-w-[640px]">
              <div className="text-[14px] font-semibold text-[var(--tpr-fg)]">整库完整快照导出</div>
              <p className="mt-0.5 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                将连同打包全部作品、关联图片、作者与标签表、精选推荐语及鸣谢名单，适合整库备份与跨设备迁移。
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-3">
              <span className="tpr-font-mono-num hidden text-[12px] text-[var(--tpr-muted)] sm:inline">
                {suggestedName}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={triggerExport}
                className="tpr-btn-primary min-w-[168px]"
              >
                <ExportActionIcon spinning={busy} />
                <span>{busy ? '正在导出打包…' : '导出全库 .tpr'}</span>
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {/* 视图 B：按系列导出（Series）与按文章多选导出（Articles） */}
      {snapshot && mode !== 'all' ? (
        <section
          key={`panel-${mode}`}
          className="tpr-export-panel-enter grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_328px] xl:grid-cols-[minmax(0,1fr)_356px]"
          aria-labelledby="partial-picker-heading"
        >
          {/* Left: Filter & Selection List */}
          <div className="tpr-paper-card flex min-w-0 flex-col overflow-hidden">
            <div className="flex flex-col gap-3.5 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] p-4 sm:p-5">
              <div>
                <h2
                  id="partial-picker-heading"
                  className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]"
                >
                  {mode === 'series' ? '挑选要导出的系列' : '挑选要导出的文章'}
                </h2>
                <p className="mt-0.5 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                  支持空格分隔多关键词 AND
                  过滤（标题、简介、系列名、作者名、标签）；已勾选项即使不匹配当前搜索词也会置顶保留。
                </p>
              </div>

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
                  type="search"
                  disabled={busy}
                  value={activeSearchQuery}
                  onChange={(event) => setActiveSearchQuery(event.target.value)}
                  aria-label={mode === 'series' ? '搜索要导出的系列' : '搜索要导出的文章'}
                  placeholder={
                    mode === 'series'
                      ? '输入关键词筛选系列（空格分隔多条件 AND，例如：秘封 莲子）'
                      : '输入关键词筛选文章（空格分隔多条件 AND，例如：红魔馆 帕秋莉）'
                  }
                  className="tpr-paper-input h-[40px] pr-9 pl-10 text-[13.5px]"
                />
                {activeSearchQuery.length > 0 ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setActiveSearchQuery('')}
                    className="tpr-btn-icon-only absolute right-1.5 h-7 w-7"
                    aria-label="清空搜索关键词"
                    title="清空搜索"
                  >
                    <svg
                      className="h-3.5 w-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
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

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="tpr-font-mono-num text-[12.5px] text-[var(--tpr-muted)]">
                  {matchCountSummary}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || noMatchedItems || allMatchedSelected}
                    onClick={selectAllFiltered}
                    className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                  >
                    全选当前筛选结果
                  </button>
                  <button
                    type="button"
                    disabled={busy || currentSelectedCount === 0}
                    onClick={() => setClearConfirmOpen(true)}
                    className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                  >
                    清空已选
                  </button>
                </div>
              </div>
            </div>

            <div className="flex max-h-[560px] flex-col gap-2.5 overflow-y-auto bg-[var(--tpr-bg)] p-3.5 sm:p-4">
              {mode === 'series' && seriesEntries ? (
                <>
                  {seriesEntries.pinned.length > 0 ? (
                    <>
                      <div className="flex items-center justify-between gap-2 px-1 pt-0.5 pb-1 text-[11.5px] font-semibold text-[var(--tpr-accent-text)]">
                        <span>已选条目（不匹配当前搜索词，已置顶保留以防误忘）</span>
                        <span className="tpr-font-mono-num">{seriesEntries.pinned.length} 项</span>
                      </div>
                      {seriesEntries.pinned.map((series) => {
                        const isR18 = hasR18PlotTag(snapshot, series.plotTagIds);
                        const authorLine = formatAuthorLine(
                          snapshot,
                          series.authorIds,
                          series.translatorIds,
                        );
                        const imageCount = countSeriesImages(snapshot, series);
                        const r18Open = expandedR18.has(series.id);
                        return (
                          <label
                            key={series.id}
                            className={`tpr-pick-row is-pinned ${busy ? 'is-disabled' : ''}`}
                          >
                            <input
                              type="checkbox"
                              checked
                              disabled={busy}
                              onChange={() => toggleSeries(series.id)}
                              className="tpr-checkbox mt-1"
                            />
                            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={
                                    series.status === 'completed'
                                      ? 'tpr-badge-completed'
                                      : 'tpr-badge-ongoing'
                                  }
                                >
                                  {series.status === 'completed' ? '已完结' : '连载中'} · 含{' '}
                                  {series.articleIds.length} 篇
                                </span>
                                {isR18 ? <span className="tpr-badge-r18">R18</span> : null}
                                <span className="tpr-field-pill border-[var(--tpr-accent-border)] text-[var(--tpr-accent-text)]">
                                  已选 · 置顶保留
                                </span>
                                <span className="tpr-font-mono-num ml-auto text-[11.5px] text-[var(--tpr-muted)]">
                                  关联图片 {imageCount} 张
                                </span>
                              </div>
                              <div className="tpr-font-display tpr-truncate text-[15.5px] leading-snug font-bold text-[var(--tpr-fg)]">
                                {series.title}
                              </div>
                              {authorLine ? (
                                <div className="text-[12px] text-[var(--tpr-muted)]">
                                  {authorLine}
                                </div>
                              ) : null}
                              {series.summary ? (
                                isR18 && !r18Open ? (
                                  <button
                                    type="button"
                                    aria-expanded="false"
                                    onClick={(event) => {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      toggleR18Summary(series.id);
                                    }}
                                    className="tpr-r18-summary-toggle"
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
                                    <span>含 R18 分级内容 · 点击展开简介</span>
                                  </button>
                                ) : isR18 ? (
                                  <p className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                                    {series.summary}
                                    <button
                                      type="button"
                                      aria-expanded="true"
                                      onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        toggleR18Summary(series.id);
                                      }}
                                      className="tpr-r18-summary-collapse"
                                    >
                                      收起简介
                                    </button>
                                  </p>
                                ) : (
                                  <p className="tpr-clamp-2 m-0 text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                                    {series.summary}
                                  </p>
                                )
                              ) : null}
                              <PickTagChips
                                snapshot={snapshot}
                                characterTagIds={series.characterTagIds}
                                plotTagIds={series.plotTagIds}
                              />
                            </div>
                          </label>
                        );
                      })}
                      {seriesEntries.matched.length > 0 ? (
                        <div className="my-1 border-t border-[var(--tpr-border)]" />
                      ) : null}
                    </>
                  ) : null}

                  {seriesEntries.matched.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface)] p-8 text-center">
                      <svg
                        className="h-6 w-6 text-[var(--tpr-muted)]"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="11" cy="11" r="7.5" />
                        <path d="M20 20l-3.8-3.8" />
                      </svg>
                      <div className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                        {searchQueries.series.trim()
                          ? `未找到匹配「${searchQueries.series.trim()}」的系列`
                          : '当前书库中暂无系列'}
                      </div>
                      {searchQueries.series.trim() ? (
                        <>
                          <p className="m-0 text-[12.5px] text-[var(--tpr-muted)]">
                            请尝试减少空格分隔的关键词，或清空搜索词查看全部条目。
                          </p>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setActiveSearchQuery('')}
                            className="tpr-btn-ghost mt-1 min-h-[32px] text-[12.5px]"
                          >
                            清空搜索关键词
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : (
                    seriesEntries.matched.map((series) => {
                      const checked = selectedSeriesIds.has(series.id);
                      const isR18 = hasR18PlotTag(snapshot, series.plotTagIds);
                      const authorLine = formatAuthorLine(
                        snapshot,
                        series.authorIds,
                        series.translatorIds,
                      );
                      const imageCount = countSeriesImages(snapshot, series);
                      const r18Open = expandedR18.has(series.id);
                      return (
                        <label
                          key={series.id}
                          className={`tpr-pick-row ${checked ? 'is-checked' : ''} ${
                            busy ? 'is-disabled' : ''
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={busy}
                            onChange={() => toggleSeries(series.id)}
                            className="tpr-checkbox mt-1"
                          />
                          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={
                                  series.status === 'completed'
                                    ? 'tpr-badge-completed'
                                    : 'tpr-badge-ongoing'
                                }
                              >
                                {series.status === 'completed' ? '已完结' : '连载中'} · 含{' '}
                                {series.articleIds.length} 篇
                              </span>
                              {isR18 ? <span className="tpr-badge-r18">R18</span> : null}
                              <span className="tpr-font-mono-num ml-auto text-[11.5px] text-[var(--tpr-muted)]">
                                关联图片 {imageCount} 张
                              </span>
                            </div>
                            <div className="tpr-font-display tpr-truncate text-[15.5px] leading-snug font-bold text-[var(--tpr-fg)]">
                              {series.title}
                            </div>
                            {authorLine ? (
                              <div className="text-[12px] text-[var(--tpr-muted)]">
                                {authorLine}
                              </div>
                            ) : null}
                            {series.summary ? (
                              isR18 && !r18Open ? (
                                <button
                                  type="button"
                                  aria-expanded="false"
                                  onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    toggleR18Summary(series.id);
                                  }}
                                  className="tpr-r18-summary-toggle"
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
                                  <span>含 R18 分级内容 · 点击展开简介</span>
                                </button>
                              ) : isR18 ? (
                                <p className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                                  {series.summary}
                                  <button
                                    type="button"
                                    aria-expanded="true"
                                    onClick={(event) => {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      toggleR18Summary(series.id);
                                    }}
                                    className="tpr-r18-summary-collapse"
                                  >
                                    收起简介
                                  </button>
                                </p>
                              ) : (
                                <p className="tpr-clamp-2 m-0 text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                                  {series.summary}
                                </p>
                              )
                            ) : null}
                            <PickTagChips
                              snapshot={snapshot}
                              characterTagIds={series.characterTagIds}
                              plotTagIds={series.plotTagIds}
                            />
                          </div>
                        </label>
                      );
                    })
                  )}
                </>
              ) : null}

              {mode === 'articles' && articleEntries ? (
                <>
                  {articleEntries.pinned.length > 0 ? (
                    <>
                      <div className="flex items-center justify-between gap-2 px-1 pt-0.5 pb-1 text-[11.5px] font-semibold text-[var(--tpr-accent-text)]">
                        <span>已选条目（不匹配当前搜索词，已置顶保留以防误忘）</span>
                        <span className="tpr-font-mono-num">{articleEntries.pinned.length} 项</span>
                      </div>
                      {articleEntries.pinned.map((article) => {
                        const isR18 = hasR18PlotTag(snapshot, article.plotTagIds);
                        const authorLine = formatAuthorLine(
                          snapshot,
                          article.authorIds,
                          article.translatorIds,
                        );
                        const parentSeries = article.seriesId
                          ? snapshot.maps.series.get(article.seriesId)
                          : undefined;
                        const imageCount = countArticleImages(article);
                        const r18Open = expandedR18.has(article.id);
                        return (
                          <label
                            key={article.id}
                            className={`tpr-pick-row is-pinned ${busy ? 'is-disabled' : ''}`}
                          >
                            <input
                              type="checkbox"
                              checked
                              disabled={busy}
                              onChange={() => toggleArticle(article.id)}
                              className="tpr-checkbox mt-1"
                            />
                            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {parentSeries ? (
                                  <span
                                    className={
                                      parentSeries.status === 'completed'
                                        ? 'tpr-badge-completed'
                                        : 'tpr-badge-ongoing'
                                    }
                                  >
                                    {parentSeries.status === 'completed' ? '已完结' : '连载中'}
                                  </span>
                                ) : (
                                  <span className="tpr-badge-oneshot">短篇</span>
                                )}
                                {isR18 ? <span className="tpr-badge-r18">R18</span> : null}
                                <span className="tpr-field-pill border-[var(--tpr-accent-border)] text-[var(--tpr-accent-text)]">
                                  已选 · 置顶保留
                                </span>
                                <span className="tpr-font-mono-num ml-auto text-[11.5px] text-[var(--tpr-muted)]">
                                  {imageCount} 张图片
                                </span>
                              </div>
                              <div className="tpr-font-display tpr-truncate text-[15.5px] leading-snug font-bold text-[var(--tpr-fg)]">
                                {article.title}
                              </div>
                              {authorLine || parentSeries ? (
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[var(--tpr-muted)]">
                                  {authorLine ? <span>{authorLine}</span> : null}
                                  {parentSeries ? (
                                    <span className="tpr-truncate text-[11.5px]">
                                      所属系列：《{parentSeries.title}》
                                    </span>
                                  ) : null}
                                </div>
                              ) : null}
                              {article.summary ? (
                                isR18 && !r18Open ? (
                                  <button
                                    type="button"
                                    aria-expanded="false"
                                    onClick={(event) => {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      toggleR18Summary(article.id);
                                    }}
                                    className="tpr-r18-summary-toggle"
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
                                    <span>含 R18 分级内容 · 点击展开简介</span>
                                  </button>
                                ) : isR18 ? (
                                  <p className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                                    {article.summary}
                                    <button
                                      type="button"
                                      aria-expanded="true"
                                      onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        toggleR18Summary(article.id);
                                      }}
                                      className="tpr-r18-summary-collapse"
                                    >
                                      收起简介
                                    </button>
                                  </p>
                                ) : (
                                  <p className="tpr-clamp-2 m-0 text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                                    {article.summary}
                                  </p>
                                )
                              ) : null}
                              <PickTagChips
                                snapshot={snapshot}
                                characterTagIds={article.characterTagIds}
                                plotTagIds={article.plotTagIds}
                              />
                            </div>
                          </label>
                        );
                      })}
                      {articleEntries.matched.length > 0 ? (
                        <div className="my-1 border-t border-[var(--tpr-border)]" />
                      ) : null}
                    </>
                  ) : null}

                  {articleEntries.matched.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface)] p-8 text-center">
                      <svg
                        className="h-6 w-6 text-[var(--tpr-muted)]"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="11" cy="11" r="7.5" />
                        <path d="M20 20l-3.8-3.8" />
                      </svg>
                      <div className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                        {searchQueries.articles.trim()
                          ? `未找到匹配「${searchQueries.articles.trim()}」的文章`
                          : '当前书库中暂无文章'}
                      </div>
                      {searchQueries.articles.trim() ? (
                        <>
                          <p className="m-0 text-[12.5px] text-[var(--tpr-muted)]">
                            请尝试减少空格分隔的关键词，或清空搜索词查看全部条目。
                          </p>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setActiveSearchQuery('')}
                            className="tpr-btn-ghost mt-1 min-h-[32px] text-[12.5px]"
                          >
                            清空搜索关键词
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : (
                    articleEntries.matched.map((article) => {
                      const checked = selectedArticleIds.has(article.id);
                      const isR18 = hasR18PlotTag(snapshot, article.plotTagIds);
                      const authorLine = formatAuthorLine(
                        snapshot,
                        article.authorIds,
                        article.translatorIds,
                      );
                      const parentSeries = article.seriesId
                        ? snapshot.maps.series.get(article.seriesId)
                        : undefined;
                      const imageCount = countArticleImages(article);
                      const r18Open = expandedR18.has(article.id);
                      return (
                        <label
                          key={article.id}
                          className={`tpr-pick-row ${checked ? 'is-checked' : ''} ${
                            busy ? 'is-disabled' : ''
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={busy}
                            onChange={() => toggleArticle(article.id)}
                            className="tpr-checkbox mt-1"
                          />
                          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {parentSeries ? (
                                <span
                                  className={
                                    parentSeries.status === 'completed'
                                      ? 'tpr-badge-completed'
                                      : 'tpr-badge-ongoing'
                                  }
                                >
                                  {parentSeries.status === 'completed' ? '已完结' : '连载中'}
                                </span>
                              ) : (
                                <span className="tpr-badge-oneshot">短篇</span>
                              )}
                              {isR18 ? <span className="tpr-badge-r18">R18</span> : null}
                              <span className="tpr-font-mono-num ml-auto text-[11.5px] text-[var(--tpr-muted)]">
                                {imageCount} 张图片
                              </span>
                            </div>
                            <div className="tpr-font-display tpr-truncate text-[15.5px] leading-snug font-bold text-[var(--tpr-fg)]">
                              {article.title}
                            </div>
                            {authorLine || parentSeries ? (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[var(--tpr-muted)]">
                                {authorLine ? <span>{authorLine}</span> : null}
                                {parentSeries ? (
                                  <span className="tpr-truncate text-[11.5px]">
                                    所属系列：《{parentSeries.title}》
                                  </span>
                                ) : null}
                              </div>
                            ) : null}
                            {article.summary ? (
                              isR18 && !r18Open ? (
                                <button
                                  type="button"
                                  aria-expanded="false"
                                  onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    toggleR18Summary(article.id);
                                  }}
                                  className="tpr-r18-summary-toggle"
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
                                  <span>含 R18 分级内容 · 点击展开简介</span>
                                </button>
                              ) : isR18 ? (
                                <p className="m-0 text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                                  {article.summary}
                                  <button
                                    type="button"
                                    aria-expanded="true"
                                    onClick={(event) => {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      toggleR18Summary(article.id);
                                    }}
                                    className="tpr-r18-summary-collapse"
                                  >
                                    收起简介
                                  </button>
                                </p>
                              ) : (
                                <p className="tpr-clamp-2 m-0 text-[12.5px] leading-relaxed text-[var(--tpr-fg-2)]">
                                  {article.summary}
                                </p>
                              )
                            ) : null}
                            <PickTagChips
                              snapshot={snapshot}
                              characterTagIds={article.characterTagIds}
                              plotTagIds={article.plotTagIds}
                            />
                          </div>
                        </label>
                      );
                    })
                  )}
                </>
              ) : null}
            </div>
          </div>

          {/* Right: Sticky Selected Manifest & Packing Summary */}
          <aside
            className="tpr-paper-card flex flex-col overflow-hidden lg:sticky lg:top-4"
            aria-label="已选导出清单与打包摘要"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-5 py-4">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="tpr-font-display tpr-truncate m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                  已选导出清单
                </h3>
                <span
                  key={`${mode}-${currentSelectedCount}`}
                  className="tpr-font-mono-num tpr-count-badge-bump rounded-full bg-[var(--tpr-accent-soft)] px-2 py-0.5 text-[12px] font-semibold text-[var(--tpr-accent-text)]"
                >
                  {currentSelectedCount}
                </span>
              </div>
              <button
                type="button"
                disabled={busy || currentSelectedCount === 0}
                onClick={() => setClearConfirmOpen(true)}
                className="cursor-pointer border-0 bg-transparent p-1 text-[12px] text-[var(--tpr-muted)] transition-colors hover:text-[var(--tpr-accent-text)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                清空
              </button>
            </div>

            <div className="flex max-h-[296px] min-h-[132px] flex-col gap-2 overflow-y-auto bg-[var(--tpr-bg)] p-3.5">
              {currentSelectedCount === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-3 py-6 text-center text-[var(--tpr-muted)]">
                  <svg
                    className="h-[22px] w-[22px] opacity-70"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    <line x1="8" y1="10" x2="16" y2="10" />
                    <line x1="8" y1="14" x2="13" y2="14" />
                  </svg>
                  <div className="text-[13px] font-medium text-[var(--tpr-fg-2)]">已选清单为空</div>
                  <div className="text-[12px]">
                    在左侧勾选{mode === 'series' ? '系列' : '文章'}后，将在此汇总打包范围
                  </div>
                </div>
              ) : mode === 'series' ? (
                [...selectedSeriesIds].map((id) => {
                  const s = snapshot.maps.series.get(id);
                  if (!s) return null;
                  const imgCount = countSeriesImages(snapshot, s);
                  const isR18 = hasR18PlotTag(snapshot, s.plotTagIds);
                  return (
                    <div
                      key={id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div
                          className="tpr-truncate text-[13px] font-semibold text-[var(--tpr-fg)]"
                          title={s.title}
                        >
                          {s.title}
                        </div>
                        <div className="tpr-font-mono-num mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[var(--tpr-muted)]">
                          <span>
                            含 {s.articleIds.length} 篇 · {imgCount} 张图片
                          </span>
                          {isR18 ? (
                            <span className="font-bold text-[var(--tpr-r18-fg)]">R18</span>
                          ) : null}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => toggleSeries(id)}
                        className="tpr-btn-icon-only h-7 w-7 shrink-0"
                        aria-label={`移出《${s.title}》`}
                        title="从清单移出"
                      >
                        <svg
                          className="h-3.5 w-3.5"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <line x1="18" y1="6" x2="6" y2="18" />
                          <line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                      </button>
                    </div>
                  );
                })
              ) : (
                [...selectedArticleIds].map((id) => {
                  const a = snapshot.maps.articles.get(id);
                  if (!a) return null;
                  const imgCount = countArticleImages(a);
                  const isR18 = hasR18PlotTag(snapshot, a.plotTagIds);
                  const kindLabel = a.seriesId ? '系列篇章' : '短篇';
                  return (
                    <div
                      key={id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div
                          className="tpr-truncate text-[13px] font-semibold text-[var(--tpr-fg)]"
                          title={a.title}
                        >
                          {a.title}
                        </div>
                        <div className="tpr-font-mono-num mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[var(--tpr-muted)]">
                          <span>
                            {kindLabel} · {imgCount} 张图片
                          </span>
                          {isR18 ? (
                            <span className="font-bold text-[var(--tpr-r18-fg)]">R18</span>
                          ) : null}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => toggleArticle(id)}
                        className="tpr-btn-icon-only h-7 w-7 shrink-0"
                        aria-label={`移出《${a.title}》`}
                        title="从清单移出"
                      >
                        <svg
                          className="h-3.5 w-3.5"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <line x1="18" y1="6" x2="6" y2="18" />
                          <line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex flex-col gap-3.5 border-t border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] p-4">
              <div className="tpr-paper-stage flex flex-col gap-2 p-3.5">
                <div className="text-[12px] font-semibold text-[var(--tpr-fg)]">本次打包范围</div>
                <div
                  className={`tpr-font-mono-num text-[13.5px] font-semibold ${
                    packingSummary.count === 0
                      ? 'text-[var(--tpr-muted)]'
                      : 'text-[var(--tpr-accent-text)]'
                  }`}
                >
                  {packingSummary.count === 0
                    ? '尚未选择任何条目'
                    : mode === 'series'
                      ? `已选 ${packingSummary.count} 部系列（共含 ${packingSummary.articleCount} 篇文章）`
                      : `已选 ${packingSummary.articleCount} 篇文章`}
                </div>
                <div className="tpr-font-mono-num text-[12.5px] text-[var(--tpr-fg-2)]">
                  {packingSummary.count === 0
                    ? '关联图片：0 张'
                    : `自动连带关联图片：${packingSummary.imageCount} 张`}
                </div>
                <div className="tpr-truncate text-[12px] text-[var(--tpr-muted)]">
                  目标库名：《{snapshot.manifest.name}》
                </div>
                <div className="mt-0.5 flex items-start gap-1.5 border-t border-[var(--tpr-border)] pt-2 text-[12px] leading-relaxed text-[var(--tpr-muted)]">
                  <svg
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--tpr-success)]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <span>
                    自动附带完整作者表（{snapshot.authors.length} 位）与标签表（
                    {snapshot.tags.length} 枚），接收方导入后可直接检索。
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  disabled={busy || currentSelectedCount === 0}
                  onClick={triggerExport}
                  className="tpr-btn-primary w-full"
                >
                  <ExportActionIcon spinning={busy} />
                  <span>
                    {busy ? '正在导出打包…' : `导出选中为 .tpr（共 ${currentSelectedCount} 项）`}
                  </span>
                </button>
                <div className="text-center text-[11.5px] text-[var(--tpr-muted)]">
                  {busy
                    ? '正在打包导出，请勿关闭窗口…'
                    : currentSelectedCount === 0
                      ? '请先在左侧勾选至少 1 项以启用导出'
                      : '点击后将弹出保存位置并开始生成 .tpr 文件'}
                </div>
              </div>
            </div>
          </aside>
        </section>
      ) : null}

      {/* ==================== 清空当前导出配置确认弹窗（Solid Paper Dialog） ==================== */}
      {clearConfirmOpen ? (
        <div className="tpr-dialog-backdrop">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="clear-export-title"
            className="tpr-paper-dialog max-w-[460px]"
          >
            <div className="tpr-paper-dialog-head">
              <h2
                id="clear-export-title"
                className="tpr-font-display m-0 text-[18px] leading-snug font-bold text-[var(--tpr-fg)]"
              >
                确认清空当前导出配置？
              </h2>
              <button
                type="button"
                onClick={() => setClearConfirmOpen(false)}
                className="tpr-paper-dialog-close"
                aria-label="关闭确认弹窗"
              >
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>
            <div className="px-5 py-4 text-[14px] leading-relaxed text-[var(--tpr-fg-2)]">
              当前导出清单已勾选 {currentSelectedCount} 项{mode === 'series' ? '系列' : '文章'}
              ，清空后将重置本次部分导出配置，本地书库文件不会受影响。是否继续？
            </div>
            <div className="flex items-center justify-end gap-2.5 border-t border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-3.5">
              <button
                type="button"
                onClick={() => setClearConfirmOpen(false)}
                className="tpr-btn-ghost min-h-[36px] px-3.5"
              >
                保留配置
              </button>
              <button
                type="button"
                onClick={confirmClearSelected}
                className="tpr-paper-dialog-btn-danger"
              >
                确认清空
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
