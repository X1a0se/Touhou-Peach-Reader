import type { DBSnapshot, Editor } from '@tpr/core';
import {
  articleSeriesPosition,
  DOCUMENT_ACCEPT,
  hasR18PlotTag,
  importDocument,
  sortByUpdatedAtDesc,
  validateDocumentFile,
} from '@tpr/core';
import type { ArticleMeta, Series, TagCategory } from '@tpr/schema';
import { normalizeName } from '@tpr/schema';
import { R18Badge } from '@tpr/ui';
import { type MouseEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useServices } from '../../context.js';
import { type DraftStore, editDraftId, findDraftForTarget } from '../../editor/drafts.js';
import { filterByQuery, joinSearchParts } from '../../editor/filter.js';
import { formatBytes } from '../../editor/image-upload.js';
import { META_SYNC_FIELD_LABEL } from '../../editor/meta-sync.js';
import { useRecent } from '../../editor/RecentProvider.js';
import { articleUsage } from '../../editor/recent.js';
import {
  prefillFromSeries,
  type SeriesPrefillResult,
  type SeriesPrefillTrace,
} from '../../editor/series-prefill.js';
import { useDraftAutosave, useDraftBox, useDraftStore } from '../../editor/useDraft.js';
import { useLibraryContext } from '../../library/LibraryProvider.js';
import { editorEnter } from '../../motion/editorMotion.js';
import { useEditorEnter } from '../../motion/useEditorEnter.js';
import { useReducedMotion } from '../../motion/useReducedMotion.js';
import { useSettingsContext } from '../../settings/SettingsProvider.js';
import { AuthorPicker } from '../AuthorPicker.js';
import { DraftList } from '../DraftList.js';
import { ListSearchInput } from '../ListSearchInput.js';
import { R18Field } from '../R18Field.js';
import { ScrollToBottomButton } from '../ScrollToBottomButton.js';
import { SeriesPicker } from '../SeriesPicker.js';
import { TagPicker } from '../TagPicker.js';
import { BatchArticlesBar } from './BatchArticlesBar.js';
import { CoverAndIllustrationsCard } from './CoverAndIllustrationsCard.js';
import { EntityEmptyState, errorText, Field, type Run, useFocusJump } from './shared.js';

export interface ArticleDraftPayload {
  title: string;
  summary: string;
  content: string;
  authorIds: string[];
  translatorIds: string[];
  characterTagIds: string[];
  plotTagIds: string[];
  seriesId: string;
  coverImageId: string;
  illustrationImageIds: string[];
  sourceUrl: string;
}

const EMPTY_ARTICLE_PAYLOAD: ArticleDraftPayload = {
  title: '',
  summary: '',
  content: '',
  authorIds: [],
  translatorIds: [],
  characterTagIds: [],
  plotTagIds: [],
  seriesId: '',
  coverImageId: '',
  illustrationImageIds: [],
  sourceUrl: '',
};

function describePrefill(host: Series | null, result: SeriesPrefillResult): string | null {
  const filledText = result.filled.map((field) => META_SYNC_FIELD_LABEL[field]).join('、');
  const revertedText = result.reverted.map((field) => META_SYNC_FIELD_LABEL[field]).join('、');
  if (!host) {
    return revertedText ? `已撤回上一次自动填上的${revertedText}。` : null;
  }
  if (filledText) {
    const tail = revertedText ? `同时撤回了上一次填的${revertedText}。` : '';
    return `已按《${host.title}》自动填上：${filledText}。只填空字段，可以继续修改。${tail}`;
  }
  if (host.autoFillFields.length === 0) {
    return `《${host.title}》还没开启自动填。在「系列」页勾上「未来加入本系列的文章自动填上」，新文章就会自动带上这些字段。`;
  }
  const policyText = host.autoFillFields.map((field) => META_SYNC_FIELD_LABEL[field]).join('、');
  return `《${host.title}》的自动填策略是${policyText}，但这些字段都已有值，未覆盖。`;
}

export function ArticlesPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
  batchRequest = null,
  onOpenSeries,
  onOpenBatchImport,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
  batchRequest?: { seriesId?: string; articleIds: string[]; token: number } | null;
  onOpenSeries?: (seriesId: string) => void;
  onOpenBatchImport?: (opts?: { mode?: 'files' | 'split'; seriesId?: string }) => void;
}) {
  const library = useLibraryContext();
  const services = useServices();
  const recent = useRecent();
  const databaseId = services.library.current()?.databaseId ?? '';
  const store = useDraftStore(databaseId);
  const box = useDraftBox<ArticleDraftPayload>(store, 'article');
  const [editing, setEditing] = useState<ArticleMeta | null>(null);
  const [creating, setCreating] = useState(false);
  const [draftPayload, setDraftPayload] = useState<ArticleDraftPayload | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const [exportQuery, setExportQuery] = useState('');
  const [listQuery, setListQuery] = useState('');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const lastBatchAnchorRef = useRef<string | null>(null);
  const handledBatchTokenRef = useRef<number | null>(null);

  const openExisting = (article: ArticleMeta) => {
    setBatchMode(false);
    if (editing?.id === article.id && box.draftId) return;
    const existing = findDraftForTarget(store.list(), 'article', article.id);
    box.activate(existing?.id ?? editDraftId('article', article.id));
    setEditing(article);
    setCreating(false);
    setDraftPayload((existing?.payload as ArticleDraftPayload | undefined) ?? null);
    setDraftNotice(null);
  };

  const openDraft = (id: string) => {
    setBatchMode(false);
    const draft = box.open(id);
    if (!draft) return;
    if (draft.targetId) {
      const target = snapshot.articles.find((article) => article.id === draft.targetId);
      if (!target) {
        box.discard(draft.id);
        setDraftNotice('这条草稿对应的文章已不存在，已丢弃。');
        return;
      }
      setEditing(target);
      setCreating(false);
      setDraftPayload((draft.payload as ArticleDraftPayload | undefined) ?? null);
      setDraftNotice(null);
      return;
    }
    setEditing(null);
    setCreating(true);
    setDraftPayload((draft.payload as ArticleDraftPayload | undefined) ?? null);
    setDraftNotice(null);
  };

  const startNew = () => {
    setBatchMode(false);
    box.start();
    setEditing(null);
    setCreating(true);
    setDraftPayload(null);
    setDraftNotice(null);
  };

  const closeForm = () => {
    setEditing(null);
    setCreating(false);
    setDraftPayload(null);
    setDraftNotice(null);
    box.close();
  };

  const togglePicked = (id: string) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleBatchItem = (id: string) => {
    setBatchSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exitBatchMode = () => {
    setBatchMode(false);
    setBatchSelected(new Set());
    lastBatchAnchorRef.current = null;
  };

  useEffect(() => {
    if (!batchRequest || handledBatchTokenRef.current === batchRequest.token) return;
    handledBatchTokenRef.current = batchRequest.token;
    setEditing(null);
    setCreating(false);
    setDraftPayload(null);
    setDraftNotice(null);
    box.close();
    setListQuery('');
    setSeriesFilter(batchRequest.seriesId ?? 'all');
    setBatchMode(true);
    setBatchSelected(new Set(batchRequest.articleIds));
    lastBatchAnchorRef.current =
      batchRequest.articleIds[batchRequest.articleIds.length - 1] ?? null;
  }, [batchRequest, box]);

  const baseArticles = visibleIds
    ? snapshot.articles.filter((article) => visibleIds.has(article.id))
    : snapshot.articles;
  const scopeFiltered = useMemo(() => {
    if (seriesFilter === 'all') return baseArticles;
    if (seriesFilter === 'short') return baseArticles.filter((article) => !article.seriesId);
    const series = snapshot.maps.series.get(seriesFilter);
    const inSeries = baseArticles.filter((article) => article.seriesId === seriesFilter);
    if (!series) return inSeries;
    const order = new Map(series.articleIds.map((id, index) => [id, index]));
    return [...inSeries].sort((a, b) => {
      const ia = order.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const ib = order.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ia - ib;
    });
  }, [baseArticles, seriesFilter, snapshot.maps.series]);

  const queryFiltered = filterByQuery(scopeFiltered, listQuery, (article) =>
    joinSearchParts([
      article.title,
      article.summary,
      article.seriesId ? snapshot.maps.series.get(article.seriesId)?.title : undefined,
    ]),
  );
  // 选中特定系列时保留系列章节顺序，方便按序核对与批量编辑；其余情况按更新时间倒序
  const visible =
    seriesFilter !== 'all' && seriesFilter !== 'short'
      ? queryFiltered
      : sortByUpdatedAtDesc(queryFiltered);

  const handleListRowClick = (article: ArticleMeta, event: MouseEvent<HTMLButtonElement>) => {
    const isRangeKey = event.shiftKey;
    const isToggleKey = event.ctrlKey || event.metaKey;

    if (!batchMode && !isToggleKey && !isRangeKey) {
      openExisting(article);
      return;
    }

    // 快捷入口：非多选状态下按住 Ctrl/Cmd 或 Shift 点击，直接进入多选模式
    if (!batchMode) {
      setBatchMode(true);
      closeForm();
      if (isRangeKey && editing?.id) {
        const anchorIdx = visible.findIndex((item) => item.id === editing.id);
        const targetIdx = visible.findIndex((item) => item.id === article.id);
        if (anchorIdx !== -1 && targetIdx !== -1) {
          const [start, end] =
            anchorIdx < targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
          setBatchSelected(new Set(visible.slice(start, end + 1).map((item) => item.id)));
          lastBatchAnchorRef.current = article.id;
          return;
        }
      }
      setBatchSelected(new Set([article.id]));
      lastBatchAnchorRef.current = article.id;
      return;
    }

    if (isRangeKey && lastBatchAnchorRef.current) {
      const anchorIdx = visible.findIndex((item) => item.id === lastBatchAnchorRef.current);
      const targetIdx = visible.findIndex((item) => item.id === article.id);
      if (anchorIdx !== -1 && targetIdx !== -1) {
        const [start, end] =
          anchorIdx < targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
        const rangeIds = visible.slice(start, end + 1).map((item) => item.id);
        setBatchSelected((prev) => {
          const next = new Set(prev);
          for (const id of rangeIds) next.add(id);
          return next;
        });
        lastBatchAnchorRef.current = article.id;
        return;
      }
    }

    toggleBatchItem(article.id);
    lastBatchAnchorRef.current = article.id;
  };

  const quickSelectSeries = (seriesId: string) => {
    const series = snapshot.maps.series.get(seriesId);
    if (!series) return;
    const ids = series.articleIds.filter((id) => snapshot.maps.articles.has(id));
    if (ids.length === 0) return;
    setBatchMode(true);
    closeForm();
    setBatchSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
    lastBatchAnchorRef.current = ids[ids.length - 1] ?? null;
  };

  // 按当前列表顺序整理有效已选文章（保留在其他筛选下已勾但仍存在的文章）
  const selectedBatchArticles = useMemo(() => {
    const out: ArticleMeta[] = [];
    const seen = new Set<string>();
    for (const article of visible) {
      if (batchSelected.has(article.id)) {
        out.push(article);
        seen.add(article.id);
      }
    }
    for (const id of batchSelected) {
      if (seen.has(id)) continue;
      const article = snapshot.maps.articles.get(id);
      if (article) out.push(article);
    }
    return out;
  }, [batchSelected, snapshot.maps.articles, visible]);

  const selectAllVisible = () => {
    setBatchSelected((prev) => {
      const next = new Set(prev);
      for (const article of visible) next.add(article.id);
      return next;
    });
  };

  const invertVisibleSelection = () => {
    setBatchSelected((prev) => {
      const next = new Set(prev);
      for (const article of visible) {
        if (next.has(article.id)) next.delete(article.id);
        else next.add(article.id);
      }
      return next;
    });
  };

  const exportMatchedIds = new Set(
    filterByQuery(snapshot.articles, exportQuery, (article) =>
      joinSearchParts([
        article.title,
        article.summary,
        article.seriesId ? snapshot.maps.series.get(article.seriesId)?.title : undefined,
        ...article.authorIds.map((id) => snapshot.maps.authors.get(id)?.canonicalName),
      ]),
    ).map((article) => article.id),
  );
  const exportVisible = snapshot.articles.filter(
    (article) => exportMatchedIds.has(article.id) || picked.has(article.id),
  );

  useFocusJump(focus, (id) => {
    const target = snapshot.articles.find((article) => article.id === id);
    if (target) openExisting(target);
  });

  return (
    <div className="tpr-editor-master-detail">
      {/* Left Master List Pane */}
      <aside className="tpr-editor-list-pane" aria-label="文章列表栏">
        <div className="flex flex-col gap-2 border-b border-[var(--tpr-border-soft)] p-3">
          <button
            type="button"
            className="tpr-btn-primary min-h-[34px] w-full text-[13px]"
            onClick={startNew}
          >
            <svg
              className="h-[15px] w-[15px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            <span>新建文章</span>
          </button>
          {onOpenBatchImport ? (
            <button
              type="button"
              className="tpr-btn-secondary-accent min-h-[32px] w-full text-[12.5px]"
              onClick={() => onOpenBatchImport({ mode: 'files' })}
            >
              <svg
                className="h-[14px] w-[14px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="12" y1="18" x2="12" y2="12" />
                <polyline points="9 15 12 12 15 15" />
              </svg>
              <span>批量导入</span>
            </button>
          ) : null}
        </div>

        {draftNotice ? (
          <div className="border-b border-[var(--tpr-border-soft)] px-3 py-2">
            <p className="tpr-status-banner tpr-status-banner--danger m-0 px-2.5 py-1.5 text-xs">
              {draftNotice}
            </p>
          </div>
        ) : null}

        <DraftList
          drafts={box.drafts}
          selectedId={box.draftId}
          onOpen={(draft) => openDraft(draft.id)}
          onDelete={(id) => {
            const wasOpen = box.draftId === id;
            box.discard(id);
            if (wasOpen) closeForm();
          }}
        />

        {/* Collapsible Multi-Export Panel */}
        <div className="border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)]/60">
          <button
            type="button"
            aria-expanded={exportOpen}
            onClick={() => setExportOpen((prev) => !prev)}
            className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent px-3 py-2 text-left transition-colors hover:bg-[var(--tpr-surface-warm)]"
          >
            <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--tpr-fg-2)]">
              <svg
                className={`h-[13px] w-[13px] text-[var(--tpr-muted)] transition-transform ${
                  exportOpen ? '' : '-rotate-90'
                }`}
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
              <span>多选导出（已选 {picked.size}）</span>
            </span>
            <span className="text-[10.5px] text-[var(--tpr-muted)]">
              {exportOpen ? '收起' : '展开'}
            </span>
          </button>
          {exportOpen ? (
            <div className="flex flex-col gap-2 px-3 pb-2.5">
              <ListSearchInput
                value={exportQuery}
                onChange={setExportQuery}
                ariaLabel="搜索要导出的文章"
                placeholder="按标题、简介、系列或作者过滤…"
                className="h-[30px] text-[12px]"
              />
              <div className="max-h-[132px] divide-y divide-[var(--tpr-border-soft)] overflow-y-auto rounded-md border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)]">
                {exportVisible.length === 0 ? (
                  <p className="m-0 px-2.5 py-2 text-[11.5px] text-[var(--tpr-muted)]">
                    没有匹配的文章。
                  </p>
                ) : (
                  exportVisible.map((article) => {
                    const series = article.seriesId
                      ? snapshot.maps.series.get(article.seriesId)
                      : undefined;
                    return (
                      <label
                        key={article.id}
                        className="flex cursor-pointer items-start gap-2 px-2.5 py-1.5 text-[12px] hover:bg-[var(--tpr-surface-warm)]"
                      >
                        <input
                          type="checkbox"
                          className="tpr-checkbox mt-0.5 h-3.5 w-3.5 shrink-0"
                          checked={picked.has(article.id)}
                          onChange={() => togglePicked(article.id)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="tpr-truncate block font-medium text-[var(--tpr-fg)]">
                            {article.title}
                          </span>
                          <span className="tpr-truncate block text-[10.5px] text-[var(--tpr-muted)]">
                            {series ? series.title : '独立短篇'}
                          </span>
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
              <button
                type="button"
                className="tpr-btn-secondary-accent min-h-[30px] w-full text-[12px]"
                disabled={picked.size === 0 || library.busy}
                onClick={() => void library.exportSelection({ articles: [...picked] })}
              >
                导出选中（{picked.size}）
              </button>
            </div>
          ) : null}
        </div>

        {/* Local List Filter + Series Scope + Batch Mode Bar */}
        <div className="flex flex-col gap-2 border-b border-[var(--tpr-border-soft)] p-3">
          <ListSearchInput
            value={listQuery}
            onChange={setListQuery}
            ariaLabel="过滤文章列表"
            placeholder="搜索文章标题、简介或系列…"
            className="h-[32px] text-[12.5px]"
          />
          <select
            aria-label="按系列或形态筛选文章"
            className="tpr-paper-select h-[30px] text-[12px]"
            value={seriesFilter}
            onChange={(event) => setSeriesFilter(event.target.value)}
          >
            <option value="all">全部文章（{baseArticles.length}）</option>
            <option value="short">
              仅独立短篇（{baseArticles.filter((article) => !article.seriesId).length}）
            </option>
            {snapshot.series.length > 0 ? (
              <optgroup label="按系列筛选（章节顺序）">
                {snapshot.series.map((series) => (
                  <option key={series.id} value={series.id}>
                    《{series.title}》（{series.articleIds.length} 篇）
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
          {batchMode ? (
            <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] p-2">
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="tpr-font-mono-num font-semibold text-[var(--tpr-accent-text)]">
                  多选模式 · 已选 {selectedBatchArticles.length} 篇
                </span>
                <button
                  type="button"
                  onClick={exitBatchMode}
                  className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] font-medium text-[var(--tpr-fg-2)] hover:text-[var(--tpr-fg)] hover:underline"
                >
                  退出
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  className="tpr-btn-ghost min-h-[26px] px-2 text-[11.5px]"
                  disabled={visible.length === 0}
                  onClick={selectAllVisible}
                >
                  全选当前（{visible.length}）
                </button>
                <button
                  type="button"
                  className="tpr-btn-ghost min-h-[26px] px-2 text-[11.5px]"
                  disabled={visible.length === 0}
                  onClick={invertVisibleSelection}
                >
                  反选
                </button>
                {selectedBatchArticles.length > 0 ? (
                  <button
                    type="button"
                    className="tpr-btn-ghost min-h-[26px] px-2 text-[11.5px]"
                    onClick={() => {
                      setBatchSelected(new Set());
                      lastBatchAnchorRef.current = null;
                    }}
                  >
                    清空
                  </button>
                ) : null}
              </div>
              <span className="text-[10.5px] text-[var(--tpr-muted)]">
                提示：按住 Shift 点击可连续多选区间
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11.5px] text-[var(--tpr-muted)]">
              <span className="tpr-font-mono-num">共 {visible.length} 篇</span>
              <div className="flex items-center gap-1.5">
                {seriesFilter !== 'all' && seriesFilter !== 'short' && visible.length > 0 ? (
                  <button
                    type="button"
                    className="tpr-btn-secondary-accent min-h-[26px] px-2 text-[11.5px]"
                    onClick={() => quickSelectSeries(seriesFilter)}
                  >
                    批量编辑本系列
                  </button>
                ) : null}
                <button
                  type="button"
                  className="tpr-btn-ghost min-h-[26px] px-2 text-[11.5px]"
                  disabled={snapshot.articles.length === 0}
                  title="也可直接按住 Ctrl/Shift 点击文章快速多选"
                  onClick={() => {
                    setBatchMode(true);
                    closeForm();
                  }}
                >
                  多选批量编辑
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Scrollable Entity List */}
        <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
          {visible.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--tpr-muted)]">
              没有匹配的文章。
            </div>
          ) : (
            visible.map((article) => {
              const checked = batchSelected.has(article.id);
              const active = batchMode ? checked : editing?.id === article.id && !creating;
              const position = articleSeriesPosition(snapshot, article.id);
              const ser = article.seriesId ? snapshot.maps.series.get(article.seriesId) : undefined;
              const isR18 = hasR18PlotTag(snapshot, article.plotTagIds);
              return (
                <button
                  key={article.id}
                  type="button"
                  onClick={(event) => handleListRowClick(article, event)}
                  className={`tpr-editor-entity-row ${active ? 'is-active' : ''}`}
                >
                  <div className="flex w-full min-w-0 items-center gap-1.5">
                    {batchMode ? (
                      <input
                        type="checkbox"
                        className="tpr-checkbox pointer-events-none h-3.5 w-3.5 shrink-0"
                        checked={checked}
                        readOnly
                        tabIndex={-1}
                        aria-hidden="true"
                      />
                    ) : null}
                    <span className="tpr-truncate flex-1 text-[13px] font-semibold text-[var(--tpr-fg)]">
                      {article.title}
                    </span>
                    {isR18 ? <R18Badge /> : null}
                  </div>
                  <div className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-[var(--tpr-muted)]">
                    {ser ? (
                      <>
                        <span
                          className={
                            ser.status === 'completed'
                              ? 'tpr-badge-completed h-[19px] px-1.5 text-[10.5px]'
                              : 'tpr-badge-ongoing h-[19px] px-1.5 text-[10.5px]'
                          }
                        >
                          {position
                            ? `第 ${position.index} 篇`
                            : ser.status === 'completed'
                              ? '已完结'
                              : '连载中'}
                        </span>
                        <span className="tpr-truncate">{ser.title}</span>
                      </>
                    ) : (
                      <>
                        <span className="tpr-badge-oneshot h-[19px] px-1.5 text-[10.5px]">
                          短篇
                        </span>
                        <span>独立文章</span>
                      </>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Detail Form Pane */}
      {batchMode ? (
        selectedBatchArticles.length > 0 ? (
          <BatchArticlesBar
            snapshot={snapshot}
            selectedArticles={selectedBatchArticles}
            run={run}
            editor={editor}
            onClearSelection={() => setBatchSelected(new Set())}
            onAfterDelete={(deletedIds) => {
              for (const id of deletedIds) box.discard(editDraftId('article', id));
              setBatchSelected((prev) => {
                const next = new Set(prev);
                for (const id of deletedIds) next.delete(id);
                return next;
              });
            }}
          />
        ) : (
          <EntityEmptyState text="在左侧勾选要批量处理的文章，或点击「全选当前」开始批量编辑。" />
        )
      ) : creating || editing ? (
        <ArticleForm
          key={box.draftId ?? editing?.id ?? 'new'}
          snapshot={snapshot}
          initial={editing}
          draft={draftPayload}
          draftId={box.draftId}
          draftStore={store}
          onCancel={closeForm}
          onOpenSeries={onOpenSeries}
          onDraftSaved={box.refresh}
          isDraftDiscarded={box.wasDiscarded}
          onSubmit={async (draft) => {
            const ok = await run(
              async () => {
                await editor.saveArticle(draft);
                recent.touchUsage(articleUsage(draft));
              },
              '文章已保存',
              { kind: 'notice', id: editing?.id ?? 'new' },
            );
            if (!ok) return;
            if (box.draftId) box.discard(box.draftId);
            closeForm();
          }}
          onExport={
            editing ? () => void library.exportSelection({ articles: [editing.id] }) : undefined
          }
          onDelete={
            editing
              ? async () => {
                  if (!window.confirm(`删除《${editing.title}》？该操作会同时更新系列目录与精选。`))
                    return;
                  const deletedId = editing.id;
                  const ok = await run(
                    async () => {
                      await editor.deleteArticle(deletedId);
                    },
                    '文章已删除',
                    { kind: 'notice', id: deletedId },
                  );
                  if (!ok) return;
                  box.discard(editDraftId('article', deletedId));
                  closeForm();
                }
              : undefined
          }
        />
      ) : (
        <EntityEmptyState text="从左侧选择一篇文章进行编辑，或点击「新建文章」开始创作。" />
      )}
    </div>
  );
}

function ArticleForm({
  snapshot,
  initial,
  draft,
  draftId,
  draftStore,
  onSubmit,
  onCancel,
  onDelete,
  onExport,
  onOpenSeries,
  onDraftSaved,
  isDraftDiscarded,
}: {
  snapshot: DBSnapshot;
  initial: ArticleMeta | null;
  draft?: ArticleDraftPayload | null;
  draftId?: string | null;
  draftStore?: DraftStore | null;
  onSubmit(draft: Parameters<Editor['saveArticle']>[0]): Promise<void>;
  onCancel(): void;
  onDelete?: (() => Promise<void>) | undefined;
  onExport?: (() => void) | undefined;
  onOpenSeries?: ((seriesId: string) => void) | undefined;
  onDraftSaved?: (() => void) | undefined;
  isDraftDiscarded?: ((id: string) => boolean) | undefined;
}) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  const titleEnterRef = useEditorEnter<HTMLLabelElement>(
    editorEnter('article', initial?.id ?? 'new', 0),
    reduced,
  );
  const [title, setTitle] = useState(draft?.title ?? initial?.title ?? '');
  const [summary, setSummary] = useState(draft?.summary ?? initial?.summary ?? '');
  const [content, setContent] = useState<string | null>(
    draft ? draft.content : initial ? null : '',
  );
  const [authorIds, setAuthorIds] = useState<string[]>(
    draft?.authorIds ?? initial?.authorIds ?? [],
  );
  const [translatorIds, setTranslatorIds] = useState<string[]>(
    draft?.translatorIds ?? initial?.translatorIds ?? [],
  );
  const [characterTagIds, setCharacterTagIds] = useState<string[]>(
    draft?.characterTagIds ?? initial?.characterTagIds ?? [],
  );
  const [plotTagIds, setPlotTagIds] = useState<string[]>(
    draft?.plotTagIds ?? initial?.plotTagIds ?? [],
  );
  const [seriesId, setSeriesId] = useState(draft?.seriesId ?? initial?.seriesId ?? '');
  const [coverImageId, setCoverImageId] = useState(
    draft?.coverImageId ?? initial?.coverImageId ?? '',
  );
  const [illustrationImageIds, setIllustrationImageIds] = useState<string[]>(
    draft?.illustrationImageIds ?? initial?.illustrationImageIds ?? [],
  );
  const [sourceUrl, setSourceUrl] = useState(draft?.sourceUrl ?? initial?.sourceUrl ?? '');
  const [prefillTrace, setPrefillTrace] = useState<SeriesPrefillTrace>({});
  const [prefillNotice, setPrefillNotice] = useState<string | null>(null);
  const [baselineContent, setBaselineContent] = useState<string | null>(initial ? null : '');
  const [contentLoadFailed, setContentLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const documentInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomSentinelRef = useRef<HTMLDivElement | null>(null);

  const draftPayload = useMemo<ArticleDraftPayload | null>(
    () =>
      content === null
        ? null
        : {
            title,
            summary,
            content,
            authorIds,
            translatorIds,
            characterTagIds,
            plotTagIds,
            seriesId,
            coverImageId,
            illustrationImageIds,
            sourceUrl,
          },
    [
      content,
      title,
      summary,
      authorIds,
      translatorIds,
      characterTagIds,
      plotTagIds,
      seriesId,
      coverImageId,
      illustrationImageIds,
      sourceUrl,
    ],
  );
  const baselinePayload = useMemo<ArticleDraftPayload | null>(() => {
    if (!initial) return EMPTY_ARTICLE_PAYLOAD;
    if (baselineContent === null) return null;
    return {
      title: initial.title,
      summary: initial.summary,
      content: baselineContent,
      authorIds: initial.authorIds,
      translatorIds: initial.translatorIds,
      characterTagIds: initial.characterTagIds,
      plotTagIds: initial.plotTagIds,
      seriesId: initial.seriesId ?? '',
      coverImageId: initial.coverImageId ?? '',
      illustrationImageIds: initial.illustrationImageIds ?? [],
      sourceUrl: initial.sourceUrl ?? '',
    };
  }, [initial, baselineContent]);

  const { error: draftError } = useDraftAutosave({
    store: draftStore ?? null,
    draftId: draftId ?? null,
    kind: 'article',
    label: title.trim() || '未命名文章',
    payload: draftPayload,
    enabled: Boolean(draftId && draftStore),
    baseline: baselinePayload,
    ...(initial ? { targetId: initial.id } : {}),
    ...(onDraftSaved ? { onSaved: onDraftSaved } : {}),
    ...(isDraftDiscarded ? { isDiscarded: isDraftDiscarded } : {}),
  });

  const importDocumentFile = (file: File): void => {
    const invalid = validateDocumentFile(file);
    if (invalid !== null) {
      setImportNotice(invalid);
      return;
    }
    if (content !== null && content.trim() !== '') {
      if (!window.confirm('正文已有内容，导入会替换当前正文，确定？')) return;
    }
    setImportBusy(true);
    setImportNotice(null);
    void (async () => {
      const result = await importDocument(file);
      setContent(result.text);
      const extras: string[] = [];
      if (result.suggestedTitle && title.trim() === '') {
        setTitle(result.suggestedTitle);
        extras.push('已自动填入建议标题');
      }
      if (result.images && result.images.length > 0) {
        const savedIds: string[] = [];
        for (const image of result.images) {
          const imageId = await services.editor.saveImage({
            bytes: image.bytes,
            ext: image.ext,
            kind: 'illustration',
            ...(image.alt ? { caption: image.alt } : {}),
          });
          savedIds.push(imageId);
        }
        if (savedIds.length > 0) {
          await refresh();
          setIllustrationImageIds((prev) => [...new Set([...prev, ...savedIds])]);
          extras.push(`已提取 ${savedIds.length} 张内嵌图片并挂为文章插图`);
        }
      }
      const allNotices = [...result.notices, ...extras];
      const notice = allNotices.length > 0 ? `；${allNotices.join('；')}` : '';
      const size = formatBytes(result.bytes);
      setImportNotice(
        `已导入 ${file.name}：${result.format.toUpperCase()} · ${result.paragraphs} 段 · ${size}${notice}`,
      );
    })()
      .catch((error: unknown) => setImportNotice(`导入失败：${errorText(error)}`))
      .finally(() => setImportBusy(false));
  };

  const initialId = initial?.id ?? null;
  const hasDraft = Boolean(draft);
  useEffect(() => {
    if (!initialId) {
      setBaselineContent('');
      setContentLoadFailed(false);
      if (!hasDraft) setContent('');
      return;
    }
    let cancelled = false;
    if (!hasDraft) setContent(null);
    setContentLoadFailed(false);
    void services.library.readContent(initialId).then(
      (text) => {
        if (cancelled) return;
        setBaselineContent(text);
        setContentLoadFailed(false);
        if (!hasDraft) setContent(text);
      },
      () => {
        if (cancelled) return;
        setBaselineContent('');
        setContentLoadFailed(true);
        if (!hasDraft) setContent(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [hasDraft, initialId, services]);

  const recent = useRecent();
  const authors = recent.order('author', snapshot.authors);
  const translators = recent.order('translator', snapshot.authors);
  const seriesOptions = recent.order('series', snapshot.series);
  const characterTags = recent.order(
    'tag:character',
    snapshot.tags.filter((tag) => tag.category === 'character'),
  );
  const plotTags = recent.order(
    'tag:plot',
    snapshot.tags.filter((tag) => tag.category === 'plot'),
  );
  const imageOptions = recent.order('image', snapshot.images);

  const position = initial ? articleSeriesPosition(snapshot, initial.id) : null;
  const selectedSeries = seriesId
    ? snapshot.series.find((series) => series.id === seriesId)
    : undefined;
  const isR18 = hasR18PlotTag(snapshot, plotTagIds);

  const changeSeries = (nextId: string): void => {
    const host = nextId ? (snapshot.series.find((series) => series.id === nextId) ?? null) : null;
    const result = prefillFromSeries(
      host,
      { authorIds, translatorIds, coverImageId, sourceUrl },
      prefillTrace,
    );
    setSeriesId(nextId);
    setAuthorIds(result.values.authorIds);
    setTranslatorIds(result.values.translatorIds);
    setCoverImageId(result.values.coverImageId);
    setSourceUrl(result.values.sourceUrl);
    setPrefillTrace(result.trace);
    setPrefillNotice(describePrefill(host, result));
  };

  const createTag = async (
    category: TagCategory,
    name: string,
  ): Promise<{ id: string; created: boolean }> => {
    const key = normalizeName(name);
    const existed = snapshot.tags.some(
      (tag) =>
        tag.category === category &&
        (normalizeName(tag.name) === key ||
          (tag.aliases ?? []).some((alias) => normalizeName(alias) === key)),
    );
    const id = await services.editor.saveTag({ category, name });
    await refresh();
    return { id, created: !existed };
  };

  return (
    <form
      className="tpr-editor-form-pane"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        void onSubmit({
          ...(initial ? { id: initial.id } : {}),
          type: seriesId ? 'series-entry' : 'short',
          title,
          summary,
          ...(initial ? (content === null ? {} : { content }) : { content: content ?? '' }),
          authorIds,
          translatorIds,
          characterTagIds,
          plotTagIds,
          ...(seriesId ? { seriesId } : {}),
          coverImageId: coverImageId === '' ? null : coverImageId,
          illustrationImageIds,
          sourceUrl: sourceUrl.trim() === '' ? null : sourceUrl.trim(),
        }).finally(() => setBusy(false));
      }}
    >
      <div className="tpr-editor-form-scroll" ref={scrollContainerRef}>
        <div className="tpr-editor-form-inner">
          {/* Non-blocking Status Notices */}
          {draftError ? (
            <div className="tpr-status-banner tpr-status-banner--warn py-2.5 text-[12.5px]">
              <span>草稿未保存：{draftError}</span>
            </div>
          ) : null}

          {draft ? (
            <div className="tpr-status-banner tpr-status-banner--warn py-2.5 text-[12.5px]">
              <span>已恢复未保存的草稿；保存或取消前，改动会继续自动保留。</span>
            </div>
          ) : null}

          {contentLoadFailed && content === null ? (
            <div className="tpr-status-banner tpr-status-banner--danger py-2.5 text-[12.5px]">
              <span>正文读取失败；未修改正文时保存不会覆盖原正文。</span>
            </div>
          ) : null}

          {/* Card 1: Basic Metadata */}
          <div className="tpr-paper-card flex flex-col gap-3.5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-2.5">
              <div className="flex items-center gap-2">
                <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                  {initial ? '编辑文章' : '新建文章'}
                </h2>
                {selectedSeries ? (
                  <span
                    className={
                      selectedSeries.status === 'completed'
                        ? 'tpr-badge-completed'
                        : 'tpr-badge-ongoing'
                    }
                  >
                    系列章节
                  </span>
                ) : (
                  <span className="tpr-badge-oneshot">短篇</span>
                )}
                {isR18 ? <R18Badge /> : null}
              </div>
              <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                {initial ? `ID: ${initial.id}` : '尚未写入数据库'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              <Field label="标题" required containerRef={titleEnterRef} className="md:col-span-2">
                <input
                  className="tpr-paper-input tpr-font-display h-[36px] text-[15px] font-semibold"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="请输入文章标题…"
                  required
                />
              </Field>

              <div className="flex flex-col gap-1.5">
                <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">所属系列</span>
                <SeriesPicker series={seriesOptions} value={seriesId} onChange={changeSeries} />
              </div>

              <Field label="原出处链接">
                <input
                  className="tpr-paper-input tpr-font-mono-num h-[36px] text-[12.5px]"
                  value={sourceUrl}
                  onChange={(event) => setSourceUrl(event.target.value)}
                  placeholder="https://…"
                />
              </Field>
            </div>

            {selectedSeries ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-3 py-2 text-[12px] text-[var(--tpr-fg-2)]">
                <span>
                  {position && position.series.id === selectedSeries.id
                    ? `当前为《${selectedSeries.title}》第 ${position.index} 篇（保存不会改变位置）`
                    : `保存后会加在《${selectedSeries.title}》目录末尾`}
                  {prefillNotice ? ` · ${prefillNotice}` : ''}
                </span>
                {onOpenSeries ? (
                  <button
                    type="button"
                    onClick={() => onOpenSeries(selectedSeries.id)}
                    className="cursor-pointer border-0 bg-transparent p-0 text-[12px] font-semibold text-[var(--tpr-accent-text)] hover:underline"
                  >
                    查看该系列 →
                  </button>
                ) : null}
              </div>
            ) : prefillNotice ? (
              <p className="m-0 text-[12px] text-[var(--tpr-muted)]">{prefillNotice}</p>
            ) : null}

            <Field label="简介">
              <textarea
                className="tpr-paper-textarea"
                rows={2}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                placeholder="简要概述故事背景或看点…"
              />
            </Field>
          </div>

          {/* Card 2: Markdown Body */}
          <div className="tpr-paper-card flex flex-col gap-2.5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col">
                <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
                  正文内容（Markdown 等宽文本域）
                </span>
                <span className="text-[11.5px] text-[var(--tpr-muted)]">
                  支持 .txt / .md / .docx；.md 自动提取首行标题，.docx 内嵌图片自动入库并挂为插图
                </span>
              </div>
              <button
                type="button"
                className="tpr-btn-secondary-accent min-h-[32px] px-3 text-[12.5px]"
                disabled={importBusy || (content === null && !contentLoadFailed)}
                onClick={() => documentInputRef.current?.click()}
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
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="12" y1="18" x2="12" y2="12" />
                  <polyline points="9 15 12 12 15 15" />
                </svg>
                <span>{importBusy ? '导入中…' : '导入 .txt / .md / .docx'}</span>
              </button>
              <input
                ref={documentInputRef}
                type="file"
                accept={DOCUMENT_ACCEPT}
                className="hidden"
                disabled={importBusy || (content === null && !contentLoadFailed)}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) importDocumentFile(file);
                }}
              />
            </div>

            {importNotice ? (
              <div className="tpr-status-banner tpr-status-banner--success py-2 text-[12px]">
                <span className="tpr-font-mono-num">{importNotice}</span>
                <button
                  type="button"
                  onClick={() => setImportNotice(null)}
                  className="cursor-pointer border-0 bg-transparent p-0 text-[11px] text-current opacity-80 hover:opacity-100"
                >
                  关闭
                </button>
              </div>
            ) : null}

            <textarea
              aria-label="正文（Markdown）"
              className="tpr-paper-textarea font-mono text-[13px] leading-[1.75]"
              rows={11}
              value={content ?? ''}
              onChange={(event) => setContent(event.target.value)}
              placeholder={
                content === null
                  ? contentLoadFailed
                    ? '正文读取失败；可直接输入新正文，留空保存会保留原正文'
                    : '正在读取正文…'
                  : '在此输入 Markdown 正文…'
              }
            />

            <div className="tpr-font-mono-num flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--tpr-muted)]">
              <span>字数统计：{(content ?? '').length} 字符</span>
              <span>保存后写到 articles/{initial?.id ?? '{id}'}.md</span>
            </div>
          </div>

          {/* Card 3: Authors, Translators, Dual Tags & Inline R18 */}
          <div className="tpr-paper-card flex flex-col gap-3.5 p-4">
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              <AuthorPicker
                title="作者"
                authors={authors}
                value={authorIds}
                onChange={setAuthorIds}
              />
              <AuthorPicker
                title="译者"
                authors={translators}
                value={translatorIds}
                onChange={setTranslatorIds}
              />
            </div>
            <div className="grid grid-cols-1 gap-3.5 border-t border-[var(--tpr-border-soft)] pt-3 md:grid-cols-2">
              <TagPicker
                title="角色标签 (character)"
                category="character"
                options={characterTags}
                value={characterTagIds}
                onChange={setCharacterTagIds}
                onCreate={(name) => createTag('character', name)}
              />
              <TagPicker
                title="剧情标签 (plot)"
                category="plot"
                options={plotTags}
                value={plotTagIds}
                onChange={setPlotTagIds}
                onCreate={(name) => createTag('plot', name)}
                headerRight={
                  <R18Field
                    inline
                    plotTagIds={plotTagIds}
                    plotTags={plotTags}
                    onChange={setPlotTagIds}
                    onCreate={(name) => createTag('plot', name)}
                  />
                }
              />
            </div>
          </div>

          {/* Card 4: Cover & Illustrations */}
          <CoverAndIllustrationsCard
            images={imageOptions}
            coverImageId={coverImageId}
            onCoverChange={setCoverImageId}
            illustrationImageIds={illustrationImageIds}
            onIllustrationsChange={setIllustrationImageIds}
          />

          <div ref={bottomSentinelRef} className="h-px w-full" aria-hidden="true" />
        </div>
      </div>

      {/* Floating Scroll-to-Bottom Button */}
      <ScrollToBottomButton targetRef={bottomSentinelRef} scrollContainerRef={scrollContainerRef} />

      {/* Sticky Bottom Action Footer */}
      <div className="tpr-editor-action-footer">
        <div className="flex items-center gap-2">
          {onDelete ? (
            <button
              type="button"
              className="tpr-btn-danger-ghost min-h-[34px] px-3 text-[12.5px]"
              onClick={() => void onDelete()}
            >
              删除文章
            </button>
          ) : null}
          {onExport ? (
            <button
              type="button"
              className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
              onClick={onExport}
            >
              导出当前文章
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="submit"
            className="tpr-btn-primary min-h-[34px] px-4 text-[13px]"
            disabled={busy}
          >
            {busy ? '保存中…' : '保存文章'}
          </button>
        </div>
      </div>
    </form>
  );
}
