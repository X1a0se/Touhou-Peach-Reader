import { useState } from 'react';
import { filterByQuery, joinSearchParts } from '../editor/filter.js';
import { ListSearchInput } from './ListSearchInput.js';

export interface TargetOption {
  id: string;
  label: string;
}

export type TargetType = 'article' | 'series';

export interface FilterTargetOptionsResult {
  matches: TargetOption[];
  truncated: boolean;
}

/**
 * 按标题或 id 过滤目标；空查询返回全部（最多 limit 条）。
 *
 * haystack 里同时放 label 与 id，便于「按标题」和「按 id」两种找法共用一套匹配。
 */
export function filterTargetOptions(
  options: readonly TargetOption[],
  query: string,
  limit = 60,
): FilterTargetOptionsResult {
  const matched = filterByQuery(options, query, (option) =>
    joinSearchParts([option.label, option.id]),
  );
  return { matches: matched.slice(0, limit), truncated: matched.length > limit };
}

export interface FeaturedTargetPickerProps {
  targetType: TargetType;
  targetId: string;
  options: TargetOption[];
  onTypeChange: (type: TargetType) => void;
  onPick: (id: string) => void;
  onClear: () => void;
}

/** 编辑器「推荐语」页签里的目标选择器：文章/系列切换 + 搜索 + 候选列表。 */
export function FeaturedTargetPicker({
  targetType,
  targetId,
  options,
  onTypeChange,
  onPick,
  onClear,
}: FeaturedTargetPickerProps) {
  const [query, setQuery] = useState('');
  const { matches, truncated } = filterTargetOptions(options, query);
  const selected = options.find((option) => option.id === targetId);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        {(['article', 'series'] as const).map((type) => (
          <button
            key={type}
            type="button"
            aria-pressed={targetType === type}
            onClick={() => onTypeChange(type)}
            className={
              targetType === type
                ? 'tpr-pressable rounded-lg border border-accent bg-accent-soft px-3 py-1.5 text-sm text-foreground'
                : 'tpr-pressable rounded-lg border border-border bg-surface/60 px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-surface-strong'
            }
          >
            {type === 'article' ? '文章' : '系列'}
          </button>
        ))}
      </div>

      <ListSearchInput
        value={query}
        onChange={setQuery}
        placeholder="搜索目标标题或 id"
        ariaLabel="搜索推荐语目标"
        onKeyDown={(event) => {
          const first = matches[0];
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && first) {
            event.preventDefault();
            onPick(first.id);
          }
        }}
      />

      {targetId ? (
        <div className="flex items-center gap-2 rounded-lg border border-accent/40 bg-accent-soft/60 px-3 py-1.5 text-sm">
          <span className="min-w-0 flex-1 truncate">已选：{selected?.label ?? targetId}</span>
          <button
            type="button"
            className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
            onClick={onClear}
          >
            清空
          </button>
        </div>
      ) : null}

      <div className="flex max-h-40 flex-col gap-1 overflow-auto rounded-lg border border-border bg-surface/40 p-2">
        {matches.length === 0 ? (
          <p className="px-1 py-2 text-xs text-muted-foreground">没有匹配的目标。</p>
        ) : (
          matches.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => onPick(option.id)}
              className={
                option.id === targetId
                  ? 'flex items-center justify-between gap-2 rounded-lg border border-accent bg-accent-soft px-2.5 py-1.5 text-left text-sm'
                  : 'flex items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-surface-strong'
              }
            >
              <span className="min-w-0 truncate">{option.label}</span>
              <span className="shrink-0 font-mono text-[0.65rem] text-muted-foreground">
                {option.id}
              </span>
            </button>
          ))
        )}
        {truncated ? (
          <p className="px-1 pt-1 text-xs text-muted-foreground">
            只显示前 60 条，继续输入缩小范围。
          </p>
        ) : null}
      </div>
    </div>
  );
}
