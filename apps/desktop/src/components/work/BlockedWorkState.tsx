import type { TagRef, WorkBlockStatus } from '@tpr/core';
import { Link } from 'react-router';

function EyeOffIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" y1="2" x2="22" y2="22" />
    </svg>
  );
}

function EyeIcon({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function ShieldAlertIcon({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </svg>
  );
}

export function getBlockedReasonCopy(status: WorkBlockStatus): string {
  const tags = [...status.matchedBlockedTags, ...(status.matchedTempExcludedTags ?? [])];
  if (status.reasonKind === 'r18-only') {
    return '已因 R18 分级屏蔽';
  }
  if (status.reasonKind === 'tags-only') {
    return '已因屏蔽标签隐藏（非 R18）';
  }
  if (status.reasonKind === 'r18-and-tags') {
    const head = tags
      .slice(0, 2)
      .map((tag) => `#${tag.name}`)
      .join('、');
    const suffix = tags.length > 2 ? ' 等' : '';
    return head
      ? `已因 R18 分级及屏蔽标签屏蔽（命中：${head}${suffix}）`
      : '已因 R18 分级及屏蔽标签屏蔽';
  }
  return '';
}

function BlockedTagPills({ tags, maxShow = 3 }: { tags: readonly TagRef[]; maxShow?: number }) {
  if (tags.length === 0) return null;
  const shown = tags.slice(0, maxShow);
  const overflow = tags.length - shown.length;
  return (
    <>
      {shown.map((tag) => (
        <span key={tag.id} className="tpr-blocked-tag-pill">
          #{tag.name}
        </span>
      ))}
      {overflow > 0 ? (
        <span className="tpr-blocked-tag-more" title={`共命中 ${tags.length} 个屏蔽标签`}>
          +{overflow}
        </span>
      ) : null}
    </>
  );
}

/**
 * 作品已屏蔽卡片（Open Design 实色素笺占位，严禁毛玻璃/模糊滤镜）。
 */
export function BlockedWorkCard({
  title,
  blockStatus,
  onExpandTemp,
  compact = false,
  className = '',
}: {
  title: string;
  blockStatus: WorkBlockStatus;
  onExpandTemp(): void;
  compact?: boolean;
  className?: string;
}) {
  const isR18 = blockStatus.byR18;
  const reasonCopy = getBlockedReasonCopy(blockStatus);
  const allMatchedTags = [
    ...blockStatus.matchedBlockedTags,
    ...(blockStatus.matchedTempExcludedTags ?? []),
  ];
  const coverLabel = isR18 ? 'R18 屏蔽' : '标签隐藏';

  return (
    <article
      className={`tpr-paper-card tpr-paper-card--blocked ${className}`}
      aria-label={`${title}，${reasonCopy}`}
    >
      <div className={`flex gap-4 ${compact ? 'p-4' : 'p-5'} min-w-0 flex-1`}>
        <div
          className={`tpr-blocked-cover-placeholder ${isR18 ? 'is-r18' : ''} ${
            compact ? 'is-compact' : ''
          }`}
          aria-hidden="true"
        >
          <EyeOffIcon className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
          <span className="tpr-blocked-cover-label">{coverLabel}</span>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-start justify-between gap-2">
            <h3 className="tpr-blocked-title tpr-truncate" title={title}>
              {title}
            </h3>
            {isR18 ? (
              <span className="tpr-blocked-r18-badge shrink-0">
                <ShieldAlertIcon className="h-3 w-3" />
                <span>R18</span>
              </span>
            ) : null}
          </div>

          <div className="mt-1.5 flex items-start gap-1.5 text-[13px] leading-snug text-[var(--tpr-fg-2)]">
            <span className="mt-0.5 shrink-0 text-[var(--tpr-stale-fg)]">
              {isR18 ? (
                <ShieldAlertIcon className="h-3.5 w-3.5" />
              ) : (
                <EyeOffIcon className="h-3.5 w-3.5" />
              )}
            </span>
            <span>{reasonCopy}</span>
          </div>

          {allMatchedTags.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[11.5px] text-[var(--tpr-muted)]">命中屏蔽标签：</span>
              <BlockedTagPills tags={allMatchedTags} maxShow={compact ? 2 : 3} />
            </div>
          ) : (
            <p className="mt-2 mb-0 text-[12px] text-[var(--tpr-muted)]">
              封面、简介与其余标签已按当前分级规则隐藏。
            </p>
          )}

          <div className="mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-dashed border-[var(--tpr-border)] pt-3">
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onExpandTemp();
              }}
              className="tpr-btn-ghost min-h-[30px] border border-[var(--tpr-stale-border)] bg-[var(--tpr-surface)] px-2.5 text-[12.5px]"
            >
              <EyeIcon className="h-3.5 w-3.5" />
              <span>临时查看本次内容</span>
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

/**
 * 紧凑列表单行屏蔽折叠条。
 */
export function BlockedWorkCompactRow({
  title,
  blockStatus,
  onExpandTemp,
}: {
  title: string;
  blockStatus: WorkBlockStatus;
  onExpandTemp(): void;
}) {
  const isR18 = blockStatus.byR18;
  const allMatchedTags = [
    ...blockStatus.matchedBlockedTags,
    ...(blockStatus.matchedTempExcludedTags ?? []),
  ];

  return (
    <div className="tpr-compact-row--blocked">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="shrink-0 text-[var(--tpr-stale-fg)]">
          {isR18 ? <ShieldAlertIcon className="h-4 w-4" /> : <EyeOffIcon className="h-4 w-4" />}
        </span>
        <span className="tpr-font-display tpr-truncate text-[14px] font-medium text-[var(--tpr-stale-fg)]">
          {title}
        </span>
      </div>

      <div className="flex flex-1 flex-wrap items-center gap-1.5">
        {blockStatus.reasonKind === 'r18-only' ? (
          <>
            <span className="tpr-blocked-r18-badge">
              <ShieldAlertIcon className="h-3 w-3" />
              <span>R18 屏蔽</span>
            </span>
            <span className="text-[12px] text-[var(--tpr-muted)]">已因 R18 分级屏蔽</span>
          </>
        ) : blockStatus.reasonKind === 'tags-only' ? (
          <>
            <span className="text-[12px] text-[var(--tpr-fg-2)]">非 R18 · 屏蔽标签：</span>
            <BlockedTagPills tags={allMatchedTags} maxShow={3} />
          </>
        ) : (
          <>
            <span className="tpr-blocked-r18-badge">
              <ShieldAlertIcon className="h-3 w-3" />
              <span>R18 屏蔽</span>
            </span>
            <span className="text-[12px] text-[var(--tpr-fg-2)]">+</span>
            <BlockedTagPills tags={allMatchedTags} maxShow={2} />
          </>
        )}
      </div>

      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onExpandTemp();
        }}
        className="tpr-btn-ghost min-h-[28px] shrink-0 border border-[var(--tpr-stale-border)] bg-[var(--tpr-surface)] px-2.5 text-[12px]"
      >
        <EyeIcon className="h-3.5 w-3.5" />
        <span>临时展开</span>
      </button>
    </div>
  );
}

/**
 * 临时展开后的顶部收起提示条。
 */
export function TempExpandedBanner({
  blockStatus,
  onCollapse,
  collapseLabel = '收起',
}: {
  blockStatus: WorkBlockStatus;
  onCollapse(): void;
  collapseLabel?: string;
}) {
  return (
    <div className="tpr-temp-expand-bar">
      <span className="flex min-w-0 items-center gap-1.5">
        <EyeIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="tpr-truncate">
          当前为临时展开态{blockStatus.byR18 ? ' · 含 R18 内容' : ''}
        </span>
      </span>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onCollapse();
        }}
        className="tpr-temp-expand-bar-btn"
      >
        <span>{collapseLabel}</span>
      </button>
    </div>
  );
}

/**
 * 「彻底隐藏」模式下可见结果为 0 且存在被屏蔽条目时的弱提示空态。
 */
export function BlockedHiddenEmptyState({
  blockedCount,
  blockedByR18Count,
  onTempShowPlaceholder,
}: {
  blockedCount: number;
  blockedByR18Count: number;
  onTempShowPlaceholder(): void;
}) {
  return (
    <div className="tpr-paper-card mx-auto flex max-w-[580px] flex-col items-center p-8 text-center">
      <div className="tpr-empty-blocked-icon-box" aria-hidden="true">
        <EyeOffIcon className="h-5 w-5" />
      </div>
      <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
        当前条件下暂无可显示的作品
      </h2>
      <p className="mt-1.5 mb-0 text-[13.5px] text-[var(--tpr-muted)]">
        匹配条目已按你的全局屏蔽偏好从列表中移除。
      </p>
      <div className="mt-3.5 max-w-[460px] rounded-lg border border-dashed border-[var(--tpr-stale-border)] bg-[var(--tpr-stale-bg)] px-3.5 py-2.5 text-[13px] leading-relaxed text-[var(--tpr-fg-2)]">
        另有 <strong className="text-[var(--tpr-fg)]">{blockedCount}</strong>{' '}
        篇匹配作品因当前屏蔽规则已彻底隐藏
        {blockedByR18Count > 0 ? (
          <>
            （含 <strong className="text-[var(--tpr-fg)]">{blockedByR18Count}</strong> 篇 R18）
          </>
        ) : (
          '（不含 R18）'
        )}
        。
      </div>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={onTempShowPlaceholder}
          className="tpr-btn-secondary-accent min-h-[36px] px-4 text-[13px]"
        >
          <EyeIcon className="h-3.5 w-3.5" />
          <span>临时改为显示屏蔽状态</span>
        </button>
        <Link to="/settings" className="tpr-btn-ghost min-h-[36px] px-4 text-[13px] no-underline">
          管理屏蔽设置
        </Link>
      </div>
    </div>
  );
}

/**
 * 文章详情页直达拦截卡（无论 placeholder / hide 模式，直达被屏蔽文章均先拦截确认）。
 */
export function BlockedInterceptionView({
  title,
  creators,
  statusLabel,
  blockStatus,
  onConfirm,
  onBack,
}: {
  title: string;
  creators: string;
  statusLabel: string;
  blockStatus: WorkBlockStatus;
  onConfirm(): void;
  onBack(): void;
}) {
  const isR18 = blockStatus.byR18;
  const reasonCopy = getBlockedReasonCopy(blockStatus);
  const allMatchedTags = [
    ...blockStatus.matchedBlockedTags,
    ...(blockStatus.matchedTempExcludedTags ?? []),
  ];

  return (
    <div className="mx-auto my-8 w-full max-w-[660px] px-4">
      <div className="tpr-paper-card overflow-hidden">
        <div className="flex items-start gap-3.5 border-b border-dashed border-[var(--tpr-stale-border)] bg-[var(--tpr-stale-bg)] px-6 py-5">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
              isR18
                ? 'border-[var(--tpr-r18-border)] bg-[var(--tpr-r18-bg)] text-[var(--tpr-r18-fg)]'
                : 'border-dashed border-[var(--tpr-stale-border)] bg-[var(--tpr-surface)] text-[var(--tpr-stale-fg)]'
            }`}
            aria-hidden="true"
          >
            {isR18 ? <ShieldAlertIcon className="h-5 w-5" /> : <EyeOffIcon className="h-5 w-5" />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
                该作品当前处于已屏蔽状态
              </h1>
              {isR18 ? (
                <span className="tpr-blocked-r18-badge">
                  <ShieldAlertIcon className="h-3 w-3" />
                  <span>R18</span>
                </span>
              ) : null}
            </div>
            <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-fg-2)]">
              你正在通过直链、书签或阅读足迹访问受限作品，正文与封面已按当前偏好拦截。
            </p>
          </div>
        </div>

        <div className="px-6 py-5">
          <div className="mb-4">
            <div className="text-[12px] text-[var(--tpr-muted)]">作品信息</div>
            <div className="tpr-font-display mt-0.5 text-[16px] font-semibold text-[var(--tpr-stale-fg)]">
              {title}
            </div>
            <div className="mt-0.5 text-[12.5px] text-[var(--tpr-muted)]">
              {[creators, statusLabel].filter(Boolean).join(' · ')}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] p-4">
            <div className="mb-1.5 text-[12px] font-semibold text-[var(--tpr-fg)]">屏蔽原因</div>
            <div className="flex items-center gap-1.5 text-[13.5px] text-[var(--tpr-fg-2)]">
              {isR18 ? (
                <ShieldAlertIcon className="h-3.5 w-3.5 shrink-0 text-[var(--tpr-r18-fg)]" />
              ) : (
                <EyeOffIcon className="h-3.5 w-3.5 shrink-0 text-[var(--tpr-stale-fg)]" />
              )}
              <span>{reasonCopy}</span>
            </div>
            {allMatchedTags.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] text-[var(--tpr-muted)]">命中屏蔽标签：</span>
                <BlockedTagPills tags={allMatchedTags} maxShow={5} />
              </div>
            ) : (
              <div className="mt-2 text-[12px] text-[var(--tpr-muted)]">
                未命中自定义屏蔽标签，仅因 R18 分级策略拦截。
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-6 py-4">
          <button
            type="button"
            onClick={onConfirm}
            className="tpr-btn-ghost min-h-[36px] border border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-4 text-[13px]"
          >
            我已知晓，继续阅读
          </button>
          <button
            type="button"
            onClick={onBack}
            className="tpr-btn-primary min-h-[36px] px-4 text-[13px]"
          >
            返回上一页
          </button>
        </div>
      </div>
    </div>
  );
}
