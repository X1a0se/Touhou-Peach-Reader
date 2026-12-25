import {
  type DBSnapshot,
  type FeaturedCard,
  filterArticles,
  filterFeaturedCards,
  getFeaturedCards,
  hasR18PlotTag,
  resolveTags,
} from '@tpr/core';
import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useBlocklist } from '../../blocklist/BlocklistProvider.js';
import { useServices } from '../../context.js';
import { useFavorites } from '../../favorites/FavoritesProvider.js';
import { useSettingsContext } from '../../settings/SettingsProvider.js';
import { WordCount } from '../WordCount.js';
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

export interface CuratedPicksGridProps {
  snapshot: DBSnapshot;
}

/**
 * 区块三：底部「精选速览」区块（DESIGN.md §4.2 & index.html 原型）。
 * - 优先读取数据库 featured.json 中的精选短文与精选系列（含推荐人署名与编者推荐语，纯实色纸面块）
 * - 若当前数据库无精选配置，优雅回退展示最近更新的 4 篇作品
 */
export function CuratedPicksGrid({ snapshot }: CuratedPicksGridProps) {
  const services = useServices();
  const navigate = useNavigate();
  const favorites = useFavorites();
  const blocklist = useBlocklist();
  const { settings } = useSettingsContext();
  const loadedDir = services.library.current()?.dir;

  const featuredCards = useMemo<FeaturedCard[]>(() => {
    if (!loadedDir) return [];
    const opts = { dir: loadedDir, join: services.platform.paths.join };
    const filterOpts = { blockedTagIds: blocklist.ids, hideR18: !settings.showR18 };
    const shorts = filterFeaturedCards(
      snapshot,
      getFeaturedCards(snapshot, opts, 'short').filter((c) => c.status === 'ok'),
      filterOpts,
    );
    const series = filterFeaturedCards(
      snapshot,
      getFeaturedCards(snapshot, opts, 'series').filter((c) => c.status === 'ok'),
      filterOpts,
    );
    // 交错合并精选短文与精选系列，取前 4 条
    const merged: FeaturedCard[] = [];
    const maxLen = Math.max(shorts.length, series.length);
    for (let i = 0; i < maxLen && merged.length < 4; i += 1) {
      const s = shorts[i];
      if (s && merged.length < 4) merged.push(s);
      const ser = series[i];
      if (ser && merged.length < 4) merged.push(ser);
    }
    return merged;
  }, [snapshot, loadedDir, services.platform.paths.join, blocklist.ids, settings.showR18]);

  const recentArticles = useMemo(() => {
    if (featuredCards.length > 0) return [];
    return filterArticles(snapshot, snapshot.articles, {
      blockedTagIds: blocklist.ids,
      hideR18: !settings.showR18,
    })
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
      .slice(0, 4);
  }, [snapshot, featuredCards.length, blocklist.ids, settings.showR18]);

  const hasCurated = featuredCards.length > 0;
  if (!hasCurated && recentArticles.length === 0) return null;
  const shownCount = hasCurated ? featuredCards.length : recentArticles.length;

  return (
    <section aria-labelledby="tprCuratedHeading">
      <div className="tpr-section-head">
        <div className="tpr-section-title-group">
          <h2 id="tprCuratedHeading" className="tpr-section-title">
            {hasCurated ? '精选速览' : '最近更新'}
          </h2>
          <span className="text-[12.5px] text-[var(--tpr-muted)]">
            {hasCurated ? `编委私藏荐书 · ${shownCount} 篇` : `最近收录 · ${shownCount} 篇`}
          </span>
        </div>
        <button
          type="button"
          className="tpr-btn-ghost"
          onClick={() => navigate(hasCurated ? '/featured/short' : '/articles')}
        >
          <span>{hasCurated ? '查看全部精选' : '查看全部文章'}</span>
          <svg
            className="h-3.5 w-3.5 shrink-0"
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

      <div className="tpr-curated-grid">
        {hasCurated
          ? featuredCards.map((card) => {
              const isSeries = card.targetType === 'series';
              const seriesObj = isSeries ? snapshot.maps.series.get(card.targetId) : undefined;
              const articleObj = !isSeries ? snapshot.maps.articles.get(card.targetId) : undefined;
              const kind = isSeries
                ? seriesObj?.status === 'completed'
                  ? 'completed'
                  : 'ongoing'
                : 'oneshot';
              const authorIds = isSeries
                ? (seriesObj?.authorIds ?? [])
                : (articleObj?.authorIds ?? []);
              const translatorIds = !isSeries ? (articleObj?.translatorIds ?? []) : [];
              const creators = formatCreators(snapshot, authorIds, translatorIds);
              const authorName = firstAuthorName(snapshot, authorIds);
              const coverUrl = resolveCoverUrl(
                services.platform,
                loadedDir,
                snapshot,
                card.cover?.id,
              );
              const wordIds = isSeries ? (seriesObj?.articleIds ?? []) : [card.targetId];
              const favKind = isSeries ? 'series' : 'article';
              const isFav = favorites.isFavorite(favKind, card.targetId);
              const firstRec = card.recommendations[0];
              const targetTo =
                card.to ?? (isSeries ? `/series/${card.targetId}` : `/article/${card.targetId}`);

              return (
                <article
                  key={card.key}
                  className="tpr-paper-card tpr-work-card-interactive flex flex-col justify-between gap-4 p-5"
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: DESIGN.md §4.2 整卡点击与键盘可达性规范
                  tabIndex={0}
                  aria-label={`阅读精选作品：${card.title}`}
                  onClick={(event) => {
                    if (shouldTriggerCardClick(event)) {
                      navigate(targetTo);
                    }
                  }}
                  onKeyDown={(event) => handleCardKeyDown(event, () => navigate(targetTo))}
                >
                  <div className="flex gap-4">
                    <div className="shrink-0 self-start">
                      <BookCover
                        title={card.title}
                        author={authorName}
                        isSeries={isSeries}
                        r18={card.r18}
                        coverUrl={coverUrl}
                        size="md"
                      />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <WorkStatusBadge
                            kind={kind}
                            chapters={seriesObj?.articleIds.length}
                            r18={card.r18}
                            compact
                          />
                          <WordCount
                            ids={wordIds}
                            className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]"
                          />
                        </div>
                        <FavButton
                          active={isFav}
                          onToggle={() => void favorites.toggle(favKind, card.targetId)}
                        />
                      </div>
                      <h3 className="tpr-font-display tpr-work-card-title tpr-clamp-2 m-0 text-[17.5px] font-bold leading-snug">
                        {card.title}
                      </h3>
                      {creators ? (
                        <p className="tpr-truncate m-0 text-[13px] text-[var(--tpr-muted)]">
                          {creators}
                        </p>
                      ) : null}
                      <div className="mt-1">
                        <R18Summary
                          summary={card.summary}
                          r18={card.r18}
                          clampClass="tpr-clamp-2"
                          textClass="text-[13.5px]"
                        />
                      </div>
                    </div>
                  </div>

                  {/* 编者推荐语 + 推荐人署名（纯实色纸面块，禁止左彩条） */}
                  {firstRec ? (
                    <div className="rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-3.5 py-2.5">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold tracking-wider text-[var(--tpr-meta)]">
                          编者推荐
                        </span>
                        <span className="text-[11.5px] text-[var(--tpr-muted)]">
                          推荐人：{firstRec.author || '馆藏编委'}
                        </span>
                      </div>
                      <p className="tpr-clamp-3 m-0 text-[13px] leading-relaxed text-[var(--tpr-fg-2)]">
                        {firstRec.text}
                      </p>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between gap-2 border-t border-[var(--tpr-border-soft)] pt-2.5">
                    <DualTagList tags={card.tags} maxVisible={5} />
                    <button
                      type="button"
                      className="tpr-btn-link"
                      onClick={(event) => {
                        event.stopPropagation();
                        navigate(targetTo);
                      }}
                    >
                      <span>进入阅读</span>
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
                </article>
              );
            })
          : recentArticles.map((article) => {
              const series = article.seriesId
                ? snapshot.maps.series.get(article.seriesId)
                : undefined;
              const kind = series
                ? series.status === 'completed'
                  ? 'completed'
                  : 'ongoing'
                : 'oneshot';
              const r18 = hasR18PlotTag(snapshot, article.plotTagIds);
              const tags = resolveTags(snapshot, [
                ...article.characterTagIds,
                ...article.plotTagIds,
              ]);
              const creators = formatCreators(snapshot, article.authorIds, article.translatorIds);
              const authorName = firstAuthorName(snapshot, article.authorIds);
              const coverUrl = resolveCoverUrl(
                services.platform,
                loadedDir,
                snapshot,
                article.coverImageId,
              );
              const isFav = favorites.isFavorite('article', article.id);
              const targetTo = `/article/${article.id}`;

              return (
                <article
                  key={article.id}
                  className="tpr-paper-card tpr-work-card-interactive flex flex-col justify-between gap-4 p-5"
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: DESIGN.md §4.2 整卡点击与键盘可达性规范
                  tabIndex={0}
                  aria-label={`阅读作品：${article.title}`}
                  onClick={(event) => {
                    if (shouldTriggerCardClick(event)) {
                      navigate(targetTo);
                    }
                  }}
                  onKeyDown={(event) => handleCardKeyDown(event, () => navigate(targetTo))}
                >
                  <div className="flex gap-4">
                    <div className="shrink-0 self-start">
                      <BookCover
                        title={article.title}
                        author={authorName}
                        isSeries={Boolean(series)}
                        r18={r18}
                        coverUrl={coverUrl}
                        size="md"
                      />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <WorkStatusBadge
                            kind={kind}
                            chapters={series?.articleIds.length}
                            r18={r18}
                            compact
                          />
                          <WordCount
                            ids={[article.id]}
                            className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]"
                          />
                        </div>
                        <FavButton
                          active={isFav}
                          onToggle={() => void favorites.toggle('article', article.id)}
                        />
                      </div>
                      <h3 className="tpr-font-display tpr-work-card-title tpr-clamp-2 m-0 text-[17.5px] font-bold leading-snug">
                        {article.title}
                      </h3>
                      {creators ? (
                        <p className="tpr-truncate m-0 text-[13px] text-[var(--tpr-muted)]">
                          {creators}
                        </p>
                      ) : null}
                      <div className="mt-1">
                        <R18Summary
                          summary={article.summary}
                          r18={r18}
                          clampClass="tpr-clamp-2"
                          textClass="text-[13.5px]"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-[var(--tpr-border-soft)] pt-2.5">
                    <DualTagList tags={tags} maxVisible={5} />
                    <button
                      type="button"
                      className="tpr-btn-link"
                      onClick={(event) => {
                        event.stopPropagation();
                        navigate(targetTo);
                      }}
                    >
                      <span>进入阅读</span>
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
                </article>
              );
            })}
      </div>
    </section>
  );
}
