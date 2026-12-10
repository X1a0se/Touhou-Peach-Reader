import { getSeriesView, hasR18PlotTag, resolveTags } from '@tpr/core';
import { Button, cn, EmptyState, Panel, R18Badge, SectionHeading, TagChip } from '@tpr/ui';
import { Link, useParams } from 'react-router';
import { FavoriteButton } from '../components/FavoriteButton.js';
import { TagLinks } from '../components/TagLinks.js';
import { WordCount } from '../components/WordCount.js';
import { useServices } from '../context.js';
import { imageSource } from '../lib/images.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useEntryMotion, useLocalEnter } from '../motion/useLocalEnter.js';
import { useReading } from '../reading/ReadingProvider.js';
import { personSearchState } from '../search/personIntent.js';
import { tagSearchState } from '../search/tagIntent.js';

const STATUS_LABEL: Record<string, string> = {
  ongoing: '连载中',
  completed: '已完结',
};

const STATUS_STYLE: Record<string, string> = {
  ongoing: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  completed: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
};

export function SeriesPage() {
  const { id = '' } = useParams();
  const services = useServices();
  const { snapshot, status } = useLibraryContext();
  const { series: readingSeries } = useReading();

  const loaded = services.library.current();
  const view =
    snapshot && loaded
      ? getSeriesView(snapshot, id, { dir: loaded.dir, join: services.platform.paths.join })
      : null;
  const entryMotion = useEntryMotion('series', id, view !== null);
  const headerRef = useLocalEnter<HTMLDivElement>(entryMotion);

  if (status === 'loading') {
    return <p className="text-sm text-muted-foreground">载入中…</p>;
  }

  if (!view) {
    return (
      <div className="flex flex-col gap-4">
        <nav className="text-sm text-muted-foreground">
          <Link to="/" className="hover:text-accent">
            首页
          </Link>
        </nav>
        <EmptyState
          icon="📚"
          title="找不到这个系列"
          description={`系列 ${id} 可能已被删除或改名。`}
          action={
            <Link to="/articles">
              <Button size="sm">去文章库</Button>
            </Link>
          }
        />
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

  return (
    <article className="flex flex-col gap-6">
      <nav className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-accent">
          首页
        </Link>
        <span>/</span>
        <Link to="/articles" className="hover:text-accent">
          文章库
        </Link>
      </nav>

      <Panel className="relative overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-24 -right-10 h-56 w-56 rounded-full bg-accent-soft blur-2xl"
        />
        <div className="relative flex flex-col gap-4 sm:flex-row">
          {view.cover ? (
            <img
              src={toUrl(view.cover)}
              alt={view.cover.caption ?? '封面'}
              className="h-56 w-40 shrink-0 self-start rounded-xl border border-border object-cover shadow-sm"
              loading="lazy"
            />
          ) : null}

          <div ref={headerRef} className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full bg-violet-500/10 px-2 py-0.5 font-medium text-violet-700 dark:text-violet-300">
                系列
              </span>
              <span
                className={cn(
                  'rounded-full border px-2 py-0.5',
                  STATUS_STYLE[series.status] ?? 'border-border',
                )}
              >
                {STATUS_LABEL[series.status] ?? series.status}
              </span>
              {snapshot && hasR18PlotTag(snapshot, series.plotTagIds) ? <R18Badge /> : null}
              <span className="ml-auto flex items-center gap-2">
                <FavoriteButton kind="series" id={series.id} />
              </span>
            </div>

            <h1 className="tpr-heading text-2xl font-semibold tracking-tight">{series.title}</h1>
            {series.summary ? (
              <p className="text-sm leading-6 text-muted-foreground">{series.summary}</p>
            ) : null}
            {lastRead && lastReadArticle ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>
                  上次读到第 {lastReadIndex} 篇（{lastRead.lastReadAt.slice(0, 10)}）
                </span>
                <Link
                  to={`/article/${lastReadArticle.id}`}
                  className="rounded-full border border-accent/40 bg-accent-soft px-2.5 py-0.5 font-medium text-accent transition-opacity hover:opacity-80"
                >
                  从上次位置继续阅读 →
                </Link>
              </div>
            ) : null}

            <dl className="grid grid-cols-[4rem_1fr] gap-x-3 gap-y-1.5 text-sm">
              {view.authors.length > 0 ? (
                <>
                  <dt className="text-muted-foreground">作者</dt>
                  <dd className="flex flex-wrap items-center gap-x-1 gap-y-1">
                    {view.authors.map((person, index) => (
                      <span key={person.id} className="inline-flex items-center">
                        {index > 0 ? <span className="text-muted-foreground">、</span> : null}
                        <Link
                          to={`/search?q=${encodeURIComponent(person.name)}`}
                          state={personSearchState(person, 'author')}
                          className="hover:text-accent"
                        >
                          {person.name}
                        </Link>
                      </span>
                    ))}
                  </dd>
                </>
              ) : null}
              {view.translators.length > 0 ? (
                <>
                  <dt className="text-muted-foreground">译者</dt>
                  <dd className="flex flex-wrap items-center gap-x-1 gap-y-1">
                    {view.translators.map((person, index) => (
                      <span key={person.id} className="inline-flex items-center">
                        {index > 0 ? <span className="text-muted-foreground">、</span> : null}
                        <Link
                          to={`/search?q=${encodeURIComponent(person.name)}`}
                          state={personSearchState(person, 'translator')}
                          className="hover:text-accent"
                        >
                          {person.name}
                        </Link>
                      </span>
                    ))}
                  </dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">篇数</dt>
              <dd>{view.articles.length}</dd>
              <dt className="text-muted-foreground">更新</dt>
              <dd>{series.updatedAt.slice(0, 10)}</dd>
              <dt className="text-muted-foreground">总字数</dt>
              <dd>
                <WordCount ids={view.articles.map((article) => article.id)} />
              </dd>
              {view.sourceUrl ? (
                <>
                  <dt className="text-muted-foreground">原出处</dt>
                  <dd>
                    <button
                      type="button"
                      onClick={() => {
                        if (view.sourceUrl)
                          void services.platform.opener.openExternal(view.sourceUrl);
                      }}
                      className="break-all text-left text-sm text-accent underline underline-offset-2 hover:opacity-80"
                    >
                      {view.sourceUrl}
                    </button>
                  </dd>
                </>
              ) : null}
            </dl>

            {(view.characterTags.length > 0 || view.plotTags.length > 0) && (
              <div className="flex flex-wrap gap-2">
                {[...view.characterTags, ...view.plotTags].map((tag) => (
                  <Link
                    key={tag.id}
                    to={`/search?q=${encodeURIComponent(tag.name)}`}
                    state={tagSearchState(tag)}
                  >
                    <TagChip name={tag.name} category={tag.category} />
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>
      </Panel>

      <Panel>
        <SectionHeading
          title="目录"
          description={`共 ${view.articles.length} 篇，按系列顺序排列`}
        />
        {view.articles.length === 0 ? (
          <EmptyState
            className="mt-3"
            icon="📖"
            title="这个系列还没有收录文章"
            description="在编辑器里把文章勾选进这个系列即可。"
          />
        ) : (
          <ol className="mt-3 flex flex-col divide-y divide-border">
            {view.articles.map((article, index) => (
              <li
                key={article.id}
                className={cn(
                  'flex flex-col gap-1 py-3',
                  lastReadArticle?.id === article.id && 'bg-accent-soft/40',
                )}
              >
                <Link
                  to={`/article/${article.id}`}
                  aria-current={lastReadArticle?.id === article.id ? 'true' : undefined}
                  className="group flex items-baseline gap-3 text-sm"
                >
                  <span className="w-7 shrink-0 text-right font-mono text-xs text-accent">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="truncate font-medium group-hover:text-accent">
                    {article.title}
                  </span>
                  {lastReadArticle?.id === article.id ? (
                    <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[0.65rem] text-accent">
                      上次读到
                    </span>
                  ) : null}
                  {snapshot && hasR18PlotTag(snapshot, article.plotTagIds) ? <R18Badge /> : null}
                  {article.summary ? (
                    <span className="ml-2 hidden truncate text-xs text-muted-foreground sm:inline">
                      {article.summary}
                    </span>
                  ) : null}
                  <WordCount
                    ids={[article.id]}
                    className="ml-auto shrink-0 text-xs text-muted-foreground"
                  />
                </Link>
                <TagLinks
                  tags={
                    snapshot
                      ? resolveTags(snapshot, [...article.characterTagIds, ...article.plotTagIds])
                      : []
                  }
                  limit={4}
                  className="pl-10"
                />
              </li>
            ))}
          </ol>
        )}
      </Panel>

      {view.illustrations.length > 0 ? (
        <section className="flex flex-col gap-5">
          <h2 className="text-sm font-medium text-muted-foreground">系列插图</h2>
          {view.illustrations.map((image) => (
            <figure key={image.id} className="flex flex-col gap-2">
              <img
                src={toUrl(image)}
                alt={image.caption ?? '系列插图'}
                className="w-full rounded-xl border border-border"
                loading="lazy"
              />
              {image.caption ? (
                <figcaption className="text-center text-xs text-muted-foreground">
                  {image.caption}
                </figcaption>
              ) : null}
            </figure>
          ))}
        </section>
      ) : null}
    </article>
  );
}
