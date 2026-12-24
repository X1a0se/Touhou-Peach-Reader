import type { DBSnapshot, Editor, ExtractedDocumentImage } from '@tpr/core';
import {
  CHAPTER_SPLIT_PRESETS,
  countWords,
  DEFAULT_CHAPTER_SPLIT_PATTERN,
  DOCUMENT_ACCEPT,
  decodeText,
  deriveTitleFromFilename,
  documentFormatOf,
  encodingLabel,
  formatWordCount,
  importDocument,
  MAX_DOCUMENT_BYTES,
  sortNaturally,
  splitTextIntoChapters,
  TEXT_DOCUMENT_ACCEPT,
  textToMarkdown,
  validateDocumentFile,
} from '@tpr/core';
import type { SeriesStatus, TagCategory } from '@tpr/schema';
import { normalizeName } from '@tpr/schema';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useServices } from '../../context.js';
import { formatBytes } from '../../editor/image-upload.js';
import { useRecent } from '../../editor/RecentProvider.js';
import { articleUsage } from '../../editor/recent.js';
import { useLibraryContext } from '../../library/LibraryProvider.js';
import { isMotionReduced } from '../../motion/viewTransition.js';
import { AuthorPicker } from '../AuthorPicker.js';
import { R18Field } from '../R18Field.js';
import { SeriesPicker } from '../SeriesPicker.js';
import { TagPicker } from '../TagPicker.js';
import { errorText, Field } from './shared.js';

export type BatchImportMode = 'files' | 'split';

export interface BatchImportResult {
  createdCount: number;
  imageCount: number;
  seriesId?: string;
  seriesTitle?: string;
  firstArticleId?: string;
}

export interface BatchImportDialogProps {
  snapshot: DBSnapshot;
  editor: Editor;
  initialMode?: BatchImportMode;
  initialSeriesId?: string;
  onClose(): void;
  onComplete(result: BatchImportResult): void;
}

interface QueuedFileItem {
  uid: string;
  fileName: string;
  title: string;
  format: 'txt' | 'md' | 'docx';
  content: string;
  paragraphs: number;
  wordCount: number;
  bytes: number;
  notices: string[];
  images: ExtractedDocumentImage[];
  error?: string;
}

interface EditableChapter {
  uid: string;
  title: string;
  content: string;
  wordCount: number;
}

type SplitTargetKind = 'new-series' | 'existing-series' | 'short';

function makeUid(prefix: string, index: number): string {
  return `${prefix}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
}

function excerptOf(content: string): string {
  const firstLine = content
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return '（空正文）';
  return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
}

export function BatchImportDialog({
  snapshot,
  editor,
  initialMode = 'files',
  initialSeriesId = '',
  onClose,
  onComplete,
}: BatchImportDialogProps) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const recent = useRecent();
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const multiFileInputRef = useRef<HTMLInputElement | null>(null);
  const singleFileInputRef = useRef<HTMLInputElement | null>(null);

  const [exiting, setExiting] = useState(false);
  const closing = useRef(false);
  const [mode, setMode] = useState<BatchImportMode>(initialMode);
  const [importing, setImporting] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // 公共元数据（两种模式共用）
  const [authorIds, setAuthorIds] = useState<string[]>([]);
  const [translatorIds, setTranslatorIds] = useState<string[]>([]);
  const [characterTagIds, setCharacterTagIds] = useState<string[]>([]);
  const [plotTagIds, setPlotTagIds] = useState<string[]>([]);
  const [sourceUrl, setSourceUrl] = useState('');

  // 模式 A：多文件批量导入
  const [fileItems, setFileItems] = useState<QueuedFileItem[]>([]);
  const [parsingFiles, setParsingFiles] = useState(false);
  const [modeASeriesId, setModeASeriesId] = useState(initialSeriesId);

  // 模式 B：单文件长文拆章
  const [splitFileName, setSplitFileName] = useState('');
  const [splitFileNotice, setSplitFileNotice] = useState<string | null>(null);
  const [splitRawText, setSplitRawText] = useState('');
  const [splitPattern, setSplitPattern] = useState(DEFAULT_CHAPTER_SPLIT_PATTERN);
  const [splitPatternError, setSplitPatternError] = useState<string | null>(null);
  const [chapters, setChapters] = useState<EditableChapter[]>([]);
  const [chaptersEdited, setChaptersEdited] = useState(false);
  const [splitTargetKind, setSplitTargetKind] = useState<SplitTargetKind>(
    initialSeriesId ? 'existing-series' : 'new-series',
  );
  const [splitExistingSeriesId, setSplitExistingSeriesId] = useState(initialSeriesId);
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSeriesStatus, setNewSeriesStatus] = useState<SeriesStatus>('ongoing');

  const authors = recent.order('author', snapshot.authors);
  const translators = recent.order('translator', snapshot.authors);
  const seriesOptions = recent.order('series', snapshot.series);
  const characterTags = recent.order(
    'tag:character',
    snapshot.tags.filter((tag) => tag.category === 'character'),
  );
  const plotTags = recent.order(
    'tag:plot',
    snapshot.tags.filter((tag) => tag.category === 'plot'),
  );

  const leave = useCallback(
    (action: () => void): void => {
      if (closing.current || importing) return;
      if (isMotionReduced()) {
        action();
        return;
      }
      closing.current = true;
      setExiting(true);
      window.setTimeout(action, 130);
    },
    [importing],
  );

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !importing) leave(onClose);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [importing, leave, onClose]);

  const createTag = async (
    category: TagCategory,
    name: string,
  ): Promise<{ id: string; created: boolean }> => {
    const key = normalizeName(name);
    const existed = snapshot.tags.some(
      (tag) =>
        tag.category === category &&
        (normalizeName(tag.name) === key ||
          (tag.aliases ?? []).some((alias) => normalizeName(alias) === key)),
    );
    const id = await services.editor.saveTag({ category, name });
    await refresh();
    return { id, created: !existed };
  };

  // --- 模式 A：多文件选择与解析 ---
  const handlePickMultiFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return;
    setParsingFiles(true);
    setSubmitError(null);
    try {
      const picked = Array.from(files);
      const parsed: QueuedFileItem[] = [];
      for (let i = 0; i < picked.length; i += 1) {
        const file = picked[i];
        if (!file) continue;
        const format = documentFormatOf(file.name) ?? 'txt';
        try {
          const doc = await importDocument(file);
          const defaultTitle = doc.suggestedTitle || deriveTitleFromFilename(file.name);
          parsed.push({
            uid: makeUid('file', i),
            fileName: file.name,
            title: defaultTitle,
            format: doc.format,
            content: doc.text,
            paragraphs: doc.paragraphs,
            wordCount: countWords(doc.text),
            bytes: doc.bytes,
            notices: doc.notices,
            images: doc.images ?? [],
          });
        } catch (cause) {
          parsed.push({
            uid: makeUid('err', i),
            fileName: file.name,
            title: deriveTitleFromFilename(file.name),
            format,
            content: '',
            paragraphs: 0,
            wordCount: 0,
            bytes: file.size,
            notices: [],
            images: [],
            error: errorText(cause),
          });
        }
      }
      setFileItems((prev) => sortNaturally([...prev, ...parsed], (item) => item.fileName));
    } finally {
      setParsingFiles(false);
    }
  };

  const moveFileItem = (index: number, delta: -1 | 1): void => {
    setFileItems((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const current = next[index];
      const swap = next[target];
      if (!current || !swap) return prev;
      next[index] = swap;
      next[target] = current;
      return next;
    });
  };

  // --- 模式 B：单文件加载与实时拆章 ---
  const runSplit = useCallback((raw: string, pattern: string): void => {
    if (!raw.trim()) {
      setChapters([]);
      setSplitPatternError(null);
      return;
    }
    try {
      const split = splitTextIntoChapters(raw, pattern);
      setChapters(
        split.map((item, idx) => ({
          uid: makeUid('ch', idx),
          title: item.title,
          content: item.content,
          wordCount: item.wordCount,
        })),
      );
      setSplitPatternError(null);
      setChaptersEdited(false);
    } catch (cause) {
      setSplitPatternError(errorText(cause));
    }
  }, []);

  const handlePickSplitFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setSubmitError(null);
    const invalid = validateDocumentFile(file);
    if (invalid !== null) {
      setSubmitError(invalid);
      return;
    }
    const format = documentFormatOf(file.name);
    if (format !== 'txt' && format !== 'md') {
      setSubmitError('长文拆章模式仅支持 .txt 或 .md 文件');
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength === 0) {
      setSubmitError('文件为空');
      return;
    }
    if (bytes.byteLength > MAX_DOCUMENT_BYTES) {
      setSubmitError('文件不能超过 20 MB');
      return;
    }
    const decoded = decodeText(bytes);
    if (decoded.text.trim() === '') {
      setSubmitError('文件内容为空，无法拆章');
      return;
    }
    setSplitFileName(file.name);
    setSplitRawText(decoded.text);
    setSplitFileNotice(
      decoded.encoding === 'utf-8'
        ? `${formatBytes(bytes.byteLength)} · UTF-8`
        : `${formatBytes(bytes.byteLength)} · 已按 ${encodingLabel(decoded.encoding)} 解码`,
    );
    if (newSeriesTitle.trim() === '') {
      setNewSeriesTitle(deriveTitleFromFilename(file.name));
    }
    runSplit(decoded.text, splitPattern);
  };

  const mergeChapterWithPrevious = (index: number): void => {
    if (index <= 0) return;
    setChapters((prev) => {
      const previous = prev[index - 1];
      const current = prev[index];
      if (!previous || !current) return prev;
      const mergedBody = textToMarkdown(
        [previous.content.trimEnd(), current.title, current.content.trimStart()]
          .filter(Boolean)
          .join('\n\n'),
      ).text;
      const next = [...prev];
      next[index - 1] = {
        ...previous,
        content: mergedBody,
        wordCount: countWords(mergedBody),
      };
      next.splice(index, 1);
      return next;
    });
    setChaptersEdited(true);
  };

  const removeChapter = (index: number): void => {
    setChapters((prev) => prev.filter((_, idx) => idx !== index));
    setChaptersEdited(true);
  };

  const updateChapterTitle = (index: number, title: string): void => {
    setChapters((prev) => prev.map((item, idx) => (idx === index ? { ...item, title } : item)));
    setChaptersEdited(true);
  };

  // --- 统计与提交校验 ---
  const validFileItems = useMemo(() => fileItems.filter((item) => !item.error), [fileItems]);
  const failedFileCount = fileItems.length - validFileItems.length;
  const totalModeAImages = useMemo(
    () => validFileItems.reduce((sum, item) => sum + item.images.length, 0),
    [validFileItems],
  );
  const totalModeBWords = useMemo(
    () => chapters.reduce((sum, item) => sum + item.wordCount, 0),
    [chapters],
  );

  const canSubmit = useMemo(() => {
    if (importing || parsingFiles) return false;
    if (mode === 'files') {
      return (
        validFileItems.length > 0 && validFileItems.every((item) => item.title.trim().length > 0)
      );
    }
    if (chapters.length === 0 || splitPatternError !== null) return false;
    if (chapters.some((item) => item.title.trim().length === 0)) return false;
    if (splitTargetKind === 'new-series' && newSeriesTitle.trim() === '') return false;
    if (splitTargetKind === 'existing-series' && splitExistingSeriesId === '') return false;
    return true;
  }, [
    importing,
    parsingFiles,
    mode,
    validFileItems,
    chapters,
    splitPatternError,
    splitTargetKind,
    newSeriesTitle,
    splitExistingSeriesId,
  ]);

  const handleSubmit = async (): Promise<void> => {
    if (!canSubmit) return;
    setImporting(true);
    setSubmitError(null);
    setProgressText('准备导入…');
    try {
      let targetSeriesId = '';
      let targetSeriesTitle: string | undefined;

      if (mode === 'files') {
        targetSeriesId = modeASeriesId;
        targetSeriesTitle = targetSeriesId
          ? snapshot.maps.series.get(targetSeriesId)?.title
          : undefined;
      } else if (splitTargetKind === 'new-series') {
        const title = newSeriesTitle.trim();
        setProgressText(`正在创建系列《${title}》…`);
        targetSeriesId = await editor.saveSeries({
          title,
          summary: '',
          status: newSeriesStatus,
          articleIds: [],
          authorIds,
          translatorIds,
          characterTagIds,
          plotTagIds,
          sourceUrl: sourceUrl.trim() === '' ? null : sourceUrl.trim(),
        });
        targetSeriesTitle = title;
      } else if (splitTargetKind === 'existing-series') {
        targetSeriesId = splitExistingSeriesId;
        targetSeriesTitle = snapshot.maps.series.get(targetSeriesId)?.title;
      }

      let createdCount = 0;
      let imageCount = 0;
      let firstArticleId: string | undefined;

      if (mode === 'files') {
        for (let i = 0; i < validFileItems.length; i += 1) {
          const item = validFileItems[i];
          if (!item) continue;
          setProgressText(`正在导入第 ${i + 1} / ${validFileItems.length} 篇：《${item.title}》…`);
          const illustrationImageIds: string[] = [];
          for (const image of item.images) {
            const imageId = await editor.saveImage({
              bytes: image.bytes,
              ext: image.ext,
              kind: 'illustration',
              ...(image.alt ? { caption: image.alt } : {}),
            });
            illustrationImageIds.push(imageId);
            imageCount += 1;
          }
          const articleId = await editor.saveArticle({
            type: targetSeriesId ? 'series-entry' : 'short',
            title: item.title.trim(),
            summary: '',
            content: item.content,
            authorIds,
            translatorIds,
            characterTagIds,
            plotTagIds,
            ...(targetSeriesId ? { seriesId: targetSeriesId } : {}),
            illustrationImageIds,
            sourceUrl: sourceUrl.trim() === '' ? null : sourceUrl.trim(),
          });
          if (!firstArticleId) firstArticleId = articleId;
          createdCount += 1;
        }
      } else {
        for (let i = 0; i < chapters.length; i += 1) {
          const chapter = chapters[i];
          if (!chapter) continue;
          setProgressText(`正在写入第 ${i + 1} / ${chapters.length} 章：《${chapter.title}》…`);
          const articleId = await editor.saveArticle({
            type: targetSeriesId ? 'series-entry' : 'short',
            title: chapter.title.trim(),
            summary: '',
            content: chapter.content,
            authorIds,
            translatorIds,
            characterTagIds,
            plotTagIds,
            ...(targetSeriesId ? { seriesId: targetSeriesId } : {}),
            illustrationImageIds: [],
            sourceUrl: sourceUrl.trim() === '' ? null : sourceUrl.trim(),
          });
          if (!firstArticleId) firstArticleId = articleId;
          createdCount += 1;
        }
      }

      recent.touchUsage(
        articleUsage({
          authorIds,
          translatorIds,
          characterTagIds,
          plotTagIds,
          ...(targetSeriesId ? { seriesId: targetSeriesId } : {}),
          illustrationImageIds: [],
        }),
      );
      await refresh();
      onComplete({
        createdCount,
        imageCount,
        ...(targetSeriesId ? { seriesId: targetSeriesId } : {}),
        ...(targetSeriesTitle ? { seriesTitle: targetSeriesTitle } : {}),
        ...(firstArticleId ? { firstArticleId } : {}),
      });
    } catch (cause) {
      setSubmitError(`批量导入中止：${errorText(cause)}`);
      await refresh();
    } finally {
      setImporting(false);
      setProgressText(null);
    }
  };

  const state = exiting ? 'exiting' : 'entering';

  return (
    <div className="tpr-dialog-mask tpr-dialog-backdrop" data-state={state}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-state={state}
        className="tpr-dialog-panel tpr-paper-dialog max-w-[860px] outline-none"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-5 py-4">
          <div className="flex min-w-0 flex-col gap-1">
            <p className="tpr-font-mono-num m-0 text-[11px] font-semibold tracking-[0.1em] text-[var(--tpr-meta)] uppercase">
              BATCH IMPORT WIZARD
            </p>
            <h2
              id={titleId}
              className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]"
            >
              批量导入文章与连载
            </h2>
            <p className="m-0 text-[12.5px] text-[var(--tpr-muted)]">
              支持多文件自然排序入库（含 .docx 内嵌插图），或将单篇长文本按正则拆分为有序章节。
            </p>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={() => leave(onClose)}
            className="tpr-btn-icon-only shrink-0"
            aria-label="关闭批量导入向导"
          >
            <svg
              className="h-4 w-4"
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

        {/* Mode Switcher */}
        <div className="border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-2.5">
          <div
            role="tablist"
            aria-label="批量导入模式"
            className="inline-flex rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'files'}
              disabled={importing}
              onClick={() => {
                setMode('files');
                setSubmitError(null);
              }}
              className={`cursor-pointer rounded-md border-0 px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
                mode === 'files'
                  ? 'bg-[var(--tpr-surface)] text-[var(--tpr-accent-text)] shadow-xs'
                  : 'bg-transparent text-[var(--tpr-fg-2)] hover:text-[var(--tpr-fg)]'
              }`}
            >
              模式 A · 多文件批量导入
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'split'}
              disabled={importing}
              onClick={() => {
                setMode('split');
                setSubmitError(null);
              }}
              className={`cursor-pointer rounded-md border-0 px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
                mode === 'split'
                  ? 'bg-[var(--tpr-surface)] text-[var(--tpr-accent-text)] shadow-xs'
                  : 'bg-transparent text-[var(--tpr-fg-2)] hover:text-[var(--tpr-fg)]'
              }`}
            >
              模式 B · 单文件长文拆章
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto bg-[var(--tpr-bg)] p-5">
          {submitError ? (
            <div
              className="tpr-status-banner tpr-status-banner--danger py-2 text-[12.5px]"
              role="alert"
            >
              <span>{submitError}</span>
            </div>
          ) : null}

          {mode === 'files' ? (
            <>
              {/* Mode A: File Selection & Ordered Queue */}
              <section className="tpr-paper-card flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                      1. 选择多个文档（自动按文件名自然排序）
                    </h3>
                    <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                      支持 .txt / .md / .markdown / .docx；例如「第 2 话」会自动排在「第 10
                      话」之前，.docx 内嵌图片自动入库并挂为插图。
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {fileItems.length > 0 ? (
                      <button
                        type="button"
                        disabled={importing || parsingFiles}
                        onClick={() => setFileItems([])}
                        className="tpr-btn-ghost min-h-[32px] px-2.5 text-[12px]"
                      >
                        清空列表
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={importing || parsingFiles}
                      onClick={() => multiFileInputRef.current?.click()}
                      className="tpr-btn-secondary-accent min-h-[32px] px-3 text-[12.5px]"
                    >
                      <span>
                        {parsingFiles
                          ? '解析中…'
                          : fileItems.length > 0
                            ? '继续添加文件'
                            : '选择文件…'}
                      </span>
                    </button>
                    <input
                      ref={multiFileInputRef}
                      type="file"
                      multiple
                      accept={DOCUMENT_ACCEPT}
                      className="hidden"
                      onChange={(event) => {
                        void handlePickMultiFiles(event.target.files);
                        event.target.value = '';
                      }}
                    />
                  </div>
                </div>

                {fileItems.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-4 py-6 text-center text-[13px] text-[var(--tpr-muted)]">
                    尚未选择文件。点击右上角「选择文件…」一次勾选多篇文稿，系统将按自然数序自动排列。
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <div className="tpr-font-mono-num flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--tpr-muted)]">
                      <span>
                        已就绪 {validFileItems.length} 篇
                        {totalModeAImages > 0 ? ` · 含 ${totalModeAImages} 张内嵌插图` : ''}
                        {failedFileCount > 0
                          ? ` · ${failedFileCount} 个解析失败（导入时跳过）`
                          : ''}
                      </span>
                      <button
                        type="button"
                        disabled={importing}
                        onClick={() =>
                          setFileItems((prev) => sortNaturally(prev, (item) => item.fileName))
                        }
                        className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] font-medium text-[var(--tpr-accent-text)] hover:underline"
                      >
                        重新按文件名自然排序
                      </button>
                    </div>
                    <div className="max-h-[240px] divide-y divide-[var(--tpr-border-soft)] overflow-y-auto rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface)]">
                      {fileItems.map((item, idx) => (
                        <div
                          key={item.uid}
                          className={`flex items-start gap-2.5 px-3 py-2.5 ${
                            item.error ? 'bg-[var(--tpr-danger-soft)]' : ''
                          }`}
                        >
                          <span className="tpr-font-mono-num mt-1.5 inline-flex h-5 min-w-[26px] shrink-0 items-center justify-center rounded bg-[var(--tpr-surface-warm)] px-1 text-[11px] font-semibold text-[var(--tpr-muted)]">
                            {idx + 1}
                          </span>
                          <div className="flex min-w-0 flex-1 flex-col gap-1">
                            {item.error ? (
                              <div className="flex flex-col gap-0.5">
                                <span className="tpr-truncate text-[13px] font-semibold text-[var(--tpr-danger-fg)]">
                                  {item.fileName}
                                </span>
                                <span className="text-[12px] text-[var(--tpr-danger-fg)]">
                                  解析失败：{item.error}
                                </span>
                              </div>
                            ) : (
                              <>
                                <input
                                  type="text"
                                  aria-label={`第 ${idx + 1} 篇文章标题`}
                                  className="tpr-paper-input h-[30px] text-[13px] font-medium"
                                  value={item.title}
                                  disabled={importing}
                                  onChange={(event) => {
                                    const nextTitle = event.target.value;
                                    setFileItems((prev) =>
                                      prev.map((entry) =>
                                        entry.uid === item.uid
                                          ? { ...entry, title: nextTitle }
                                          : entry,
                                      ),
                                    );
                                  }}
                                  placeholder="文章标题（必填）"
                                />
                                <div className="tpr-font-mono-num flex flex-wrap items-center gap-2 text-[11px] text-[var(--tpr-muted)]">
                                  <span className="rounded border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-1.5 py-0.5 uppercase">
                                    {item.format}
                                  </span>
                                  <span>{formatWordCount(item.wordCount)} 字</span>
                                  <span>{item.paragraphs} 段</span>
                                  {item.images.length > 0 ? (
                                    <span className="text-[var(--tpr-accent-text)]">
                                      含 {item.images.length} 张插图
                                    </span>
                                  ) : null}
                                  <span
                                    className="tpr-truncate max-w-[220px]"
                                    title={item.fileName}
                                  >
                                    源文件：{item.fileName}
                                  </span>
                                  {item.notices.length > 0 ? (
                                    <span className="text-[var(--tpr-warn-fg)]">
                                      {item.notices.join('；')}
                                    </span>
                                  ) : null}
                                </div>
                              </>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1 pt-0.5">
                            <button
                              type="button"
                              disabled={importing || idx === 0}
                              onClick={() => moveFileItem(idx, -1)}
                              className="tpr-btn-icon-only h-7 w-7"
                              aria-label={`上移 ${item.fileName}`}
                              title="上移"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              disabled={importing || idx === fileItems.length - 1}
                              onClick={() => moveFileItem(idx, 1)}
                              className="tpr-btn-icon-only h-7 w-7"
                              aria-label={`下移 ${item.fileName}`}
                              title="下移"
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              disabled={importing}
                              onClick={() =>
                                setFileItems((prev) =>
                                  prev.filter((entry) => entry.uid !== item.uid),
                                )
                              }
                              className="tpr-btn-icon-only h-7 w-7 text-[var(--tpr-danger-fg)]"
                              aria-label={`移除 ${item.fileName}`}
                              title="移除"
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              {/* Mode A: Target Series */}
              <section className="tpr-paper-card flex flex-col gap-3 p-4">
                <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                  2. 所属系列与公共元数据
                </h3>
                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
                      所属系列（按上方顺序追加到系列目录）
                    </span>
                    <SeriesPicker
                      series={seriesOptions}
                      value={modeASeriesId}
                      onChange={setModeASeriesId}
                    />
                  </div>
                  <Field label="原出处链接（公共）">
                    <input
                      className="tpr-paper-input tpr-font-mono-num h-[36px] text-[12.5px]"
                      value={sourceUrl}
                      disabled={importing}
                      onChange={(event) => setSourceUrl(event.target.value)}
                      placeholder="https://…"
                    />
                  </Field>
                </div>
              </section>
            </>
          ) : (
            <>
              {/* Mode B: Single Long Text File & Regex Controls */}
              <section className="tpr-paper-card flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                      1. 导入长文本并配置拆章规则
                    </h3>
                    <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                      选择单个 .txt 或 .md 长篇文件，按预设或自定义正则表达式实时预览拆章结果。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => singleFileInputRef.current?.click()}
                    className="tpr-btn-secondary-accent min-h-[32px] px-3 text-[12.5px]"
                  >
                    <span>{splitFileName ? '更换长文本文件…' : '选择 .txt / .md 文件…'}</span>
                  </button>
                  <input
                    ref={singleFileInputRef}
                    type="file"
                    accept={TEXT_DOCUMENT_ACCEPT}
                    className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      void handlePickSplitFile(file);
                    }}
                  />
                </div>

                {splitFileName ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-3 py-2 text-[12px]">
                    <span className="font-semibold text-[var(--tpr-fg)]">{splitFileName}</span>
                    <span className="tpr-font-mono-num text-[var(--tpr-muted)]">
                      {splitFileNotice}
                    </span>
                  </div>
                ) : null}

                {/* Presets */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-semibold text-[var(--tpr-fg-2)]">
                    常用拆章预设
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {CHAPTER_SPLIT_PRESETS.map((preset) => {
                      const active = splitPattern === preset.pattern;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={importing}
                          title={preset.description}
                          onClick={() => {
                            setSplitPattern(preset.pattern);
                            if (splitRawText) runSplit(splitRawText, preset.pattern);
                          }}
                          className={`cursor-pointer rounded-md border px-2.5 py-1 text-[12px] transition-colors ${
                            active
                              ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] font-semibold text-[var(--tpr-accent-text)]'
                              : 'border-[var(--tpr-border)] bg-[var(--tpr-bg)] text-[var(--tpr-fg-2)] hover:bg-[var(--tpr-surface-warm)]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <Field
                  label="拆章正则表达式（匹配行首）"
                  hint="例如：第[一二三四五六七八九十百千0-9]+[章话节回]（仅匹配行首，不会误拆正文句中词）"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      className="tpr-paper-input tpr-font-mono-num h-[34px] flex-1 text-[12.5px]"
                      value={splitPattern}
                      disabled={importing}
                      onChange={(event) => {
                        const next = event.target.value;
                        setSplitPattern(next);
                        if (splitRawText) runSplit(splitRawText, next);
                      }}
                      placeholder="第[一二三四五六七八九十百千0-9]+[章话节回]"
                    />
                    {chaptersEdited && splitRawText ? (
                      <button
                        type="button"
                        disabled={importing}
                        onClick={() => runSplit(splitRawText, splitPattern)}
                        className="tpr-btn-ghost min-h-[34px] shrink-0 px-2.5 text-[12px]"
                      >
                        按规则重置
                      </button>
                    ) : null}
                  </div>
                </Field>

                {splitPatternError ? (
                  <p className="m-0 text-[12px] text-[var(--tpr-danger-fg)]" role="alert">
                    {splitPatternError}
                  </p>
                ) : null}
              </section>

              {/* Mode B: Live Split Preview */}
              <section className="tpr-paper-card flex flex-col gap-2.5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                    2. 拆章实时预览与微调
                  </h3>
                  <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                    {chapters.length > 0
                      ? `共 ${chapters.length} 章 · 合计 ${formatWordCount(totalModeBWords)} 字`
                      : '等待载入长文本'}
                  </span>
                </div>

                {chapters.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-4 py-6 text-center text-[13px] text-[var(--tpr-muted)]">
                    请先选择一个 .txt 或 .md
                    长篇文件，此处将实时展示拆分后的章节列表，支持合并误拆章节、删除与重命名。
                  </div>
                ) : (
                  <div className="max-h-[260px] divide-y divide-[var(--tpr-border-soft)] overflow-y-auto rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface)]">
                    {chapters.map((chapter, idx) => (
                      <div key={chapter.uid} className="flex items-start gap-2.5 px-3 py-2.5">
                        <span className="tpr-font-mono-num mt-1.5 inline-flex h-5 min-w-[26px] shrink-0 items-center justify-center rounded bg-[var(--tpr-surface-warm)] px-1 text-[11px] font-semibold text-[var(--tpr-muted)]">
                          {idx + 1}
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              aria-label={`第 ${idx + 1} 章标题`}
                              className="tpr-paper-input h-[30px] flex-1 text-[13px] font-medium"
                              value={chapter.title}
                              disabled={importing}
                              onChange={(event) => updateChapterTitle(idx, event.target.value)}
                              placeholder="章节标题（必填）"
                            />
                            <span className="tpr-font-mono-num shrink-0 text-[11.5px] text-[var(--tpr-muted)]">
                              {formatWordCount(chapter.wordCount)} 字
                            </span>
                          </div>
                          <p className="tpr-truncate m-0 text-[11.5px] text-[var(--tpr-muted)]">
                            {excerptOf(chapter.content)}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1 pt-0.5">
                          <button
                            type="button"
                            disabled={importing || idx === 0}
                            onClick={() => mergeChapterWithPrevious(idx)}
                            className="tpr-btn-ghost min-h-[28px] px-2 text-[11.5px]"
                            title="将本章正文合并到上一章末尾（用于修正误拆）"
                          >
                            并入上章
                          </button>
                          <button
                            type="button"
                            disabled={importing}
                            onClick={() => removeChapter(idx)}
                            className="tpr-btn-danger-ghost min-h-[28px] px-2 text-[11.5px]"
                            title="删除此章（不导入）"
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Mode B: Target Series Choice */}
              <section className="tpr-paper-card flex flex-col gap-3 p-4">
                <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                  3. 目标系列与公共元数据
                </h3>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      ['new-series', '新建系列并按序导入'],
                      ['existing-series', '追加到已有系列'],
                      ['short', '作为独立短篇导入'],
                    ] as const
                  ).map(([value, label]) => (
                    <label
                      key={value}
                      className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-[12.5px] transition-colors ${
                        splitTargetKind === value
                          ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] font-semibold text-[var(--tpr-accent-text)]'
                          : 'border-[var(--tpr-border)] bg-[var(--tpr-bg)] text-[var(--tpr-fg-2)] hover:bg-[var(--tpr-surface-warm)]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="split-target-kind"
                        checked={splitTargetKind === value}
                        disabled={importing}
                        onChange={() => setSplitTargetKind(value)}
                        className="accent-[var(--tpr-accent)]"
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>

                {splitTargetKind === 'new-series' ? (
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                    <Field label="新建系列标题" required>
                      <input
                        className="tpr-paper-input tpr-font-display h-[36px] text-[14px] font-semibold"
                        value={newSeriesTitle}
                        disabled={importing}
                        onChange={(event) => setNewSeriesTitle(event.target.value)}
                        placeholder="请输入新系列名称…"
                      />
                    </Field>
                    <Field label="连载状态">
                      <select
                        className="tpr-paper-select h-[36px]"
                        value={newSeriesStatus}
                        disabled={importing}
                        onChange={(event) =>
                          setNewSeriesStatus(
                            event.target.value === 'completed' ? 'completed' : 'ongoing',
                          )
                        }
                      >
                        <option value="ongoing">连载中 (ongoing)</option>
                        <option value="completed">已完结 (completed)</option>
                      </select>
                    </Field>
                  </div>
                ) : null}

                {splitTargetKind === 'existing-series' ? (
                  <Field label="选择目标系列（将按序追加到目录末尾）" required>
                    <select
                      className="tpr-paper-select h-[36px]"
                      value={splitExistingSeriesId}
                      disabled={importing}
                      onChange={(event) => setSplitExistingSeriesId(event.target.value)}
                    >
                      <option value="">请选择一个已有系列…</option>
                      {seriesOptions.map((series) => (
                        <option key={series.id} value={series.id}>
                          {series.title}（{series.articleIds.length} 篇 ·{' '}
                          {series.status === 'completed' ? '已完结' : '连载中'}）
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : null}

                <Field label="原出处链接（公共）">
                  <input
                    className="tpr-paper-input tpr-font-mono-num h-[36px] text-[12.5px]"
                    value={sourceUrl}
                    disabled={importing}
                    onChange={(event) => setSourceUrl(event.target.value)}
                    placeholder="https://…"
                  />
                </Field>
              </section>
            </>
          )}

          {/* Shared Creators & Dual Tags Card */}
          <section className="tpr-paper-card flex flex-col gap-3.5 p-4">
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              <AuthorPicker
                title="作者（公共）"
                authors={authors}
                value={authorIds}
                onChange={setAuthorIds}
              />
              <AuthorPicker
                title="译者（公共）"
                authors={translators}
                value={translatorIds}
                onChange={setTranslatorIds}
              />
            </div>
            <div className="grid grid-cols-1 gap-3.5 border-t border-[var(--tpr-border-soft)] pt-3 md:grid-cols-2">
              <TagPicker
                title="角色标签 (character)"
                category="character"
                options={characterTags}
                value={characterTagIds}
                onChange={setCharacterTagIds}
                onCreate={(name) => createTag('character', name)}
              />
              <TagPicker
                title="剧情标签 (plot)"
                category="plot"
                options={plotTags}
                value={plotTagIds}
                onChange={setPlotTagIds}
                onCreate={(name) => createTag('plot', name)}
                headerRight={
                  <R18Field
                    inline
                    plotTagIds={plotTagIds}
                    plotTags={plotTags}
                    onChange={setPlotTagIds}
                    onCreate={(name) => createTag('plot', name)}
                  />
                }
              />
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-5 py-3.5">
          <div className="tpr-font-mono-num min-w-0 text-[12px] text-[var(--tpr-muted)]">
            {progressText ? (
              <span className="font-medium text-[var(--tpr-accent-text)]">{progressText}</span>
            ) : mode === 'files' ? (
              <span>
                {validFileItems.length > 0
                  ? `将批量创建 ${validFileItems.length} 篇文章${
                      totalModeAImages > 0 ? `（含 ${totalModeAImages} 张插图）` : ''
                    }`
                  : '请先选择要导入的文档'}
              </span>
            ) : (
              <span>
                {chapters.length > 0
                  ? `将导入 ${chapters.length} 章（共 ${formatWordCount(totalModeBWords)} 字）`
                  : '请先载入长文本并预览拆章'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={importing}
              className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
              onClick={() => leave(onClose)}
            >
              取消
            </button>
            <button
              type="button"
              disabled={!canSubmit}
              className="tpr-btn-primary min-h-[34px] px-4 text-[13px]"
              onClick={() => void handleSubmit()}
            >
              {importing
                ? '导入中…'
                : mode === 'files'
                  ? `一键批量导入（${validFileItems.length} 篇）`
                  : `一键导入章节（${chapters.length} 章）`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
