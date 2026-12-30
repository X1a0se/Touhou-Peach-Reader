import {
  applyConflicts,
  buildConflictTextDiffs,
  type CollectionKey,
  type DBSnapshot,
  type Decision,
  type MergePreview,
  type ProgressUpdate,
} from '@tpr/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useServices } from '../context.js';
import { imageSource } from '../lib/images.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { mergeReceiptText } from '../library/receipt.js';
import { pickTprFile, readFileBytes, stageTprFile } from '../platform/files.js';
import { isTauri } from '../platform/index.js';
import {
  buildConflictSideSummary,
  COLLECTIONS,
  type ConflictSideSummary,
  collectionLabel,
  conflictReason,
  duplicateCollectionLabel,
  duplicateReasonLabel,
  formatFileSize,
  groupDiffIntoReadableBlocks,
  humanFieldLabels,
  wordDeltaLabel,
} from './merge/helpers.js';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function collectDefaultSkippedDuplicates(preview: MergePreview): {
  articleIds: Set<string>;
  seriesIds: Set<string>;
} {
  const articleIds = new Set<string>();
  const seriesIds = new Set<string>();
  for (const item of preview.result.report.possibleDuplicates ?? []) {
    if (item.defaultSkip !== true) continue;
    if (item.collection === 'articles') {
      for (const id of item.incomingOnlyIds ?? []) articleIds.add(id);
    } else if (item.collection === 'series') {
      for (const id of item.incomingOnlyIds ?? []) seriesIds.add(id);
    }
  }
  return { articleIds, seriesIds };
}

function ConflictSideCard({
  heading,
  headingTone,
  chosenClass,
  summary,
  previewSlot,
}: {
  heading: string;
  headingTone: 'local' | 'incoming';
  chosenClass: string;
  summary: ConflictSideSummary;
  previewSlot?: React.ReactNode;
}) {
  return (
    <div className={`tpr-diff-side flex flex-col gap-2 ${chosenClass}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={`text-[12px] font-semibold ${
            headingTone === 'incoming' ? 'text-[var(--tpr-accent-text)]' : 'text-[var(--tpr-muted)]'
          }`}
        >
          {heading}
        </span>
        <span className="tpr-font-mono-num text-[11.5px] text-[var(--tpr-muted)]">
          修改于 {summary.updatedAt}
        </span>
      </div>

      <div className="text-[14.5px] font-semibold leading-snug text-[var(--tpr-fg)]">
        {summary.title}
      </div>

      {previewSlot}

      {summary.wordCountLabel || summary.statusLabel || summary.fileSizeLabel ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--tpr-fg-2)]">
          {summary.statusLabel ? (
            <span className="tpr-field-pill">{summary.statusLabel}</span>
          ) : null}
          {summary.wordCountLabel ? (
            <span className="tpr-field-pill tpr-font-mono-num">{summary.wordCountLabel}</span>
          ) : null}
          {summary.fileSizeLabel ? (
            <span className="tpr-field-pill tpr-font-mono-num">{summary.fileSizeLabel}</span>
          ) : null}
        </div>
      ) : null}

      {summary.creators ? (
        <div className="text-[12.5px] text-[var(--tpr-fg-2)]">{summary.creators}</div>
      ) : null}

      {summary.seriesName ? (
        <div className="text-[12.5px] text-[var(--tpr-accent-text)]">{summary.seriesName}</div>
      ) : null}

      {summary.metaNote ? (
        <div className="text-[12.5px] text-[var(--tpr-fg-2)]">{summary.metaNote}</div>
      ) : null}

      {summary.tags && summary.tags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {summary.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-full border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-2 py-0.5 text-[11.5px] text-[var(--tpr-fg-2)]"
            >
              #{tag}
            </span>
          ))}
          {summary.extraTagCount && summary.extraTagCount > 0 ? (
            <span className="text-[11.5px] text-[var(--tpr-muted)]">
              等 +{summary.extraTagCount} 个标签
            </span>
          ) : null}
        </div>
      ) : null}

      {summary.summary ? (
        <p className="tpr-clamp-2 m-0 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]">
          {summary.summary}
        </p>
      ) : null}
    </div>
  );
}

function MergeImageThumb({
  src,
  alt,
  fallbackSize,
}: {
  src: string | null;
  alt: string;
  fallbackSize?: string | null;
}) {
  const [meta, setMeta] = useState<{
    src: string | null;
    dims: { w: number; h: number } | null;
    failed: boolean;
  }>({ src, dims: null, failed: false });

  const dims = meta.src === src ? meta.dims : null;
  const failed = meta.src === src ? meta.failed : false;

  return (
    <div className="tpr-merge-img-box">
      {src && !failed ? (
        <img
          src={src}
          alt={alt}
          onLoad={(event) => {
            const el = event.currentTarget;
            if (el.naturalWidth > 0 && el.naturalHeight > 0) {
              setMeta({ src, dims: { w: el.naturalWidth, h: el.naturalHeight }, failed: false });
            }
          }}
          onError={() => setMeta({ src, dims: null, failed: true })}
          className="max-h-[168px] max-w-full rounded-md object-contain"
        />
      ) : (
        <div className="flex h-[110px] w-full items-center justify-center text-[12px] text-[var(--tpr-muted)]">
          暂无可预览图片
        </div>
      )}
      {dims || fallbackSize ? (
        <div className="tpr-font-mono-num mt-1.5 flex flex-wrap items-center justify-center gap-2 text-[11.5px] text-[var(--tpr-muted)]">
          {dims ? (
            <span>
              {dims.w} × {dims.h} px
            </span>
          ) : null}
          {fallbackSize ? <span>{fallbackSize}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

function IncomingMergeImageThumb({
  filePath,
  alt,
  mime,
}: {
  filePath: string | undefined;
  alt: string;
  mime?: string;
}) {
  const services = useServices();
  const [url, setUrl] = useState<string | null>(null);
  const [byteSize, setByteSize] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (!filePath) {
      setUrl(null);
      setByteSize(undefined);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;

    void services.platform.fs
      .stat(filePath)
      .then((st) => {
        if (!cancelled) setByteSize(st.size);
      })
      .catch(() => undefined);

    if (services.platform.assets.kind === 'asset-protocol') {
      setUrl(services.platform.assets.toUrl(filePath));
    } else {
      void services.platform.fs
        .readBytes(filePath)
        .then((bytes) => {
          if (cancelled) return;
          setByteSize(bytes.byteLength);
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          objectUrl = URL.createObjectURL(
            new Blob([copy], { type: mime ?? 'application/octet-stream' }),
          );
          setUrl(objectUrl);
        })
        .catch(() => {
          if (!cancelled) setUrl(null);
        });
    }

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [filePath, mime, services.platform]);

  return <MergeImageThumb src={url} alt={alt} fallbackSize={formatFileSize(byteSize)} />;
}

export function MergePage() {
  const services = useServices();
  const library = useLibraryContext();
  const location = useLocation();
  const navigate = useNavigate();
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
  const fileInput = useRef<HTMLInputElement | null>(null);
  const applyBtnRef = useRef<HTMLButtonElement | null>(null);
  const conflictRefs = useRef<Record<string, HTMLElement | null>>({});
  const previewRef = useRef<MergePreview | null>(null);
  previewRef.current = preview;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const updateProgress = (next: ProgressUpdate | null) => {
    setProgress(next);
    library.reportProgress(next);
  };

  useEffect(() => {
    return () => {
      library.reportProgress(null);
      const pending = previewRef.current;
      if (pending) {
        previewRef.current = null;
        void services.merge.discard(pending).catch(() => undefined);
      }
    };
  }, [library.reportProgress, services.merge]);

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

  const applyPreparedPreview = (next: MergePreview) => {
    const defaults = collectDefaultSkippedDuplicates(next);
    setPreview(next);
    setDecisions({});
    setSkippedArticleIds(defaults.articleIds);
    setSkippedSeriesIds(defaults.seriesIds);
  };

  const prepareFrom = async (path: string) => {
    setError(null);
    setBusy(true);
    updateProgress(null);
    setSubmitWarn(false);
    setAppliedSummary(null);
    let staged: string | null = null;
    try {
      const prev = previewRef.current;
      if (prev) {
        previewRef.current = null;
        await services.merge.discard(prev);
      }
      setPreview(null);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
      staged = await stageTprFile(path);
      const next = await services.merge.prepare(staged, { onProgress: updateProgress });
      applyPreparedPreview(next);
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

  const prepareStaged = async (stagedPath: string, cleanupAfter: boolean) => {
    setError(null);
    setBusy(true);
    updateProgress(null);
    setSubmitWarn(false);
    setAppliedSummary(null);
    try {
      const prev = previewRef.current;
      if (prev) {
        previewRef.current = null;
        await services.merge.discard(prev);
      }
      setPreview(null);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
      const next = await services.merge.prepare(stagedPath, { onProgress: updateProgress });
      applyPreparedPreview(next);
    } catch (cause) {
      setPreview(null);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
      setError(describe(cause));
    } finally {
      if (cleanupAfter) {
        await services.platform.fs.remove(stagedPath).catch(() => undefined);
      }
      updateProgress(null);
      setBusy(false);
    }
  };

  const prepareStagedRef = useRef(prepareStaged);
  prepareStagedRef.current = prepareStaged;

  // 支持从数据库更新弹窗「下载并进入合并」直接带入已下载好的 .tpr 暂存路径
  useEffect(() => {
    const state = location.state as {
      incomingZipPath?: string;
      cleanupIncomingZip?: boolean;
    } | null;
    const incomingPath = state?.incomingZipPath;
    if (!incomingPath) return;
    void navigate(location.pathname, { replace: true, state: null });
    void prepareStagedRef.current(incomingPath, state.cleanupIncomingZip !== false);
  }, [location.pathname, location.state, navigate]);

  const prepareFromRef = useRef(prepareFrom);
  prepareFromRef.current = prepareFrom;

  // 合并页挂载期间接管 Tauri 原生拖拽，防止全局监听器误触发整库覆盖导入
  useEffect(() => {
    return library.registerDropHandler((paths) => {
      const first = paths[0];
      if (!first || busyRef.current) return;
      void prepareFromRef.current(first);
    });
  }, [library.registerDropHandler]);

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
      staged = services.platform.paths.join(
        services.platform.paths.dataDir,
        'imports',
        `merge-input-${Date.now()}.tpr`,
      );
      await services.platform.fs.writeBytes(staged, await readFileBytes(file));
      const next = await services.merge.prepare(staged, { onProgress: updateProgress });
      applyPreparedPreview(next);
    } catch (cause) {
      setPreview(null);
      setDecisions({});
      setSkippedArticleIds(new Set());
      setSkippedSeriesIds(new Set());
      setError(describe(cause));
    } finally {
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
      previewRef.current = null;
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
  const liveApplied = useMemo(() => {
    if (!preview) return null;
    try {
      return applyConflicts(preview.draft, decisions, {
        skipIncoming: {
          articleIds: skippedArticleIds,
          seriesIds: skippedSeriesIds,
        },
      });
    } catch {
      return null;
    }
  }, [preview, decisions, skippedArticleIds, skippedSeriesIds]);
  const liveReport = liveApplied?.report ?? report;
  const liveWarnings = useMemo(() => {
    const out: string[] = [];
    for (const msg of [...(report?.warnings ?? []), ...(liveReport?.warnings ?? [])]) {
      if (!out.includes(msg)) out.push(msg);
    }
    return out;
  }, [report?.warnings, liveReport?.warnings]);
  const loadedDir = services.library.current()?.dir;

  const conflictsByCollection = new Map<CollectionKey, number>();
  for (const c of report?.conflicts ?? []) {
    conflictsByCollection.set(c.collection, (conflictsByCollection.get(c.collection) ?? 0) + 1);
  }
  const totalAdded = liveReport
    ? COLLECTIONS.reduce((sum, { key }) => sum + (liveReport.added[key] ?? 0), 0)
    : 0;
  const totalUpdated = liveReport
    ? COLLECTIONS.reduce((sum, { key }) => sum + (liveReport.updated[key] ?? 0), 0)
    : 0;
  const totalKept = liveReport
    ? COLLECTIONS.reduce((sum, { key }) => sum + (liveReport.kept[key] ?? 0), 0)
    : 0;
  const totalConflicts = report?.conflicts.length ?? 0;
  const explicitCount = report
    ? report.conflicts.filter((c) => decisions[c.conflictId] !== undefined).length
    : 0;
  const incomingChosenCount = report
    ? report.conflicts.filter((c) => decisions[c.conflictId] === 'take-incoming').length
    : 0;
  const keepLocalCount = totalConflicts - incomingChosenCount;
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
  const effectiveAdded = totalAdded;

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
    <div className="flex flex-col gap-5">
      {/* Simplified Header + 3-Step Flow Indicator */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="tpr-font-display m-0 text-[26px] leading-[1.3] font-bold text-[var(--tpr-fg)]">
          合并数据库
        </h1>

        <nav
          aria-label="合并步骤"
          className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--tpr-border)] bg-[var(--tpr-surface)] p-1.5"
        >
          <div className={`tpr-step-node ${preview || appliedSummary ? 'is-done' : 'is-active'}`}>
            <span className="tpr-step-num">1</span>
            <span>选择待合并书库</span>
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
            <span>核对变动与冲突</span>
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
            <span>确认写入书库</span>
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
              预览阶段绝不会改动你的当前书库，随时可以取消。
            </strong>
            只有在你点「确认写入」后才会开始合并；即使中途出错也会自动恢复原状，也不会改动原 .tpr
            文件。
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
              <div className="tpr-font-display text-[17px] font-bold">合并已完成并写入书库</div>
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
                选择待合并的 .tpr 书库包
              </h2>
              <p className="mt-1.5 mb-0 text-[13.5px] text-[var(--tpr-fg-2)]">
                自动比对两份书库：新文章会补充进来，较新的修改会自动更新，有分歧的地方会交给你逐条决定。
              </p>
            </div>
            {library.snapshot ? (
              <span className="tpr-coll-badge">
                当前书库：《{library.snapshot.manifest.name}》 {library.snapshot.manifest.version}
              </span>
            ) : null}
          </div>

          {/* biome-ignore lint/a11y/useSemanticElements: DropZone 内部含触发按钮且支持拖拽与键盘激活 */}
          <div
            role="button"
            tabIndex={busy ? -1 : 0}
            aria-label="拖入或选择待合并的 .tpr 书库包"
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
                合并前会先展示清晰的变化清单，确认后才会写入当前书库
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
                1. 自动补充新内容
              </div>
              <p className="mt-1 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                导入包里独有的文章、系列、作者、标签与插图会自动加入本地书库。
              </p>
            </div>
            <div className="rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5">
              <div className="text-[13px] font-semibold text-[var(--tpr-fg)]">
                2. 较新版本自动更新
              </div>
              <p className="mt-1 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                同一篇作品如果一方明显更新，系统会自动保留更新的版本，减少重复操作。
              </p>
            </div>
            <div className="rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5">
              <div className="text-[13px] font-semibold text-[var(--tpr-fg)]">
                3. 分歧项由你亲自决定
              </div>
              <p className="mt-1 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
                无法判断新旧的条目、不同画面的图片，以及疑似重复的文章，都会清楚列出让你选择。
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
                  合并方向
                </h2>
                <span className="text-[12.5px] text-[var(--tpr-muted)]">
                  预览已就绪，尚未写入本地书库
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
                  <span className="text-[12px] font-semibold text-[var(--tpr-muted)]">
                    当前本地书库（保留为基准）
                  </span>
                  <span className="tpr-field-pill">{report?.base.version ?? '—'}</span>
                </div>
                <div className="tpr-font-display text-[18px] font-bold text-[var(--tpr-fg)]">
                  《{report?.base.name}》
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
                  <span className="text-[12px] font-semibold text-[var(--tpr-accent-text)]">
                    待合并的导入包
                  </span>
                  <span className="tpr-field-pill border-[var(--tpr-accent-border)] text-[var(--tpr-accent-text)]">
                    {report?.incoming.version ?? '—'}
                  </span>
                </div>
                <div className="tpr-font-display text-[18px] font-bold text-[var(--tpr-fg)]">
                  《{report?.incoming.name}》
                </div>
              </div>
            </div>
          </div>

          {/* 2. Change Summary Table */}
          <section className="tpr-paper-card overflow-hidden" aria-labelledby="stats-table-heading">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] px-5 py-3.5">
              <h2
                id="stats-table-heading"
                className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]"
              >
                本次合并变更概览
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
                  需确认冲突 {totalConflicts}
                </span>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="tpr-stats-table">
                <thead>
                  <tr>
                    <th scope="col">内容分类</th>
                    <th scope="col" className="is-num">
                      将新增
                    </th>
                    <th scope="col" className="is-num">
                      自动更新（对方更新）
                    </th>
                    <th scope="col" className="is-num">
                      保持不变
                    </th>
                    <th scope="col" className="is-num">
                      冲突（需确认）
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {COLLECTIONS.map(({ key, label }) => {
                    const added = liveReport?.added[key] ?? 0;
                    const updated = liveReport?.updated[key] ?? 0;
                    const kept = liveReport?.kept[key] ?? 0;
                    const conflicts = conflictsByCollection.get(key) ?? 0;
                    return (
                      <tr key={key}>
                        <td className="font-medium">{label}</td>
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
                    需要你选择的冲突（{totalConflicts}）
                  </h2>
                  {totalConflicts > 0 ? (
                    hasImageConflict ? (
                      pendingImageConflicts.length > 0 ? (
                        <span className="tpr-coll-badge tpr-coll-badge--warn tpr-font-mono-num">
                          还有 {pendingImageConflicts.length} 处图片冲突待选择
                        </span>
                      ) : (
                        <span className="tpr-coll-badge tpr-coll-badge--success tpr-font-mono-num">
                          全部图片冲突已选好
                        </span>
                      )
                    ) : (
                      <span className="tpr-coll-badge tpr-coll-badge--warn tpr-font-mono-num">
                        已手动确认 {explicitCount} / {totalConflicts}
                      </span>
                    )
                  ) : null}
                </div>
                <p className="mt-1 mb-0 text-[13px] text-[var(--tpr-muted)]">
                  默认会保留你本地的版本；只有当你选择「采用导入包」时，才会用对方版本替换本地对应内容。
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
                    全部采用导入包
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

                  const baseEntity = preview.draft.baseValues.get(conflict.conflictId);
                  const incomingEntity = preview.draft.resolutions.get(conflict.conflictId)?.value;
                  const baseContent =
                    conflict.collection === 'articles'
                      ? preview.baseContents?.get(conflict.id)
                      : undefined;
                  const incomingContent =
                    conflict.collection === 'articles'
                      ? preview.contents.get(conflict.id)
                      : undefined;

                  const baseSummary = buildConflictSideSummary({
                    collection: conflict.collection,
                    fallbackLabel: conflict.baseLabel,
                    updatedAt: conflict.baseUpdatedAt,
                    entity: baseEntity,
                    snapshot: library.snapshot,
                    markdown: baseContent,
                    fileSizeBytes: isImage ? preview.baseImageSizes?.get(conflict.id) : undefined,
                  });
                  const incomingSummary = buildConflictSideSummary({
                    collection: conflict.collection,
                    fallbackLabel: conflict.incomingLabel,
                    updatedAt: conflict.incomingUpdatedAt,
                    entity: incomingEntity,
                    snapshot: preview.snapshot,
                    markdown: incomingContent,
                  });

                  const baseImg =
                    isImage && baseEntity
                      ? (baseEntity as Partial<DBSnapshot['images'][number]>)
                      : undefined;
                  const localImgUrl =
                    isImage && loadedDir && baseImg?.id && baseImg?.file
                      ? imageSource(services.platform, loadedDir, {
                          id: baseImg.id,
                          file: baseImg.file,
                        })
                      : null;
                  const incomingImgRel = isImage
                    ? preview.imageFiles.get(conflict.id)?.file
                    : undefined;
                  const incomingImgFile = incomingImgRel
                    ? services.platform.paths.join(preview.dir, incomingImgRel)
                    : undefined;

                  const diffLabels = humanFieldLabels(conflict.fields);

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
                            <span className="tpr-font-display text-[16.5px] font-bold text-[var(--tpr-fg)]">
                              {baseSummary.title}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="mr-0.5 text-[12px] text-[var(--tpr-muted)]">
                              不同之处：
                            </span>
                            {diffLabels.map((label) => (
                              <span key={label} className="tpr-field-pill">
                                {label}
                              </span>
                            ))}
                          </div>
                        </div>
                        <div className="shrink-0">
                          {needsAction ? (
                            <span className="tpr-coll-badge tpr-coll-badge--warn">请先选择</span>
                          ) : explicit !== undefined ? (
                            <span className="tpr-coll-badge tpr-coll-badge--success">
                              已选 · {explicit === 'keep-base' ? '保留本地' : '采用导入包'}
                            </span>
                          ) : (
                            <span className="tpr-coll-badge">默认 · 保留本地</span>
                          )}
                        </div>
                      </div>

                      <p className="m-0 text-[13px] text-[var(--tpr-fg-2)]">
                        {conflictReason(conflict.kind)}
                      </p>

                      {/* Side-by-side readable comparison */}
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <ConflictSideCard
                          heading="本地版本"
                          headingTone="local"
                          chosenClass={effective === 'keep-base' ? 'is-chosen-local' : ''}
                          summary={baseSummary}
                          previewSlot={
                            isImage ? (
                              <MergeImageThumb
                                src={localImgUrl}
                                alt={`本地图片：${baseSummary.title}`}
                                fallbackSize={baseSummary.fileSizeLabel ?? null}
                              />
                            ) : undefined
                          }
                        />
                        <ConflictSideCard
                          heading="导入包版本"
                          headingTone="incoming"
                          chosenClass={effective === 'take-incoming' ? 'is-chosen-incoming' : ''}
                          summary={incomingSummary}
                          previewSlot={
                            isImage ? (
                              <IncomingMergeImageThumb
                                filePath={incomingImgFile}
                                alt={`导入包图片：${incomingSummary.title}`}
                              />
                            ) : undefined
                          }
                        />
                      </div>

                      {/* Collapsible Reader-Friendly Paragraph Diff Panel */}
                      {(() => {
                        if (isImage || !preview) return null;
                        const fieldDiffs = buildConflictTextDiffs(
                          conflict,
                          baseEntity,
                          incomingEntity,
                          conflict.collection === 'articles'
                            ? { baseContent, incomingContent }
                            : undefined,
                        );
                        if (fieldDiffs.length === 0) return null;
                        const bodyDelta =
                          conflict.collection === 'articles'
                            ? wordDeltaLabel(baseContent, incomingContent)
                            : null;
                        return (
                          <details className="tpr-details tpr-diff-panel">
                            <summary>
                              <div className="flex flex-wrap items-center gap-2">
                                <span>查看正文与文字差异</span>
                                <span className="tpr-field-pill">
                                  {fieldDiffs.map((item) => item.label).join(' · ')}
                                </span>
                                {bodyDelta ? (
                                  <span className="text-[12px] text-[var(--tpr-muted)]">
                                    {bodyDelta}
                                  </span>
                                ) : null}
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
                            <div className="flex flex-col gap-4 p-3.5">
                              <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--tpr-muted)]">
                                <span className="inline-flex items-center gap-1.5">
                                  <span className="tpr-diff-legend-dot is-local" />
                                  仅本地有（选“采用导入包”时会被替换）
                                </span>
                                <span className="inline-flex items-center gap-1.5">
                                  <span className="tpr-diff-legend-dot is-incoming" />
                                  仅导入包有（选“采用导入包”时会写入）
                                </span>
                              </div>
                              {fieldDiffs.map((item) => {
                                const hunks = groupDiffIntoReadableBlocks(item.diff);
                                const delta =
                                  item.field === 'content'
                                    ? wordDeltaLabel(baseContent, incomingContent)
                                    : null;
                                return (
                                  <div key={item.field} className="flex flex-col gap-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                                      <span className="font-semibold text-[var(--tpr-fg)]">
                                        {item.label}差异
                                      </span>
                                      {delta ? (
                                        <span className="text-[12px] text-[var(--tpr-muted)]">
                                          {delta}
                                        </span>
                                      ) : null}
                                    </div>
                                    {item.diff.truncated ? (
                                      <div className="text-[11.5px] text-[var(--tpr-muted)]">
                                        差异篇幅较长，已按整段变化简化展示。
                                      </div>
                                    ) : null}
                                    <div className="tpr-diff-prose">
                                      {hunks.map((blocks, hunkIdx) => (
                                        <div
                                          // biome-ignore lint/suspicious/noArrayIndexKey: 差异段顺序固定
                                          key={`${item.field}-chunk-${hunkIdx}`}
                                          className="tpr-diff-chunk"
                                        >
                                          {hunks.length > 1 ? (
                                            <div className="tpr-diff-chunk-head">
                                              第 {hunkIdx + 1} 处不同
                                            </div>
                                          ) : null}
                                          {blocks.map((block, blockIdx) => (
                                            <div
                                              // biome-ignore lint/suspicious/noArrayIndexKey: 段落顺序固定
                                              key={`${item.field}-${hunkIdx}-${blockIdx}`}
                                              className={`tpr-diff-para ${
                                                block.kind === 'local-only'
                                                  ? 'is-local'
                                                  : block.kind === 'incoming-only'
                                                    ? 'is-incoming'
                                                    : 'is-context'
                                              }`}
                                            >
                                              {block.kind !== 'context' ? (
                                                <span className="tpr-diff-para-badge">
                                                  {block.kind === 'local-only'
                                                    ? '仅本地有'
                                                    : '仅导入包有'}
                                                </span>
                                              ) : null}
                                              <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                                                {block.text}
                                              </div>
                                            </div>
                                          ))}
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </details>
                        );
                      })()}

                      {/* Decision Toggle Buttons */}
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--tpr-border-soft)] pt-3">
                        <span className="text-[12px] text-[var(--tpr-muted)]">
                          {isImage
                            ? '请先选择要保留本地图片还是采用导入包图片。'
                            : '不操作时默认保留本地版本。'}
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
                            <span>{isImage ? '保留本地图片' : '保留本地版本'}</span>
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
                            <span>{isImage ? '采用导入包图片' : '采用导入包版本'}</span>
                          </button>
                        </div>
                      </div>

                      {/* Collapsed Technical Info (hidden by default) */}
                      <details className="tpr-details text-[11.5px] text-[var(--tpr-muted)]">
                        <summary className="cursor-pointer select-none hover:text-[var(--tpr-fg-2)]">
                          查看技术信息
                        </summary>
                        <div className="tpr-font-mono-num mt-2 flex flex-wrap gap-x-4 gap-y-1 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-3 py-2">
                          <span>条目编号：{conflict.id}</span>
                          <span>冲突类型：{conflict.kind}</span>
                          {conflict.fields.length > 0 ? (
                            <span>内部字段：{conflict.fields.join(', ')}</span>
                          ) : null}
                        </div>
                      </details>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="tpr-paper-card p-5 text-[13.5px] text-[var(--tpr-muted)]">
                没有需要手动裁决的冲突，可直接确认合并。
              </div>
            )}
          </section>

          {/* 3.5 Suspected Duplicate Articles / Series Warning & Skip Controls */}
          {contentDuplicates.length > 0 ? (
            <section
              className="tpr-paper-card flex flex-col gap-4 border-[var(--tpr-warn-border)] p-5"
              aria-labelledby="content-duplicates-heading"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--tpr-border-soft)] pb-3.5">
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="tpr-coll-badge tpr-coll-badge--warn">疑似重复作品</span>
                    <h2
                      id="content-duplicates-heading"
                      className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]"
                    >
                      检测到 {contentDuplicates.length} 组疑似重复的文章或系列
                    </h2>
                    {totalSkippedDuplicates > 0 ? (
                      <span className="tpr-coll-badge tpr-coll-badge--success tpr-font-mono-num">
                        将跳过 {totalSkippedDuplicates} 项重复导入
                      </span>
                    ) : null}
                  </div>
                  <p className="m-0 text-[13px] text-[var(--tpr-fg-2)]">
                    正文完全一致的文章与同名同源系列已
                    <strong className="font-semibold text-[var(--tpr-fg)]">默认勾选跳过</strong>
                    （跳过同名系列时，未跳过的新增章节会自动追更并入本地对应系列）；仅标题相同但正文不同的文章默认保留导入，可按需手动勾选跳过。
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
                      全部跳过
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
                      全部一并导入
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-col gap-3">
                {contentDuplicates.map((item) => {
                  const isArticle = item.collection === 'articles';
                  const baseIds = item.baseIds ?? [];
                  const incomingOnlyIds = item.incomingOnlyIds ?? [];
                  const reasons = item.reasons ?? [];
                  const showReadableHint =
                    reasons.includes('sourceUrl') && !reasons.includes('contentHash');
                  return (
                    <div
                      key={`${item.collection}-${item.ids.join(',')}`}
                      className="rounded-xl border border-[var(--tpr-warn-border)] bg-[var(--tpr-bg)] p-4"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="tpr-coll-badge tpr-coll-badge--warn">
                          {duplicateCollectionLabel(item.collection)}
                        </span>
                        {reasons.map((reason) => (
                          <span key={reason} className="tpr-field-pill">
                            {duplicateReasonLabel(reason)}
                          </span>
                        ))}
                        {showReadableHint ? (
                          <span className="tpr-truncate text-[12px] text-[var(--tpr-muted)]">
                            {item.normalizedName}
                          </span>
                        ) : null}
                      </div>

                      {baseIds.length > 0 ? (
                        <div className="mt-2.5 flex flex-col gap-1">
                          <div className="text-[11.5px] font-semibold text-[var(--tpr-muted)]">
                            本地书库已有：
                          </div>
                          {baseIds.map((id) => (
                            <div
                              key={id}
                              className="text-[13.5px] font-medium text-[var(--tpr-fg)]"
                            >
                              《{item.labels?.[id] ?? '未命名作品'}》
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {incomingOnlyIds.length > 0 ? (
                        <div className="mt-3 flex flex-col gap-2 border-t border-[var(--tpr-border-soft)] pt-2.5">
                          <div className="text-[11.5px] font-semibold text-[var(--tpr-accent-text)]">
                            导入包中的疑似重复项：
                          </div>
                          {incomingOnlyIds.map((id) => {
                            const checked = isArticle
                              ? skippedArticleIds.has(id)
                              : skippedSeriesIds.has(id);
                            const mergeTargetTitle =
                              !isArticle && item.mergeIntoBaseId
                                ? (preview.draft.baseSnapshot.maps.series.get(item.mergeIntoBaseId)
                                    ?.title ??
                                  item.labels?.[item.mergeIntoBaseId] ??
                                  '本地系列')
                                : null;
                            const hintText = checked
                              ? mergeTargetTitle
                                ? `跳过重复系列壳子，未跳过的新增章节将自动并入本地《${mergeTargetTitle}》`
                                : item.defaultSkip
                                  ? '正文一致默认跳过，书库中保留本地已有这篇'
                                  : '已勾选跳过导入，书库中只保留本地已有这篇'
                              : item.defaultSkip
                                ? '将作为另一份新作品一并导入书库'
                                : '同名异文默认保留导入（如确认重复可手动勾选跳过）';
                            return (
                              <label
                                key={id}
                                className="flex cursor-pointer flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3 py-2.5"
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
                                      《{item.labels?.[id] ?? '未命名作品'}》
                                    </div>
                                    <div className="text-[12px] text-[var(--tpr-muted)]">
                                      {hintText}
                                    </div>
                                  </div>
                                </div>
                                <span
                                  className={`tpr-coll-badge ${
                                    checked ? 'tpr-coll-badge--success' : 'tpr-coll-badge--warn'
                                  }`}
                                >
                                  {checked ? '跳过重复导入' : '保留导入'}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      ) : null}

                      <details className="tpr-details mt-2.5 text-[11.5px] text-[var(--tpr-muted)]">
                        <summary className="cursor-pointer select-none hover:text-[var(--tpr-fg-2)]">
                          查看技术信息
                        </summary>
                        <div className="tpr-font-mono-num mt-1.5 flex flex-col gap-1 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-3 py-2 break-all">
                          <span>关联编号：{item.ids.join('、')}</span>
                          <span>匹配特征：{item.normalizedName}</span>
                        </div>
                      </details>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* 4. Collapsible Auxiliary Checks */}
          <section className="flex flex-col gap-3" aria-label="其他检查提醒">
            <details
              open={metadataDuplicates.length > 0}
              className="tpr-paper-card tpr-details overflow-hidden"
            >
              <summary className="flex select-none items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                    同名作者与标签提醒
                  </span>
                  <span className="tpr-field-pill">{metadataDuplicates.length} 组</span>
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
                  <div className="flex flex-col gap-3">
                    <p className="m-0 text-[12.5px] text-[var(--tpr-muted)]">
                      合并后书库里可能会出现以下同名作者或标签，合并完成后可在「编辑器」中一键合并去重。
                    </p>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {metadataDuplicates.map((item) => (
                        <div
                          key={`${item.collection}-${item.normalizedName}-${item.ids.join(',')}`}
                          className="rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="tpr-coll-badge">
                                {duplicateCollectionLabel(item.collection)}
                              </span>
                              <span className="font-medium text-[var(--tpr-fg)]">
                                {item.normalizedName}
                              </span>
                            </div>
                            <span className="text-[12px] text-[var(--tpr-muted)]">
                              共 {item.ids.length} 条同名记录
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="m-0 text-[var(--tpr-muted)]">没有重名的作者或标签。</p>
                )}
              </div>
            </details>

            {liveWarnings.length > 0 ? (
              <details open className="tpr-paper-card tpr-details overflow-hidden">
                <summary className="flex select-none items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <span className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                      包内异常与归并提醒
                    </span>
                    <span className="tpr-field-pill">{liveWarnings.length} 条提醒</span>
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
                  <ul className="m-0 flex max-h-48 flex-col gap-2 overflow-auto pl-0">
                    {liveWarnings.map((message, index) => (
                      <li
                        // biome-ignore lint/suspicious/noArrayIndexKey: 告警文本顺序固定
                        key={`warn-${index}`}
                        className="flex list-none items-start gap-2.5"
                      >
                        <span className="tpr-coll-badge tpr-coll-badge--warn mt-0.5 shrink-0">
                          提醒
                        </span>
                        <span>{message}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            ) : null}

            <details
              open={(liveReport?.dangling.length ?? 0) > 0}
              className="tpr-paper-card tpr-details overflow-hidden"
            >
              <summary className="flex select-none items-center justify-between gap-3 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                    关联完整性检查
                  </span>
                  <span className="tpr-field-pill">{liveReport?.dangling.length ?? 0} 处提醒</span>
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
                {liveReport && liveReport.dangling.length > 0 ? (
                  <ul className="m-0 flex max-h-48 flex-col gap-2 overflow-auto pl-0">
                    {liveReport.dangling.map((issue, index) => (
                      <li
                        // biome-ignore lint/suspicious/noArrayIndexKey: 关联提醒可能重复
                        key={`${issue.code}-${issue.entityId ?? ''}-${index}`}
                        className="flex list-none items-start gap-2.5"
                      >
                        <span className="tpr-coll-badge tpr-coll-badge--warn mt-0.5 shrink-0">
                          关联缺失
                        </span>
                        <span>{issue.message}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 text-[var(--tpr-muted)]">
                    所有文章、系列、标签与图片关联都完整无缺。
                  </p>
                )}
              </div>
            </details>
          </section>

          {/* 5. Bottom Merge Commit Action Bar */}
          <div className="tpr-paper-card flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex min-w-0 flex-col gap-1">
              <div className="text-[14px] font-semibold text-[var(--tpr-fg)]">
                {totalConflicts === 0
                  ? `准备就绪：将新增 ${effectiveAdded} 项、自动更新 ${totalUpdated} 项`
                  : `共 ${totalConflicts} 处冲突（${incomingChosenCount} 处用导入包替换本地，${keepLocalCount} 处保留本地）`}
                {totalSkippedDuplicates > 0 ? ` · 跳过 ${totalSkippedDuplicates} 项疑似重复` : ''}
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
                <span>写入过程受保护，若中途出错会自动恢复原状，不会损坏当前书库。</span>
              </div>
              {submitWarn && pendingImageConflicts.length > 0 ? (
                <div className="mt-1 text-[12.5px] font-medium text-[var(--tpr-danger-fg)]">
                  请先为画质/画面不同的图片冲突选择「保留本地图片」或「采用导入包图片」，再确认合并。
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
                取消合并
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
                <span>确认并写入书库</span>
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
            className="tpr-paper-dialog relative z-10 max-w-[480px]"
          >
            <div className="tpr-paper-dialog-head">
              <h2 id="merge-confirm-title" className="tpr-paper-dialog-title">
                确认将《{report.incoming.name}》合入当前书库？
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
              <p className="m-0 text-[13.5px] text-[var(--tpr-fg-2)]">
                确认后，你的本地书库《{report.base.name}》将会发生以下变化：
              </p>
              <ul className="m-0 flex list-none flex-col gap-2 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-3.5 text-[13px] text-[var(--tpr-fg)]">
                <li className="flex items-center justify-between gap-2">
                  <span>新增条目（补充进书库）</span>
                  <strong className="tpr-font-mono-num text-[var(--tpr-success)]">
                    +{effectiveAdded} 项
                  </strong>
                </li>
                <li className="flex items-center justify-between gap-2">
                  <span>自动更新（导入包版本更新）</span>
                  <strong className="tpr-font-mono-num">{totalUpdated} 项</strong>
                </li>
                {totalConflicts > 0 ? (
                  <>
                    <li className="flex items-center justify-between gap-2">
                      <span>冲突裁决 · 用导入包覆盖本地</span>
                      <strong className="tpr-font-mono-num text-[var(--tpr-accent-text)]">
                        {incomingChosenCount} 项
                      </strong>
                    </li>
                    <li className="flex items-center justify-between gap-2">
                      <span>冲突裁决 · 保留本地不变</span>
                      <strong className="tpr-font-mono-num text-[var(--tpr-muted)]">
                        {keepLocalCount} 项
                      </strong>
                    </li>
                  </>
                ) : null}
                {totalSkippedDuplicates > 0 ? (
                  <li className="flex items-center justify-between gap-2">
                    <span>跳过疑似重复的新增作品</span>
                    <strong className="tpr-font-mono-num text-[var(--tpr-muted)]">
                      {totalSkippedDuplicates} 项
                    </strong>
                  </li>
                ) : null}
              </ul>
              <div className="tpr-paper-dialog-note">
                被「自动更新」或「采用导入包」替换的本地内容将无法自动撤销；如希望留存旧版本备份，建议先前往「导出数据库」备份当前书库。写入期间请勿关闭应用。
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
                {busy ? '正在写入…' : '确认写入书库'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
