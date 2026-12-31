import {
  evaluateWorkBlockStatus,
  filterArticles,
  filterTags,
  hasR18PlotTag,
  resolveTags,
} from '@tpr/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useBlocklist } from '../blocklist/BlocklistProvider.js';
import { formatCreators } from '../components/work/helpers.js';
import { WorkStatusBadge } from '../components/work/WorkStatusBadge.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { tagSearchState } from '../search/tagIntent.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

/**
 * 顶栏轻量全局搜索框（DESIGN.md §4.9）：
 * - 支持 Ctrl+K / Cmd+K 快捷聚焦
 * - 聚焦时弹出实色纸面下拉面板，分组展示当前书库高频角色/剧情 # 标签与实时匹配作品
 * - 点击作品直达阅读，点击标签或回车进入全文搜索页
 */
export function GlobalSearch() {
  const { snapshot } = useLibraryContext();
  const blocklist = useBlocklist();
  const { settings } = useSettingsContext();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  // 下拉框未曾打开过时跳过全库检索串与热门标签预计算，避免启动或切库时阻塞主线程。
  const [activated, setActivated] = useState(false);
  const openDropdown = () => {
    setActivated(true);
    setOpen(true);
  };
  const [r18Override, setR18Override] = useState<boolean | null>(null);
  const showR18 = r18Override ?? settings.showR18;
  const isR18Overridden = r18Override !== null && r18Override !== settings.showR18;
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Ctrl+K / Cmd+K 快捷键聚焦
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setActivated(true);
        setOpen(true);
      } else if (event.key === 'Escape' && open) {
        setOpen(false);
        inputRef.current?.blur();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // 点击外部收起下拉
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const visibleArticles = useMemo(() => {
    if (!activated || !snapshot) return [];
    return filterArticles(snapshot, snapshot.articles, {
      blockedTagIds: blocklist.ids,
      hideR18: !showR18,
    });
  }, [activated, snapshot, blocklist.ids, showR18]);

  // 统计当前书库高频角色标签与剧情标签（排除屏蔽标签与隐藏时的 R18 标签）
  const { popularCharTags, popularPlotTags } = useMemo(() => {
    if (!activated || !snapshot) return { popularCharTags: [], popularPlotTags: [] };
    const counts = new Map<string, number>();
    for (const article of visibleArticles) {
      for (const id of article.characterTagIds) counts.set(id, (counts.get(id) ?? 0) + 1);
      for (const id of article.plotTagIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const allowedTags = filterTags(snapshot.tags, {
      blockedTagIds: blocklist.ids,
      hideR18: !showR18,
    });
    const charList = allowedTags
      .filter((t) => t.category === 'character')
      .sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0))
      .slice(0, 6);
    const plotList = allowedTags
      .filter((t) => t.category === 'plot')
      .sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0))
      .slice(0, 7);
    return { popularCharTags: charList, popularPlotTags: plotList };
  }, [activated, snapshot, visibleArticles, blocklist.ids, showR18]);

  const visibleSeries = useMemo(() => {
    if (!activated || !snapshot) return [];
    return snapshot.series.filter(
      (series) =>
        !evaluateWorkBlockStatus(series, snapshot, {
          blockedTagIds: blocklist.idSet,
          hideR18: !showR18,
        }).blocked,
    );
  }, [activated, snapshot, blocklist.idSet, showR18]);

  // 预计算顶栏轻量检索串，避免每次按键对全库重复 resolveTags / formatCreators
  const searchableSeries = useMemo(() => {
    if (!activated || !snapshot) return [];
    return visibleSeries.map((series) => {
      const tags = resolveTags(snapshot, [...series.characterTagIds, ...series.plotTagIds]);
      const creators = formatCreators(snapshot, series.authorIds, series.translatorIds);
      const haystack = [series.title, creators, ...tags.map((t) => t.name)].join(' ').toLowerCase();
      return { series, haystack };
    });
  }, [activated, snapshot, visibleSeries]);

  const searchableArticles = useMemo(() => {
    if (!activated || !snapshot) return [];
    return visibleArticles.map((article) => {
      const tags = resolveTags(snapshot, [...article.characterTagIds, ...article.plotTagIds]);
      const creators = formatCreators(snapshot, article.authorIds, article.translatorIds);
      const haystack = [article.title, creators, ...tags.map((t) => t.name)]
        .join(' ')
        .toLowerCase();
      return { article, haystack };
    });
  }, [activated, snapshot, visibleArticles]);

  // 实时轻量匹配本地书库（同时覆盖系列与文章，遵循屏蔽标签与 R18 过滤）
  const { matchedSeries, matchedArticles } = useMemo(() => {
    if (!activated || !snapshot) return { matchedSeries: [], matchedArticles: [] };
    const cleaned = query.trim().replace(/^-?#/, '').toLowerCase();
    if (!cleaned) {
      return {
        matchedSeries: visibleSeries.slice(0, 3),
        matchedArticles: visibleArticles.slice(0, 5),
      };
    }
    const seriesOut: typeof snapshot.series = [];
    for (const entry of searchableSeries) {
      if (entry.haystack.includes(cleaned)) {
        seriesOut.push(entry.series);
        if (seriesOut.length >= 4) break;
      }
    }
    const articlesOut: typeof snapshot.articles = [];
    for (const entry of searchableArticles) {
      if (entry.haystack.includes(cleaned)) {
        articlesOut.push(entry.article);
        if (articlesOut.length >= 6) break;
      }
    }
    return { matchedSeries: seriesOut, matchedArticles: articlesOut };
  }, [
    activated,
    snapshot,
    visibleSeries,
    visibleArticles,
    searchableSeries,
    searchableArticles,
    query,
  ]);

  const submitSearch = () => {
    const trimmed = query.trim();
    setOpen(false);
    if (trimmed) {
      navigate(`/search?q=${encodeURIComponent(trimmed)}`);
    } else {
      navigate('/search');
    }
  };

  return (
    <div ref={wrapRef} className="relative flex-1 max-w-[440px]">
      <label htmlFor="tprGlobalSearchInput" className="sr-only">
        搜索本地文章、作者、角色或剧情标签
      </label>
      <div className="relative flex items-center">
        <svg
          className="pointer-events-none absolute left-3 h-[15px] w-[15px] text-[var(--tpr-muted)]"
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
          ref={inputRef}
          id="tprGlobalSearchInput"
          type="text"
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            openDropdown();
          }}
          onFocus={openDropdown}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submitSearch();
            }
          }}
          placeholder="搜索书名、作者，或输入 # 筛选角色/剧情标签…"
          className="h-[38px] w-full rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] pl-9 pr-16 text-[13.5px] text-[var(--tpr-fg)] placeholder:text-[var(--tpr-muted)] transition-colors focus:border-[var(--tpr-accent)] focus:outline-none"
        />
        {query.length > 0 ? (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            className="absolute right-2.5 rounded px-1.5 py-0.5 text-[12px] text-[var(--tpr-muted)] hover:bg-[var(--tpr-surface-hover)] hover:text-[var(--tpr-fg)]"
          >
            清空
          </button>
        ) : (
          <kbd className="tpr-font-mono-num pointer-events-none absolute right-2.5 rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-1.5 py-0.5 text-[11px] text-[var(--tpr-muted)]">
            Ctrl K
          </kbd>
        )}
      </div>

      {open ? (
        <section className="tpr-search-dropdown" aria-label="快捷标签与搜索结果">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-3 py-1.5 text-[11.5px] text-[var(--tpr-muted)]">
            <span>
              {blocklist.ids.length > 0
                ? `已排除 ${blocklist.ids.length} 个屏蔽标签`
                : '快捷检索当前书库'}
            </span>
            <button
              type="button"
              aria-pressed={showR18}
              onClick={() => {
                const next = !showR18;
                setR18Override(next === settings.showR18 ? null : next);
              }}
              className={`tpr-filter-toggle min-h-[24px] px-2 text-[11px] ${showR18 ? 'is-active' : ''}`}
              title={`全局设置：${settings.showR18 ? '默认显示 R18' : '默认隐藏 R18'}；点击可本次临时覆盖`}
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
          </div>
          {(popularCharTags.length > 0 || popularPlotTags.length > 0) && (
            <div className="flex flex-col gap-2.5 border-b border-[var(--tpr-border-soft)] p-3">
              {popularCharTags.length > 0 ? (
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--tpr-muted)]">
                    <span>常用角色标签</span>
                    <span>点击速筛</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {popularCharTags.map((tag) => (
                      <button
                        key={tag.id}
                        type="button"
                        className="tpr-tag-chip tpr-tag-chip--character"
                        onClick={() => {
                          setOpen(false);
                          navigate(`/search?q=${encodeURIComponent(tag.name)}`, {
                            state: tagSearchState(tag),
                          });
                        }}
                      >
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
                        <span>{tag.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {popularPlotTags.length > 0 ? (
                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-[var(--tpr-muted)]">
                    常用剧情标签
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {popularPlotTags.map((tag) => (
                      <button
                        key={tag.id}
                        type="button"
                        className="tpr-tag-chip tpr-tag-chip--plot"
                        onClick={() => {
                          setOpen(false);
                          navigate(`/search?q=${encodeURIComponent(tag.name)}`, {
                            state: tagSearchState(tag),
                          });
                        }}
                      >
                        <span className="tpr-tag-hash">#</span>
                        <span>{tag.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          )}

          <div className="max-h-[300px] overflow-y-auto p-1.5">
            {!snapshot || (snapshot.articles.length === 0 && snapshot.series.length === 0) ? (
              <div className="px-3 py-5 text-center text-[13px] text-[var(--tpr-muted)]">
                书库暂无可搜索的作品
              </div>
            ) : matchedSeries.length === 0 && matchedArticles.length === 0 ? (
              <div className="px-3 py-5 text-center text-[13px] text-[var(--tpr-muted)]">
                {query.trim().length > 0
                  ? `本地书库中未找到与「${query.trim()}」匹配的作品`
                  : '当前过滤条件下暂无可展示的作品'}
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {matchedSeries.length > 0 ? (
                  <div>
                    <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-[var(--tpr-muted)]">
                      <span>系列</span>
                      <span className="tpr-font-mono-num">{matchedSeries.length}</span>
                    </div>
                    {matchedSeries.map((series) => {
                      const creators = formatCreators(
                        snapshot,
                        series.authorIds,
                        series.translatorIds,
                      );
                      const tags = resolveTags(snapshot, [
                        ...series.characterTagIds.slice(0, 2),
                        ...series.plotTagIds.slice(0, 2),
                      ]);
                      const tagPreview = tags.map((t) => `#${t.name}`).join(' ');
                      const meta = [creators, tagPreview].filter(Boolean).join(' · ');
                      return (
                        <button
                          key={series.id}
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            navigate(`/series/${series.id}`);
                          }}
                          className="flex w-full items-center justify-between gap-3 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left transition-colors hover:bg-[var(--tpr-surface-hover)]"
                        >
                          <div className="min-w-0">
                            <div className="tpr-truncate text-[13.5px] font-medium text-[var(--tpr-fg)]">
                              {series.title}
                            </div>
                            {meta ? (
                              <div className="tpr-truncate text-[12px] text-[var(--tpr-muted)]">
                                {meta}
                              </div>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <WorkStatusBadge
                              kind={series.status === 'completed' ? 'completed' : 'ongoing'}
                              chapters={series.articleIds.length}
                              r18={hasR18PlotTag(snapshot, series.plotTagIds)}
                              compact
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {matchedArticles.length > 0 ? (
                  <div
                    className={
                      matchedSeries.length > 0
                        ? 'border-t border-[var(--tpr-border-soft)] pt-1.5'
                        : undefined
                    }
                  >
                    <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-[var(--tpr-muted)]">
                      <span>文章</span>
                      <span className="tpr-font-mono-num">{matchedArticles.length}</span>
                    </div>
                    {matchedArticles.map((article) => {
                      const series = article.seriesId
                        ? snapshot.maps.series.get(article.seriesId)
                        : undefined;
                      const kind = series
                        ? series.status === 'completed'
                          ? 'completed'
                          : 'ongoing'
                        : 'oneshot';
                      const creators = formatCreators(
                        snapshot,
                        article.authorIds,
                        article.translatorIds,
                      );
                      const tags = resolveTags(snapshot, [
                        ...article.characterTagIds.slice(0, 2),
                        ...article.plotTagIds.slice(0, 2),
                      ]);
                      const tagPreview = tags.map((t) => `#${t.name}`).join(' ');
                      const meta = [creators, tagPreview].filter(Boolean).join(' · ');
                      return (
                        <button
                          key={article.id}
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            navigate(`/article/${article.id}`);
                          }}
                          className="flex w-full items-center justify-between gap-3 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left transition-colors hover:bg-[var(--tpr-surface-hover)]"
                        >
                          <div className="min-w-0">
                            <div className="tpr-truncate text-[13.5px] font-medium text-[var(--tpr-fg)]">
                              {article.title}
                            </div>
                            {meta ? (
                              <div className="tpr-truncate text-[12px] text-[var(--tpr-muted)]">
                                {meta}
                              </div>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <WorkStatusBadge
                              kind={kind}
                              chapters={series?.articleIds.length}
                              r18={hasR18PlotTag(snapshot, article.plotTagIds)}
                              compact
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {query.trim().length > 0 ? (
            <div className="border-t border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-3 py-2">
              <button
                type="button"
                onClick={submitSearch}
                className="flex w-full items-center justify-between text-[12.5px] font-medium text-[var(--tpr-accent-text)] hover:underline"
              >
                <span>在全文搜索中查找「{query.trim()}」</span>
                <span>Enter ↵</span>
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
