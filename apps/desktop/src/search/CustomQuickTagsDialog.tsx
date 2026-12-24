import {
  MAX_CUSTOM_QUICK_TAGS,
  moveListItem,
  normalizeTagName,
  type QuickTagCategory,
  reorderList,
} from '@tpr/core';
import { normalizeName, type Tag } from '@tpr/schema';
import { useEffect, useMemo, useRef, useState } from 'react';

export interface CustomQuickTagsDialogProps {
  open: boolean;
  kind: QuickTagCategory;
  initialSelected: readonly string[];
  defaultNames: readonly string[];
  tags: readonly Tag[];
  tagCounts: ReadonlyMap<string, number>;
  blockedTagIds: ReadonlySet<string>;
  blockedTagNames: ReadonlySet<string>;
  onSave(nextNames: string[] | null): void;
  onClose(): void;
}

export function CustomQuickTagsDialog({
  open,
  kind,
  initialSelected,
  defaultNames,
  tags,
  tagCounts,
  blockedTagIds,
  blockedTagNames,
  onSave,
  onClose,
}: CustomQuickTagsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [limitHit, setLimitHit] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setDraft([...initialSelected]);
      setSearch('');
      setDragIndex(null);
      setDragOverIndex(null);
      setLimitHit(false);
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
      requestAnimationFrame(() => searchRef.current?.focus());
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
  }, [open, initialSelected]);

  const draftNormSet = useMemo(() => new Set(draft.map((n) => normalizeTagName(n))), [draft]);

  const candidates = useMemo(() => {
    const needle = normalizeName(search);
    return tags
      .filter((t) => t.category === kind)
      .map((t) => {
        const norm = normalizeTagName(t.name);
        const blocked = blockedTagIds.has(t.id) || blockedTagNames.has(norm);
        const selected = draftNormSet.has(norm);
        const count = tagCounts.get(t.id) ?? 0;
        return { tag: t, blocked, selected, count };
      })
      .filter(({ tag }) => {
        if (!needle) return true;
        if (normalizeName(tag.name).includes(needle)) return true;
        return (tag.aliases ?? []).some((a) => normalizeName(a).includes(needle));
      })
      .sort((a, b) => {
        if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
        if (b.count !== a.count) return b.count - a.count;
        return a.tag.name.localeCompare(b.tag.name, 'zh-Hans-CN');
      });
  }, [tags, kind, search, blockedTagIds, blockedTagNames, draftNormSet, tagCounts]);

  const toggleCandidate = (name: string) => {
    const norm = normalizeTagName(name);
    if (draftNormSet.has(norm)) {
      setDraft((prev) => prev.filter((item) => normalizeTagName(item) !== norm));
      setLimitHit(false);
      return;
    }
    if (draft.length >= MAX_CUSTOM_QUICK_TAGS) {
      setLimitHit(true);
      return;
    }
    setDraft((prev) => [...prev, name]);
    setLimitHit(false);
  };

  const handleSave = () => {
    const sameAsDefault =
      draft.length === defaultNames.length &&
      draft.every(
        (name, index) => normalizeTagName(name) === normalizeTagName(defaultNames[index] ?? ''),
      );
    onSave(sameAsDefault ? null : draft);
    onClose();
  };

  const handleRestoreDefault = () => {
    setDraft([...defaultNames]);
    setLimitHit(false);
  };

  const isChar = kind === 'character';
  const title = isChar ? '自定义常用角色标签' : '自定义常用剧情标签';

  return (
    <dialog
      ref={dialogRef}
      className="tpr-custom-tags-dialog"
      aria-labelledby="tpr-custom-tags-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === dialogRef.current) {
          onClose();
        }
      }}
    >
      <div className="tpr-paper-dialog-head items-center">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 id="tpr-custom-tags-dialog-title" className="tpr-paper-dialog-title tpr-truncate">
            {title}
          </h2>
          <span
            className={`tpr-history-count-badge shrink-0 ${
              draft.length >= MAX_CUSTOM_QUICK_TAGS ? 'is-full' : ''
            }`}
          >
            {draft.length} / {MAX_CUSTOM_QUICK_TAGS}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="tpr-paper-dialog-close"
          aria-label="关闭自定义标签弹窗"
        >
          <svg
            className="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      <div className="tpr-custom-tags-dialog-body">
        {/* 上区：当前已选（按展示顺序） */}
        <section className="flex flex-col gap-2.5" aria-labelledby="tpr-custom-selected-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <h3
                id="tpr-custom-selected-heading"
                className="m-0 text-[13.5px] font-semibold text-[var(--tpr-fg)]"
              >
                当前已选（按展示顺序）
              </h3>
              <span className="text-[12px] text-[var(--tpr-muted)]">
                支持拖拽排序、左右按钮微调或点击移除
              </span>
            </div>
            {limitHit || draft.length >= MAX_CUSTOM_QUICK_TAGS ? (
              <span className="rounded border border-[var(--tpr-warn-border)] bg-[var(--tpr-warn-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--tpr-warn-fg)]">
                最多可选择 {MAX_CUSTOM_QUICK_TAGS} 个常用标签
              </span>
            ) : null}
          </div>

          <div className="tpr-custom-selected-stage">
            {draft.length === 0 ? (
              <p className="m-0 w-full py-3 text-center text-[13px] text-[var(--tpr-muted)]">
                尚未选择任何标签，可从下方候选池点选添加，或点击「恢复默认」。
              </p>
            ) : (
              draft.map((name, idx) => (
                // biome-ignore lint/a11y/noStaticElementInteractions: HTML5 拖拽重排容器，内部提供无障碍左右移与移除按钮
                <div
                  key={normalizeTagName(name)}
                  draggable
                  onDragStart={(event) => {
                    setDragIndex(idx);
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', String(idx));
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (dragOverIndex !== idx) setDragOverIndex(idx);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (dragIndex !== null && dragIndex !== idx) {
                      setDraft((prev) => reorderList(prev, dragIndex, idx));
                    }
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  className={`tpr-custom-selected-pill ${
                    isChar
                      ? 'tpr-custom-selected-pill--character'
                      : 'tpr-custom-selected-pill--plot'
                  } ${dragIndex === idx ? 'is-dragging' : ''} ${
                    dragOverIndex === idx && dragIndex !== idx ? 'is-drag-over' : ''
                  }`}
                >
                  <svg
                    className="h-3 w-3 shrink-0 opacity-60"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="9" cy="6" r="1" />
                    <circle cx="9" cy="12" r="1" />
                    <circle cx="9" cy="18" r="1" />
                    <circle cx="15" cy="6" r="1" />
                    <circle cx="15" cy="12" r="1" />
                    <circle cx="15" cy="18" r="1" />
                  </svg>
                  <span>#{name}</span>
                  <span className="tpr-pill-order-actions">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => setDraft((prev) => moveListItem(prev, idx, -1))}
                      aria-label={`将 ${name} 左移一位`}
                      title="左移"
                      className="tpr-pill-mini-btn"
                    >
                      <svg
                        className="h-[11px] w-[11px]"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="15 18 9 12 15 6" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      disabled={idx === draft.length - 1}
                      onClick={() => setDraft((prev) => moveListItem(prev, idx, 1))}
                      aria-label={`将 ${name} 右移一位`}
                      title="右移"
                      className="tpr-pill-mini-btn"
                    >
                      <svg
                        className="h-[11px] w-[11px]"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="9 18 15 12 9 6" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDraft((prev) => prev.filter((_, i) => i !== idx));
                        setLimitHit(false);
                      }}
                      aria-label={`移除 ${name}`}
                      title="移除"
                      className="tpr-pill-mini-btn tpr-pill-mini-btn--remove"
                    >
                      <svg
                        className="h-[11px] w-[11px]"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
        </section>

        {/* 下区：书库候选池 */}
        <section className="flex flex-col gap-2.5" aria-labelledby="tpr-custom-pool-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3
              id="tpr-custom-pool-heading"
              className="m-0 text-[13.5px] font-semibold text-[var(--tpr-fg)]"
            >
              书库候选池
            </h3>
            <span className="text-[12px] text-[var(--tpr-muted)]">
              按作品数降序排列，已全局屏蔽的标签不可选
            </span>
          </div>

          <div className="relative flex items-center">
            <svg
              className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--tpr-muted)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7.5" />
              <path d="M20 20l-3.8-3.8" />
            </svg>
            <label htmlFor="tpr-candidate-search-input" className="sr-only">
              搜索候选标签或别名
            </label>
            <input
              id="tpr-candidate-search-input"
              ref={searchRef}
              type="text"
              autoComplete="off"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={`搜索${isChar ? '角色' : '剧情'}标签或别名…`}
              className="tpr-candidate-search-input"
            />
            {search.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  searchRef.current?.focus();
                }}
                aria-label="清空候选搜索"
                className="absolute right-2 inline-flex h-6 w-6 items-center justify-center rounded border-0 bg-transparent text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]"
              >
                ×
              </button>
            ) : null}
          </div>

          <div className="tpr-candidate-pool-list">
            {candidates.length === 0 ? (
              <p className="m-0 w-full py-5 text-center text-[13px] text-[var(--tpr-muted)]">
                未找到与「{search}」匹配的候选标签或别名
              </p>
            ) : (
              candidates.map(({ tag, blocked, selected, count }) => {
                if (blocked) {
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      disabled
                      className="tpr-candidate-tag-btn is-blocked"
                      title="该标签已在本地屏蔽列表中，无法添加到常用标签"
                    >
                      <svg
                        className="h-3 w-3 shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                        <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                        <line x1="1" y1="1" x2="23" y2="23" />
                      </svg>
                      <span>#{tag.name}</span>
                      <span className="tpr-blocked-tag-label">已屏蔽</span>
                    </button>
                  );
                }

                return (
                  <button
                    key={tag.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleCandidate(tag.name)}
                    className={`tpr-candidate-tag-btn ${
                      isChar ? 'tpr-candidate-tag-btn--character' : 'tpr-candidate-tag-btn--plot'
                    } ${selected ? 'is-selected' : ''}`}
                  >
                    {selected ? (
                      <svg
                        className="h-3 w-3 shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    ) : isChar ? (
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
                      <span className="text-[var(--tpr-muted)]">#</span>
                    )}
                    <span>{isChar ? `#${tag.name}` : tag.name}</span>
                    <span className="tpr-font-mono-num text-[11px] opacity-75">{count}</span>
                  </button>
                );
              })
            )}
          </div>
        </section>
      </div>

      <div className="tpr-paper-dialog-foot flex-wrap justify-between">
        <button type="button" onClick={handleRestoreDefault} className="tpr-paper-dialog-btn">
          恢复默认
        </button>
        <div className="flex items-center gap-2.5">
          <button type="button" onClick={onClose} className="tpr-paper-dialog-btn">
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="tpr-paper-dialog-btn tpr-paper-dialog-btn--primary"
          >
            保存
          </button>
        </div>
      </div>
    </dialog>
  );
}
