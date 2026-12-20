import { describeEta, type ProgressUpdate } from '@tpr/core';
import { useEffect, useState } from 'react';

const TITLES: Record<ProgressUpdate['kind'], string> = {
  import: '导入数据库',
  merge: '合并数据库',
  export: '导出数据库',
  download: '下载数据库',
};

/**
 * 全局右下角进度浮层（Goal 31 & DESIGN.md v1.5）。
 *
 * 导入 / 导出既可能从按钮触发，也可能是拖入 .tpr 触发，入口分散；
 * 统一挂在 Layout 里只渲染一份，用户在任何页面都能看到同一份进度与剩余时间。
 * 采用纯实色纸面卡片（零毛玻璃），支持折叠/展开详情。
 */
export function ProgressOverlay({ progress }: { progress: ProgressUpdate | null }) {
  const [collapsed, setCollapsed] = useState(false);

  // 新任务开始时自动展开
  const active = progress !== null;
  useEffect(() => {
    if (!active) setCollapsed(false);
  }, [active]);

  if (!progress) return null;

  const percent = Math.min(100, Math.max(0, Math.round(progress.fraction * 100)));
  const done = percent >= 100;
  const stageText = progress.detail ? `${progress.label} · ${progress.detail}` : progress.label;
  const etaText = done ? '已完成' : describeEta(progress.etaMs);

  return (
    <aside
      aria-live="polite"
      aria-label={`${TITLES[progress.kind]}任务进度`}
      data-testid="progress-overlay"
      className="tpr-progress-overlay"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full"
            style={{
              backgroundColor: done ? 'var(--tpr-success)' : 'var(--tpr-accent)',
            }}
          />
          <span className="tpr-truncate text-[13.5px] font-semibold text-[var(--tpr-fg)]">
            {TITLES[progress.kind]}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className="tpr-font-mono-num text-[13px] font-semibold"
            style={{
              color: done ? 'var(--tpr-success)' : 'var(--tpr-accent-text)',
            }}
          >
            {percent}%
          </span>
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            className="tpr-btn-icon-only h-7 w-7"
            aria-label="折叠或展开进度详情"
            aria-expanded={!collapsed}
            title={collapsed ? '展开进度详情' : '折叠进度详情'}
          >
            <svg
              className="h-[15px] w-[15px] transition-transform"
              style={{ transform: collapsed ? 'rotate(180deg)' : undefined }}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        </div>
      </div>

      {collapsed ? null : (
        <div className="flex flex-col gap-2.5 px-4 py-3.5">
          <div className="flex items-center justify-between gap-2 text-[12.5px]">
            <span className="tpr-truncate text-[var(--tpr-fg-2)]" title={stageText}>
              {stageText}
            </span>
            <span className="tpr-font-mono-num shrink-0 whitespace-nowrap text-[11.5px] text-[var(--tpr-muted)]">
              {etaText}
            </span>
          </div>
          <div
            className="tpr-progress-track"
            role="progressbar"
            aria-label={TITLES[progress.kind]}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div
              className={`tpr-progress-fill ${done ? 'is-done' : ''}`}
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      )}
    </aside>
  );
}
