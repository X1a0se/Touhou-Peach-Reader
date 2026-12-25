import type { ImageAsset } from '@tpr/schema';
import { type ReactNode, type Ref, useEffect, useRef } from 'react';
import type { EditorEnterKind } from '../../motion/editorMotion.js';

export type EditorTab =
  | 'articles'
  | 'series'
  | 'authors'
  | 'tags'
  | 'images'
  | 'featured'
  | 'credits';

export const EDITOR_TABS: { key: EditorTab; label: string }[] = [
  { key: 'articles', label: '文章' },
  { key: 'series', label: '系列' },
  { key: 'authors', label: '作者' },
  { key: 'tags', label: '标签' },
  { key: 'images', label: '图片' },
  { key: 'featured', label: '推荐语' },
  { key: 'credits', label: '鸣谢' },
];

export interface RunReceipt {
  kind: EditorEnterKind;
  id: string;
}

export type Run = (
  action: () => Promise<void>,
  done: string | (() => string),
  receipt?: RunReceipt,
) => Promise<boolean>;

export const IMAGE_KIND_LABEL: Record<ImageAsset['kind'], string> = {
  cover: '封面',
  illustration: '插图',
  captioned: '配图',
  other: '其他',
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 7 个一级 Tab 线框 SVG 图标（对照 editor.html） */
export function EditorTabIcon({ tab }: { tab: EditorTab }) {
  const cls = 'h-[15px] w-[15px] shrink-0';
  switch (tab) {
    case 'articles':
      return (
        <svg
          className={cls}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      );
    case 'series':
      return (
        <svg
          className={cls}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
        </svg>
      );
    case 'authors':
      return (
        <svg
          className={cls}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </svg>
      );
    case 'tags':
      return (
        <svg
          className={cls}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
          <line x1="7" y1="7" x2="7.01" y2="7" />
        </svg>
      );
    case 'images':
      return (
        <svg
          className={cls}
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
      );
    case 'featured':
      return (
        <svg
          className={cls}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      );
    case 'credits':
      return (
        <svg
          className={cls}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
  }
}

export function Field({
  label,
  required = false,
  hint,
  children,
  containerRef,
  className,
}: {
  label: string;
  required?: boolean;
  hint?: string;
  children: ReactNode;
  containerRef?: Ref<HTMLLabelElement>;
  className?: string;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: Field 的控件由 children 传入，label 会自然包裹
    <label ref={containerRef} className={`flex flex-col gap-1.5 ${className ?? ''}`}>
      <span className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
        <span>{label}</span>
        {required ? <span className="text-[var(--tpr-accent-text)]">*</span> : null}
      </span>
      {children}
      {hint ? <span className="text-[11.5px] text-[var(--tpr-muted)]">{hint}</span> : null}
    </label>
  );
}

/**
 * 搜索跳转：只在 focus.token 变化时执行一次。
 * 用 ref 保存最新回调，依赖只留 id/token，避免保存 refresh 后把正在编辑的表单重置。
 */
export function useFocusJump(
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

export function EntityEmptyState({
  text,
  collapsedBar,
}: {
  text: string;
  collapsedBar?: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col bg-[var(--tpr-bg)]">
      {collapsedBar ? <div className="px-6 pt-4">{collapsedBar}</div> : null}
      <div className="flex flex-1 items-center justify-center p-8">
        <div className="max-w-[360px] rounded-xl border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-6 py-8 text-center">
          <p className="m-0 text-[13.5px] text-[var(--tpr-muted)]">{text}</p>
        </div>
      </div>
    </div>
  );
}

/** 左侧列表栏折叠图标按钮（32×32，置于列表栏顶部右侧） */
export function ListPaneCollapseButton({
  onClick,
  size = 'md',
}: {
  onClick(): void;
  size?: 'sm' | 'md';
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`tpr-editor-list-collapse-btn ${size === 'sm' ? 'h-[26px] w-[26px]' : 'h-[32px] w-[32px]'}`}
      title="收起列表栏"
      aria-label="收起列表栏"
    >
      <svg
        className={size === 'sm' ? 'h-[13px] w-[13px]' : 'h-[14px] w-[14px]'}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <line x1="9" y1="4" x2="9" y2="20" />
        <polyline points="15 10 13 12 15 14" />
      </svg>
    </button>
  );
}

/** 左侧实体列表栏折叠后，在右侧表单顶部展示的快捷展开条 */
export function CollapsedListExpandBar({
  label,
  count,
  currentTitle,
  onExpand,
}: {
  label: string;
  count: number;
  currentTitle?: string | undefined;
  onExpand(): void;
}) {
  return (
    <div className="tpr-collapsed-list-bar">
      <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--tpr-fg-2)]">
        <span className="shrink-0 font-medium">
          已收起{label}列表栏（<span className="tpr-font-mono-num">{count}</span> 项）
        </span>
        {currentTitle ? (
          <>
            <span className="text-[var(--tpr-border)]" aria-hidden="true">
              ·
            </span>
            <span className="tpr-truncate text-[var(--tpr-muted)]">当前：{currentTitle}</span>
          </>
        ) : null}
      </div>
      <button type="button" onClick={onExpand} className="tpr-collapsed-list-expand-btn">
        <svg
          className="h-[13px] w-[13px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <line x1="9" y1="4" x2="9" y2="20" />
          <polyline points="13 10 15 12 13 14" />
        </svg>
        <span>展开{label}列表</span>
      </button>
    </div>
  );
}

/** 统一线框 SVG 复选框（纯视觉，不依赖文本对勾） */
export function PaperCheckbox({
  checked,
  tone = 'accent',
}: {
  checked: boolean;
  tone?: 'accent' | 'warn';
}) {
  return (
    <span
      className={`tpr-paper-checkbox ${tone === 'warn' ? 'is-warn' : ''} ${checked ? 'is-checked' : ''}`}
      aria-hidden="true"
    >
      {checked ? (
        <svg
          className="h-[11px] w-[11px]"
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
      ) : null}
    </span>
  );
}
