import type { TagRef } from '@tpr/core';
import { cn } from '@tpr/ui';
import { useState } from 'react';
import { Link } from 'react-router';
import { tagSearchState } from '../../search/tagIntent.js';

export interface DualTagListProps {
  tags: readonly TagRef[];
  maxVisible?: number;
  compact?: boolean;
  className?: string;
}

/**
 * 双类标签胶囊 + 多标签折叠（DESIGN.md §4.4）：
 * - 角色标签（character）：淡靛青纸底 + 11px 线框人物微标，排在前面
 * - 剧情/其他标签（plot）：素纸底 + 弱化 #，紧随其后
 * - 超出 maxVisible 时折叠为 +N 按钮，点击就地展开/收起
 */
export function DualTagList({
  tags,
  maxVisible = 5,
  compact = false,
  className = '',
}: DualTagListProps) {
  const [expanded, setExpanded] = useState(false);

  if (tags.length === 0) return null;

  const chars = tags.filter((tag) => tag.category === 'character');
  const plots = tags.filter((tag) => tag.category !== 'character');
  const all = [...chars, ...plots];

  let visible: TagRef[];
  if (expanded || all.length <= maxVisible) {
    visible = all;
  } else {
    const charQuota = maxVisible <= 3 ? 1 : 2;
    const pickedChars = chars.slice(0, charQuota);
    const remainingSlots = maxVisible - pickedChars.length;
    const pickedPlots = plots.slice(0, remainingSlots);
    visible = [...pickedChars, ...pickedPlots];
    if (visible.length < maxVisible) {
      const extraChars = chars.slice(
        pickedChars.length,
        pickedChars.length + (maxVisible - visible.length),
      );
      visible = [...pickedChars, ...extraChars, ...pickedPlots];
    }
  }

  const hiddenCount = all.length - visible.length;

  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {visible.map((tag) => {
        const isChar = tag.category === 'character';
        return (
          <Link
            key={tag.id}
            to={`/search?q=${encodeURIComponent(tag.name)}`}
            state={tagSearchState(tag)}
            onClick={(event) => event.stopPropagation()}
            className={cn(
              'tpr-tag-chip',
              isChar ? 'tpr-tag-chip--character' : 'tpr-tag-chip--plot',
              compact && 'tpr-tag-chip--sm',
            )}
            title={
              isChar ? `在全文搜索中查看角色：${tag.name}` : `在全文搜索中查看标签：#${tag.name}`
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
              <span className="tpr-tag-hash" aria-hidden="true">
                #
              </span>
            )}
            <span>{tag.name}</span>
          </Link>
        );
      })}
      {hiddenCount > 0 ? (
        <button
          type="button"
          className={cn('tpr-tag-chip tpr-tag-chip--toggle', compact && 'tpr-tag-chip--sm')}
          aria-expanded="false"
          title={`展开全部 ${all.length} 个标签`}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded(true);
          }}
        >
          +{hiddenCount}
        </button>
      ) : expanded && all.length > maxVisible ? (
        <button
          type="button"
          className={cn('tpr-tag-chip tpr-tag-chip--toggle', compact && 'tpr-tag-chip--sm')}
          aria-expanded="true"
          onClick={(event) => {
            event.stopPropagation();
            setExpanded(false);
          }}
        >
          收起
        </button>
      ) : null}
    </div>
  );
}
