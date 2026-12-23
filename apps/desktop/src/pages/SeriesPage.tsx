import type { TagRef } from '@tpr/core';
import { getSeriesView, hasR18PlotTag, resolveTags } from '@tpr/core';
import { cn, R18Badge } from '@tpr/ui';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { BackButton } from '../components/BackButton.js';
import { FavoriteButton } from '../components/FavoriteButton.js';
import { FavoriteGroupPopover } from '../components/FavoriteGroupPopover.js';
import { DelayedSkeleton } from '../components/motion/PaperSkeletons.js';
import { WordCount } from '../components/WordCount.js';
import { useServices } from '../context.js';
import { imageSource } from '../lib/images.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useReading } from '../reading/ReadingProvider.js';
import { personSearchState } from '../search/personIntent.js';
import { tagSearchState } from '../search/tagIntent.js';

const STATUS_LABEL: Record<string, string> = {
  ongoing: '连载中',
  completed: '已完结',
};

function SeriesTagLink({ tag, compact = false }: { tag: TagRef; compact?: boolean | undefined }) {
  const isChar = tag.category === 'character';
  return (
    <Link
      to={`/search?q=${encodeURIComponent(tag.name)}`}
      state={tagSearchState(tag)}
      onClick={(event) => event.stopPropagation()}
      className={cn(
        'tpr-tag-chip',
        isChar ? 'tpr-tag-chip--character' : 'tpr-tag-chip--plot',
        compact && 'tpr-tag-chip--sm',
      )}
      title={isChar ? `搜索角色标签：${tag.name}` : `搜索剧情标签：#${tag.name}`}
    >
      {isChar ? (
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
      ) : (
        <span className="tpr-tag-hash" aria-hidden="true">
          #
        </span>
      )}
      <span>{tag.name}</span>
    </Link>
  );
}

function SeriesNavBar() {
  return (
    <div className="tpr-series-nav-bar">
      <BackButton />
      <span className="tpr-series-nav-sep" aria-hidden="true" />
      <nav
        aria-label="面包屑导航"
        className="flex min-w-0 items-center gap-2 text-[13px] text-[var(--tpr-muted)]"
      >
        <Link to="/" className="whitespace-nowrap transition-colors hover:text-[var(--tpr-fg)]">
          首页
        </Link>
        <span className="select-none text-[var(--tpr-border)]" aria-hidden="true">
          /
        </span>
        <Link
          to="/articles"
          className="whitespace-nowrap transition-colors hover:text-[var(--tpr-fg)]"
        >
          文章库
        </Link>
      </nav>
    </div>
  );
}

export function SeriesPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const services = useServices();
  const { snapshot, status } = useLibraryContext();
  const { series: readingSeries } = useReading();

  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const lightboxRef = useRef<HTMLDialogElement>(null);
  const lightboxTriggerRef = useRef<HTMLButtonElement | null>(null);

  const loaded = services.library.current();
  const view =
    snapshot && loaded
      ? getSeriesView(snapshot, id, { dir: loaded.dir, join: services.platform.paths.join })
      : null;

  const illustrationsCount = view?.illustrations.length ?? 0;

  // Sync native <dialog> lightbox open/close and keyboard navigation
  useEffect(() => {
    const dialog = lightboxRef.current;
    if (!dialog) return;

    if (lightboxIndex !== null) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
      if (lightboxTriggerRef.current?.isConnected) {
        lightboxTriggerRef.current.focus();
      }
    }
  }, [lightboxIndex]);

  useEffect(() => {
    if (lightboxIndex === null || illustrationsCount <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setLightboxIndex((prev) =>
          prev === null ? null : (prev - 1 + illustrationsCount) % illustrationsCount,
        );
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setLightboxIndex((prev) => (prev === null ? null : (prev + 1) % illustrationsCount));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIndex, illustrationsCount]);

  if (status === 'loading') {
    return <DelayedSkeleton active variant="detail" />;
  }

  if (!view) {
    return (
      <div className="tpr-series-page flex flex-col gap-5">
        <SeriesNavBar />
        <section
          className="tpr-paper-card tpr-series-empty-box py-20"
          aria-labelledby="series-not-found-title"
        >
          <div className="tpr-series-empty-icon" aria-hidden="true">
            <svg
              className="h-6 w-6"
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
              <path d="M8.5 11h5" />
            </svg>
          </div>
          <h1
            id="series-not-found-title"
            className="tpr-font-display m-0 mb-2 text-[22px] font-bold text-[var(--tpr-fg)]"
          >
            找不到这个系列
          </h1>
          <p className="m-0 mb-6 max-w-[420px] text-[14px] text-[var(--tpr-muted)]">
            系列{' '}
            <code className="tpr-font-mono-num rounded bg-[var(--tpr-surface-warm)] px-1.5 py-0.5 text-[13px] text-[var(--tpr-fg-2)]">
              {id}
            </code>{' '}
            可能已被删除或改名。
          </p>
          <Link to="/articles" className="tpr-btn-primary">
            去文章库
          </Link>
        </section>
      </div>
    );
  }

  const { series } = view;
  const lastRead = readingSeries(series.id);
  // 文章可能被移动/删除，显示时以当前目录为准，避免「上次读到」指向不存在的篇目。
  const lastReadIndex =
    lastRead === null
      ? null
      : view.articles.findIndex((article) => article.id === lastRead.articleId) + 1;
  const lastReadArticle =
    lastReadIndex !== null && lastReadIndex > 0 ? view.articles[lastReadIndex - 1] : null;
  const toUrl = (image: { id: string; file: string }) =>
    loaded ? imageSource(services.platform, loaded.dir, image) : '';

  const isCompleted = series.status === 'completed';
  const statusLabel = STATUS_LABEL[series.status] ?? series.status;
  const hasSeriesR18 = Boolean(snapshot && hasR18PlotTag(snapshot, series.plotTagIds));
  const activeIllustration =
    lightboxIndex !== null ? (view.illustrations[lightboxIndex] ?? null) : null;

  return (
    <article className="tpr-series-page flex flex-col gap-6">
      <SeriesNavBar />

      {/* ==================== 系列头部信息面板（Hero Panel） ==================== */}
      <section className="tpr-paper-card p-6 sm:p-7" aria-labelledby="series-detail-title">
        <div className={cn('tpr-series-hero-layout', !view.cover && 'no-cover')}>
          {view.cover ? (
            <div className="tpr-series-cover-col">
              <div className="tpr-series-cover-frame">
                <img
                  src={toUrl(view.cover)}
                  alt={view.cover.caption ?? `${series.title} 封面`}
                  className="block aspect-[3/4] w-full object-cover"
                  loading="lazy"
                />
              </div>
            </div>
          ) : null}

          <div className="flex min-w-0 flex-col gap-4">
            {/* 1. 状态与收藏行 */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="tpr-badge-series">系列</span>
                <span className={isCompleted ? 'tpr-badge-completed' : 'tpr-badge-ongoing'}>
                  {statusLabel}
                </span>
                {hasSeriesR18 ? <R18Badge /> : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <FavoriteButton kind="series" id={series.id} className="tpr-btn-fav-series" />
                <FavoriteGroupPopover kind="series" id={series.id} variant="default" />
              </div>
            </div>

            {/* 2. 标题与简介 */}
            <div className="flex flex-col gap-2.5">
              <h1
                id="series-detail-title"
                className="tpr-font-display m-0 text-[26px] font-bold leading-[1.3] tracking-[-0.015em] text-[var(--tpr-fg)] sm:text-[30px]"
              >
                {series.title}
              </h1>
              {series.summary ? (
                <p className="m-0 text-[14.5px] leading-[1.7] text-[var(--tpr-fg-2)]">
                  {series.summary}
                </p>
              ) : null}
            </div>

            {/* 3. 继续阅读提示条（条件展示） */}
            {lastRead && lastReadArticle && lastReadIndex !== null ? (
              <div className="tpr-series-continue-bar">
                <div className="flex min-w-0 items-center gap-2.5">
                  <svg
                    className="h-4 w-4 shrink-0 text-[var(--tpr-accent-text)]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                    <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                  </svg>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-semibold text-[var(--tpr-accent-text)]">
                      上次读到第 {lastReadIndex} 篇（{lastRead.lastReadAt.slice(0, 10)}）
                    </div>
                    <div className="tpr-truncate text-[12px] text-[var(--tpr-fg-2)]">
                      第 {String(lastReadIndex).padStart(2, '0')} 篇 · {lastReadArticle.title}
                    </div>
                  </div>
                </div>
                <Link
                  to={`/article/${lastReadArticle.id}`}
                  className="tpr-btn-primary shrink-0 text-[13.5px]"
                >
                  从上次位置继续阅读 →
                </Link>
              </div>
            ) : null}

            {/* 4. 6 项元数据网格（<dl>） */}
            <dl className="tpr-series-meta-dl">
              {view.authors.length > 0 ? (
                <div className="tpr-series-meta-item">
                  <dt>作者</dt>
                  <dd className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
                    {view.authors.map((person, index) => (
                      <span key={person.id} className="inline-flex items-center">
                        {index > 0 ? (
                          <span className="text-[var(--tpr-muted)]" aria-hidden="true">
                            、
                          </span>
                        ) : null}
                        <Link
                          to={`/search?q=${encodeURIComponent(person.name)}`}
                          state={personSearchState(person, 'author')}
                          className="tpr-series-meta-link"
                        >
                          {person.name}
                        </Link>
                      </span>
                    ))}
                  </dd>
                </div>
              ) : null}

              {view.translators.length > 0 ? (
                <div className="tpr-series-meta-item">
                  <dt>译者</dt>
                  <dd className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
                    {view.translators.map((person, index) => (
                      <span key={person.id} className="inline-flex items-center">
                        {index > 0 ? (
                          <span className="text-[var(--tpr-muted)]" aria-hidden="true">
                            、
                          </span>
                        ) : null}
                        <Link
                          to={`/search?q=${encodeURIComponent(person.name)}`}
                          state={personSearchState(person, 'translator')}
                          className="tpr-series-meta-link"
                        >
                          {person.name}
                        </Link>
                      </span>
                    ))}
                  </dd>
                </div>
              ) : null}

              <div className="tpr-series-meta-item">
                <dt>篇数</dt>
                <dd className="tpr-font-mono-num">{view.articles.length} 篇</dd>
              </div>

              <div className="tpr-series-meta-item">
                <dt>更新</dt>
                <dd className="tpr-font-mono-num">{series.updatedAt.slice(0, 10)}</dd>
              </div>

              <div className="tpr-series-meta-item">
                <dt>总字数</dt>
                <dd className="tpr-font-mono-num">
                  <WordCount ids={view.articles.map((article) => article.id)} />
                </dd>
              </div>

              {view.sourceUrl ? (
                <div className="tpr-series-meta-item">
                  <dt>原出处</dt>
                  <dd>
                    <button
                      type="button"
                      onClick={() => {
                        if (view.sourceUrl) {
                          void services.platform.opener.openExternal(view.sourceUrl);
                        }
                      }}
                      title={view.sourceUrl}
                      className="tpr-series-source-btn"
                    >
                      <span>打开原出处</span>
                      <span aria-hidden="true">↗</span>
                    </button>
                  </dd>
                </div>
              ) : null}
            </dl>

            {/* 5. 合并标签区（角色标签在前，剧情标签在后） */}
            {view.characterTags.length > 0 || view.plotTags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {view.characterTags.map((tag) => (
                  <SeriesTagLink key={tag.id} tag={tag} />
                ))}
                {view.plotTags.map((tag) => (
                  <SeriesTagLink key={tag.id} tag={tag} />
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </section>

      {/* ==================== 章节目录面板 ==================== */}
      <section className="tpr-paper-card overflow-hidden" aria-labelledby="series-toc-heading">
        <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--tpr-border-soft)] px-5 py-4 sm:px-6">
          <div className="flex items-baseline gap-3">
            <h2
              id="series-toc-heading"
              className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
            >
              目录
            </h2>
            <span className="tpr-font-mono-num text-[13px] text-[var(--tpr-muted)]">
              {view.articles.length === 0
                ? '共 0 篇'
                : `共 ${view.articles.length} 篇，按系列顺序排列`}
            </span>
          </div>
        </header>

        {view.articles.length === 0 ? (
          <div className="tpr-series-empty-box">
            <div className="tpr-series-empty-icon" aria-hidden="true">
              <svg
                className="h-6 w-6"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
                <line x1="9" y1="8" x2="15" y2="8" />
                <line x1="9" y1="12" x2="13" y2="12" />
              </svg>
            </div>
            <h3 className="tpr-font-display m-0 mb-1.5 text-[17px] font-bold text-[var(--tpr-fg)]">
              这个系列还没有收录文章
            </h3>
            <p className="m-0 max-w-[360px] text-[13.5px] text-[var(--tpr-muted)]">
              在编辑器里把文章勾选进这个系列即可。
            </p>
          </div>
        ) : (
          <ol className="tpr-series-chapter-list">
            {view.articles.map((article, index) => {
              const isLastRead = lastReadArticle?.id === article.id;
              const num = String(index + 1).padStart(2, '0');
              const articleTags = snapshot
                ? resolveTags(snapshot, [...article.characterTagIds, ...article.plotTagIds]).slice(
                    0,
                    4,
                  )
                : [];
              const hasChapterR18 = Boolean(
                snapshot && hasR18PlotTag(snapshot, article.plotTagIds),
              );

              return (
                <li
                  key={article.id}
                  className={cn('tpr-series-chapter-row', isLastRead && 'is-last-read')}
                  onClick={(event) => {
                    const target = event.target as HTMLElement | null;
                    if (target?.closest('a, button')) return;
                    const selection = window.getSelection?.()?.toString().trim();
                    if (selection) return;
                    navigate(`/article/${article.id}`);
                  }}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      navigate(`/article/${article.id}`);
                    }
                  }}
                >
                  <span className="tpr-series-chapter-index">{num}</span>

                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`/article/${article.id}`}
                        aria-current={isLastRead ? 'true' : undefined}
                        className="tpr-series-chapter-title"
                      >
                        {article.title}
                      </Link>
                      {isLastRead ? <span className="tpr-badge-last-read">上次读到</span> : null}
                      {hasChapterR18 ? <R18Badge /> : null}
                    </div>

                    {article.summary ? (
                      <p className="tpr-series-chapter-excerpt tpr-truncate m-0">
                        {article.summary}
                      </p>
                    ) : null}

                    {articleTags.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {articleTags.map((tag) => (
                          <SeriesTagLink key={tag.id} tag={tag} compact />
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <WordCount ids={[article.id]} className="tpr-series-chapter-words" />
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {/* ==================== 系列插图区块（条件展示） ==================== */}
      {view.illustrations.length > 0 ? (
        <section
          className="tpr-paper-card p-5 sm:p-6"
          aria-labelledby="series-illustrations-heading"
        >
          <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-3">
              <h2
                id="series-illustrations-heading"
                className="tpr-font-display m-0 text-[19px] font-bold text-[var(--tpr-fg)]"
              >
                系列插图
              </h2>
              <span className="tpr-font-mono-num text-[13px] text-[var(--tpr-muted)]">
                共 {view.illustrations.length} 幅
              </span>
            </div>
            <span className="text-[12px] text-[var(--tpr-muted)]">点击插图可查看大图</span>
          </header>

          <div className="tpr-series-gallery-grid">
            {view.illustrations.map((image, idx) => (
              <figure key={image.id} className="tpr-series-gallery-card">
                <button
                  type="button"
                  className="tpr-series-gallery-img-btn"
                  aria-label={`查看大图：${image.caption ?? `系列插图 ${idx + 1}`}`}
                  onClick={(event) => {
                    lightboxTriggerRef.current = event.currentTarget;
                    setLightboxIndex(idx);
                  }}
                >
                  <img
                    src={toUrl(image)}
                    alt={image.caption ?? '系列插图'}
                    className="block w-full object-cover"
                    loading="lazy"
                  />
                </button>
                {image.caption ? (
                  <figcaption className="tpr-series-gallery-caption">{image.caption}</figcaption>
                ) : null}
              </figure>
            ))}
          </div>
        </section>
      ) : null}

      {/* ==================== 插图查看大图灯箱（原生 <dialog>） ==================== */}
      <dialog
        ref={lightboxRef}
        className="tpr-series-lightbox"
        aria-labelledby="series-lightbox-title"
        onCancel={(event) => {
          event.preventDefault();
          setLightboxIndex(null);
        }}
        onClick={(event) => {
          if (event.target === lightboxRef.current) {
            setLightboxIndex(null);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setLightboxIndex(null);
          }
        }}
      >
        {activeIllustration && lightboxIndex !== null ? (
          <>
            <div className="flex items-center justify-between gap-3 border-b border-[var(--tpr-lightbox-divider)] px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-3">
                <span className="tpr-font-mono-num whitespace-nowrap text-[12px] text-[var(--tpr-lightbox-counter)]">
                  {lightboxIndex + 1} / {view.illustrations.length}
                </span>
                <h3
                  id="series-lightbox-title"
                  className="tpr-truncate m-0 text-[14px] font-medium text-[var(--tpr-lightbox-fg)]"
                >
                  {activeIllustration.caption ?? '系列插图'}
                </h3>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  className="tpr-series-lightbox-btn"
                  disabled={view.illustrations.length <= 1}
                  aria-label="上一张插图"
                  onClick={() =>
                    setLightboxIndex(
                      (lightboxIndex - 1 + view.illustrations.length) % view.illustrations.length,
                    )
                  }
                >
                  上一张
                </button>
                <button
                  type="button"
                  className="tpr-series-lightbox-btn"
                  disabled={view.illustrations.length <= 1}
                  aria-label="下一张插图"
                  onClick={() => setLightboxIndex((lightboxIndex + 1) % view.illustrations.length)}
                >
                  下一张
                </button>
                <button
                  type="button"
                  className="tpr-series-lightbox-btn"
                  aria-label="关闭大图预览"
                  onClick={() => setLightboxIndex(null)}
                >
                  关闭
                </button>
              </div>
            </div>
            <div className="tpr-series-lightbox-stage">
              <img src={toUrl(activeIllustration)} alt={activeIllustration.caption ?? '系列插图'} />
            </div>
            {activeIllustration.caption ? (
              <div className="border-t border-[var(--tpr-lightbox-divider)] px-5 py-3 text-[13px] leading-[1.6] text-[var(--tpr-lightbox-fg-2)]">
                {activeIllustration.caption}
              </div>
            ) : null}
          </>
        ) : null}
      </dialog>
    </article>
  );
}
