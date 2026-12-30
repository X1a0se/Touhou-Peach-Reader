import {
  DB_LAYOUT,
  formatLocalEditTime,
  parseGitHubInput,
  resolveAutoUpdateAction,
  type UpdateCheck,
} from '@tpr/core';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';
import { useAppUpdate } from './AppUpdateModal.js';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const AUTO_CHECK_DELAY_MS = 1500;
const SESSION_TOAST_DURATION_MS = 6000;

/** 本次应用会话是否已完成启动自动检查（避免切页导致组件重挂载后重复弹窗）。 */
let sessionAutoChecked = false;

export type DatabaseUpdateModalStatus =
  | 'available'
  | 'updating'
  | 'error'
  | 'success'
  | 'check-error';

export interface DatabaseUpdateProgress {
  readonly text: string;
  readonly percent: number | null;
  readonly phaseLabel: string | null;
}

export interface DatabaseUpdateModalViewProps {
  readonly status: DatabaseUpdateModalStatus;
  readonly update: UpdateCheck | null;
  readonly currentVersion: string | null;
  readonly sourceLabel: string;
  readonly progress: DatabaseUpdateProgress | null;
  readonly errorMessage: string | null;
  readonly isRechecking: boolean;
  readonly busy: boolean;
  readonly hasUnexportedLocalEdits?: boolean;
  readonly lastEditedAt?: string | null;
  readonly autoImportPaused?: boolean;
  readonly databaseIdMismatch?: boolean;
  readonly migrateUserData?: boolean;
  readonly onToggleMigrateUserData?: (checked: boolean) => void;
  readonly canCancelDownload?: boolean;
  readonly onCancelDownload?: () => void;
  readonly onDownloadAndMerge?: () => void;
  readonly onPrimary: () => void;
  readonly onDismiss: () => void;
}

export interface DatabaseUpdateController {
  readonly canReopen: boolean;
  readonly reopenLabel: string;
  readonly reopenModal: () => void;
  readonly openCheckResult: (result: UpdateCheck, source: string) => void;
  readonly openCheckError: (source: string, errorMessage: string) => void;
}

const DatabaseUpdateContext = createContext<DatabaseUpdateController | null>(null);

export function useDatabaseUpdate(): DatabaseUpdateController | null {
  return useContext(DatabaseUpdateContext);
}

function downloadSource(update: UpdateCheck): string {
  // 优先用检查结果里的资产直链，避免下载前再请求一次 API（也避开 API 限额）。
  if (update.assetUrl !== null) return update.assetUrl;
  // 没有资产直链时退回 release/tag 地址；中文标签需要转义，url.ts 会解码。
  return `https://github.com/${update.owner}/${update.repo}/releases/tag/${encodeURIComponent(update.tag)}`;
}

export function formatPublishedDate(publishedAt: string | null): string | null {
  if (!publishedAt) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(publishedAt.trim());
  return match?.[1] ?? publishedAt;
}

export function formatSourceLabel(source: string): string {
  const trimmed = source.trim();
  if (trimmed.length === 0) return '未配置更新源';
  try {
    const ref = parseGitHubInput(trimmed);
    return `GitHub · ${ref.owner}/${ref.repo}`;
  } catch {
    return trimmed;
  }
}

/**
 * 居中实色纸感数据库更新弹窗（严格对齐 database-update-modal.html 五态设计）。
 *
 * 状态：
 * - A `available`: 发现新版本，展示版本对比与包元信息
 * - B `updating`: 下载 / 导入中，展示进度条并锁定关闭操作
 * - C `error`: 更新下载或导入失败，支持重试更新
 * - D `success`: 更新完成，展示成功反馈与「开始阅读」
 * - E `check-error`: 检查更新失败，展示本地版本与远程源状态，支持重新检查
 */
export function DatabaseUpdateModalView({
  status,
  update,
  currentVersion,
  sourceLabel,
  progress,
  errorMessage,
  isRechecking,
  busy,
  hasUnexportedLocalEdits = false,
  lastEditedAt = null,
  autoImportPaused = false,
  databaseIdMismatch = false,
  migrateUserData = true,
  onToggleMigrateUserData,
  canCancelDownload = false,
  onCancelDownload,
  onDownloadAndMerge,
  onPrimary,
  onDismiss,
}: DatabaseUpdateModalViewProps) {
  const titleId = useId();
  const safetyNoteId = useId();
  const primaryBtnRef = useRef<HTMLButtonElement>(null);

  const isUpdating = status === 'updating';
  const isError = status === 'error';
  const isSuccess = status === 'success';
  const isCheckError = status === 'check-error';
  const isBusy = isUpdating || (isCheckError && isRechecking);
  const showSafetyNote = !isSuccess && !isCheckError;

  const displayCurrent = update ? update.current : currentVersion;
  const isUninstalled = displayCurrent === null;
  const publishedDate = update ? formatPublishedDate(update.publishedAt) : null;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !isBusy) {
        event.preventDefault();
        onDismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isBusy, onDismiss]);

  useEffect(() => {
    if (!isBusy) {
      primaryBtnRef.current?.focus();
    }
  }, [isBusy]);

  const titleText = isSuccess ? '数据库已更新' : isCheckError ? '检查更新失败' : '数据库有更新';

  const closeTitle = isUpdating
    ? '更新进行中，暂不可关闭'
    : isBusy
      ? '正在重新检查，请稍候'
      : '关闭';

  const requiresAppUpdate = Boolean(update?.requiresAppUpdate);

  const primaryLabel = isUpdating
    ? '更新中…'
    : isCheckError
      ? isRechecking
        ? '检查中…'
        : '重新检查'
      : requiresAppUpdate && !isSuccess
        ? '先更新程序'
        : isError
          ? '重试更新'
          : isSuccess
            ? '开始阅读'
            : isUninstalled
              ? '一键下载书库'
              : '立即更新';

  const iconBoxClass = isSuccess
    ? 'tpr-update-modal-icon-box is-success'
    : isCheckError
      ? 'tpr-update-modal-icon-box is-danger'
      : 'tpr-update-modal-icon-box';

  const primaryDisabled = isBusy || (!isSuccess && !isCheckError && busy);

  return (
    <div className="tpr-update-modal-layer">
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭更新弹窗"
        disabled={isBusy}
        onClick={onDismiss}
        className="tpr-update-modal-scrim cursor-default border-0 p-0"
      />

      <section
        className="tpr-update-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={showSafetyNote ? safetyNoteId : undefined}
      >
        {/* 1. 顶部标题区：状态图标 + 宋体标题 + 关闭按钮（更新/重试中禁用） */}
        <header className="tpr-update-modal-head">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className={iconBoxClass} aria-hidden="true">
              {isSuccess ? (
                <svg
                  className="h-[17px] w-[17px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="9" />
                  <polyline points="8.5 12.5 11 15 16 9.5" />
                </svg>
              ) : isCheckError ? (
                <svg
                  className="h-[17px] w-[17px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M22.61 16.95A5 5 0 0 0 18 10h-1.26a8 8 0 0 0-7.05-6M5 5a8 8 0 0 0 4 15h9a5 5 0 0 0 1.7-.3" />
                  <line x1="2" y1="2" x2="22" y2="22" />
                </svg>
              ) : (
                <svg
                  className="h-[17px] w-[17px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <polyline points="21 3 21 9 15 9" />
                </svg>
              )}
            </div>
            <h2
              id={titleId}
              className="tpr-font-display tpr-truncate m-0 text-[18px] leading-snug font-bold text-[var(--tpr-fg)]"
            >
              {titleText}
            </h2>
          </div>

          <button
            type="button"
            className="tpr-update-modal-close"
            disabled={isBusy}
            aria-label="关闭更新弹窗"
            title={closeTitle}
            onClick={onDismiss}
          >
            <svg
              className="h-4 w-4 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </header>

        {/* 2. 正文内容区 */}
        <div className="tpr-update-modal-body">
          {/* 状态 A/B/C/D：版本对比与包信息卡 */}
          {!isCheckError && update !== null ? (
            <div className="tpr-update-version-card">
              <div className="tpr-update-version-compare">
                <span
                  className={
                    isUninstalled ? 'tpr-update-version-old is-empty' : 'tpr-update-version-old'
                  }
                >
                  {displayCurrent ?? '未导入'}
                </span>
                <svg
                  className="h-4 w-4 shrink-0 text-[var(--tpr-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="13 6 19 12 13 18" />
                </svg>
                <span
                  className={
                    isSuccess ? 'tpr-update-version-new is-success' : 'tpr-update-version-new'
                  }
                >
                  {update.latest}
                </span>
              </div>

              <div className="tpr-update-version-divider" aria-hidden="true" />

              <div className="tpr-update-asset-row">
                <div className="flex min-w-0 items-center gap-2">
                  <svg
                    className="h-[14px] w-[14px] shrink-0 text-[var(--tpr-muted)]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.65"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="8" y1="13" x2="16" y2="13" />
                    <line x1="8" y1="17" x2="13" y2="17" />
                  </svg>
                  <span
                    className="tpr-font-mono-num tpr-truncate text-[12.5px] text-[var(--tpr-fg-2)]"
                    title={update.assetName ?? undefined}
                  >
                    {update.assetName ?? '未找到数据库包'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 pl-[22px] text-[11.5px] text-[var(--tpr-muted)]">
                  <span className="tpr-font-mono-num tpr-truncate">
                    GitHub · {update.owner}/{update.repo}
                  </span>
                  {publishedDate !== null ? (
                    <span className="tpr-font-mono-num shrink-0 whitespace-nowrap">
                      {publishedDate}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {/* 状态 E：检查失败时的本地版本与远程源状态卡 */}
          {isCheckError ? (
            <div className="tpr-update-version-card">
              <div className="tpr-update-check-source-row">
                <span className="whitespace-nowrap text-[12.5px] text-[var(--tpr-muted)]">
                  当前本地版本
                </span>
                <span
                  className={
                    isUninstalled ? 'tpr-update-version-old is-empty' : 'tpr-update-version-old'
                  }
                >
                  {displayCurrent ?? '未导入'}
                </span>
              </div>

              <div className="tpr-update-version-divider" aria-hidden="true" />

              <div className="tpr-update-check-source-row">
                <div className="flex min-w-0 items-center gap-2">
                  <svg
                    className="h-[14px] w-[14px] shrink-0 text-[var(--tpr-muted)]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.65"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <line x1="3" y1="12" x2="21" y2="12" />
                    <path d="M12 3a14 14 0 0 1 3.5 9 14 14 0 0 1-3.5 9 14 14 0 0 1-3.5-9A14 14 0 0 1 12 3z" />
                  </svg>
                  <span
                    className="tpr-font-mono-num tpr-truncate text-[12px] text-[var(--tpr-fg-2)]"
                    title={sourceLabel}
                  >
                    {sourceLabel}
                  </span>
                </div>
                <span className="tpr-update-check-status-pill">
                  {isRechecking ? '正在重试…' : '无法连接'}
                </span>
              </div>
            </div>
          ) : null}

          {/* 状态 B：下载 / 导入中进度区 */}
          {isUpdating && progress !== null ? (
            <div className="tpr-update-progress-box" role="status" aria-live="polite">
              <div className="flex items-center justify-between gap-3">
                <span className="tpr-font-mono-num text-[13px] font-medium text-[var(--tpr-fg)]">
                  {progress.text}
                </span>
                {progress.phaseLabel !== null ? (
                  <span className="tpr-font-mono-num whitespace-nowrap text-[12px] text-[var(--tpr-muted)]">
                    {progress.phaseLabel}
                  </span>
                ) : null}
              </div>
              <div
                className="tpr-update-progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                {...(progress.percent !== null ? { 'aria-valuenow': progress.percent } : {})}
              >
                <div
                  className={
                    progress.percent === null
                      ? 'tpr-update-progress-fill is-indeterminate'
                      : 'tpr-update-progress-fill'
                  }
                  style={progress.percent !== null ? { width: `${progress.percent}%` } : undefined}
                />
              </div>
            </div>
          ) : null}

          {/* 状态 C / E：克制错误提示框 */}
          {isError || isCheckError ? (
            <div className="tpr-update-error-box" role="alert">
              <svg
                className="mt-[2px] h-4 w-4 shrink-0 text-[var(--tpr-danger)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="m-0 break-words font-semibold">
                  {errorMessage ??
                    (isCheckError
                      ? '无法连接 GitHub 获取最新版本信息'
                      : '网络请求超时，未能下载最新数据包')}
                </p>
                {isCheckError ? (
                  <p className="m-0 text-[12px] font-normal">
                    {isUninstalled
                      ? '请检查网络连接或代理设置后重试，也可前往「导入数据库」手动导入本地 .tpr 文件'
                      : '请检查网络连接或代理设置后重试，本地已导入书库可继续离线阅读'}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* 状态 D：更新完成成功反馈框 */}
          {isSuccess && update !== null ? (
            <div className="tpr-update-success-box" role="status" aria-live="polite">
              <svg
                className="mt-[2px] h-4 w-4 shrink-0 text-[var(--tpr-success)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <polyline points="8.5 12.5 11 15 16 9.5" />
              </svg>
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="m-0 font-semibold">
                  已成功导入 <span className="tpr-font-mono-num">{update.latest}</span> 数据包
                </p>
                <p className="m-0 text-[12px] opacity-90">
                  本地收藏夹与阅读足迹完好保留，书库索引已同步完成
                </p>
              </div>
            </div>
          ) : null}

          {/* 程序版本过低拦截（minAppVersion） */}
          {requiresAppUpdate && !isSuccess && !isCheckError ? (
            <div className="tpr-guard-warn-box text-[12.5px] leading-relaxed" role="alert">
              <div className="font-semibold">
                当前程序版本过低（需要程序 v{update?.minAppVersion} 及以上）
              </div>
              <div className="mt-0.5">新版数据库包含新结构，请先更新程序本体后再导入此数据库。</div>
            </div>
          ) : null}

          {/* databaseId 变化保护提醒 */}
          {databaseIdMismatch && !isSuccess && !isCheckError ? (
            <div className="tpr-guard-warn-box text-[12.5px] leading-relaxed" role="alert">
              <div className="font-semibold">检测到远端数据库 ID 与本地不同</div>
              <div className="mt-0.5">
                直接切换会导致原有收藏夹与阅读足迹留在旧库 ID 下；建议勾选自动迁移。
              </div>
              {onToggleMigrateUserData ? (
                <label className="mt-2 flex cursor-pointer select-none items-center gap-2 font-medium text-[var(--tpr-fg)]">
                  <input
                    type="checkbox"
                    className="tpr-checkbox"
                    checked={migrateUserData}
                    disabled={isBusy}
                    onChange={(event) => onToggleMigrateUserData(event.target.checked)}
                  />
                  <span>同时将本地收藏夹、阅读足迹与屏蔽标签迁移到新库</span>
                </label>
              ) : null}
            </div>
          ) : null}

          {/* 本地未导出编辑提醒（状态 A / C 显示） */}
          {hasUnexportedLocalEdits && (status === 'available' || status === 'error') ? (
            <div className="tpr-guard-warn-box text-[12.5px] leading-relaxed" role="alert">
              <div className="font-semibold">
                {autoImportPaused
                  ? '已暂停自动导入更新：检测到本地有未导出的编辑改动'
                  : '检测到本地有未导出的编辑改动'}
              </div>
              <div className="mt-0.5">
                上次编辑时间：
                <span className="tpr-font-mono-num font-semibold">
                  {formatLocalEditTime(lastEditedAt)}
                </span>
                。继续更新前将弹出确认，可选择先导出全库备份或改去合并数据库。
              </div>
            </div>
          ) : null}

          {/* 3. 安心小提示（状态 A/B/C 显示） */}
          {showSafetyNote ? (
            <div
              id={safetyNoteId}
              className="flex items-start gap-2 px-0.5 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]"
            >
              <svg
                className="mt-[3px] h-[14px] w-[14px] shrink-0 text-[var(--tpr-success)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <polyline points="9 12 11 14 15 10" />
              </svg>
              <p className="m-0">本地收藏夹与阅读足迹独立保存，更新数据库不会丢失</p>
            </div>
          ) : null}
        </div>

        {/* 4. 底部操作栏 */}
        <footer className="tpr-update-modal-foot">
          {isUpdating && canCancelDownload && onCancelDownload ? (
            <button type="button" className="tpr-update-btn-ghost" onClick={onCancelDownload}>
              取消下载
            </button>
          ) : !isSuccess ? (
            <button
              type="button"
              className="tpr-update-btn-ghost"
              disabled={isBusy}
              onClick={onDismiss}
            >
              {isCheckError ? '关闭' : '稍后'}
            </button>
          ) : null}
          {!isUpdating &&
          !isSuccess &&
          !isCheckError &&
          !requiresAppUpdate &&
          hasUnexportedLocalEdits &&
          onDownloadAndMerge ? (
            <button
              type="button"
              className="tpr-update-btn-ghost"
              disabled={primaryDisabled}
              onClick={onDownloadAndMerge}
            >
              下载并进入合并
            </button>
          ) : null}
          <button
            ref={primaryBtnRef}
            type="button"
            className="tpr-update-btn-primary"
            disabled={primaryDisabled}
            onClick={onPrimary}
          >
            {isBusy ? (
              <svg
                className="tpr-spin h-[14px] w-[14px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-6.22-8.56" />
              </svg>
            ) : null}
            <span>{primaryLabel}</span>
          </button>
        </footer>
      </section>
    </div>
  );
}

interface SessionToastState {
  readonly message: string;
  readonly showReopen: boolean;
}

/**
 * 数据库更新弹窗全局控制器与 Provider。
 *
 * - 启动 1.5s 后按设置自动检查一次（严格去重，检查失败静默不打断阅读）。
 * - 发现更新时弹出 DatabaseUpdateModalView；点击「稍后」后提供顶部栏重新唤起入口与轻提示。
 * - 同时向设置页暴露手动打开更新/检查失败弹窗的能力。
 */
export function DatabaseUpdateProvider({ children }: { readonly children: ReactNode }) {
  const services = useServices();
  const library = useLibraryContext();
  const appUpdate = useAppUpdate();
  const navigate = useNavigate();
  const { settings, ready } = useSettingsContext();

  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<DatabaseUpdateModalStatus>('available');
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const [activeSource, setActiveSource] = useState<string>('');
  const [progress, setProgress] = useState<DatabaseUpdateProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRechecking, setIsRechecking] = useState(false);
  const [autoImportPaused, setAutoImportPaused] = useState(false);
  const [migrateUserData, setMigrateUserData] = useState(true);
  const [canCancelDownload, setCanCancelDownload] = useState(false);
  const [toast, setToast] = useState<SessionToastState | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const downloadIdRef = useRef<string | null>(null);

  const defaultSource = settings.defaultSource.trim();
  const current = library.snapshot;
  const currentVersion = current?.manifest.version ?? null;
  const currentDatabaseId = current?.manifest.databaseId ?? null;
  const effectiveSource = activeSource || defaultSource;
  const databaseIdMismatch = Boolean(
    currentDatabaseId && update?.databaseId && update.databaseId !== currentDatabaseId,
  );

  const clearToast = useCallback((): void => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  const showToast = useCallback(
    (message: string, showReopen: boolean): void => {
      clearToast();
      setToast({ message, showReopen });
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setToast(null);
      }, SESSION_TOAST_DURATION_MS);
    },
    [clearToast],
  );

  useEffect(() => clearToast, [clearToast]);

  const cancelActiveDownload = useCallback((): void => {
    const id = downloadIdRef.current;
    if (!id) return;
    void services.github.cancelDownload(id).catch(() => undefined);
  }, [services]);

  const downloadCandidateToTemp = useCallback(
    async (candidate: UpdateCheck) => {
      const downloadId = `db-${Date.now()}`;
      downloadIdRef.current = downloadId;
      setCanCancelDownload(true);
      const destPath = services.platform.paths.join(
        services.platform.paths.dataDir,
        DB_LAYOUT.importsDir,
        `online-${Date.now()}.tpr`,
      );
      try {
        return await services.github.downloadToFile(downloadSource(candidate), destPath, {
          downloadId,
          expectedSha256: candidate.sha256 ?? null,
          mirrorUrl: settings.mirrorUrl,
          onProgress: (received, total) => {
            const mb = (received / 1024 / 1024).toFixed(1);
            if (total && total > 0) {
              const pct = Math.min(100, Math.round((received / total) * 100));
              setProgress({
                text: `正在下载 ${mb} / ${(total / 1024 / 1024).toFixed(1)} MB…`,
                percent: pct,
                phaseLabel: `${pct}%`,
              });
            } else {
              setProgress({
                text: `正在下载 ${mb} MB…`,
                percent: null,
                phaseLabel: null,
              });
            }
          },
        });
      } finally {
        downloadIdRef.current = null;
        setCanCancelDownload(false);
      }
    },
    [services, settings.mirrorUrl],
  );

  const applyUpdate = useCallback(
    async (candidate: UpdateCheck): Promise<void> => {
      if (status === 'updating') return;
      clearToast();
      setOpen(true);
      setUpdate(candidate);
      setStatus('updating');
      setErrorMessage(null);
      setProgress({ text: '正在下载…', percent: null, phaseLabel: null });
      try {
        const downloaded = await downloadCandidateToTemp(candidate);
        setProgress({ text: '正在导入…', percent: null, phaseLabel: '写入索引' });
        const shouldMigrate =
          migrateUserData &&
          currentDatabaseId !== null &&
          candidate.databaseId !== null &&
          candidate.databaseId !== undefined &&
          candidate.databaseId !== currentDatabaseId;
        const outcome = await library.importDownloadedFile(downloaded.path, {
          sha256: downloaded.sha256,
          migrateUserDataFrom: shouldMigrate ? currentDatabaseId : null,
        });
        if (!outcome.ok) {
          setErrorMessage(outcome.error);
          setStatus('error');
          return;
        }
        setStatus('success');
      } catch (cause) {
        const message = describe(cause);
        if (message.includes('已取消')) {
          setStatus('available');
          setErrorMessage(null);
          return;
        }
        setErrorMessage(message);
        setStatus('error');
      } finally {
        setProgress(null);
      }
    },
    [clearToast, currentDatabaseId, downloadCandidateToTemp, library, migrateUserData, status],
  );

  const downloadAndMerge = useCallback(
    async (candidate: UpdateCheck): Promise<void> => {
      if (status === 'updating') return;
      clearToast();
      setOpen(true);
      setUpdate(candidate);
      setStatus('updating');
      setErrorMessage(null);
      setProgress({ text: '正在下载待合并数据包…', percent: null, phaseLabel: null });
      try {
        const downloaded = await downloadCandidateToTemp(candidate);
        setOpen(false);
        setStatus('available');
        setProgress(null);
        void navigate('/merge', {
          state: { incomingZipPath: downloaded.path, cleanupIncomingZip: true },
        });
      } catch (cause) {
        const message = describe(cause);
        if (message.includes('已取消')) {
          setStatus('available');
          setErrorMessage(null);
          return;
        }
        setErrorMessage(message);
        setStatus('error');
      } finally {
        setProgress(null);
      }
    },
    [clearToast, downloadCandidateToTemp, navigate, status],
  );

  const recheckSource = useCallback(async (): Promise<void> => {
    const target = effectiveSource.trim();
    if (target.length === 0 || isRechecking) return;
    setIsRechecking(true);
    try {
      const result = await services.github.checkUpdate(target, currentVersion, {
        localUpdatedAt: current?.manifest.updatedAt ?? null,
        localSha256: library.localEditState.lastImportedSha256 ?? null,
        currentAppVersion: services.app.getVersion(),
        mirrorUrl: settings.mirrorUrl,
      });
      if (result.upToDate || result.assetName === null) {
        setOpen(false);
        setUpdate(null);
        setErrorMessage(null);
        showToast(
          result.upToDate ? '当前数据库已是最新版本' : '远端发布页暂未找到可导入的数据库包',
          false,
        );
        return;
      }
      setUpdate(result);
      setErrorMessage(null);
      setStatus('available');
      setOpen(true);
    } catch (cause) {
      setErrorMessage(describe(cause));
      setStatus('check-error');
      setOpen(true);
    } finally {
      setIsRechecking(false);
    }
  }, [
    current?.manifest.updatedAt,
    currentVersion,
    effectiveSource,
    isRechecking,
    library.localEditState.lastImportedSha256,
    services,
    settings.mirrorUrl,
    showToast,
  ]);

  // 启动后延迟 1.5s 自动检查一次数据库更新（支持空库首次引导一键下载）
  useEffect(() => {
    if (sessionAutoChecked) return;
    if (!ready || !settings.autoCheckDatabaseUpdate) return;
    if (defaultSource.length === 0) return;
    if ((library.status !== 'ready' && library.status !== 'empty') || library.busy) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || sessionAutoChecked) return;
      sessionAutoChecked = true;
      void (async () => {
        try {
          const result = await services.github.checkUpdate(
            defaultSource,
            current?.manifest.version ?? null,
            {
              localUpdatedAt: current?.manifest.updatedAt ?? null,
              localSha256: library.localEditState.lastImportedSha256 ?? null,
              currentAppVersion: services.app.getVersion(),
              mirrorUrl: settings.mirrorUrl,
            },
          );
          if (cancelled) return;
          const hasUpdate = !result.upToDate && result.assetName !== null;
          // 空库首次启动、程序版本过低、或 databaseId 变化时一律只弹窗不静默自动覆盖
          const allowAutoImport =
            settings.autoImportDatabaseUpdate &&
            current !== null &&
            !result.requiresAppUpdate &&
            (!result.databaseId || result.databaseId === current.manifest.databaseId);
          const action = resolveAutoUpdateAction({
            hasUpdate,
            autoImportEnabled: allowAutoImport,
            hasUnexportedLocalEdits: services.library.hasUnexportedLocalEdits(),
          });
          if (action === 'none') return;
          setActiveSource(defaultSource);
          setUpdate(result);
          setErrorMessage(null);
          setStatus('available');
          setOpen(true);
          if (action === 'auto-import') {
            setAutoImportPaused(false);
            await applyUpdate(result);
          } else if (action === 'prompt-dirty-guard') {
            setAutoImportPaused(true);
            library.guardOverwrite({
              sourceLabel: `在线自动更新数据库（${result.latest}）`,
              onProceed: () => applyUpdate(result),
              onGoMerge: () => {
                void downloadAndMerge(result);
              },
            });
          } else {
            setAutoImportPaused(false);
          }
        } catch (cause) {
          // 自动检查失败不打断启动；设置页仍可手动检查。
          console.warn('[database-update] 自动检查失败', cause);
        }
      })();
    }, AUTO_CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    ready,
    settings.autoCheckDatabaseUpdate,
    settings.autoImportDatabaseUpdate,
    settings.mirrorUrl,
    defaultSource,
    current,
    library,
    services,
    applyUpdate,
    downloadAndMerge,
  ]);

  const dismiss = useCallback((): void => {
    if (status === 'updating' || isRechecking) return;
    const prevStatus = status;
    const latestVersion = update?.latest;
    setOpen(false);
    setProgress(null);
    if (prevStatus === 'success') {
      setUpdate(null);
      if (latestVersion) {
        showToast(`数据库已更新至 ${latestVersion}，本地收藏与阅读足迹完好保留`, false);
      }
    } else if (prevStatus === 'check-error') {
      showToast('已关闭检查失败提示，可随时重新检查远程数据库更新', true);
    } else {
      showToast('已暂时隐藏更新提醒，本次会话不再弹出', true);
    }
  }, [isRechecking, showToast, status, update?.latest]);

  const handlePrimary = useCallback((): void => {
    if (status === 'success') {
      dismiss();
    } else if (status === 'check-error') {
      void recheckSource();
    } else if (update?.requiresAppUpdate) {
      setOpen(false);
      void appUpdate?.checkAndOpen();
    } else if (update !== null) {
      library.guardOverwrite({
        sourceLabel: `在线更新数据库至 ${update.latest}`,
        requireConfirmWhenLoaded: false,
        onProceed: () => applyUpdate(update),
        onGoMerge: () => {
          void downloadAndMerge(update);
        },
      });
    }
  }, [appUpdate, applyUpdate, dismiss, downloadAndMerge, library, recheckSource, status, update]);

  const reopenModal = useCallback((): void => {
    clearToast();
    setOpen(true);
  }, [clearToast]);

  const openCheckResult = useCallback(
    (result: UpdateCheck, source: string): void => {
      if (result.upToDate || result.assetName === null) return;
      clearToast();
      setActiveSource(source);
      setUpdate(result);
      setErrorMessage(null);
      setProgress(null);
      setStatus('available');
      setOpen(true);
    },
    [clearToast],
  );

  const openCheckError = useCallback(
    (source: string, message: string): void => {
      clearToast();
      setActiveSource(source);
      setUpdate(null);
      setErrorMessage(message);
      setProgress(null);
      setStatus('check-error');
      setOpen(true);
    },
    [clearToast],
  );

  const hasPendingModal =
    status === 'check-error' ||
    (update !== null && !update.upToDate && update.assetName !== null && status !== 'success');

  const canReopen = !open && hasPendingModal;
  const reopenLabel = status === 'check-error' ? '检查更新' : '发现新版本';

  const controller = useMemo<DatabaseUpdateController>(
    () => ({
      canReopen,
      reopenLabel,
      reopenModal,
      openCheckResult,
      openCheckError,
    }),
    [canReopen, reopenLabel, reopenModal, openCheckResult, openCheckError],
  );

  const modalNode =
    open && (status === 'check-error' || update !== null) ? (
      <DatabaseUpdateModalView
        status={status}
        update={update}
        currentVersion={currentVersion}
        sourceLabel={formatSourceLabel(effectiveSource)}
        progress={progress}
        errorMessage={errorMessage}
        isRechecking={isRechecking}
        busy={library.busy}
        hasUnexportedLocalEdits={library.hasUnexportedLocalEdits}
        lastEditedAt={library.localEditState.lastEditedAt}
        autoImportPaused={autoImportPaused}
        databaseIdMismatch={databaseIdMismatch}
        migrateUserData={migrateUserData}
        onToggleMigrateUserData={setMigrateUserData}
        canCancelDownload={canCancelDownload}
        onCancelDownload={cancelActiveDownload}
        {...(update !== null ? { onDownloadAndMerge: () => void downloadAndMerge(update) } : {})}
        onPrimary={handlePrimary}
        onDismiss={dismiss}
      />
    ) : null;

  const toastNode =
    toast !== null ? (
      <div className="tpr-update-session-toast" role="status" aria-live="polite">
        <span>{toast.message}</span>
        {toast.showReopen ? (
          <button type="button" className="tpr-update-session-toast-btn" onClick={reopenModal}>
            重新打开
          </button>
        ) : null}
      </div>
    ) : null;

  const canPortal = typeof document !== 'undefined';

  return (
    <DatabaseUpdateContext.Provider value={controller}>
      {children}
      {modalNode !== null ? (canPortal ? createPortal(modalNode, document.body) : modalNode) : null}
      {toastNode !== null ? (canPortal ? createPortal(toastNode, document.body) : toastNode) : null}
    </DatabaseUpdateContext.Provider>
  );
}
