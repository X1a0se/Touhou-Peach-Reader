import type { ProgressUpdate } from '@tpr/core';
import { useEffect, useRef, useState } from 'react';

const TITLES: Record<ProgressUpdate['kind'], string> = {
  import: '导入数据库',
  merge: '合并数据库',
  export: '导出数据库',
  download: '下载数据库',
};

const STAGE_STEPS: Record<ProgressUpdate['kind'], readonly string[]> = {
  import: [
    '解压本地 .tpr 归档包',
    '校验图片资源与正文完整性',
    '自动合并同类别同名标签',
    '写入本地数据库并刷新索引',
  ],
  merge: [
    '解压待合并 .tpr 包至临时沙箱',
    '按 ID 比对 7 类集合变更',
    '生成冲突裁决与疑似重复报告',
    '原子事务写入并提交本地书库',
  ],
  export: [
    '读取当前书库文章与系列快照',
    '收集关联插图与封面资源',
    '打包 .tpr 归档并生成校验清单',
    '写入目标导出路径',
  ],
  download: [
    '解析 GitHub Release 最新版本',
    '流式下载 .tpr 书库归档包',
    '校验文件完整性与哈希值',
    '自动触发本地建库导入',
  ],
};

function formatEta(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `剩余约 ${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `剩余约 ${min} 分 ${rem} 秒` : `剩余约 ${min} 分钟`;
}

export interface ProgressOverlayProps {
  progress: ProgressUpdate | null;
  onOpenChange?: (open: boolean) => void;
}

/**
 * 全局后台任务进度右侧滑出抽屉（Goal 31 · DESIGN.md v1.5）。
 *
 * 实色纸感、非阻断式设计：可边核对内容边观察进度，支持收起为右侧边缘停靠标签并随时展开。
 */
export function ProgressOverlay({ progress, onOpenChange }: ProgressOverlayProps) {
  const [drawerOpen, setDrawerOpen] = useState(true);
  const prevKindRef = useRef<ProgressUpdate['kind'] | null>(null);
  const collapseBtnRef = useRef<HTMLButtonElement | null>(null);
  const tabBtnRef = useRef<HTMLButtonElement | null>(null);

  const activeKind = progress?.kind ?? null;

  // 新任务启动或任务类型切换时自动展开抽屉
  useEffect(() => {
    if (activeKind !== null && activeKind !== prevKindRef.current) {
      setDrawerOpen(true);
    }
    prevKindRef.current = activeKind;
  }, [activeKind]);

  // 同步抽屉展开态给父级（让右上角回执 Toast 自动左移避让）
  const isActuallyOpen = progress !== null && drawerOpen;
  useEffect(() => {
    onOpenChange?.(isActuallyOpen);
  }, [isActuallyOpen, onOpenChange]);

  // Esc 收起抽屉（若当前有模态弹窗打开则不抢占 Esc）
  useEffect(() => {
    if (!isActuallyOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      setDrawerOpen(false);
      window.requestAnimationFrame(() => tabBtnRef.current?.focus());
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActuallyOpen]);

  if (!progress) return null;

  const percent = Math.max(0, Math.min(100, Math.round(progress.fraction * 100)));
  const isDone = percent >= 100;
  const title = TITLES[progress.kind];
  const steps = STAGE_STEPS[progress.kind];
  const activeStepIndex = isDone
    ? steps.length
    : Math.min(steps.length - 1, Math.floor((percent / 100) * steps.length));
  const etaText = formatEta(progress.etaMs) ?? (isDone ? '全部阶段已执行完成' : null);

  const handleCollapse = () => {
    setDrawerOpen(false);
    window.requestAnimationFrame(() => tabBtnRef.current?.focus());
  };

  const handleExpand = () => {
    setDrawerOpen(true);
    window.requestAnimationFrame(() => collapseBtnRef.current?.focus());
  };

  return (
    <>
      {/* 抽屉收起时的右侧边缘停靠标签 */}
      {!drawerOpen ? (
        <button
          ref={tabBtnRef}
          type="button"
          onClick={handleExpand}
          className="tpr-progress-drawer-tab"
          aria-controls="tpr-progress-drawer"
          aria-expanded={false}
          title="展开后台任务进度抽屉"
        >
          <svg
            className="h-[15px] w-[15px] shrink-0 text-[var(--tpr-muted)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="15 18 9 12 15 6" />
          </svg>
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              isDone ? 'bg-[var(--tpr-success)]' : 'bg-[var(--tpr-accent)]'
            }`}
          />
          <span className="whitespace-nowrap">{title}</span>
          <span
            className={`tpr-font-mono-num whitespace-nowrap rounded px-1.5 py-0.5 text-[12px] ${
              isDone
                ? 'bg-[var(--tpr-success-soft)] text-[var(--tpr-success)]'
                : 'bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
            }`}
          >
            {percent}%
          </span>
        </button>
      ) : null}

      {/* 右侧滑出进度抽屉（实色宣纸、不阻断左侧主界面操作） */}
      <aside
        id="tpr-progress-drawer"
        aria-label="全局后台任务进度抽屉"
        aria-live="polite"
        aria-hidden={!drawerOpen}
        data-testid="progress-overlay"
        className={`tpr-progress-drawer ${drawerOpen ? '' : 'is-closed'}`}
      >
        {/* Drawer Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  isDone ? 'bg-[var(--tpr-success)]' : 'bg-[var(--tpr-accent)]'
                }`}
              />
              <span className="tpr-font-mono-num text-[11px] font-semibold tracking-wider text-[var(--tpr-muted)] uppercase">
                TASK PROGRESS
              </span>
            </div>
            <h2 className="tpr-font-display tpr-truncate mt-0.5 mb-0 text-[17px] leading-snug font-bold text-[var(--tpr-fg)]">
              {title}
            </h2>
          </div>
          <button
            ref={collapseBtnRef}
            type="button"
            onClick={handleCollapse}
            className="tpr-btn-ghost min-h-[32px] shrink-0 px-2.5 text-[12px]"
            aria-label="收起任务进度抽屉"
            aria-expanded={drawerOpen}
            title="收起抽屉 (Esc)"
          >
            <span>收起</span>
            <svg
              className="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>

        {/* Drawer Scrollable Body */}
        <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-5">
          {/* Active Progress Summary Block */}
          <div className="flex flex-col gap-3 rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-4">
            <div className="flex items-baseline justify-between gap-2">
              <span
                className={`tpr-coll-badge ${
                  isDone
                    ? 'tpr-coll-badge--success'
                    : 'bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                }`}
              >
                {isDone ? '已完成' : '进行中'}
              </span>
              <span className="tpr-font-mono-num text-[24px] leading-none font-bold text-[var(--tpr-fg)]">
                {percent}%
              </span>
            </div>

            <div
              className="tpr-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <div
                className={`tpr-progress-fill ${isDone ? 'is-done' : ''}`}
                style={{ width: `${percent}%` }}
              />
            </div>

            <div className="flex flex-col gap-1 text-[12.5px]">
              <span className="font-medium text-[var(--tpr-fg)]">{progress.label}</span>
              {progress.detail ? (
                <span className="tpr-font-mono-num break-all text-[12px] text-[var(--tpr-muted)]">
                  {progress.detail}
                </span>
              ) : null}
              {etaText ? (
                <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                  {etaText}
                </span>
              ) : null}
            </div>
          </div>

          {/* Ordered Stage Timeline */}
          <div className="flex flex-col gap-2">
            <div className="text-[12px] font-semibold text-[var(--tpr-muted)]">执行阶段</div>
            <ol className="tpr-drawer-stage-list">
              {steps.map((stepLabel, idx) => {
                const stepDone = idx < activeStepIndex || isDone;
                const stepActive = !stepDone && idx === activeStepIndex;
                return (
                  <li
                    key={stepLabel}
                    className={`tpr-drawer-stage-item ${
                      stepDone ? 'is-done' : stepActive ? 'is-active' : ''
                    }`}
                  >
                    <span className="tpr-drawer-stage-dot">
                      {stepDone ? (
                        <svg
                          className="h-2.5 w-2.5"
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
                      ) : stepActive ? (
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--tpr-accent)]" />
                      ) : (
                        <span className="tpr-font-mono-num text-[10px]">{idx + 1}</span>
                      )}
                    </span>
                    <span className="leading-snug">{stepLabel}</span>
                  </li>
                );
              })}
            </ol>
          </div>

          {/* Non-Blocking Safety Note */}
          <div className="mt-auto flex items-start gap-2.5 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] p-3.5 text-[12px] text-[var(--tpr-fg-2)]">
            <svg
              className="mt-0.5 h-[15px] w-[15px] shrink-0 text-[var(--tpr-success)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <polyline points="9 12 11 14 15 10" />
            </svg>
            <span>抽屉不阻断左侧主界面操作，可边核对冲突边观察进度；任务异常中断将自动回滚。</span>
          </div>
        </div>
      </aside>
    </>
  );
}
