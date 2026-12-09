import { normalizeTagName } from '@tpr/core';
import type { Tag } from '@tpr/schema';
import { useMemo, useState } from 'react';
import {
  filterSearchTags,
  TAG_CATEGORY_LABEL,
  TAG_CATEGORY_ORDER,
  TAG_FILTER_LIMIT,
  tagDisplayName,
} from './tags.js';

export interface SearchTagFilterProps {
  tags: readonly Tag[];
  selected: readonly string[];
  onToggle(name: string): void;
  onClear(): void;
}

/**
 * 多标签筛选（Goal 25 / DESIGN.md §4.4）：选中的标签按 AND 组合；标签名用归一化值，
 * 展示时优先取库里的原始写法。默认收起，展开后可搜索名称/别名/分类。
 */
export function SearchTagFilter({ tags, selected, onToggle, onClear }: SearchTagFilterProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const result = useMemo(() => filterSearchTags(tags, filter), [tags, filter]);
  const groups = useMemo(
    () =>
      TAG_CATEGORY_ORDER.map((category) => ({
        category,
        items: result.items.filter((tag) => tag.category === category),
      })).filter((group) => group.items.length > 0),
    [result.items],
  );

  const categoryByNorm = useMemo(() => {
    const map = new Map<string, Tag['category']>();
    for (const tag of tags) {
      map.set(normalizeTagName(tag.name), tag.category);
    }
    return map;
  }, [tags]);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="tpr-active-filters-bar">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={open}
            aria-controls="search-tag-picker"
            onClick={() => setOpen((value) => !value)}
            className={`tpr-filter-toggle min-h-[30px] px-2.5 text-[12.5px] ${open || selected.length > 0 ? 'is-active' : ''}`}
          >
            <svg
              className="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z" />
              <path d="M7 7h.01" />
            </svg>
            <span>标签筛选{selected.length > 0 ? `（${selected.length}）` : ''}</span>
            <svg
              className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`}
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

          {selected.length > 0 ? (
            <span className="tpr-and-logic-tag" title="所有已选标签均按 AND 交集同时生效">
              <svg
                className="h-3 w-3 text-[var(--tpr-accent-text)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="9" cy="12" r="5" />
                <circle cx="15" cy="12" r="5" />
              </svg>
              <span>同时包含（交集）</span>
            </span>
          ) : (
            <span className="text-[12px] text-[var(--tpr-muted)]">
              可多选角色与剧情标签，结果需同时满足
            </span>
          )}

          {selected.map((name) => {
            const label = tagDisplayName(name, tags);
            const isChar = categoryByNorm.get(name) === 'character';
            return (
              <span
                key={name}
                className={`tpr-filter-pill ${isChar ? 'tpr-filter-pill--character' : 'tpr-filter-pill--plot'}`}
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
                  <span className="opacity-65">#</span>
                )}
                <span>{label}</span>
                <button
                  type="button"
                  aria-label={`移除标签 ${label}`}
                  onClick={() => onToggle(name)}
                  className="tpr-filter-pill-remove"
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>

        {selected.length > 0 ? (
          <button
            type="button"
            onClick={onClear}
            className="tpr-btn-ghost min-h-[28px] shrink-0 px-2.5 text-[12px]"
          >
            清空全部筛选
          </button>
        ) : null}
      </div>

      {open ? (
        <div id="search-tag-picker" className="tpr-paper-card flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="搜索标签名、别名或分类…"
              aria-label="搜索可筛选的标签"
              className="h-[34px] min-w-0 flex-1 rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] px-3 text-[13px] text-[var(--tpr-fg)] outline-none placeholder:text-[var(--tpr-muted)] focus:border-[var(--tpr-accent)]"
            />
            <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
              已选 {selected.length} 个 · 同时满足
            </span>
          </div>

          <div className="max-h-64 overflow-y-auto">
            {groups.length === 0 ? (
              <p className="px-2 py-6 text-center text-[13px] text-[var(--tpr-muted)]">
                没有匹配的标签。
              </p>
            ) : (
              groups.map((group) => (
                <div key={group.category} className="flex flex-col gap-1 py-1.5">
                  <span className="px-2 py-1 text-[11px] font-semibold tracking-wider text-[var(--tpr-muted)] uppercase">
                    {TAG_CATEGORY_LABEL[group.category]}
                  </span>
                  <div className="flex flex-wrap gap-1.5 px-1">
                    {group.items.map((tag) => {
                      const checked = selected.includes(normalizeTagName(tag.name));
                      const isChar = tag.category === 'character';
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          aria-pressed={checked}
                          onClick={() => onToggle(tag.name)}
                          className={`tpr-tag-chip ${
                            isChar ? 'tpr-tag-chip--character' : 'tpr-tag-chip--plot'
                          } ${checked ? 'border-[var(--tpr-accent)] bg-[var(--tpr-accent-soft)] font-semibold text-[var(--tpr-accent-text)]' : ''}`}
                          title={
                            (tag.aliases ?? []).length > 0
                              ? `别名：${(tag.aliases ?? []).join('、')}`
                              : undefined
                          }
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
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>

          {result.total > result.items.length ? (
            <p className="m-0 text-[12px] text-[var(--tpr-muted)]">
              仅显示前 {TAG_FILTER_LIMIT} 个（共 {result.total} 个），继续输入可缩小范围。
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
