import {
  buildConflictTextDiffs,
  type CollectionKey,
  type Conflict,
  type Decision,
  type DuplicateReason,
  type MergePreview,
  type ProgressUpdate,
} from '@tpr/core';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { mergeReceiptText } from '../library/receipt.js';
import { pickTprFile, readFileBytes, stageTprFile } from '../platform/files.js';
import { isTauri } from '../platform/index.js';

const COLLECTIONS: { key: CollectionKey; label: string }[] = [
  { key: 'authors', label: '作者' },
  { key: 'tags', label: '标签' },
  { key: 'articles', label: '文章' },
  { key: 'series', label: '系列' },
  { key: 'images', label: '图片' },
  { key: 'featured', label: '精选' },
  { key: 'credits', label: '鸣谢' },
];

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const collectionLabel = (key: CollectionKey): string =>
  COLLECTIONS.find((item) => item.key === key)?.label ?? key;

/** 冲突要用户裁决的原因：缺时间戳是最容易被误判成"没有变化"的一种。 */
const conflictReason = (kind: Conflict['kind']): string => {
  switch (kind) {
    case 'missing-timestamp-different-content':
      return '一方没有记录修改时间，无法按时间判定新旧，请选择要保留的版本。';
    case 'binary-different':
      return '图片字节不同，必须显式选择。';
    case 'note-different':
      return '鸣谢说明不同。';
    case 'order-different':
      return '排列顺序不同。';
    default:
      return '两侧修改时间相同但内容不同。';
  }
};

const duplicateReasonLabel = (reason: DuplicateReason): string => {
  switch (reason) {
    case 'title':
      return '标题相同';
    case 'sourceUrl':
      return '原出处相同';
    case 'contentHash':
      return '正文相同';
    default:
      return '名称相同';
  }
};

const duplicateCollectionLabel = (
  collection: 'authors' | 'tags' | 'articles' | 'series',
): string => {
  switch (collection) {
    case 'articles':
      return '文章';
    case 'series':
      return '系列';
    case 'authors':
      return '作者';
    default:
      return '标签';
  }
};

const timeLabel = (value: string | undefined): string => {
  if (!value) return '无记录';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '无记录';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};

export function MergePage() {
  const services = useServices();
  const library = useLibraryContext();
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [skippedArticleIds, setSkippedArticleIds] = useState<Set<string>>(() => new Set());
  const [skippedSeriesIds, setSkippedSeriesIds] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressUpdate | null>(null);
  const [dragging, setDragging] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitWarn, setSubmitWarn] = useState(false);
  const [appliedSummary, setAppliedSummary] = useState<string | null>(null);
  // 浏览器预览没有原生文件对话框：用隐藏的 <input type="file"> 兜底，
  // 这样 dev:web 也能完整走一遍"选包 → 预览 → 合并"，进度条同样可见。
  const fileInput = useRef<HTMLInputElement | null>(null);
  const applyBtnRef = useRef<HTMLButtonElement | null>(null);
  const conflictRefs = useRef<Record<string, HTMLElement | null>>({});

  const updateProgress = (next: ProgressUpdate | null) => {
    setProgress(next);
    library.reportProgress(next);
  };

  useEffect(() => {
    return () => {
      library.reportProgress(null);
    };
  }, [library.reportProgress]);

  const closeConfirm = () => {
    if (busy) return;
    setConfirmOpen(false);
    window.requestAnimationFrame(() => applyBtnRef.current?.focus());
  };

  useEffect(() => {
    if (!confirmOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        setConfirmOpen(false);
        window.requestAnimationFrame(() => applyBtnRef.current?.focus());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmOpen, busy]);

  const prepareFrom = async (path: string) => {
    setBusy(true);
    updateProgress(null);
    setSubmitWarn(false);
    setAppliedSummary(null);
    let staged: string | null = null;
    try {
      if (preview) await services.merge.discard(preview);
      // 换包即刻丢掉旧的预览与裁决：准备失败时旧预览也不能再被提交。
      setPreview(null);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
      // 外部路径先复制进 app data；预览只保留解包目录，随后即可删掉暂存的 .tpr。
      staged = await stageTprFile(path);
      const next = await services.merge.prepare(staged, { onProgress: updateProgress });
      setPreview(next);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
    } catch (cause) {
      setPreview(null);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
      setError(describe(cause));
    } finally {
      if (staged && staged !== path) {
        await services.platform.fs.remove(staged).catch(() => undefined);
      }
      updateProgress(null);
      setBusy(false);
    }
  };

  const prepareFromBrowserFile = async (file: File) => {
    setError(null);
    setBusy(true);
    updateProgress(null);
    setSubmitWarn(false);
    setAppliedSummary(null);
    let staged: string | null = null;
    try {
      if (preview) await services.merge.discard(preview);
      setPreview(null);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
      // 浏览器预览没有原生路径：先把 .tpr 落进 app data，再走同一套解包流程。
      staged = services.platform.paths.join(
        services.platform.paths.dataDir,
        'imports',
        `merge-input-${Date.now()}.tpr`,
      );
      await services.platform.fs.writeBytes(staged, await readFileBytes(file));
      const next = await services.merge.prepare(staged, { onProgress: updateProgress });
      setPreview(next);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
    } catch (cause) {
      setPreview(null);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
      setError(describe(cause));
    } finally {
      // 预览只保留解包目录，暂存的 .tpr 用完即删
      if (staged) await services.platform.fs.remove(staged).catch(() => undefined);
      updateProgress(null);
      setBusy(false);
    }
  };

  const choose = async () => {
    setError(null);
    const path = await pickTprFile();
    if (path) await prepareFrom(path);
  };

  const triggerPick = () => {
    if (busy) return;
    if (isTauri()) void choose();
    else fileInput.current?.click();
  };

  const cancel = async () => {
    setConfirmOpen(false);
    if (preview) await services.merge.discard(preview);
    setPreview(null);
    setDecisions({});
    setSkippedArticleIds(new Set());
    setSkippedSeriesIds(new Set());
  };

  const toggleSkipArticle = (id: string) => {
    setSkippedArticleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSkipSeries = (id: string) => {
    setSkippedSeriesIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const apply = async () => {
    if (!preview) return;
    setConfirmOpen(false);
    setBusy(true);
    setError(null);
    updateProgress(null);
    try {
      const outcome = await services.merge.apply(preview, decisions, {
        onProgress: updateProgress,
        skipIncoming: {
          articleIds: skippedArticleIds,
          seriesIds: skippedSeriesIds,
        },
      });
      await library.refresh();
      const receipt = mergeReceiptText(
        preview.result.report.incoming.name,
        {
          added: outcome.report.added.articles,
          updated: outcome.report.updated.articles,
          kept: outcome.report.kept.articles,
        },
        outcome.appliedConflicts,
      );
      library.publishReceipt('merge', receipt);
      setAppliedSummary(receipt.detail);
      setPreview(null);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
    } catch (cause) {
      setError(describe(cause));
    } finally {
      updateProgress(null);
      setBusy(false);
    }
  };

  const report = preview?.result.report ?? null;

  // 统计每类集合的冲突数量与合计
  const conflictsByCollection = new Map<CollectionKey, number>();
  for (const c of report?.conflicts ?? []) {
    conflictsByCollection.set(c.collection, (conflictsByCollection.get(c.collection) ?? 0) + 1);
  }
  const totalAdded = report
    ? COLLECTIONS.reduce((sum, { key }) => sum + (report.added[key] ?? 0), 0)
    : 0;
  const totalUpdated = report
    ? COLLECTIONS.reduce((sum, { key }) => sum + (report.updated[key] ?? 0), 0)
    : 0;
  const totalKept = report
    ? COLLECTIONS.reduce((sum, { key }) => sum + (report.kept[key] ?? 0), 0)
    : 0;
  const totalConflicts = report?.conflicts.length ?? 0;
  const explicitCount = report
    ? report.conflicts.filter((c) => decisions[c.conflictId] !== undefined).length
    : 0;
  const incomingChosenCount = report
    ? report.conflicts.filter((c) => decisions[c.conflictId] === 'take-incoming').length
    : 0;
  const pendingImageConflicts = report
    ? report.conflicts.filter(
        (c) => c.kind === 'binary-different' && decisions[c.conflictId] === undefined,
      )
    : [];
  const hasImageConflict = report
    ? report.conflicts.some((c) => c.kind === 'binary-different')
    : false;
  const contentDuplicates = (report?.possibleDuplicates ?? []).filter(
    (item) => item.collection === 'articles' || item.collection === 'series',
  );
  const metadataDuplicates = (report?.possibleDuplicates ?? []).filter(
    (item) => item.collection === 'authors' || item.collection === 'tags',
  );
  const skippableArticleIds = Array.from(
    new Set(
      contentDuplicates
        .filter((item) => item.collection === 'articles')
        .flatMap((item) => item.incomingOnlyIds ?? []),
    ),
  );
  const skippableSeriesIds = Array.from(
    new Set(
      contentDuplicates
        .filter((item) => item.collection === 'series')
        .flatMap((item) => item.incomingOnlyIds ?? []),
    ),
  );
  const totalSkippableDuplicates = skippableArticleIds.length + skippableSeriesIds.length;
  const totalSkippedDuplicates = skippedArticleIds.size + skippedSeriesIds.size;

  const handleRequestApply = () => {
    const firstMissing = pendingImageConflicts[0];
    if (firstMissing) {
      setSubmitWarn(true);
      conflictRefs.current[firstMissing.conflictId]?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
      return;
    }
    setSubmitWarn(false);
    setConfirmOpen(true);
  };

  const progressPercent =
    progress !== null ? Math.min(100, Math.round(progress.fraction * 100)) : null;

  return (
    <div className="flex flex-col gap-6">
      {/* Header + 3-Step Flow Indicator */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="mb-1.5 flex items-center gap-2.5">
            <span className="tpr-font-mono-num text-[11.5px] font-semibold tracking-wider text-[var(--tpr-meta)] uppercase">
              DATABASE MERGE
            </span>
            <span className="text-[var(--tpr-border)]" aria-hidden="true">
              ·
            </span>
            <span className="text-[12px] text-[var(--tpr-muted)]">原子事务安全合并</span>
          </div>
          <h1 className="tpr-font-display m-0 text-[28px] leading-tight font-bold text-[var(--tpr-fg)]">
            合并数据库
          </h1>
        </div>

        <nav
          aria-label="合并步骤"
          className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-surface)] p-1.5"
        >
          <div className={`tpr-step-node ${preview || appliedSummary ? 'is-done' : 'is-active'}`}>
            <span className="tpr-step-num">1</span>
            <span>选择待合并 .tpr 包</span>
          </div>
          <svg
            className="h-3.5 w-3.5 text-[var(--tpr-muted)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
          <div
            className={`tpr-step-node ${preview ? 'is-active' : appliedSummary ? 'is-done' : ''}`}
          >
            <span className="tpr-step-num">2</span>
            <span>预览变更与裁决冲突</span>
          </div>
          <svg
            className="h-3.5 w-3.5 text-[var(--tpr-muted)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
          <div className={`tpr-step-node ${appliedSummary ? 'is-done' : ''}`}>
            <span className="tpr-step-num">3</span>
            <span>确认应用合并</span>
          </div>
        </nav>
      </div>

      {/* Always-Visible Safety Assurance Strip */}
      <div className="tpr-paper-stage flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2.5 text-[13.5px] text-[var(--tpr-fg-2)]">
          <svg
            className="h-[17px] w-[17px] shrink-0 text-[var(--tpr-success)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            <polyline points="9 12 11 14 15 10" />
          </svg>
          <span>
            <strong className="font-semibold text-[var(--tpr-fg)]">
              预览阶段绝不改动当前书库，可随时取消。
            </strong>
            比对过程仅在临时沙箱中计算，确认应用时通过原子事务写入，且不会改动对方的包。
          </span>
        </div>
      </div>

      {/* Hidden File Input (Browser Fallback) */}
      <input
        ref={fileInput}
        type="file"
        accept=".tpr,.zip"
        aria-label="选择要合并的 .tpr"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void prepareFromBrowserFile(file);
        }}
      />

      {/* Error Banner */}
      {error ? (
        <div className="tpr-status-banner tpr-status-banner--danger" role="alert">
          <div className="flex min-w-0 items-start gap-3">
            <svg
              className="mt-0.5 h-[18px] w-[18px] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <div className="min-w-0">
              <div className="text-[14px] font-semibold">合并操作未能完成</div>
              <p className="mt-1 mb-0 text-[13px] opacity-95">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="tpr-btn-icon-only shrink-0 text-current"
            aria-label="关闭错误提示"
          >
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      ) : null}

      {/* Applied Receipt Banner */}
      {appliedSummary && !preview ? (
        <div className="tpr-status-banner tpr-status-banner--success flex-wrap items-center p-5">
          <div className="flex items-start gap-3">
            <svg
              className="mt-0.5 h-5 w-5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
            <div>
              <div className="tpr-font-display text-[17px] font-bold">
                合并已通过原子事务成功应用
              </div>
              <p className="mt-1 mb-0 text-[13.5px] opacity-95">{appliedSummary}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Link to="/articles" className="tpr-btn-primary no-underline">
              前往文章库查看
            </Link>
          </div>
        </div>
      ) : null}

      {/* Active Progress Panel */}
      {progress ? (
        <div className="tpr-paper-card flex flex-col gap-2.5 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--tpr-accent)]" />
              <span className="tpr-truncate text-[13.5px] font-semibold text-[var(--tpr-fg)]">
                {progress.label}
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
          {progress.detail ? (
            <div className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
              {progress.detail}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Sub-view A: Select Package State */}
      {!preview ? (
        <article className="tpr-paper-card flex flex-col gap-5 p-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="tpr-font-display m-0 text-[20px] font-bold text-[var(--tpr-fg)]">
                选择待合并的 .tpr 数据库包
              </h2>
              <p className="mt-1.5 mb-0 text-[13.5px] text-[var(--tpr-fg-2)]">
                按 ID 比对两份数据库，新版本自动胜出，存在歧义时交由你逐项裁决。
              </p>
            </div>
            {library.snapshot ? (
              <span className="tpr-coll-badge">
                当前基线：《{library.snapshot.manifest.name}》 {library.snapshot.manifest.version}
              </span>
            ) : null}
          </div>

          {/* biome-ignore lint/a11y/useSemanticElements: DropZone 内部含触发按钮且支持拖拽与键盘激活 */}
          <div
            role="button"
            tabIndex={busy ? -1 : 0}
            aria-label="拖入或选择待合并的 .tpr 数据库包"
            aria-disabled={busy}
            onClick={triggerPick}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                triggerPick();
              }
            }}
            onDragOver={(event) => {
              event.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer.files[0];
              if (file && !busy) void prepareFromBrowserFile(file);
            }}
            className={`tpr-drop-zone flex min-h-[228px] flex-col items-center justify-center gap-3.5 p-9 text-center ${
              dragging ? 'is-dragover' : ''
            } ${busy ? 'is-busy' : ''}`}
          >
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-surface)] text-[var(--tpr-accent-text)]">
              <svg
                className="h-6 w-6"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="18" cy="18" r="3" />
                <circle cx="6" cy="6" r="3" />
                <path d="M6 21V9a9 9 0 0 0 9 9" />
              </svg>
            </div>
            <div>
              <div className="text-[15.5px] font-semibold text-[var(--tpr-fg)]">
                {busy ? '正在解析并生成合并预览…' : '拖入待合并的 .tpr 包，或点击从本地选择'}
              </div>
              <div className="mt-1 text-[13px] text-[var(--tpr-muted)]">
                合并前会先给你一份完整差异预览，确认后才写盘
              </div>
            </div>
            <div className="mt-1">
              <button
                type="button"
                disabled={busy}
                onClick={(event) => {
                  event.stopPropagation();
                  triggerPick();
                }}
                className="tpr-btn-primary"
              >
                {busy ? '解析中…' : '选择要合并的 .tpr'}
              </button>
            </div>
          </div>

          {/* 3-Column Rules Explanation */}
          <div className="grid grid-cols-1 gap-3.5 pt-1 md:grid-cols-3">
            <div className="rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5">
              <div className="text-[13px] font-semibold text-[var(--tpr-fg)]">
                1. 按 ID 精准对齐
              </div>
              <p className="mt-1 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                覆盖作者、标签、文章、系列、图片、精选与鸣谢全部 7 类集合。
              </p>
            </div>
            <div className="rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5">
              <div className="text-[13px] font-semibold text-[var(--tpr-fg)]">
                2. 新版本自动胜出
              </div>
              <p className="mt-1 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                双方时间明确且无歧义时自动采纳较新记录，减少人工重复勾选。
              </p>
            </div>
            <div className="rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5">
              <div className="text-[13px] font-semibold text-[var(--tpr-fg)]">
                3. 歧义项逐条裁决
              </div>
              <p className="mt-1 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                同时间戳异内容、缺失时间戳或图片字节冲突均会列出由你决定。
              </p>
            </div>
          </div>
        </article>
      ) : (
        /* Sub-view B: Preview Report & Conflict Resolution */
        <div className="flex flex-col gap-6">
          {/* 1. Side-by-Side Library Comparison Header */}
          <div className="tpr-paper-card p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]">
                  书库对比概览
                </h2>
                <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                  快照校验通过 · 临时预览有效
                </span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={triggerPick}
                className="tpr-btn-ghost min-h-[32px] text-[12.5px]"
              >
                换一个文件
              </button>
            </div>

            <div className="grid grid-cols-1 items-center gap-4 md:grid-cols-[1fr_auto_1fr]">
              {/* Local Library */}
              <div className="rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-4">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold tracking-wider text-[var(--tpr-muted)] uppercase">
                    当前本地书库
                  </span>
                  <span className="tpr-field-pill">{report?.base.version ?? '—'}</span>
                </div>
                <div className="tpr-font-display text-[18px] font-bold text-[var(--tpr-fg)]">
                  《{report?.base.name}》
                </div>
                <div className="tpr-font-mono-num mt-1 text-[12px] text-[var(--tpr-muted)]">
                  ID: {report?.base.databaseId}
                </div>
              </div>

              {/* Direction Arrow */}
              <div
                className="flex flex-col items-center justify-center px-1 text-[var(--tpr-muted)]"
                aria-hidden="true"
              >
                <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[var(--tpr-accent-text)]">
                  <svg
                    className="h-[17px] w-[17px]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <line x1="19" y1="12" x2="5" y2="12" />
                    <polyline points="12 19 5 12 12 5" />
                  </svg>
                </div>
                <span className="mt-1 text-[11px] font-medium">合入本地</span>
              </div>

              {/* Incoming Library */}
              <div className="rounded-xl border border-[var(--tpr-accent-border)] bg-[var(--tpr-surface-warm)] p-4">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold tracking-wider text-[var(--tpr-accent-text)] uppercase">
                    待合并书库
                  </span>
                  <span className="tpr-field-pill border-[var(--tpr-accent-border)] text-[var(--tpr-accent-text)]">
                    {report?.incoming.version ?? '—'}
                  </span>
                </div>
                <div className="tpr-font-display text-[18px] font-bold text-[var(--tpr-fg)]">
                  《{report?.incoming.name}》
                </div>
                <div className="tpr-font-mono-num mt-1 text-[12px] text-[var(--tpr-fg-2)]">
                  ID: {report?.incoming.databaseId}
                </div>
              </div>
            </div>
          </div>

          {/* 2. Seven Collections Change Summary Table */}
          <section className="tpr-paper-card overflow-hidden" aria-labelledby="stats-table-heading">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] px-5 py-3.5">
              <h2
                id="stats-table-heading"
                className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]"
              >
                7 类集合变更统计
              </h2>
              <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--tpr-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[var(--tpr-success)]" />
                  新增 {totalAdded}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[var(--tpr-tag-char-fg)]" />
                  自动更新 {totalUpdated}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[var(--tpr-warn)]" />
                  待裁决冲突 {totalConflicts}
                </span>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="tpr-stats-table">
                <thead>
                  <tr>
                    <th scope="col">集合类别</th>
                    <th scope="col" className="is-num">
                      新增
                    </th>
                    <th scope="col" className="is-num">
                      更新（新版本胜出）
                    </th>
                    <th scope="col" className="is-num">
                      保留（跳过）
                    </th>
                    <th scope="col" className="is-num">
                      冲突（需裁决）
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {COLLECTIONS.map(({ key, label }) => {
                    const added = report?.added[key] ?? 0;
                    const updated = report?.updated[key] ?? 0;
                    const kept = report?.kept[key] ?? 0;
                    const conflicts = conflictsByCollection.get(key) ?? 0;
                    return (
                      <tr key={key}>
                        <td className="font-medium">
                          {label}{' '}
                          <span className="tpr-font-mono-num ml-1 text-[11.5px] text-[var(--tpr-muted)]">
                            {key}
                          </span>
                        </td>
                        <td
                          className={`is-num tpr-font-mono-num ${
                            added > 0
                              ? 'font-semibold text-[var(--tpr-success)]'
                              : 'text-[var(--tpr-muted)]'
                          }`}
                        >
                          {added > 0 ? `+${added}` : 0}
                        </td>
                        <td className="is-num tpr-font-mono-num text-[var(--tpr-fg)]">{updated}</td>
                        <td className="is-num tpr-font-mono-num text-[var(--tpr-muted)]">{kept}</td>
                        <td
                          className={`is-num tpr-font-mono-num ${
                            conflicts > 0
                              ? 'font-semibold text-[var(--tpr-warn-fg)]'
                              : 'text-[var(--tpr-muted)]'
                          }`}
                        >
                          {conflicts}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td>合计</td>
                    <td className="is-num tpr-font-mono-num text-[var(--tpr-success)]">
                      {totalAdded > 0 ? `+${totalAdded}` : 0}
                    </td>
                    <td className="is-num tpr-font-mono-num">{totalUpdated}</td>
                    <td className="is-num tpr-font-mono-num text-[var(--tpr-muted)]">
                      {totalKept}
                    </td>
                    <td className="is-num tpr-font-mono-num text-[var(--tpr-accent-text)]">
                      {totalConflicts}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          {/* 3. Conflict Resolution List */}
          <section className="flex flex-col gap-4" aria-labelledby="conflict-list-heading">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2
                    id="conflict-list-heading"
                    className="tpr-font-display m-0 text-[20px] font-bold text-[var(--tpr-fg)]"
                  >
                    冲突裁决清单（{totalConflicts}）
                  </h2>
                  {totalConflicts > 0 ? (
                    hasImageConflict ? (
                      pendingImageConflicts.length > 0 ? (
                        <span className="tpr-coll-badge tpr-coll-badge--warn tpr-font-mono-num">
                          {pendingImageConflicts.length} 项图片冲突待显式选择
                        </span>
                      ) : (
                        <span className="tpr-coll-badge tpr-coll-badge--success tpr-font-mono-num">
                          全部必选项已裁决
                        </span>
                      )
                    ) : (
                      <span className="tpr-coll-badge tpr-coll-badge--warn tpr-font-mono-num">
                        已显式选择 {explicitCount} / {totalConflicts}
                      </span>
                    )
                  ) : null}
                </div>
                <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                  默认保留本地版本；选择「用对方」才会把对方的实体与正文写进来。
                </p>
              </div>
              {report && report.conflicts.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const all: Record<string, Decision> = {};
                      for (const conflict of report.conflicts)
                        all[conflict.conflictId] = 'keep-base';
                      setDecisions(all);
                      setSubmitWarn(false);
                    }}
                    className="tpr-btn-ghost min-h-[32px] text-[12.5px]"
                  >
                    全部保留本地
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const all: Record<string, Decision> = {};
                      for (const conflict of report.conflicts)
                        all[conflict.conflictId] = 'take-incoming';
                      setDecisions(all);
                      setSubmitWarn(false);
                    }}
                    className="tpr-btn-ghost min-h-[32px] text-[12.5px]"
                  >
                    全部采用对方
                  </button>
                </div>
              ) : null}
            </div>

            {report && report.conflicts.length > 0 ? (
              <div className="flex flex-col gap-4">
                {report.conflicts.map((conflict) => {
                  const explicit = decisions[conflict.conflictId];
                  const isImage = conflict.kind === 'binary-different';
                  const needsAction = isImage && explicit === undefined;
                  const effective: Decision | null = explicit ?? (isImage ? null : 'keep-base');
                  return (
                    <article
                      key={conflict.conflictId}
                      ref={(el) => {
                        conflictRefs.current[conflict.conflictId] = el;
                      }}
                      className={`tpr-paper-card flex flex-col gap-4 p-5 ${
                        needsAction ? 'border-[var(--tpr-warn-border)]' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-col gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`tpr-coll-badge ${isImage ? 'tpr-coll-badge--warn' : ''}`}
                            >
                              {collectionLabel(conflict.collection)}
                            </span>
                            <span className="tpr-font-display text-[16px] font-bold text-[var(--tpr-fg)]">
                              {conflict.baseLabel}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="mr-0.5 text-[12px] text-[var(--tpr-muted)]">
                              冲突字段：
                            </span>
                            {conflict.fields.length > 0 ? (
                              conflict.fields.map((field) => (
                                <span key={field} className="tpr-field-pill">
                                  {field}
                                </span>
                              ))
                            ) : (
                              <span className="tpr-field-pill">实体差异</span>
                            )}
                          </div>
                        </div>
                        <div className="shrink-0">
                          {needsAction ? (
                            <span className="tpr-coll-badge tpr-coll-badge--warn">
                              必须显式选择
                            </span>
                          ) : explicit !== undefined ? (
                            <span className="tpr-coll-badge tpr-coll-badge--success">
                              已手动选择 · {explicit === 'keep-base' ? '保留本地' : '采用导入'}
                            </span>
                          ) : (
                            <span className="tpr-coll-badge">默认 · 保留本地</span>
                          )}
                        </div>
                      </div>

                      <p className="m-0 text-[13px] text-[var(--tpr-fg-2)]">
                        {conflictReason(conflict.kind)}
                      </p>

                      {/* Side-by-side comparison */}
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div
                          className={`tpr-diff-side ${
                            effective === 'keep-base' ? 'is-chosen-local' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold text-[var(--tpr-muted)]">
                              本地版本
                            </span>
                            <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                              {timeLabel(conflict.baseUpdatedAt)}
                            </span>
                          </div>
                          <div className="mt-1.5 text-[14px] font-medium text-[var(--tpr-fg)]">
                            {conflict.baseLabel}
                          </div>
                        </div>

                        <div
                          className={`tpr-diff-side ${
                            effective === 'take-incoming' ? 'is-chosen-incoming' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold text-[var(--tpr-accent-text)]">
                              对方版本
                            </span>
                            <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                              {timeLabel(conflict.incomingUpdatedAt)}
                            </span>
                          </div>
                          <div className="mt-1.5 text-[14px] font-medium text-[var(--tpr-fg)]">
                            {conflict.incomingLabel}
                          </div>
                        </div>
                      </div>

                      {/* Collapsible Line-Level Text Diff Panel */}
                      {(() => {
                        if (isImage || !preview) return null;
                        const fieldDiffs = buildConflictTextDiffs(
                          conflict,
                          preview.draft.baseValues.get(conflict.conflictId),
                          preview.draft.resolutions.get(conflict.conflictId)?.value,
                          conflict.collection === 'articles'
                            ? {
                                baseContent: preview.baseContents?.get(conflict.id),
                                incomingContent: preview.contents.get(conflict.id),
                              }
                            : undefined,
                        );
                        if (fieldDiffs.length === 0) return null;
                        const totalAddedLines = fieldDiffs.reduce(
                          (sum, item) => sum + item.diff.added,
                          0,
                        );
                        const totalRemovedLines = fieldDiffs.reduce(
                          (sum, item) => sum + item.diff.removed,
                          0,
                        );
                        return (
                          <details className="tpr-details tpr-diff-panel">
                            <summary>
                              <div className="flex flex-wrap items-center gap-2">
                                <span>查看差异对比</span>
                                <span className="tpr-field-pill">
                                  {fieldDiffs.map((item) => item.label).join(' · ')}
                                </span>
                                <span className="tpr-font-mono-num text-[11.5px] font-semibold text-[var(--tpr-success)]">
                                  +{totalAddedLines}
                                </span>
                                <span className="tpr-font-mono-num text-[11.5px] font-semibold text-[var(--tpr-danger-fg)]">
                                  -{totalRemovedLines}
                                </span>
                              </div>
                              <svg
                                className="tpr-disclosure-chevron h-4 w-4 shrink-0 text-[var(--tpr-muted)]"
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
                            </summary>
                            <div className="flex flex-col gap-3.5 p-3.5">
                              {fieldDiffs.map((item) => (
                                <div key={item.field} className="flex flex-col gap-1.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                                    <span className="font-semibold text-[var(--tpr-fg)]">
                                      {item.label}
                                      <span className="tpr-font-mono-num ml-1.5 font-normal text-[var(--tpr-muted)]">
                                        {item.field}
                                      </span>
                                    </span>
                                    <div className="flex items-center gap-2">
                                      <span className="tpr-font-mono-num text-[var(--tpr-danger-fg)]">
                                        本库 -{item.diff.removed}
                                      </span>
                                      <span className="tpr-font-mono-num text-[var(--tpr-success)]">
                                        对方 +{item.diff.added}
                                      </span>
                                    </div>
                                  </div>
                                  {item.diff.truncated ? (
                                    <div className="text-[11.5px] text-[var(--tpr-muted)]">
                                      文本差异较大，已按整段变更简化展示。
                                    </div>
                                  ) : null}
                                  <div className="tpr-diff-code">
                                    {item.diff.hunks.map((hunk, hunkIdx) => (
                                      <div
                                        // biome-ignore lint/suspicious/noArrayIndexKey: hunk 顺序固定
                                        key={`${item.field}-hunk-${hunkIdx}`}
                                      >
                                        <div className="tpr-diff-hunk-head">
                                          本库第 {hunk.baseStart} 行（{hunk.baseCount} 行） · 对方第{' '}
                                          {hunk.incomingStart} 行（{hunk.incomingCount} 行）
                                        </div>
                                        {hunk.lines.map((line, lineIdx) => (
                                          <div
                                            // biome-ignore lint/suspicious/noArrayIndexKey: 差异行顺序固定
                                            key={`${item.field}-${hunkIdx}-${lineIdx}`}
                                            className={`tpr-diff-row ${
                                              line.kind === 'removed'
                                                ? 'is-removed'
                                                : line.kind === 'added'
                                                  ? 'is-added'
                                                  : ''
                                            }`}
                                          >
                                            <span className="tpr-diff-ln">
                                              {line.baseLine ?? ''}
                                            </span>
                                            <span className="tpr-diff-ln">
                                              {line.incomingLine ?? ''}
                                            </span>
                                            <span className="tpr-diff-sign">
                                              {line.kind === 'removed'
                                                ? '-'
                                                : line.kind === 'added'
                                                  ? '+'
                                                  : ' '}
                                            </span>
                                            <span>{line.text || ' '}</span>
                                          </div>
                                        ))}
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </details>
                        );
                      })()}

                      {/* Decision Toggle Buttons */}
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--tpr-border-soft)] pt-3">
                        <span className="text-[12px] text-[var(--tpr-muted)]">
                          {isImage
                            ? '二进制图片无法自动合并，请明确点击选择保留哪一侧文件。'
                            : '未手动选择时将默认保留本地版本。'}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            aria-pressed={effective === 'keep-base'}
                            onClick={() => {
                              setDecisions((prev) => ({
                                ...prev,
                                [conflict.conflictId]: 'keep-base',
                              }));
                              setSubmitWarn(false);
                            }}
                            className={`tpr-decision-btn ${
                              explicit === 'keep-base'
                                ? 'is-explicit-local'
                                : explicit === undefined && !isImage
                                  ? 'is-default-selected'
                                  : ''
                            }`}
                          >
                            <svg
                              className="h-3.5 w-3.5 shrink-0"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              {effective === 'keep-base' ? (
                                <polyline points="20 6 9 17 4 12" />
                              ) : (
                                <circle cx="12" cy="12" r="9" />
                              )}
                            </svg>
                            <span>
                              {isImage ? '保留本地图片' : `保留本地（${conflict.baseLabel}）`}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            aria-pressed={effective === 'take-incoming'}
                            onClick={() => {
                              setDecisions((prev) => ({
                                ...prev,
                                [conflict.conflictId]: 'take-incoming',
                              }));
                              setSubmitWarn(false);
                            }}
                            className={`tpr-decision-btn ${
                              explicit === 'take-incoming' ? 'is-explicit-incoming' : ''
                            }`}
                          >
                            <svg
                              className="h-3.5 w-3.5 shrink-0"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              {effective === 'take-incoming' ? (
                                <polyline points="20 6 9 17 4 12" />
                              ) : (
                                <circle cx="12" cy="12" r="9" />
                              )}
                            </svg>
                            <span>用对方（{conflict.incomingLabel}）</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="tpr-paper-card p-5 text-[13.5px] text-[var(--tpr-muted)]">
                没有冲突，按时间戳合并即可。
              </div>
            )}
          </section>

          {/* 3.5 Prominent Suspected Duplicate Articles / Series Warning & Skip Controls */}
          {contentDuplicates.length > 0 ? (
            <section
              className="tpr-paper-card flex flex-col gap-4 border-[var(--tpr-warn-border)] p-5"
              aria-labelledby="content-duplicates-heading"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--tpr-border-soft)] pb-3.5">
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="tpr-coll-badge tpr-coll-badge--warn">疑似同文不同 ID</span>
                    <h2
                      id="content-duplicates-heading"
                      className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]"
                    >
                      疑似重复的文章与系列（{contentDuplicates.length} 组）
                    </h2>
                    {totalSkippedDuplicates > 0 ? (
                      <span className="tpr-coll-badge tpr-coll-badge--success tpr-font-mono-num">
                        已勾选跳过 {totalSkippedDuplicates} 项
                      </span>
                    ) : null}
                  </div>
                  <p className="m-0 text-[13px] text-[var(--tpr-fg-2)]">
                    以下条目 ID
                    不同，但标题、原出处或正文哈希一致。勾选「跳过导入该疑似重复项」后，对应的新增条目将不会写入目标库。
                  </p>
                </div>
                {totalSkippableDuplicates > 0 ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setSkippedArticleIds(new Set(skippableArticleIds));
                        setSkippedSeriesIds(new Set(skippableSeriesIds));
                      }}
                      className="tpr-btn-ghost min-h-[32px] text-[12.5px]"
                    >
                      全部跳过新增项
                    </button>
                    <button
                      type="button"
                      disabled={busy || totalSkippedDuplicates === 0}
                      onClick={() => {
                        setSkippedArticleIds(new Set());
                        setSkippedSeriesIds(new Set());
                      }}
                      className="tpr-btn-ghost min-h-[32px] text-[12.5px]"
                    >
                      取消全部跳过
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-col gap-3">
                {contentDuplicates.map((item) => {
                  const isArticle = item.collection === 'articles';
                  const baseIds = item.baseIds ?? [];
                  const incomingOnlyIds = item.incomingOnlyIds ?? [];
                  return (
                    <div
                      key={`${item.collection}-${item.ids.join(',')}`}
                      className="rounded-xl border border-[var(--tpr-warn-border)] bg-[var(--tpr-bg)] p-4"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="tpr-coll-badge tpr-coll-badge--warn">
                          {duplicateCollectionLabel(item.collection)}
                        </span>
                        {(item.reasons ?? []).map((reason) => (
                          <span key={reason} className="tpr-field-pill">
                            {duplicateReasonLabel(reason)}
                          </span>
                        ))}
                        <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                          匹配特征：{item.normalizedName}
                        </span>
                      </div>

                      {baseIds.length > 0 ? (
                        <div className="mt-2.5 flex flex-col gap-1">
                          <div className="text-[11.5px] font-semibold text-[var(--tpr-muted)]">
                            本地书库已有：
                          </div>
                          {baseIds.map((id) => (
                            <div
                              key={id}
                              className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--tpr-fg)]"
                            >
                              <span className="font-medium">{item.labels?.[id] ?? id}</span>
                              <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                                {id}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {incomingOnlyIds.length > 0 ? (
                        <div className="mt-3 flex flex-col gap-2 border-t border-[var(--tpr-border-soft)] pt-2.5">
                          <div className="text-[11.5px] font-semibold text-[var(--tpr-accent-text)]">
                            待合并包新增（可勾选跳过导入）：
                          </div>
                          {incomingOnlyIds.map((id) => {
                            const checked = isArticle
                              ? skippedArticleIds.has(id)
                              : skippedSeriesIds.has(id);
                            return (
                              <label
                                key={id}
                                className="flex cursor-pointer flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3 py-2"
                              >
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={busy}
                                    onChange={() =>
                                      isArticle ? toggleSkipArticle(id) : toggleSkipSeries(id)
                                    }
                                    className="tpr-checkbox"
                                  />
                                  <div className="min-w-0">
                                    <div className="text-[13.5px] font-medium text-[var(--tpr-fg)]">
                                      {item.labels?.[id] ?? id}
                                    </div>
                                    <div className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
                                      {id}
                                    </div>
                                  </div>
                                </div>
                                <span
                                  className={`tpr-coll-badge ${
                                    checked ? 'tpr-coll-badge--success' : ''
                                  }`}
                                >
                                  {checked ? '已勾选：跳过导入' : '跳过导入该疑似重复项'}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="tpr-font-mono-num mt-2 text-[12px] text-[var(--tpr-muted)]">
                          关联 ID：{item.ids.join('、')}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* 4. Collapsible Auxiliary Checks */}
          <section className="flex flex-col gap-3" aria-label="辅助检查与提醒">
            <details
              open={metadataDuplicates.length > 0}
              className="tpr-paper-card tpr-details overflow-hidden"
            >
              <summary className="flex select-none items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                    疑似重复作者与标签
                  </span>
                  <span className="tpr-field-pill">
                    possibleDuplicates · {metadataDuplicates.length}
                  </span>
                </div>
                <svg
                  className="tpr-disclosure-chevron h-4 w-4 text-[var(--tpr-muted)]"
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
              </summary>
              <div className="p-5 text-[13.5px]">
                {metadataDuplicates.length > 0 ? (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {metadataDuplicates.map((item) => (
                      <div
                        key={`${item.collection}-${item.normalizedName}-${item.ids.join(',')}`}
                        className="rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5"
                      >
                        <div className="flex items-center gap-2">
                          <span className="tpr-coll-badge">
                            {duplicateCollectionLabel(item.collection)}
                          </span>
                          <span className="font-medium text-[var(--tpr-fg)]">
                            {item.normalizedName}
                          </span>
                        </div>
                        <div className="tpr-font-mono-num mt-1 text-[12px] text-[var(--tpr-muted)]">
                          {item.ids.join('、')}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="m-0 text-[var(--tpr-muted)]">没有按名称撞车的作者或标签。</p>
                )}
              </div>
            </details>

            <details
              open={(report?.dangling.length ?? 0) > 0}
              className="tpr-paper-card tpr-details overflow-hidden"
            >
              <summary className="flex select-none items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className="text-[14px] font-semibold text-[var(--tpr-fg)]">悬空引用</span>
                  <span className="tpr-field-pill">dangling · {report?.dangling.length ?? 0}</span>
                </div>
                <svg
                  className="tpr-disclosure-chevron h-4 w-4 text-[var(--tpr-muted)]"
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
              </summary>
              <div className="p-5 text-[13.5px] text-[var(--tpr-fg-2)]">
                {report && report.dangling.length > 0 ? (
                  <ul className="m-0 flex max-h-48 flex-col gap-2 overflow-auto pl-0">
                    {report.dangling.map((issue, index) => (
                      <li
                        // biome-ignore lint/suspicious/noArrayIndexKey: 悬空引用可能重复
                        key={`${issue.code}-${issue.entityId ?? ''}-${index}`}
                        className="flex list-none items-start gap-2.5"
                      >
                        <span className="tpr-coll-badge tpr-coll-badge--warn mt-0.5 shrink-0">
                          悬空引用
                        </span>
                        <span>{issue.message}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 text-[var(--tpr-muted)]">所有引用都能解析。</p>
                )}
              </div>
            </details>
          </section>

          {/* 5. Bottom Merge Commit Action Bar */}
          <div className="tpr-paper-card flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex min-w-0 flex-col gap-1">
              <div className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                {totalConflicts === 0
                  ? `准备就绪：将新增 ${Math.max(0, totalAdded - totalSkippedDuplicates)} 项、自动更新 ${totalUpdated} 项`
                  : `共 ${totalConflicts} 项冲突（${incomingChosenCount} 项采用对方，${
                      totalConflicts - incomingChosenCount
                    } 项保留本地）`}
                {totalSkippedDuplicates > 0
                  ? ` · 跳过 ${totalSkippedDuplicates} 项疑似重复新增`
                  : ''}
              </div>
              <div className="flex items-center gap-1.5 text-[12.5px] text-[var(--tpr-muted)]">
                <svg
                  className="h-3.5 w-3.5 shrink-0 text-[var(--tpr-success)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="11" width="18" height="11" rx="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                <span>提交使用原子事务，中途失败自动回滚，不留半成品。</span>
              </div>
              {submitWarn && pendingImageConflicts.length > 0 ? (
                <div className="mt-1 text-[12.5px] font-medium text-[var(--tpr-danger-fg)]">
                  请先为「图片字节不同」的冲突项显式选择保留本地或采用导入，再确认应用合并。
                </div>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void cancel()}
                className="tpr-btn-ghost min-h-[40px] px-4"
              >
                取消合并（丢弃临时预览）
              </button>
              <button
                ref={applyBtnRef}
                type="button"
                disabled={busy}
                onClick={handleRequestApply}
                className="tpr-btn-primary"
              >
                <svg
                  className="h-4 w-4 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                <span>确认并应用合并</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Solid Paper Confirmation Dialog before Merge Overwrite (DESIGN.md §4.12) */}
      {confirmOpen && report ? (
        <div className="tpr-dialog-backdrop" role="presentation">
          <button
            type="button"
            tabIndex={-1}
            aria-label="关闭确认弹窗"
            disabled={busy}
            onClick={closeConfirm}
            className="fixed inset-0 cursor-default border-0 bg-transparent p-0"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="merge-confirm-title"
            className="tpr-paper-dialog relative z-10 max-w-[460px]"
          >
            <div className="tpr-paper-dialog-head">
              <h2 id="merge-confirm-title" className="tpr-paper-dialog-title">
                确认应用合并并写入本地书库？
              </h2>
              <button
                type="button"
                disabled={busy}
                onClick={closeConfirm}
                className="tpr-paper-dialog-close"
                aria-label="关闭确认弹窗"
              >
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>
            <div className="tpr-paper-dialog-body">
              <p className="m-0">
                本次合并将把《{report.incoming.name}》合入《{report.base.name}》，写入新增{' '}
                {Math.max(0, totalAdded - totalSkippedDuplicates)} 项、自动更新 {totalUpdated}{' '}
                项，并对 {incomingChosenCount} 项冲突采用导入包版本覆盖本地记录
                {totalSkippedDuplicates > 0
                  ? `，同时跳过 ${totalSkippedDuplicates} 项已勾选的疑似重复新增条目`
                  : ''}
                。确认后将通过原子事务提交，写入期间请勿关闭应用。
              </p>
              <div className="tpr-paper-dialog-note">
                已选「采用导入包」的条目将覆盖本地同 ID
                记录；若需保留旧版本，建议先在「导出数据库」备份当前书库。
              </div>
            </div>
            <div className="tpr-paper-dialog-foot">
              <button
                type="button"
                disabled={busy}
                onClick={closeConfirm}
                className="tpr-paper-dialog-btn"
              >
                返回核对
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void apply()}
                className="tpr-paper-dialog-btn tpr-paper-dialog-btn--primary"
              >
                {busy ? '正在写入…' : '确认写入合并'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
