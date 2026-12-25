import type { ImageAsset } from '@tpr/schema';
import { type Dispatch, type SetStateAction, useRef, useState } from 'react';
import { useServices } from '../../context.js';
import { filterByQuery, joinSearchParts } from '../../editor/filter.js';
import { prepareImageUpload, uploadNotice } from '../../editor/image-upload.js';
import { IMAGE_ACCEPT, validateImageFile } from '../../editor/images.js';
import { useRecent } from '../../editor/RecentProvider.js';
import { imageSource } from '../../lib/images.js';
import { useLibraryContext } from '../../library/LibraryProvider.js';
import { useSettingsContext } from '../../settings/SettingsProvider.js';
import { CompressImagesSwitch } from '../CompressImagesSwitch.js';

const IMAGE_KIND_LABEL: Record<ImageAsset['kind'], string> = {
  cover: '封面',
  illustration: '插图',
  captioned: '配图',
  other: '其他',
};

function coverOptionLabel(image: ImageAsset): string {
  const kind = IMAGE_KIND_LABEL[image.kind];
  return image.caption ? `${image.caption}（${kind}）` : `${kind} · ${image.file}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CoverAndIllustrationsCardProps {
  images: readonly ImageAsset[];
  coverImageId: string;
  onCoverChange(id: string): void;
  illustrationImageIds: string[];
  onIllustrationsChange: Dispatch<SetStateAction<string[]>>;
  illustrationTitle?: string;
  defaultOpen?: boolean;
}

/**
 * 封面与插图统一卡片（对照 editor.html）：
 * - 可点击标题行手动折叠/展开，折叠时展示「封面：已设/宣纸素笺」与「插图：N 张」摘要胶囊
 * - 头部含全局「上传时压缩图片」Switch
 * - 上半区：封面下拉 + 内联上传封面按钮 + 右侧 3:4 封面预览（无封面显示宣纸素笺兜底）
 * - 下半区：插图多关键词搜索 + 内联上传插图（支持多选）+ 缩略图多选卡片网格（已勾选项始终可见）
 */
export function CoverAndIllustrationsCard({
  images,
  coverImageId,
  onCoverChange,
  illustrationImageIds,
  onIllustrationsChange,
  illustrationTitle = '插图多选',
  defaultOpen = true,
}: CoverAndIllustrationsCardProps) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const { settings, ready: settingsReady } = useSettingsContext();
  const recent = useRecent();

  const [open, setOpen] = useState(defaultOpen);
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverMessage, setCoverMessage] = useState<string | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  const [illustBusy, setIllustBusy] = useState(false);
  const [illustMessage, setIllustMessage] = useState<string | null>(null);
  const [illustQuery, setIllustQuery] = useState('');
  const illustInputRef = useRef<HTMLInputElement | null>(null);

  const loaded = services.library.current();
  const toUrl = (image: ImageAsset) =>
    loaded ? imageSource(services.platform, loaded.dir, image) : '';

  const selectedCover = images.find((image) => image.id === coverImageId) ?? null;
  const coverPreviewUrl = selectedCover ? toUrl(selectedCover) : '';

  const uploadCover = async (file: File): Promise<void> => {
    const invalid = validateImageFile(file);
    if (invalid !== null) {
      setCoverMessage(invalid);
      return;
    }
    setCoverBusy(true);
    setCoverMessage(null);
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
      onCoverChange(id);
      setCoverMessage(uploadNotice(prepared, file.name, '已上传并选中'));
    } catch (error) {
      setCoverMessage(`上传失败：${errorText(error)}`);
    } finally {
      setCoverBusy(false);
    }
  };

  const uploadIllustration = async (file: File): Promise<void> => {
    const invalid = validateImageFile(file);
    if (invalid !== null) {
      setIllustMessage(invalid);
      return;
    }
    setIllustBusy(true);
    setIllustMessage(null);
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
      onIllustrationsChange((current) => [...current, id]);
      setIllustMessage(uploadNotice(prepared, file.name, '已上传插图'));
    } catch (error) {
      setIllustMessage(`上传失败：${errorText(error)}`);
    } finally {
      setIllustBusy(false);
    }
  };

  const selectedIllustSet = new Set(illustrationImageIds);
  const matchedIllustIds = new Set(
    filterByQuery(images, illustQuery, (image) =>
      joinSearchParts([image.caption, image.file, image.id, IMAGE_KIND_LABEL[image.kind]]),
    ).map((image) => image.id),
  );
  const visibleIllustrations = images.filter(
    (image) => matchedIllustIds.has(image.id) || selectedIllustSet.has(image.id),
  );

  const toggleIllustration = (id: string) => {
    onIllustrationsChange((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const coverSummary = selectedCover ? '封面：已设' : '封面：宣纸素笺';
  const illustSummary = `插图：${illustrationImageIds.length} 张`;

  return (
    <div className="tpr-paper-card overflow-hidden">
      <div className={`tpr-collapsible-card-head-row cursor-default ${open ? 'is-open' : ''}`}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-2 border-0 bg-transparent p-0 text-left"
        >
          <svg
            className="h-4 w-4 shrink-0 text-[var(--tpr-muted)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
          <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
            封面与插图
          </h3>
          <span className="tpr-card-summary-pill">{coverSummary}</span>
          <span className="tpr-card-summary-pill">{illustSummary}</span>
        </button>
        <div className="flex shrink-0 items-center gap-2.5">
          <CompressImagesSwitch compact />
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? '收起封面与插图' : '展开封面与插图'}
            onClick={() => setOpen((prev) => !prev)}
            className="tpr-btn-icon-only h-7 w-7"
          >
            <svg
              className={`h-4 w-4 text-[var(--tpr-muted)] transition-transform ${open ? 'rotate-180' : ''}`}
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

      {open ? (
        <div className="flex flex-col gap-4 p-4">
          {/* Cover Field */}
          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-[minmax(0,1fr)_104px]">
            <div className="flex flex-col gap-2">
              <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">封面图片</span>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="封面图片"
                  className="tpr-paper-select h-[36px] min-w-[200px] flex-1"
                  value={coverImageId}
                  onChange={(event) => onCoverChange(event.target.value)}
                >
                  <option value="">无封面（使用宣纸素笺兜底）</option>
                  {images.map((image) => (
                    <option key={image.id} value={image.id}>
                      {coverOptionLabel(image)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={coverBusy || !settingsReady}
                  onClick={() => coverInputRef.current?.click()}
                  className="tpr-btn-ghost min-h-[36px] shrink-0 px-3 text-[12.5px]"
                >
                  <svg
                    className="h-[14px] w-[14px] shrink-0"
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
                  <span>{coverBusy ? '上传中…' : '内联上传封面'}</span>
                </button>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept={IMAGE_ACCEPT}
                  className="hidden"
                  disabled={coverBusy || !settingsReady}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void uploadCover(file);
                  }}
                />
              </div>
              <p className="m-0 text-[11.5px] text-[var(--tpr-muted)]">
                {coverMessage ??
                  (selectedCover
                    ? `当前选中：${selectedCover.caption || selectedCover.file}（${IMAGE_KIND_LABEL[selectedCover.kind]}）`
                    : '未指定封面时，书库列表与阅读器将展示宣纸素笺题签。')}
              </p>
            </div>

            <div className="flex aspect-[3/4] w-[104px] shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)]">
              {coverPreviewUrl !== '' ? (
                <img
                  src={coverPreviewUrl}
                  alt={selectedCover?.caption ?? '当前封面'}
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="tpr-font-display p-2 text-center text-[11px] leading-snug text-[var(--tpr-muted)]">
                  宣纸素笺
                  <br />
                  无封面
                </div>
              )}
            </div>
          </div>

          {/* Illustrations Multi-Select Field */}
          <div className="flex flex-col gap-2 border-t border-[var(--tpr-border-soft)] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
                <span>{illustrationTitle}</span>
                <span className="tpr-font-mono-num text-[11px] font-normal text-[var(--tpr-muted)]">
                  (已选 {illustrationImageIds.length})
                </span>
              </span>
              <button
                type="button"
                disabled={illustBusy || !settingsReady}
                onClick={() => illustInputRef.current?.click()}
                className="tpr-btn-ghost min-h-[30px] px-2.5 text-[12px]"
              >
                <svg
                  className="h-[13px] w-[13px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>{illustBusy ? '上传中…' : '内联上传插图'}</span>
              </button>
              <input
                ref={illustInputRef}
                type="file"
                accept={IMAGE_ACCEPT}
                multiple
                className="hidden"
                disabled={illustBusy || !settingsReady}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = '';
                  void (async () => {
                    for (const file of files) await uploadIllustration(file);
                  })();
                }}
              />
            </div>

            <input
              type="search"
              value={illustQuery}
              onChange={(event) => setIllustQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setIllustQuery('');
                }
              }}
              aria-label="搜索插图"
              placeholder="支持空格分隔多关键词过滤插图，已勾选项始终保持可见…"
              className="tpr-paper-input h-[32px] text-[12.5px]"
            />

            {illustMessage ? (
              <span className="text-[11.5px] text-[var(--tpr-muted)]">{illustMessage}</span>
            ) : null}

            {images.length === 0 ? (
              <p className="m-0 py-3 text-center text-[12px] text-[var(--tpr-muted)]">
                图库暂无图片，可点击右上角「内联上传插图」。
              </p>
            ) : visibleIllustrations.length === 0 ? (
              <p className="m-0 py-3 text-center text-[12px] text-[var(--tpr-muted)]">
                没有匹配的插图。
              </p>
            ) : (
              <div className="grid max-h-[196px] grid-cols-1 gap-2 overflow-y-auto p-0.5 sm:grid-cols-2 lg:grid-cols-3">
                {visibleIllustrations.map((image) => {
                  const checked = selectedIllustSet.has(image.id);
                  const url = toUrl(image);
                  return (
                    <label
                      key={image.id}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-lg border p-2 transition-colors ${
                        checked
                          ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)]'
                          : 'border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] hover:bg-[var(--tpr-surface-warm)]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="tpr-checkbox h-4 w-4 shrink-0"
                        checked={checked}
                        onChange={() => toggleIllustration(image.id)}
                      />
                      {url !== '' ? (
                        <img
                          src={url}
                          alt={image.caption ?? image.file}
                          className="h-8 w-11 shrink-0 rounded border border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)] object-cover"
                        />
                      ) : null}
                      <span className="min-w-0 flex-1">
                        <span className="tpr-truncate block text-[12px] font-medium text-[var(--tpr-fg)]">
                          {image.caption || image.file}
                        </span>
                        <span className="tpr-truncate block text-[10.5px] text-[var(--tpr-muted)]">
                          {IMAGE_KIND_LABEL[image.kind]} · {image.file}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
