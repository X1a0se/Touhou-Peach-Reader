import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { type ArticleDraftPayload, ArticlesPanel } from '../components/editor/ArticlesPanel.js';
import {
  type AuthorDraftPayload,
  AuthorsPanel,
  type TagDraftPayload,
  TagsPanel,
} from '../components/editor/AuthorsAndTagsPanels.js';
import {
  BatchImportDialog,
  type BatchImportMode,
  type BatchImportResult,
} from '../components/editor/BatchImportDialog.js';
import {
  type CreditsDraftPayload,
  CreditsPanel,
  type FeaturedDraftPayload,
  FeaturedPanel,
  ImagesPanel,
} from '../components/editor/MediaAndMetaPanels.js';
import { type SeriesDraftPayload, SeriesPanel } from '../components/editor/SeriesPanel.js';
import {
  EDITOR_TABS,
  type EditorTab,
  EditorTabIcon,
  errorText,
  type RunReceipt,
} from '../components/editor/shared.js';
import { useServices } from '../context.js';
import { RecentProvider } from '../editor/RecentProvider.js';
import {
  EDITOR_KIND_LABEL,
  EDITOR_KINDS,
  type EditorKind,
  type EditorSearchHit,
  searchEditor,
} from '../editor/search.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { type EditorEnter, editorEnter } from '../motion/editorMotion.js';
import { useEditorEnter } from '../motion/useEditorEnter.js';
import { useReducedMotion } from '../motion/useReducedMotion.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

export type {
  ArticleDraftPayload,
  AuthorDraftPayload,
  CreditsDraftPayload,
  FeaturedDraftPayload,
  SeriesDraftPayload,
  TagDraftPayload,
};

/**
 * 编辑器页：整页套一层「最近使用」排序，按库隔离。
 * 文章/系列表单里的作者、译者、系列、标签、封面与插图候选列表读的是同一份记录。
 */
export function EditorPage() {
  const { snapshot } = useLibraryContext();
  return (
    <RecentProvider databaseId={snapshot?.manifest.databaseId ?? ''}>
      <EditorPageBody />
    </RecentProvider>
  );
}

const MASTER_DETAIL_TABS: ReadonlySet<EditorTab> = new Set([
  'articles',
  'series',
  'authors',
  'tags',
  'featured',
]);

function EditorPageBody() {
  const services = useServices();
  const { snapshot, refresh } = useLibraryContext();
  const [tab, setTab] = useState<EditorTab>('articles');
  const [tabToken, setTabToken] = useState(0);
  const [listPaneCollapsed, setListPaneCollapsed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeHit, setActiveHit] = useState(0);
  const [focus, setFocus] = useState<{ kind: EditorKind; id: string; token: number } | null>(null);
  const [batchImport, setBatchImport] = useState<{
    mode: BatchImportMode;
    seriesId?: string;
  } | null>(null);
  const [batchRequest, setBatchRequest] = useState<{
    seriesId?: string;
    articleIds: string[];
    token: number;
  } | null>(null);
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  const receiptSeq = useRef(0);
  const [receiptEvent, setReceiptEvent] = useState<EditorEnter | null>(null);
  const noticeRef = useEditorEnter<HTMLDivElement>(receiptEvent, reduced);
  const activeTabRef = useEditorEnter<HTMLButtonElement>(
    tabToken > 0 ? editorEnter('tool', tab, tabToken) : null,
    reduced,
  );
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const search = useMemo(
    () => (snapshot ? searchEditor(snapshot, query) : null),
    [snapshot, query],
  );

  useEffect(() => {
    const editId = searchParams.get('edit');
    if (!editId || !snapshot) return;
    const next = new URLSearchParams(searchParams);
    next.delete('edit');
    setSearchParams(next, { replace: true });
    if (!snapshot.maps.articles.has(editId)) {
      setError(`文章不存在：${editId}`);
      return;
    }
    setTab('articles');
    setQuery('');
    setSearchOpen(false);
    setActiveHit(0);
    setFocus({ kind: 'articles', id: editId, token: Date.now() });
    setError(null);
    setNotice(null);
  }, [searchParams, snapshot, setSearchParams]);

  if (!snapshot) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--tpr-bg)] p-8">
        <div className="tpr-paper-stage flex max-w-[680px] flex-wrap items-center justify-between gap-4 p-6">
          <div className="min-w-0">
            <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
              还没有导入数据库
            </h2>
            <p className="mt-1 mb-0 text-[13.5px] text-[var(--tpr-fg-2)]">
              请先前往「导入数据库」拖入或下载一个{' '}
              <code className="tpr-inline-code-pill">.tpr</code>{' '}
              书库包，再使用内置编辑器管理作品与元数据。
            </p>
          </div>
          <Link to="/import" className="tpr-btn-primary shrink-0 no-underline">
            前往导入书库
          </Link>
        </div>
      </div>
    );
  }

  const hits = search?.hits ?? [];
  const matched = search ? EDITOR_KINDS.reduce((sum, kind) => sum + search.totals[kind], 0) : 0;

  const pickHit = (hit: EditorSearchHit): void => {
    setTab(hit.kind as EditorTab);
    setQuery('');
    setSearchOpen(false);
    setActiveHit(0);
    setFocus({ kind: hit.kind, id: hit.id, token: Date.now() });
    setError(null);
    setNotice(null);
  };

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!searchOpen) {
        setSearchOpen(true);
        setActiveHit(0);
        return;
      }
      setActiveHit((current) => (hits.length === 0 ? 0 : Math.min(current + 1, hits.length - 1)));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveHit((current) => Math.max(current - 1, 0));
      return;
    }
    if (event.key === 'Enter') {
      if (!searchOpen) {
        setSearchOpen(true);
        return;
      }
      const hit = hits[activeHit];
      if (hit) {
        event.preventDefault();
        pickHit(hit);
      }
      return;
    }
    if (event.key === 'Escape') setSearchOpen(false);
  };

  const run = async (
    action: () => Promise<void>,
    done: string | (() => string),
    receipt?: RunReceipt,
  ): Promise<boolean> => {
    setError(null);
    setNotice(null);
    try {
      await action();
      await refresh();
      setNotice(typeof done === 'function' ? done() : done);
      if (receipt) {
        receiptSeq.current += 1;
        setReceiptEvent(editorEnter(receipt.kind, receipt.id, receiptSeq.current));
      }
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    }
  };

  const openArticleFromSeries = (id: string): void => {
    setTab('articles');
    setError(null);
    setNotice(null);
    setFocus({ kind: 'articles', id, token: Date.now() });
  };

  const openSeriesFromArticle = (id: string): void => {
    setTab('series');
    setError(null);
    setNotice(null);
    setFocus({ kind: 'series', id, token: Date.now() });
  };

  const openBatchImport = (opts?: { mode?: BatchImportMode; seriesId?: string }): void => {
    setError(null);
    setNotice(null);
    setBatchImport({
      mode: opts?.mode ?? 'files',
      ...(opts?.seriesId ? { seriesId: opts.seriesId } : {}),
    });
  };

  const handleBatchImportComplete = (result: BatchImportResult): void => {
    setBatchImport(null);
    const imgText = result.imageCount > 0 ? `、${result.imageCount} 张内嵌插图` : '';
    const seriesText = result.seriesTitle ? `，并按序加入系列《${result.seriesTitle}》` : '';
    setNotice(`批量导入完成：已创建 ${result.createdCount} 篇文章${imgText}${seriesText}`);
    receiptSeq.current += 1;
    setReceiptEvent(
      editorEnter(
        'notice',
        result.seriesId ?? result.firstArticleId ?? 'batch',
        receiptSeq.current,
      ),
    );
    if (result.seriesId) {
      setTab('series');
      setFocus({ kind: 'series', id: result.seriesId, token: Date.now() });
    } else if (result.firstArticleId) {
      setTab('articles');
      setFocus({ kind: 'articles', id: result.firstArticleId, token: Date.now() });
    }
  };

  const batchEditSeriesArticles = (seriesId: string): void => {
    const series = snapshot.maps.series.get(seriesId);
    if (!series) return;
    const validIds = series.articleIds.filter((id) => snapshot.maps.articles.has(id));
    if (validIds.length === 0) return;
    setTab('articles');
    setQuery('');
    setSearchOpen(false);
    setError(null);
    setNotice(null);
    setBatchRequest({ seriesId, articleIds: validIds, token: Date.now() });
  };

  const tabCount = (key: EditorTab): number => {
    switch (key) {
      case 'articles':
        return snapshot.articles.length;
      case 'series':
        return snapshot.series.length;
      case 'authors':
        return snapshot.authors.length;
      case 'tags':
        return snapshot.tags.length;
      case 'images':
        return snapshot.images.length;
      case 'featured':
        return snapshot.featured.length;
      case 'credits':
        return snapshot.credits.length;
    }
  };

  const hasMasterList = MASTER_DETAIL_TABS.has(tab);

  return (
    <div className="tpr-editor-viewport">
      {/* Row 1: Compact Single-Row Toolbar (46px, no subtitle) + Feedback Slot */}
      <div className="flex flex-col">
        <div className="tpr-editor-header-bar">
          {/* Left: List Collapse Toggle + Refined Serif Title */}
          <div className="tpr-editor-header-left">
            <button
              type="button"
              disabled={!hasMasterList}
              aria-expanded={hasMasterList ? !listPaneCollapsed : false}
              aria-label={listPaneCollapsed ? '展开左侧实体列表栏' : '折叠左侧实体列表栏'}
              title={
                hasMasterList
                  ? listPaneCollapsed
                    ? '展开左侧实体列表栏'
                    : '折叠左侧实体列表栏'
                  : '当前分区为全宽视图'
              }
              onClick={() => setListPaneCollapsed((prev) => !prev)}
              className={`tpr-editor-list-toggle-btn ${listPaneCollapsed && hasMasterList ? 'is-list-hidden' : ''}`}
            >
              {listPaneCollapsed && hasMasterList ? (
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <line x1="9" y1="4" x2="9" y2="20" />
                  <polyline points="13 10 15 12 13 14" />
                </svg>
              ) : (
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <line x1="9" y1="4" x2="9" y2="20" />
                  <polyline points="15 10 13 12 15 14" />
                </svg>
              )}
            </button>
            <h1 className="tpr-editor-title-heading">数据库编辑器</h1>
          </div>

          {/* Center: Global Cross-7-Entity Search Combobox (34px height) */}
          <div className="tpr-editor-global-search-wrap">
            <div className="relative flex items-center">
              <svg
                className="pointer-events-none absolute left-2.5 h-[14px] w-[14px] text-[var(--tpr-muted)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7.5" />
                <path d="M20 20l-3.8-3.8" />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                role="combobox"
                aria-label="搜索编辑器内容"
                aria-expanded={searchOpen && Boolean(search)}
                aria-controls="editor-search-results"
                aria-activedescendant={
                  searchOpen && hits[activeHit]
                    ? `editor-hit-${hits[activeHit].kind}-${hits[activeHit].id}`
                    : undefined
                }
                placeholder="搜索文章、系列、作者、标签、图片、推荐语、鸣谢…"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSearchOpen(true);
                  setActiveHit(0);
                }}
                onFocus={() => setSearchOpen(true)}
                onBlur={() => setTimeout(() => setSearchOpen(false), 140)}
                onKeyDown={onSearchKeyDown}
                className="tpr-paper-input h-[34px] bg-[var(--tpr-surface)] pl-[34px] text-[12.5px]"
              />
            </div>

            {search && searchOpen ? (
              <div className="tpr-global-search-popover">
                <div className="flex items-center justify-between border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-3 py-1.5 text-[11.5px] text-[var(--tpr-muted)]">
                  <span>按实体分组直达，不包含正文检索（共 {matched} 项）</span>
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setSearchOpen(false)}
                    className="cursor-pointer border-0 bg-transparent text-[11px] text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]"
                  >
                    收起 Esc
                  </button>
                </div>
                <div
                  id="editor-search-results"
                  role="listbox"
                  aria-label="编辑器搜索结果"
                  className="max-h-[340px] overflow-y-auto p-1.5"
                >
                  {hits.length === 0 ? (
                    <p className="m-0 p-4 text-center text-[12.5px] text-[var(--tpr-muted)]">
                      没有匹配项。
                    </p>
                  ) : null}
                  {EDITOR_KINDS.map((kind) => {
                    const group = hits.filter((hit) => hit.kind === kind);
                    if (group.length === 0) return null;
                    return (
                      <div key={kind} className="mb-1.5 last:mb-0">
                        <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-semibold text-[var(--tpr-muted)]">
                          <span>{EDITOR_KIND_LABEL[kind]}</span>
                          <span className="tpr-font-mono-num">{search.totals[kind]}</span>
                        </div>
                        {group.map((hit) => {
                          const index = hits.indexOf(hit);
                          return (
                            <button
                              key={`${hit.kind}:${hit.id}`}
                              type="button"
                              role="option"
                              id={`editor-hit-${hit.kind}-${hit.id}`}
                              aria-selected={index === activeHit}
                              aria-label={`打开${EDITOR_KIND_LABEL[hit.kind]}《${hit.label}》`}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => pickHit(hit)}
                              onMouseEnter={() => setActiveHit(index)}
                              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border-0 px-2.5 py-1.5 text-left transition-colors ${
                                index === activeHit
                                  ? 'bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                                  : 'bg-transparent text-[var(--tpr-fg)] hover:bg-[var(--tpr-surface-warm)]'
                              }`}
                            >
                              <span className="tpr-truncate text-[13px] font-medium">
                                {hit.label}
                              </span>
                              {hit.detail ? (
                                <span className="tpr-truncate max-w-[160px] shrink-0 text-[11px] text-[var(--tpr-muted)]">
                                  {hit.detail}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {/* Right: Compact Batch Import & Export Database Buttons */}
          <div className="tpr-editor-header-actions">
            <button
              type="button"
              onClick={() => openBatchImport({ mode: tab === 'series' ? 'split' : 'files' })}
              className="tpr-btn-header-compact"
              title="批量导入文稿或拆章建连载"
            >
              <svg
                className="h-[14px] w-[14px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>批量导入</span>
            </button>
            <Link
              to="/export"
              className="tpr-btn-header-compact tpr-btn-header-compact--accent"
              title="前往导出本地 .tpr 数据库"
            >
              <svg
                className="h-[14px] w-[14px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span>导出数据库</span>
            </Link>
          </div>
        </div>

        {/* Unified Top Error / Notice Banner Slot */}
        {error ? (
          <div className="bg-[var(--tpr-bg)] px-6 pt-2.5">
            <div className="tpr-status-banner tpr-status-banner--danger py-2" role="alert">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="tpr-btn-icon-only h-6 w-6 shrink-0 text-current"
                aria-label="关闭错误提示"
              >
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
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>
        ) : null}
        {notice ? (
          <div className="bg-[var(--tpr-bg)] px-6 pt-2.5">
            <div
              ref={noticeRef}
              role="status"
              className="tpr-status-banner tpr-status-banner--success py-2"
            >
              <span>{notice}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="tpr-btn-icon-only h-6 w-6 shrink-0 text-current"
                aria-label="关闭提示"
              >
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
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Row 2: 7 Equal-Level Primary Tabs Bar */}
      <div className="tpr-editor-tabs-bar" role="tablist" aria-label="编辑器工作分区">
        <div className="tpr-editor-tabs-group">
          {EDITOR_TABS.map((item) => (
            <button
              key={item.key}
              ref={tab === item.key && tabToken > 0 ? activeTabRef : null}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => {
                if (item.key !== tab) setTabToken((value) => value + 1);
                setTab(item.key);
                setError(null);
                setNotice(null);
              }}
              className={`tpr-editor-tab-btn ${tab === item.key ? 'is-active' : ''}`}
            >
              <EditorTabIcon tab={item.key} />
              <span>{item.label}</span>
              <span className="tpr-tab-count-pill">{tabCount(item.key)}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Row 3: Active Tab Workspace */}
      <div className="h-full min-h-0 overflow-hidden">
        {tab === 'articles' ? (
          <ArticlesPanel
            snapshot={snapshot}
            run={run}
            editor={services.editor}
            visibleIds={search ? search.ids.articles : null}
            focus={focus?.kind === 'articles' ? focus : null}
            batchRequest={batchRequest}
            listCollapsed={listPaneCollapsed}
            onToggleListCollapsed={() => setListPaneCollapsed((prev) => !prev)}
            onOpenSeries={openSeriesFromArticle}
            onOpenBatchImport={openBatchImport}
          />
        ) : null}
        {tab === 'series' ? (
          <SeriesPanel
            snapshot={snapshot}
            run={run}
            editor={services.editor}
            visibleIds={search ? search.ids.series : null}
            focus={focus?.kind === 'series' ? focus : null}
            listCollapsed={listPaneCollapsed}
            onToggleListCollapsed={() => setListPaneCollapsed((prev) => !prev)}
            onOpenArticle={openArticleFromSeries}
            onOpenBatchImport={openBatchImport}
            onBatchEditSeries={batchEditSeriesArticles}
          />
        ) : null}
        {tab === 'authors' ? (
          <AuthorsPanel
            snapshot={snapshot}
            run={run}
            editor={services.editor}
            visibleIds={search ? search.ids.authors : null}
            focus={focus?.kind === 'authors' ? focus : null}
            listCollapsed={listPaneCollapsed}
            onToggleListCollapsed={() => setListPaneCollapsed((prev) => !prev)}
          />
        ) : null}
        {tab === 'tags' ? (
          <TagsPanel
            snapshot={snapshot}
            run={run}
            editor={services.editor}
            visibleIds={search ? search.ids.tags : null}
            focus={focus?.kind === 'tags' ? focus : null}
            listCollapsed={listPaneCollapsed}
            onToggleListCollapsed={() => setListPaneCollapsed((prev) => !prev)}
          />
        ) : null}
        {tab === 'images' ? (
          <ImagesPanel
            snapshot={snapshot}
            run={run}
            editor={services.editor}
            visibleIds={search ? search.ids.images : null}
            focus={focus?.kind === 'images' ? focus : null}
          />
        ) : null}
        {tab === 'featured' ? (
          <FeaturedPanel
            snapshot={snapshot}
            run={run}
            editor={services.editor}
            visibleIds={search ? search.ids.featured : null}
            focus={focus?.kind === 'featured' ? focus : null}
            listCollapsed={listPaneCollapsed}
            onToggleListCollapsed={() => setListPaneCollapsed((prev) => !prev)}
          />
        ) : null}
        {tab === 'credits' ? (
          <CreditsPanel
            snapshot={snapshot}
            run={run}
            editor={services.editor}
            visibleIds={search ? search.ids.credits : null}
            focus={focus?.kind === 'credits' ? focus : null}
          />
        ) : null}
      </div>
      {batchImport ? (
        <BatchImportDialog
          snapshot={snapshot}
          editor={services.editor}
          initialMode={batchImport.mode}
          {...(batchImport.seriesId ? { initialSeriesId: batchImport.seriesId } : {})}
          onClose={() => setBatchImport(null)}
          onComplete={handleBatchImportComplete}
        />
      ) : null}
    </div>
  );
}
