import type { DBSnapshot, ReadingHistoryItem } from '@tpr/core';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useServices } from '../../context.js';
import { useFavorites } from '../../favorites/FavoritesProvider.js';
import { WordCount } from '../WordCount.js';
import { BookCover } from '../work/BookCover.js';
import { FavButton } from '../work/FavButton.js';
import {
  firstAuthorName,
  formatCreators,
  handleCardKeyDown,
  resolveCoverUrl,
  shouldTriggerCardClick,
} from '../work/helpers.js';
import { WorkStatusBadge } from '../work/WorkStatusBadge.js';

export interface ContinueReadingBannerProps {
  snapshot: DBSnapshot;
  history: readonly ReadingHistoryItem[];
  onRemoveHistory(articleId: string): Promise<void>;
}

function formatReadTime(iso: string): string {
  if (!iso) return '刚刚';
  return iso.slice(0, 10);
}

/**
 * 区块一：顶部「继续阅读」横幅卡片（DESIGN.md §4.6 & §4.8）。
 * - 正常记录：整卡可点击一键续读，展示 3:4 书封（含素笺兜底）、进度条（100% 转竹青）与当前章节
 * - 失效记录（to === null）：降级为虚线素框 stale 卡片，禁用续读，提供「移除此记录」
 */
export function ContinueReadingBanner({
  snapshot,
  history,
  onRemoveHistory,
}: ContinueReadingBannerProps) {
  const services = useServices();
  const navigate = useNavigate();
  const favorites = useFavorites();
  const loadedDir = services.library.current()?.dir;

  const activeEntry = history.find((entry) => entry.to !== null) ?? null;
  const staleEntry = history.find((entry) => entry.to === null) ?? null;
  const [tab, setTab] = useState<'active' | 'stale'>('active');

  if (!activeEntry && !staleEntry) return null;

  const showingStale = (tab === 'stale' && staleEntry !== null) || activeEntry === null;
  const current = showingStale ? staleEntry : activeEntry;
  if (!current) return null;

  const pct = Math.round(Math.min(1, Math.max(0, current.progress)) * 100);
  const article = snapshot.maps.articles.get(current.articleId);
  const series = current.series ? snapshot.maps.series.get(current.series.id) : undefined;
  const kind = series ? (series.status === 'completed' ? 'completed' : 'ongoing') : 'oneshot';
  const coverUrl = article
    ? resolveCoverUrl(services.platform, loadedDir, snapshot, article.coverImageId)
    : null;
  const creators = article
    ? formatCreators(snapshot, article.authorIds, article.translatorIds)
    : '';
  const authorName = article ? firstAuthorName(snapshot, article.authorIds) : '';
  const chapterLabel = current.series
    ? `《${current.series.title}》${current.series.index !== null ? ` · 第 ${current.series.index} 话` : ''}`
    : '正文阅读中';
  const isFav = !showingStale && favorites.isFavorite('article', current.articleId);

  return (
    <section aria-labelledby="tprContinueHeading">
      <div className="tpr-section-head">
        <div className="tpr-section-title-group">
          <h1 id="tprContinueHeading" className="tpr-section-title">
            继续阅读
          </h1>
          <span className="text-[12.5px] text-[var(--tpr-muted)]">
            上次阅读 · {formatReadTime(current.lastReadAt)}
          </span>
        </div>

        {activeEntry && staleEntry ? (
          <div className="tpr-seg-group" role="tablist" aria-label="最近阅读记录切换">
            <button
              type="button"
              role="tab"
              aria-selected={!showingStale}
              className={`tpr-seg-btn ${!showingStale ? 'is-active' : ''}`}
              onClick={() => setTab('active')}
            >
              当前续读
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={showingStale}
              className={`tpr-seg-btn ${showingStale ? 'is-active' : ''}`}
              onClick={() => setTab('stale')}
            >
              最近记录 · 含失效态
            </button>
          </div>
        ) : null}
      </div>

      {showingStale ? (
        <article className="tpr-stale-card flex flex-col items-start gap-5 p-5 sm:flex-row sm:items-center sm:gap-6 sm:p-6">
          <div className="shrink-0">
            <BookCover title={current.title} isSeries={Boolean(current.series)} size="md" />
          </div>

          <div className="flex w-full min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="tpr-badge-stale">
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
                  <circle cx="12" cy="12" r="9" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
                <span>当前库中未找到</span>
              </span>
              <WorkStatusBadge kind={kind} compact />
              <span className="text-[12.5px] text-[var(--tpr-stale-fg)]">{chapterLabel}</span>
            </div>

            <h2 className="tpr-font-display m-0 text-[20px] font-bold leading-snug text-[var(--tpr-stale-fg)]">
              {current.title}
            </h2>

            <p className="m-0 text-[13.5px] text-[var(--tpr-stale-fg)]">
              原作品已从当前书库移出，你的历史阅读进度（{pct}
              %）仍为你保留。重新导入对应书库后将自动恢复关联。
            </p>

            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="text-[var(--tpr-muted)]">历史保留进度（源文件缺失）</span>
                <span className="tpr-font-mono-num font-semibold text-[var(--tpr-stale-fg)]">
                  {pct}%
                </span>
              </div>
              <div
                className="tpr-progress-track"
                role="progressbar"
                aria-label={`${current.title} 失效记录进度`}
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="tpr-progress-fill is-stale" style={{ width: `${pct}%` }} />
              </div>
            </div>
          </div>

          <div className="tpr-continue-cta-rail">
            <button
              type="button"
              className="tpr-btn-primary w-full"
              disabled
              title="当前书库中未找到此作品源文件"
            >
              <span>无法续读</span>
            </button>
            <button
              type="button"
              className="tpr-btn-ghost tpr-btn-sm tpr-btn-ghost--danger w-full"
              onClick={() => {
                void onRemoveHistory(current.articleId).then(() => {
                  if (activeEntry) setTab('active');
                });
              }}
            >
              移除此记录
            </button>
          </div>
        </article>
      ) : (
        <article
          className="tpr-paper-card tpr-work-card-interactive flex flex-col items-start gap-5 p-5 sm:flex-row sm:items-center sm:gap-6 sm:p-6"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: DESIGN.md §4.2 整卡点击与键盘可达性规范
          tabIndex={0}
          aria-label={`继续阅读：${current.title}`}
          onClick={(event) => {
            if (current.to && shouldTriggerCardClick(event)) {
              navigate(current.to);
            }
          }}
          onKeyDown={(event) => {
            if (current.to) {
              handleCardKeyDown(event, () => navigate(current.to ?? '/'));
            }
          }}
        >
          <div className="shrink-0">
            <BookCover
              title={current.title}
              author={authorName}
              isSeries={Boolean(current.series)}
              r18={current.r18}
              coverUrl={coverUrl}
              size="md"
            />
          </div>

          <div className="flex w-full min-w-0 flex-1 flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <WorkStatusBadge
                  kind={kind}
                  chapters={series?.articleIds.length}
                  r18={current.r18}
                />
                <span className="text-[13px] text-[var(--tpr-muted)]">{chapterLabel}</span>
              </div>
              <FavButton
                active={isFav}
                onToggle={() => void favorites.toggle('article', current.articleId)}
              />
            </div>

            <div>
              <h2
                id="tprContinueTitle"
                className="tpr-font-display tpr-work-card-title m-0 text-[20px] font-bold leading-snug"
              >
                {current.title}
              </h2>
              <p className="mt-1 mb-0 flex flex-wrap items-center gap-1.5 text-[13.5px] text-[var(--tpr-muted)]">
                {creators ? <span>{creators}</span> : null}
                {creators ? <span aria-hidden="true">·</span> : null}
                <WordCount ids={[current.articleId]} className="tpr-font-mono-num" />
              </p>
            </div>

            {current.summary ? (
              <p className="tpr-clamp-2 m-0 text-[14px] text-[var(--tpr-fg-2)]">
                {current.summary}
              </p>
            ) : null}

            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="text-[var(--tpr-muted)]">
                  {pct >= 100 ? '已读完' : `当前阅读进度 ${pct}%`}
                </span>
                <span className="tpr-font-mono-num font-semibold text-[var(--tpr-accent-text)]">
                  {pct}%
                </span>
              </div>
              <div
                className="tpr-progress-track"
                role="progressbar"
                aria-labelledby="tprContinueTitle"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={`tpr-progress-fill ${pct >= 100 ? 'is-done' : ''}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          </div>

          <div className="tpr-continue-cta-rail">
            <button
              type="button"
              className="tpr-btn-primary w-full"
              onClick={(event) => {
                event.stopPropagation();
                if (current.to) navigate(current.to);
              }}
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
                <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
              </svg>
              <span>一键续读</span>
            </button>
            <span className="text-center text-[12px] text-[var(--tpr-muted)]">进入正文阅读器</span>
          </div>
        </article>
      )}
    </section>
  );
}
