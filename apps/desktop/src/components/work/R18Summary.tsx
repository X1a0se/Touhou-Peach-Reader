import { useState } from 'react';

export interface R18SummaryProps {
  summary: string;
  r18: boolean;
  clampClass?: 'tpr-clamp-2' | 'tpr-clamp-3';
  textClass?: string;
}

/**
 * 简介摘要（DESIGN.md §4.5）：
 * - 普通作品直接展示 2–3 行简介
 * - R18 作品默认折叠为温和实色提示栏，点击原地展开/收起
 */
export function R18Summary({
  summary,
  r18,
  clampClass = 'tpr-clamp-2',
  textClass = 'text-[13.5px]',
}: R18SummaryProps) {
  const [revealed, setRevealed] = useState(false);

  if (!summary) return null;

  if (!r18) {
    return <p className={`m-0 text-[var(--tpr-fg-2)] ${clampClass} ${textClass}`}>{summary}</p>;
  }

  if (!revealed) {
    return (
      <div>
        <button
          type="button"
          className="tpr-r18-summary-gate"
          aria-expanded="false"
          onClick={(event) => {
            event.stopPropagation();
            setRevealed(true);
          }}
        >
          <svg
            className="h-[13px] w-[13px] shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          <span>含 R18 分级内容 · 点击展开简介</span>
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <p className={`m-0 text-[var(--tpr-fg-2)] ${clampClass} ${textClass}`}>{summary}</p>
      <button
        type="button"
        className="self-start border-0 bg-transparent p-0 text-[12px] text-[var(--tpr-r18-fg)] hover:underline"
        aria-expanded="true"
        onClick={(event) => {
          event.stopPropagation();
          setRevealed(false);
        }}
      >
        收起分级简介
      </button>
    </div>
  );
}
