import { hasR18PlotTag, suggestExportFileName } from '@tpr/core';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { filterByQuery, joinSearchParts } from '../editor/filter.js';
import { useLibraryContext } from '../library/LibraryProvider.js';

type ExportMode = 'all' | 'series' | 'articles';

export function ExportPage() {
  const library = useLibraryContext();
  const { snapshot, busy } = library;

  const [mode, setMode] = useState<ExportMode>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSeriesIds, setSelectedSeriesIds] = useState<Set<string>>(() => new Set());
  const [selectedArticleIds, setSelectedArticleIds] = useState<Set<string>>(() => new Set());
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  const authorNames = (ids: readonly string[]): string => {
    if (!snapshot) return '';
    return ids
      .map((id) => snapshot.maps.authors.get(id)?.canonicalName)
      .filter((name): name is string => Boolean(name))
      .join('、');
  };

  // 过滤列表（保留已勾选项置顶）
  const seriesEntries = useMemo(() => {
    if (!snapshot) return [];
    const matchedIds = new Set(
      filterByQuery(snapshot.series, searchQuery, (s) =>
        joinSearchParts([
          s.title,
          s.summary,
          ...s.authorIds.map((id) => snapshot.maps.authors.get(id)?.canonicalName ?? ''),
          ...s.characterTagIds.map((id) => snapshot.maps.tags.get(id)?.name ?? ''),
          ...s.plotTagIds.map((id) => snapshot.maps.tags.get(id)?.name ?? ''),
        ]),
      ).map((s) => s.id),
    );
    const hasQuery = searchQuery.trim().length > 0;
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
  }, [snapshot, searchQuery, selectedSeriesIds]);

  const articleEntries = useMemo(() => {
    if (!snapshot) return [];
    const matchedIds = new Set(
      filterByQuery(snapshot.articles, searchQuery, (a) => {
        const seriesTitle = a.seriesId ? (snapshot.maps.series.get(a.seriesId)?.title ?? '') : '';
        return joinSearchParts([
          a.title,
          a.summary,
          seriesTitle,
          ...a.authorIds.map((id) => snapshot.maps.authors.get(id)?.canonicalName ?? ''),
          ...a.characterTagIds.map((id) => snapshot.maps.tags.get(id)?.name ?? ''),
          ...a.plotTagIds.map((id) => snapshot.maps.tags.get(id)?.name ?? ''),
        ]);
      }).map((a) => a.id),
    );
    const hasQuery = searchQuery.trim().length > 0;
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
  }, [snapshot, searchQuery, selectedArticleIds]);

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

  const selectAllFiltered = () => {
    if (!snapshot) return;
    if (mode === 'series' && !Array.isArray(seriesEntries)) {
      setSelectedSeriesIds((prev) => {
        const next = new Set(prev);
        for (const s of seriesEntries.matched) next.add(s.id);
        return next;
      });
    } else if (mode === 'articles' && !Array.isArray(articleEntries)) {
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

  const handleExportPartial = () => {
    if (!snapshot || busy) return;
    if (mode === 'series') {
      if (selectedSeriesIds.size === 0) return;
      void library.exportSelection({ series: [...selectedSeriesIds] });
    } else if (mode === 'articles') {
      if (selectedArticleIds.size === 0) return;
      void library.exportSelection({ articles: [...selectedArticleIds] });
    }
  };

  const suggestedName = snapshot ? suggestExportFileName(snapshot.manifest.name) : 'database.tpr';
  const currentSelectedCount = mode === 'series' ? selectedSeriesIds.size : selectedArticleIds.size;

  return (
    <div className="flex flex-col gap-6">
      {/* Page Header */}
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

      {/* Error Banner */}
      {library.error ? (
        <div className="tpr-status-banner tpr-status-banner--danger" role="alert">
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
              <p className="mt-1 mb-0 text-[13px] opacity-95">{library.error}</p>
            </div>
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
                    className="h-3.5 w-3.5"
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
              去编辑器整理作品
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
                数据库包，或在「编辑器」中新建作品后再执行导出。
              </p>
            </div>
          </div>
          <Link to="/import" className="tpr-btn-primary shrink-0 no-underline">
            前往导入书库
          </Link>
        </section>
      )}

      {/* Three Export Mode Cards */}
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

        <fieldset className="m-0 grid grid-cols-1 gap-3.5 border-0 p-0 md:grid-cols-3">
          <legend className="sr-only">导出模式</legend>
          {(
            [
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
            ] as const
          ).map((item) => {
            const selected = mode === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={selected}
                disabled={!snapshot || busy}
                onClick={() => {
                  setMode(item.key);
                  setSearchQuery('');
                }}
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

      {/* Mode A: All Library Export */}
      {snapshot && mode === 'all' ? (
        <section
          className="tpr-paper-card flex flex-col gap-6 p-6"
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
                本次将按当前本地书库快照生成完整 <code className="tpr-font-mono-num">.tpr</code>{' '}
                归档，包含全部 7 类核心集合。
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
            ).map(([label, count, code]) => (
              <div
                key={code}
                className="flex flex-col gap-1 rounded-xl border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5"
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
                onClick={() => void library.exportAll()}
                className="tpr-btn-primary min-w-[168px]"
              >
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
                <span>{busy ? '正在打包…' : '导出全库 .tpr'}</span>
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {/* Mode B & C: Partial Export (Series / Articles) */}
      {snapshot && mode !== 'all' ? (
        <section
          className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_328px] xl:grid-cols-[minmax(0,1fr)_356px]"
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
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  aria-label={mode === 'series' ? '搜索要导出的系列' : '搜索要导出的文章'}
                  placeholder="输入关键词筛选（空格分隔多条件 AND，例如：秘封 莲子）"
                  className="tpr-paper-input h-[40px] pr-9 pl-10 text-[13.5px]"
                />
                {searchQuery.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="tpr-btn-icon-only absolute right-1.5 h-7 w-7"
                    aria-label="清空搜索关键词"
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
                  {mode === 'series' && !Array.isArray(seriesEntries)
                    ? `显示 ${seriesEntries.matched.length} / ${seriesEntries.total} 部系列`
                    : !Array.isArray(articleEntries)
                      ? `显示 ${articleEntries.matched.length} / ${articleEntries.total} 篇文章`
                      : ''}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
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
              {mode === 'series' && !Array.isArray(seriesEntries) ? (
                <>
                  {seriesEntries.pinned.length > 0 ? (
                    <div className="text-[11.5px] font-medium text-[var(--tpr-muted)]">
                      已选置顶（不匹配当前关键词）
                    </div>
                  ) : null}
                  {[...seriesEntries.pinned, ...seriesEntries.matched].map((series) => {
                    const checked = selectedSeriesIds.has(series.id);
                    const pinned =
                      checked &&
                      searchQuery.trim().length > 0 &&
                      !seriesEntries.matchedIds.has(series.id);
                    const isR18 = hasR18PlotTag(snapshot, series.plotTagIds);
                    const authors = authorNames(series.authorIds);
                    return (
                      <label
                        key={series.id}
                        className={`tpr-pick-row ${
                          pinned ? 'is-pinned' : checked ? 'is-checked' : ''
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy}
                          onChange={() => toggleSeries(series.id)}
                          className="tpr-checkbox mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={
                                series.status === 'completed'
                                  ? 'tpr-badge-completed'
                                  : 'tpr-badge-ongoing'
                              }
                            >
                              {series.status === 'completed' ? '已完结' : '连载中'} ·{' '}
                              {series.articleIds.length} 话
                            </span>
                            {isR18 ? <span className="tpr-badge-r18">R18</span> : null}
                            {pinned ? <span className="tpr-field-pill">已选置顶</span> : null}
                          </div>
                          <div className="tpr-font-display mt-1.5 text-[15px] font-bold text-[var(--tpr-fg)]">
                            {series.title}
                          </div>
                          {authors ? (
                            <div className="mt-0.5 text-[12.5px] text-[var(--tpr-muted)]">
                              作者：{authors}
                            </div>
                          ) : null}
                          {series.summary ? (
                            <p className="tpr-clamp-2 mt-1 mb-0 text-[12.5px] text-[var(--tpr-fg-2)]">
                              {series.summary}
                            </p>
                          ) : null}
                        </div>
                      </label>
                    );
                  })}
                  {seriesEntries.pinned.length === 0 && seriesEntries.matched.length === 0 ? (
                    <p className="py-10 text-center text-[13.5px] text-[var(--tpr-muted)]">
                      没有匹配的系列。
                    </p>
                  ) : null}
                </>
              ) : null}

              {mode === 'articles' && !Array.isArray(articleEntries) ? (
                <>
                  {articleEntries.pinned.length > 0 ? (
                    <div className="text-[11.5px] font-medium text-[var(--tpr-muted)]">
                      已选置顶（不匹配当前关键词）
                    </div>
                  ) : null}
                  {[...articleEntries.pinned, ...articleEntries.matched].map((article) => {
                    const checked = selectedArticleIds.has(article.id);
                    const pinned =
                      checked &&
                      searchQuery.trim().length > 0 &&
                      !articleEntries.matchedIds.has(article.id);
                    const isR18 = hasR18PlotTag(snapshot, article.plotTagIds);
                    const authors = authorNames(article.authorIds);
                    const seriesTitle = article.seriesId
                      ? snapshot.maps.series.get(article.seriesId)?.title
                      : undefined;
                    return (
                      <label
                        key={article.id}
                        className={`tpr-pick-row ${
                          pinned ? 'is-pinned' : checked ? 'is-checked' : ''
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy}
                          onChange={() => toggleArticle(article.id)}
                          className="tpr-checkbox mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="tpr-badge-oneshot">
                              {seriesTitle ? `系列 · ${seriesTitle}` : '短篇'}
                            </span>
                            {isR18 ? <span className="tpr-badge-r18">R18</span> : null}
                            {pinned ? <span className="tpr-field-pill">已选置顶</span> : null}
                          </div>
                          <div className="tpr-font-display mt-1.5 text-[15px] font-bold text-[var(--tpr-fg)]">
                            {article.title}
                          </div>
                          {authors ? (
                            <div className="mt-0.5 text-[12.5px] text-[var(--tpr-muted)]">
                              作者：{authors}
                            </div>
                          ) : null}
                          {article.summary ? (
                            <p className="tpr-clamp-2 mt-1 mb-0 text-[12.5px] text-[var(--tpr-fg-2)]">
                              {article.summary}
                            </p>
                          ) : null}
                        </div>
                      </label>
                    );
                  })}
                  {articleEntries.pinned.length === 0 && articleEntries.matched.length === 0 ? (
                    <p className="py-10 text-center text-[13.5px] text-[var(--tpr-muted)]">
                      没有匹配的文章。
                    </p>
                  ) : null}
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
                <span className="tpr-font-mono-num rounded-full bg-[var(--tpr-accent-soft)] px-2 py-0.5 text-[12px] font-semibold text-[var(--tpr-accent-text)]">
                  {currentSelectedCount}
                </span>
              </div>
              <button
                type="button"
                disabled={busy || currentSelectedCount === 0}
                onClick={() => setClearConfirmOpen(true)}
                className="border-0 bg-transparent p-1 text-[12px] text-[var(--tpr-muted)] transition-colors hover:text-[var(--tpr-accent-text)] disabled:opacity-40"
              >
                清空
              </button>
            </div>

            <div className="flex max-h-[296px] min-h-[132px] flex-col gap-2 overflow-y-auto bg-[var(--tpr-bg)] p-3.5">
              {currentSelectedCount === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center py-6 text-center text-[12.5px] text-[var(--tpr-muted)]">
                  <span>尚未勾选任何{mode === 'series' ? '系列' : '文章'}</span>
                </div>
              ) : mode === 'series' ? (
                [...selectedSeriesIds].map((id) => {
                  const s = snapshot.maps.series.get(id);
                  if (!s) return null;
                  return (
                    <div
                      key={id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3 py-2 text-[13px]"
                    >
                      <div className="min-w-0">
                        <div className="tpr-truncate font-medium text-[var(--tpr-fg)]">
                          {s.title}
                        </div>
                        <div className="tpr-font-mono-num text-[11px] text-[var(--tpr-muted)]">
                          共 {s.articleIds.length} 话
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleSeries(id)}
                        className="tpr-btn-icon-only h-6 w-6 shrink-0"
                        aria-label={`移除系列《${s.title}》`}
                      >
                        ×
                      </button>
                    </div>
                  );
                })
              ) : (
                [...selectedArticleIds].map((id) => {
                  const a = snapshot.maps.articles.get(id);
                  if (!a) return null;
                  return (
                    <div
                      key={id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3 py-2 text-[13px]"
                    >
                      <span className="tpr-truncate font-medium text-[var(--tpr-fg)]">
                        {a.title}
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleArticle(id)}
                        className="tpr-btn-icon-only h-6 w-6 shrink-0"
                        aria-label={`移除文章《${a.title}》`}
                      >
                        ×
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex flex-col gap-3.5 border-t border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] p-4">
              <div className="tpr-paper-stage flex flex-col gap-2 p-3.5">
                <div className="text-[12px] font-semibold text-[var(--tpr-fg)]">本次打包范围</div>
                <div className="tpr-font-mono-num text-[13.5px] font-semibold text-[var(--tpr-accent-text)]">
                  {packingSummary.count === 0
                    ? '尚未选择任何条目'
                    : mode === 'series'
                      ? `${packingSummary.count} 部系列 · 共 ${packingSummary.articleCount} 篇文章`
                      : `${packingSummary.articleCount} 篇文章`}
                </div>
                <div className="tpr-font-mono-num text-[12.5px] text-[var(--tpr-fg-2)]">
                  关联图片：{packingSummary.imageCount} 张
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
                  onClick={handleExportPartial}
                  className="tpr-btn-primary w-full"
                >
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
                  <span>
                    {busy ? '正在打包…' : `导出选中为 .tpr（共 ${currentSelectedCount} 项）`}
                  </span>
                </button>
                <div className="text-center text-[11.5px] text-[var(--tpr-muted)]">
                  {currentSelectedCount === 0
                    ? '请先在左侧勾选至少 1 项以启用导出'
                    : '将弹出保存路径对话框或浏览器下载'}
                </div>
              </div>
            </div>
          </aside>
        </section>
      ) : null}

      {/* Clear Selection Confirmation Dialog (DESIGN.md §4.12) */}
      {clearConfirmOpen ? (
        <div
          className="tpr-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-export-title"
        >
          <div className="tpr-paper-dialog max-w-[420px]">
            <div className="border-b border-[var(--tpr-border-soft)] px-5 py-4">
              <h2
                id="clear-export-title"
                className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]"
              >
                清空已选导出清单？
              </h2>
            </div>
            <div className="p-5 text-[13.5px] leading-relaxed text-[var(--tpr-fg-2)]">
              确定清空当前已勾选的 {currentSelectedCount} 项{mode === 'series' ? '系列' : '文章'}
              吗？这不会影响本地书库中的任何作品数据。
            </div>
            <div className="flex justify-end gap-2 border-t border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-3">
              <button
                type="button"
                onClick={() => setClearConfirmOpen(false)}
                className="tpr-btn-ghost"
              >
                取消
              </button>
              <button type="button" onClick={confirmClearSelected} className="tpr-btn-danger">
                确认清空
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
