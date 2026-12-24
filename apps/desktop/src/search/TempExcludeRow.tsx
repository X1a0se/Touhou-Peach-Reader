import { normalizeTagName, type SearchFilterPill } from '@tpr/core';
import { normalizeName, type Tag } from '@tpr/schema';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface TempExcludeRowProps {
  tags: readonly Tag[];
  tagCounts: ReadonlyMap<string, number>;
  excludedTags: readonly string[];
  activeFilters: readonly SearchFilterPill[];
  blockedTagIds: ReadonlySet<string>;
  blockedTagNames: ReadonlySet<string>;
  onToggleExclude(tagName: string): void;
  onClearExcludes(): void;
}

type ExcludeTab = 'all' | 'character' | 'plot';

export function TempExcludeRow({
  tags,
  tagCounts,
  excludedTags,
  activeFilters,
  blockedTagIds,
  blockedTagNames,
  onToggleExclude,
  onClearExcludes,
}: TempExcludeRowProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ExcludeTab>('all');
  const [query, setQuery] = useState('');
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const closePopover = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => searchInputRef.current?.focus());

    const onMouseDown = (event: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closePopover(true);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, closePopover]);

  const includedNormSet = useMemo(() => {
    const set = new Set<string>();
    for (const f of activeFilters) {
      if (f.type === 'character' || f.type === 'plot') {
        set.add(normalizeTagName(f.value));
      }
    }
    return set;
  }, [activeFilters]);

  const excludedNormSet = useMemo(
    () => new Set(excludedTags.map((name) => normalizeTagName(name))),
    [excludedTags],
  );

  const options = useMemo(() => {
    const needle = normalizeName(query);
    return tags
      .filter((tag) => {
        if (tab === 'character') return tag.category === 'character';
        if (tab === 'plot') return tag.category === 'plot';
        return tag.category === 'character' || tag.category === 'plot';
      })
      .filter((tag) => {
        if (!needle) return true;
        if (normalizeName(tag.name).includes(needle)) return true;
        return (tag.aliases ?? []).some((a) => normalizeName(a).includes(needle));
      })
      .map((tag) => {
        const norm = normalizeTagName(tag.name);
        const blocked = blockedTagIds.has(tag.id) || blockedTagNames.has(norm);
        const selected = excludedNormSet.has(norm);
        const included = includedNormSet.has(norm);
        const count = tagCounts.get(tag.id) ?? 0;
        return { tag, blocked, selected, included, count };
      })
      .sort((a, b) => {
        if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
        if (a.selected !== b.selected) return a.selected ? -1 : 1;
        if (b.count !== a.count) return b.count - a.count;
        return a.tag.name.localeCompare(b.tag.name, 'zh-Hans-CN');
      });
  }, [
    tags,
    tab,
    query,
    blockedTagIds,
    blockedTagNames,
    excludedNormSet,
    includedNormSet,
    tagCounts,
  ]);

  const hasExcludes = excludedTags.length > 0;

  return (
    <section
      className={`tpr-temp-exclude-bar ${hasExcludes ? 'has-excludes' : ''}`}
      aria-label="本次临时排除标签"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <span className="tpr-exclude-logic-tag" title="仅对当前检索临时生效，不修改全局屏蔽列表">
          <span>我现在不想看——</span>
        </span>

        {hasExcludes ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {excludedTags.map((tagName) => (
              <button
                key={normalizeTagName(tagName)}
                type="button"
                onClick={() => onToggleExclude(tagName)}
                className="tpr-filter-pill tpr-filter-pill--exclude"
                title={`点击取消临时排除「${tagName}」`}
                aria-label={`取消临时排除标签 ${tagName}`}
              >
                <span className="tpr-exclude-pill-label">#{tagName}</span>
                <span className="tpr-filter-pill-remove" aria-hidden="true">
                  ×
                </span>
              </button>
            ))}
          </div>
        ) : null}

        <div ref={anchorRef} className="tpr-exclude-picker-anchor">
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            className="tpr-exclude-add-btn"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls="tpr-exclude-tag-popover"
          >
            <svg
              className="h-3 w-3 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            <span>排除标签</span>
          </button>

          {open ? (
            <div
              id="tpr-exclude-tag-popover"
              className="tpr-exclude-tag-popover"
              role="dialog"
              aria-label="选择本次临时排除的标签"
            >
              <div className="tpr-exclude-popover-head">
                <div className="tpr-exclude-search-wrap">
                  <svg
                    className="pointer-events-none absolute left-2.5 h-[13px] w-[13px] text-[var(--tpr-muted)]"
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
                  <label htmlFor="tpr-exclude-search-input" className="sr-only">
                    搜索要排除的角色或剧情标签
                  </label>
                  <input
                    id="tpr-exclude-search-input"
                    ref={searchInputRef}
                    type="text"
                    autoComplete="off"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索角色、剧情标签或别名…"
                    className="tpr-exclude-search-input"
                  />
                  {query.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        searchInputRef.current?.focus();
                      }}
                      aria-label="清空排除标签搜索"
                      className="absolute right-1.5 inline-flex h-6 w-6 items-center justify-center rounded border-0 bg-transparent text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]"
                    >
                      <svg
                        className="h-3 w-3"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  ) : null}
                </div>

                <div className="tpr-exclude-tab-row">
                  <div className="tpr-exclude-tab-group" role="tablist" aria-label="按标签分类筛选">
                    {(
                      [
                        { value: 'all', label: '全部' },
                        { value: 'character', label: '角色' },
                        { value: 'plot', label: '剧情' },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        role="tab"
                        aria-selected={tab === item.value}
                        onClick={() => setTab(item.value)}
                        className={`tpr-exclude-tab-btn ${tab === item.value ? 'is-active' : ''}`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                    已选 {excludedTags.length} 项
                  </span>
                </div>
              </div>

              <div
                className="tpr-exclude-options-list"
                role="listbox"
                aria-multiselectable="true"
                aria-label="可排除标签列表"
              >
                {options.length === 0 ? (
                  <p className="m-0 px-3 py-6 text-center text-[12.5px] text-[var(--tpr-muted)]">
                    未找到匹配的标签
                  </p>
                ) : (
                  options.map(({ tag, blocked, selected, included, count }) => {
                    const isChar = tag.category === 'character';
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={blocked}
                        onClick={() => onToggleExclude(tag.name)}
                        className={`tpr-exclude-option-item ${selected ? 'is-selected' : ''}`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="tpr-exclude-check-box" aria-hidden="true">
                            {selected ? (
                              <svg
                                className="h-3 w-3"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.8"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                            ) : null}
                          </span>
                          <span
                            className={`tpr-tag-chip ${
                              isChar ? 'tpr-tag-chip--character' : 'tpr-tag-chip--plot'
                            }`}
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
                              <span className="tpr-tag-hash">#</span>
                            )}
                            <span>{tag.name}</span>
                          </span>
                        </span>

                        <span className="flex shrink-0 items-center gap-2 text-[11.5px]">
                          {blocked ? (
                            <span className="tpr-blocked-tag-label">已全局屏蔽</span>
                          ) : included ? (
                            <span className="rounded border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--tpr-accent-text)]">
                              当前已包含
                            </span>
                          ) : null}
                          <span className="tpr-font-mono-num text-[var(--tpr-muted)]">
                            {count} 篇
                          </span>
                        </span>
                      </button>
                    );
                  })
                )}
              </div>

              <div className="tpr-exclude-popover-foot">
                <span className="text-[11.5px] text-[var(--tpr-muted)]">仅对本次检索生效</span>
                <div className="flex items-center gap-2">
                  {hasExcludes ? (
                    <button
                      type="button"
                      onClick={onClearExcludes}
                      className="tpr-exclude-clear-text-btn"
                    >
                      清空
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => closePopover(true)}
                    className="tpr-btn-ghost min-h-[26px] px-2.5 text-[12px]"
                  >
                    完成
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {hasExcludes ? (
        <button
          type="button"
          onClick={onClearExcludes}
          className="tpr-exclude-clear-text-btn shrink-0"
        >
          清空本次排除
        </button>
      ) : null}
    </section>
  );
}
