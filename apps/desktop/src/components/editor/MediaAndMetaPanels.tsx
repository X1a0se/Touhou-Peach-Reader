import type { DBSnapshot, Editor, OrphanImagesReport } from '@tpr/core';
import { sortByUpdatedAtDesc } from '@tpr/core';
import type { CreditsEntry, ImageKind, Recommendation } from '@tpr/schema';
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useServices } from '../../context.js';
import { filterByQuery, joinSearchParts } from '../../editor/filter.js';
import { formatBytes, prepareImageUpload, uploadNotice } from '../../editor/image-upload.js';
import { useRecent } from '../../editor/RecentProvider.js';
import { useDraftAutosave, useDraftBox, useDraftStore } from '../../editor/useDraft.js';
import { imageSource } from '../../lib/images.js';
import { useReducedMotion } from '../../motion/useReducedMotion.js';
import { useSettingsContext } from '../../settings/SettingsProvider.js';
import { CompressImagesSwitch } from '../CompressImagesSwitch.js';
import { DraftList } from '../DraftList.js';
import { FeaturedTargetPicker } from '../FeaturedTargetPicker.js';
import { ImageFilePicker } from '../ImageFilePicker.js';
import { ListSearchInput } from '../ListSearchInput.js';
import { RecommendationList } from '../Recommendation.js';
import {
  CollapsedListExpandBar,
  errorText,
  Field,
  IMAGE_KIND_LABEL,
  ListPaneCollapseButton,
  PaperCheckbox,
  type Run,
  useFocusJump,
} from './shared.js';

const IMAGE_KINDS: ImageKind[] = ['cover', 'illustration', 'captioned', 'other'];

export function ImagesPanel({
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
  const [kind, setKind] = useState<ImageKind>('illustration');
  const [caption, setCaption] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [listQuery, setListQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(snapshot.images[0]?.id ?? null);
  const [drafts, setDrafts] = useState<Record<string, { kind: ImageKind; caption: string }>>({});
  const [scanningOrphans, setScanningOrphans] = useState(false);
  const [cleaningOrphans, setCleaningOrphans] = useState(false);
  const [orphanReport, setOrphanReport] = useState<OrphanImagesReport | null>(null);
  const [orphanScanActive, setOrphanScanActive] = useState(false);
  const [orphanSelectedIds, setOrphanSelectedIds] = useState<Set<string>>(new Set());
  const [orphanConfirmOpen, setOrphanConfirmOpen] = useState(false);
  const [scanNotice, setScanNotice] = useState<{ kind: 'info' | 'danger'; text: string } | null>(
    null,
  );
  const loaded = services.library.current();
  const reduced = useReducedMotion(settings.reduceMotion);
  const toUrl = (image: { id: string; file: string }) =>
    loaded ? imageSource(services.platform, loaded.dir, image) : '';

  const scanOrphans = async (): Promise<void> => {
    if (scanningOrphans) return;
    if (orphanScanActive) {
      setOrphanScanActive(false);
      setOrphanConfirmOpen(false);
      return;
    }
    setScanningOrphans(true);
    setScanNotice(null);
    try {
      const report = await editor.scanOrphanImages();
      setOrphanReport(report);
      setOrphanSelectedIds(new Set(report.orphans.map((item) => item.image.id)));
      setOrphanScanActive(true);
    } catch (cause) {
      setScanNotice({ kind: 'danger', text: `扫描未使用图片失败：${errorText(cause)}` });
    } finally {
      setScanningOrphans(false);
    }
  };

  const cleanOrphans = async (ids: readonly string[], estimatedBytes: number): Promise<void> => {
    if (ids.length === 0 || cleaningOrphans) return;
    setCleaningOrphans(true);
    let deletedCount = 0;
    try {
      const ok = await run(
        async () => {
          deletedCount = await editor.deleteImages(ids);
          recent.forget([...ids]);
        },
        () => `已清理 ${deletedCount} 张未使用图片（约释放 ${formatBytes(estimatedBytes)}）`,
        { kind: 'notice', id: 'clean-orphan-images' },
      );
      if (ok) {
        setOrphanConfirmOpen(false);
        setOrphanScanActive(false);
        setOrphanReport(null);
        setOrphanSelectedIds(new Set());
        setScanNotice(null);
        if (selectedId && ids.includes(selectedId)) {
          setSelectedId(null);
        }
      }
    } finally {
      setCleaningOrphans(false);
    }
  };

  const orphanById = useMemo(
    () => new Map((orphanReport?.orphans ?? []).map((item) => [item.image.id, item])),
    [orphanReport],
  );
  const activeOrphans = useMemo(
    () =>
      (orphanReport?.orphans ?? []).filter((item) =>
        snapshot.images.some((img) => img.id === item.image.id),
      ),
    [orphanReport, snapshot.images],
  );
  const selectedOrphanItems = useMemo(
    () => activeOrphans.filter((item) => orphanSelectedIds.has(item.image.id)),
    [activeOrphans, orphanSelectedIds],
  );
  const selectedOrphanBytes = useMemo(
    () => selectedOrphanItems.reduce((sum, item) => sum + item.bytes, 0),
    [selectedOrphanItems],
  );
  const allOrphansSelected =
    activeOrphans.length > 0 && selectedOrphanItems.length === activeOrphans.length;

  const baseImages = recent.order(
    'image',
    sortByUpdatedAtDesc(
      orphanScanActive
        ? activeOrphans.map((item) => item.image)
        : visibleIds
          ? snapshot.images.filter((image) => visibleIds.has(image.id))
          : snapshot.images,
    ),
  );
  const visibleImages = filterByQuery(baseImages, listQuery, (image) =>
    joinSearchParts([image.file, image.caption, IMAGE_KIND_LABEL[image.kind]]),
  );

  const selectedImg =
    visibleImages.find((image) => image.id === selectedId) ??
    snapshot.images.find((image) => image.id === selectedId) ??
    visibleImages[0] ??
    null;

  useFocusJump(focus, (id) => {
    setSelectedId(id);
    document
      .querySelector(`[data-image-id="${id}"]`)
      ?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  });

  const selectedDraft = selectedImg
    ? (drafts[selectedImg.id] ?? { kind: selectedImg.kind, caption: selectedImg.caption ?? '' })
    : null;

  return (
    <div className="h-full overflow-y-auto bg-[var(--tpr-bg)] p-6">
      <div className="mx-auto flex max-w-[1160px] flex-col gap-5">
        {/* Top Upload Card */}
        <form
          className="tpr-paper-card flex flex-col gap-3.5 p-4"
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
                setSelectedId(id);
              },
              () => done,
              { kind: 'notice', id: 'image-upload' },
            ).finally(() => setBusy(false));
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                本地图库上传与管理
              </h2>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                图片直接写入 .tpr 数据库，不经过草稿箱；支持封面、插图、配图与其他用途分类
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                className={`${orphanScanActive ? 'tpr-btn-primary' : 'tpr-btn-secondary-accent'} min-h-[32px] px-3 text-[12.5px]`}
                disabled={scanningOrphans || snapshot.images.length === 0}
                onClick={() => void scanOrphans()}
              >
                <svg
                  className="h-[14px] w-[14px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <span>
                  {scanningOrphans
                    ? '扫描中…'
                    : orphanScanActive
                      ? '正在查看未使用图片'
                      : '查找未使用的图片'}
                </span>
              </button>
              <CompressImagesSwitch compact />
            </div>
          </div>

          {scanNotice ? (
            <div
              className={`tpr-status-banner py-2 text-[12.5px] ${
                scanNotice.kind === 'danger' ? 'tpr-status-banner--danger' : ''
              }`}
            >
              <span>{scanNotice.text}</span>
            </div>
          ) : null}

          <ImageFilePicker file={file} disabled={busy || !settingsReady} onChange={setFile} />

          <div className="grid grid-cols-1 items-end gap-3 border-t border-[var(--tpr-border-soft)] pt-3 md:grid-cols-[170px_minmax(0,1fr)_auto]">
            <Field label="上传图片用途">
              <select
                className="tpr-paper-select h-[36px]"
                value={kind}
                onChange={(event) => setKind(event.target.value as ImageKind)}
              >
                {IMAGE_KINDS.map((item) => (
                  <option key={item} value={item}>
                    {IMAGE_KIND_LABEL[item]} ({item})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="图注说明 (caption)">
              <input
                className="tpr-paper-input h-[36px]"
                value={caption}
                placeholder="可选：输入图片说明或场景标注…"
                onChange={(event) => setCaption(event.target.value)}
              />
            </Field>
            <button
              type="submit"
              className="tpr-btn-primary min-h-[36px] px-4 text-[13px]"
              disabled={busy || file === null || !settingsReady}
            >
              {busy ? '上传中…' : '上传图片'}
            </button>
          </div>
        </form>

        {/* Amber Solid Paper Orphan Cleaning Bar */}
        {orphanScanActive && orphanReport ? (
          <section className="tpr-orphan-clean-bar" aria-label="未使用图片查找与清理条">
            <div className="flex min-w-0 items-start gap-2.5">
              <svg
                className="mt-0.5 h-[17px] w-[17px] shrink-0 text-[var(--tpr-warn)]"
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
                <div className="tpr-font-mono-num text-[13.5px] font-bold text-[var(--tpr-fg)]">
                  {activeOrphans.length > 0
                    ? `找到 ${activeOrphans.length} 张未使用的图片 · ${orphanReport.hasEstimated ? '约' : ''}可释放 ${formatBytes(orphanReport.totalBytes)}`
                    : '检查完成：当前图库中的图片都已被使用'}
                </div>
                <div className="mt-0.5 text-[12px] text-[var(--tpr-warn-fg)]">
                  已检查全库文章/系列封面、插图及 {orphanReport.scannedArticles} 篇文章正文
                  {selectedOrphanItems.length > 0
                    ? ` · 当前已选 ${selectedOrphanItems.length} 张（${orphanReport.hasEstimated ? '约 ' : ''}${formatBytes(selectedOrphanBytes)}）`
                    : ''}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {activeOrphans.length > 0 ? (
                <>
                  <button
                    type="button"
                    className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                    onClick={() =>
                      setOrphanSelectedIds(
                        allOrphansSelected
                          ? new Set()
                          : new Set(activeOrphans.map((item) => item.image.id)),
                      )
                    }
                  >
                    {allOrphansSelected ? '取消全选' : '全部选中'}
                  </button>
                  <button
                    type="button"
                    disabled={selectedOrphanItems.length === 0 || cleaningOrphans}
                    className="tpr-btn-danger-ghost min-h-[30px] px-2.5 text-[12px]"
                    onClick={() => setOrphanConfirmOpen(true)}
                  >
                    一键清理选中 ({selectedOrphanItems.length})
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
                onClick={() => {
                  setOrphanScanActive(false);
                  setOrphanConfirmOpen(false);
                }}
              >
                退出查看
              </button>
            </div>
          </section>
        ) : null}

        {/* Gallery Grid + Sticky Inspector */}
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_310px]">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <ListSearchInput
                value={listQuery}
                onChange={setListQuery}
                ariaLabel="筛选图库"
                placeholder="按文件名、用途或图注筛选图库…"
                className="max-w-[340px]"
              />
              <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
                共 {visibleImages.length} 张图片
              </span>
            </div>

            {visibleImages.length === 0 ? (
              <div className="tpr-paper-card px-4 py-10 text-center text-[13px] text-[var(--tpr-muted)]">
                没有匹配的图片。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3">
                {visibleImages.map((image) => {
                  const active = selectedImg?.id === image.id;
                  const orphanItem = orphanById.get(image.id);
                  const orphanChecked = orphanScanActive && orphanSelectedIds.has(image.id);
                  return (
                    <button
                      key={image.id}
                      type="button"
                      data-image-id={image.id}
                      onClick={() => {
                        setSelectedId(image.id);
                        if (orphanScanActive) {
                          setOrphanSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(image.id)) next.delete(image.id);
                            else next.add(image.id);
                            return next;
                          });
                        }
                      }}
                      className={`tpr-paper-card flex cursor-pointer flex-col overflow-hidden p-0 text-left transition-colors ${
                        orphanScanActive
                          ? `tpr-orphan-img-card ${orphanChecked ? 'is-orphan-selected' : ''}`
                          : active
                            ? 'border-[var(--tpr-accent)] ring-2 ring-[var(--tpr-accent-soft)]'
                            : 'hover:border-[var(--tpr-muted)]'
                      }`}
                    >
                      <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] p-2">
                        <img
                          src={toUrl(image)}
                          alt={image.caption ?? image.file}
                          className="max-h-full max-w-full rounded object-contain"
                        />
                        {orphanScanActive ? (
                          <>
                            <span className="absolute top-2 left-2">
                              <PaperCheckbox checked={orphanChecked} tone="warn" />
                            </span>
                            {orphanItem ? (
                              <span className="tpr-orphan-badge absolute top-2 right-2">
                                未引用 · {formatBytes(orphanItem.bytes)}
                              </span>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                      <div className="flex w-full flex-col gap-1 p-2.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="tpr-truncate text-[12.5px] font-semibold text-[var(--tpr-fg)]">
                            {image.file}
                          </span>
                          <span className="tpr-badge-oneshot h-[19px] shrink-0 px-1.5 text-[10.5px]">
                            {IMAGE_KIND_LABEL[image.kind]}
                          </span>
                        </div>
                        <span className="tpr-truncate text-[11.5px] text-[var(--tpr-muted)]">
                          {image.caption || '无图注'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Sticky Image Attribute Inspector */}
          <div className="tpr-paper-card sticky top-4 flex flex-col gap-3.5 p-4">
            {selectedImg && selectedDraft ? (
              <>
                <div className="flex items-center justify-between border-b border-[var(--tpr-border-soft)] pb-2">
                  <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
                    图片属性编辑
                  </h3>
                  <span className="tpr-badge-oneshot h-[20px] px-1.5 text-[10.5px]">
                    {IMAGE_KIND_LABEL[selectedImg.kind]}
                  </span>
                </div>
                <div className="flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] p-2">
                  <img
                    src={toUrl(selectedImg)}
                    alt={selectedImg.caption ?? selectedImg.file}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
                <div className="tpr-font-mono-num tpr-truncate text-[12px] font-medium text-[var(--tpr-fg)]">
                  {selectedImg.file}
                </div>
                <Field label="用途分类">
                  <select
                    className="tpr-paper-select h-[36px]"
                    value={selectedDraft.kind}
                    onChange={(event) =>
                      setDrafts({
                        ...drafts,
                        [selectedImg.id]: {
                          ...selectedDraft,
                          kind: event.target.value as ImageKind,
                        },
                      })
                    }
                  >
                    {IMAGE_KINDS.map((item) => (
                      <option key={item} value={item}>
                        {IMAGE_KIND_LABEL[item]} ({item})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="图注 (caption)">
                  <textarea
                    rows={3}
                    className="tpr-paper-textarea"
                    value={selectedDraft.caption}
                    placeholder="输入图片说明…"
                    onChange={(event) =>
                      setDrafts({
                        ...drafts,
                        [selectedImg.id]: { ...selectedDraft, caption: event.target.value },
                      })
                    }
                  />
                </Field>
                <div className="flex items-center justify-between gap-2 border-t border-[var(--tpr-border-soft)] pt-2.5">
                  <button
                    type="button"
                    className="tpr-btn-danger-ghost min-h-[34px] px-3 text-[12.5px]"
                    onClick={() => {
                      if (!window.confirm('删除图片会同时清掉引用它的封面/插图，继续？')) return;
                      const deletedId = selectedImg.id;
                      void run(
                        async () => {
                          await editor.deleteImage(deletedId);
                          recent.forget([deletedId]);
                        },
                        '图片已删除',
                        { kind: 'notice', id: deletedId },
                      );
                    }}
                  >
                    删除图片
                  </button>
                  <button
                    type="button"
                    className="tpr-btn-primary min-h-[34px] px-4 text-[13px]"
                    onClick={() =>
                      void run(
                        async () => {
                          await editor.updateImage(selectedImg.id, {
                            kind: selectedDraft.kind,
                            caption: selectedDraft.caption,
                          });
                          recent.touch('image', [selectedImg.id]);
                        },
                        '图片已更新',
                        { kind: 'notice', id: selectedImg.id },
                      )
                    }
                  >
                    保存属性
                  </button>
                </div>
              </>
            ) : (
              <p className="m-0 py-6 text-center text-[13px] text-[var(--tpr-muted)]">
                请在左侧选择一张图片进行编辑。
              </p>
            )}
          </div>
        </div>
      </div>

      {orphanConfirmOpen && orphanReport ? (
        <OrphanImagesDialog
          report={{
            ...orphanReport,
            orphans: selectedOrphanItems,
            totalBytes: selectedOrphanBytes,
          }}
          toUrl={toUrl}
          busy={cleaningOrphans}
          onCancel={() => setOrphanConfirmOpen(false)}
          onConfirm={(ids, bytes) => void cleanOrphans(ids, bytes)}
        />
      ) : null}
    </div>
  );
}

function OrphanImagesDialog({
  report,
  toUrl,
  busy,
  onCancel,
  onConfirm,
}: {
  report: OrphanImagesReport;
  toUrl: (image: { id: string; file: string }) => string;
  busy: boolean;
  onCancel(): void;
  onConfirm(ids: string[], bytes: number): void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(report.orphans.map((item) => item.image.id)),
  );

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedItems = report.orphans.filter((item) => selected.has(item.image.id));
  const selectedBytes = selectedItems.reduce((sum, item) => sum + item.bytes, 0);
  const hasEstimatedSelected = selectedItems.some((item) => item.estimated);

  return (
    <div className="tpr-dialog-mask tpr-dialog-backdrop">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="tpr-dialog-panel tpr-paper-dialog max-w-[640px] outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-5 py-4">
          <div className="flex min-w-0 flex-col gap-1">
            <p className="tpr-font-mono-num m-0 text-[11px] font-semibold tracking-[0.1em] text-[var(--tpr-meta)] uppercase">
              ORPHAN IMAGE CLEANUP
            </p>
            <h2
              id={titleId}
              className="tpr-font-display m-0 text-[18px] font-bold text-[var(--tpr-fg)]"
            >
              发现 {report.orphans.length} 张未使用图片
            </h2>
            <p className="m-0 text-[12.5px] text-[var(--tpr-muted)]">
              已检查全库文章/系列封面、插图及 {report.scannedArticles} 篇文章正文内嵌引用。共可释放{' '}
              <strong className="tpr-font-mono-num text-[var(--tpr-fg)]">
                {report.hasEstimated ? '约 ' : ''}
                {formatBytes(report.totalBytes)}
              </strong>
              。
            </p>
          </div>
          <button
            type="button"
            className="tpr-btn-icon-only shrink-0"
            aria-label="关闭未使用图片弹窗"
            disabled={busy}
            onClick={onCancel}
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

        <div className="flex items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-5 py-2 text-[12px]">
          <span className="tpr-font-mono-num text-[var(--tpr-fg-2)]">
            已勾选 {selectedItems.length} / {report.orphans.length} 张 · 预计释放{' '}
            {hasEstimatedSelected ? '约 ' : ''}
            {formatBytes(selectedBytes)}
          </span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="cursor-pointer border-0 bg-transparent p-0 text-[12px] text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)] hover:underline"
              onClick={() => setSelected(new Set(report.orphans.map((item) => item.image.id)))}
            >
              全选
            </button>
            <button
              type="button"
              className="cursor-pointer border-0 bg-transparent p-0 text-[12px] text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)] hover:underline"
              onClick={() =>
                setSelected((prev) => {
                  const next = new Set<string>();
                  for (const item of report.orphans) {
                    if (!prev.has(item.image.id)) next.add(item.image.id);
                  }
                  return next;
                })
              }
            >
              反选
            </button>
            <button
              type="button"
              className="cursor-pointer border-0 bg-transparent p-0 text-[12px] text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)] hover:underline"
              onClick={() => setSelected(new Set())}
            >
              全不选
            </button>
          </div>
        </div>

        <div className="flex max-h-[360px] flex-col divide-y divide-[var(--tpr-border-soft)] overflow-y-auto bg-[var(--tpr-bg)]">
          {report.orphans.map((item) => {
            const checked = selected.has(item.image.id);
            return (
              <label
                key={item.image.id}
                className="flex cursor-pointer items-center gap-3 px-5 py-2.5 transition-colors hover:bg-[var(--tpr-surface-warm)]"
              >
                <input
                  type="checkbox"
                  className="tpr-checkbox h-4 w-4 shrink-0"
                  checked={checked}
                  onChange={() => toggle(item.image.id)}
                />
                <div className="flex h-11 w-14 shrink-0 items-center justify-center overflow-hidden rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface)] p-0.5">
                  <img
                    src={toUrl(item.image)}
                    alt={item.image.caption ?? item.image.file}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="tpr-truncate tpr-font-mono-num text-[12.5px] font-medium text-[var(--tpr-fg)]">
                      {item.image.file}
                    </span>
                    <span className="tpr-badge-oneshot h-[19px] shrink-0 px-1.5 text-[10.5px]">
                      {IMAGE_KIND_LABEL[item.image.kind]}
                    </span>
                  </div>
                  <p className="tpr-truncate m-0 mt-0.5 text-[11.5px] text-[var(--tpr-muted)]">
                    {item.image.caption || '无图注'}
                  </p>
                </div>
                <span className="tpr-font-mono-num shrink-0 text-[12px] text-[var(--tpr-fg-2)]">
                  {item.estimated ? '约 ' : ''}
                  {formatBytes(item.bytes)}
                </span>
              </label>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-5 py-3.5">
          <span className="text-[12px] text-[var(--tpr-warn-fg)]">
            清理后将永久删除所选图片，此操作不可撤销。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
              disabled={busy}
              onClick={onCancel}
            >
              取消
            </button>
            <button
              type="button"
              className="tpr-btn-danger-solid min-h-[34px] px-4 text-[12.5px]"
              disabled={selectedItems.length === 0 || busy}
              onClick={() =>
                onConfirm(
                  selectedItems.map((item) => item.image.id),
                  selectedBytes,
                )
              }
            >
              {busy ? '清理中…' : `清理所选图片（${selectedItems.length}）`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface FeaturedDraftPayload {
  targetType: 'article' | 'series';
  targetId: string;
  rows: Recommendation[];
}

export function FeaturedPanel({
  snapshot,
  run,
  editor,
  visibleIds = null,
  focus = null,
  listCollapsed = false,
  onToggleListCollapsed,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  visibleIds?: Set<string> | null;
  focus?: { id: string; token: number } | null;
  listCollapsed?: boolean;
  onToggleListCollapsed?: (() => void) | undefined;
}) {
  const services = useServices();
  const databaseId = services.library.current()?.databaseId ?? '';
  const store = useDraftStore(databaseId);
  const box = useDraftBox<FeaturedDraftPayload>(store, 'featured');
  const [targetType, setTargetType] = useState<'article' | 'series'>('article');
  const [targetId, setTargetId] = useState('');
  const [rows, setRows] = useState<Recommendation[]>([{ author: '', text: '' }]);
  const [listQuery, setListQuery] = useState('');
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

  const getTitle = (type: 'article' | 'series', id: string): string | undefined =>
    type === 'article'
      ? snapshot.articles.find((article) => article.id === id)?.title
      : snapshot.series.find((series) => series.id === id)?.title;

  const baseFeatured = visibleIds
    ? snapshot.featured.filter((entry) => visibleIds.has(`${entry.targetType}:${entry.targetId}`))
    : snapshot.featured;
  const visibleFeatured = sortByUpdatedAtDesc(
    filterByQuery(baseFeatured, listQuery, (entry) =>
      joinSearchParts([
        getTitle(entry.targetType, entry.targetId),
        ...entry.recommendations.flatMap((rec) => [rec.author, rec.text]),
      ]),
    ),
  );

  const existingEntry = snapshot.featured.find(
    (item) => item.targetType === targetType && item.targetId === targetId,
  );

  useFocusJump(focus, (id) => {
    const [nextType, ...rest] = id.split(':');
    const nextId = rest.join(':');
    if ((nextType === 'article' || nextType === 'series') && nextId) {
      pick(nextType, nextId);
    }
  });

  const { error: draftError } = useDraftAutosave({
    store,
    draftId: box.draftId,
    kind: 'featured',
    label: targetId ? `推荐语 ${getTitle(targetType, targetId) ?? targetId}` : '未选目标的推荐语',
    payload: draftPayload,
    enabled: Boolean(box.draftId),
  });

  const collapsedBar =
    listCollapsed && onToggleListCollapsed ? (
      <CollapsedListExpandBar
        label="推荐语"
        count={snapshot.featured.length}
        currentTitle={targetId ? (getTitle(targetType, targetId) ?? targetId) : '新建精选推荐'}
        onExpand={onToggleListCollapsed}
      />
    ) : null;

  return (
    <div className={`tpr-editor-master-detail ${listCollapsed ? 'is-list-collapsed' : ''}`}>
      {/* Left List Pane */}
      <aside className="tpr-editor-list-pane" aria-label="推荐语列表栏">
        <div className="tpr-editor-list-top-row">
          <button
            type="button"
            className="tpr-btn-primary min-h-[32px] min-w-0 flex-1 px-2.5 text-[12.5px]"
            onClick={startDraft}
          >
            <svg
              className="h-[14px] w-[14px] shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            <span className="tpr-truncate">新建精选推荐</span>
          </button>
          {onToggleListCollapsed ? (
            <ListPaneCollapseButton onClick={onToggleListCollapsed} />
          ) : null}
        </div>

        <DraftList
          drafts={box.drafts}
          selectedId={box.draftId}
          onOpen={(draft) => openDraft(draft.id)}
          onDelete={(id) => box.discard(id)}
        />

        <div className="border-b border-[var(--tpr-border-soft)] p-3">
          <ListSearchInput
            value={listQuery}
            onChange={setListQuery}
            ariaLabel="过滤精选推荐列表"
            placeholder="搜索推荐作品或推荐语…"
            className="h-[32px] text-[12.5px]"
          />
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
          {visibleFeatured.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--tpr-muted)]">
              {visibleIds || listQuery ? '没有匹配的推荐语。' : '还没有推荐语。'}
            </div>
          ) : (
            visibleFeatured.map((entry) => {
              const entryTitle = getTitle(entry.targetType, entry.targetId);
              const active = targetType === entry.targetType && targetId === entry.targetId;
              return (
                <button
                  key={`${entry.targetType}:${entry.targetId}`}
                  type="button"
                  onClick={() => pick(entry.targetType, entry.targetId)}
                  className={`tpr-editor-entity-row ${active ? 'is-active' : ''}`}
                >
                  <span className="tpr-truncate w-full text-[13px] font-semibold text-[var(--tpr-fg)]">
                    {entryTitle ?? `${entry.targetId}（目标缺失）`}
                  </span>
                  <div className="flex items-center gap-2 text-[11px] text-[var(--tpr-muted)]">
                    <span className="tpr-badge-oneshot h-[19px] px-1.5 text-[10.5px]">
                      {entry.targetType === 'series' ? '系列' : '文章'}
                    </span>
                    <span className="tpr-font-mono-num">
                      {entry.recommendations.length} 条推荐语
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Detail Form Pane */}
      <form
        className="tpr-editor-form-pane"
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
        <div className="tpr-editor-form-scroll">
          <div className="tpr-editor-form-inner">
            {collapsedBar}
            {draftError ? (
              <div className="tpr-status-banner tpr-status-banner--warn py-2.5 text-[12.5px]">
                <span>草稿未保存：{draftError}</span>
              </div>
            ) : null}

            <div className="tpr-paper-card flex flex-col gap-4 p-5">
              <div className="border-b border-[var(--tpr-border-soft)] pb-2.5">
                <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                  {existingEntry ? '编辑精选推荐' : '新建精选推荐'}
                </h2>
                <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                  为指定文章或系列维护一条或多条编者/读者推荐语，展示于「精选」页面
                </p>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
                  目标作品 <span className="text-[var(--tpr-accent-text)]">*</span>
                </span>
                <FeaturedTargetPicker
                  targetType={targetType}
                  targetId={targetId}
                  options={options}
                  onTypeChange={changeTargetType}
                  onPick={(id) => pick(targetType, id)}
                  onClear={clearTarget}
                />
              </div>

              <div className="flex flex-col gap-3 border-t border-[var(--tpr-border-soft)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
                      推荐语列表（共 {rows.length} 条，支持 Markdown）
                    </span>
                    <p className="m-0 mt-0.5 text-[11.5px] text-[var(--tpr-muted)]">
                      支持 **粗体**、*斜体*、`代码`、[链接](url)、- 列表、&gt; 引用，空行分段。
                    </p>
                  </div>
                  <button
                    type="button"
                    className="tpr-btn-secondary-accent min-h-[30px] px-3 text-[12px]"
                    onClick={() => setRows([...rows, { author: '', text: '' }])}
                  >
                    + 添加一条推荐语
                  </button>
                </div>

                {rows.map((row, index) => (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: 推荐语行按顺序编辑，只追加/删除
                    key={index}
                    className="flex flex-col gap-2.5 rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="tpr-font-mono-num text-[11.5px] font-semibold text-[var(--tpr-muted)]">
                        推荐语 #{index + 1} · {row.text.length}/4000
                      </span>
                      <button
                        type="button"
                        disabled={rows.length <= 1}
                        onClick={() => setRows(rows.filter((_, i) => i !== index))}
                        aria-label="删除这条推荐语"
                        className="cursor-pointer border-0 bg-transparent p-0 text-[12px] text-[var(--tpr-danger-fg)] hover:underline disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        删除此条
                      </button>
                    </div>
                    <Field label="推荐人 (author，可选)">
                      <input
                        className="tpr-paper-input h-[34px]"
                        value={row.author ?? ''}
                        maxLength={200}
                        placeholder="留空则显示为编者按"
                        onChange={(event) =>
                          setRows(
                            rows.map((item, i) =>
                              i === index ? { ...item, author: event.target.value } : item,
                            ),
                          )
                        }
                      />
                    </Field>
                    <Field label="推荐正文 (text)" required>
                      <textarea
                        className="tpr-paper-textarea min-h-[84px]"
                        value={row.text}
                        maxLength={4000}
                        rows={3}
                        placeholder="写下推荐理由，支持 Markdown…"
                        onChange={(event) =>
                          setRows(
                            rows.map((item, i) =>
                              i === index ? { ...item, text: event.target.value } : item,
                            ),
                          )
                        }
                      />
                    </Field>
                  </div>
                ))}
              </div>

              <div className="flex flex-col gap-2 border-t border-[var(--tpr-border-soft)] pt-3">
                <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
                  预览（精选页中的显示效果）
                </span>
                {linkError ? (
                  <p className="m-0 text-xs text-[var(--tpr-danger-fg)]">
                    打开链接失败：{linkError}
                  </p>
                ) : null}
                {previewRows.length === 0 ? (
                  <p className="m-0 text-[12px] text-[var(--tpr-muted)]">
                    填好推荐语后这里会显示预览。
                  </p>
                ) : (
                  <RecommendationList recommendations={previewRows} onLink={openLink} />
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="tpr-editor-action-footer">
          <div>
            {existingEntry ? (
              <button
                type="button"
                className="tpr-btn-danger-ghost min-h-[34px] px-3 text-[12.5px]"
                onClick={() =>
                  void run(
                    async () => {
                      await editor.deleteFeatured(existingEntry.targetType, existingEntry.targetId);
                      clearTarget();
                    },
                    '推荐语已删除',
                    { kind: 'notice', id: existingEntry.targetId },
                  )
                }
              >
                删除整条精选记录
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
              onClick={clearTarget}
            >
              清空
            </button>
            <button
              type="submit"
              className="tpr-btn-primary min-h-[34px] px-4 text-[13px]"
              disabled={!targetId}
            >
              保存精选推荐
            </button>
          </div>
        </div>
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

interface CreditsDragState {
  pointerId: number;
  startX: number;
  startY: number;
  lastClientY: number;
  fromIdx: number;
  targetToIdx: number;
  sourceCard: HTMLElement;
  listEl: HTMLElement;
  ghostEl: HTMLElement | null;
  active: boolean;
  offsetY: number;
  fixedLeft: number;
  autoScrollRaf: number | null;
}

export function CreditsPanel({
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
  const [rows, setRows] = useState<CreditsRow[]>(() => withCreditsKeys(snapshot.credits));
  const [reorderedKey, setReorderedKey] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLOListElement | null>(null);
  const dragRef = useRef<CreditsDragState | null>(null);
  const rowsRef = useRef(rows);
  const cleanupDragRef = useRef<() => void>(() => {});
  rowsRef.current = rows;

  const matched = (index: number): boolean => !visibleIds || visibleIds.has(`credits:${index}`);

  useFocusJump(focus, (id) => {
    const index = id.slice('credits:'.length);
    document
      .querySelector(`[data-credits-index="${index}"]`)
      ?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  });

  useEffect(() => {
    if (!reorderedKey) return;
    const timer = window.setTimeout(() => setReorderedKey(null), 260);
    return () => window.clearTimeout(timer);
  }, [reorderedKey]);

  useEffect(() => {
    return () => {
      cleanupDragRef.current();
    };
  }, []);

  const reorderRow = (fromIdx: number, toIdx: number): void => {
    const current = rowsRef.current;
    if (
      fromIdx < 0 ||
      fromIdx >= current.length ||
      toIdx < 0 ||
      toIdx >= current.length ||
      fromIdx === toIdx
    ) {
      return;
    }
    const next = [...current];
    const [item] = next.splice(fromIdx, 1);
    if (!item) return;
    next.splice(toIdx, 0, item);
    setReorderedKey(item.key);
    setRows(next);
  };

  const move = (index: number, delta: number) => {
    reorderRow(index, index + delta);
  };

  const clearAckDropIndicators = (listEl: HTMLElement | null) => {
    if (!listEl) return;
    for (const el of listEl.querySelectorAll('.is-drop-before, .is-drop-after')) {
      el.classList.remove('is-drop-before', 'is-drop-after');
    }
  };

  const handleHeaderPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    fromIdx: number,
  ): void => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (rows.length <= 1) return;

    const target = event.target as HTMLElement;
    const btn = target.closest('button');
    if (btn && !btn.hasAttribute('data-ack-drag-handle')) return;

    const card = event.currentTarget.closest<HTMLElement>('[data-ack-card]');
    const listEl = listRef.current;
    if (!card || !listEl) return;

    cleanupDragRef.current();

    const updateDropTarget = (clientY: number) => {
      const ds = dragRef.current;
      if (!ds?.active) return;
      const cards = [...ds.listEl.querySelectorAll<HTMLElement>('[data-ack-card]')];
      if (cards.length === 0) return;

      clearAckDropIndicators(ds.listEl);

      let insertIdx: number | null = null;
      let indicatorCard: HTMLElement | null = null;
      let indicatorPos: 'before' | 'after' | null = null;

      for (const candidateCard of cards) {
        const rect = candidateCard.getBoundingClientRect();
        const mid = rect.top + rect.height / 2;
        if (clientY < mid) {
          insertIdx = Number(candidateCard.getAttribute('data-idx'));
          indicatorCard = candidateCard;
          indicatorPos = 'before';
          break;
        }
      }

      if (insertIdx === null) {
        const lastCard = cards[cards.length - 1];
        if (lastCard) {
          insertIdx = Number(lastCard.getAttribute('data-idx')) + 1;
          indicatorCard = lastCard;
          indicatorPos = 'after';
        }
      }

      if (insertIdx === null) return;
      const toIdx = insertIdx > ds.fromIdx ? insertIdx - 1 : insertIdx;
      ds.targetToIdx = toIdx;

      if (toIdx !== ds.fromIdx && indicatorCard && indicatorPos) {
        indicatorCard.classList.add(indicatorPos === 'before' ? 'is-drop-before' : 'is-drop-after');
      }
    };

    const tickAutoScroll = () => {
      const ds = dragRef.current;
      if (!ds?.active) return;
      const scrollEl = scrollContainerRef.current;
      if (scrollEl) {
        const rect = scrollEl.getBoundingClientRect();
        const edge = 64;
        let delta = 0;
        if (ds.lastClientY < rect.top + edge) {
          delta = -Math.ceil(((rect.top + edge - ds.lastClientY) / edge) * 12);
        } else if (ds.lastClientY > rect.bottom - edge) {
          delta = Math.ceil(((ds.lastClientY - (rect.bottom - edge)) / edge) * 12);
        }
        if (delta !== 0) {
          const prevTop = scrollEl.scrollTop;
          scrollEl.scrollTop += delta;
          if (scrollEl.scrollTop !== prevTop) {
            updateDropTarget(ds.lastClientY);
          }
        }
      }
      ds.autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      const ds = dragRef.current;
      if (!ds || moveEvent.pointerId !== ds.pointerId) return;
      ds.lastClientY = moveEvent.clientY;

      if (!ds.active) {
        const dx = moveEvent.clientX - ds.startX;
        const dy = moveEvent.clientY - ds.startY;
        if (Math.hypot(dx, dy) < 5) return;

        ds.active = true;
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }

        const rect = ds.sourceCard.getBoundingClientRect();
        ds.offsetY = ds.startY - rect.top;
        ds.fixedLeft = rect.left;

        const ghost = ds.sourceCard.cloneNode(true) as HTMLElement;
        ghost.classList.remove(
          'is-dragging',
          'is-drop-before',
          'is-drop-after',
          'is-just-reordered',
        );
        ghost.classList.add('tpr-ack-drag-ghost');
        ghost.setAttribute('aria-hidden', 'true');
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;

        const sourceInputs = ds.sourceCard.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          'input, textarea',
        );
        const ghostInputs = ghost.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          'input, textarea',
        );
        sourceInputs.forEach((inp, i) => {
          const targetInp = ghostInputs[i];
          if (targetInp) {
            targetInp.value = inp.value;
            targetInp.tabIndex = -1;
          }
        });
        for (const ghostBtn of ghost.querySelectorAll('button')) {
          ghostBtn.tabIndex = -1;
        }

        document.body.appendChild(ghost);
        ds.ghostEl = ghost;

        ds.sourceCard.classList.add('is-dragging');
        document.body.classList.add('is-ack-dragging');
        ds.autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
      }

      moveEvent.preventDefault();
      if (ds.ghostEl) {
        const ghostY = moveEvent.clientY - ds.offsetY;
        const ghostX =
          ds.fixedLeft + Math.max(-18, Math.min(18, (moveEvent.clientX - ds.startX) * 0.25));
        ds.ghostEl.style.transform = `translate3d(${ghostX}px, ${ghostY}px, 0) scale(1.01)`;
      }
      updateDropTarget(moveEvent.clientY);
    };

    const cleanup = () => {
      const ds = dragRef.current;
      if (!ds) return;
      if (ds.autoScrollRaf !== null) window.cancelAnimationFrame(ds.autoScrollRaf);
      if (ds.ghostEl?.parentNode) ds.ghostEl.parentNode.removeChild(ds.ghostEl);
      ds.sourceCard.classList.remove('is-dragging');
      clearAckDropIndicators(ds.listEl);
      document.body.classList.remove('is-ack-dragging');
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onDragKeydown);
      dragRef.current = null;
    };

    const onPointerUp = (upEvent: PointerEvent) => {
      const ds = dragRef.current;
      if (!ds || upEvent.pointerId !== ds.pointerId) return;
      const wasActive = ds.active;
      const startIndex = ds.fromIdx;
      const targetIndex = ds.targetToIdx;
      cleanup();

      if (wasActive && targetIndex !== startIndex) {
        reorderRow(startIndex, targetIndex);
      }
    };

    const onPointerCancel = (cancelEvent: PointerEvent) => {
      const ds = dragRef.current;
      if (!ds || cancelEvent.pointerId !== ds.pointerId) return;
      cleanup();
    };

    const onDragKeydown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape' && dragRef.current) {
        keyEvent.preventDefault();
        cleanup();
      }
    };

    cleanupDragRef.current = cleanup;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastClientY: event.clientY,
      fromIdx,
      targetToIdx: fromIdx,
      sourceCard: card,
      listEl,
      ghostEl: null,
      active: false,
      offsetY: 0,
      fixedLeft: 0,
      autoScrollRaf: null,
    };

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onDragKeydown);
  };

  const canReorder = rows.length > 1;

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
      className="tpr-editor-form-pane"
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
      <div className="tpr-editor-form-scroll" ref={scrollContainerRef}>
        <div className="mx-auto flex max-w-[960px] flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                鸣谢名单管理
              </h2>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                拖拽卡片标题栏或点右侧箭头调整展示顺序，整体保存至 .tpr 数据库
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
                onClick={() => {
                  box.start();
                  setRows(withCreditsKeys([{ name: '' }]));
                }}
              >
                新建鸣谢草稿
              </button>
              <button
                type="button"
                className="tpr-btn-secondary-accent min-h-[34px] px-3 text-[12.5px]"
                onClick={() => setRows([...rows, { name: '', key: newCreditsKey() }])}
              >
                <svg
                  className="h-[14px] w-[14px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>新增鸣谢条目</span>
              </button>
            </div>
          </div>

          {box.drafts.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {box.drafts.map((draft) => (
                <span
                  key={draft.id}
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs ${
                    box.draftId === draft.id
                      ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                      : 'border-[var(--tpr-border)] bg-[var(--tpr-surface)] text-[var(--tpr-fg-2)]'
                  }`}
                >
                  <button
                    type="button"
                    className="cursor-pointer border-0 bg-transparent p-0 text-current"
                    onClick={() => openDraft(draft.id)}
                  >
                    {draft.label}
                  </button>
                  <button
                    type="button"
                    className="cursor-pointer border-0 bg-transparent p-0 text-current opacity-70 hover:opacity-100"
                    aria-label={`删除草稿 ${draft.label}`}
                    onClick={() => box.discard(draft.id)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          {draftError ? (
            <div className="tpr-status-banner tpr-status-banner--warn py-2.5 text-[12.5px]">
              <span>草稿未保存：{draftError}</span>
            </div>
          ) : null}

          {visibleIds ? (
            <div className="tpr-status-banner tpr-status-banner--notice py-2 text-[12px]">
              <span>搜索中：仅高亮匹配的鸣谢行；鸣谢是整表编辑，保存仍会写入全部行。</span>
            </div>
          ) : null}

          <ol ref={listRef} className="tpr-ack-order-list m-0 flex flex-col gap-3 pl-0">
            {rows.map((row, index) => {
              const rowLabel = row.name.trim() || `条目 #${index + 1}`;
              return (
                <li
                  key={row.key}
                  data-credits-index={index}
                  data-ack-card
                  data-ack-id={row.key}
                  data-idx={index}
                  onDragStart={(event) => event.preventDefault()}
                  className={`tpr-paper-card tpr-ack-order-card flex list-none flex-col gap-3 p-4 ${
                    reorderedKey === row.key ? 'is-just-reordered' : ''
                  } ${
                    matched(index) && visibleIds
                      ? 'border-[var(--tpr-accent)] ring-2 ring-[var(--tpr-accent-soft)]'
                      : ''
                  }`}
                >
                  <div
                    data-ack-drag-header
                    onPointerDown={(event) => handleHeaderPointerDown(event, index)}
                    className={`tpr-ack-card-header ${canReorder ? 'is-draggable' : ''} flex items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-2`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <button
                        type="button"
                        data-ack-drag-handle
                        disabled={!canReorder}
                        aria-label={`拖动调整「${rowLabel}」排序，聚焦后也可按上下方向键移动`}
                        title={
                          canReorder
                            ? '按住拖动调整排序（聚焦后也可按 ↑ ↓ 键移动）'
                            : '仅有一条鸣谢记录'
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'ArrowUp' && index > 0) {
                            event.preventDefault();
                            move(index, -1);
                          } else if (event.key === 'ArrowDown' && index < rows.length - 1) {
                            event.preventDefault();
                            move(index, 1);
                          }
                        }}
                        className="tpr-ack-drag-handle"
                      >
                        <svg
                          className="h-[14px] w-[14px]"
                          viewBox="0 0 24 24"
                          fill="currentColor"
                          aria-hidden="true"
                        >
                          <circle cx="9" cy="6" r="1.5" />
                          <circle cx="15" cy="6" r="1.5" />
                          <circle cx="9" cy="12" r="1.5" />
                          <circle cx="15" cy="12" r="1.5" />
                          <circle cx="9" cy="18" r="1.5" />
                          <circle cx="15" cy="18" r="1.5" />
                        </svg>
                      </button>
                      <span className="tpr-ack-order-badge tpr-font-mono-num inline-flex items-center rounded border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] px-1.5 py-0.5 text-[11.5px] font-semibold text-[var(--tpr-muted)]">
                        条目 #{index + 1}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        className="tpr-btn-icon-only h-7 w-7"
                        onClick={() => move(index, -1)}
                        disabled={index === 0}
                        aria-label="上移"
                        title="上移"
                      >
                        <svg
                          className="h-[14px] w-[14px]"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <polyline points="18 15 12 9 6 15" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="tpr-btn-icon-only h-7 w-7"
                        onClick={() => move(index, 1)}
                        disabled={index === rows.length - 1}
                        aria-label="下移"
                        title="下移"
                      >
                        <svg
                          className="h-[14px] w-[14px]"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="tpr-btn-icon-only h-7 w-7 text-[var(--tpr-danger-fg)]"
                        onClick={() => setRows(rows.filter((_, i) => i !== index))}
                        aria-label="删除"
                        title="删除此条目"
                      >
                        <svg
                          className="h-[14px] w-[14px]"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                        </svg>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <Field label="姓名 / 组织 (name)" required>
                      <input
                        className="tpr-paper-input h-[34px] font-semibold"
                        value={row.name}
                        placeholder="必填"
                        onChange={(event) =>
                          setRows(
                            rows.map((item, i) =>
                              i === index ? { ...item, name: event.target.value } : item,
                            ),
                          )
                        }
                      />
                    </Field>
                    <Field label="职责 / 角色 (role)">
                      <input
                        className="tpr-paper-input h-[34px]"
                        value={row.role ?? ''}
                        placeholder="如：授权汉化、校对"
                        onChange={(event) =>
                          setRows(
                            rows.map((item, i) =>
                              i === index ? { ...item, role: event.target.value } : item,
                            ),
                          )
                        }
                      />
                    </Field>
                    <Field label="链接 (link)">
                      <input
                        className="tpr-paper-input tpr-font-mono-num h-[34px] text-[12px]"
                        value={row.link ?? ''}
                        placeholder="https://…"
                        onChange={(event) =>
                          setRows(
                            rows.map((item, i) =>
                              i === index ? { ...item, link: event.target.value } : item,
                            ),
                          )
                        }
                      />
                    </Field>
                  </div>

                  <Field label="备注 (note)">
                    <input
                      className="tpr-paper-input h-[34px]"
                      value={row.note ?? ''}
                      placeholder="补充致谢说明…"
                      onChange={(event) =>
                        setRows(
                          rows.map((item, i) =>
                            i === index ? { ...item, note: event.target.value } : item,
                          ),
                        )
                      }
                    />
                  </Field>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      <div className="tpr-editor-action-footer">
        <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
          当前共 {rows.length} 条鸣谢记录
        </span>
        <button type="submit" className="tpr-btn-primary min-h-[34px] px-4 text-[13px]">
          整体保存鸣谢名单
        </button>
      </div>
    </form>
  );
}
