import type { ArticleMeta } from '@tpr/schema';
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';

export interface ArticleOrderPickerProps {
  articles: readonly ArticleMeta[];
  value: string[];
  onChange(next: string[]): void;
  /** 点击目录标题时跳转；不传则标题保持纯展示 */
  onOpenArticle?: ((id: string) => void) | undefined;
  /** 可选：标题栏右侧「批量编辑本系列文章」快捷入口 */
  onBatchEditSeries?: (() => void) | undefined;
  /** 可选：表单滚动容器 ref，用于拖拽到边缘时自动滚动 */
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
}

interface ChapterDragState {
  pointerId: number;
  startX: number;
  startY: number;
  lastClientY: number;
  fromIdx: number;
  targetToIdx: number;
  sourceRow: HTMLElement;
  listEl: HTMLElement;
  ghostEl: HTMLElement | null;
  active: boolean;
  offsetY: number;
  fixedLeft: number;
  autoScrollRaf: number | null;
}

/**
 * 系列目录编辑器（对照 editor.html）：编号即 `articleIds` 的顺序。
 * 支持指针拖拽排序（带浮动幽灵卡片、2px 落点指示线与边缘自动滚动）、
 * 拖拽手柄焦点 ↑/↓ 键排序、右侧上移/下移按钮，以及点击文章标题直达编辑。
 */
export function ArticleOrderPicker({
  articles,
  value,
  onChange,
  onOpenArticle,
  onBatchEditSeries,
  scrollContainerRef,
}: ArticleOrderPickerProps) {
  const [filter, setFilter] = useState('');
  const [reorderedId, setReorderedId] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement | null>(null);
  const dragRef = useRef<ChapterDragState | null>(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const suppressClickUntilRef = useRef(0);

  valueRef.current = value;
  onChangeRef.current = onChange;

  const byId = new Map(articles.map((article) => [article.id, article]));
  const selected = new Set(value);
  const needle = filter.trim().toLowerCase();
  const candidates = articles.filter(
    (article) =>
      !selected.has(article.id) && (needle === '' || article.title.toLowerCase().includes(needle)),
  );

  const reorder = (fromIdx: number, toIdx: number): void => {
    const current = valueRef.current;
    if (
      fromIdx < 0 ||
      fromIdx >= current.length ||
      toIdx < 0 ||
      toIdx >= current.length ||
      fromIdx === toIdx
    ) {
      return;
    }
    const next = [...current];
    const [item] = next.splice(fromIdx, 1);
    if (item === undefined) return;
    next.splice(toIdx, 0, item);
    setReorderedId(item);
    onChangeRef.current(next);
  };

  useEffect(() => {
    if (!reorderedId) return;
    const timer = window.setTimeout(() => setReorderedId(null), 260);
    return () => window.clearTimeout(timer);
  }, [reorderedId]);

  const move = (index: number, delta: number): void => {
    reorder(index, index + delta);
  };

  const remove = (id: string): void => onChange(value.filter((item) => item !== id));
  const add = (id: string): void => {
    if (selected.has(id)) return;
    onChange([...value, id]);
    setFilter('');
  };

  const clearDropIndicators = (listEl: HTMLElement | null) => {
    if (!listEl) return;
    for (const el of listEl.querySelectorAll('.is-drop-before, .is-drop-after')) {
      el.classList.remove('is-drop-before', 'is-drop-after');
    }
  };

  const cleanupDragRef = useRef<() => void>(() => {});

  useEffect(() => {
    return () => {
      cleanupDragRef.current();
    };
  }, []);

  const handleRowPointerDown = (event: ReactPointerEvent<HTMLLIElement>, fromIdx: number): void => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (value.length <= 1) return;

    const target = event.target as HTMLElement;
    // 右侧上移/下移/移除操作按钮不触发拖拽；手柄、整行空白及标题均支持按住拖动（短按标题仍正常跳转）
    if (target.closest('[data-chapter-action-btn]')) return;

    const row = event.currentTarget;
    const listEl = listRef.current;
    if (!listEl) return;

    if (target.closest('[data-chapter-drag-handle]')) {
      event.preventDefault();
    }

    cleanupDragRef.current();

    const updateDropTarget = (clientY: number) => {
      const ds = dragRef.current;
      if (!ds?.active) return;
      const rows = [...ds.listEl.querySelectorAll<HTMLElement>('[data-chapter-row]')];
      if (rows.length === 0) return;

      clearDropIndicators(ds.listEl);

      let insertIdx: number | null = null;
      let indicatorRow: HTMLElement | null = null;
      let indicatorPos: 'before' | 'after' | null = null;

      for (const candidateRow of rows) {
        const rect = candidateRow.getBoundingClientRect();
        const mid = rect.top + rect.height / 2;
        if (clientY < mid) {
          insertIdx = Number(candidateRow.getAttribute('data-idx'));
          indicatorRow = candidateRow;
          indicatorPos = 'before';
          break;
        }
      }

      if (insertIdx === null) {
        const lastRow = rows[rows.length - 1];
        if (lastRow) {
          insertIdx = Number(lastRow.getAttribute('data-idx')) + 1;
          indicatorRow = lastRow;
          indicatorPos = 'after';
        }
      }

      if (insertIdx === null) return;
      const toIdx = insertIdx > ds.fromIdx ? insertIdx - 1 : insertIdx;
      ds.targetToIdx = toIdx;

      if (toIdx !== ds.fromIdx && indicatorRow && indicatorPos) {
        indicatorRow.classList.add(indicatorPos === 'before' ? 'is-drop-before' : 'is-drop-after');
      }
    };

    const tickAutoScroll = () => {
      const ds = dragRef.current;
      if (!ds?.active) return;
      const scrollEl = scrollContainerRef?.current ?? null;
      if (scrollEl) {
        const rect = scrollEl.getBoundingClientRect();
        const edge = 56;
        let delta = 0;
        if (ds.lastClientY < rect.top + edge) {
          delta = -Math.ceil(((rect.top + edge - ds.lastClientY) / edge) * 10);
        } else if (ds.lastClientY > rect.bottom - edge) {
          delta = Math.ceil(((ds.lastClientY - (rect.bottom - edge)) / edge) * 10);
        }
        if (delta !== 0) {
          const prevTop = scrollEl.scrollTop;
          scrollEl.scrollTop += delta;
          if (scrollEl.scrollTop !== prevTop) {
            updateDropTarget(ds.lastClientY);
          }
        }
      }
      ds.autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      const ds = dragRef.current;
      if (!ds || moveEvent.pointerId !== ds.pointerId) return;
      ds.lastClientY = moveEvent.clientY;

      if (!ds.active) {
        const dx = moveEvent.clientX - ds.startX;
        const dy = moveEvent.clientY - ds.startY;
        if (Math.hypot(dx, dy) < 5) return;

        ds.active = true;
        const rect = ds.sourceRow.getBoundingClientRect();
        ds.offsetY = ds.startY - rect.top;
        ds.fixedLeft = rect.left;

        const ghost = ds.sourceRow.cloneNode(true) as HTMLElement;
        ghost.classList.remove(
          'is-dragging',
          'is-drop-before',
          'is-drop-after',
          'is-just-reordered',
        );
        ghost.classList.add('tpr-chapter-drag-ghost');
        ghost.setAttribute('aria-hidden', 'true');
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        document.body.appendChild(ghost);
        ds.ghostEl = ghost;

        ds.sourceRow.classList.add('is-dragging');
        document.body.classList.add('is-chapter-dragging');
        ds.autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
      }

      moveEvent.preventDefault();
      if (ds.ghostEl) {
        const ghostY = moveEvent.clientY - ds.offsetY;
        const ghostX =
          ds.fixedLeft + Math.max(-18, Math.min(18, (moveEvent.clientX - ds.startX) * 0.25));
        ds.ghostEl.style.transform = `translate3d(${ghostX}px, ${ghostY}px, 0) scale(1.01)`;
      }
      updateDropTarget(moveEvent.clientY);
    };

    const cleanup = () => {
      const ds = dragRef.current;
      if (!ds) return;
      if (ds.autoScrollRaf !== null) window.cancelAnimationFrame(ds.autoScrollRaf);
      if (ds.ghostEl?.parentNode) ds.ghostEl.parentNode.removeChild(ds.ghostEl);
      ds.sourceRow.classList.remove('is-dragging');
      clearDropIndicators(ds.listEl);
      document.body.classList.remove('is-chapter-dragging');
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onDragKeydown);
      dragRef.current = null;
    };

    const onPointerUp = (upEvent: PointerEvent) => {
      const ds = dragRef.current;
      if (!ds || upEvent.pointerId !== ds.pointerId) return;
      const wasActive = ds.active;
      const startIndex = ds.fromIdx;
      const targetIndex = ds.targetToIdx;
      cleanup();

      if (wasActive) {
        suppressClickUntilRef.current = Date.now() + 260;
        if (targetIndex !== startIndex) {
          reorder(startIndex, targetIndex);
        }
      }
    };

    const onPointerCancel = (cancelEvent: PointerEvent) => {
      const ds = dragRef.current;
      if (!ds || cancelEvent.pointerId !== ds.pointerId) return;
      cleanup();
    };

    const onDragKeydown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape' && dragRef.current) {
        keyEvent.preventDefault();
        suppressClickUntilRef.current = Date.now() + 180;
        cleanup();
      }
    };

    cleanupDragRef.current = cleanup;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastClientY: event.clientY,
      fromIdx,
      targetToIdx: fromIdx,
      sourceRow: row,
      listEl,
      ghostEl: null,
      active: false,
      offsetY: 0,
      fixedLeft: 0,
      autoScrollRaf: null,
    };

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onDragKeydown);
  };

  const canReorder = value.length > 1;

  return (
    <div className="tpr-paper-card flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
            章节目录
          </h3>
          <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
            拖拽或点右侧箭头调整顺序，点标题可直接前往编辑
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
            共 {value.length} 篇
          </span>
          {onBatchEditSeries && value.length > 0 ? (
            <button
              type="button"
              className="tpr-btn-secondary-accent min-h-[28px] px-2.5 text-[11.5px]"
              onClick={onBatchEditSeries}
            >
              批量编辑本系列文章
            </button>
          ) : null}
        </div>
      </div>

      {value.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-bg)] px-4 py-5 text-center text-[12.5px] text-[var(--tpr-muted)]">
          当前系列暂无关联章节。可从下方列表添加，或在「文章」标签页将文章归入本系列。
        </div>
      ) : (
        <ol ref={listRef} className="tpr-chapter-order-list m-0 flex flex-col gap-1.5 pl-0">
          {value.map((id, index) => {
            const article = byId.get(id);
            const titleText = article?.title ?? `缺失的文章 ${id}`;
            return (
              <li
                key={id}
                data-chapter-row
                data-article-id={id}
                data-idx={index}
                onPointerDown={(event) => handleRowPointerDown(event, index)}
                onDragStart={(event) => event.preventDefault()}
                className={`tpr-chapter-order-row flex list-none items-center justify-between gap-2 rounded-lg px-2.5 py-2 ${
                  canReorder ? 'is-draggable' : ''
                } ${reorderedId === id ? 'is-just-reordered' : ''}`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <button
                    type="button"
                    data-chapter-drag-handle
                    disabled={!canReorder}
                    aria-label={`拖动调整「${titleText}」排序，聚焦后也可按上下方向键移动`}
                    title={
                      canReorder ? '按住拖动调整排序（聚焦后也可按 ↑ ↓ 键移动）' : '仅有一篇章节'
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowUp' && index > 0) {
                        event.preventDefault();
                        move(index, -1);
                      } else if (event.key === 'ArrowDown' && index < value.length - 1) {
                        event.preventDefault();
                        move(index, 1);
                      }
                    }}
                    className="tpr-chapter-drag-handle"
                  >
                    <svg
                      className="h-[14px] w-[14px]"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <circle cx="9" cy="6" r="1.5" />
                      <circle cx="15" cy="6" r="1.5" />
                      <circle cx="9" cy="12" r="1.5" />
                      <circle cx="15" cy="12" r="1.5" />
                      <circle cx="9" cy="18" r="1.5" />
                      <circle cx="15" cy="18" r="1.5" />
                    </svg>
                  </button>
                  <span className="tpr-chapter-order-num flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[11.5px] font-semibold text-[var(--tpr-muted)]">
                    {index + 1}
                  </span>
                  {article && onOpenArticle ? (
                    <button
                      type="button"
                      className="tpr-truncate min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left text-[13.5px] font-medium text-[var(--tpr-accent-text)] underline-offset-2 hover:underline"
                      aria-label={`打开《${article.title}》`}
                      title="点击跳转至文章标签页编辑此篇"
                      onClick={() => {
                        if (Date.now() < suppressClickUntilRef.current) return;
                        onOpenArticle(article.id);
                      }}
                    >
                      {article.title}
                    </button>
                  ) : (
                    <span
                      className={`tpr-truncate min-w-0 flex-1 text-[13.5px] font-medium ${
                        article ? 'text-[var(--tpr-fg)]' : 'text-[var(--tpr-danger-fg)]'
                      }`}
                    >
                      {titleText}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-chapter-action-btn
                    className="tpr-btn-icon-only h-7 w-7"
                    aria-label={`上移《${article?.title ?? id}》`}
                    title="上移"
                    onClick={() => move(index, -1)}
                    disabled={index === 0}
                  >
                    <svg
                      className="h-[14px] w-[14px]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="18 15 12 9 6 15" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    data-chapter-action-btn
                    className="tpr-btn-icon-only h-7 w-7"
                    aria-label={`下移《${article?.title ?? id}》`}
                    title="下移"
                    onClick={() => move(index, 1)}
                    disabled={index === value.length - 1}
                  >
                    <svg
                      className="h-[14px] w-[14px]"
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
                  </button>
                  <button
                    type="button"
                    data-chapter-action-btn
                    className="tpr-btn-icon-only h-7 w-7 text-[var(--tpr-danger-fg)]"
                    aria-label={`移除《${article?.title ?? id}》`}
                    title="移出本系列"
                    onClick={() => remove(id)}
                  >
                    <svg
                      className="h-[14px] w-[14px]"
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
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-col gap-2 border-t border-[var(--tpr-border-soft)] pt-3">
        <input
          className="tpr-paper-input h-[34px] text-[12.5px]"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="搜索要加入目录的文章…"
          aria-label="搜索要加入目录的文章"
          maxLength={120}
        />
        <div className="flex max-h-32 flex-wrap gap-1.5 overflow-auto rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-2">
          {candidates.length === 0 ? (
            <span className="px-1 text-[12px] text-[var(--tpr-muted)]">
              {needle ? '没有匹配的文章。' : '所有文章都已在目录里。'}
            </span>
          ) : null}
          {candidates.map((article) => (
            <button
              key={article.id}
              type="button"
              className="tpr-editor-tag-chip is-plot cursor-pointer hover:border-[var(--tpr-accent-border)] hover:bg-[var(--tpr-accent-soft)] hover:text-[var(--tpr-accent-text)]"
              aria-label={`添加《${article.title}》`}
              onClick={() => add(article.id)}
            >
              <span>+ {article.title}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
