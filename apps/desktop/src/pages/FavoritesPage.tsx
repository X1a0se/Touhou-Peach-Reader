import {
  type DBSnapshot,
  FAVORITE_GROUP_NAME_MAX,
  type FavoriteEntry,
  type FavoriteKind,
} from '@tpr/core';
import type { Platform } from '@tpr/platform';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { FavoriteGroupPopover } from '../components/FavoriteGroupPopover.js';
import { WordCount } from '../components/WordCount.js';
import { BookCover } from '../components/work/BookCover.js';
import { DualTagList } from '../components/work/DualTagList.js';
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
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useReading } from '../reading/ReadingProvider.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

type CategoryTab = 'all' | 'article' | 'series';
type GroupFilter = 'all' | 'ungrouped' | string;
type SortKey = 'favorited' | 'lastRead' | 'progress';
type ViewMode = 'card' | 'compact';

interface EnrichedFavorite {
  entry: FavoriteEntry;
  key: string;
  favoritedOrder: number;
  coverUrl: string | null;
  coverAuthor: string;
  creatorsText: string;
  searchCreators: string;
  statusKind: 'oneshot' | 'ongoing' | 'completed';
  chaptersCount: number | undefined;
  wordCountIds: readonly string[];
  progressPct: number;
  lastReadOrder: number;
  currentChapterLabel: string;
}

function enrichFavorite(
  entry: FavoriteEntry,
  favoritedOrder: number,
  snapshot: DBSnapshot | null,
  platform: Platform,
  databaseDir: string | undefined,
  reading: ReturnType<typeof useReading>,
): EnrichedFavorite {
  const key = `${entry.kind}:${entry.id}`;

  if (entry.kind === 'article') {
    const article = snapshot?.maps.articles.get(entry.id);
    const authorIds = article?.authorIds ?? [];
    const translatorIds = article?.translatorIds ?? [];
    const coverUrl = snapshot
      ? resolveCoverUrl(platform, databaseDir, snapshot, article?.coverImageId)
      : null;
    const coverAuthor = snapshot ? firstAuthorName(snapshot, authorIds) : '';
    const creatorsText = snapshot ? formatCreators(snapshot, authorIds, translatorIds) : '';
    const rec = reading.article(entry.id);
    const progressPct = rec ? Math.round(Math.max(0, Math.min(1, rec.progress)) * 100) : 0;
    const lastReadOrder = rec?.lastReadAt ? Date.parse(rec.lastReadAt) || 0 : 0;

    return {
      entry,
      key,
      favoritedOrder,
      coverUrl,
      coverAuthor,
      creatorsText,
      searchCreators: creatorsText,
      statusKind: 'oneshot',
      chaptersCount: undefined,
      wordCountIds: entry.stale ? [] : [entry.id],
      progressPct,
      lastReadOrder,
      currentChapterLabel: '',
    };
  }

  const series = snapshot?.maps.series.get(entry.id);
  const authorIds = series?.authorIds ?? [];
  const translatorIds = series?.translatorIds ?? [];
  const articleIds = series?.articleIds ?? [];
  const coverUrl = snapshot
    ? resolveCoverUrl(platform, databaseDir, snapshot, series?.coverImageId)
    : null;
  const coverAuthor = snapshot ? firstAuthorName(snapshot, authorIds) : '';
  const creatorsText = snapshot ? formatCreators(snapshot, authorIds, translatorIds) : '';

  const seriesRec = reading.series(entry.id);
  let readCount = 0;
  let hasCurrent = false;
  let lastReadOrder = seriesRec?.lastReadAt ? Date.parse(seriesRec.lastReadAt) || 0 : 0;
  for (const id of articleIds) {
    const artRec = reading.article(id);
    if (artRec) {
      const ts = artRec.lastReadAt ? Date.parse(artRec.lastReadAt) || 0 : 0;
      if (ts > lastReadOrder) lastReadOrder = ts;
      if (artRec.progress >= 1) readCount += 1;
      else if (artRec.progress > 0) hasCurrent = true;
    }
  }

  const totalCh = articleIds.length;
  const progressPct =
    totalCh === 0
      ? 0
      : readCount >= totalCh
        ? 100
        : Math.round(((readCount + (hasCurrent ? 0.5 : 0)) / totalCh) * 100);

  let currentChapterLabel = '';
  if (seriesRec?.articleId && snapshot) {
    const chIdx = articleIds.indexOf(seriesRec.articleId);
    const chTitle = snapshot.maps.articles.get(seriesRec.articleId)?.title;
    if (chIdx >= 0 && chTitle) {
      currentChapterLabel = `第 ${chIdx + 1} 话〈${chTitle}〉`;
    } else if (chTitle) {
      currentChapterLabel = chTitle;
    }
  }

  return {
    entry,
    key,
    favoritedOrder,
    coverUrl,
    coverAuthor,
    creatorsText,
    searchCreators: creatorsText,
    statusKind: series?.status === 'completed' ? 'completed' : 'ongoing',
    chaptersCount: totalCh > 0 ? totalCh : undefined,
    wordCountIds: entry.stale ? [] : articleIds,
    progressPct,
    lastReadOrder,
    currentChapterLabel,
  };
}

interface UndoPayload {
  message: string;
  items: { kind: FavoriteKind; id: string }[];
}

export function FavoritesPage() {
  const services = useServices();
  const navigate = useNavigate();
  const { entries, groups, remove, toggle, createGroup, renameGroup, deleteGroup } = useFavorites();
  const { snapshot } = useLibraryContext();
  const reading = useReading();
  const { settings } = useSettingsContext();
  const loaded = services.library.current();

  const [activeTab, setActiveTab] = useState<CategoryTab>('all');
  const [activeGroup, setActiveGroup] = useState<GroupFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [r18Override, setR18Override] = useState<boolean | null>(null);
  const showR18 = r18Override ?? settings.showR18;
  const isR18Overridden = r18Override !== null && r18Override !== settings.showR18;
  const [staleOnly, setStaleOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>('favorited');
  const [viewMode, setViewMode] = useState<ViewMode>('card');
  const [pendingConfirmKey, setPendingConfirmKey] = useState<string | null>(null);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [groupFormError, setGroupFormError] = useState<string | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupName, setEditingGroupName] = useState('');
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string | null>(null);
  const [toast, setToast] = useState<UndoPayload | null>(null);

  const cleanupDialogRef = useRef<HTMLDialogElement>(null);
  const groupDialogRef = useRef<HTMLDialogElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const dialog = cleanupDialogRef.current;
    if (!dialog) return;
    if (cleanupOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [cleanupOpen]);

  useEffect(() => {
    const dialog = groupDialogRef.current;
    if (!dialog) return;
    if (groupDialogOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [groupDialogOpen]);

  useEffect(() => {
    if (
      activeGroup !== 'all' &&
      activeGroup !== 'ungrouped' &&
      !groups.some((group) => group.id === activeGroup)
    ) {
      setActiveGroup('all');
    }
  }, [activeGroup, groups]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showUndoToast = (payload: UndoPayload) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(payload);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 6000);
  };

  const dismissToast = () => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  };

  const allItems = useMemo<EnrichedFavorite[]>(() => {
    const articles = entries.articles.map((entry, idx) =>
      enrichFavorite(
        entry,
        entries.articles.length - idx,
        snapshot,
        services.platform,
        loaded?.dir,
        reading,
      ),
    );
    const series = entries.series.map((entry, idx) =>
      enrichFavorite(
        entry,
        entries.series.length - idx,
        snapshot,
        services.platform,
        loaded?.dir,
        reading,
      ),
    );
    return [...articles, ...series];
  }, [entries, snapshot, services.platform, loaded?.dir, reading]);

  const totalCount = allItems.length;
  const allArticlesTotal = entries.articles.length;
  const allSeriesTotal = entries.series.length;
  const staleItems = useMemo(() => allItems.filter((item) => item.entry.stale), [allItems]);
  const staleCount = staleItems.length;
  const r18HiddenCount = useMemo(
    () => allItems.filter((item) => item.entry.r18).length,
    [allItems],
  );

  // Auto-disable staleOnly if no stale items remain
  useEffect(() => {
    if (staleCount === 0 && staleOnly) setStaleOnly(false);
  }, [staleCount, staleOnly]);

  const groupNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of groups) map.set(group.id, group.name);
    return map;
  }, [groups]);

  const ungroupedCount = useMemo(
    () => allItems.filter((item) => item.entry.groupIds.length === 0).length,
    [allItems],
  );

  const visibleForTabs = useMemo(
    () =>
      allItems.filter((item) => {
        if (!showR18 && item.entry.r18) return false;
        if (activeGroup === 'ungrouped' && item.entry.groupIds.length > 0) return false;
        if (
          activeGroup !== 'all' &&
          activeGroup !== 'ungrouped' &&
          !item.entry.groupIds.includes(activeGroup)
        ) {
          return false;
        }
        return true;
      }),
    [allItems, showR18, activeGroup],
  );
  const tabArticleCount = useMemo(
    () => visibleForTabs.filter((i) => i.entry.kind === 'article').length,
    [visibleForTabs],
  );
  const tabSeriesCount = useMemo(
    () => visibleForTabs.filter((i) => i.entry.kind === 'series').length,
    [visibleForTabs],
  );

  const filterList = (ignoreR18: boolean): EnrichedFavorite[] => {
    const q = keyword.trim().replace(/^#/, '').toLowerCase();
    const list = allItems.filter((item) => {
      if (!ignoreR18 && !showR18 && item.entry.r18) return false;
      if (activeGroup === 'ungrouped' && item.entry.groupIds.length > 0) return false;
      if (
        activeGroup !== 'all' &&
        activeGroup !== 'ungrouped' &&
        !item.entry.groupIds.includes(activeGroup)
      ) {
        return false;
      }
      if (activeTab === 'article' && item.entry.kind !== 'article') return false;
      if (activeTab === 'series' && item.entry.kind !== 'series') return false;
      if (staleOnly && !item.entry.stale) return false;
      if (q) {
        const haystack = [
          item.entry.title,
          item.searchCreators,
          item.entry.summary,
          ...item.entry.tags.map((t) => t.name),
          ...item.entry.groupIds.map((gid) => groupNameMap.get(gid) ?? ''),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'lastRead') return b.lastReadOrder - a.lastReadOrder;
      if (sortBy === 'progress') return b.progressPct - a.progressPct;
      return b.favoritedOrder - a.favoritedOrder;
    });
    return list;
  };

  const filtered = filterList(false);
  const wouldMatchWithR18 = !showR18 && filtered.length === 0 && filterList(true).length > 0;

  const hasActiveFilters =
    keyword.trim().length > 0 || staleOnly || isR18Overridden || activeGroup !== 'all';

  const resetFilters = () => {
    setKeyword('');
    setStaleOnly(false);
    setR18Override(null);
    setActiveTab('all');
    setActiveGroup('all');
  };

  const handleCreateGroup = async () => {
    setGroupFormError(null);
    try {
      const created = await createGroup(newGroupName);
      setNewGroupName('');
      showUndoToast({ message: `已创建分组「${created.name}」`, items: [] });
    } catch (cause) {
      setGroupFormError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const handleRenameGroup = async (groupId: string) => {
    setGroupFormError(null);
    try {
      const updated = await renameGroup(groupId, editingGroupName);
      setEditingGroupId(null);
      setEditingGroupName('');
      showUndoToast({ message: `已重命名为「${updated.name}」`, items: [] });
    } catch (cause) {
      setGroupFormError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const handleDeleteGroup = async (groupId: string, groupName: string) => {
    setGroupFormError(null);
    setConfirmDeleteGroupId(null);
    await deleteGroup(groupId);
    if (activeGroup === groupId) setActiveGroup('all');
    showUndoToast({ message: `已删除分组「${groupName}」（已收藏作品不受影响）`, items: [] });
  };

  const handleRemoveSingle = async (item: EnrichedFavorite) => {
    setPendingConfirmKey(null);
    await remove(item.entry.kind, item.entry.id);
    showUndoToast({
      message: `已从收藏夹移除《${item.entry.title}》`,
      items: [{ kind: item.entry.kind, id: item.entry.id }],
    });
  };

  const handleCleanupStale = async () => {
    setCleanupOpen(false);
    const toRemove = staleItems.map((i) => ({ kind: i.entry.kind, id: i.entry.id }));
    if (toRemove.length === 0) return;
    for (const target of toRemove) {
      await remove(target.kind, target.id);
    }
    setStaleOnly(false);
    showUndoToast({
      message: `已清理 ${toRemove.length} 项失效收藏`,
      items: toRemove,
    });
  };

  const handleUndo = async () => {
    if (!toast) return;
    const itemsToRestore = [...toast.items];
    dismissToast();
    for (const target of itemsToRestore) {
      await toggle(target.kind, target.id, { promptGroup: false });
    }
  };

  const renderProgressInfo = (item: EnrichedFavorite) => {
    const isStale = item.entry.stale;
    let label = '未读';
    let sub = item.entry.kind === 'series' ? '尚未开始阅读本系列' : '尚未开始阅读';
    let ctaText = '开始阅读';
    let fillClass = '';

    if (item.progressPct >= 100) {
      label = '已读完';
      sub = '已完成全篇阅读';
      ctaText = '重新阅读';
      fillClass = ' is-done';
    } else if (item.progressPct > 0) {
      label = `进度 ${item.progressPct}%`;
      sub = item.currentChapterLabel ? `上次读至：${item.currentChapterLabel}` : '可从上次位置续读';
      ctaText = '继续阅读';
    }

    if (isStale) {
      fillClass = ' is-stale';
      if (item.progressPct > 0) {
        label = `历史进度 ${item.progressPct}%`;
        sub = item.currentChapterLabel || '书库变更前的阅读记录';
      } else {
        label = '快照保留';
        sub = '当前数据库中已无此作品 ID';
      }
    }

    return { label, sub, ctaText, fillClass };
  };

  const dbDisplayName = snapshot?.manifest.name ?? '未打开数据库';

  return (
    <div className="flex flex-col gap-5">
      {/* ==================== 一、页面标题、统计与失效提醒 ==================== */}
      <section aria-labelledby="favoritesHeading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <p className="tpr-font-mono-num m-0 text-[11.5px] font-semibold tracking-[0.12em] uppercase text-[var(--tpr-meta)]">
              本地持久化书签 · LOCAL FAVORITES
            </p>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-3">
              <h1
                id="favoritesHeading"
                className="tpr-font-display m-0 text-[28px] font-bold leading-tight text-[var(--tpr-fg)]"
              >
                收藏夹
              </h1>
              <p className="tpr-font-mono-num m-0 text-[13.5px] text-[var(--tpr-fg-2)]">
                共收藏 {totalCount} 项 · 文章 {allArticlesTotal} / 系列 {allSeriesTotal}
                {staleCount > 0 ? ` · 失效 ${staleCount}` : ''}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 text-[12px] text-[var(--tpr-muted)]">
            <span
              className="tpr-font-mono-num inline-flex items-center gap-1.5 rounded-md border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-2.5 py-1"
              title="收藏保存在 user/{databaseId}.json，不随数据库导出"
            >
              <svg
                className="h-[13px] w-[13px] shrink-0 text-[var(--tpr-muted)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <ellipse cx="12" cy="5" rx="9" ry="3" />
                <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5" />
                <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3" />
              </svg>
              <span>当前书库：{dbDisplayName}</span>
            </span>
          </div>
        </div>

        {/* Stale Favorites Notice Banner */}
        {staleCount > 0 ? (
          <div className="tpr-stale-notice-banner flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <svg
                className="mt-0.5 h-[17px] w-[17px] shrink-0 text-[var(--tpr-warn)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <div className="min-w-0">
                <p className="m-0 text-[13.5px] font-semibold leading-snug text-[var(--tpr-fg)]">
                  有 {staleCount} 项收藏在当前书库中未找到（已保留快照）
                </p>
                <p className="mt-0.5 mb-0 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]">
                  收藏保存在{' '}
                  <span className="tpr-inline-code-pill">user/{'{databaseId}'}.json</span>
                  ，不随数据库导出；失效条目暂无法打开阅读，您可按需单独或批量清理。
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                className="tpr-btn-ghost min-h-[32px] px-3 text-[12.5px]"
                onClick={() => setStaleOnly((prev) => !prev)}
              >
                {staleOnly ? '查看全部收藏' : '仅看失效条目'}
              </button>
              <button
                type="button"
                className="tpr-btn-danger-outline min-h-[32px] px-3 text-[12.5px]"
                onClick={() => setCleanupOpen(true)}
              >
                <svg
                  className="h-[14px] w-[14px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.85"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                  <path d="M10 11v6" />
                  <path d="M14 11v6" />
                  <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                </svg>
                <span>一键清理失效收藏</span>
              </button>
            </div>
          </div>
        ) : null}

        {/* Primary Category Tabs (全部 / 文章 / 系列) + Stale Filter Shortcut */}
        <div className="tpr-editorial-tabs-bar">
          <div className="tpr-editorial-tabs" role="tablist" aria-label="收藏分类切换">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'all'}
              className={`tpr-editorial-tab ${activeTab === 'all' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('all')}
            >
              <span>全部</span>
              <span className="tpr-editorial-tab-count">{visibleForTabs.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'article'}
              className={`tpr-editorial-tab ${activeTab === 'article' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('article')}
            >
              <span>文章</span>
              <span className="tpr-editorial-tab-count">{tabArticleCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'series'}
              className={`tpr-editorial-tab ${activeTab === 'series' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('series')}
            >
              <span>系列</span>
              <span className="tpr-editorial-tab-count">{tabSeriesCount}</span>
            </button>
          </div>

          {staleCount > 0 ? (
            <div className="flex items-center gap-2 pb-2">
              <button
                type="button"
                aria-pressed={staleOnly}
                className={`tpr-filter-toggle ${staleOnly ? 'is-stale-active' : ''}`}
                title="仅筛选当前书库中已失效的收藏快照"
                onClick={() => setStaleOnly((prev) => !prev)}
              >
                <span className="tpr-filter-toggle-dot" aria-hidden="true" />
                <span>仅看失效条目</span>
                <span className="tpr-font-mono-num text-[11.5px] opacity-85">{staleCount}</span>
              </button>
            </div>
          ) : null}
        </div>

        {/* Custom Favorite Groups Filter Bar (全部 / 未分组 / 自定义分组) */}
        <section
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3.5 py-2.5"
          aria-label="自定义收藏分组筛选"
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[12px] font-medium text-[var(--tpr-muted)]">书单分组</span>
            <button
              type="button"
              aria-pressed={activeGroup === 'all'}
              onClick={() => setActiveGroup('all')}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                activeGroup === 'all'
                  ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                  : 'border-[var(--tpr-border)] bg-[var(--tpr-bg)] text-[var(--tpr-fg-2)] hover:bg-[var(--tpr-surface-hover)] hover:text-[var(--tpr-fg)]'
              }`}
            >
              <span>全部</span>
              <span className="tpr-font-mono-num text-[11px] opacity-80">{totalCount}</span>
            </button>
            <button
              type="button"
              aria-pressed={activeGroup === 'ungrouped'}
              onClick={() => setActiveGroup('ungrouped')}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                activeGroup === 'ungrouped'
                  ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                  : 'border-[var(--tpr-border)] bg-[var(--tpr-bg)] text-[var(--tpr-fg-2)] hover:bg-[var(--tpr-surface-hover)] hover:text-[var(--tpr-fg)]'
              }`}
            >
              <span>未分组</span>
              <span className="tpr-font-mono-num text-[11px] opacity-80">{ungroupedCount}</span>
            </button>
            {groups.map((group) => {
              const count = group.articles.length + group.series.length;
              const isSelected = activeGroup === group.id;
              return (
                <button
                  key={group.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setActiveGroup(group.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    isSelected
                      ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                      : 'border-[var(--tpr-border)] bg-[var(--tpr-bg)] text-[var(--tpr-fg-2)] hover:bg-[var(--tpr-surface-hover)] hover:text-[var(--tpr-fg)]'
                  }`}
                >
                  <span>{group.name}</span>
                  <span className="tpr-font-mono-num text-[11px] opacity-80">{count}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              setGroupFormError(null);
              setEditingGroupId(null);
              setConfirmDeleteGroupId(null);
              setGroupDialogOpen(true);
            }}
            className="tpr-btn-ghost min-h-[30px] shrink-0 px-2.5 text-[12px]"
          >
            <svg
              className="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              <line x1="12" y1="11" x2="12" y2="17" />
              <line x1="9" y1="14" x2="15" y2="14" />
            </svg>
            <span>{groups.length > 0 ? '管理分组' : '新建分组'}</span>
          </button>
        </section>

        {/* Secondary Filter Control Bar: Keyword + R18 + Sort + View Mode */}
        {totalCount > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-[240px] flex-1 flex-wrap items-center gap-2.5">
              <div className="relative w-full max-w-[340px]">
                <label htmlFor="favQuickFilter" className="sr-only">
                  按关键词、作者、译者或标签筛选收藏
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
                  id="favQuickFilter"
                  type="text"
                  autoComplete="off"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="快速过滤标题、作者、译者或标签…"
                  className="h-[34px] w-full rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface)] pr-7 pl-8 text-[13px] text-[var(--tpr-fg)] placeholder:text-[var(--tpr-muted)] focus:border-[var(--tpr-accent)] focus:outline-none"
                />
                {keyword ? (
                  <button
                    type="button"
                    aria-label="清空关键词过滤"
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
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              <button
                type="button"
                className={`tpr-filter-toggle ${showR18 ? 'is-active' : ''}`}
                aria-pressed={showR18}
                title={`全局设置：${settings.showR18 ? '默认显示 R-18' : '默认隐藏 R-18'}；点击可本次临时覆盖`}
                onClick={() => {
                  const next = !showR18;
                  setR18Override(next === settings.showR18 ? null : next);
                }}
              >
                <span className="tpr-filter-toggle-dot" aria-hidden="true" />
                <span>
                  {isR18Overridden
                    ? showR18
                      ? '显示 R-18（本次）'
                      : `已隐藏 R-18（本次 · ${r18HiddenCount}）`
                    : showR18
                      ? '显示 R-18'
                      : `已隐藏 R-18（全局 · ${r18HiddenCount}）`}
                </span>
              </button>

              <div className="relative inline-flex items-center">
                <label htmlFor="favSortSelect" className="sr-only">
                  排序方式
                </label>
                <select
                  id="favSortSelect"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  className="tpr-paper-select min-h-[34px] text-[12.5px]"
                >
                  <option value="favorited">按收藏时间</option>
                  <option value="lastRead">按最近阅读</option>
                  <option value="progress">按阅读进度</option>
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

              <fieldset className="tpr-view-switcher m-0" aria-label="切换收藏展示视图">
                <button
                  type="button"
                  aria-pressed={viewMode === 'card'}
                  className={`tpr-view-switch-btn ${viewMode === 'card' ? 'is-active' : ''}`}
                  title="卡片视图"
                  onClick={() => setViewMode('card')}
                >
                  <svg
                    className="h-[14px] w-[14px] shrink-0"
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
                  <span>卡片</span>
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === 'compact'}
                  className={`tpr-view-switch-btn ${viewMode === 'compact' ? 'is-active' : ''}`}
                  title="紧凑列表视图"
                  onClick={() => setViewMode('compact')}
                >
                  <svg
                    className="h-[14px] w-[14px] shrink-0"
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
                    <line x1="3" y1="6" x2="4" y2="6" />
                    <line x1="3" y1="12" x2="4" y2="12" />
                    <line x1="3" y1="18" x2="4" y2="18" />
                  </svg>
                  <span>列表</span>
                </button>
              </fieldset>
            </div>
          </div>
        ) : null}

        {/* Active Filter Pills Row */}
        {hasActiveFilters ? (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {activeGroup !== 'all' ? (
                <span className="tpr-active-pill">
                  <span>
                    分组：
                    {activeGroup === 'ungrouped'
                      ? '未分组'
                      : (groupNameMap.get(activeGroup) ?? activeGroup)}
                  </span>
                  <button
                    type="button"
                    className="tpr-active-pill-remove"
                    aria-label="清除分组筛选"
                    onClick={() => setActiveGroup('all')}
                  >
                    ×
                  </button>
                </span>
              ) : null}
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
              {staleOnly ? (
                <span className="tpr-active-pill">
                  <span>仅看失效条目</span>
                  <button
                    type="button"
                    className="tpr-active-pill-remove"
                    aria-label="移除失效筛选"
                    onClick={() => setStaleOnly(false)}
                  >
                    ×
                  </button>
                </span>
              ) : null}
              {isR18Overridden ? (
                <span className="tpr-active-pill">
                  <span>{showR18 ? '本次临时显示 R-18' : '本次临时隐藏 R-18'}</span>
                  <button
                    type="button"
                    className="tpr-active-pill-remove"
                    aria-label="恢复全局 R-18 设置"
                    onClick={() => setR18Override(null)}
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
              重置筛选
            </button>
          </div>
        ) : null}
      </section>

      {/* ==================== 二、收藏内容区 ==================== */}
      <section aria-live="polite" className="flex flex-col gap-4">
        {totalCount === 0 ? (
          /* Empty State B: No favorites at all */
          <div className="tpr-paper-card flex flex-col items-center gap-3.5 px-6 py-14 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[var(--tpr-accent-text)]">
              <svg
                className="h-[26px] w-[26px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                <line x1="12" y1="8" x2="12" y2="14" />
                <line x1="9" y1="11" x2="15" y2="11" />
              </svg>
            </div>
            <div className="max-w-[460px]">
              <h2 className="tpr-font-display m-0 text-[21px] font-bold text-[var(--tpr-fg)]">
                尚未收藏任何作品
              </h2>
              <p className="mt-2 mb-0 text-[13.5px] leading-relaxed text-[var(--tpr-muted)]">
                在首页抽卡、文章库或阅读器中点击收藏，喜爱的短篇与长篇系列将独立保存在本机，即使日后更新{' '}
                <span className="tpr-font-mono-num">.tpr</span> 书库也不会丢失。
              </p>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
              <Link to="/" className="tpr-btn-primary min-h-[36px] px-4 text-[13px]">
                前往首页抽卡
              </Link>
              <Link
                to="/articles"
                className="tpr-btn-secondary-accent min-h-[36px] px-4 text-[13px]"
              >
                浏览文章库
              </Link>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          /* Empty State A: No matching items under current filters */
          <div className="tpr-paper-card flex flex-col items-center gap-3 px-6 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[var(--tpr-muted)]">
              <svg
                className="h-[22px] w-[22px]"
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
            <div className="max-w-[420px]">
              <h2 className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]">
                当前筛选条件下没有匹配的收藏
              </h2>
              <p className="mt-1.5 mb-0 text-[13.5px] text-[var(--tpr-muted)]">
                {wouldMatchWithR18
                  ? '当前有符合条件的 R-18 收藏被隐藏，您可以开启 R-18 显示或重置其他筛选条件。'
                  : '请尝试更换关键词、切换「全部 / 文章 / 系列」分类，或清除当前筛选条件。'}
              </p>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={resetFilters}
                className="tpr-btn-primary min-h-[36px] px-4 text-[13px]"
              >
                重置筛选条件
              </button>
              {wouldMatchWithR18 ? (
                <button
                  type="button"
                  onClick={() => setR18Override(settings.showR18 ? null : true)}
                  className="tpr-btn-secondary-accent min-h-[36px] px-4 text-[13px]"
                >
                  临时显示 R-18 收藏
                </button>
              ) : null}
            </div>
          </div>
        ) : viewMode === 'card' ? (
          <div className="tpr-fav-grid">
            {filtered.map((item) => {
              const isStale = item.entry.stale;
              const isConfirming = pendingConfirmKey === item.key;
              const progress = renderProgressInfo(item);
              const to = item.entry.to;

              return (
                <article
                  key={item.key}
                  tabIndex={isStale || !to ? undefined : 0}
                  aria-label={
                    isStale ? `失效收藏：${item.entry.title}` : `阅读作品：${item.entry.title}`
                  }
                  className={`tpr-fav-card ${isStale ? 'tpr-fav-card--stale' : ''}`}
                  onClick={(e) => {
                    if (isStale || !to) return;
                    if (!shouldTriggerCardClick(e)) return;
                    void navigate(to);
                  }}
                  onKeyDown={(e) => {
                    if (isStale || !to) return;
                    handleCardKeyDown(e, () => void navigate(to));
                  }}
                >
                  <div className="flex items-start gap-3.5 p-4 pb-3.5">
                    <BookCover
                      title={item.entry.title}
                      author={item.coverAuthor}
                      isSeries={item.entry.kind === 'series'}
                      r18={item.entry.r18}
                      coverUrl={item.coverUrl}
                      size="md"
                    />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isStale ? (
                          <span className="tpr-badge-stale-warn">
                            <svg
                              className="h-3 w-3 shrink-0"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.1"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <circle cx="12" cy="12" r="9" />
                              <line x1="12" y1="8" x2="12" y2="12" />
                              <line x1="12" y1="16" x2="12.01" y2="16" />
                            </svg>
                            <span>当前库中未找到</span>
                          </span>
                        ) : null}
                        <WorkStatusBadge
                          kind={item.statusKind}
                          chapters={item.chaptersCount}
                          r18={item.entry.r18}
                          compact
                        />
                      </div>

                      <h2 className="tpr-fav-card-title tpr-font-display tpr-clamp-2 mt-2 mb-0 text-[17px] font-bold leading-snug text-[var(--tpr-fg)]">
                        {isStale || !to ? (
                          item.entry.title
                        ) : (
                          <Link
                            to={to}
                            onClick={(e) => e.stopPropagation()}
                            className="text-inherit no-underline transition-colors hover:text-[var(--tpr-accent-text)]"
                          >
                            {item.entry.title}
                          </Link>
                        )}
                      </h2>

                      {!isStale ? (
                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12.5px] text-[var(--tpr-muted)]">
                          {item.creatorsText ? <span>{item.creatorsText}</span> : null}
                          <WordCount ids={item.wordCountIds} className="tpr-font-mono-num" />
                        </div>
                      ) : null}

                      <div className="mt-2">
                        {isStale ? (
                          <p className="m-0 text-[13px] leading-relaxed text-[var(--tpr-stale-fg)]">
                            目标已从当前数据库中删除，可移出收藏夹。
                          </p>
                        ) : (
                          <R18Summary summary={item.entry.summary} r18={item.entry.r18} />
                        )}
                      </div>

                      {item.entry.tags.length > 0 ? (
                        <div className="mt-3">
                          <DualTagList tags={item.entry.tags} maxVisible={5} />
                        </div>
                      ) : null}

                      {item.entry.groupIds.length > 0 ? (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {item.entry.groupIds.map((gid) => {
                            const name = groupNameMap.get(gid);
                            if (!name) return null;
                            return (
                              <button
                                key={gid}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveGroup(gid);
                                }}
                                className="inline-flex items-center gap-1 rounded border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--tpr-accent-text)] transition-colors hover:border-[var(--tpr-accent)]"
                                title={`仅查看分组「${name}」`}
                              >
                                <span>{name}</span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {/* Bottom Reading Progress & Management Bar */}
                  <div
                    className={`flex flex-wrap items-center justify-between gap-3 border-t border-[var(--tpr-border-soft)] px-4 py-3 ${
                      isStale ? 'bg-transparent' : 'bg-[var(--tpr-bg)]'
                    }`}
                  >
                    <div className="min-w-[160px] flex-1">
                      <div className="flex items-center justify-between gap-2 text-[12px]">
                        <span
                          className={`whitespace-nowrap font-medium ${
                            item.progressPct >= 100 && !isStale
                              ? 'text-[var(--tpr-success)]'
                              : 'text-[var(--tpr-fg-2)]'
                          }`}
                        >
                          {progress.label}
                        </span>
                        <span
                          className="tpr-truncate text-right text-[var(--tpr-muted)]"
                          title={progress.sub}
                        >
                          {progress.sub}
                        </span>
                      </div>
                      <div
                        className="tpr-progress-track mt-1.5"
                        style={{ height: '5px' }}
                        role="progressbar"
                        aria-valuenow={item.progressPct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`阅读进度 ${item.progressPct}%`}
                      >
                        <div
                          className={`tpr-progress-fill${progress.fillClass}`}
                          style={{ width: `${item.progressPct}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {isStale ? (
                        <>
                          <button
                            type="button"
                            disabled
                            aria-disabled="true"
                            className="tpr-btn-disabled-read"
                            title="当前书库中未找到此作品，无法打开阅读"
                          >
                            <span>无法打开</span>
                          </button>
                          <button
                            type="button"
                            className="tpr-btn-danger-outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleRemoveSingle(item);
                            }}
                          >
                            <span>移除此收藏</span>
                          </button>
                        </>
                      ) : isConfirming ? (
                        <>
                          <button
                            type="button"
                            className="tpr-btn-danger-solid min-h-[34px] px-3 text-[12.5px]"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleRemoveSingle(item);
                            }}
                          >
                            确认取消
                          </button>
                          <button
                            type="button"
                            className="tpr-btn-ghost min-h-[34px] px-2.5 text-[12.5px]"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingConfirmKey(null);
                            }}
                          >
                            保留
                          </button>
                        </>
                      ) : (
                        <>
                          <FavoriteGroupPopover
                            kind={item.entry.kind}
                            id={item.entry.id}
                            variant="compact"
                            onNotify={(message) => showUndoToast({ message, items: [] })}
                          />
                          <button
                            type="button"
                            className="tpr-btn-subtle-remove"
                            title="从收藏夹移除此作品"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingConfirmKey(item.key);
                            }}
                          >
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
                              <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                              <line x1="9" y1="10" x2="15" y2="10" />
                            </svg>
                            <span>取消收藏</span>
                          </button>
                          {to ? (
                            <Link
                              to={to}
                              onClick={(e) => e.stopPropagation()}
                              className="tpr-btn-primary min-h-[36px] px-3.5 text-[13px]"
                            >
                              <span>{progress.ctaText}</span>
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
                                <polyline points="9 18 15 12 9 6" />
                              </svg>
                            </Link>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          /* Compact List View */
          <div className="tpr-fav-list">
            {filtered.map((item) => {
              const isStale = item.entry.stale;
              const isConfirming = pendingConfirmKey === item.key;
              const progress = renderProgressInfo(item);
              const to = item.entry.to;

              return (
                <article
                  key={item.key}
                  tabIndex={isStale || !to ? undefined : 0}
                  aria-label={
                    isStale ? `失效收藏：${item.entry.title}` : `阅读作品：${item.entry.title}`
                  }
                  className={`tpr-fav-row ${isStale ? 'tpr-fav-row--stale' : ''}`}
                  onClick={(e) => {
                    if (isStale || !to) return;
                    if (!shouldTriggerCardClick(e)) return;
                    void navigate(to);
                  }}
                  onKeyDown={(e) => {
                    if (isStale || !to) return;
                    handleCardKeyDown(e, () => void navigate(to));
                  }}
                >
                  <BookCover
                    title={item.entry.title}
                    author={item.coverAuthor}
                    isSeries={item.entry.kind === 'series'}
                    r18={item.entry.r18}
                    coverUrl={item.coverUrl}
                    size="xs"
                  />

                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      {isStale ? (
                        <span className="tpr-badge-stale-warn">当前库中未找到</span>
                      ) : null}
                      <WorkStatusBadge
                        kind={item.statusKind}
                        chapters={item.chaptersCount}
                        r18={item.entry.r18}
                        compact
                      />
                      <h2 className="tpr-fav-row-title tpr-font-display tpr-truncate m-0 min-w-0 flex-1 text-[15.5px] font-bold leading-snug text-[var(--tpr-fg)]">
                        {isStale || !to ? (
                          <span title={item.entry.title}>{item.entry.title}</span>
                        ) : (
                          <Link
                            to={to}
                            onClick={(e) => e.stopPropagation()}
                            title={item.entry.title}
                            className="text-inherit no-underline transition-colors hover:text-[var(--tpr-accent-text)]"
                          >
                            {item.entry.title}
                          </Link>
                        )}
                      </h2>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--tpr-muted)]">
                      {item.creatorsText ? <span>{item.creatorsText}</span> : null}
                      {!isStale ? (
                        <WordCount ids={item.wordCountIds} className="tpr-font-mono-num" />
                      ) : null}
                      {item.entry.tags.length > 0 ? (
                        <>
                          <span className="select-none text-[var(--tpr-border)]" aria-hidden="true">
                            |
                          </span>
                          <DualTagList tags={item.entry.tags} maxVisible={3} />
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="tpr-fav-row-progress">
                    <div className="flex items-center justify-between gap-2 text-[11.5px]">
                      <span
                        className={`whitespace-nowrap font-medium ${
                          item.progressPct >= 100 && !isStale
                            ? 'text-[var(--tpr-success)]'
                            : 'text-[var(--tpr-fg-2)]'
                        }`}
                      >
                        {progress.label}
                      </span>
                      <span
                        className="tpr-truncate text-right text-[var(--tpr-muted)]"
                        title={progress.sub}
                      >
                        {progress.sub}
                      </span>
                    </div>
                    <div
                      className="tpr-progress-track mt-1.5"
                      style={{ height: '4px' }}
                      role="progressbar"
                      aria-valuenow={item.progressPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`阅读进度 ${item.progressPct}%`}
                    >
                      <div
                        className={`tpr-progress-fill${progress.fillClass}`}
                        style={{ width: `${item.progressPct}%` }}
                      />
                    </div>
                  </div>

                  <div className="tpr-fav-row-actions">
                    {isStale ? (
                      <>
                        <button
                          type="button"
                          disabled
                          aria-disabled="true"
                          className="tpr-btn-disabled-read min-h-[32px] px-2.5 text-[12.5px]"
                        >
                          无法打开
                        </button>
                        <button
                          type="button"
                          className="tpr-btn-danger-outline min-h-[32px] px-2.5 text-[12.5px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRemoveSingle(item);
                          }}
                        >
                          移除
                        </button>
                      </>
                    ) : isConfirming ? (
                      <>
                        <button
                          type="button"
                          className="tpr-btn-danger-solid min-h-[32px] px-2.5 text-[12.5px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRemoveSingle(item);
                          }}
                        >
                          确认取消
                        </button>
                        <button
                          type="button"
                          className="tpr-btn-ghost min-h-[32px] px-2.5 text-[12.5px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingConfirmKey(null);
                          }}
                        >
                          保留
                        </button>
                      </>
                    ) : (
                      <>
                        <FavoriteGroupPopover
                          kind={item.entry.kind}
                          id={item.entry.id}
                          variant="compact"
                          onNotify={(message) => showUndoToast({ message, items: [] })}
                        />
                        <button
                          type="button"
                          className="tpr-btn-subtle-remove min-h-[32px] px-2.5 text-[12.5px]"
                          title="取消收藏"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingConfirmKey(item.key);
                          }}
                        >
                          取消
                        </button>
                        {to ? (
                          <Link
                            to={to}
                            onClick={(e) => e.stopPropagation()}
                            className="tpr-btn-primary min-h-[32px] px-3 text-[12.5px]"
                          >
                            {progress.ctaText}
                          </Link>
                        ) : null}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* ==================== 自定义收藏分组管理弹窗 ==================== */}
      {groupDialogOpen ? (
        <dialog
          ref={groupDialogRef}
          className="tpr-paper-dialog"
          aria-labelledby="groupDialogTitle"
          onClose={() => setGroupDialogOpen(false)}
          onCancel={(e) => {
            e.preventDefault();
            setGroupDialogOpen(false);
          }}
          onClick={(e) => {
            if (e.target === groupDialogRef.current) {
              setGroupDialogOpen(false);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setGroupDialogOpen(false);
            }
          }}
        >
          <div className="flex flex-col gap-4 p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="groupDialogTitle"
                  className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]"
                >
                  管理收藏分组
                </h2>
                <p className="mt-0.5 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                  新建、重命名或删除自定义书单；删除分组不会移除已收藏的作品。
                </p>
              </div>
              <button
                type="button"
                className="tpr-btn-icon-only"
                aria-label="关闭分组管理弹窗"
                onClick={() => setGroupDialogOpen(false)}
              >
                ×
              </button>
            </div>

            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void handleCreateGroup();
              }}
            >
              <input
                type="text"
                maxLength={FAVORITE_GROUP_NAME_MAX}
                value={newGroupName}
                onChange={(e) => {
                  setNewGroupName(e.target.value);
                  setGroupFormError(null);
                }}
                placeholder="输入新书单/分组名称（如：秘封夜读）"
                aria-label="新建分组名称"
                className="tpr-paper-input min-w-0 flex-1"
              />
              <button
                type="submit"
                disabled={newGroupName.trim().length === 0}
                className="tpr-btn-primary min-h-[38px] shrink-0 px-4 text-[13px]"
              >
                新建分组
              </button>
            </form>

            {groupFormError !== null ? (
              <p className="m-0 text-[12.5px] text-[var(--tpr-danger)]">{groupFormError}</p>
            ) : null}

            {groups.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-4 py-6 text-center text-[13px] text-[var(--tpr-muted)]">
                暂无自定义分组，可在上方输入名称创建第一个书单。
              </div>
            ) : (
              <ul className="m-0 flex max-h-[260px] list-none flex-col gap-2 overflow-y-auto p-0">
                {groups.map((group) => {
                  const count = group.articles.length + group.series.length;
                  const isEditing = editingGroupId === group.id;
                  const isDeleting = confirmDeleteGroupId === group.id;
                  return (
                    <li
                      key={group.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-3 py-2.5"
                    >
                      {isEditing ? (
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <input
                            type="text"
                            maxLength={FAVORITE_GROUP_NAME_MAX}
                            value={editingGroupName}
                            onChange={(e) => {
                              setEditingGroupName(e.target.value);
                              setGroupFormError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleRenameGroup(group.id);
                              } else if (e.key === 'Escape') {
                                setEditingGroupId(null);
                              }
                            }}
                            aria-label="重命名分组"
                            className="h-[32px] min-w-0 flex-1 rounded-md border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-2.5 text-[13px] text-[var(--tpr-fg)] focus:border-[var(--tpr-accent)] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleRenameGroup(group.id)}
                            className="tpr-btn-primary min-h-[30px] px-3 text-[12px]"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingGroupId(null);
                              setGroupFormError(null);
                            }}
                            className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="min-w-0 flex-1">
                            <div className="tpr-truncate text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                              {group.name}
                            </div>
                            <div className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                              共 {count} 项（文章 {group.articles.length} / 系列{' '}
                              {group.series.length}）
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {isDeleting ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteGroup(group.id, group.name)}
                                  className="tpr-btn-danger-solid min-h-[28px] px-2.5 text-[12px]"
                                >
                                  确认删除
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteGroupId(null)}
                                  className="tpr-btn-ghost min-h-[28px] px-2 text-[12px]"
                                >
                                  取消
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingGroupId(group.id);
                                    setEditingGroupName(group.name);
                                    setConfirmDeleteGroupId(null);
                                    setGroupFormError(null);
                                  }}
                                  className="tpr-btn-ghost min-h-[28px] px-2.5 text-[12px]"
                                >
                                  重命名
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteGroupId(group.id);
                                    setEditingGroupId(null);
                                  }}
                                  className="tpr-btn-danger-outline min-h-[28px] px-2.5 text-[12px]"
                                >
                                  删除
                                </button>
                              </>
                            )}
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="flex justify-end pt-1">
              <button
                type="button"
                className="tpr-btn-ghost min-h-[34px] px-4"
                onClick={() => setGroupDialogOpen(false)}
              >
                完成
              </button>
            </div>
          </div>
        </dialog>
      ) : null}

      {/* ==================== 批量清理失效收藏确认弹窗 ==================== */}
      {cleanupOpen ? (
        <dialog
          ref={cleanupDialogRef}
          className="tpr-paper-dialog"
          aria-labelledby="cleanupDialogTitle"
          aria-describedby="cleanupDialogDesc"
          onClose={() => setCleanupOpen(false)}
          onCancel={(e) => {
            e.preventDefault();
            setCleanupOpen(false);
          }}
          onClick={(e) => {
            if (e.target === cleanupDialogRef.current) {
              setCleanupOpen(false);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setCleanupOpen(false);
            }
          }}
        >
          <div className="flex flex-col gap-4 p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--tpr-danger-border)] bg-[var(--tpr-danger-soft)] text-[var(--tpr-danger)]">
                  <svg
                    className="h-[18px] w-[18px]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                    <path d="M10 11v6" />
                    <path d="M14 11v6" />
                  </svg>
                </span>
                <div>
                  <h2
                    id="cleanupDialogTitle"
                    className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]"
                  >
                    一键清理失效收藏
                  </h2>
                  <p
                    id="cleanupDialogDesc"
                    className="mt-0.5 mb-0 text-[12.5px] text-[var(--tpr-muted)]"
                  >
                    以下收藏在当前书库中均已找不到对应条目，移除后可在下方提示条撤销。
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="tpr-btn-icon-only"
                aria-label="关闭弹窗"
                onClick={() => setCleanupOpen(false)}
              >
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            <ul className="m-0 flex max-h-[210px] list-none flex-col gap-2 overflow-y-auto rounded-lg border border-dashed border-[var(--tpr-stale-border)] bg-[var(--tpr-stale-bg)] p-3">
              {staleItems.map((item) => (
                <li
                  key={item.key}
                  className="flex items-center justify-between gap-2 text-[13px] text-[var(--tpr-fg-2)]"
                >
                  <span className="tpr-truncate font-medium">{item.entry.title}</span>
                  <span className="tpr-font-mono-num shrink-0 text-[11.5px] text-[var(--tpr-muted)]">
                    {item.entry.kind === 'series' ? '系列' : '文章'}
                  </span>
                </li>
              ))}
            </ul>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button type="button" className="tpr-btn-ghost" onClick={() => setCleanupOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="tpr-btn-danger-solid"
                onClick={() => void handleCleanupStale()}
              >
                确认清理（{staleCount}）
              </button>
            </div>
          </div>
        </dialog>
      ) : null}

      {/* ==================== 底部操作反馈 / 撤销提示条 ==================== */}
      {toast ? (
        <div className="tpr-toast-bar" role="status" aria-live="polite">
          <span className="min-w-0 flex-1 leading-snug">{toast.message}</span>
          {toast.items.length > 0 ? (
            <button type="button" className="tpr-toast-undo-btn" onClick={() => void handleUndo()}>
              撤销
            </button>
          ) : null}
          <button
            type="button"
            aria-label="关闭提示"
            onClick={dismissToast}
            className="inline-flex cursor-pointer border-0 bg-transparent p-1 text-inherit opacity-75 hover:opacity-100"
          >
            <svg
              className="h-[13px] w-[13px]"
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
        </div>
      ) : null}
    </div>
  );
}
