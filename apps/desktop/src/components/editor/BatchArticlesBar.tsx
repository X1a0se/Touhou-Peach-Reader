import type { BatchArticleEditPatch, DBSnapshot, Editor } from '@tpr/core';
import type { ArticleMeta, TagCategory } from '@tpr/schema';
import { normalizeName } from '@tpr/schema';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useServices } from '../../context.js';
import { useRecent } from '../../editor/RecentProvider.js';
import { useLibraryContext } from '../../library/LibraryProvider.js';
import { AuthorPicker } from '../AuthorPicker.js';
import { SeriesPicker } from '../SeriesPicker.js';
import { TagPicker } from '../TagPicker.js';
import type { Run } from './shared.js';

type PeopleMode = 'keep' | 'add' | 'set';
type TagMode = 'add' | 'remove';

export interface BatchArticlesBarProps {
  snapshot: DBSnapshot;
  selectedArticles: readonly ArticleMeta[];
  run: Run;
  editor: Editor;
  collapsedBar?: ReactNode;
  onClearSelection(): void;
  onAfterDelete(deletedIds: readonly string[]): void;
}

export function BatchArticlesBar({
  snapshot,
  selectedArticles,
  run,
  editor,
  collapsedBar,
  onClearSelection,
  onAfterDelete,
}: BatchArticlesBarProps) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const recent = useRecent();

  const [tagMode, setTagMode] = useState<TagMode>('add');
  const [characterTagIds, setCharacterTagIds] = useState<string[]>([]);
  const [plotTagIds, setPlotTagIds] = useState<string[]>([]);

  const [authorMode, setAuthorMode] = useState<PeopleMode>('keep');
  const [authorIds, setAuthorIds] = useState<string[]>([]);
  const [translatorMode, setTranslatorMode] = useState<PeopleMode>('keep');
  const [translatorIds, setTranslatorIds] = useState<string[]>([]);

  const [targetSeriesId, setTargetSeriesId] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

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

  const selectedIds = selectedArticles.map((article) => article.id);
  const count = selectedArticles.length;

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

  const applyPatch = async (
    patch: BatchArticleEditPatch,
    doneText: (updatedCount: number) => string,
    onSuccess?: () => void,
  ): Promise<void> => {
    if (selectedIds.length === 0 || busy) return;
    setBusy(true);
    let updatedCount = 0;
    try {
      const ok = await run(
        async () => {
          const result = await editor.batchEditArticles(selectedIds, patch);
          updatedCount = result.updatedCount;
        },
        () => doneText(updatedCount),
        { kind: 'notice', id: 'batch-articles' },
      );
      if (ok && onSuccess) onSuccess();
    } finally {
      setBusy(false);
    }
  };

  const applyTags = async (): Promise<void> => {
    if (characterTagIds.length === 0 && plotTagIds.length === 0) return;
    const patch: BatchArticleEditPatch =
      tagMode === 'add'
        ? {
            ...(characterTagIds.length > 0 ? { addCharacterTagIds: characterTagIds } : {}),
            ...(plotTagIds.length > 0 ? { addPlotTagIds: plotTagIds } : {}),
          }
        : {
            ...(characterTagIds.length > 0 ? { removeCharacterTagIds: characterTagIds } : {}),
            ...(plotTagIds.length > 0 ? { removePlotTagIds: plotTagIds } : {}),
          };
    const verb = tagMode === 'add' ? '追加' : '移除';
    await applyPatch(
      patch,
      (updated) => (updated > 0 ? `已为 ${updated} 篇文章${verb}标签` : '所选文章的标签均无变化'),
      () => {
        setCharacterTagIds([]);
        setPlotTagIds([]);
      },
    );
  };

  const applyPeople = async (): Promise<void> => {
    if (authorMode === 'keep' && translatorMode === 'keep') return;
    const patch: BatchArticleEditPatch = {
      ...(authorMode !== 'keep' ? { authors: { mode: authorMode, ids: authorIds } } : {}),
      ...(translatorMode !== 'keep'
        ? { translators: { mode: translatorMode, ids: translatorIds } }
        : {}),
    };
    await applyPatch(
      patch,
      (updated) =>
        updated > 0 ? `已更新 ${updated} 篇文章的作者/译者` : '所选文章的作者/译者均无变化',
      () => {
        setAuthorMode('keep');
        setAuthorIds([]);
        setTranslatorMode('keep');
        setTranslatorIds([]);
      },
    );
  };

  const applySeriesMove = async (nextSeriesId: string | null): Promise<void> => {
    const targetTitle = nextSeriesId
      ? (snapshot.maps.series.get(nextSeriesId)?.title ?? nextSeriesId)
      : '';
    await applyPatch(
      { seriesId: nextSeriesId },
      (updated) =>
        nextSeriesId
          ? updated > 0
            ? `已将 ${updated} 篇文章按序移入《${targetTitle}》`
            : `所选文章均已在《${targetTitle}》中`
          : updated > 0
            ? `已将 ${updated} 篇文章移出系列并转为短篇`
            : '所选文章均已为独立短篇',
      () => {
        if (nextSeriesId) setTargetSeriesId('');
      },
    );
  };

  const confirmDelete = async (): Promise<void> => {
    if (selectedIds.length === 0 || busy) return;
    setBusy(true);
    let deletedCount = 0;
    const idsSnapshot = [...selectedIds];
    try {
      const ok = await run(
        async () => {
          deletedCount = await editor.batchDeleteArticles(idsSnapshot);
        },
        () => `已批量删除 ${deletedCount} 篇文章`,
        { kind: 'notice', id: 'batch-delete-articles' },
      );
      if (ok) {
        setDeleteDialogOpen(false);
        onAfterDelete(idsSnapshot);
      }
    } finally {
      setBusy(false);
    }
  };

  const hasTagSelection = characterTagIds.length > 0 || plotTagIds.length > 0;
  const hasPeopleAction = authorMode !== 'keep' || translatorMode !== 'keep';

  return (
    <div className="tpr-editor-form-pane">
      <div className="tpr-editor-form-scroll">
        <div className="tpr-editor-form-inner">
          {collapsedBar}
          {/* Batch Header Summary */}
          <div className="tpr-paper-card flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-2.5">
              <div className="flex items-center gap-2">
                <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                  文章批量操作
                </h2>
                <span className="tpr-font-mono-num inline-flex h-[22px] items-center rounded-full border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] px-2 text-[11.5px] font-semibold text-[var(--tpr-accent-text)]">
                  已选 {count} 篇
                </span>
              </div>
              <button
                type="button"
                className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                onClick={onClearSelection}
              >
                清空选择
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {selectedArticles.slice(0, 6).map((article) => (
                <span
                  key={article.id}
                  className="inline-flex max-w-[220px] items-center rounded-md border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-2 py-0.5 text-[12px] text-[var(--tpr-fg-2)]"
                >
                  <span className="tpr-truncate">{article.title}</span>
                </span>
              ))}
              {count > 6 ? (
                <span className="tpr-font-mono-num inline-flex items-center rounded-md border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-2 py-0.5 text-[11.5px] text-[var(--tpr-muted)]">
                  +{count - 6} 篇
                </span>
              ) : null}
            </div>
          </div>

          {/* Card 1: Batch Tags */}
          <section className="tpr-paper-card flex flex-col gap-3.5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-2.5">
              <div>
                <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                  批量调整标签
                </h3>
                <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                  为已选 {count} 篇文章批量追加或移除角色与剧情标签
                </p>
              </div>
              <div
                className="inline-flex rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] p-0.5"
                role="tablist"
                aria-label="标签操作方式"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tagMode === 'add'}
                  onClick={() => setTagMode('add')}
                  className={`cursor-pointer rounded-md border-0 px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    tagMode === 'add'
                      ? 'bg-[var(--tpr-surface)] text-[var(--tpr-fg)] shadow-xs'
                      : 'bg-transparent text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]'
                  }`}
                >
                  批量追加
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tagMode === 'remove'}
                  onClick={() => setTagMode('remove')}
                  className={`cursor-pointer rounded-md border-0 px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    tagMode === 'remove'
                      ? 'bg-[var(--tpr-surface)] text-[var(--tpr-fg)] shadow-xs'
                      : 'bg-transparent text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]'
                  }`}
                >
                  批量移除
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              <TagPicker
                title={tagMode === 'add' ? '要追加的角色标签' : '要移除的角色标签'}
                category="character"
                options={characterTags}
                value={characterTagIds}
                onChange={setCharacterTagIds}
                onCreate={(name) => createTag('character', name)}
              />
              <TagPicker
                title={tagMode === 'add' ? '要追加的剧情标签' : '要移除的剧情标签'}
                category="plot"
                options={plotTags}
                value={plotTagIds}
                onChange={setPlotTagIds}
                onCreate={(name) => createTag('plot', name)}
              />
            </div>

            <div className="flex justify-end border-t border-[var(--tpr-border-soft)] pt-2.5">
              <button
                type="button"
                className="tpr-btn-primary min-h-[34px] px-4 text-[12.5px]"
                disabled={!hasTagSelection || busy}
                onClick={() => void applyTags()}
              >
                {tagMode === 'add' ? `追加标签到 ${count} 篇文章` : `从 ${count} 篇文章移除标签`}
              </button>
            </div>
          </section>

          {/* Card 2: Batch Authors & Translators */}
          <section className="tpr-paper-card flex flex-col gap-3.5 p-4">
            <div className="border-b border-[var(--tpr-border-soft)] pb-2.5">
              <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                批量设置 / 追加作者与译者
              </h3>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                「追加」保留原有署名并去重；「替换」将覆盖已选文章的对应字段
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">作者</span>
                  <select
                    aria-label="作者批量修改模式"
                    className="tpr-paper-select h-[30px] w-auto min-w-[116px] text-[12px]"
                    value={authorMode}
                    onChange={(event) => setAuthorMode(event.target.value as PeopleMode)}
                  >
                    <option value="keep">不修改</option>
                    <option value="add">追加作者</option>
                    <option value="set">替换作者</option>
                  </select>
                </div>
                {authorMode !== 'keep' ? (
                  <AuthorPicker
                    title="作者"
                    authors={authors}
                    value={authorIds}
                    onChange={setAuthorIds}
                  />
                ) : (
                  <p className="m-0 rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-bg)] px-3 py-2 text-[12px] text-[var(--tpr-muted)]">
                    保持各篇文章现有作者不变
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">译者</span>
                  <select
                    aria-label="译者批量修改模式"
                    className="tpr-paper-select h-[30px] w-auto min-w-[116px] text-[12px]"
                    value={translatorMode}
                    onChange={(event) => setTranslatorMode(event.target.value as PeopleMode)}
                  >
                    <option value="keep">不修改</option>
                    <option value="add">追加译者</option>
                    <option value="set">替换译者</option>
                  </select>
                </div>
                {translatorMode !== 'keep' ? (
                  <AuthorPicker
                    title="译者"
                    authors={translators}
                    value={translatorIds}
                    onChange={setTranslatorIds}
                  />
                ) : (
                  <p className="m-0 rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-bg)] px-3 py-2 text-[12px] text-[var(--tpr-muted)]">
                    保持各篇文章现有译者不变
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-end border-t border-[var(--tpr-border-soft)] pt-2.5">
              <button
                type="button"
                className="tpr-btn-primary min-h-[34px] px-4 text-[12.5px]"
                disabled={!hasPeopleAction || busy}
                onClick={() => void applyPeople()}
              >
                应用作者 / 译者改动
              </button>
            </div>
          </section>

          {/* Card 3: Batch Move to Series */}
          <section className="tpr-paper-card flex flex-col gap-3.5 p-4">
            <div className="border-b border-[var(--tpr-border-soft)] pb-2.5">
              <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                批量移入指定系列
              </h3>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                按当前列表顺序依次追加至目标系列末尾；若文章已在其他系列中将自动迁出
              </p>
            </div>

            <SeriesPicker
              series={seriesOptions}
              value={targetSeriesId}
              onChange={setTargetSeriesId}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--tpr-border-soft)] pt-2.5">
              <button
                type="button"
                className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
                disabled={busy}
                onClick={() => void applySeriesMove(null)}
              >
                移出系列（转为独立短篇）
              </button>
              <button
                type="button"
                className="tpr-btn-primary min-h-[34px] px-4 text-[12.5px]"
                disabled={!targetSeriesId || busy}
                onClick={() => void applySeriesMove(targetSeriesId)}
              >
                按序移入所选系列（{count} 篇）
              </button>
            </div>
          </section>

          {/* Card 4: Batch Delete */}
          <section className="tpr-paper-card flex flex-wrap items-center justify-between gap-3 border-[var(--tpr-danger-border)] bg-[var(--tpr-danger-soft)] p-4">
            <div>
              <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-danger-fg)]">
                批量删除所选文章
              </h3>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-fg-2)]">
                删除后将同步清理系列目录与精选推荐记录，此操作不可撤销
              </p>
            </div>
            <button
              type="button"
              className="tpr-btn-danger-solid min-h-[34px] px-4 text-[12.5px]"
              disabled={busy}
              onClick={() => setDeleteDialogOpen(true)}
            >
              批量删除（{count} 篇）
            </button>
          </section>
        </div>
      </div>

      {deleteDialogOpen ? (
        <BatchDeleteConfirmDialog
          articles={selectedArticles}
          busy={busy}
          onCancel={() => setDeleteDialogOpen(false)}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}
    </div>
  );
}

function BatchDeleteConfirmDialog({
  articles,
  busy,
  onCancel,
  onConfirm,
}: {
  articles: readonly ArticleMeta[];
  busy: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  return (
    <div className="tpr-dialog-mask tpr-dialog-backdrop">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="tpr-dialog-panel tpr-paper-dialog max-w-[480px] outline-none"
      >
        <div className="border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-5 py-4">
          <h2
            id={titleId}
            className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-danger-fg)]"
          >
            确认批量删除 {articles.length} 篇文章？
          </h2>
          <p className="m-0 mt-1 text-[12.5px] text-[var(--tpr-muted)]">
            删除后将同步移除系列目录中的对应条目与精选推荐，且无法恢复。
          </p>
        </div>

        <div className="max-h-[220px] overflow-y-auto bg-[var(--tpr-bg)] px-5 py-3.5">
          <ul className="m-0 flex flex-col gap-1.5 pl-4 text-[13px] text-[var(--tpr-fg)]">
            {articles.slice(0, 8).map((article) => (
              <li key={article.id} className="tpr-truncate">
                《{article.title}》
              </li>
            ))}
          </ul>
          {articles.length > 8 ? (
            <p className="m-0 mt-2 text-[12px] text-[var(--tpr-muted)]">
              ……等共 {articles.length} 篇文章
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-5 py-3">
          <button
            type="button"
            className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            className="tpr-btn-danger-solid min-h-[34px] px-4 text-[12.5px]"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? '删除中…' : `确认删除（${articles.length} 篇）`}
          </button>
        </div>
      </div>
    </div>
  );
}
