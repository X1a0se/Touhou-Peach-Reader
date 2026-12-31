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
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useBlocklist } from '../../blocklist/BlocklistProvider.js';
import { useServices } from '../../context.js';
import { useFavorites } from '../../favorites/FavoritesProvider.js';
import { useReading } from '../../reading/ReadingProvider.js';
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

export type PoolFilter = 'all' | 'oneshot' | 'series';
export type ReadingPoolFilter = 'all' | 'exclude-done' | 'unread';

/**
 * 计算当前抽卡池的稳定签名：仅在数据库、筛选条件或卡池文章集合真正变化时改变，
 * 避免上层 Provider 无关重渲染（或屏蔽集合空重建）误把十连结果重置回单抽框。
 */
export function buildGachaPoolSignature(params: {
  databaseId: string;
  poolFilter: PoolFilter;
  readingFilter: ReadingPoolFilter;
  showR18: boolean;
  displayMode: string;
  articleIds: readonly string[];
}): string {
  return [
    params.databaseId,
    params.poolFilter,
    params.readingFilter,
    params.showR18 ? '1' : '0',
    params.displayMode,
    params.articleIds.join('\u0000'),
  ].join('\u0001');
}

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
  const reading = useReading();
  const loadedDir = services.library.current()?.dir;

  const [poolFilter, setPoolFilter] = useState<PoolFilter>('all');
  const [readingFilter, setReadingFilter] = useState<ReadingPoolFilter>('all');
  const [r18Override, setR18Override] = useState<boolean | null>(null);
  const [tempExpandedIds, setTempExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const showR18 = r18Override ?? settings.showR18;
  const isR18Overridden = r18Override !== null && r18Override !== settings.showR18;
  const displayMode = settings.blockedDisplayMode;

  const readingHistoryForFilter = readingFilter === 'all' ? null : reading.history;
  const readingArticle = reading.article;

  const filteredSnapshot = useMemo<DBSnapshot>(() => {
    const base =
      displayMode === 'hide'
        ? filterArticles(snapshot, snapshot.articles, {
            blockedTagIds: blocklist.idSet,
            hideR18: !showR18,
          })
        : snapshot.articles;
    const byPool =
      poolFilter === 'all'
        ? base
        : base.filter((article) =>
            poolFilter === 'oneshot'
              ? article.type === 'short' && !article.seriesId
              : Boolean(article.seriesId) || article.type === 'series-entry',
          );
    const filtered =
      readingFilter === 'all' || readingHistoryForFilter === null
        ? byPool
        : byPool.filter((article) => {
            const mark = readingArticle(article.id);
            const pct = mark ? Math.round(mark.progress * 100) : 0;
            if (readingFilter === 'unread') return pct === 0;
            return pct < 99;
          });
    return { ...snapshot, articles: filtered };
  }, [
    snapshot,
    poolFilter,
    readingFilter,
    readingHistoryForFilter,
    readingArticle,
    blocklist.idSet,
    showR18,
    displayMode,
  ]);

  const poolSignature = useMemo(
    () =>
      buildGachaPoolSignature({
        databaseId: snapshot.manifest.databaseId,
        poolFilter,
        readingFilter,
        showR18,
        displayMode,
        articleIds: filteredSnapshot.articles.map((article) => article.id),
      }),
    [
      snapshot.manifest.databaseId,
      poolFilter,
      readingFilter,
      showR18,
      displayMode,
      filteredSnapshot.articles,
    ],
  );
  const prevPoolSignatureRef = useRef(poolSignature);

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

  // 仅在数据库或筛选结果真正变化时刷新当前展示，避免上层无关重渲染打断十连结果或首屏二次闪切
  useEffect(() => {
    if (prevPoolSignatureRef.current === poolSignature) return;
    prevPoolSignatureRef.current = poolSignature;
    setMode('single');
    setSinglePick(randomOne(filteredSnapshot));
    setTenResult(null);
    setDrawKey((value) => value + 1);
  }, [poolSignature, filteredSnapshot]);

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
  const blockedArticleCount = useMemo(() => {
    if (blocklist.idSet.size === 0) return 0;
    let count = 0;
    for (const article of snapshot.articles) {
      if (
        article.characterTagIds.some((id) => blocklist.idSet.has(id)) ||
        article.plotTagIds.some((id) => blocklist.idSet.has(id))
      ) {
        count += 1;
      }
    }
    return count;
  }, [snapshot.articles, blocklist.idSet]);
  const hasPoolSetting = poolFilter !== 'all' || readingFilter !== 'all' || isR18Overridden;

  const resetPoolFilters = () => {
    setPoolFilter('all');
    setReadingFilter('all');
    setR18Override(null);
  };

  return (
    <section aria-labelledby="tprGachaHeading">
      {/* Stage Header */}
      <div className="tpr-section-head">
        <div className="tpr-section-title-group">
          <h2 id="tprGachaHeading" className="tpr-section-title">
            随便看看
          </h2>
          <span className="tpr-section-eyebrow-pill">书库拾遗</span>
        </div>
        <span className="text-[12.5px] text-[var(--tpr-muted)]">
          从当前符合条件的本地书库中随机翻阅
        </span>
      </div>

      {/* Warm Paper Gacha Stage */}
      <div className="tpr-paper-stage flex flex-col gap-4 p-5 sm:p-6">
        {/* Layer 1: Primary Draw Buttons + Live Pool & Draw Counters */}
        <div className="tpr-gacha-action-bar">
          <div className="tpr-gacha-draw-actions">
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
                strokeWidth="1.75"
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
                strokeWidth="1.7"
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

          <div className="tpr-gacha-status-cluster">
            <span
              className={`tpr-gacha-pool-count ${poolCount === 0 ? 'tpr-gacha-pool-count--empty' : ''}`}
            >
              <span className="tpr-gacha-pool-dot" aria-hidden="true" />
              <span>当前卡池 {poolCount} 篇</span>
            </span>
            <span aria-hidden="true" className="text-[var(--tpr-border)]">
              ·
            </span>
            <span className="tpr-font-mono-num">本次已抽 {drawCount} 次</span>
            {hasPoolSetting ? (
              <button type="button" onClick={resetPoolFilters} className="tpr-btn-ghost tpr-btn-xs">
                重置筛选
              </button>
            ) : null}
          </div>
        </div>

        {/* Layer 2: Compact Restrained Pool Settings Strip */}
        <section className="tpr-gacha-pool-bar" aria-label="卡池筛选设置">
          <div className="tpr-gacha-pool-filters">
            {/* 篇幅分段 */}
            <div className="tpr-pool-control-unit">
              <span className="tpr-pool-control-label" id="tprPoolScopeLabel">
                篇幅
              </span>
              <div
                className="tpr-seg-group tpr-seg-group--recessed tpr-seg-group--compact"
                role="tablist"
                aria-labelledby="tprPoolScopeLabel"
              >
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

            <span className="tpr-pool-divider" aria-hidden="true" />

            {/* 阅读状态分段 */}
            <div className="tpr-pool-control-unit">
              <span className="tpr-pool-control-label" id="tprPoolStatusLabel">
                阅读状态
              </span>
              <div
                className="tpr-seg-group tpr-seg-group--recessed tpr-seg-group--compact"
                role="tablist"
                aria-labelledby="tprPoolStatusLabel"
              >
                {(
                  [
                    ['all', '全部'],
                    ['exclude-done', '排除已读完'],
                    ['unread', '仅未读'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={readingFilter === id}
                    className={`tpr-seg-btn ${readingFilter === id ? 'is-active' : ''}`}
                    onClick={() => setReadingFilter(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="tpr-gacha-pool-safety">
            {/* R18 临时开关 */}
            <button
              type="button"
              role="switch"
              aria-checked={showR18}
              onClick={() => {
                const next = !showR18;
                setR18Override(next === settings.showR18 ? null : next);
              }}
              className={`tpr-pool-r18-toggle ${showR18 ? 'is-on' : ''}`}
              title={`全局设置：${settings.showR18 ? '默认显示 R18' : '默认隐藏 R18'}；点击可本次临时覆盖抽卡池`}
            >
              <span className="tpr-pool-switch-track" aria-hidden="true">
                <span className="tpr-pool-switch-thumb" />
              </span>
              <span>
                {isR18Overridden ? (showR18 ? '含 R18（本次）' : '隐藏 R18（本次）') : '含 R18'}
              </span>
            </button>

            {/* 屏蔽标签排除计数 */}
            <Link
              to="/settings"
              className="tpr-pool-blocked-pill"
              title="前往设置中心管理全局屏蔽标签"
            >
              <svg
                className="h-[13px] w-[13px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <line x1="9" y1="9" x2="15" y2="15" />
                <line x1="15" y1="9" x2="9" y2="15" />
              </svg>
              <span>屏蔽标签排除</span>
              <span className="tpr-pool-blocked-num">{blockedArticleCount} 篇</span>
            </Link>
          </div>
        </section>

        {/* Dynamic Gacha Results */}
        <div aria-live="polite">
          {poolCount === 0 ? (
            <div className="tpr-paper-card flex flex-col items-center gap-3 p-8 text-center">
              <p className="m-0 text-[14px] text-[var(--tpr-muted)]">
                {readingFilter === 'unread'
                  ? '当前卡池中已没有未读作品，可关闭「仅抽未读」或改用「排除已读完」继续抽取。'
                  : readingFilter === 'exclude-done'
                    ? '当前卡池中的作品已全部读完，关闭「排除已读完」即可重温馆藏。'
                    : '当前筛选条件下暂无可抽取作品。'}
              </p>
              {hasPoolSetting ? (
                <button
                  type="button"
                  onClick={resetPoolFilters}
                  className="tpr-btn-secondary-accent tpr-btn-sm"
                >
                  恢复默认筛选
                </button>
              ) : null}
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
                          <h3 className="tpr-font-display tpr-work-card-title m-0 text-[20px] font-bold leading-snug">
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
                          className="tpr-btn-primary tpr-btn-sm"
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

                            <h3 className="tpr-font-display tpr-work-card-title tpr-truncate mt-1.5 mb-0 text-[16px] font-bold leading-snug">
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
                              className="tpr-btn-link text-[12.5px]"
                              onClick={(event) => {
                                event.stopPropagation();
                                navigate(`/article/${article.id}`);
                              }}
                            >
                              <span>阅读</span>
                              <svg
                                className="tpr-btn-link-arrow h-3.5 w-3.5 shrink-0"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.75"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <polyline points="9 18 15 12 9 6" />
                              </svg>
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
