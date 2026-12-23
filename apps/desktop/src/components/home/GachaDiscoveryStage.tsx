import {
  type DBSnapshot,
  evaluateWorkBlockStatus,
  filterArticles,
  hasR18PlotTag,
  randomOne,
  resolveTags,
  type TenPullResult,
  tenPull,
} from '@tpr/core';
import type { ArticleMeta } from '@tpr/schema';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useBlocklist } from '../../blocklist/BlocklistProvider.js';
import { useServices } from '../../context.js';
import { useFavorites } from '../../favorites/FavoritesProvider.js';
import { useSettingsContext } from '../../settings/SettingsProvider.js';
import { WordCount } from '../WordCount.js';
import { BlockedWorkCard, TempExpandedBanner } from '../work/BlockedWorkState.js';
import { BookCover } from '../work/BookCover.js';
import { DualTagList } from '../work/DualTagList.js';
import { FavButton } from '../work/FavButton.js';
import {
  firstAuthorName,
  formatCreators,
  handleCardKeyDown,
  resolveCoverUrl,
  shouldTriggerCardClick,
} from '../work/helpers.js';
import { R18Summary } from '../work/R18Summary.js';
import { WorkStatusBadge } from '../work/WorkStatusBadge.js';

type PoolFilter = 'all' | 'oneshot' | 'series';

export interface GachaDiscoveryStageProps {
  snapshot: DBSnapshot;
}

/**
 * 区块二：核心「随便看看」抽卡发现区（DESIGN.md §4.7 & index.html 原型）。
 * - 复用 @tpr/core 的 randomOne() 与 tenPull()（保留同 seriesId 最多出现一篇的规则）
 * - 支持「全部作品 / 仅短篇 / 仅系列」三档卡池切换
 * - 支持单抽大卡展示与十连巡礼 2 列错落浮现网格
 */
export function GachaDiscoveryStage({ snapshot }: GachaDiscoveryStageProps) {
  const services = useServices();
  const navigate = useNavigate();
  const favorites = useFavorites();
  const blocklist = useBlocklist();
  const { settings } = useSettingsContext();
  const loadedDir = services.library.current()?.dir;

  const [poolFilter, setPoolFilter] = useState<PoolFilter>('all');
  const [r18Override, setR18Override] = useState<boolean | null>(null);
  const [tempExpandedIds, setTempExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const showR18 = r18Override ?? settings.showR18;
  const isR18Overridden = r18Override !== null && r18Override !== settings.showR18;
  const displayMode = settings.blockedDisplayMode;

  const filteredSnapshot = useMemo<DBSnapshot>(() => {
    const base =
      displayMode === 'hide'
        ? filterArticles(snapshot, snapshot.articles, {
            blockedTagIds: blocklist.idSet,
            hideR18: !showR18,
          })
        : snapshot.articles;
    const filtered =
      poolFilter === 'all'
        ? base
        : base.filter((article) =>
            poolFilter === 'oneshot'
              ? article.type === 'short' && !article.seriesId
              : Boolean(article.seriesId) || article.type === 'series-entry',
          );
    return { ...snapshot, articles: filtered };
  }, [snapshot, poolFilter, blocklist.idSet, showR18, displayMode]);

  const toggleTempExpand = (articleId: string) => {
    setTempExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(articleId)) next.delete(articleId);
      else next.add(articleId);
      return next;
    });
  };

  const [mode, setMode] = useState<'single' | 'ten'>('single');
  const [singlePick, setSinglePick] = useState<ArticleMeta | null>(() =>
    randomOne(filteredSnapshot),
  );
  const [tenResult, setTenResult] = useState<TenPullResult | null>(null);
  const [drawCount, setDrawCount] = useState(() => (filteredSnapshot.articles.length > 0 ? 1 : 0));
  const [drawKey, setDrawKey] = useState(0);

  // 切换数据库或筛选条件时刷新当前展示
  useEffect(() => {
    setMode('single');
    setSinglePick(randomOne(filteredSnapshot));
    setTenResult(null);
    setDrawKey((value) => value + 1);
  }, [filteredSnapshot]);

  const handleSingleDraw = () => {
    const picked = randomOne(filteredSnapshot);
    setMode('single');
    setSinglePick(picked);
    setDrawCount((value) => value + 1);
    setDrawKey((value) => value + 1);
  };

  const handleTenDraw = () => {
    const result = tenPull(filteredSnapshot);
    setMode('ten');
    setTenResult(result);
    setDrawCount((value) => value + 1);
    setDrawKey((value) => value + 1);
  };

  const poolCount = filteredSnapshot.articles.length;

  return (
    <section aria-labelledby="tprGachaHeading">
      {/* Stage Header */}
      <div className="mb-3.5 flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <h2
            id="tprGachaHeading"
            className="tpr-font-display m-0 text-[22px] font-bold text-[var(--tpr-fg)]"
          >
            随便看看
          </h2>
          <span className="rounded-full bg-[var(--tpr-accent-soft)] px-2 py-0.5 text-[12px] font-medium text-[var(--tpr-accent-text)]">
            书库拾遗
          </span>
        </div>

        {/* Pool Filter Segmented Control */}
        <div className="tpr-seg-group" role="tablist" aria-label="抽卡卡池筛选">
          {(
            [
              ['all', '全部作品'],
              ['oneshot', '仅短篇'],
              ['series', '仅系列'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={poolFilter === id}
              className={`tpr-seg-btn ${poolFilter === id ? 'is-active' : ''}`}
              onClick={() => setPoolFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Warm Paper Gacha Stage */}
      <div className="tpr-paper-stage flex flex-col gap-5 p-5 sm:p-6">
        {/* Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tpr-border)] pb-4">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="tpr-btn-primary"
              disabled={poolCount === 0}
              onClick={handleSingleDraw}
            >
              <svg
                className="h-4 w-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
              </svg>
              <span>单抽一次</span>
            </button>

            <button
              type="button"
              className="tpr-btn-secondary-accent"
              disabled={poolCount === 0}
              onClick={handleTenDraw}
            >
              <svg
                className="h-4 w-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="6" width="13" height="15" rx="2" />
                <path d="M8 6V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-3" />
              </svg>
              <span>十连巡礼</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[12.5px] text-[var(--tpr-muted)]">
            <button
              type="button"
              aria-pressed={showR18}
              onClick={() => {
                const next = !showR18;
                setR18Override(next === settings.showR18 ? null : next);
              }}
              className={`tpr-filter-toggle min-h-[30px] text-[12px] ${showR18 ? 'is-active' : ''}`}
              title={`全局设置：${settings.showR18 ? '默认显示 R18' : '默认隐藏 R18'}；点击可本次临时覆盖抽卡池`}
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
            <span className="tpr-font-mono-num">当前卡池 {poolCount} 篇</span>
            {blocklist.ids.length > 0 ? (
              <>
                <span aria-hidden="true" className="text-[var(--tpr-border)]">
                  |
                </span>
                <span className="tpr-font-mono-num">已排除 {blocklist.ids.length} 个屏蔽标签</span>
              </>
            ) : null}
            <span aria-hidden="true" className="text-[var(--tpr-border)]">
              |
            </span>
            <span className="tpr-font-mono-num">本次已抽 {drawCount} 次</span>
          </div>
        </div>

        {/* Dynamic Gacha Results */}
        <div aria-live="polite">
          {poolCount === 0 ? (
            <div className="tpr-paper-card p-8 text-center text-[14px] text-[var(--tpr-muted)]">
              当前筛选条件下暂无可抽取作品。
            </div>
          ) : mode === 'single' && singlePick ? (
            (() => {
              const article = singlePick;
              const blockStatus = evaluateWorkBlockStatus(article, snapshot, {
                blockedTagIds: blocklist.idSet,
                hideR18: !showR18,
              });
              const isTempExpanded = tempExpandedIds.has(article.id);
              if (blockStatus.blocked && !isTempExpanded) {
                return (
                  <BlockedWorkCard
                    key={`${article.id}-${drawKey}`}
                    title={article.title}
                    blockStatus={blockStatus}
                    onExpandTemp={() => toggleTempExpand(article.id)}
                  />
                );
              }
              const series = article.seriesId
                ? snapshot.maps.series.get(article.seriesId)
                : undefined;
              const kind = series
                ? series.status === 'completed'
                  ? 'completed'
                  : 'ongoing'
                : 'oneshot';
              const coverUrl = resolveCoverUrl(
                services.platform,
                loadedDir,
                snapshot,
                article.coverImageId,
              );
              const r18 = hasR18PlotTag(snapshot, article.plotTagIds);
              const tags = resolveTags(snapshot, [
                ...article.characterTagIds,
                ...article.plotTagIds,
              ]);
              const creators = formatCreators(snapshot, article.authorIds, article.translatorIds);
              const authorName = firstAuthorName(snapshot, article.authorIds);
              const isFav = favorites.isFavorite('article', article.id);

              return (
                <article
                  key={`${article.id}-${drawKey}`}
                  className="tpr-paper-card tpr-work-card-interactive tpr-gacha-reveal flex flex-col overflow-hidden border-[var(--tpr-accent-border)]"
                  style={{ '--stagger-i': 0 } as React.CSSProperties}
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: DESIGN.md §4.2 整卡点击与键盘可达性规范
                  tabIndex={0}
                  aria-label={`阅读作品：${article.title}`}
                  onClick={(event) => {
                    if (shouldTriggerCardClick(event)) {
                      navigate(`/article/${article.id}`);
                    }
                  }}
                  onKeyDown={(event) =>
                    handleCardKeyDown(event, () => navigate(`/article/${article.id}`))
                  }
                >
                  {blockStatus.blocked && isTempExpanded ? (
                    <TempExpandedBanner
                      blockStatus={blockStatus}
                      onCollapse={() => toggleTempExpand(article.id)}
                    />
                  ) : null}
                  <div className="flex flex-col gap-5 p-5 sm:flex-row sm:p-6">
                    <div className="shrink-0 self-start">
                      <BookCover
                        title={article.title}
                        author={authorName}
                        isSeries={Boolean(series)}
                        r18={r18}
                        coverUrl={coverUrl}
                        size="lg"
                      />
                    </div>

                    <div className="flex min-w-0 flex-1 flex-col justify-between gap-3">
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <WorkStatusBadge
                              kind={kind}
                              chapters={series?.articleIds.length}
                              r18={r18}
                            />
                            <WordCount
                              ids={[article.id]}
                              className="tpr-font-mono-num text-[12.5px] text-[var(--tpr-muted)]"
                            />
                            {!coverUrl ? (
                              <span className="text-[11.5px] text-[var(--tpr-muted)]">
                                · 无封面素笺
                              </span>
                            ) : null}
                          </div>
                          <FavButton
                            active={isFav}
                            onToggle={() => void favorites.toggle('article', article.id)}
                          />
                        </div>

                        <div>
                          <h3 className="tpr-font-display m-0 text-[20px] font-bold leading-snug text-[var(--tpr-fg)]">
                            {article.title}
                          </h3>
                          {creators ? (
                            <p className="mt-1 mb-0 text-[13.5px] text-[var(--tpr-muted)]">
                              {creators}
                            </p>
                          ) : null}
                        </div>

                        <R18Summary
                          summary={article.summary}
                          r18={r18}
                          clampClass="tpr-clamp-3"
                          textClass="text-[14.5px] leading-relaxed"
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--tpr-border-soft)] pt-2.5">
                        <DualTagList tags={tags} maxVisible={5} />
                        <button
                          type="button"
                          className="tpr-btn-primary min-h-[36px] px-4 text-[13.5px]"
                          onClick={(event) => {
                            event.stopPropagation();
                            navigate(`/article/${article.id}`);
                          }}
                        >
                          <span>开始阅读</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })()
          ) : mode === 'ten' && tenResult ? (
            <div>
              <p className="mt-0 mb-3 text-[12.5px] text-[var(--tpr-muted)]">
                {tenResult.depleted
                  ? `当前筛选卡池共 ${tenResult.groupCount} 组（同系列最多出现一篇），已为你全部展开陈列 ${tenResult.picks.length} 篇作品。`
                  : `本次十连巡礼共拾取 ${tenResult.picks.length} 篇馆藏作品（同系列最多一篇），青灰胶囊为角色标签、素纸胶囊为剧情标签。`}
              </p>

              <div className="tpr-gacha-ten-grid">
                {tenResult.picks.map((article, index) => {
                  const blockStatus = evaluateWorkBlockStatus(article, snapshot, {
                    blockedTagIds: blocklist.idSet,
                    hideR18: !showR18,
                  });
                  const isTempExpanded = tempExpandedIds.has(article.id);
                  if (blockStatus.blocked && !isTempExpanded) {
                    return (
                      <BlockedWorkCard
                        key={`${article.id}-${drawKey}`}
                        title={article.title}
                        blockStatus={blockStatus}
                        onExpandTemp={() => toggleTempExpand(article.id)}
                        compact
                      />
                    );
                  }
                  const series = article.seriesId
                    ? snapshot.maps.series.get(article.seriesId)
                    : undefined;
                  const kind = series
                    ? series.status === 'completed'
                      ? 'completed'
                      : 'ongoing'
                    : 'oneshot';
                  const coverUrl = resolveCoverUrl(
                    services.platform,
                    loadedDir,
                    snapshot,
                    article.coverImageId,
                  );
                  const r18 = hasR18PlotTag(snapshot, article.plotTagIds);
                  const tags = resolveTags(snapshot, [
                    ...article.characterTagIds,
                    ...article.plotTagIds,
                  ]);
                  const creators = formatCreators(
                    snapshot,
                    article.authorIds,
                    article.translatorIds,
                  );
                  const authorName = firstAuthorName(snapshot, article.authorIds);
                  const isFav = favorites.isFavorite('article', article.id);

                  return (
                    <article
                      key={`${article.id}-${drawKey}`}
                      className="tpr-paper-card tpr-work-card-interactive tpr-gacha-reveal flex flex-col overflow-hidden"
                      style={{ '--stagger-i': index } as React.CSSProperties}
                      // biome-ignore lint/a11y/noNoninteractiveTabindex: DESIGN.md §4.2 整卡点击与键盘可达性规范
                      tabIndex={0}
                      aria-label={`阅读作品：${article.title}`}
                      onClick={(event) => {
                        if (shouldTriggerCardClick(event)) {
                          navigate(`/article/${article.id}`);
                        }
                      }}
                      onKeyDown={(event) =>
                        handleCardKeyDown(event, () => navigate(`/article/${article.id}`))
                      }
                    >
                      {blockStatus.blocked && isTempExpanded ? (
                        <TempExpandedBanner
                          blockStatus={blockStatus}
                          onCollapse={() => toggleTempExpand(article.id)}
                        />
                      ) : null}
                      <div className="flex gap-3.5 p-4">
                        <div className="shrink-0 self-start">
                          <BookCover
                            title={article.title}
                            author={authorName}
                            isSeries={Boolean(series)}
                            r18={r18}
                            coverUrl={coverUrl}
                            size="sm"
                          />
                        </div>

                        <div className="flex min-w-0 flex-1 flex-col justify-between gap-2.5">
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <WorkStatusBadge
                                  kind={kind}
                                  chapters={series?.articleIds.length}
                                  r18={r18}
                                  compact
                                />
                                <WordCount
                                  ids={[article.id]}
                                  className="tpr-font-mono-num whitespace-nowrap text-[11.5px] text-[var(--tpr-muted)]"
                                />
                              </div>
                              <FavButton
                                active={isFav}
                                onToggle={() => void favorites.toggle('article', article.id)}
                              />
                            </div>

                            <h3 className="tpr-font-display tpr-truncate mt-1.5 mb-0 text-[16px] font-bold leading-snug text-[var(--tpr-fg)]">
                              {article.title}
                            </h3>
                            {creators ? (
                              <p className="tpr-truncate mt-0.5 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                                {creators}
                              </p>
                            ) : null}
                            <div className="mt-1.5">
                              <R18Summary
                                summary={article.summary}
                                r18={r18}
                                clampClass="tpr-clamp-2"
                                textClass="text-[13px]"
                              />
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 border-t border-[var(--tpr-border-soft)] pt-2">
                            <DualTagList tags={tags} maxVisible={3} className="min-w-0" />
                            <button
                              type="button"
                              className="shrink-0 whitespace-nowrap border-0 bg-transparent p-0 text-[12.5px] font-medium text-[var(--tpr-accent-text)] hover:underline"
                              onClick={(event) => {
                                event.stopPropagation();
                                navigate(`/article/${article.id}`);
                              }}
                            >
                              阅读 →
                            </button>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
