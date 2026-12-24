import { formatHistoryEntryLabel, type QuickTagCategory, type SearchHistoryEntry } from '@tpr/core';
import { useRef } from 'react';

export interface QuickTagDisplay {
  name: string;
  count: number;
}

export interface DiscoveryViewProps {
  history: readonly SearchHistoryEntry[];
  undoState: { remainingSec: number; count: number } | null;
  charTags: readonly QuickTagDisplay[];
  charCustomized: boolean;
  plotTags: readonly QuickTagDisplay[];
  plotCustomized: boolean;
  onSelectHistory(entry: SearchHistoryEntry): void;
  onRemoveHistory(id: string): void;
  onClearHistory(): void;
  onUndoClearHistory(): void;
  onDismissUndo(): void;
  onUndoPauseChange(paused: boolean): void;
  onSelectQuickTag(category: QuickTagCategory, tagName: string): void;
  onOpenCustomize(category: QuickTagCategory, trigger: HTMLButtonElement | null): void;
}

export function DiscoveryView({
  history,
  undoState,
  charTags,
  charCustomized,
  plotTags,
  plotCustomized,
  onSelectHistory,
  onRemoveHistory,
  onClearHistory,
  onUndoClearHistory,
  onDismissUndo,
  onUndoPauseChange,
  onSelectQuickTag,
  onOpenCustomize,
}: DiscoveryViewProps) {
  const historyListRef = useRef<HTMLDivElement | null>(null);
  const charCustomizeRef = useRef<HTMLButtonElement | null>(null);
  const plotCustomizeRef = useRef<HTMLButtonElement | null>(null);

  const handleDeleteHistory = (id: string, idx: number) => {
    onRemoveHistory(id);
    requestAnimationFrame(() => {
      const container = historyListRef.current;
      if (!container) return;
      const buttons = container.querySelectorAll<HTMLButtonElement>('.tpr-recent-pill-main');
      const target = buttons[Math.min(idx, buttons.length - 1)];
      target?.focus();
    });
  };

  return (
    <section aria-label="初始搜索发现" className="flex flex-col gap-7 pt-2">
      {/* 最近搜索：记录为空时整块隐藏（零占位高度） */}
      {history.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
              最近搜索
            </h2>
            <button
              type="button"
              onClick={onClearHistory}
              className="rounded border-0 bg-transparent px-1.5 py-0.5 text-[12.5px] text-[var(--tpr-muted)] transition-colors hover:text-[var(--tpr-accent-text)]"
            >
              清空历史
            </button>
          </div>

          <div ref={historyListRef} className="flex flex-wrap gap-2">
            {history.map((entry, idx) => {
              const { term, meta } = formatHistoryEntryLabel(entry);
              return (
                <div key={entry.id} className="tpr-recent-pill">
                  <button
                    type="button"
                    onClick={() => onSelectHistory(entry)}
                    className="tpr-recent-pill-main"
                    title={meta ? `${term} ${meta}` : term}
                  >
                    <svg
                      className="h-3 w-3 shrink-0 text-[var(--tpr-muted)]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <polyline points="12 7 12 12 15 14" />
                    </svg>
                    <span className="tpr-recent-pill-term">{term}</span>
                    {meta ? <span className="tpr-recent-pill-meta">{meta}</span> : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteHistory(entry.id, idx)}
                    className="tpr-recent-pill-del"
                    aria-label={`删除最近搜索：${term}`}
                    title="删除此条记录"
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
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 8 秒倒计时实色「撤销清空」横幅 */}
      {undoState ? (
        <div
          className="tpr-recent-undo-bar"
          role="status"
          aria-live="polite"
          onMouseEnter={() => onUndoPauseChange(true)}
          onMouseLeave={() => onUndoPauseChange(false)}
          onFocus={() => onUndoPauseChange(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              onUndoPauseChange(false);
            }
          }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="text-[13.5px] font-medium text-[var(--tpr-fg)]">
              已清空 {undoState.count} 条最近搜索记录
            </span>
            <span className="tpr-font-mono-num whitespace-nowrap text-[12px] text-[var(--tpr-muted)]">
              {undoState.remainingSec}s 后关闭
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={onUndoClearHistory} className="tpr-recent-undo-btn">
              <svg
                className="h-[13px] w-[13px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="9 14 4 9 9 4" />
                <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
              </svg>
              <span>撤销清空</span>
            </button>
            <button
              type="button"
              onClick={onDismissUndo}
              className="tpr-recent-undo-dismiss"
              aria-label="关闭撤销提示"
              title="关闭提示"
            >
              <svg
                className="h-[13px] w-[13px]"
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
        </div>
      ) : null}

      {/* 开放双列：常用角色标签 & 常用剧情标签（细纸线分割，无卡片套框） */}
      <div className="grid grid-cols-1 gap-7 border-t border-[var(--tpr-border-soft)] pt-6 md:grid-cols-2 md:gap-0">
        <div className="flex flex-col gap-3 md:pr-8">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-2">
              <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                常用角色标签
              </h2>
              {charCustomized ? <span className="tpr-customized-badge">· 已自定义</span> : null}
            </div>
            <button
              ref={charCustomizeRef}
              type="button"
              onClick={() => onOpenCustomize('character', charCustomizeRef.current)}
              className="tpr-card-customize-btn"
              aria-haspopup="dialog"
            >
              <span>自定义</span>
            </button>
          </div>

          {charTags.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {charTags.map((tag) => (
                <button
                  key={tag.name}
                  type="button"
                  onClick={() => onSelectQuickTag('character', tag.name)}
                  className="tpr-tag-chip tpr-tag-chip--character"
                >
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
                  <span>#{tag.name}</span>
                  <span className="tpr-font-mono-num text-[11px] opacity-70">{tag.count}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="m-0 text-[12.5px] text-[var(--tpr-muted)]">
              暂无可展示的常用角色标签，可点击右上角「自定义」配置。
            </p>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-[var(--tpr-border-soft)] pt-6 md:border-t-0 md:border-l md:border-[var(--tpr-border-soft)] md:pt-0 md:pl-8">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-2">
              <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                常用剧情标签
              </h2>
              {plotCustomized ? <span className="tpr-customized-badge">· 已自定义</span> : null}
            </div>
            <button
              ref={plotCustomizeRef}
              type="button"
              onClick={() => onOpenCustomize('plot', plotCustomizeRef.current)}
              className="tpr-card-customize-btn"
              aria-haspopup="dialog"
            >
              <span>自定义</span>
            </button>
          </div>

          {plotTags.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {plotTags.map((tag) => (
                <button
                  key={tag.name}
                  type="button"
                  onClick={() => onSelectQuickTag('plot', tag.name)}
                  className="tpr-tag-chip tpr-tag-chip--plot"
                >
                  <span className="tpr-tag-hash">#</span>
                  <span>{tag.name}</span>
                  <span className="tpr-font-mono-num text-[11px] opacity-70">{tag.count}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="m-0 text-[12.5px] text-[var(--tpr-muted)]">
              暂无可展示的常用剧情标签，可点击右上角「自定义」配置。
            </p>
          )}
        </div>
      </div>

      {/* 底部极简版权风提示行 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--tpr-border-soft)] pt-4 text-[12px] text-[var(--tpr-muted)]">
        <span>
          输入 <strong className="font-medium text-[var(--tpr-fg-2)]">#红白</strong>、
          <strong className="font-medium text-[var(--tpr-fg-2)]">#姆Q</strong>{' '}
          等别名可自动联想规范角色标签
        </span>
        <span className="tpr-font-mono-num">按 / 聚焦搜索</span>
      </div>
    </section>
  );
}
