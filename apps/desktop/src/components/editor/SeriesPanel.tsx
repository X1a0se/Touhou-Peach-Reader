import type { DBSnapshot, Editor, SeriesMetaSyncItem } from '@tpr/core';
import { hasR18PlotTag, sortByUpdatedAtDesc } from '@tpr/core';
import type { Series, SeriesAutoFillField, TagCategory } from '@tpr/schema';
import { normalizeName } from '@tpr/schema';
import { R18Badge } from '@tpr/ui';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { useServices } from '../../context.js';
import { type DraftStore, editDraftId, findDraftForTarget } from '../../editor/drafts.js';
import { filterByQuery, joinSearchParts } from '../../editor/filter.js';
import {
  computeMetaSyncCandidates,
  groupMetaSyncCandidates,
  type MetaSyncBefore,
  type MetaSyncGroup,
  mergeAutoFillFields,
  triggeredMetaSyncFields,
} from '../../editor/meta-sync.js';
import { useRecent } from '../../editor/RecentProvider.js';
import { seriesUsage } from '../../editor/recent.js';
import { useDraftAutosave, useDraftBox, useDraftStore } from '../../editor/useDraft.js';
import { useLibraryContext } from '../../library/LibraryProvider.js';
import { editorEnter } from '../../motion/editorMotion.js';
import { useEditorEnter } from '../../motion/useEditorEnter.js';
import { useReducedMotion } from '../../motion/useReducedMotion.js';
import { useSettingsContext } from '../../settings/SettingsProvider.js';
import { ArticleOrderPicker } from '../ArticleOrderPicker.js';
import { AuthorPicker } from '../AuthorPicker.js';
import { DraftList } from '../DraftList.js';
import { ListSearchInput } from '../ListSearchInput.js';
import { R18Field } from '../R18Field.js';
import { ScrollToBottomButton } from '../ScrollToBottomButton.js';
import { SeriesAutoFillFieldPicker, SeriesMetaSyncDialog } from '../SeriesMetaSyncDialog.js';
import { TagPicker } from '../TagPicker.js';
import { CoverAndIllustrationsCard } from './CoverAndIllustrationsCard.js';
import {
  CollapsedListExpandBar,
  EntityEmptyState,
  errorText,
  Field,
  ListPaneCollapseButton,
  type Run,
  useFocusJump,
} from './shared.js';

export interface SeriesDraftPayload {
  title: string;
  summary: string;
  status: 'ongoing' | 'completed';
  articleIds: string[];
  authorIds: string[];
  translatorIds: string[];
  characterTagIds: string[];
  plotTagIds: string[];
  coverImageId: string;
  illustrationImageIds: string[];
  sourceUrl: string;
  autoFillFields: SeriesAutoFillField[];
}

const EMPTY_SERIES_PAYLOAD: SeriesDraftPayload = {
  title: '',
  summary: '',
  status: 'ongoing',
  articleIds: [],
  authorIds: [],
  translatorIds: [],
  characterTagIds: [],
  plotTagIds: [],
  coverImageId: '',
  illustrationImageIds: [],
  sourceUrl: '',
  autoFillFields: [],
};

type PendingSync = {
  draft: Parameters<Editor['saveSeries']>[0];
  autoFillFields: SeriesAutoFillField[];
  groups: MetaSyncGroup[];
  newMemberCount: number;
  titles: ReadonlyMap<string, string>;
};

export function SeriesPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
  listCollapsed = false,
  onToggleListCollapsed,
  onOpenArticle,
  onOpenBatchImport,
  onBatchEditSeries,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
  listCollapsed?: boolean;
  onToggleListCollapsed?: (() => void) | undefined;
  onOpenArticle?: ((id: string) => void) | undefined;
  onOpenBatchImport?: (opts?: { mode?: 'files' | 'split'; seriesId?: string }) => void;
  onBatchEditSeries?: ((seriesId: string) => void) | undefined;
}) {
  const services = useServices();
  const recent = useRecent();
  const databaseId = services.library.current()?.databaseId ?? '';
  const store = useDraftStore(databaseId);
  const box = useDraftBox<SeriesDraftPayload>(store, 'series');
  const [editing, setEditing] = useState<Series | null>(null);
  const [creating, setCreating] = useState(false);
  const [draftPayload, setDraftPayload] = useState<SeriesDraftPayload | null>(null);
  const [listQuery, setListQuery] = useState('');
  const [draftNotice, setDraftNotice] = useState<string | null>(null);

  const openExisting = (series: Series) => {
    if (editing?.id === series.id && box.draftId) return;
    const existing = findDraftForTarget(store.list(), 'series', series.id);
    box.activate(existing?.id ?? editDraftId('series', series.id));
    setEditing(series);
    setCreating(false);
    setDraftPayload((existing?.payload as SeriesDraftPayload | undefined) ?? null);
    setDraftNotice(null);
  };

  const openDraft = (id: string) => {
    const draft = box.open(id);
    if (!draft) return;
    if (draft.targetId) {
      const target = snapshot.series.find((series) => series.id === draft.targetId);
      if (!target) {
        box.discard(draft.id);
        setDraftNotice('这条草稿对应的系列已不存在，已丢弃。');
        return;
      }
      setEditing(target);
      setCreating(false);
      setDraftPayload((draft.payload as SeriesDraftPayload | undefined) ?? null);
      setDraftNotice(null);
      return;
    }
    setEditing(null);
    setCreating(true);
    setDraftPayload((draft.payload as SeriesDraftPayload | undefined) ?? null);
    setDraftNotice(null);
  };

  const startNew = () => {
    box.start();
    setEditing(null);
    setCreating(true);
    setDraftPayload(null);
    setDraftNotice(null);
  };

  const baseSeries = visibleIds
    ? snapshot.series.filter((series) => visibleIds.has(series.id))
    : snapshot.series;
  const visible = sortByUpdatedAtDesc(
    filterByQuery(baseSeries, listQuery, (series) =>
      joinSearchParts([series.title, series.summary]),
    ),
  );

  useFocusJump(focus, (id) => {
    const target = snapshot.series.find((series) => series.id === id);
    if (target) openExisting(target);
  });

  const closeForm = () => {
    setEditing(null);
    setCreating(false);
    setDraftPayload(null);
    setDraftNotice(null);
    box.close();
  };

  const collapsedBar =
    listCollapsed && onToggleListCollapsed ? (
      <CollapsedListExpandBar
        label="系列"
        count={snapshot.series.length}
        currentTitle={editing?.title ?? (creating ? '新建系列' : undefined)}
        onExpand={onToggleListCollapsed}
      />
    ) : null;

  return (
    <div className={`tpr-editor-master-detail ${listCollapsed ? 'is-list-collapsed' : ''}`}>
      <aside className="tpr-editor-list-pane" aria-label="系列列表栏">
        <div className="tpr-editor-list-top-row">
          <button
            type="button"
            className="tpr-btn-primary min-h-[32px] min-w-0 flex-1 px-2.5 text-[12.5px]"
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
            <span className="tpr-truncate">新建系列</span>
          </button>
          {onToggleListCollapsed ? (
            <ListPaneCollapseButton onClick={onToggleListCollapsed} />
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

        <div className="border-b border-[var(--tpr-border-soft)] p-3">
          <ListSearchInput
            value={listQuery}
            onChange={setListQuery}
            ariaLabel="过滤系列列表"
            placeholder="搜索系列名称…"
            className="h-[32px] text-[12.5px]"
          />
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
          {visible.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--tpr-muted)]">
              没有匹配的系列。
            </div>
          ) : (
            visible.map((series) => {
              const active = editing?.id === series.id && !creating;
              const isR18 = hasR18PlotTag(snapshot, series.plotTagIds);
              return (
                <button
                  key={series.id}
                  type="button"
                  onClick={() => openExisting(series)}
                  className={`tpr-editor-entity-row ${active ? 'is-active' : ''}`}
                >
                  <div className="flex w-full min-w-0 items-center gap-1.5">
                    <span className="tpr-truncate flex-1 text-[13px] font-semibold text-[var(--tpr-fg)]">
                      {series.title}
                    </span>
                    {isR18 ? <R18Badge /> : null}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-[var(--tpr-muted)]">
                    <span
                      className={
                        series.status === 'completed'
                          ? 'tpr-badge-completed h-[19px] px-1.5 text-[10.5px]'
                          : 'tpr-badge-ongoing h-[19px] px-1.5 text-[10.5px]'
                      }
                    >
                      {series.status === 'completed' ? '已完结' : '连载中'}
                    </span>
                    <span className="tpr-font-mono-num">{series.articleIds.length} 篇章节</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {creating || editing ? (
        <SeriesForm
          key={box.draftId ?? editing?.id ?? 'new'}
          snapshot={snapshot}
          initial={editing}
          draft={draftPayload}
          draftId={box.draftId}
          draftStore={store}
          collapsedBar={collapsedBar}
          onOpenArticle={onOpenArticle}
          onOpenBatchImport={onOpenBatchImport}
          onBatchEditSeries={
            editing && onBatchEditSeries ? () => onBatchEditSeries(editing.id) : undefined
          }
          onCancel={closeForm}
          onDraftSaved={box.refresh}
          isDraftDiscarded={box.wasDiscarded}
          onSubmit={async (draft, items) => {
            let seriesId = '';
            const ok = await run(
              async () => {
                seriesId = await editor.saveSeries(draft);
                recent.touchUsage(seriesUsage(draft));
              },
              '系列已保存',
              { kind: 'notice', id: editing?.id ?? 'new' },
            );
            if (!ok) return;
            if (box.draftId) box.discard(box.draftId);
            closeForm();
            if (items.length === 0) return;
            let synced = 0;
            await run(
              async () => {
                try {
                  synced = await editor.applySeriesMetaSync(seriesId, items);
                } catch (cause) {
                  throw new Error(`系列已保存，但同步文章失败：${errorText(cause)}`);
                }
              },
              () => `系列已保存，同步了 ${synced} 处`,
              { kind: 'notice', id: seriesId },
            );
          }}
          onDelete={
            editing
              ? async () => {
                  if (!window.confirm(`删除《${editing.title}》？系列内文章会变成短篇。`)) return;
                  const deletedId = editing.id;
                  const ok = await run(
                    async () => {
                      await editor.deleteSeries(deletedId);
                      recent.forget([deletedId]);
                    },
                    '系列已删除',
                    { kind: 'notice', id: deletedId },
                  );
                  if (!ok) return;
                  box.discard(editDraftId('series', deletedId));
                  closeForm();
                }
              : undefined
          }
        />
      ) : (
        <EntityEmptyState
          collapsedBar={collapsedBar}
          text="从左侧选择一个系列进行编辑，或点击「新建系列」。"
        />
      )}
    </div>
  );
}

function SeriesForm({
  snapshot,
  initial,
  draft,
  draftId,
  draftStore,
  collapsedBar,
  onOpenArticle,
  onOpenBatchImport,
  onBatchEditSeries,
  onSubmit,
  onCancel,
  onDelete,
  onDraftSaved,
  isDraftDiscarded,
}: {
  snapshot: DBSnapshot;
  initial: Series | null;
  draft?: SeriesDraftPayload | null;
  draftId?: string | null;
  draftStore?: DraftStore | null;
  collapsedBar?: ReactNode;
  onOpenArticle?: ((id: string) => void) | undefined;
  onOpenBatchImport?:
    | ((opts?: { mode?: 'files' | 'split'; seriesId?: string }) => void)
    | undefined;
  onBatchEditSeries?: (() => void) | undefined;
  onSubmit(draft: Parameters<Editor['saveSeries']>[0], items: SeriesMetaSyncItem[]): Promise<void>;
  onCancel(): void;
  onDelete?: (() => Promise<void>) | undefined;
  onDraftSaved?: (() => void) | undefined;
  isDraftDiscarded?: ((id: string) => boolean) | undefined;
}) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  const titleEnterRef = useEditorEnter<HTMLLabelElement>(
    editorEnter('series', initial?.id ?? 'new', 0),
    reduced,
  );
  const recent = useRecent();
  const authors = recent.order('author', snapshot.authors);
  const translators = recent.order('translator', snapshot.authors);
  const characterTags = recent.order(
    'tag:character',
    snapshot.tags.filter((tag) => tag.category === 'character'),
  );
  const plotTags = recent.order(
    'tag:plot',
    snapshot.tags.filter((tag) => tag.category === 'plot'),
  );
  const imageOptions = recent.order('image', snapshot.images);

  const [title, setTitle] = useState(draft?.title ?? initial?.title ?? '');
  const [summary, setSummary] = useState(draft?.summary ?? initial?.summary ?? '');
  const [status, setStatus] = useState<'ongoing' | 'completed'>(
    draft?.status ?? initial?.status ?? 'ongoing',
  );
  const [articleIds, setArticleIds] = useState<string[]>(
    draft?.articleIds ?? initial?.articleIds ?? [],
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
  const [coverImageId, setCoverImageId] = useState(
    draft?.coverImageId ?? initial?.coverImageId ?? '',
  );
  const [illustrationImageIds, setIllustrationImageIds] = useState<string[]>(
    draft?.illustrationImageIds ?? initial?.illustrationImageIds ?? [],
  );
  const [sourceUrl, setSourceUrl] = useState(draft?.sourceUrl ?? initial?.sourceUrl ?? '');
  const [autoFillFields, setAutoFillFields] = useState<SeriesAutoFillField[]>(
    draft?.autoFillFields ?? initial?.autoFillFields ?? [],
  );
  const [pending, setPending] = useState<PendingSync | null>(null);
  const [busy, setBusy] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomSentinelRef = useRef<HTMLDivElement | null>(null);

  const draftPayload = useMemo<SeriesDraftPayload>(
    () => ({
      title,
      summary,
      status,
      articleIds,
      authorIds,
      translatorIds,
      characterTagIds,
      plotTagIds,
      coverImageId,
      illustrationImageIds,
      sourceUrl,
      autoFillFields,
    }),
    [
      title,
      summary,
      status,
      articleIds,
      authorIds,
      translatorIds,
      characterTagIds,
      plotTagIds,
      coverImageId,
      illustrationImageIds,
      sourceUrl,
      autoFillFields,
    ],
  );
  const baselinePayload = useMemo<SeriesDraftPayload>(() => {
    if (!initial) return EMPTY_SERIES_PAYLOAD;
    return {
      title: initial.title,
      summary: initial.summary,
      status: initial.status,
      articleIds: initial.articleIds,
      authorIds: initial.authorIds,
      translatorIds: initial.translatorIds,
      characterTagIds: initial.characterTagIds,
      plotTagIds: initial.plotTagIds,
      coverImageId: initial.coverImageId ?? '',
      illustrationImageIds: initial.illustrationImageIds ?? [],
      sourceUrl: initial.sourceUrl ?? '',
      autoFillFields: initial.autoFillFields,
    };
  }, [initial]);

  const { error: draftError } = useDraftAutosave({
    store: draftStore ?? null,
    draftId: draftId ?? null,
    kind: 'series',
    label: title.trim() || '未命名系列',
    payload: draftPayload,
    baseline: baselinePayload,
    enabled: Boolean(draftId && draftStore),
    ...(initial ? { targetId: initial.id } : {}),
    ...(onDraftSaved ? { onSaved: onDraftSaved } : {}),
    ...(isDraftDiscarded ? { isDiscarded: isDraftDiscarded } : {}),
  });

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

  const finishPending = (items: SeriesMetaSyncItem[]): void => {
    if (!pending) return;
    const nextDraft = { ...pending.draft, autoFillFields: pending.autoFillFields };
    setPending(null);
    setBusy(true);
    void onSubmit(nextDraft, items).finally(() => setBusy(false));
  };

  return (
    <form
      className="tpr-editor-form-pane"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const nextDraft = {
          ...(initial ? { id: initial.id } : {}),
          title,
          summary,
          status,
          articleIds,
          authorIds,
          translatorIds,
          characterTagIds,
          plotTagIds,
          coverImageId: coverImageId === '' ? null : coverImageId,
          illustrationImageIds,
          sourceUrl: sourceUrl.trim() === '' ? null : sourceUrl.trim(),
          autoFillFields,
        };
        const before: MetaSyncBefore = baselinePayload;
        const after: MetaSyncBefore = {
          articleIds,
          authorIds,
          translatorIds,
          coverImageId,
          sourceUrl,
        };
        const triggered = triggeredMetaSyncFields(before, after);
        const candidates = computeMetaSyncCandidates(snapshot, before, after, triggered);
        if (candidates.length === 0) {
          setBusy(true);
          void onSubmit(nextDraft, []).finally(() => setBusy(false));
          return;
        }
        const nextAutoFillFields = mergeAutoFillFields(autoFillFields, triggered);
        setPending({
          draft: { ...nextDraft, autoFillFields: nextAutoFillFields },
          autoFillFields: nextAutoFillFields,
          groups: groupMetaSyncCandidates(snapshot, candidates, before, after),
          newMemberCount: articleIds.filter((id) => !before.articleIds.includes(id)).length,
          titles: new Map(
            articleIds.map((id) => [id, snapshot.maps.articles.get(id)?.title ?? id]),
          ),
        });
      }}
    >
      <div className="tpr-editor-form-scroll" ref={scrollContainerRef}>
        <div className="tpr-editor-form-inner">
          {collapsedBar}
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

          {/* Card 1: Basic Info */}
          <div className="tpr-paper-card flex flex-col gap-3.5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-2.5">
              <div className="flex items-center gap-2">
                <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                  {initial ? '编辑系列' : '新建系列'}
                </h2>
                <span
                  className={status === 'completed' ? 'tpr-badge-completed' : 'tpr-badge-ongoing'}
                >
                  {status === 'completed' ? '已完结 completed' : '连载中 ongoing'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {initial && onBatchEditSeries ? (
                  <button
                    type="button"
                    className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                    disabled={initial.articleIds.length === 0}
                    onClick={onBatchEditSeries}
                  >
                    批量编辑本系列文章
                  </button>
                ) : null}
                {initial && onOpenBatchImport ? (
                  <button
                    type="button"
                    className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                    onClick={() => onOpenBatchImport({ mode: 'split', seriesId: initial.id })}
                  >
                    批量导入连载
                  </button>
                ) : null}
                <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                  {initial ? `ID: ${initial.id}` : '尚未写入数据库'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              <Field
                label="系列标题"
                required
                containerRef={titleEnterRef}
                className="md:col-span-2"
              >
                <input
                  className="tpr-paper-input tpr-font-display h-[36px] text-[15px] font-semibold"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="请输入系列标题…"
                  required
                />
              </Field>

              <Field label="连载状态">
                <select
                  className="tpr-paper-select h-[36px]"
                  value={status}
                  onChange={(event) =>
                    setStatus(event.target.value === 'completed' ? 'completed' : 'ongoing')
                  }
                >
                  <option value="ongoing">连载中 (ongoing)</option>
                  <option value="completed">已完结 (completed)</option>
                </select>
              </Field>

              <Field label="原出处链接">
                <input
                  className="tpr-paper-input tpr-font-mono-num h-[36px] text-[12.5px]"
                  value={sourceUrl}
                  onChange={(event) => setSourceUrl(event.target.value)}
                  placeholder="https://…"
                />
              </Field>
            </div>

            <Field label="系列简介">
              <textarea
                className="tpr-paper-textarea"
                rows={2}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                placeholder="概述本系列的故事脉络…"
              />
            </Field>
          </div>

          {/* Card 2: Ordered Chapters (Drag-and-Drop + Arrow Reorder) */}
          <ArticleOrderPicker
            articles={snapshot.articles}
            value={articleIds}
            onChange={setArticleIds}
            onOpenArticle={onOpenArticle}
            onBatchEditSeries={onBatchEditSeries}
            scrollContainerRef={scrollContainerRef}
          />

          {/* Card 3: AutoFillFields */}
          <div className="tpr-paper-card flex flex-col gap-2.5 p-4">
            <div>
              <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                未来加入本系列的文章自动填上
              </h3>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                只填空字段，不会覆盖文章里已有的值；改动这些字段保存时也会提示同步已有章节
              </p>
            </div>
            <SeriesAutoFillFieldPicker
              idPrefix="series-form"
              value={autoFillFields}
              onChange={setAutoFillFields}
            />
          </div>

          {/* Card 4: Creators & Dual Tags */}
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

          {/* Card 5: Cover & Illustrations */}
          <CoverAndIllustrationsCard
            images={imageOptions}
            coverImageId={coverImageId}
            onCoverChange={setCoverImageId}
            illustrationImageIds={illustrationImageIds}
            onIllustrationsChange={setIllustrationImageIds}
            illustrationTitle="系列插图多选"
          />

          <div ref={bottomSentinelRef} className="h-px w-full" aria-hidden="true" />
        </div>
      </div>

      <ScrollToBottomButton targetRef={bottomSentinelRef} scrollContainerRef={scrollContainerRef} />

      <div className="tpr-editor-action-footer">
        <div className="flex flex-wrap items-center gap-2">
          {onDelete ? (
            <button
              type="button"
              className="tpr-btn-danger-ghost min-h-[34px] px-3 text-[12.5px]"
              onClick={() => void onDelete()}
            >
              删除系列
            </button>
          ) : null}
          {initial && onBatchEditSeries ? (
            <button
              type="button"
              className="tpr-btn-secondary-accent min-h-[34px] px-3 text-[12.5px]"
              disabled={initial.articleIds.length === 0}
              onClick={onBatchEditSeries}
            >
              批量编辑系列内文章（{initial.articleIds.length} 篇）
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
            disabled={busy || pending !== null}
          >
            {busy ? '保存中…' : '保存系列'}
          </button>
        </div>
      </div>

      {pending ? (
        <SeriesMetaSyncDialog
          seriesTitle={title.trim() || '未命名系列'}
          memberCount={pending.draft.articleIds.length}
          newMemberCount={pending.newMemberCount}
          groups={pending.groups}
          articleTitles={pending.titles}
          autoFillFields={pending.autoFillFields}
          onAutoFillFieldsChange={(next) => setPending({ ...pending, autoFillFields: next })}
          onConfirm={(items) => finishPending(items)}
          onSkip={() => finishPending([])}
          onCancel={() => setPending(null)}
        />
      ) : null}
    </form>
  );
}
