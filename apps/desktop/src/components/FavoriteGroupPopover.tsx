import { FAVORITE_GROUP_NAME_MAX, type FavoriteKind } from '@tpr/core';
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useFavorites } from '../favorites/FavoritesProvider.js';

export interface FavoriteGroupPopoverProps {
  kind: FavoriteKind;
  id: string;
  /** 视觉变体：reader 适合阅读器顶栏图标钮；compact 适合卡片操作栏；default 适合详情页收藏钮旁 */
  variant?: 'default' | 'reader' | 'compact';
  /** 面板水平对齐方向 */
  align?: 'left' | 'right';
  onNotify?: (message: string) => void;
}

const POPOVER_WIDTH = 264;
const POPOVER_ESTIMATED_HEIGHT = 280;
const VIEWPORT_GAP = 12;

/**
 * 收藏归属分组快捷微面板（经 Portal 挂载到 body，避免被卡片 overflow:hidden 裁切；纯实色纸面浮层，无毛玻璃）。
 * 支持多选归属分组以及原地新建分组并自动归入。
 */
export function FavoriteGroupPopover({
  kind,
  id,
  variant = 'default',
  align = 'right',
  onNotify,
}: FavoriteGroupPopoverProps) {
  const { groups, groupsOf, toggleItemGroup, createGroup } = useFavorites();
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const assignedIds = groupsOf(kind, id);
  const assignedSet = new Set(assignedIds);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const panelHeight = panelRef.current?.offsetHeight || POPOVER_ESTIMATED_HEIGHT;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = align === 'left' ? rect.left : rect.right - POPOVER_WIDTH;
    left = Math.max(VIEWPORT_GAP, Math.min(left, vw - POPOVER_WIDTH - VIEWPORT_GAP));

    const spaceBelow = vh - rect.bottom - VIEWPORT_GAP;
    const spaceAbove = rect.top - VIEWPORT_GAP;
    let top: number;
    if (spaceBelow >= panelHeight || spaceBelow >= spaceAbove) {
      top = Math.min(rect.bottom + 6, vh - panelHeight - VIEWPORT_GAP);
    } else {
      top = Math.max(VIEWPORT_GAP, rect.top - panelHeight - 6);
    }

    setCoords({ top, left });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onViewportChange = (): void => {
      updatePosition();
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, updatePosition]);

  const handleToggleGroup = async (groupId: string, groupName: string): Promise<void> => {
    setError(null);
    try {
      const joined = await toggleItemGroup(kind, id, groupId);
      onNotify?.(joined ? `已加入分组「${groupName}」` : `已移出分组「${groupName}」`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const handleCreateAndAssign = async (): Promise<void> => {
    const trimmed = newName.trim();
    if (!trimmed) {
      setError('请输入分组名称');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createGroup(trimmed);
      await toggleItemGroup(kind, id, created.id);
      setNewName('');
      onNotify?.(`已新建并加入分组「${created.name}」`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const triggerLabel =
    assignedIds.length > 0 ? `收藏分组（已选 ${assignedIds.length} 个）` : '设置收藏分组';

  const triggerClassName =
    variant === 'reader'
      ? `tpr-btn-icon-only relative ${open || assignedIds.length > 0 ? 'is-active' : ''}`
      : variant === 'compact'
        ? `tpr-btn-ghost min-h-[30px] px-2 text-[12px] ${assignedIds.length > 0 ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]' : ''}`
        : `tpr-btn-ghost min-h-[34px] px-2.5 text-[12.5px] ${assignedIds.length > 0 ? 'border-[var(--tpr-accent-border)] bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]' : ''}`;

  const panelStyle: CSSProperties = coords
    ? {
        position: 'fixed',
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        width: `${POPOVER_WIDTH}px`,
      }
    : { position: 'fixed', top: '-9999px', left: '-9999px', width: `${POPOVER_WIDTH}px` };

  const panel = open ? (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="选择收藏分组"
      style={panelStyle}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      className="z-[80] rounded-[10px] border border-[var(--tpr-border)] bg-[var(--tpr-surface)] p-3 text-left shadow-[var(--tpr-elev-pop)]"
    >
      <div className="mb-2 flex items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-2">
        <span className="text-[12.5px] font-semibold text-[var(--tpr-fg)]">归属收藏分组</span>
        <button
          type="button"
          aria-label="关闭分组面板"
          onClick={() => setOpen(false)}
          className="tpr-btn-icon-only h-6 w-6 text-[13px]"
        >
          ×
        </button>
      </div>

      {groups.length === 0 ? (
        <p className="mt-0 mb-2.5 text-[12px] leading-relaxed text-[var(--tpr-muted)]">
          还没有自定义分组，可以在下方直接新建一个书单。
        </p>
      ) : (
        <ul className="m-0 mb-2.5 flex max-h-[180px] list-none flex-col gap-1 overflow-y-auto p-0">
          {groups.map((group) => {
            const checked = assignedSet.has(group.id);
            const count = group.articles.length + group.series.length;
            return (
              <li key={group.id}>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12.5px] text-[var(--tpr-fg)] transition-colors hover:bg-[var(--tpr-surface-hover)]">
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      className="tpr-checkbox shrink-0"
                      checked={checked}
                      onChange={() => void handleToggleGroup(group.id, group.name)}
                    />
                    <span className="tpr-truncate">{group.name}</span>
                  </span>
                  <span className="tpr-font-mono-num shrink-0 text-[11px] text-[var(--tpr-muted)]">
                    {count}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      <div className="border-t border-[var(--tpr-border-soft)] pt-2.5">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            maxLength={FAVORITE_GROUP_NAME_MAX}
            value={newName}
            disabled={busy}
            onChange={(event) => {
              setNewName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void handleCreateAndAssign();
              }
            }}
            placeholder="新建分组并加入…"
            aria-label="新建收藏分组名称"
            className="h-[30px] min-w-0 flex-1 rounded-md border border-[var(--tpr-border)] bg-[var(--tpr-bg)] px-2 text-[12px] text-[var(--tpr-fg)] placeholder:text-[var(--tpr-muted)] focus:border-[var(--tpr-accent)] focus:outline-none"
          />
          <button
            type="button"
            disabled={busy || newName.trim().length === 0}
            onClick={() => void handleCreateAndAssign()}
            className="tpr-btn-primary min-h-[30px] px-2.5 text-[12px]"
          >
            新建
          </button>
        </div>
        {error !== null ? (
          <p className="mt-1.5 mb-0 text-[11.5px] text-[var(--tpr-danger)]">{error}</p>
        ) : null}
      </div>
    </div>
  ) : null;

  return (
    <div className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={triggerLabel}
        title={triggerLabel}
        onClick={(event) => {
          event.stopPropagation();
          setError(null);
          setOpen((prev) => !prev);
        }}
        className={triggerClassName}
      >
        <svg
          className={variant === 'reader' ? 'h-[16px] w-[16px]' : 'h-[14px] w-[14px] shrink-0'}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          <line x1="12" y1="11" x2="12" y2="17" />
          <line x1="9" y1="14" x2="15" y2="14" />
        </svg>
        {variant === 'reader' ? (
          assignedIds.length > 0 ? (
            <span
              className="tpr-font-mono-num absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--tpr-accent)] px-1 text-[10px] font-semibold leading-none text-[var(--tpr-accent-on)]"
              aria-hidden="true"
            >
              {assignedIds.length}
            </span>
          ) : null
        ) : (
          <span>{assignedIds.length > 0 ? `分组 (${assignedIds.length})` : '分组'}</span>
        )}
      </button>

      {panel && typeof document !== 'undefined' ? createPortal(panel, document.body) : null}
    </div>
  );
}
