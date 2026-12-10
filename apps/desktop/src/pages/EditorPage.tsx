import type { DBSnapshot, Editor, SeriesMetaSyncItem } from '@tpr/core';
import {
  articleSeriesPosition,
  DOCUMENT_ACCEPT,
  hasR18PlotTag,
  importDocument,
  sortByUpdatedAtDesc,
  validateDocumentFile,
} from '@tpr/core';
import type {
  ArticleMeta,
  CreditsEntry,
  ImageAsset,
  ImageKind,
  Recommendation,
  Series,
  SeriesAutoFillField,
  Tag,
  TagCategory,
} from '@tpr/schema';
import { isR18Tag, normalizeName } from '@tpr/schema';
import { R18Badge } from '@tpr/ui';
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useSearchParams } from 'react-router';
import { ArticleOrderPicker } from '../components/ArticleOrderPicker.js';
import { AuthorPicker } from '../components/AuthorPicker.js';
import { CompressImagesSwitch } from '../components/CompressImagesSwitch.js';
import { DraftList } from '../components/DraftList.js';
import { FeaturedTargetPicker } from '../components/FeaturedTargetPicker.js';
import { ImageFilePicker } from '../components/ImageFilePicker.js';
import { ListSearchInput } from '../components/ListSearchInput.js';
import { R18Field } from '../components/R18Field.js';
import { RecommendationList } from '../components/Recommendation.js';
import { ScrollToBottomButton } from '../components/ScrollToBottomButton.js';
import {
  SeriesAutoFillFieldPicker,
  SeriesMetaSyncDialog,
} from '../components/SeriesMetaSyncDialog.js';
import { SeriesPicker } from '../components/SeriesPicker.js';
import { TagPicker } from '../components/TagPicker.js';
import { useServices } from '../context.js';
import { type DraftStore, editDraftId, findDraftForTarget } from '../editor/drafts.js';
import { filterByQuery, joinSearchParts, matchesQuery } from '../editor/filter.js';
import { formatBytes, prepareImageUpload, uploadNotice } from '../editor/image-upload.js';
import { IMAGE_ACCEPT, validateImageFile } from '../editor/images.js';
import {
  computeMetaSyncCandidates,
  groupMetaSyncCandidates,
  META_SYNC_FIELD_LABEL,
  type MetaSyncBefore,
  type MetaSyncGroup,
  mergeAutoFillFields,
  triggeredMetaSyncFields,
} from '../editor/meta-sync.js';
import { RecentProvider, useRecent } from '../editor/RecentProvider.js';
import { articleUsage, seriesUsage } from '../editor/recent.js';
import {
  EDITOR_KIND_LABEL,
  EDITOR_KINDS,
  type EditorKind,
  type EditorSearchHit,
  searchEditor,
  TAG_CATEGORY_LABEL,
} from '../editor/search.js';
import {
  prefillFromSeries,
  type SeriesPrefillResult,
  type SeriesPrefillTrace,
} from '../editor/series-prefill.js';
import { useDraftAutosave, useDraftBox, useDraftStore } from '../editor/useDraft.js';
import { imageSource } from '../lib/images.js';
import { useLibraryContext } from '../library/LibraryProvider.js';
import { type EditorEnter, type EditorEnterKind, editorEnter } from '../motion/editorMotion.js';
import { useEditorEnter } from '../motion/useEditorEnter.js';
import { useReducedMotion } from '../motion/useReducedMotion.js';
import { useSettingsContext } from '../settings/SettingsProvider.js';

type Tab = 'articles' | 'series' | 'authors' | 'tags' | 'images' | 'featured' | 'credits';

const TABS: { key: Tab; label: string }[] = [
  { key: 'articles', label: '文章' },
  { key: 'series', label: '系列' },
  { key: 'authors', label: '作者' },
  { key: 'tags', label: '标签' },
  { key: 'images', label: '图片' },
  { key: 'featured', label: '推荐语' },
  { key: 'credits', label: '鸣谢' },
];

const inputClass = 'tpr-paper-input';
const labelClass = 'text-[12px] font-semibold text-[var(--tpr-fg-2)]';
const buttonClass = 'tpr-btn-ghost min-h-[34px] px-3 text-[13px]';
const primaryClass = 'tpr-btn-primary min-h-[36px] px-4 text-[13.5px]';

function Field({
  label,
  hint,
  children,
  containerRef,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  /** 表单标题行需要挂局部入场时用；其余字段不传。 */
  containerRef?: React.Ref<HTMLLabelElement>;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: Field 的控件由 children 传入，label 会自然包裹
    <label ref={containerRef} className="flex flex-col gap-1.5">
      <span className={labelClass}>{label}</span>
      {children}
      {hint ? <span className="text-[12px] text-[var(--tpr-muted)]">{hint}</span> : null}
    </label>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const IMAGE_KIND_LABEL: Record<ImageAsset['kind'], string> = {
  cover: '封面',
  illustration: '插图',
  captioned: '配图',
  other: '其他',
};

function coverOptionLabel(image: ImageAsset): string {
  const kind = IMAGE_KIND_LABEL[image.kind];
  return image.caption ? `${image.caption}（${kind}）` : `${kind} · ${image.id}`;
}

/**
 * 封面字段：下拉选库里已有图片，或直接上传一张（Goal 17）。
 * 上传会立即写成 `kind='cover'` 的 ImageAsset，并自动选中，省掉“先去图片标签页再回来”的两步。
 * 按钮做成主按钮并显示缩略图，让「选封面」在文章表单里也一眼可见。
 */
function CoverField({
  images,
  value,
  onChange,
}: {
  images: ImageAsset[];
  value: string;
  onChange: (id: string) => void;
}) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const { settings, ready: settingsReady } = useSettingsContext();
  const recent = useRecent();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const selected = images.find((image) => image.id === value);
  const loaded = services.library.current();
  const previewUrl = selected && loaded ? imageSource(services.platform, loaded.dir, selected) : '';

  const upload = async (file: File): Promise<void> => {
    const invalid = validateImageFile(file);
    if (invalid !== null) {
      setMessage(invalid);
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const prepared = await prepareImageUpload(file, settings.compressImages);
      const caption = file.name.replace(/\.[^.]+$/, '');
      const id = await services.editor.saveImage({
        bytes: prepared.bytes,
        ext: prepared.ext,
        kind: 'cover',
        caption,
      });
      await refresh();
      recent.touch('image', [id]);
      onChange(id);
      setMessage(uploadNotice(prepared, file.name, '已上传并选中'));
    } catch (error) {
      setMessage(`上传失败：${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className={labelClass}>封面</span>
      <div className="flex items-center gap-2">
        {previewUrl !== '' ? (
          <img
            src={previewUrl}
            alt={selected?.caption ?? '当前封面'}
            className="h-10 w-10 shrink-0 rounded-md border border-[var(--tpr-border)] object-cover"
          />
        ) : null}
        <select
          className="tpr-paper-select min-w-0 flex-1"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">无封面</option>
          {images.map((image) => (
            <option key={image.id} value={image.id}>
              {coverOptionLabel(image)}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy || !settingsReady}
          onClick={() => inputRef.current?.click()}
          className="tpr-btn-secondary-accent min-h-[38px] shrink-0 px-3 text-[13px]"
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
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
          {busy ? '上传中…' : value === '' ? '选择封面图片' : '更换封面图片'}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          className="hidden"
          disabled={busy || !settingsReady}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void upload(file);
          }}
        />
      </div>
      <CompressImagesSwitch compact />
      <span className="text-[12px] text-[var(--tpr-muted)]">
        {message ??
          '上传的图片会存进数据库的 images/ 目录，并自动选中；也可在「图片」标签页统一管理。'}
      </span>
    </div>
  );
}

/**
 * 插图上传：与封面共用压缩、校验与 saveImage 流程，只是 `kind='illustration'`。
 * 上传成功后追加到当前插图 id 列表，立即出现在文章/系列里。
 */
function IllustrationUpload({
  value,
  onChange,
}: {
  value: string[];
  onChange: Dispatch<SetStateAction<string[]>>;
}) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const { settings, ready: settingsReady } = useSettingsContext();
  const recent = useRecent();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const upload = async (file: File): Promise<void> => {
    const invalid = validateImageFile(file);
    if (invalid !== null) {
      setMessage(invalid);
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const prepared = await prepareImageUpload(file, settings.compressImages);
      const id = await services.editor.saveImage({
        bytes: prepared.bytes,
        ext: prepared.ext,
        kind: 'illustration',
        caption: file.name.replace(/\.[^.]+$/, ''),
      });
      await refresh();
      recent.touch('image', [id]);
      onChange((current) => [...current, id]);
      setMessage(uploadNotice(prepared, file.name, '已上传插图'));
    } catch (error) {
      setMessage(`上传失败：${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className={labelClass}>上传插图</span>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || !settingsReady}
          onClick={() => inputRef.current?.click()}
          className="tpr-btn-ghost min-h-[36px] shrink-0 px-3 text-[13px]"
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
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
          {busy ? '上传中…' : '从本机上传插图'}
        </button>
        <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
          当前 {value.length} 张
        </span>
        <input
          ref={inputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          multiple
          className="hidden"
          disabled={busy || !settingsReady}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            void (async () => {
              for (const file of files) await upload(file);
            })();
          }}
        />
      </div>
      <CompressImagesSwitch compact />
      <span className="text-[12px] text-[var(--tpr-muted)]">
        {message ?? '上传的插图会追加到下方「插图」选择中，也可在「图片」标签页统一管理。'}
      </span>
    </div>
  );
}

/**
 * 编辑器页：整页套一层「最近使用」排序，按库隔离。
 * 文章/系列表单里的作者、译者、系列、标签、封面与插图候选列表读的是同一份记录。
 */
export function EditorPage() {
  const { snapshot } = useLibraryContext();
  return (
    <RecentProvider databaseId={snapshot?.manifest.databaseId ?? ''}>
      <EditorPageBody />
    </RecentProvider>
  );
}

function EditorPageBody() {
  const services = useServices();
  const { snapshot, refresh } = useLibraryContext();
  const [tab, setTab] = useState<Tab>('articles');
  // 只有用户主动切页签才计数；首屏与快照刷新不闪。
  const [tabToken, setTabToken] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeHit, setActiveHit] = useState(0);
  const [focus, setFocus] = useState<{ kind: EditorKind; id: string; token: number } | null>(null);
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  // 页签工具切换：激活标记闪一次，面板内容不参与入场。
  const receiptSeq = useRef(0);
  const [receiptEvent, setReceiptEvent] = useState<EditorEnter | null>(null);
  // 回执只在本次提交真正成功后闪一次；同样的文案连播两次也会各自闪。
  const noticeRef = useEditorEnter<HTMLParagraphElement>(receiptEvent, reduced);
  const activeTabRef = useEditorEnter<HTMLButtonElement>(
    tabToken > 0 ? editorEnter('tool', tab, tabToken) : null,
    reduced,
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const search = useMemo(
    () => (snapshot ? searchEditor(snapshot, query) : null),
    [snapshot, query],
  );

  useEffect(() => {
    const editId = searchParams.get('edit');
    if (!editId || !snapshot) return;
    const next = new URLSearchParams(searchParams);
    next.delete('edit');
    setSearchParams(next, { replace: true });
    if (!snapshot.maps.articles.has(editId)) {
      setError(`文章不存在：${editId}`);
      return;
    }
    setTab('articles');
    setQuery('');
    setSearchOpen(false);
    setActiveHit(0);
    setFocus({ kind: 'articles', id: editId, token: Date.now() });
    setError(null);
    setNotice(null);
  }, [searchParams, snapshot, setSearchParams]);

  if (!snapshot) {
    return (
      <div className="tpr-paper-stage flex flex-wrap items-center justify-between gap-4 p-6">
        <div className="min-w-0">
          <h2 className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]">
            还没有导入数据库
          </h2>
          <p className="mt-1 mb-0 text-[13.5px] text-[var(--tpr-fg-2)]">
            请先前往「导入数据库」拖入或下载一个 <code className="tpr-inline-code-pill">.tpr</code>{' '}
            书库包，再使用内置编辑器管理作品与元数据。
          </p>
        </div>
        <Link to="/import" className="tpr-btn-primary shrink-0 no-underline">
          前往导入书库
        </Link>
      </div>
    );
  }

  const hits = search?.hits ?? [];
  const matched = search ? EDITOR_KINDS.reduce((sum, kind) => sum + search.totals[kind], 0) : 0;

  const pickHit = (hit: EditorSearchHit): void => {
    setTab(hit.kind as Tab);
    setQuery('');
    setSearchOpen(false);
    setActiveHit(0);
    setFocus({ kind: hit.kind, id: hit.id, token: Date.now() });
    setError(null);
    setNotice(null);
  };

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!searchOpen) {
        // 第一次按 ↓ 只是把候选列表打开并停在第一项，不应跳过首项
        setSearchOpen(true);
        setActiveHit(0);
        return;
      }
      setActiveHit((current) => (hits.length === 0 ? 0 : Math.min(current + 1, hits.length - 1)));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveHit((current) => Math.max(current - 1, 0));
      return;
    }
    if (event.key === 'Enter') {
      // 列表已按 Esc 收起时，Enter 只负责重新打开，避免"看不见结果却跳走"
      if (!searchOpen) {
        setSearchOpen(true);
        return;
      }
      const hit = hits[activeHit];
      if (hit) {
        event.preventDefault();
        pickHit(hit);
      }
      return;
    }
    if (event.key === 'Escape') setSearchOpen(false);
  };

  const run = async (
    action: () => Promise<void>,
    done: string | (() => string),
    receipt?: RunReceipt,
  ): Promise<boolean> => {
    setError(null);
    setNotice(null);
    try {
      await action();
      await refresh();
      setNotice(typeof done === 'function' ? done() : done);
      // 只有真正提交成功（refresh 之后）才发事件：快照刷新、切页回来、自动保存都不会走到这里。
      if (receipt) {
        receiptSeq.current += 1;
        setReceiptEvent(editorEnter(receipt.kind, receipt.id, receiptSeq.current));
      }
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    }
  };

  /** 系列目录点击文章标题：切到「文章」页并复用 focus 机制打开该文章表单 */
  const openArticleFromSeries = (id: string): void => {
    setTab('articles');
    setError(null);
    setNotice(null);
    setFocus({ kind: 'articles', id, token: Date.now() });
  };

  const tabCount = (key: Tab): number => {
    switch (key) {
      case 'articles':
        return snapshot.articles.length;
      case 'series':
        return snapshot.series.length;
      case 'authors':
        return snapshot.authors.length;
      case 'tags':
        return snapshot.tags.length;
      case 'images':
        return snapshot.images.length;
      case 'featured':
        return snapshot.featured.length;
      case 'credits':
        return snapshot.credits.length;
    }
  };

  return (
    <section className="flex flex-col gap-5">
      {/* Editor Header Bar (matches editor.html) */}
      <div className="tpr-paper-card flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="mb-1 flex items-center gap-2">
              <span className="tpr-font-mono-num text-[11px] font-semibold tracking-wider text-[var(--tpr-meta)] uppercase">
                DATABASE EDITOR
              </span>
              <span className="text-[var(--tpr-border)]" aria-hidden="true">
                ·
              </span>
              <span className="text-[12px] text-[var(--tpr-muted)]">实时校验写入 · 重启后保留</span>
            </div>
            <h1 className="tpr-font-display m-0 text-[24px] leading-tight font-bold text-[var(--tpr-fg)]">
              数据库编辑器
            </h1>
            <p className="mt-1 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
              管理本地 <code className="tpr-inline-code-pill">.tpr</code>{' '}
              书库全部实体与关联元数据；所有改动立即写入{' '}
              <code className="tpr-font-mono-num">workspace/{'{databaseId}'}/</code>。
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Link to="/export" className="tpr-btn-secondary-accent min-h-[36px] no-underline">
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
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span>导出数据库</span>
            </Link>
          </div>
        </div>

        {/* Global Cross-Tab Search Combobox */}
        <div className="relative z-20">
          <div className="relative flex items-center">
            <svg
              className="pointer-events-none absolute left-3 h-4 w-4 text-[var(--tpr-muted)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7.5" />
              <path d="M20 20l-3.8-3.8" />
            </svg>
            <input
              type="text"
              role="combobox"
              aria-label="搜索编辑器内容"
              aria-expanded={searchOpen && Boolean(search)}
              aria-controls="editor-search-results"
              aria-activedescendant={
                searchOpen && hits[activeHit]
                  ? `editor-hit-${hits[activeHit].kind}-${hits[activeHit].id}`
                  : undefined
              }
              placeholder="搜索文章、系列、作者、标签、图片、推荐语、鸣谢…（不含正文）"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchOpen(true);
                setActiveHit(0);
              }}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => setTimeout(() => setSearchOpen(false), 120)}
              onKeyDown={onSearchKeyDown}
              className="tpr-paper-input pl-9 text-[13.5px]"
            />
          </div>
          {search && searchOpen ? (
            <div className="tpr-search-dropdown max-h-[26rem] overflow-auto p-2">
              <div
                id="editor-search-results"
                role="listbox"
                aria-label="编辑器搜索结果"
                className="flex flex-col gap-2"
              >
                {hits.length === 0 ? (
                  <p className="m-0 px-3 py-6 text-center text-sm text-[var(--tpr-muted)]">
                    没有匹配项。
                  </p>
                ) : null}
                {EDITOR_KINDS.map((kind) => {
                  const group = hits.filter((hit) => hit.kind === kind);
                  if (group.length === 0) return null;
                  return (
                    <div key={kind}>
                      <p className="m-0 px-2 pb-1 text-[11px] font-semibold tracking-[0.14em] text-[var(--tpr-muted)] uppercase">
                        {EDITOR_KIND_LABEL[kind]} · {search.totals[kind]}
                      </p>
                      <div className="flex flex-col">
                        {group.map((hit) => {
                          const index = hits.indexOf(hit);
                          return (
                            <div key={`${hit.kind}:${hit.id}`}>
                              <button
                                type="button"
                                role="option"
                                id={`editor-hit-${hit.kind}-${hit.id}`}
                                aria-selected={index === activeHit}
                                aria-label={`打开${EDITOR_KIND_LABEL[hit.kind]}《${hit.label}》`}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => pickHit(hit)}
                                onMouseEnter={() => setActiveHit(index)}
                                className={`tpr-entity-row py-1.5 ${
                                  index === activeHit ? 'is-active' : ''
                                }`}
                              >
                                <span className="truncate">{hit.label}</span>
                                {hit.detail ? (
                                  <span className="shrink-0 text-xs text-[var(--tpr-muted)]">
                                    {hit.detail}
                                  </span>
                                ) : null}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="m-0 mt-1 border-t border-[var(--tpr-border-soft)] px-2 pt-2 text-xs text-[var(--tpr-muted)]">
                共 {matched} 项匹配 · ↑↓ 选择，Enter 打开 · 只搜实体字段，不含正文
              </p>
            </div>
          ) : null}
        </div>
      </div>

      {/* Unified Top Error / Notice Banner */}
      {error ? (
        <div className="tpr-status-banner tpr-status-banner--danger" role="alert">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="tpr-btn-icon-only h-6 w-6 shrink-0 text-current"
            aria-label="关闭错误提示"
          >
            ✕
          </button>
        </div>
      ) : null}
      {notice ? (
        <p
          ref={noticeRef}
          role="status"
          className="tpr-status-banner tpr-status-banner--success m-0"
        >
          <span>{notice}</span>
        </p>
      ) : null}

      {/* 7 Entity Workspace Tabs (matches editor.html) */}
      <div className="tpr-editor-tabs-bar" role="tablist" aria-label="编辑器工作分区">
        <div className="flex items-center gap-1">
          {TABS.map((item) => (
            <button
              key={item.key}
              ref={tab === item.key && tabToken > 0 ? activeTabRef : null}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => {
                if (item.key !== tab) setTabToken((value) => value + 1);
                setTab(item.key);
                setError(null);
                setNotice(null);
              }}
              className={`tpr-editor-tab-btn ${tab === item.key ? 'is-active' : ''}`}
            >
              <span>{item.label}</span>
              <span className="tpr-tab-count-pill">{tabCount(item.key)}</span>
            </button>
          ))}
        </div>
      </div>

      {tab === 'articles' ? (
        <ArticlesPanel
          snapshot={snapshot}
          run={run}
          editor={services.editor}
          visibleIds={search ? search.ids.articles : null}
          focus={focus?.kind === 'articles' ? focus : null}
        />
      ) : null}
      {tab === 'series' ? (
        <SeriesPanel
          snapshot={snapshot}
          run={run}
          editor={services.editor}
          visibleIds={search ? search.ids.series : null}
          focus={focus?.kind === 'series' ? focus : null}
          onOpenArticle={openArticleFromSeries}
        />
      ) : null}
      {tab === 'authors' ? (
        <AuthorsPanel
          snapshot={snapshot}
          run={run}
          editor={services.editor}
          visibleIds={search ? search.ids.authors : null}
          focus={focus?.kind === 'authors' ? focus : null}
        />
      ) : null}
      {tab === 'tags' ? (
        <TagsPanel
          snapshot={snapshot}
          run={run}
          editor={services.editor}
          visibleIds={search ? search.ids.tags : null}
          focus={focus?.kind === 'tags' ? focus : null}
        />
      ) : null}
      {tab === 'images' ? (
        <ImagesPanel
          snapshot={snapshot}
          run={run}
          editor={services.editor}
          visibleIds={search ? search.ids.images : null}
          focus={focus?.kind === 'images' ? focus : null}
        />
      ) : null}
      {tab === 'featured' ? (
        <FeaturedPanel
          snapshot={snapshot}
          run={run}
          editor={services.editor}
          visibleIds={search ? search.ids.featured : null}
          focus={focus?.kind === 'featured' ? focus : null}
        />
      ) : null}
      {tab === 'credits' ? (
        <CreditsPanel
          snapshot={snapshot}
          run={run}
          editor={services.editor}
          visibleIds={search ? search.ids.credits : null}
          focus={focus?.kind === 'credits' ? focus : null}
        />
      ) : null}
    </section>
  );
}

interface RunReceipt {
  kind: EditorEnterKind;
  id: string;
}

type Run = (
  action: () => Promise<void>,
  done: string | (() => string),
  receipt?: RunReceipt,
) => Promise<boolean>;

/**
 * 搜索跳转：只在 focus.token 变化时执行一次。
 *
 * 不能把 snapshot / box / setEditing 放进依赖列表——保存后 `refresh()` 会换一份 snapshot，
 * 那些依赖会立刻把正在编辑（甚至带草稿）的表单重置掉。用 ref 保存最新回调，依赖只留 id/token。
 */
function useFocusJump(
  focus: { id: string; token: number } | null,
  onJump: (id: string) => void,
): void {
  const callback = useRef(onJump);
  const token = focus?.token;
  const id = focus?.id;

  useEffect(() => {
    callback.current = onJump;
  }, [onJump]);

  useEffect(() => {
    if (token === undefined || id === undefined) return;
    callback.current(id);
  }, [token, id]);
}

function PanelList<T>({
  items,
  selectedId,
  onSelect,
  render,
  empty,
}: {
  items: T[];
  selectedId: string | null;
  onSelect(item: T): void;
  render(item: T): React.ReactNode;
  empty?: string;
}) {
  return (
    <ul className="tpr-paper-card m-0 flex max-h-[30rem] flex-col gap-0.5 overflow-auto p-1.5">
      {items.length === 0 && empty ? (
        <li className="list-none px-3 py-8 text-center text-[13px] text-[var(--tpr-muted)]">
          {empty}
        </li>
      ) : null}
      {items.map((item) => {
        const id = (item as { id: string }).id;
        return (
          <li key={id} className="list-none">
            <button
              type="button"
              onClick={() => onSelect(item)}
              className={`tpr-entity-row ${selectedId === id ? 'is-active' : ''}`}
            >
              {render(item)}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function PickerRow({
  title,
  options,
  value,
  onChange,
}: {
  title: string;
  options: { id: string; label: string }[];
  value: string[];
  onChange(next: string[]): void;
}) {
  const [query, setQuery] = useState('');
  const matched = new Set(
    filterByQuery(options, query, (option) => joinSearchParts([option.label, option.id])).map(
      (option) => option.id,
    ),
  );
  const visibleOptions = options.filter(
    (option) => matched.has(option.id) || value.includes(option.id),
  );
  return (
    <div className="flex flex-col gap-1.5">
      <span className={labelClass}>{title}</span>
      <ListSearchInput
        value={query}
        onChange={setQuery}
        ariaLabel={`搜索${title}`}
        placeholder={`搜索${title}…`}
      />
      <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-1.5 overflow-auto rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-2.5">
        {options.length === 0 ? (
          <span className="text-xs text-[var(--tpr-muted)]">还没有可选条目</span>
        ) : visibleOptions.length === 0 ? (
          <span className="text-xs text-[var(--tpr-muted)]">没有匹配的条目</span>
        ) : null}
        {visibleOptions.map((option) => (
          <label
            key={option.id}
            className="flex cursor-pointer items-center gap-1.5 text-[13px] text-[var(--tpr-fg)]"
          >
            <input
              type="checkbox"
              className="tpr-checkbox h-4 w-4"
              checked={value.includes(option.id)}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...value, option.id]
                    : value.filter((id) => id !== option.id),
                )
              }
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  );
}

function ArticlesPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
}) {
  const library = useLibraryContext();
  const services = useServices();
  const recent = useRecent();
  const databaseId = services.library.current()?.databaseId ?? '';
  const store = useDraftStore(databaseId);
  const box = useDraftBox<ArticleDraftPayload>(store, 'article');
  const [editing, setEditing] = useState<ArticleMeta | null>(null);
  const [creating, setCreating] = useState(false);
  const [draftPayload, setDraftPayload] = useState<ArticleDraftPayload | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [exportQuery, setExportQuery] = useState('');
  const [draftNotice, setDraftNotice] = useState<string | null>(null);

  const openExisting = (article: ArticleMeta) => {
    if (editing?.id === article.id && box.draftId) return;
    const existing = findDraftForTarget(store.list(), 'article', article.id);
    box.activate(existing?.id ?? editDraftId('article', article.id));
    setEditing(article);
    setCreating(false);
    setDraftPayload((existing?.payload as ArticleDraftPayload | undefined) ?? null);
    setDraftNotice(null);
  };

  const openDraft = (id: string) => {
    const draft = box.open(id);
    if (!draft) return;
    if (draft.targetId) {
      const target = snapshot.articles.find((article) => article.id === draft.targetId);
      if (!target) {
        box.discard(draft.id);
        setDraftNotice('这条草稿对应的文章已不存在，已丢弃。');
        return;
      }
      setEditing(target);
      setCreating(false);
      setDraftPayload((draft.payload as ArticleDraftPayload | undefined) ?? null);
      setDraftNotice(null);
      return;
    }
    setEditing(null);
    setCreating(true);
    setDraftPayload((draft.payload as ArticleDraftPayload | undefined) ?? null);
    setDraftNotice(null);
  };

  const startNew = () => {
    box.start();
    setEditing(null);
    setCreating(true);
    setDraftPayload(null);
    setDraftNotice(null);
  };

  const closeForm = () => {
    setEditing(null);
    setCreating(false);
    setDraftPayload(null);
    setDraftNotice(null);
    box.close();
  };

  const togglePicked = (id: string) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const visible = sortByUpdatedAtDesc(
    visibleIds
      ? snapshot.articles.filter((article) => visibleIds.has(article.id))
      : snapshot.articles,
  );

  const exportMatchedIds = new Set(
    filterByQuery(snapshot.articles, exportQuery, (article) =>
      joinSearchParts([
        article.title,
        article.summary,
        article.seriesId ? snapshot.maps.series.get(article.seriesId)?.title : undefined,
        ...article.authorIds.map((id) => snapshot.maps.authors.get(id)?.canonicalName),
      ]),
    ).map((article) => article.id),
  );
  const exportVisible = snapshot.articles.filter(
    (article) => exportMatchedIds.has(article.id) || picked.has(article.id),
  );

  useFocusJump(focus, (id) => {
    const target = snapshot.articles.find((article) => article.id === id);
    if (target) openExisting(target);
  });

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
      <div className="flex flex-col gap-3">
        <button type="button" className={primaryClass} onClick={startNew}>
          新建文章
        </button>
        {draftNotice ? (
          <p className="tpr-status-banner tpr-status-banner--danger px-2.5 py-1.5 text-xs">
            {draftNotice}
          </p>
        ) : null}
        <DraftList
          drafts={box.drafts}
          selectedId={box.draftId}
          onOpen={(draft) => openDraft(draft.id)}
          onDelete={(id) => {
            const wasOpen = box.draftId === id;
            box.discard(id);
            if (wasOpen) closeForm();
          }}
        />
        <details className="tpr-paper-card tpr-details px-3.5 py-2.5 text-sm">
          <summary className="cursor-pointer select-none text-[13px] font-medium text-[var(--tpr-fg-2)]">
            多选导出（已选 {picked.size}）
          </summary>
          <div className="mt-2 flex flex-col gap-1.5">
            <ListSearchInput
              value={exportQuery}
              onChange={setExportQuery}
              ariaLabel="搜索要导出的文章"
              placeholder="搜索标题、简介、系列或作者…"
            />
            <div className="flex max-h-48 flex-col gap-1 overflow-auto">
              {exportVisible.length === 0 ? (
                <span className="text-xs text-[var(--tpr-muted)]">没有匹配的文章。</span>
              ) : null}
              {exportVisible.map((article) => (
                <label key={article.id} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={picked.has(article.id)}
                    onChange={() => togglePicked(article.id)}
                  />
                  <span className="truncate">{article.title}</span>
                </label>
              ))}
            </div>
          </div>
          <button
            type="button"
            className={`${buttonClass} mt-2 w-full`}
            disabled={picked.size === 0 || library.busy}
            onClick={() => void library.exportSelection({ articles: [...picked] })}
          >
            导出选中（{picked.size}）
          </button>
        </details>
        <PanelList
          items={visible}
          selectedId={editing?.id ?? null}
          empty="没有匹配的文章。"
          onSelect={openExisting}
          render={(article) => {
            const position = articleSeriesPosition(snapshot, article.id);
            return (
              <>
                <span className="truncate">{article.title}</span>
                {hasR18PlotTag(snapshot, article.plotTagIds) ? <R18Badge /> : null}
                <span className="shrink-0 text-xs text-[var(--tpr-muted)]">
                  {article.type === 'short'
                    ? '短篇'
                    : position
                      ? `第 ${position.index} 篇`
                      : '系列'}
                </span>
              </>
            );
          }}
        />
      </div>

      {creating || editing ? (
        <ArticleForm
          key={box.draftId ?? editing?.id ?? 'new'}
          snapshot={snapshot}
          initial={editing}
          draft={draftPayload}
          draftId={box.draftId}
          draftStore={store}
          onCancel={closeForm}
          onDraftSaved={box.refresh}
          isDraftDiscarded={box.wasDiscarded}
          onSubmit={async (draft) => {
            const ok = await run(
              async () => {
                await editor.saveArticle(draft);
                // 保存成功才算「用过」：作者/译者/系列/标签/图片提到各列表最前
                recent.touchUsage(articleUsage(draft));
              },
              '文章已保存',
              { kind: 'notice', id: editing?.id ?? 'new' },
            );
            if (!ok) return;
            if (box.draftId) box.discard(box.draftId);
            closeForm();
          }}
          onExport={
            editing ? () => void library.exportSelection({ articles: [editing.id] }) : undefined
          }
          onDelete={
            editing
              ? async () => {
                  if (!window.confirm(`删除《${editing.title}》？该操作会同时更新系列目录与精选。`))
                    return;
                  const deletedId = editing.id;
                  const ok = await run(
                    async () => {
                      await editor.deleteArticle(deletedId);
                    },
                    '文章已删除',
                    { kind: 'notice', id: deletedId },
                  );
                  if (!ok) return;
                  box.discard(editDraftId('article', deletedId));
                  closeForm();
                }
              : undefined
          }
        />
      ) : (
        <p className="m-0 rounded-xl border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-4 py-10 text-center text-[13.5px] text-[var(--tpr-muted)]">
          从左侧选择一篇文章，或新建一篇。
        </p>
      )}
    </div>
  );
}

export interface ArticleDraftPayload {
  title: string;
  summary: string;
  content: string;
  authorIds: string[];
  translatorIds: string[];
  characterTagIds: string[];
  plotTagIds: string[];
  seriesId: string;
  coverImageId: string;
  illustrationImageIds: string[];
  sourceUrl: string;
}

const EMPTY_ARTICLE_PAYLOAD: ArticleDraftPayload = {
  title: '',
  summary: '',
  content: '',
  authorIds: [],
  translatorIds: [],
  characterTagIds: [],
  plotTagIds: [],
  seriesId: '',
  coverImageId: '',
  illustrationImageIds: [],
  sourceUrl: '',
};

/** 预填结果的一句话说明；没有可说的就返回 null（不显示提示条）。 */
function describePrefill(host: Series | null, result: SeriesPrefillResult): string | null {
  const filledText = result.filled.map((field) => META_SYNC_FIELD_LABEL[field]).join('、');
  const revertedText = result.reverted.map((field) => META_SYNC_FIELD_LABEL[field]).join('、');
  if (!host) {
    return revertedText ? `已撤回上一次自动填上的${revertedText}。` : null;
  }
  if (filledText) {
    const tail = revertedText ? `同时撤回了上一次填的${revertedText}。` : '';
    return `已按《${host.title}》自动填上：${filledText}。只填空字段，可以继续修改。${tail}`;
  }
  if (host.autoFillFields.length === 0) {
    return `《${host.title}》还没开启自动填。在「系列」页勾上「未来加入本系列的文章自动填上」，新文章就会自动带上这些字段。`;
  }
  const policyText = host.autoFillFields.map((field) => META_SYNC_FIELD_LABEL[field]).join('、');
  return `《${host.title}》的自动填策略是${policyText}，但这些字段都已有值，未覆盖。`;
}

function ArticleForm({
  snapshot,
  initial,
  draft,
  draftId,
  draftStore,
  onSubmit,
  onCancel,
  onDelete,
  onExport,
  onDraftSaved,
  isDraftDiscarded,
}: {
  snapshot: DBSnapshot;
  initial: ArticleMeta | null;
  draft?: ArticleDraftPayload | null;
  draftId?: string | null;
  draftStore?: DraftStore | null;
  onSubmit(draft: Parameters<Editor['saveArticle']>[0]): Promise<void>;
  onCancel(): void;
  onDelete?: (() => Promise<void>) | undefined;
  onExport?: (() => void) | undefined;
  onDraftSaved?: (() => void) | undefined;
  isDraftDiscarded?: ((id: string) => boolean) | undefined;
}) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  // 表单挂载即代表打开/新建成功：只在标题一行闪一次，正文与其余字段保持静态。
  const titleEnterRef = useEditorEnter<HTMLLabelElement>(
    editorEnter('article', initial?.id ?? 'new', 0),
    reduced,
  );
  const [title, setTitle] = useState(draft?.title ?? initial?.title ?? '');
  const [summary, setSummary] = useState(draft?.summary ?? initial?.summary ?? '');
  const [content, setContent] = useState<string | null>(
    draft ? draft.content : initial ? null : '',
  );
  const [authorIds, setAuthorIds] = useState<string[]>(
    draft?.authorIds ?? initial?.authorIds ?? [],
  );
  const [translatorIds, setTranslatorIds] = useState<string[]>(
    draft?.translatorIds ?? initial?.translatorIds ?? [],
  );
  const [characterTagIds, setCharacterTagIds] = useState<string[]>(
    draft?.characterTagIds ?? initial?.characterTagIds ?? [],
  );
  const [plotTagIds, setPlotTagIds] = useState<string[]>(
    draft?.plotTagIds ?? initial?.plotTagIds ?? [],
  );
  const [seriesId, setSeriesId] = useState(draft?.seriesId ?? initial?.seriesId ?? '');
  const [coverImageId, setCoverImageId] = useState(
    draft?.coverImageId ?? initial?.coverImageId ?? '',
  );
  const [illustrationImageIds, setIllustrationImageIds] = useState<string[]>(
    draft?.illustrationImageIds ?? initial?.illustrationImageIds ?? [],
  );
  const [sourceUrl, setSourceUrl] = useState(draft?.sourceUrl ?? initial?.sourceUrl ?? '');
  /** 系列预填留下的痕迹：字段 → 当初写进表单的值。只用来判断「这个值是我填的，可以撤回」。 */
  const [prefillTrace, setPrefillTrace] = useState<SeriesPrefillTrace>({});
  const [prefillNotice, setPrefillNotice] = useState<string | null>(null);
  const [baselineContent, setBaselineContent] = useState<string | null>(initial ? null : '');
  const [contentLoadFailed, setContentLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const documentInputRef = useRef<HTMLInputElement | null>(null);
  /** 底部操作行：正文很长时它被挡在视口下方，「直达底部」据此判断要不要出现。 */
  const actionRowRef = useRef<HTMLDivElement | null>(null);

  const draftPayload = useMemo<ArticleDraftPayload | null>(
    () =>
      content === null
        ? null
        : {
            title,
            summary,
            content,
            authorIds,
            translatorIds,
            characterTagIds,
            plotTagIds,
            seriesId,
            coverImageId,
            illustrationImageIds,
            sourceUrl,
          },
    [
      content,
      title,
      summary,
      authorIds,
      translatorIds,
      characterTagIds,
      plotTagIds,
      seriesId,
      coverImageId,
      illustrationImageIds,
      sourceUrl,
    ],
  );
  const baselinePayload = useMemo<ArticleDraftPayload | null>(() => {
    if (!initial) return EMPTY_ARTICLE_PAYLOAD;
    if (baselineContent === null) return null;
    return {
      title: initial.title,
      summary: initial.summary,
      content: baselineContent,
      authorIds: initial.authorIds,
      translatorIds: initial.translatorIds,
      characterTagIds: initial.characterTagIds,
      plotTagIds: initial.plotTagIds,
      seriesId: initial.seriesId ?? '',
      coverImageId: initial.coverImageId ?? '',
      illustrationImageIds: initial.illustrationImageIds ?? [],
      sourceUrl: initial.sourceUrl ?? '',
    };
  }, [initial, baselineContent]);

  const { error: draftError } = useDraftAutosave({
    store: draftStore ?? null,
    draftId: draftId ?? null,
    kind: 'article',
    label: title.trim() || '未命名文章',
    payload: draftPayload,
    enabled: Boolean(draftId && draftStore),
    baseline: baselinePayload,
    ...(initial ? { targetId: initial.id } : {}),
    ...(onDraftSaved ? { onSaved: onDraftSaved } : {}),
    ...(isDraftDiscarded ? { isDiscarded: isDraftDiscarded } : {}),
  });

  /** 导入 .txt / .docx：替换正文；正文非空时先确认（受控 textarea 的 Ctrl+Z 不可靠） */
  const importDocumentFile = (file: File): void => {
    const invalid = validateDocumentFile(file);
    if (invalid !== null) {
      setImportNotice(invalid);
      return;
    }
    if (content !== null && content.trim() !== '') {
      if (!window.confirm('正文已有内容，导入会替换当前正文，确定？')) return;
    }
    setImportBusy(true);
    setImportNotice(null);
    void importDocument(file)
      .then((result) => {
        setContent(result.text);
        const notice = result.notices.length > 0 ? `；${result.notices.join('；')}` : '';
        const size = formatBytes(result.bytes);
        setImportNotice(
          `已导入 ${file.name}：${result.format.toUpperCase()} · ${result.paragraphs} 段 · ${size}${notice}`,
        );
      })
      .catch((error: unknown) => setImportNotice(`导入失败：${errorText(error)}`))
      .finally(() => setImportBusy(false));
  };

  const initialId = initial?.id ?? null;
  const hasDraft = Boolean(draft);
  useEffect(() => {
    // 草稿里的正文以草稿为准；编辑态即使有草稿也要读原正文，作为「是否改过」的基线
    if (!initialId) {
      setBaselineContent('');
      setContentLoadFailed(false);
      if (!hasDraft) setContent('');
      return;
    }
    let cancelled = false;
    if (!hasDraft) setContent(null);
    setContentLoadFailed(false);
    void services.library.readContent(initialId).then(
      (text) => {
        if (cancelled) return;
        setBaselineContent(text);
        setContentLoadFailed(false);
        if (!hasDraft) setContent(text);
      },
      () => {
        if (cancelled) return;
        setBaselineContent('');
        // 读取失败时让正文保持 null：保存元数据不会把空正文写回原文件。
        setContentLoadFailed(true);
        if (!hasDraft) setContent(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [hasDraft, initialId, services]);

  /**
   * 最近使用排序：本机上次保存时用过的作者 / 译者 / 系列 / 角色与情节标签 / 图片排到列表前面，
   * 其余保持快照顺序。只改「候选列表的展示顺序」，不改保存值。
   */
  const recent = useRecent();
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
  const imageOptions = recent.order('image', snapshot.images);

  /** 当前文章在所属系列里的编号（新选系列时为 null） */
  const position = initial ? articleSeriesPosition(snapshot, initial.id) : null;
  const selectedSeries = seriesId
    ? snapshot.series.find((series) => series.id === seriesId)
    : undefined;

  /**
   * 选中系列时立刻按该系列的自动填策略预填空字段（Goal 29）。
   *
   * 只在表单里生效、不写库：预填后字段非空，core 落库那步的 `fillFromSeries` 自然变成空操作，
   * 不会二次覆盖。换系列或选回「不属于系列」时，只撤回「当初是我填的、且用户没改过」的值。
   */
  const changeSeries = (nextId: string): void => {
    const host = nextId ? (snapshot.series.find((series) => series.id === nextId) ?? null) : null;
    const result = prefillFromSeries(
      host,
      { authorIds, translatorIds, coverImageId, sourceUrl },
      prefillTrace,
    );
    setSeriesId(nextId);
    setAuthorIds(result.values.authorIds);
    setTranslatorIds(result.values.translatorIds);
    setCoverImageId(result.values.coverImageId);
    setSourceUrl(result.values.sourceUrl);
    setPrefillTrace(result.trace);
    setPrefillNotice(describePrefill(host, result));
  };

  /** 表单内新建标签：按名称/别名判重，复用则返回现有 id；创建后刷新快照让列表立即可见。 */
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

  return (
    <form
      className="tpr-paper-card flex flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        void onSubmit({
          ...(initial ? { id: initial.id } : {}),
          type: seriesId ? 'series-entry' : 'short',
          title,
          summary,
          ...(initial ? (content === null ? {} : { content }) : { content: content ?? '' }),
          authorIds,
          translatorIds,
          characterTagIds,
          plotTagIds,
          ...(seriesId ? { seriesId } : {}),
          // 空值传 null 表示「清空」；省略则表示「保留原值」（Goal 28）
          coverImageId: coverImageId === '' ? null : coverImageId,
          illustrationImageIds,
          sourceUrl: sourceUrl.trim() === '' ? null : sourceUrl.trim(),
        }).finally(() => setBusy(false));
      }}
    >
      {draftError ? (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          草稿未保存：{draftError}
        </p>
      ) : null}
      {draft ? (
        <p className="m-0 rounded-lg border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] px-3 py-2 text-xs text-[var(--tpr-accent-text)]">
          已恢复未保存的草稿；保存或取消前，改动会继续自动保留。
        </p>
      ) : null}
      <Field label="标题" containerRef={titleEnterRef}>
        <input
          className={inputClass}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          required
        />
      </Field>

      <Field label="简介">
        <textarea
          className={inputClass}
          rows={2}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
        />
      </Field>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={labelClass}>正文（Markdown）</span>
          <button
            type="button"
            className={buttonClass}
            disabled={importBusy || (content === null && !contentLoadFailed)}
            onClick={() => documentInputRef.current?.click()}
          >
            <svg
              className="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>{' '}
            {importBusy ? '导入中…' : '导入 .txt / .docx'}
          </button>
          <input
            ref={documentInputRef}
            type="file"
            accept={DOCUMENT_ACCEPT}
            className="hidden"
            disabled={importBusy || (content === null && !contentLoadFailed)}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) importDocumentFile(file);
            }}
          />
        </div>
        <textarea
          aria-label="正文（Markdown）"
          className={`${inputClass} font-mono`}
          rows={12}
          value={content ?? ''}
          onChange={(event) => setContent(event.target.value)}
          placeholder={
            content === null
              ? contentLoadFailed
                ? '正文读取失败；可直接输入新正文，留空保存会保留原正文'
                : '正在读取正文…'
              : '# 标题\n\n正文…'
          }
        />
        <span className="text-xs text-[var(--tpr-muted)]">
          {importNotice ??
            (contentLoadFailed && content === null
              ? '正文读取失败；未修改正文时保存不会覆盖原正文。'
              : '保存后写到 articles/{id}.md；编辑元数据时不会覆盖正文。导入的 .txt / .docx 只取纯文字（不含图片与表格样式）。')}
        </span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span className={labelClass}>系列</span>
          <SeriesPicker series={seriesOptions} value={seriesId} onChange={changeSeries} />
          <span className="text-xs text-[var(--tpr-muted)]">
            {selectedSeries
              ? position && position.series.id === selectedSeries.id
                ? `当前为《${selectedSeries.title}》第 ${position.index} 篇（保存不会改变位置）`
                : `保存后会加在《${selectedSeries.title}》目录末尾`
              : '不属于系列的文章会保存为短篇'}
          </span>
          {prefillNotice ? (
            <span className="text-xs text-[var(--tpr-muted)]">{prefillNotice}</span>
          ) : null}
        </div>
        <Field label="原出处">
          <input
            className={inputClass}
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
            placeholder="https://…"
          />
        </Field>
      </div>

      <AuthorPicker title="作者" authors={authors} value={authorIds} onChange={setAuthorIds} />
      <AuthorPicker
        title="译者"
        authors={translators}
        value={translatorIds}
        onChange={setTranslatorIds}
      />
      <TagPicker
        title="角色标签"
        category="character"
        options={characterTags}
        value={characterTagIds}
        onChange={setCharacterTagIds}
        onCreate={(name) => createTag('character', name)}
      />
      <R18Field
        plotTagIds={plotTagIds}
        plotTags={plotTags}
        onChange={setPlotTagIds}
        onCreate={(name) => createTag('plot', name)}
      />
      <TagPicker
        title="情节标签"
        category="plot"
        options={plotTags}
        value={plotTagIds}
        onChange={setPlotTagIds}
        onCreate={(name) => createTag('plot', name)}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <CoverField images={imageOptions} value={coverImageId} onChange={setCoverImageId} />
        <PickerRow
          title="插图（可多选）"
          options={imageOptions.map((image) => ({
            id: image.id,
            label: image.caption ?? image.id,
          }))}
          value={illustrationImageIds}
          onChange={setIllustrationImageIds}
        />
      </div>
      <IllustrationUpload value={illustrationImageIds} onChange={setIllustrationImageIds} />

      <div ref={actionRowRef} className="flex items-center gap-2">
        <button type="submit" className={primaryClass} disabled={busy}>
          {busy ? '保存中…' : '保存'}
        </button>
        <button type="button" className={buttonClass} onClick={onCancel}>
          取消
        </button>
        {onExport ? (
          <button type="button" className={buttonClass} onClick={onExport}>
            导出这篇
          </button>
        ) : null}
        {onDelete ? (
          <button
            type="button"
            className="tpr-btn-danger ml-auto min-h-[34px] px-3 text-[13px]"
            onClick={() => void onDelete()}
          >
            删除
          </button>
        ) : null}
      </div>
      <ScrollToBottomButton targetRef={actionRowRef} />
    </form>
  );
}

export interface SeriesDraftPayload {
  title: string;
  summary: string;
  status: 'ongoing' | 'completed';
  articleIds: string[];
  authorIds: string[];
  translatorIds: string[];
  characterTagIds: string[];
  plotTagIds: string[];
  coverImageId: string;
  illustrationImageIds: string[];
  sourceUrl: string;
  autoFillFields: SeriesAutoFillField[];
}

const EMPTY_SERIES_PAYLOAD: SeriesDraftPayload = {
  title: '',
  summary: '',
  status: 'ongoing',
  articleIds: [],
  authorIds: [],
  translatorIds: [],
  characterTagIds: [],
  plotTagIds: [],
  coverImageId: '',
  illustrationImageIds: [],
  sourceUrl: '',
  autoFillFields: [],
};

function SeriesPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
  onOpenArticle,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
  onOpenArticle?: ((id: string) => void) | undefined;
}) {
  const services = useServices();
  const recent = useRecent();
  const databaseId = services.library.current()?.databaseId ?? '';
  const store = useDraftStore(databaseId);
  const box = useDraftBox<SeriesDraftPayload>(store, 'series');
  const [editing, setEditing] = useState<Series | null>(null);
  const [creating, setCreating] = useState(false);
  const [draftPayload, setDraftPayload] = useState<SeriesDraftPayload | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);

  const openExisting = (series: Series) => {
    if (editing?.id === series.id && box.draftId) return;
    const existing = findDraftForTarget(store.list(), 'series', series.id);
    box.activate(existing?.id ?? editDraftId('series', series.id));
    setEditing(series);
    setCreating(false);
    setDraftPayload((existing?.payload as SeriesDraftPayload | undefined) ?? null);
    setDraftNotice(null);
  };

  const openDraft = (id: string) => {
    const draft = box.open(id);
    if (!draft) return;
    if (draft.targetId) {
      const target = snapshot.series.find((series) => series.id === draft.targetId);
      if (!target) {
        box.discard(draft.id);
        setDraftNotice('这条草稿对应的系列已不存在，已丢弃。');
        return;
      }
      setEditing(target);
      setCreating(false);
      setDraftPayload((draft.payload as SeriesDraftPayload | undefined) ?? null);
      setDraftNotice(null);
      return;
    }
    setEditing(null);
    setCreating(true);
    setDraftPayload((draft.payload as SeriesDraftPayload | undefined) ?? null);
    setDraftNotice(null);
  };

  const startNew = () => {
    box.start();
    setEditing(null);
    setCreating(true);
    setDraftPayload(null);
    setDraftNotice(null);
  };

  const visible = sortByUpdatedAtDesc(
    visibleIds ? snapshot.series.filter((series) => visibleIds.has(series.id)) : snapshot.series,
  );

  useFocusJump(focus, (id) => {
    const target = snapshot.series.find((series) => series.id === id);
    if (target) openExisting(target);
  });

  const closeForm = () => {
    setEditing(null);
    setCreating(false);
    setDraftPayload(null);
    setDraftNotice(null);
    box.close();
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
      <div className="flex flex-col gap-3">
        <button type="button" className={primaryClass} onClick={startNew}>
          新建系列
        </button>
        {draftNotice ? (
          <p className="tpr-status-banner tpr-status-banner--danger px-2.5 py-1.5 text-xs">
            {draftNotice}
          </p>
        ) : null}
        <DraftList
          drafts={box.drafts}
          selectedId={box.draftId}
          onOpen={(draft) => openDraft(draft.id)}
          onDelete={(id) => {
            const wasOpen = box.draftId === id;
            box.discard(id);
            if (wasOpen) closeForm();
          }}
        />
        <PanelList
          items={visible}
          empty="没有匹配的系列。"
          selectedId={editing?.id ?? null}
          onSelect={openExisting}
          render={(series) => (
            <>
              <span className="truncate">{series.title}</span>
              {hasR18PlotTag(snapshot, series.plotTagIds) ? <R18Badge /> : null}
              <span className="shrink-0 text-xs text-[var(--tpr-muted)]">
                {series.articleIds.length} 篇
              </span>
            </>
          )}
        />
      </div>

      {creating || editing ? (
        <SeriesForm
          key={box.draftId ?? editing?.id ?? 'new'}
          snapshot={snapshot}
          initial={editing}
          draft={draftPayload}
          draftId={box.draftId}
          draftStore={store}
          onOpenArticle={onOpenArticle}
          onCancel={closeForm}
          onDraftSaved={box.refresh}
          isDraftDiscarded={box.wasDiscarded}
          onSubmit={async (draft, items) => {
            let seriesId = '';
            const ok = await run(
              async () => {
                seriesId = await editor.saveSeries(draft);
                // 保存成功才算「用过」：作者/译者/标签/图片提到各列表最前
                recent.touchUsage(seriesUsage(draft));
              },
              '系列已保存',
              { kind: 'notice', id: editing?.id ?? 'new' },
            );
            if (!ok) return;
            if (box.draftId) box.discard(box.draftId);
            closeForm();
            if (items.length === 0) return;
            let synced = 0;
            await run(
              async () => {
                try {
                  synced = await editor.applySeriesMetaSync(seriesId, items);
                } catch (cause) {
                  throw new Error(`系列已保存，但同步文章失败：${errorText(cause)}`);
                }
              },
              () => `系列已保存，同步了 ${synced} 处`,
              { kind: 'notice', id: seriesId },
            );
          }}
          onDelete={
            editing
              ? async () => {
                  if (!window.confirm(`删除《${editing.title}》？系列内文章会变成短篇。`)) return;
                  const deletedId = editing.id;
                  const ok = await run(
                    async () => {
                      await editor.deleteSeries(deletedId);
                      recent.forget([deletedId]);
                    },
                    '系列已删除',
                    { kind: 'notice', id: deletedId },
                  );
                  if (!ok) return;
                  box.discard(editDraftId('series', deletedId));
                  closeForm();
                }
              : undefined
          }
        />
      ) : (
        <p className="m-0 rounded-xl border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-4 py-10 text-center text-[13.5px] text-[var(--tpr-muted)]">
          从左侧选择一个系列，或新建一个。
        </p>
      )}
    </div>
  );
}

/** 保存被「是否同步到文章」的弹窗挡住时的暂存：等用户确认、跳过或取消。 */
type PendingSync = {
  draft: Parameters<Editor['saveSeries']>[0];
  autoFillFields: SeriesAutoFillField[];
  groups: MetaSyncGroup[];
  newMemberCount: number;
  titles: ReadonlyMap<string, string>;
};

function SeriesForm({
  snapshot,
  initial,
  draft,
  draftId,
  draftStore,
  onOpenArticle,
  onSubmit,
  onCancel,
  onDelete,
  onDraftSaved,
  isDraftDiscarded,
}: {
  snapshot: DBSnapshot;
  initial: Series | null;
  draft?: SeriesDraftPayload | null;
  draftId?: string | null;
  draftStore?: DraftStore | null;
  onOpenArticle?: ((id: string) => void) | undefined;
  onSubmit(draft: Parameters<Editor['saveSeries']>[0], items: SeriesMetaSyncItem[]): Promise<void>;
  onCancel(): void;
  onDelete?: (() => Promise<void>) | undefined;
  onDraftSaved?: (() => void) | undefined;
  isDraftDiscarded?: ((id: string) => boolean) | undefined;
}) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  const titleEnterRef = useEditorEnter<HTMLLabelElement>(
    editorEnter('series', initial?.id ?? 'new', 0),
    reduced,
  );
  // 与文章表单同一套「最近使用」桶：作者 / 译者分别排，标签按类别排，封面与插图共用图片桶
  const recent = useRecent();
  const authors = recent.order('author', snapshot.authors);
  const translators = recent.order('translator', snapshot.authors);
  const characterTags = recent.order(
    'tag:character',
    snapshot.tags.filter((tag) => tag.category === 'character'),
  );
  const plotTags = recent.order(
    'tag:plot',
    snapshot.tags.filter((tag) => tag.category === 'plot'),
  );
  const imageOptions = recent.order('image', snapshot.images);
  const [title, setTitle] = useState(draft?.title ?? initial?.title ?? '');
  const [summary, setSummary] = useState(draft?.summary ?? initial?.summary ?? '');
  const [status, setStatus] = useState<'ongoing' | 'completed'>(
    draft?.status ?? initial?.status ?? 'ongoing',
  );
  const [articleIds, setArticleIds] = useState<string[]>(
    draft?.articleIds ?? initial?.articleIds ?? [],
  );
  const [authorIds, setAuthorIds] = useState<string[]>(
    draft?.authorIds ?? initial?.authorIds ?? [],
  );
  const [translatorIds, setTranslatorIds] = useState<string[]>(
    draft?.translatorIds ?? initial?.translatorIds ?? [],
  );
  const [characterTagIds, setCharacterTagIds] = useState<string[]>(
    draft?.characterTagIds ?? initial?.characterTagIds ?? [],
  );
  const [plotTagIds, setPlotTagIds] = useState<string[]>(
    draft?.plotTagIds ?? initial?.plotTagIds ?? [],
  );
  const [coverImageId, setCoverImageId] = useState(
    draft?.coverImageId ?? initial?.coverImageId ?? '',
  );
  const [illustrationImageIds, setIllustrationImageIds] = useState<string[]>(
    draft?.illustrationImageIds ?? initial?.illustrationImageIds ?? [],
  );
  const [sourceUrl, setSourceUrl] = useState(draft?.sourceUrl ?? initial?.sourceUrl ?? '');
  const [autoFillFields, setAutoFillFields] = useState<SeriesAutoFillField[]>(
    draft?.autoFillFields ?? initial?.autoFillFields ?? [],
  );
  const [pending, setPending] = useState<PendingSync | null>(null);
  const [busy, setBusy] = useState(false);
  /** 底部操作行：和文章表单一样，「直达底部」看它有没有整个进视口。 */
  const actionRowRef = useRef<HTMLDivElement | null>(null);

  const draftPayload = useMemo<SeriesDraftPayload>(
    () => ({
      title,
      summary,
      status,
      articleIds,
      authorIds,
      translatorIds,
      characterTagIds,
      plotTagIds,
      coverImageId,
      illustrationImageIds,
      sourceUrl,
      autoFillFields,
    }),
    [
      title,
      summary,
      status,
      articleIds,
      authorIds,
      translatorIds,
      characterTagIds,
      plotTagIds,
      coverImageId,
      illustrationImageIds,
      sourceUrl,
      autoFillFields,
    ],
  );
  const baselinePayload = useMemo<SeriesDraftPayload>(() => {
    if (!initial) return EMPTY_SERIES_PAYLOAD;
    return {
      title: initial.title,
      summary: initial.summary,
      status: initial.status,
      articleIds: initial.articleIds,
      authorIds: initial.authorIds,
      translatorIds: initial.translatorIds,
      characterTagIds: initial.characterTagIds,
      plotTagIds: initial.plotTagIds,
      coverImageId: initial.coverImageId ?? '',
      illustrationImageIds: initial.illustrationImageIds ?? [],
      sourceUrl: initial.sourceUrl ?? '',
      autoFillFields: initial.autoFillFields,
    };
  }, [initial]);
  const { error: draftError } = useDraftAutosave({
    store: draftStore ?? null,
    draftId: draftId ?? null,
    kind: 'series',
    label: title.trim() || '未命名系列',
    payload: draftPayload,
    baseline: baselinePayload,
    enabled: Boolean(draftId && draftStore),
    ...(initial ? { targetId: initial.id } : {}),
    ...(onDraftSaved ? { onSaved: onDraftSaved } : {}),
    ...(isDraftDiscarded ? { isDiscarded: isDraftDiscarded } : {}),
  });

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

  /** 弹窗给出结论（同步这些 / 一个都不同步）→ 带着它覆盖后的策略真正保存。 */
  const finishPending = (items: SeriesMetaSyncItem[]): void => {
    if (!pending) return;
    const draft = { ...pending.draft, autoFillFields: pending.autoFillFields };
    setPending(null);
    setBusy(true);
    void onSubmit(draft, items).finally(() => setBusy(false));
  };

  return (
    <form
      className="tpr-paper-card flex flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const draft = {
          ...(initial ? { id: initial.id } : {}),
          title,
          summary,
          status,
          articleIds,
          authorIds,
          translatorIds,
          characterTagIds,
          plotTagIds,
          // 空值传 null 表示「清空」；省略则表示「保留原值」（Goal 28）
          coverImageId: coverImageId === '' ? null : coverImageId,
          illustrationImageIds,
          sourceUrl: sourceUrl.trim() === '' ? null : sourceUrl.trim(),
          autoFillFields,
        };
        const before: MetaSyncBefore = baselinePayload;
        const after: MetaSyncBefore = {
          articleIds,
          authorIds,
          translatorIds,
          coverImageId,
          sourceUrl,
        };
        const triggered = triggeredMetaSyncFields(before, after);
        const candidates = computeMetaSyncCandidates(snapshot, before, after, triggered);
        if (candidates.length === 0) {
          setBusy(true);
          void onSubmit(draft, []).finally(() => setBusy(false));
          return;
        }
        // 弹窗里的「未来自动填上」初值 = 已存策略 ∪ 本次触发字段（设计 §5）
        const nextAutoFillFields = mergeAutoFillFields(autoFillFields, triggered);
        setPending({
          draft: { ...draft, autoFillFields: nextAutoFillFields },
          autoFillFields: nextAutoFillFields,
          groups: groupMetaSyncCandidates(snapshot, candidates, before, after),
          newMemberCount: articleIds.filter((id) => !before.articleIds.includes(id)).length,
          titles: new Map(
            articleIds.map((id) => [id, snapshot.maps.articles.get(id)?.title ?? id]),
          ),
        });
      }}
    >
      {draftError ? (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          草稿未保存：{draftError}
        </p>
      ) : null}
      {draft ? (
        <p className="m-0 rounded-lg border border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] px-3 py-2 text-xs text-[var(--tpr-fg-2)]">
          已恢复未保存的草稿；保存或取消前，改动会继续自动保留。
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="标题" containerRef={titleEnterRef}>
          <input
            className={inputClass}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            required
          />
        </Field>
        <Field label="状态">
          <select
            className={inputClass}
            value={status}
            onChange={(event) =>
              setStatus(event.target.value === 'completed' ? 'completed' : 'ongoing')
            }
          >
            <option value="ongoing">连载中</option>
            <option value="completed">已完结</option>
          </select>
        </Field>
      </div>

      <Field label="简介">
        <textarea
          className={inputClass}
          rows={2}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
        />
      </Field>

      <ArticleOrderPicker
        articles={snapshot.articles}
        value={articleIds}
        onChange={setArticleIds}
        onOpenArticle={onOpenArticle}
      />

      <AuthorPicker title="作者" authors={authors} value={authorIds} onChange={setAuthorIds} />
      <AuthorPicker
        title="译者"
        authors={translators}
        value={translatorIds}
        onChange={setTranslatorIds}
      />
      <TagPicker
        title="角色标签"
        category="character"
        options={characterTags}
        value={characterTagIds}
        onChange={setCharacterTagIds}
        onCreate={(name) => createTag('character', name)}
      />
      <R18Field
        plotTagIds={plotTagIds}
        plotTags={plotTags}
        onChange={setPlotTagIds}
        onCreate={(name) => createTag('plot', name)}
      />
      <TagPicker
        title="情节标签"
        category="plot"
        options={plotTags}
        value={plotTagIds}
        onChange={setPlotTagIds}
        onCreate={(name) => createTag('plot', name)}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <CoverField images={imageOptions} value={coverImageId} onChange={setCoverImageId} />
        <Field label="原出处">
          <input
            className={inputClass}
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
          />
        </Field>
      </div>

      <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] px-3.5 py-2.5">
        <span className={labelClass}>未来加入本系列的文章自动填上</span>
        <SeriesAutoFillFieldPicker
          idPrefix="series-form"
          value={autoFillFields}
          onChange={setAutoFillFields}
        />
        <p className="m-0 text-xs text-[var(--tpr-muted)]">
          只填空字段，不会覆盖文章里已有的值。改动系列字段并保存时会问你现有文章怎么处理。
        </p>
      </div>

      <PickerRow
        title="系列插图（可多选）"
        options={imageOptions.map((image) => ({
          id: image.id,
          label: image.caption ?? image.id,
        }))}
        value={illustrationImageIds}
        onChange={setIllustrationImageIds}
      />
      <IllustrationUpload value={illustrationImageIds} onChange={setIllustrationImageIds} />

      <div ref={actionRowRef} className="flex items-center gap-2">
        <button type="submit" className={primaryClass} disabled={busy || pending !== null}>
          {busy ? '保存中…' : '保存'}
        </button>
        <button type="button" className={buttonClass} onClick={onCancel}>
          取消
        </button>
        {onDelete ? (
          <button
            type="button"
            className="tpr-btn-danger ml-auto min-h-[34px] px-3 text-[13px]"
            onClick={() => void onDelete()}
          >
            删除
          </button>
        ) : null}
      </div>

      {pending ? (
        <SeriesMetaSyncDialog
          seriesTitle={title.trim() || '未命名系列'}
          memberCount={pending.draft.articleIds.length}
          newMemberCount={pending.newMemberCount}
          groups={pending.groups}
          articleTitles={pending.titles}
          autoFillFields={pending.autoFillFields}
          onAutoFillFieldsChange={(next) => setPending({ ...pending, autoFillFields: next })}
          onConfirm={(items) => finishPending(items)}
          onSkip={() => finishPending([])}
          onCancel={() => setPending(null)}
        />
      ) : null}

      <ScrollToBottomButton targetRef={actionRowRef} />
    </form>
  );
}

export interface AuthorDraftPayload {
  canonicalName: string;
  aliases: string;
  notes: string;
  sourceUrl: string;
}

function AuthorsPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
}) {
  const services = useServices();
  const recent = useRecent();
  const databaseId = services.library.current()?.databaseId ?? '';
  const store = useDraftStore(databaseId);
  const box = useDraftBox<AuthorDraftPayload>(store, 'author');
  const [editing, setEditing] = useState<{
    id?: string;
    canonicalName: string;
    aliases: string;
    notes: string;
    sourceUrl: string;
  } | null>(null);
  const [openToken, setOpenToken] = useState(0);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  // 打开作者表单时闪一次标题；同一作者重复点（提前 return）不会改变 token。
  const titleEnterRef = useEditorEnter<HTMLLabelElement>(
    editing ? editorEnter('author', editing.id ?? 'new', openToken) : null,
    reduced,
  );

  const authorToPayload = useCallback(
    (author: (typeof snapshot.authors)[number]): AuthorDraftPayload => ({
      canonicalName: author.canonicalName,
      aliases: author.aliases.join('，'),
      notes: author.notes ?? '',
      sourceUrl: author.sourceUrl ?? '',
    }),
    [],
  );

  const startNew = () => {
    box.start();
    setOpenToken((value) => value + 1);
    setEditing({ canonicalName: '', aliases: '', notes: '', sourceUrl: '' });
    setDraftNotice(null);
  };
  const openDraft = (id: string) => {
    const draft = box.open(id);
    if (!draft) return;
    setOpenToken((value) => value + 1);
    if (draft.targetId) {
      const author = snapshot.authors.find((item) => item.id === draft.targetId);
      if (!author) {
        box.discard(draft.id);
        setDraftNotice('这条草稿对应的作者已不存在，已丢弃。');
        return;
      }
      const payload = (draft.payload as AuthorDraftPayload | undefined) ?? authorToPayload(author);
      setEditing({ ...payload, id: author.id });
      setDraftNotice(null);
      return;
    }
    const payload = (draft.payload as AuthorDraftPayload | undefined) ?? {
      canonicalName: '',
      aliases: '',
      notes: '',
      sourceUrl: '',
    };
    setEditing({ ...payload });
    setDraftNotice(null);
  };
  const visibleAuthors = sortByUpdatedAtDesc(
    visibleIds ? snapshot.authors.filter((author) => visibleIds.has(author.id)) : snapshot.authors,
  );

  const openExisting = (id: string) => {
    const author = snapshot.authors.find((item) => item.id === id);
    if (!author) return;
    if (editing?.id === author.id && box.draftId) return;
    setOpenToken((value) => value + 1);
    const existing = findDraftForTarget(store.list(), 'author', author.id);
    box.activate(existing?.id ?? editDraftId('author', author.id));
    const payload =
      (existing?.payload as AuthorDraftPayload | undefined) ?? authorToPayload(author);
    setEditing({ ...payload, id: author.id });
    setDraftNotice(null);
  };

  const draftPayload = useMemo<AuthorDraftPayload | null>(
    () =>
      editing
        ? {
            canonicalName: editing.canonicalName,
            aliases: editing.aliases,
            notes: editing.notes,
            sourceUrl: editing.sourceUrl,
          }
        : null,
    [editing],
  );
  const baselinePayload = useMemo<AuthorDraftPayload>(() => {
    if (!editing?.id) return { canonicalName: '', aliases: '', notes: '', sourceUrl: '' };
    const author = snapshot.authors.find((item) => item.id === editing.id);
    return author
      ? authorToPayload(author)
      : { canonicalName: '', aliases: '', notes: '', sourceUrl: '' };
  }, [editing?.id, snapshot.authors, authorToPayload]);

  const closeForm = () => {
    setEditing(null);
    box.close();
  };

  useFocusJump(focus, openExisting);

  const { error: draftError } = useDraftAutosave({
    store,
    draftId: box.draftId,
    kind: 'author',
    label: editing?.canonicalName.trim() || '未命名作者',
    payload: draftPayload,
    baseline: baselinePayload,
    enabled: Boolean(draftPayload && box.draftId),
    ...(editing?.id ? { targetId: editing.id } : {}),
    onSaved: box.refresh,
    isDiscarded: box.wasDiscarded,
  });

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
      <div className="flex flex-col gap-3">
        <button type="button" className={primaryClass} onClick={startNew}>
          新建作者
        </button>
        {draftNotice ? (
          <p className="tpr-status-banner tpr-status-banner--danger px-2.5 py-1.5 text-xs">
            {draftNotice}
          </p>
        ) : null}
        <DraftList
          drafts={box.drafts}
          selectedId={box.draftId}
          onOpen={(draft) => openDraft(draft.id)}
          onDelete={(id) => {
            const wasOpen = box.draftId === id;
            box.discard(id);
            if (wasOpen) closeForm();
          }}
        />
        <PanelList
          items={visibleAuthors}
          empty="没有匹配的作者。"
          selectedId={editing?.id ?? null}
          onSelect={(author) => openExisting(author.id)}
          render={(author) => (
            <>
              <span className="truncate">{author.canonicalName}</span>
              <span className="shrink-0 text-xs text-[var(--tpr-muted)]">
                {author.aliases.length} 别名
              </span>
            </>
          )}
        />
      </div>

      {editing ? (
        <form
          className="tpr-paper-card flex flex-col gap-4 p-5"
          onSubmit={(event) => {
            event.preventDefault();
            void (async () => {
              const ok = await run(
                async () => {
                  await editor.saveAuthor({
                    ...(editing.id ? { id: editing.id } : {}),
                    canonicalName: editing.canonicalName,
                    aliases: editing.aliases
                      .split(/[，,、\n]/)
                      .map((item) => item.trim())
                      .filter(Boolean),
                    notes: editing.notes,
                    sourceUrl: editing.sourceUrl,
                  });
                },
                '作者已保存',
                { kind: 'notice', id: editing.id ?? 'new' },
              );
              if (!ok) return;
              if (box.draftId) box.discard(box.draftId);
              closeForm();
            })();
          }}
        >
          {draftError ? (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              草稿未保存：{draftError}
            </p>
          ) : null}
          <Field label="常用名" containerRef={titleEnterRef}>
            <input
              className={inputClass}
              value={editing.canonicalName}
              onChange={(event) => setEditing({ ...editing, canonicalName: event.target.value })}
              required
            />
          </Field>
          <Field label="别名（逗号分隔）" hint="用已有别名保存时会复用原作者，不会新建。">
            <textarea
              className={inputClass}
              rows={2}
              value={editing.aliases}
              onChange={(event) => setEditing({ ...editing, aliases: event.target.value })}
            />
          </Field>
          <Field label="备注">
            <textarea
              className={inputClass}
              rows={2}
              value={editing.notes}
              onChange={(event) => setEditing({ ...editing, notes: event.target.value })}
            />
          </Field>
          <Field label="主页 / 出处">
            <input
              className={inputClass}
              value={editing.sourceUrl}
              onChange={(event) => setEditing({ ...editing, sourceUrl: event.target.value })}
            />
          </Field>
          <div className="flex items-center gap-2">
            <button type="submit" className={primaryClass}>
              保存
            </button>
            <button type="button" className={buttonClass} onClick={closeForm}>
              取消
            </button>
            {editing.id ? (
              <button
                type="button"
                className="tpr-btn-danger ml-auto min-h-[34px] px-3 text-[13px]"
                onClick={() => {
                  if (!window.confirm('删除作者会从所有文章/系列中移除引用，继续？')) return;
                  const deletedId = editing.id;
                  if (!deletedId) return;
                  void (async () => {
                    const ok = await run(
                      async () => {
                        await editor.deleteAuthor(deletedId);
                        recent.forget([deletedId]);
                      },
                      '作者已删除',
                      { kind: 'notice', id: deletedId },
                    );
                    if (!ok) return;
                    box.discard(editDraftId('author', deletedId));
                    closeForm();
                  })();
                }}
              >
                删除
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <p className="m-0 rounded-xl border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-4 py-10 text-center text-[13.5px] text-[var(--tpr-muted)]">
          从左侧选择作者，或新建。
        </p>
      )}
    </div>
  );
}

export interface TagDraftPayload {
  category: TagCategory;
  name: string;
  aliases: string;
}

function TagsPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
}) {
  const services = useServices();
  const recent = useRecent();
  const databaseId = services.library.current()?.databaseId ?? '';
  const store = useDraftStore(databaseId);
  const box = useDraftBox<TagDraftPayload>(store, 'tag');
  const [editing, setEditing] = useState<{
    id?: string;
    category: TagCategory;
    name: string;
    aliases: string;
  } | null>(null);
  const [filter, setFilter] = useState<'all' | TagCategory>('all');
  const [openToken, setOpenToken] = useState(0);
  const [merging, setMerging] = useState(false);
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  const titleEnterRef = useEditorEnter<HTMLLabelElement>(
    editing ? editorEnter('tag', editing.id ?? 'new', openToken) : null,
    reduced,
  );
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  // 搜索期间忽略类别筛选：否则命中项可能被 filter 挡掉，列表显示为空但右侧已打开
  const list = sortByUpdatedAtDesc(
    visibleIds
      ? snapshot.tags.filter((tag) => visibleIds.has(tag.id))
      : snapshot.tags.filter((tag) => filter === 'all' || tag.category === filter),
  );

  const tagToPayload = useCallback(
    (tag: Tag): TagDraftPayload => ({
      category: tag.category,
      name: tag.name,
      aliases: tag.aliases?.join('，') ?? '',
    }),
    [],
  );

  const startNew = () => {
    box.start();
    setMerging(false);
    setOpenToken((value) => value + 1);
    setEditing({ category: 'character', name: '', aliases: '' });
    setDraftNotice(null);
  };
  const openDraft = (id: string) => {
    const draft = box.open(id);
    if (!draft) return;
    setMerging(false);
    setOpenToken((value) => value + 1);
    if (draft.targetId) {
      const tag = snapshot.tags.find((item) => item.id === draft.targetId);
      if (!tag) {
        box.discard(draft.id);
        setDraftNotice('这条草稿对应的标签已不存在，已丢弃。');
        return;
      }
      const payload = (draft.payload as TagDraftPayload | undefined) ?? tagToPayload(tag);
      setEditing({ ...payload, id: tag.id });
      setDraftNotice(null);
      return;
    }
    const payload = (draft.payload as TagDraftPayload | undefined) ?? {
      category: 'character',
      name: '',
      aliases: '',
    };
    setEditing({ category: payload.category, name: payload.name, aliases: payload.aliases });
    setDraftNotice(null);
  };
  const openExisting = (id: string) => {
    const tag = snapshot.tags.find((item) => item.id === id);
    if (!tag) return;
    if (editing?.id === tag.id && box.draftId) return;
    setMerging(false);
    setOpenToken((value) => value + 1);
    const existing = findDraftForTarget(store.list(), 'tag', tag.id);
    box.activate(existing?.id ?? editDraftId('tag', tag.id));
    const payload = (existing?.payload as TagDraftPayload | undefined) ?? tagToPayload(tag);
    setEditing({ ...payload, id: tag.id });
    setDraftNotice(null);
  };
  const closeForm = () => {
    setEditing(null);
    setMerging(false);
    box.close();
  };

  const draftPayload = useMemo<TagDraftPayload | null>(
    () =>
      editing ? { category: editing.category, name: editing.name, aliases: editing.aliases } : null,
    [editing],
  );
  const baselinePayload = useMemo<TagDraftPayload>(() => {
    if (!editing?.id) return { category: 'character', name: '', aliases: '' };
    const tag = snapshot.tags.find((item) => item.id === editing.id);
    return tag ? tagToPayload(tag) : { category: 'character', name: '', aliases: '' };
  }, [editing?.id, snapshot.tags, tagToPayload]);

  useFocusJump(focus, openExisting);

  const { error: draftError } = useDraftAutosave({
    store,
    draftId: box.draftId,
    kind: 'tag',
    label: editing?.name.trim() || '未命名标签',
    payload: draftPayload,
    baseline: baselinePayload,
    enabled: Boolean(draftPayload && box.draftId),
    ...(editing?.id ? { targetId: editing.id } : {}),
    onSaved: box.refresh,
    isDiscarded: box.wasDiscarded,
  });

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
      <div className="flex flex-col gap-3">
        <button type="button" className={primaryClass} onClick={startNew}>
          新建标签
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            setMerging(true);
            setEditing(null);
            setDraftNotice(null);
            box.close();
          }}
        >
          合并标签…
        </button>
        {draftNotice ? (
          <p className="tpr-status-banner tpr-status-banner--danger px-2.5 py-1.5 text-xs">
            {draftNotice}
          </p>
        ) : null}
        <DraftList
          drafts={box.drafts}
          selectedId={box.draftId}
          onOpen={(draft) => openDraft(draft.id)}
          onDelete={(id) => {
            const wasOpen = box.draftId === id;
            box.discard(id);
            if (wasOpen) closeForm();
          }}
        />
        <select
          className={inputClass}
          value={visibleIds ? 'all' : filter}
          onChange={(event) => setFilter(event.target.value as 'all' | TagCategory)}
        >
          <option value="all">全部类别</option>
          <option value="character">角色</option>
          <option value="plot">情节</option>
          <option value="series">系列</option>
          <option value="general">通用</option>
        </select>
        <PanelList
          items={list}
          empty="没有匹配的标签。"
          selectedId={editing?.id ?? null}
          onSelect={(tag: Tag) => openExisting(tag.id)}
          render={(tag) => (
            <>
              <span className="truncate">{tag.name}</span>
              {tag.category === 'plot' && isR18Tag(tag) ? <R18Badge /> : null}
              <span className="shrink-0 text-xs text-[var(--tpr-muted)]">
                {TAG_CATEGORY_LABEL[tag.category]}
              </span>
            </>
          )}
        />
      </div>

      {merging ? (
        <MergeTagsForm
          snapshot={snapshot}
          run={run}
          editor={editor}
          onDone={() => setMerging(false)}
        />
      ) : editing ? (
        <form
          className="tpr-paper-card flex flex-col gap-4 p-5"
          onSubmit={(event) => {
            event.preventDefault();
            void (async () => {
              const ok = await run(
                async () => {
                  await editor.saveTag({
                    ...(editing.id ? { id: editing.id } : {}),
                    category: editing.category,
                    name: editing.name,
                    aliases: editing.aliases
                      .split(/[，,、\n]/)
                      .map((item) => item.trim())
                      .filter(Boolean),
                  });
                },
                '标签已保存',
                { kind: 'notice', id: editing.id ?? 'new' },
              );
              if (!ok) return;
              if (box.draftId) box.discard(box.draftId);
              closeForm();
            })();
          }}
        >
          {draftError ? (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              草稿未保存：{draftError}
            </p>
          ) : null}
          <Field label="类别">
            <select
              className={inputClass}
              value={editing.category}
              onChange={(event) =>
                setEditing({ ...editing, category: event.target.value as TagCategory })
              }
            >
              <option value="character">角色</option>
              <option value="plot">情节</option>
              <option value="series">系列</option>
              <option value="general">通用</option>
            </select>
          </Field>
          <Field label="名称" containerRef={titleEnterRef}>
            <input
              className={inputClass}
              value={editing.name}
              onChange={(event) => setEditing({ ...editing, name: event.target.value })}
              required
            />
          </Field>
          <Field label="别名（逗号分隔）">
            <textarea
              className={inputClass}
              rows={2}
              value={editing.aliases}
              onChange={(event) => setEditing({ ...editing, aliases: event.target.value })}
            />
          </Field>
          <div className="flex items-center gap-2">
            <button type="submit" className={primaryClass}>
              保存
            </button>
            <button type="button" className={buttonClass} onClick={closeForm}>
              取消
            </button>
            {editing.id ? (
              <button
                type="button"
                className="tpr-btn-danger ml-auto min-h-[34px] px-3 text-[13px]"
                onClick={() => {
                  if (!window.confirm('删除标签会从所有文章/系列中移除引用，继续？')) return;
                  const deletedId = editing.id;
                  if (!deletedId) return;
                  void (async () => {
                    const ok = await run(
                      async () => {
                        await editor.deleteTag(deletedId);
                        recent.forget([deletedId]);
                      },
                      '标签已删除',
                      { kind: 'notice', id: deletedId },
                    );
                    if (!ok) return;
                    box.discard(editDraftId('tag', deletedId));
                    closeForm();
                  })();
                }}
              >
                删除
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <p className="m-0 rounded-xl border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-4 py-10 text-center text-[13.5px] text-[var(--tpr-muted)]">
          从左侧选择标签，或新建。
        </p>
      )}
    </div>
  );
}

const TAG_CATEGORIES: readonly TagCategory[] = ['character', 'plot', 'series', 'general'];

/**
 * 标签合并面板（编辑器「标签」页）。
 * 同类别限制由 core 的 editor.mergeTags 兜底；这里只负责选目标、勾源与确认。
 */
function MergeTagsForm({
  snapshot,
  run,
  editor,
  onDone,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  onDone(): void;
}) {
  const [targetId, setTargetId] = useState('');
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const recent = useRecent();
  const target = snapshot.tags.find((tag) => tag.id === targetId) ?? null;
  const candidates = target
    ? snapshot.tags.filter((tag) => tag.id !== target.id && tag.category === target.category)
    : [];
  const selected = candidates.filter((tag) => sourceIds.includes(tag.id));
  const tagHaystack = (tag: Tag): string =>
    joinSearchParts([
      tag.name,
      ...(tag.aliases ?? []),
      TAG_CATEGORY_LABEL[tag.category] ?? tag.category,
    ]);
  const targetMatched = snapshot.tags.filter(
    (tag) => tag.id === targetId || matchesQuery(tagHaystack(tag), query),
  );
  const visibleCandidates = candidates.filter(
    (tag) => sourceIds.includes(tag.id) || matchesQuery(tagHaystack(tag), query),
  );

  const submit = async (): Promise<void> => {
    if (!target || selected.length === 0 || busy) return;
    const names = selected.map((tag) => `「${tag.name}」`).join('、');
    if (
      !window.confirm(
        `将 ${names} 合并到「${target.name}」？\n\n源标签会被删除，名称与别名并入目标标签，所有文章/系列引用改指目标标签。`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const ok = await run(
        async () => {
          await editor.mergeTags(
            selected.map((tag) => tag.id),
            target.id,
          );
          // 源标签已被删除：从所有「最近使用」桶里清掉，避免悬空 id 占着前排
          recent.forget(selected.map((tag) => tag.id));
        },
        `已合并 ${selected.length} 个标签到「${target.name}」`,
        {
          kind: 'notice',
          id: target.id,
        },
      );
      if (ok) onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tpr-paper-card flex flex-col gap-4 p-5">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">合并标签</h3>
        <p className="m-0 text-xs text-[var(--tpr-muted)]">
          把同一类别的多个标签合并到一个目标标签：名称与别名并入目标，文章/系列的引用改指目标，源标签随后删除。操作不可撤销。
        </p>
      </div>

      <ListSearchInput
        value={query}
        onChange={setQuery}
        ariaLabel="搜索要合并的标签"
        placeholder="搜索标签名或别名（同时过滤目标与候选）…"
      />

      <Field label="目标标签">
        <select
          className={inputClass}
          value={targetId}
          aria-label="合并目标标签"
          onChange={(event) => {
            setTargetId(event.target.value);
            setSourceIds([]);
          }}
        >
          <option value="">请选择目标标签</option>
          {TAG_CATEGORIES.map((category) => {
            const tags = targetMatched.filter((tag) => tag.category === category);
            if (tags.length === 0) return null;
            return (
              <optgroup key={category} label={TAG_CATEGORY_LABEL[category] ?? category}>
                {tags.map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name}
                    {tag.aliases && tag.aliases.length > 0 ? `（${tag.aliases.join('、')}）` : ''}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>
      </Field>

      <div className="flex flex-col gap-1.5">
        <span className={labelClass}>要合并到目标的标签</span>
        {target === null ? (
          <p className="m-0 text-xs text-[var(--tpr-muted)]">先选择目标标签。</p>
        ) : candidates.length === 0 ? (
          <p className="m-0 text-xs text-[var(--tpr-muted)]">该类别没有其他标签可合并。</p>
        ) : visibleCandidates.length === 0 ? (
          <p className="m-0 text-xs text-[var(--tpr-muted)]">
            没有匹配的标签；已勾选的标签仍会保留。
          </p>
        ) : (
          <div className="flex max-h-56 flex-col gap-1 overflow-auto rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-2.5">
            {visibleCandidates.map((tag) => (
              <label key={tag.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label={`合并「${tag.name}」`}
                  checked={sourceIds.includes(tag.id)}
                  onChange={(event) =>
                    setSourceIds((prev) =>
                      event.target.checked ? [...prev, tag.id] : prev.filter((id) => id !== tag.id),
                    )
                  }
                />
                <span className="min-w-0 truncate">{tag.name}</span>
                {tag.aliases && tag.aliases.length > 0 ? (
                  <span className="truncate text-[11px] text-[var(--tpr-muted)]">
                    （{tag.aliases.join('、')}）
                  </span>
                ) : null}
              </label>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          className={primaryClass}
          disabled={!target || selected.length === 0 || busy}
          onClick={() => void submit()}
        >
          {busy ? '合并中…' : `合并 ${selected.length} 个标签`}
        </button>
        <button type="button" className={buttonClass} onClick={onDone}>
          取消
        </button>
      </div>
    </div>
  );
}

const IMAGE_KINDS: ImageKind[] = ['cover', 'illustration', 'captioned', 'other'];

function ImagesPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
}) {
  const services = useServices();
  const { settings, ready: settingsReady } = useSettingsContext();
  const recent = useRecent();
  const [kind, setKind] = useState<ImageKind>('cover');
  const [caption, setCaption] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, { kind: ImageKind; caption: string }>>({});
  const loaded = services.library.current();
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  const toUrl = (image: { id: string; file: string }) =>
    loaded ? imageSource(services.platform, loaded.dir, image) : '';
  // 最近用过（上传 / 改过元数据）的图片排最前，其余仍按修改时间倒序
  const visibleImages = recent.order(
    'image',
    sortByUpdatedAtDesc(
      visibleIds ? snapshot.images.filter((image) => visibleIds.has(image.id)) : snapshot.images,
    ),
  );

  useFocusJump(focus, (id) => {
    document
      .querySelector(`[data-image-id="${id}"]`)
      ?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  });

  return (
    <div className="flex flex-col gap-5">
      <form
        className="tpr-paper-stage grid gap-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!file) return;
          const uploading = file;
          let done = '图片已上传';
          setBusy(true);
          void run(
            async () => {
              const prepared = await prepareImageUpload(uploading, settings.compressImages);
              const id = await editor.saveImage({
                bytes: prepared.bytes,
                ext: prepared.ext,
                kind,
                caption,
              });
              recent.touch('image', [id]);
              done = uploadNotice(prepared, uploading.name);
              setFile(null);
              setCaption('');
            },
            () => done,
            { kind: 'notice', id: 'image-upload' },
          ).finally(() => setBusy(false));
        }}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">新增图片</h3>
          <span className="text-xs text-[var(--tpr-muted)]">
            上传后会出现在下方列表，可继续修改类型与配文。
          </span>
        </div>
        <CompressImagesSwitch />
        <ImageFilePicker file={file} disabled={busy || !settingsReady} onChange={setFile} />

        <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)_auto] sm:items-end">
          <Field label="类型">
            <select
              className={inputClass}
              value={kind}
              onChange={(event) => setKind(event.target.value as ImageKind)}
            >
              {IMAGE_KINDS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </Field>
          <Field label="配文">
            <input
              className={inputClass}
              value={caption}
              onChange={(event) => setCaption(event.target.value)}
            />
          </Field>
          <button
            type="submit"
            className={`${primaryClass} disabled:cursor-not-allowed`}
            disabled={busy || file === null || !settingsReady}
          >
            {busy ? '上传中…' : '上传图片'}
          </button>
        </div>
      </form>

      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {visibleImages.length === 0 ? (
          <li className="col-span-full list-none px-4 py-8 text-center text-sm text-[var(--tpr-muted)]">
            没有匹配的图片。
          </li>
        ) : null}
        {visibleImages.map((image) => {
          const draft = drafts[image.id] ?? { kind: image.kind, caption: image.caption ?? '' };
          return (
            <li key={image.id} data-image-id={image.id} className="tpr-paper-card flex gap-3 p-3.5">
              <img
                src={toUrl(image)}
                alt={image.caption ?? image.id}
                className="h-24 w-16 shrink-0 rounded object-cover"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <span className="truncate text-xs text-[var(--tpr-muted)]">{image.file}</span>
                <select
                  className="tpr-paper-input h-[30px] px-2 text-xs"
                  value={draft.kind}
                  onChange={(event) =>
                    setDrafts({
                      ...drafts,
                      [image.id]: { ...draft, kind: event.target.value as ImageKind },
                    })
                  }
                >
                  {IMAGE_KINDS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
                <input
                  className="tpr-paper-input h-[30px] px-2 text-xs"
                  value={draft.caption}
                  placeholder="配文"
                  onChange={(event) =>
                    setDrafts({ ...drafts, [image.id]: { ...draft, caption: event.target.value } })
                  }
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="tpr-btn-ghost min-h-[28px] px-2.5 text-xs"
                    onClick={() =>
                      void run(
                        async () => {
                          await editor.updateImage(image.id, {
                            kind: draft.kind,
                            caption: draft.caption,
                          });
                          recent.touch('image', [image.id]);
                        },
                        '图片已更新',
                        { kind: 'notice', id: image.id },
                      )
                    }
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    className="tpr-btn-danger min-h-[28px] px-2.5 text-xs"
                    onClick={() => {
                      if (!window.confirm('删除图片会同时清掉引用它的封面/插图，继续？')) return;
                      void run(
                        async () => {
                          await editor.deleteImage(image.id);
                          recent.forget([image.id]);
                        },
                        '图片已删除',
                        { kind: 'notice', id: image.id },
                      );
                    }}
                  >
                    删除
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export interface FeaturedDraftPayload {
  targetType: 'article' | 'series';
  targetId: string;
  rows: Recommendation[];
}

function FeaturedPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
}) {
  const services = useServices();
  const databaseId = services.library.current()?.databaseId ?? '';
  const store = useDraftStore(databaseId);
  const box = useDraftBox<FeaturedDraftPayload>(store, 'featured');
  const [targetType, setTargetType] = useState<'article' | 'series'>('article');
  const [targetId, setTargetId] = useState('');
  const [rows, setRows] = useState<Recommendation[]>([{ author: '', text: '' }]);
  const [linkError, setLinkError] = useState<string | null>(null);

  const options =
    targetType === 'article'
      ? snapshot.articles.map((article) => ({ id: article.id, label: article.title }))
      : snapshot.series.map((series) => ({ id: series.id, label: series.title }));

  const pick = (type: 'article' | 'series', id: string) => {
    setTargetType(type);
    setTargetId(id);
    const entry = snapshot.featured.find(
      (item) => item.targetType === type && item.targetId === id,
    );
    setRows(
      entry && entry.recommendations.length > 0
        ? entry.recommendations
        : [{ author: '', text: '' }],
    );
  };

  const clearTarget = () => {
    setTargetId('');
    setRows([{ author: '', text: '' }]);
  };
  const changeTargetType = (next: 'article' | 'series') => {
    setTargetType(next);
    clearTarget();
  };
  const openLink = (url: string) => {
    setLinkError(null);
    void services.platform.opener.openExternal(url).catch((cause) => {
      setLinkError(cause instanceof Error ? cause.message : String(cause));
    });
  };
  const previewRows = useMemo<Recommendation[]>(
    () =>
      rows
        .map((row) => ({ author: row.author?.trim() ?? '', text: row.text.trim() }))
        .filter((row) => row.text.length > 0)
        .map((row) => (row.author ? { author: row.author, text: row.text } : { text: row.text })),
    [rows],
  );

  const startDraft = () => {
    box.start();
    clearTarget();
  };
  const openDraft = (id: string) => {
    const draft = box.open(id);
    if (!draft) return;
    const payload = draft.payload as FeaturedDraftPayload | undefined;
    if (!payload) return;
    setTargetType(payload.targetType);
    setTargetId(payload.targetId);
    setRows(payload.rows.length > 0 ? payload.rows : [{ author: '', text: '' }]);
  };

  const draftPayload = useMemo<FeaturedDraftPayload>(
    () => ({ targetType, targetId, rows }),
    [targetType, targetId, rows],
  );
  const visibleFeatured = sortByUpdatedAtDesc(
    visibleIds
      ? snapshot.featured.filter((entry) => visibleIds.has(`${entry.targetType}:${entry.targetId}`))
      : snapshot.featured,
  );

  useFocusJump(focus, (id) => {
    const [targetType, ...rest] = id.split(':');
    const targetId = rest.join(':');
    if ((targetType === 'article' || targetType === 'series') && targetId) {
      setTargetType(targetType);
      setTargetId(targetId);
      const entry = snapshot.featured.find(
        (item) => item.targetType === targetType && item.targetId === targetId,
      );
      setRows(
        entry && entry.recommendations.length > 0
          ? entry.recommendations
          : [{ author: '', text: '' }],
      );
    }
  });

  const { error: draftError } = useDraftAutosave({
    store,
    draftId: box.draftId,
    kind: 'featured',
    label: targetId ? `推荐语 ${targetId}` : '未选目标的推荐语',
    payload: draftPayload,
    enabled: Boolean(box.draftId),
  });

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass} onClick={startDraft}>
          新建推荐语草稿
        </button>
        {box.drafts.map((draft) => (
          <span
            key={draft.id}
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs ${
              box.draftId === draft.id
                ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                : 'border-[var(--tpr-border)]'
            }`}
          >
            <button type="button" onClick={() => openDraft(draft.id)}>
              草稿：{draft.label}
            </button>
            <button
              type="button"
              aria-label={`删除草稿 ${draft.label}`}
              onClick={() => box.discard(draft.id)}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      {draftError ? (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          草稿未保存：{draftError}
        </p>
      ) : null}
      <ul className="tpr-paper-card m-0 flex flex-col divide-y divide-[var(--tpr-border-soft)] p-0">
        {visibleFeatured.length === 0 ? (
          <li className="list-none px-4 py-8 text-center text-sm text-[var(--tpr-muted)]">
            {visibleIds ? '没有匹配的推荐语。' : '还没有推荐语。'}
          </li>
        ) : null}
        {visibleFeatured.map((entry) => {
          const title =
            entry.targetType === 'article'
              ? snapshot.articles.find((article) => article.id === entry.targetId)?.title
              : snapshot.series.find((series) => series.id === entry.targetId)?.title;
          return (
            <li
              key={`${entry.targetType}:${entry.targetId}`}
              className="flex items-start gap-3 px-3 py-2 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{title ?? `${entry.targetId}（目标缺失）`}</p>
                <p className="m-0 text-xs text-[var(--tpr-muted)]">
                  {entry.targetType === 'article' ? '文章' : '系列'} ·{' '}
                  {entry.recommendations.length} 条推荐语
                </p>
              </div>
              <button
                type="button"
                className={buttonClass}
                onClick={() => pick(entry.targetType, entry.targetId)}
              >
                编辑
              </button>
              <button
                type="button"
                className="tpr-btn-danger min-h-[32px] px-3 text-[12.5px]"
                onClick={() =>
                  void run(
                    async () => {
                      await editor.deleteFeatured(entry.targetType, entry.targetId);
                    },
                    '推荐语已删除',
                    { kind: 'notice', id: entry.targetId },
                  )
                }
              >
                删除
              </button>
            </li>
          );
        })}
      </ul>

      <form
        className="tpr-paper-card flex flex-col gap-3 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          const cleaned = rows
            .map((row) => ({ author: row.author?.trim() ?? '', text: row.text.trim() }))
            .filter((row) => row.text.length > 0)
            .map((row) =>
              row.author ? { author: row.author, text: row.text } : { text: row.text },
            );
          if (!targetId || cleaned.length === 0) return;
          const draftId = box.draftId;
          void run(
            async () => {
              await editor.saveFeatured(targetType, targetId, cleaned);
            },
            '推荐语已保存',
            { kind: 'notice', id: targetId },
          ).then((ok) => {
            if (ok && draftId) box.discard(draftId);
          });
        }}
      >
        <div className="flex flex-col gap-1.5">
          <span className={labelClass}>目标</span>
          <FeaturedTargetPicker
            targetType={targetType}
            targetId={targetId}
            options={options}
            onTypeChange={changeTargetType}
            onPick={(id) => pick(targetType, id)}
            onClear={clearTarget}
          />
        </div>

        <div className="flex flex-col gap-2">
          <span className={labelClass}>推荐语（可多条，支持 Markdown）</span>
          <p className="m-0 text-xs text-[var(--tpr-muted)]">
            支持 **粗体**、*斜体*、`代码`、[链接](url)、- 列表、&gt; 引用，空行分段。
          </p>
          {rows.map((row, index) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: 推荐语行按顺序编辑，只追加/删除
              key={index}
              className="flex flex-col gap-2 rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-3"
            >
              <div className="flex items-center gap-2">
                <input
                  className={`${inputClass} sm:w-48`}
                  value={row.author ?? ''}
                  maxLength={200}
                  placeholder="推荐人（可留空）"
                  onChange={(event) =>
                    setRows(
                      rows.map((item, i) =>
                        i === index ? { ...item, author: event.target.value } : item,
                      ),
                    )
                  }
                />
                <span className="shrink-0 text-xs text-[var(--tpr-muted)]">
                  {row.text.length}/4000
                </span>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => setRows(rows.filter((_, i) => i !== index))}
                  aria-label="删除这条推荐语"
                >
                  ×
                </button>
              </div>
              <textarea
                className={`${inputClass} min-h-24 resize-y`}
                value={row.text}
                maxLength={4000}
                rows={3}
                placeholder="推荐语，支持 Markdown"
                onChange={(event) =>
                  setRows(
                    rows.map((item, i) =>
                      i === index ? { ...item, text: event.target.value } : item,
                    ),
                  )
                }
              />
            </div>
          ))}
          <button
            type="button"
            className={buttonClass}
            onClick={() => setRows([...rows, { author: '', text: '' }])}
          >
            添加一条
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className={labelClass}>预览（精选页中的显示效果）</span>
          {linkError ? (
            <p className="text-xs text-red-600 dark:text-red-300">打开链接失败：{linkError}</p>
          ) : null}
          {previewRows.length === 0 ? (
            <p className="m-0 text-xs text-[var(--tpr-muted)]">填好推荐语后这里会显示预览。</p>
          ) : (
            <RecommendationList recommendations={previewRows} onLink={openLink} />
          )}
        </div>

        <button type="submit" className={primaryClass} disabled={!targetId}>
          保存推荐语
        </button>
      </form>
    </div>
  );
}

export interface CreditsDraftPayload {
  rows: CreditsEntry[];
}

type CreditsRow = CreditsEntry & { key: string };

const newCreditsKey = (): string => `credit-${Math.random().toString(36).slice(2, 10)}`;
const withCreditsKeys = (entries: readonly CreditsEntry[]): CreditsRow[] =>
  entries.map((entry) => ({ ...entry, key: newCreditsKey() }));

function CreditsPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
}) {
  const services = useServices();
  const databaseId = services.library.current()?.databaseId ?? '';
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  const store = useDraftStore(databaseId);
  const box = useDraftBox<CreditsDraftPayload>(store, 'credits');
  // 行需要稳定的 React key：数组中用下标做 key，删除/上移时输入框状态会串行
  const [rows, setRows] = useState<CreditsRow[]>(() => withCreditsKeys(snapshot.credits));
  // 鸣谢是"整表编辑"：过滤会让保存丢掉未显示的行，所以搜索时只高亮命中行、不裁剪表单
  const matched = (index: number): boolean => !visibleIds || visibleIds.has(`credits:${index}`);

  useFocusJump(focus, (id) => {
    const index = id.slice('credits:'.length);
    document
      .querySelector(`[data-credits-index="${index}"]`)
      ?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  });

  const move = (index: number, delta: number) => {
    const next = [...rows];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(Math.max(0, Math.min(next.length, index + delta)), 0, item);
    setRows(next);
  };

  const openDraft = (id: string) => {
    const draft = box.open(id);
    if (!draft) return;
    const payload = draft.payload as CreditsDraftPayload | undefined;
    setRows(withCreditsKeys(payload?.rows.length ? payload.rows : [{ name: '' }]));
  };

  const draftPayload = useMemo<CreditsDraftPayload>(() => ({ rows }), [rows]);
  const { error: draftError } = useDraftAutosave({
    store,
    draftId: box.draftId,
    kind: 'credits',
    label: '鸣谢草稿',
    payload: draftPayload,
    enabled: Boolean(box.draftId),
  });

  return (
    <form
      className="tpr-paper-card flex flex-col gap-3 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        const cleaned = rows
          .map((row) => ({
            name: row.name.trim(),
            ...(row.role?.trim() ? { role: row.role.trim() } : {}),
            ...(row.link?.trim() ? { link: row.link.trim() } : {}),
            ...(row.note?.trim() ? { note: row.note.trim() } : {}),
          }))
          .filter((row) => row.name.length > 0);
        const draftId = box.draftId;
        void run(
          async () => {
            await editor.saveCredits(cleaned);
          },
          '鸣谢已保存',
          { kind: 'notice', id: 'credits' },
        ).then((ok) => {
          if (ok && draftId) box.discard(draftId);
        });
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            box.start();
            setRows(withCreditsKeys([{ name: '' }]));
          }}
        >
          新建鸣谢草稿
        </button>
        {box.drafts.map((draft) => (
          <span
            key={draft.id}
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs ${
              box.draftId === draft.id
                ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                : 'border-[var(--tpr-border)]'
            }`}
          >
            <button type="button" onClick={() => openDraft(draft.id)}>
              {draft.label}
            </button>
            <button
              type="button"
              aria-label={`删除草稿 ${draft.label}`}
              onClick={() => box.discard(draft.id)}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      {draftError ? (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          草稿未保存：{draftError}
        </p>
      ) : null}
      <p className="m-0 text-xs text-[var(--tpr-muted)]">顺序即展示顺序，用 ↑↓ 调整。</p>
      {visibleIds ? (
        <p className="m-0 text-xs text-[var(--tpr-muted)]">
          搜索中：仅高亮匹配的鸣谢行；鸣谢是整表编辑，保存仍会写入全部行。
        </p>
      ) : null}
      {rows.map((row, index) => (
        <div
          key={row.key}
          data-credits-index={index}
          className={`grid gap-2 sm:grid-cols-[10rem_8rem_minmax(0,1fr)_minmax(0,1fr)_auto] ${
            matched(index) && visibleIds ? 'rounded-lg ring-2 ring-[var(--ring)]' : ''
          }`}
        >
          <input
            className={inputClass}
            value={row.name}
            placeholder="名字"
            onChange={(event) =>
              setRows(
                rows.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)),
              )
            }
          />
          <input
            className={inputClass}
            value={row.role ?? ''}
            placeholder="角色"
            onChange={(event) =>
              setRows(
                rows.map((item, i) => (i === index ? { ...item, role: event.target.value } : item)),
              )
            }
          />
          <input
            className={inputClass}
            value={row.link ?? ''}
            placeholder="链接"
            onChange={(event) =>
              setRows(
                rows.map((item, i) => (i === index ? { ...item, link: event.target.value } : item)),
              )
            }
          />
          <input
            className={inputClass}
            value={row.note ?? ''}
            placeholder="备注"
            onChange={(event) =>
              setRows(
                rows.map((item, i) => (i === index ? { ...item, note: event.target.value } : item)),
              )
            }
          />
          <div className="flex gap-1">
            <button
              type="button"
              className={buttonClass}
              onClick={() => move(index, -1)}
              aria-label="上移"
            >
              ↑
            </button>
            <button
              type="button"
              className={buttonClass}
              onClick={() => move(index, 1)}
              aria-label="下移"
            >
              ↓
            </button>
            <button
              type="button"
              className="tpr-btn-danger min-h-[32px] px-3 text-[12.5px]"
              onClick={() => setRows(rows.filter((_, i) => i !== index))}
              aria-label="删除"
            >
              ×
            </button>
          </div>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={buttonClass}
          onClick={() => setRows([...rows, { name: '', key: newCreditsKey() }])}
        >
          添加一行
        </button>
        <button type="submit" className={primaryClass}>
          保存鸣谢
        </button>
      </div>
    </form>
  );
}
