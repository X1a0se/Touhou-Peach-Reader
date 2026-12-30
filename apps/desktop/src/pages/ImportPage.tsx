import { DB_LAYOUT, formatLocalEditTime, type GitHubError } from '@tpr/core';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { pickTprFile, readFileBytes } from '../platform/files.js';
import { isTauri } from '../platform/index.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** 下载阶段的进度：字节数 + 起始时间，用来算百分比与剩余时间。 */
interface DownloadState {
  received: number;
  total?: number;
  startedAt: number;
}

/** 用"已下载字节 / 已用时间"外推剩余时间；总大小未知时返回 null（只显示不确定进度）。 */
function downloadEta(state: DownloadState): number | null {
  const { received, total, startedAt } = state;
  if (total === undefined || total <= 0 || received <= 0) return null;
  const elapsed = Date.now() - startedAt;
  if (elapsed < 300) return null;
  const rate = received / elapsed;
  if (rate <= 0) return null;
  return Math.max(0, (total - received) / rate);
}

function formatEta(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `剩余约 ${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `剩余约 ${min} 分 ${rem} 秒` : `剩余约 ${min} 分钟`;
}

function isGitHubError(error: unknown): error is GitHubError {
  return error instanceof Error && error.name === 'GitHubError';
}

export function ImportPage() {
  const services = useServices();
  const library = useLibraryContext();
  const { settings, ready } = useSettingsContext();
  const [source, setSource] = useState(settings.defaultSource);
  const [downloadState, setDownloadState] = useState<DownloadState | null>(null);
  const [dragging, setDragging] = useState(false);
  // 浏览器预览没有原生文件对话框：隐藏的 <input type="file"> 让 pnpm dev:web 也能选包导入。
  const fileInput = useRef<HTMLInputElement | null>(null);
  const downloadIdRef = useRef<string | null>(null);
  const [githubError, setGithubError] = useState<string | null>(null);

  // 设置在 Provider 里异步载入：读到默认源且用户还没输入时预填
  useEffect(() => {
    if (!ready) return;
    setSource((current) => (current.length === 0 ? settings.defaultSource : current));
  }, [ready, settings.defaultSource]);

  const pick = async (): Promise<void> => {
    const path = await pickTprFile();
    if (!path) return;
    await library.importPath(path);
  };

  const triggerPick = (): void => {
    if (library.busy) return;
    library.guardOverwrite({
      sourceLabel: '选择本地 .tpr 数据库覆盖当前书库',
      onProceed: () => {
        if (isTauri()) void pick();
        else fileInput.current?.click();
      },
    });
  };

  const handleFiles = (files: FileList | File[]): void => {
    if (library.busy) return;
    const first = files[0];
    if (!first) return;
    library.guardOverwrite({
      sourceLabel: '导入本地 .tpr 数据库覆盖当前书库',
      onProceed: () => readFileBytes(first).then((bytes) => library.importBytes(bytes)),
    });
  };

  const cancelDownload = async (): Promise<void> => {
    const id = downloadIdRef.current;
    if (!id) return;
    await services.github.cancelDownload(id).catch(() => undefined);
  };

  const executeDownload = async (): Promise<void> => {
    const startedAt = Date.now();
    const downloadId = `import-${startedAt}`;
    downloadIdRef.current = downloadId;
    setDownloadState({ received: 0, startedAt });
    library.reportProgress({
      kind: 'download',
      label: '正在连接更新源…',
      fraction: 0.05,
      elapsedMs: 0,
      etaMs: null,
    });
    const destPath = services.platform.paths.join(
      services.platform.paths.dataDir,
      DB_LAYOUT.importsDir,
      `import-${startedAt}.tpr`,
    );
    try {
      const result = await services.github.downloadToFile(source.trim(), destPath, {
        downloadId,
        mirrorUrl: settings.mirrorUrl,
        onProgress: (received, total) => {
          const nextState: DownloadState = {
            received,
            ...(total !== undefined ? { total } : {}),
            startedAt,
          };
          setDownloadState(nextState);
          const etaMs = downloadEta(nextState);
          const fraction =
            total !== undefined && total > 0 ? Math.min(0.98, received / total) : 0.35;
          const detail = total
            ? `已接收 ${(received / 1024 / 1024).toFixed(1)} MB / ${(total / 1024 / 1024).toFixed(1)} MB`
            : `已接收 ${(received / 1024 / 1024).toFixed(1)} MB`;
          library.reportProgress({
            kind: 'download',
            label: '正在从远端下载数据库包…',
            detail,
            fraction,
            elapsedMs: Date.now() - startedAt,
            etaMs,
          });
        },
      });
      downloadIdRef.current = null;
      setDownloadState(null);
      library.reportProgress(null);
      const outcome = await library.importDownloadedFile(result.path, {
        sha256: result.sha256,
      });
      if (!outcome.ok) setGithubError(outcome.error);
    } catch (cause) {
      downloadIdRef.current = null;
      const message = isGitHubError(cause) ? `${cause.code}：${cause.message}` : describe(cause);
      if (!message.includes('已取消')) {
        setGithubError(message);
      }
      setDownloadState(null);
      library.reportProgress(null);
    }
  };

  const download = (): void => {
    if (source.trim().length === 0) {
      setGithubError('先填一个 GitHub 仓库或 release 地址');
      return;
    }
    setGithubError(null);
    library.guardOverwrite({
      sourceLabel: '从 GitHub 下载并覆盖当前书库',
      onProceed: executeDownload,
    });
  };

  const downloadPercent =
    downloadState?.total && downloadState.total > 0
      ? Math.min(100, Math.round((downloadState.received / downloadState.total) * 100))
      : null;

  const progressPercent =
    library.progress !== null ? Math.min(100, Math.round(library.progress.fraction * 100)) : null;

  return (
    <div className="flex flex-col gap-5">
      {/* Simplified Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="tpr-font-display m-0 text-[26px] leading-[1.3] font-bold text-[var(--tpr-fg)]">
          导入数据库
        </h1>
      </div>

      {/* Unexported Local Edits Warning Banner */}
      {library.hasUnexportedLocalEdits ? (
        <div className="tpr-status-banner tpr-status-banner--warn flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <svg
              className="mt-0.5 h-[17px] w-[17px] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold">
                检测到本地有未导出的编辑改动（上次编辑：
                <span className="tpr-font-mono-num">
                  {formatLocalEditTime(library.localEditState.lastEditedAt)}
                </span>
                ）
              </div>
              <p className="mt-0.5 mb-0 text-[12.5px] opacity-90">
                执行整库导入会覆盖当前书库；如需保留本地改动，建议先导出全库备份或前往「合并数据库」。
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={library.busy}
              onClick={() => void library.exportAll()}
              className="tpr-btn-secondary-accent min-h-[32px] px-3 text-[12.5px]"
            >
              先导出全库备份
            </button>
            <Link
              to="/merge"
              className="tpr-btn-ghost min-h-[32px] px-3 text-[12.5px] no-underline"
            >
              去合并数据库
            </Link>
          </div>
        </div>
      ) : null}

      {/* Top Error Banner */}
      {library.error ? (
        <div className="tpr-status-banner tpr-status-banner--danger" role="alert">
          <div className="flex min-w-0 items-start gap-3">
            <svg
              className="mt-0.5 h-[18px] w-[18px] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <div className="min-w-0">
              <div className="text-[14px] font-semibold">导入失败</div>
              <p className="mt-1 mb-0 text-[13px] opacity-95">{library.error}</p>
              <p className="mt-1 mb-0 text-[12px] opacity-80">
                已自动回滚本次写入，当前本地书库未受任何影响。
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {/* Current Library Status Bar OR Empty Library Onboarding */}
      {library.snapshot ? (
        <div className="tpr-paper-card flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[var(--tpr-accent-text)]">
              <svg
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-[12.5px] text-[var(--tpr-muted)]">当前书库：</span>
                <span className="tpr-font-display text-[15px] font-semibold text-[var(--tpr-fg)]">
                  《{library.snapshot.manifest.name}》
                </span>
                <span className="text-[var(--tpr-border)]" aria-hidden="true">
                  ·
                </span>
                <span className="tpr-font-mono-num text-[13.5px] text-[var(--tpr-fg-2)]">
                  {library.snapshot.articles.length} 篇文章
                </span>
                <span className="text-[var(--tpr-border)]" aria-hidden="true">
                  ·
                </span>
                <span className="tpr-font-mono-num text-[13.5px] text-[var(--tpr-fg-2)]">
                  {library.snapshot.series.length} 个系列
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[var(--tpr-muted)]">
                <span className="tpr-font-mono-num">版本 {library.snapshot.manifest.version}</span>
                <span>更新于 {library.snapshot.manifest.updatedAt.slice(0, 10)}</span>
                <span className="inline-flex items-center gap-1 text-[var(--tpr-success)]">
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  </svg>
                  本地数据完整
                </span>
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Link to="/merge" className="tpr-btn-ghost no-underline">
              <svg
                className="h-[15px] w-[15px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="18" cy="18" r="3" />
                <circle cx="6" cy="6" r="3" />
                <path d="M6 21V9a9 9 0 0 0 9 9" />
              </svg>
              <span>去合并增量包</span>
            </Link>
            <Link to="/" className="tpr-btn-ghost no-underline">
              回首页
            </Link>
          </div>
        </div>
      ) : (
        <div className="tpr-paper-stage flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="flex min-w-0 max-w-[700px] items-start gap-3.5">
            <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface)] text-[var(--tpr-accent-text)]">
              <svg
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="tpr-font-display text-[16px] font-bold text-[var(--tpr-fg)]">
                  尚未导入本地书库
                </span>
                <span className="tpr-coll-badge">首次使用</span>
              </div>
              <p className="mt-1 mb-0 text-[13.5px] text-[var(--tpr-fg-2)]">
                请从下方选择本地 <code className="tpr-inline-code-pill">.tpr</code>{' '}
                数据库包，或直接填入 GitHub Release
                地址一键下载建库。导入完成后所有文章、系列与插图均保存在本地，断网亦可流畅阅读。
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Active Import Progress Panel */}
      {library.progress ? (
        <div className="tpr-paper-card flex flex-col gap-2.5 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--tpr-accent)]" />
              <span className="tpr-truncate text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                {library.progress.label}
              </span>
            </div>
            <span className="tpr-font-mono-num shrink-0 text-[13px] font-semibold text-[var(--tpr-accent-text)]">
              {progressPercent ?? 0}%
            </span>
          </div>
          <div
            className="tpr-progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent ?? 0}
          >
            <div className="tpr-progress-fill" style={{ width: `${progressPercent ?? 0}%` }} />
          </div>
          <div className="tpr-font-mono-num flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--tpr-muted)]">
            <span>{library.progress.detail ?? '正在校验并写入本地书库…'}</span>
            {formatEta(library.progress.etaMs) ? (
              <span className="font-medium text-[var(--tpr-fg-2)]">
                {formatEta(library.progress.etaMs)}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Two-Column Import Sources Grid */}
      <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-2">
        {/* Card 1: Local .tpr File Import */}
        <article className="tpr-paper-card flex flex-col justify-between gap-5 p-6">
          <div className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
                  从本地导入 .tpr 包
                </h2>
                <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                  适合已下载到本地硬盘或网盘转存的书库归档包
                </p>
              </div>
              <span className="tpr-field-pill">.tpr</span>
            </div>

            {/* Interactive DropZone */}
            {/* biome-ignore lint/a11y/useSemanticElements: DropZone 内部含触发按钮且支持拖拽与键盘激活 */}
            <div
              role="button"
              tabIndex={library.busy ? -1 : 0}
              aria-label="选择或拖入本地 .tpr 数据库文件"
              aria-disabled={library.busy}
              onClick={triggerPick}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  triggerPick();
                }
              }}
              onDragOver={(event) => {
                event.preventDefault();
                if (!library.busy) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                if (event.dataTransfer.files.length > 0) {
                  handleFiles(event.dataTransfer.files);
                }
              }}
              className={`tpr-drop-zone flex min-h-[214px] flex-col items-center justify-center gap-3 p-7 text-center ${
                dragging ? 'is-dragover' : ''
              } ${library.busy ? 'is-busy' : ''}`}
            >
              <input
                ref={fileInput}
                type="file"
                accept=".tpr,.zip"
                aria-label="选择 .tpr 文件"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) handleFiles([file]);
                }}
              />
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-surface)] text-[var(--tpr-accent-text)]">
                <svg
                  className="h-[22px] w-[22px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
              </div>
              <div>
                <div className="text-[14.5px] font-semibold text-[var(--tpr-fg)]">
                  {library.busy ? '正在处理数据库包…' : '将 .tpr 文件拖入此处，或点击选择本地文件'}
                </div>
                <div className="mt-1 text-[12.5px] text-[var(--tpr-muted)]">
                  一次拖入一个 .tpr 文件；导入会覆盖同 id 的本地库并自动校验结构完整性
                </div>
              </div>
              <div className="mt-1">
                <button
                  type="button"
                  disabled={library.busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    triggerPick();
                  }}
                  className="tpr-btn-secondary-accent min-h-[34px] px-3.5 text-[13px]"
                >
                  选择本地 .tpr 文件
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2 border-t border-[var(--tpr-border-soft)] pt-3 text-[12.5px] text-[var(--tpr-muted)]">
            <svg
              className="mt-0.5 h-[15px] w-[15px] shrink-0 text-[var(--tpr-success)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <polyline points="9 12 11 14 15 10" />
            </svg>
            <span>
              在程序任意页面拖入 <code className="tpr-font-mono-num">.tpr</code>{' '}
              文件也可直接触发导入；导入失败将自动回滚，不影响当前书库。
            </span>
          </div>
        </article>

        {/* Card 2: GitHub Online Download Source */}
        <article className="tpr-paper-card flex flex-col justify-between gap-5 p-6">
          <div className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
                  从 GitHub 在线下载
                </h2>
                <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                  填入仓库地址或指定 Release 资产链接，自动拉取最新书库
                </p>
              </div>
              <span className="tpr-field-pill">GitHub Release</span>
            </div>

            <div className="flex flex-col gap-2">
              <label
                htmlFor="github-source-input"
                className="text-[13px] font-semibold text-[var(--tpr-fg-2)]"
              >
                GitHub 仓库或 Release 下载地址
              </label>
              <input
                id="github-source-input"
                aria-label="GitHub 仓库或 release 地址"
                type="text"
                value={source}
                onChange={(event) => setSource(event.target.value)}
                placeholder="owner/repo 或 https://github.com/owner/repo/releases/latest"
                className="tpr-paper-input tpr-font-mono-num h-[42px] px-3.5 text-[13px]"
              />
              <div className="text-[12px] text-[var(--tpr-muted)]">
                支持 <code className="tpr-font-mono-num">owner/repo</code>、仓库地址、release
                地址或资产直链；默认已填好本项目的官方 Release。
              </div>
            </div>

            {/* Inline GitHub Error */}
            {githubError ? (
              <div
                className="tpr-status-banner tpr-status-banner--danger px-3.5 py-2.5 text-[12.5px]"
                role="alert"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <svg
                    className="mt-0.5 h-[15px] w-[15px] shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                  <span className="min-w-0 break-all">{githubError}</span>
                </div>
              </div>
            ) : null}

            {/* Active Download Progress */}
            {downloadState ? (
              <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--tpr-accent)]" />
                    <span className="tpr-truncate text-[13px] font-semibold text-[var(--tpr-fg)]">
                      正在从 GitHub 下载数据库包…
                    </span>
                  </div>
                  <span className="tpr-font-mono-num shrink-0 text-[13px] font-semibold text-[var(--tpr-accent-text)]">
                    {downloadPercent !== null ? `${downloadPercent}%` : '下载中'}
                  </span>
                </div>
                <div
                  className="tpr-progress-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={downloadPercent ?? 0}
                >
                  <div
                    className="tpr-progress-fill"
                    style={{ width: `${downloadPercent ?? 35}%` }}
                  />
                </div>
                <div className="tpr-font-mono-num flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--tpr-muted)]">
                  <span>
                    {downloadState.total
                      ? `已接收 ${(downloadState.received / 1024 / 1024).toFixed(1)} MB / ${(downloadState.total / 1024 / 1024).toFixed(1)} MB`
                      : `已接收 ${(downloadState.received / 1024 / 1024).toFixed(1)} MB`}
                  </span>
                  {formatEta(downloadEta(downloadState)) ? (
                    <span className="font-medium text-[var(--tpr-fg-2)]">
                      {formatEta(downloadEta(downloadState))}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-[var(--tpr-border-soft)] pt-3">
            {downloadState !== null ? (
              <button type="button" onClick={() => void cancelDownload()} className="tpr-btn-ghost">
                取消下载
              </button>
            ) : null}
            <button
              type="button"
              disabled={library.busy || downloadState !== null}
              onClick={download}
              className="tpr-btn-primary"
            >
              <svg
                className="h-4 w-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>{library.busy || downloadState ? '处理中…' : '下载并导入'}</span>
            </button>
          </div>
        </article>
      </div>

      {/* Non-Blocking Import Warnings Collapsible Card */}
      {library.warnings.length > 0 ? (
        <details open className="tpr-paper-card tpr-details overflow-hidden">
          <summary className="flex select-none items-center justify-between gap-3 border-b border-[var(--tpr-warn-border)] bg-[var(--tpr-warn-soft)] px-5 py-3.5 text-[var(--tpr-warn-fg)]">
            <div className="flex min-w-0 items-center gap-2.5">
              <svg
                className="h-[17px] w-[17px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.85"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <span className="text-[13.5px] font-semibold">
                最近一次导入产生 {library.warnings.length} 条非阻塞警告（不影响正常阅读）
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[12px] opacity-85">点击展开/收起</span>
              <svg
                className="tpr-disclosure-chevron h-4 w-4"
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
            </div>
          </summary>
          <div className="flex flex-col divide-y divide-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-5 py-2">
            {library.warnings.map((warning, index) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: 警告可能重复，无唯一 id
                key={`${warning.code}-${index}`}
                className="flex items-start gap-3 py-3 text-[13px] text-[var(--tpr-fg-2)]"
              >
                <span className="tpr-coll-badge tpr-coll-badge--warn mt-0.5 shrink-0">
                  {warning.code}
                </span>
                <p className="m-0">{warning.message}</p>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}
