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
      <div className="tpr-seg-group self-start">
        {(['article', 'series'] as const).map((type) => (
          <button
            key={type}
            type="button"
            aria-pressed={targetType === type}
            onClick={() => onTypeChange(type)}
            className={`tpr-seg-btn ${targetType === type ? 'is-active' : ''}`}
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
        <div className="flex items-center gap-2 rounded-lg border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] px-3 py-1.5 text-[13px] text-[var(--tpr-accent-text)]">
          <span className="min-w-0 flex-1 truncate font-medium">
            已选：{selected?.label ?? targetId}
          </span>
          <button
            type="button"
            className="shrink-0 border-0 bg-transparent p-0 text-xs text-[var(--tpr-accent-text)] underline-offset-2 hover:underline"
            onClick={onClear}
          >
            清空
          </button>
        </div>
      ) : null}

      <div className="flex max-h-40 flex-col gap-1 overflow-auto rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-2">
        {matches.length === 0 ? (
          <p className="m-0 px-1 py-2 text-xs text-[var(--tpr-muted)]">没有匹配的目标。</p>
        ) : (
          matches.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => onPick(option.id)}
              className={`tpr-entity-row py-1.5 ${option.id === targetId ? 'is-active' : ''}`}
            >
              <span className="min-w-0 truncate">{option.label}</span>
              <span className="tpr-font-mono-num shrink-0 text-[11px] text-[var(--tpr-muted)]">
                {option.id}
              </span>
            </button>
          ))
        )}
        {truncated ? (
          <p className="m-0 px-1 pt-1 text-xs text-[var(--tpr-muted)]">
            只显示前 60 条，继续输入缩小范围。
          </p>
        ) : null}
      </div>
    </div>
  );
}
