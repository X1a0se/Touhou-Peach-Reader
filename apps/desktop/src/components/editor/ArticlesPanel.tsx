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
import { type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useServices } from '../../context.js';
import {
  type DraftStore,
  editDraftId,
  findDraftForTarget,
  isEditDraft,
} from '../../editor/drafts.js';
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
import { ListSearchInput } from '../ListSearchInput.js';
import { R18Field } from '../R18Field.js';
import { ScrollToBottomButton } from '../ScrollToBottomButton.js';
import { SeriesPicker } from '../SeriesPicker.js';
import { TagPicker } from '../TagPicker.js';
import { BatchArticlesBar } from './BatchArticlesBar.js';
import { CoverAndIllustrationsCard } from './CoverAndIllustrationsCard.js';
import {
  CollapsedListExpandBar,
  EntityEmptyState,
  errorText,
  Field,
  ListPaneCollapseButton,
  PaperCheckbox,
  type Run,
  useFocusJump,
} from './shared.js';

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

const LIST_PAGE_SIZE = 80;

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

function formatDraftTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

function computeBodyMetrics(text: string | null): {
  chars: number;
  paragraphs: number;
  mins: number;
  pillText: string;
} {
  if (text === null) {
    return { chars: 0, paragraphs: 0, mins: 0, pillText: '正在读取正文…' };
  }
  const trimmed = text.trim();
  const chars = trimmed.replace(/\s+/g, '').length;
  const paragraphs = trimmed
    ? trimmed.split(/\n\s*\n/).filter((p) => p.trim().length > 0).length
    : 0;
  const mins = chars > 0 ? Math.max(1, Math.round(chars / 450)) : 0;
  const pillText =
    chars === 0 ? '尚未填写正文' : `${chars.toLocaleString('zh-CN')} 字 · 约 ${mins} 分钟`;
  return { chars, paragraphs, mins, pillText };
}

function extractBodyPreview(text: string | null, failed: boolean): string {
  if (text === null) {
    return failed
      ? '正文读取失败；点击展开后可直接输入新正文，留空保存会保留原正文。'
      : '正在读取正文…';
  }
  const clean = text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '暂无正文内容，点击此处展开编辑或导入文档…';
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
}

export function ArticlesPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
  batchRequest = null,
  listCollapsed = false,
  onToggleListCollapsed,
  onOpenSeries,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
  batchRequest?: { seriesId?: string; articleIds: string[]; token: number } | null;
  listCollapsed?: boolean;
  onToggleListCollapsed?: (() => void) | undefined;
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
  const [draftsExpanded, setDraftsExpanded] = useState(false);
  const [listQuery, setListQuery] = useState('');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [visibleLimit, setVisibleLimit] = useState(LIST_PAGE_SIZE);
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

  const baseArticles = useMemo(
    () =>
      visibleIds
        ? snapshot.articles.filter((article) => visibleIds.has(article.id))
        : snapshot.articles,
    [snapshot.articles, visibleIds],
  );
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

  const queryFiltered = useMemo(
    () =>
      filterByQuery(scopeFiltered, listQuery, (article) =>
        joinSearchParts([
          article.title,
          article.summary,
          article.seriesId ? snapshot.maps.series.get(article.seriesId)?.title : undefined,
        ]),
      ),
    [scopeFiltered, listQuery, snapshot.maps.series],
  );
  // 选中特定系列时保留系列章节顺序，方便按序核对与批量编辑；其余情况按更新时间倒序
  const visible = useMemo(
    () =>
      seriesFilter !== 'all' && seriesFilter !== 'short'
        ? queryFiltered
        : sortByUpdatedAtDesc(queryFiltered),
    [queryFiltered, seriesFilter],
  );

  // 切换筛选条件或搜索词时重置分批渲染上限，大书库下避免一次挂载数千个列表项 DOM。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 筛选条件或搜索词变化时重置首屏渲染条数
  useEffect(() => {
    setVisibleLimit(LIST_PAGE_SIZE);
  }, [listQuery, seriesFilter]);

  const renderedArticles = useMemo(
    () => visible.slice(0, visibleLimit),
    [visible, visibleLimit],
  );
  const remainingArticles = visible.length - renderedArticles.length;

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

  const chapterOrderMap = useMemo(() => {
    if (seriesFilter === 'all' || seriesFilter === 'short') return null;
    const series = snapshot.maps.series.get(seriesFilter);
    if (!series) return null;
    return new Map(series.articleIds.map((id, index) => [id, index + 1]));
  }, [seriesFilter, snapshot.maps.series]);

  const scopedSeries =
    seriesFilter !== 'all' && seriesFilter !== 'short'
      ? (snapshot.maps.series.get(seriesFilter) ?? null)
      : null;

  useFocusJump(focus, (id) => {
    const target = snapshot.articles.find((article) => article.id === id);
    if (target) {
      const idx = visible.findIndex((article) => article.id === id);
      if (idx >= visibleLimit) setVisibleLimit(idx + LIST_PAGE_SIZE);
      openExisting(target);
    }
  });

  const collapsedBar =
    listCollapsed && onToggleListCollapsed ? (
      <CollapsedListExpandBar
        label="文章"
        count={snapshot.articles.length}
        currentTitle={
          batchMode
            ? `多选批改（已选 ${selectedBatchArticles.length} 篇）`
            : (editing?.title ?? (creating ? '新建文章' : undefined))
        }
        onExpand={onToggleListCollapsed}
      />
    ) : null;

  return (
    <div className={`tpr-editor-master-detail ${listCollapsed ? 'is-list-collapsed' : ''}`}>
      {/* Left Collapsible Master List Pane (Compact 3-Stage Layout) */}
      <aside className="tpr-editor-list-pane" aria-label="文章列表栏">
        {/* Stage 1: Top Action Row or Batch Selection Bar */}
        {batchMode ? (
          <div className="tpr-article-batch-bar">
            <div className="flex items-center justify-between gap-2">
              <span className="tpr-font-mono-num text-[12.5px] font-semibold text-[var(--tpr-accent-text)]">
                已选 {selectedBatchArticles.length} 篇
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={exitBatchMode}
                  className="tpr-btn-ghost min-h-[26px] px-2 text-[11.5px]"
                >
                  退出批选
                </button>
                {onToggleListCollapsed ? (
                  <ListPaneCollapseButton size="sm" onClick={onToggleListCollapsed} />
                ) : null}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="tpr-btn-secondary-accent min-h-[27px] flex-1 px-2 text-[11.5px]"
                disabled={visible.length === 0}
                onClick={selectAllVisible}
              >
                全选当前 ({visible.length})
              </button>
              <button
                type="button"
                className="tpr-btn-ghost min-h-[27px] px-2 text-[11.5px]"
                disabled={visible.length === 0}
                onClick={invertVisibleSelection}
              >
                反选
              </button>
              <button
                type="button"
                className="tpr-btn-ghost min-h-[27px] px-2 text-[11.5px]"
                disabled={selectedBatchArticles.length === 0}
                onClick={() => {
                  setBatchSelected(new Set());
                  lastBatchAnchorRef.current = null;
                }}
              >
                清空
              </button>
            </div>
          </div>
        ) : (
          <div className="tpr-article-list-top-actions">
            <button
              type="button"
              className="tpr-btn-primary min-h-[32px] min-w-0 flex-1 px-2.5 text-[12px]"
              onClick={startNew}
            >
              <svg
                className="h-[14px] w-[14px] shrink-0"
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
              <span className="tpr-truncate">新建文章</span>
            </button>
            <button
              type="button"
              className="tpr-btn-ghost min-h-[32px] shrink-0 px-2.5 text-[12px]"
              disabled={snapshot.articles.length === 0}
              title="进入多选批改模式（也支持 Ctrl/Cmd 点选或 Shift 区间连选）"
              onClick={() => {
                setBatchMode(true);
                closeForm();
              }}
            >
              <svg
                className="h-[13px] w-[13px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="5" width="6" height="6" rx="1" />
                <polyline points="4.5 8 5.8 9.3 8 6.8" />
                <line x1="12" y1="8" x2="21" y2="8" />
                <rect x="3" y="13" width="6" height="6" rx="1" />
                <line x1="12" y1="16" x2="21" y2="16" />
              </svg>
              <span>多选批改</span>
            </button>
            {onToggleListCollapsed ? (
              <ListPaneCollapseButton onClick={onToggleListCollapsed} />
            ) : null}
          </div>
        )}

        {draftNotice ? (
          <div className="border-b border-[var(--tpr-border-soft)] px-3 py-2">
            <p className="tpr-status-banner tpr-status-banner--danger m-0 px-2.5 py-1.5 text-xs">
              {draftNotice}
            </p>
          </div>
        ) : null}

        {/* Stage 2: Collapsible Amber Draft Strip (Default Collapsed) */}
        <div className="tpr-article-draft-bar-wrap">
          <button
            type="button"
            aria-expanded={draftsExpanded}
            onClick={() => setDraftsExpanded((prev) => !prev)}
            className={`tpr-article-draft-toggle-btn ${box.drafts.length === 0 ? 'is-empty' : ''} ${draftsExpanded ? 'is-open' : ''}`}
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <svg
                className={`h-[13px] w-[13px] shrink-0 ${box.drafts.length > 0 ? 'text-[var(--tpr-warn)]' : 'text-[var(--tpr-muted)]'}`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
              </svg>
              <span className="whitespace-nowrap">草稿箱</span>
              <span className="tpr-article-draft-amber-pill">{box.drafts.length}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] opacity-85">
              <span>{draftsExpanded ? '收起' : '展开'}</span>
              <svg
                className={`h-[13px] w-[13px] transition-transform ${draftsExpanded ? 'rotate-180' : ''}`}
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
            </span>
          </button>
          {draftsExpanded ? (
            <div className="flex max-h-[156px] flex-col gap-1.5 overflow-y-auto bg-[var(--tpr-warn-soft)]/55 px-2.5 py-2">
              {box.drafts.length === 0 ? (
                <p className="m-0 px-1 py-1 text-[11.5px] text-[var(--tpr-muted)]">
                  当前暂无未保存的文章草稿
                </p>
              ) : (
                box.drafts.map((d) => {
                  const active = d.id === box.draftId;
                  const edit = isEditDraft(d);
                  return (
                    <div
                      key={d.id}
                      className={`flex items-center gap-1.5 rounded-md border px-2 py-1.5 ${
                        active
                          ? 'border-[var(--tpr-warn)] bg-[var(--tpr-warn-soft)]'
                          : 'border-[var(--tpr-warn-border)] bg-[var(--tpr-surface)]'
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`打开草稿《${d.label}》`}
                        onClick={() => openDraft(d.id)}
                        className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={`shrink-0 rounded px-1.5 py-px text-[10px] font-semibold ${
                              edit
                                ? 'bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                                : 'bg-[var(--tpr-surface-warm)] text-[var(--tpr-fg-2)]'
                            }`}
                          >
                            {edit ? '编辑' : '新建'}
                          </span>
                          <span className="tpr-truncate text-[12px] font-medium text-[var(--tpr-fg)]">
                            {d.label || '未命名'}
                          </span>
                        </div>
                        <div className="tpr-font-mono-num mt-0.5 text-[10.5px] text-[var(--tpr-muted)]">
                          {formatDraftTime(d.updatedAt)} · 点击恢复
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`删除草稿《${d.label}》`}
                        title="丢弃此草稿"
                        onClick={() => {
                          const wasOpen = box.draftId === d.id;
                          box.discard(d.id);
                          if (wasOpen) closeForm();
                        }}
                        className="tpr-btn-icon-only h-6 w-6 shrink-0"
                      >
                        <svg
                          className="h-[12px] w-[12px]"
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
                  );
                })
              )}
            </div>
          ) : null}
        </div>

        {/* Stage 3: Keyword Filter + Series Scope Selector */}
        <div className="tpr-article-filter-bar">
          <ListSearchInput
            value={listQuery}
            onChange={setListQuery}
            ariaLabel="过滤文章列表"
            placeholder="过滤标题、简介或系列…"
            className="h-[30px] text-[12px]"
          />
          <div className="flex flex-col gap-1">
            <select
              aria-label="按系列或形态筛选文章"
              className="tpr-paper-select h-[30px] px-2 text-[12px]"
              value={seriesFilter}
              onChange={(event) => setSeriesFilter(event.target.value)}
            >
              <option value="all">全部文章 ({baseArticles.length})</option>
              <option value="short">
                独立短篇 ({baseArticles.filter((article) => !article.seriesId).length})
              </option>
              {snapshot.series.length > 0 ? (
                <optgroup label="按系列筛选（章节顺序）">
                  {snapshot.series.map((series) => (
                    <option key={series.id} value={series.id}>
                      系列：{series.title} ({series.articleIds.length})
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
            {scopedSeries ? (
              <div className="flex items-center justify-between px-0.5 text-[10.5px] text-[var(--tpr-accent-text)]">
                <span>按该系列章节顺序排列</span>
                <div className="flex items-center gap-2">
                  {!batchMode && visible.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => quickSelectSeries(scopedSeries.id)}
                      className="cursor-pointer border-0 bg-transparent p-0 text-[10.5px] font-semibold text-[var(--tpr-accent-text)] hover:underline"
                    >
                      批改本系列
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setSeriesFilter('all')}
                    className="cursor-pointer border-0 bg-transparent p-0 text-[10.5px] text-[var(--tpr-muted)] underline hover:text-[var(--tpr-fg)]"
                  >
                    显示全部
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {/* Scrollable Entity List */}
        <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
          {visible.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--tpr-muted)]">
              当前筛选条件下无匹配文章。
            </div>
          ) : (
            <>
              {renderedArticles.map((article) => {
              const checked = batchSelected.has(article.id);
              const active = batchMode ? checked : editing?.id === article.id && !creating;
              const position = articleSeriesPosition(snapshot, article.id);
              const ser = article.seriesId ? snapshot.maps.series.get(article.seriesId) : undefined;
              const isR18 = hasR18PlotTag(snapshot, article.plotTagIds);
              const orderNo = chapterOrderMap?.get(article.id) ?? null;
              return (
                <button
                  key={article.id}
                  type="button"
                  onClick={(event) => handleListRowClick(article, event)}
                  className={`tpr-editor-entity-row ${batchMode ? 'flex-row items-start gap-2.5' : ''} ${active ? 'is-active' : ''}`}
                >
                  {batchMode ? (
                    <span className="mt-0.5 shrink-0">
                      <PaperCheckbox checked={checked} />
                    </span>
                  ) : null}
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex w-full min-w-0 items-center gap-1.5">
                      {orderNo ? <span className="tpr-chapter-order-num">{orderNo}</span> : null}
                      <span className="tpr-truncate flex-1 text-[13px] font-semibold text-[var(--tpr-fg)]">
                        {article.title}
                      </span>
                      {isR18 ? <R18Badge /> : null}
                    </span>
                    <span className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-[var(--tpr-muted)]">
                      {ser ? (
                        <>
                          <span
                            className={
                              ser.status === 'completed'
                                ? 'tpr-badge-completed h-[19px] px-1.5 text-[10.5px]'
                                : 'tpr-badge-ongoing h-[19px] px-1.5 text-[10.5px]'
                            }
                          >
                            {position && !orderNo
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
                    </span>
                  </span>
                </button>
              );
            })}
              {remainingArticles > 0 ? (
                <button
                  type="button"
                  onClick={() => setVisibleLimit((prev) => prev + LIST_PAGE_SIZE)}
                  className="tpr-btn-ghost mt-1 min-h-[32px] w-full text-[12px]"
                >
                  加载更多文章（还有 {remainingArticles} 篇）
                </button>
              ) : null}
            </>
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
            collapsedBar={collapsedBar}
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
          <EntityEmptyState
            collapsedBar={collapsedBar}
            text="在左侧勾选要批量处理的文章，或点击「全选当前」开始批量编辑。"
          />
        )
      ) : creating || editing ? (
        <ArticleForm
          key={box.draftId ?? editing?.id ?? 'new'}
          snapshot={snapshot}
          initial={editing}
          draft={draftPayload}
          draftId={box.draftId}
          draftStore={store}
          collapsedBar={collapsedBar}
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
        <EntityEmptyState
          collapsedBar={collapsedBar}
          text="从左侧选择一篇文章进行编辑，或点击「新建文章」开始创作。"
        />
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
  collapsedBar,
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
  collapsedBar?: ReactNode;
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
  // 智能正文折叠（策略 1）：新建文章默认展开，编辑已有文章默认折叠，导入文档自动展开
  const [bodyExpanded, setBodyExpanded] = useState<boolean>(() => !initial || Boolean(draft));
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
      setBodyExpanded(true);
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
  const bodyMetrics = useMemo(() => computeBodyMetrics(content), [content]);
  const bodyPreview = useMemo(
    () => extractBodyPreview(content, contentLoadFailed),
    [content, contentLoadFailed],
  );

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
          {collapsedBar}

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
                <h2 className="tpr-font-display m-0 text-[15.5px] font-bold text-[var(--tpr-fg)]">
                  基础信息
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
                {initial ? `ID: ${initial.id}` : '新建文章 · 尚未写入数据库'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              <Field label="标题" required containerRef={titleEnterRef}>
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

            <Field label="简介摘要">
              <textarea
                className="tpr-paper-textarea"
                rows={2}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                placeholder="简要概述故事背景或看点…"
              />
            </Field>
          </div>

          {/* Card 2: Authors, Translators, Dual Tags, Inline R18 & Source URL */}
          <div className="tpr-paper-card flex flex-col gap-3.5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-2.5">
              <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                作者、译者与双类标签
              </h3>
              <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                作者 {authorIds.length} · 译者 {translatorIds.length} · 角色{' '}
                {characterTagIds.length} · 剧情 {plotTagIds.length}
              </span>
            </div>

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

            <div className="border-t border-[var(--tpr-border-soft)] pt-3">
              <Field label="原出处链接 (sourceUrl)">
                <input
                  className="tpr-paper-input tpr-font-mono-num h-[36px] text-[12.5px]"
                  value={sourceUrl}
                  onChange={(event) => setSourceUrl(event.target.value)}
                  placeholder="https://…"
                />
              </Field>
            </div>
          </div>

          {/* Card 3: Cover & Illustrations (Collapsible) */}
          <CoverAndIllustrationsCard
            images={imageOptions}
            coverImageId={coverImageId}
            onCoverChange={setCoverImageId}
            illustrationImageIds={illustrationImageIds}
            onIllustrationsChange={setIllustrationImageIds}
          />

          {/* Card 4: Smart Collapsible Body Editor (Strategy 1) */}
          <div className="tpr-paper-card overflow-hidden">
            <div
              className={`tpr-collapsible-card-head-row cursor-default ${bodyExpanded ? 'is-open' : ''}`}
            >
              <button
                type="button"
                aria-expanded={bodyExpanded}
                onClick={() => setBodyExpanded((prev) => !prev)}
                className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-2 border-0 bg-transparent p-0 text-left"
              >
                <svg
                  className="h-4 w-4 shrink-0 text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="8" y1="13" x2="16" y2="13" />
                  <line x1="8" y1="17" x2="13" y2="17" />
                </svg>
                <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                  正文内容
                </h3>
                <span className="tpr-card-summary-pill">{bodyMetrics.pillText}</span>
              </button>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                  disabled={importBusy || (content === null && !contentLoadFailed)}
                  onClick={() => documentInputRef.current?.click()}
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
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="12" y1="18" x2="12" y2="12" />
                    <polyline points="9 15 12 12 15 15" />
                  </svg>
                  <span>{importBusy ? '导入中…' : '导入文档'}</span>
                </button>
                <button
                  type="button"
                  aria-expanded={bodyExpanded}
                  onClick={() => setBodyExpanded((prev) => !prev)}
                  className={`${bodyExpanded ? 'tpr-btn-ghost' : 'tpr-btn-secondary-accent'} min-h-[30px] px-2.5 text-[12px]`}
                >
                  <span>{bodyExpanded ? '收起正文' : '展开编辑正文'}</span>
                  <svg
                    className={`h-[14px] w-[14px] transition-transform ${bodyExpanded ? 'rotate-180' : ''}`}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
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
            </div>

            {!bodyExpanded ? (
              <button
                type="button"
                className="tpr-body-preview-strip block w-full border-0 text-left"
                title="点击展开正文编辑区"
                onClick={() => setBodyExpanded(true)}
              >
                <p className="tpr-body-preview-text">{bodyPreview}</p>
              </button>
            ) : (
              <div className="flex flex-col gap-3 p-4">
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
                  className="tpr-paper-textarea is-literary-body"
                  rows={15}
                  value={content ?? ''}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder={
                    content === null
                      ? contentLoadFailed
                        ? '正文读取失败；可直接输入新正文，留空保存会保留原正文'
                        : '正在读取正文…'
                      : '在此撰写或粘贴文章正文（支持 Markdown 标题与段落）…'
                  }
                />

                <div className="tpr-font-mono-num flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--tpr-muted)]">
                  <span>
                    共 {bodyMetrics.chars.toLocaleString('zh-CN')} 字 · {bodyMetrics.paragraphs} 段
                    {bodyMetrics.mins ? ` · 预计阅读 ${bodyMetrics.mins} 分钟` : ''}
                  </span>
                  <span>支持 .txt / .md / .docx · 保存至 articles/{initial?.id ?? '{id}'}.md</span>
                </div>
              </div>
            )}
          </div>

          <div ref={bottomSentinelRef} className="h-px w-full" aria-hidden="true" />
        </div>
      </div>

      {/* Floating Scroll-to-Bottom Button */}
      <ScrollToBottomButton targetRef={bottomSentinelRef} scrollContainerRef={scrollContainerRef} />

      {/* Compact Sticky Bottom Action Footer (~48px) */}
      <div className="tpr-editor-action-footer">
        <div className="flex min-w-0 items-center gap-2 text-[12px] text-[var(--tpr-muted)]">
          <span className="tpr-font-mono-num whitespace-nowrap">
            {bodyMetrics.chars.toLocaleString('zh-CN')} 字
          </span>
          {onExport ? (
            <button
              type="button"
              className="tpr-btn-ghost min-h-[28px] px-2 text-[11.5px]"
              onClick={onExport}
              title="单独导出当前文章"
            >
              导出此篇
            </button>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {onDelete ? (
            <button
              type="button"
              className="tpr-btn-danger-ghost min-h-[32px] px-3 text-[12.5px]"
              onClick={() => void onDelete()}
            >
              删除
            </button>
          ) : null}
          <button
            type="button"
            className="tpr-btn-ghost min-h-[32px] px-3 text-[12.5px]"
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="submit"
            className="tpr-btn-primary min-h-[32px] px-4 text-[13px]"
            disabled={busy}
          >
            {busy ? '保存中…' : '保存文章'}
          </button>
        </div>
      </div>
    </form>
  );
}
