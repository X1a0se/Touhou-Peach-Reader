import { isR18Tag, normalizeName } from '@tpr/schema';
import { type ReactNode, useEffect, useRef, useState } from 'react';

export interface PickerOption {
  id: string;
  name: string;
  aliases?: readonly string[] | undefined;
}

export type PickerVariant = 'creator' | 'character' | 'plot';

export interface CreatablePickerProps {
  title: string;
  options: readonly PickerOption[];
  value: readonly string[];
  onChange(next: string[]): void;
  /** 新建（或复用）一个条目，返回 id；`created=false` 表示命中了已有名称/别名 */
  onCreate(name: string): Promise<{ id: string; created: boolean }>;
  /** 输入框占位文案 */
  placeholder?: string;
  /** 触发器未选时的占位文案 */
  triggerPlaceholder?: string;
  /** 没有任何候选时的提示 */
  emptyHint?: string;
  /** 新建/复用后的提示文案 */
  noticeFor(name: string, created: boolean, matchedName: string | undefined): string;
  /** 胶囊视觉变体：creator（作者/译者）、character（角色标签）、plot（剧情标签） */
  variant?: PickerVariant;
  /** 是否允许在列表模式与多卡片模式间切换（角色/剧情标签开启） */
  allowCardMode?: boolean;
  /** 标题行右侧扩展槽（例如剧情标签旁的 R18 快捷开关） */
  headerRight?: ReactNode;
}

function chipClassFor(variant: PickerVariant, option: PickerOption): string {
  if (variant === 'character') return 'is-character';
  if (variant === 'plot') {
    const asR18 = isR18Tag({
      name: option.name,
      aliases: option.aliases ? [...option.aliases] : [],
    });
    return asR18 ? 'is-r18-plot' : 'is-plot';
  }
  return 'is-creator';
}

function CharacterPrefixIcon() {
  return (
    <svg
      className="h-[11px] w-[11px] shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="8" r="4" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </svg>
  );
}

/**
 * 紧凑可搜索下拉多选器（对照 editor.html）：
 * 支持胶囊内联移除、按名称/别名搜索、列表/多卡片视图切换、以及输入即新建。
 * TagPicker / AuthorPicker 都是它的薄包装，保证新建与判重交互只有一份实现。
 */
export function CreatablePicker({
  title,
  options,
  value,
  onChange,
  onCreate,
  placeholder = '搜索已有条目，或输入新名称后新建…',
  triggerPlaceholder,
  emptyHint = '还没有可选条目。',
  noticeFor,
  variant = 'creator',
  allowCardMode = false,
  headerRight,
}: CreatablePickerProps) {
  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'list' | 'cards'>('list');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      searchInputRef.current?.focus({ preventScroll: true });
    }
  }, [open]);

  const needle = filter.trim();
  const key = normalizeName(needle);
  const matches = needle
    ? options.filter(
        (option) =>
          normalizeName(option.name).includes(key) ||
          (option.aliases ?? []).some((alias) => normalizeName(alias).includes(key)),
      )
    : options;
  const exact = needle
    ? options.find(
        (option) =>
          normalizeName(option.name) === key ||
          (option.aliases ?? []).some((alias) => normalizeName(alias) === key),
      )
    : undefined;
  const showCreate = needle !== '' && !exact;

  const selectedSet = new Set(value);
  const selectedOptions = options.filter((option) => selectedSet.has(option.id));
  const isCardMode = allowCardMode && viewMode === 'cards';

  const create = async (): Promise<void> => {
    if (!needle || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await onCreate(needle);
      if (!value.includes(result.id)) onChange([...value, result.id]);
      setFilter('');
      setNotice(noticeFor(needle, result.created, exact?.name));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) => {
    setNotice(null);
    if (selectedSet.has(id)) {
      onChange(value.filter((item) => item !== id));
    } else {
      onChange([...value, id]);
    }
  };

  const renderPrefix = () => {
    if (variant === 'character') return <CharacterPrefixIcon />;
    if (variant === 'plot') return <span className="tpr-font-mono-num opacity-75">#</span>;
    return null;
  };

  const titlePrefix =
    variant === 'character' ? (
      <span className="text-[var(--tpr-tag-char-fg)]">
        <CharacterPrefixIcon />
      </span>
    ) : variant === 'plot' ? (
      <span className="tpr-font-mono-num text-[var(--tpr-muted)]">#</span>
    ) : null;

  return (
    <div className="flex flex-col gap-1.5" ref={rootRef}>
      <div className="flex min-h-[24px] flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
          {titlePrefix}
          <span>{title}</span>
          <span className="tpr-font-mono-num text-[11px] font-normal text-[var(--tpr-muted)]">
            ({selectedOptions.length})
          </span>
        </span>
        {headerRight ?? <span className="text-[11px] text-[var(--tpr-muted)]">常用优先</span>}
      </div>

      <div className="tpr-compact-ms">
        <div
          role="combobox"
          tabIndex={0}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label={`${title}选择器`}
          className={`tpr-compact-ms-trigger ${open ? 'is-open' : ''}`}
          onClick={() => setOpen((prev) => !prev)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
              event.preventDefault();
              setOpen(true);
            }
          }}
        >
          {selectedOptions.length === 0 ? (
            <span className="select-none px-1 text-[12.5px] text-[var(--tpr-muted)]">
              {triggerPlaceholder ?? `选择${title}（支持搜索或新建）…`}
            </span>
          ) : (
            selectedOptions.map((option) => (
              <span
                key={option.id}
                className={`tpr-compact-ms-chip ${chipClassFor(variant, option)}`}
              >
                {renderPrefix()}
                <span className="tpr-truncate max-w-[140px]">{option.name}</span>
                <button
                  type="button"
                  className="tpr-compact-ms-chip-remove"
                  aria-label={`移除 ${option.name}`}
                  title="移除"
                  onClick={(event) => {
                    event.stopPropagation();
                    toggle(option.id);
                  }}
                >
                  <svg
                    className="h-[11px] w-[11px]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </span>
            ))
          )}

          <svg
            className="tpr-compact-ms-chevron h-[14px] w-[14px]"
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
        </div>

        {open ? (
          <div className="tpr-compact-ms-popover" role="listbox" aria-multiselectable="true">
            <div className="tpr-compact-ms-search-bar">
              <svg
                className="h-[13px] w-[13px] shrink-0 text-[var(--tpr-muted)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7.5" />
                <path d="M20 20l-3.8-3.8" />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                className="tpr-compact-ms-search-input"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  if (showCreate) void create();
                }}
                placeholder={placeholder}
                aria-label={`${title}：搜索或新建`}
                maxLength={60}
                autoComplete="off"
              />
              {filter ? (
                <button
                  type="button"
                  onClick={() => setFilter('')}
                  className="border-0 bg-transparent px-1 text-[11px] text-[var(--tpr-muted)] hover:text-[var(--tpr-fg)]"
                  aria-label="清空搜索"
                >
                  清空
                </button>
              ) : null}
              {allowCardMode ? (
                <fieldset className="tpr-compact-ms-mode-switch m-0" aria-label="切换选择视图">
                  <button
                    type="button"
                    className={`tpr-compact-ms-mode-btn ${!isCardMode ? 'is-active' : ''}`}
                    aria-pressed={!isCardMode}
                    onClick={() => setViewMode('list')}
                    title="列表模式（含别名）"
                  >
                    <svg
                      className="h-[11px] w-[11px]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <line x1="8" y1="6" x2="21" y2="6" />
                      <line x1="8" y1="12" x2="21" y2="12" />
                      <line x1="8" y1="18" x2="21" y2="18" />
                      <line x1="3" y1="6" x2="3.01" y2="6" />
                      <line x1="3" y1="12" x2="3.01" y2="12" />
                      <line x1="3" y1="18" x2="3.01" y2="18" />
                    </svg>
                    <span>列表</span>
                  </button>
                  <button
                    type="button"
                    className={`tpr-compact-ms-mode-btn ${isCardMode ? 'is-active' : ''}`}
                    aria-pressed={isCardMode}
                    onClick={() => setViewMode('cards')}
                    title="多卡片模式（仅显示本名，适合多选）"
                  >
                    <svg
                      className="h-[11px] w-[11px]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="3" y="3" width="7" height="7" rx="1" />
                      <rect x="14" y="3" width="7" height="7" rx="1" />
                      <rect x="3" y="14" width="7" height="7" rx="1" />
                      <rect x="14" y="14" width="7" height="7" rx="1" />
                    </svg>
                    <span>多卡片</span>
                  </button>
                </fieldset>
              ) : null}
            </div>

            {showCreate ? (
              <div className="border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-2.5 py-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void create()}
                  className="tpr-btn-secondary-accent min-h-[28px] w-full justify-start px-2.5 text-[12px]"
                >
                  {busy ? '新建中…' : `+ 新建「${needle}」并选中`}
                </button>
              </div>
            ) : null}

            <div className={`tpr-compact-ms-list ${isCardMode ? 'is-cards' : ''}`}>
              {matches.length === 0 ? (
                <div
                  className={`${isCardMode ? 'col-span-full ' : ''}flex flex-col items-center gap-1.5 px-3 py-4 text-center text-[12px] text-[var(--tpr-muted)]`}
                >
                  <span>{needle ? `未找到「${needle}」，可点击上方按钮新建` : emptyHint}</span>
                  {needle ? (
                    <button
                      type="button"
                      onClick={() => setFilter('')}
                      className="border-0 bg-transparent text-[11.5px] font-semibold text-[var(--tpr-accent-text)] hover:underline"
                    >
                      重置搜索
                    </button>
                  ) : null}
                </div>
              ) : (
                matches.map((option) => {
                  const active = selectedSet.has(option.id);
                  const chipCls = chipClassFor(variant, option);
                  const isR18 = chipCls === 'is-r18-plot';
                  const aliasText = (option.aliases ?? []).slice(0, 2).join(' / ');

                  if (isCardMode) {
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        title={option.name}
                        onClick={() => toggle(option.id)}
                        className={`tpr-compact-ms-card ${chipCls} ${active ? 'is-selected' : ''}`}
                      >
                        <span className="tpr-compact-ms-card-check" aria-hidden="true">
                          {active ? (
                            <svg
                              className="h-[9px] w-[9px]"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="3.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          ) : null}
                        </span>
                        <span
                          className={`tpr-truncate flex-1 ${isR18 && !active ? 'font-semibold text-[var(--tpr-r18-fg)]' : ''}`}
                        >
                          {option.name}
                        </span>
                      </button>
                    );
                  }

                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => toggle(option.id)}
                      className={`tpr-compact-ms-option ${active ? 'is-selected' : ''}`}
                    >
                      <span className="tpr-compact-ms-check" aria-hidden="true">
                        {active ? (
                          <svg
                            className="h-[10px] w-[10px]"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="3"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        ) : null}
                      </span>
                      <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                        {renderPrefix()}
                        <span
                          className={`tpr-truncate font-medium ${isR18 ? 'font-semibold text-[var(--tpr-r18-fg)]' : ''}`}
                        >
                          {option.name}
                        </span>
                        {aliasText ? (
                          <span className="tpr-truncate text-[11px] text-[var(--tpr-muted)]">
                            {aliasText}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="tpr-compact-ms-footer">
              <span className="tpr-font-mono-num">
                已选 {selectedOptions.length} 项 · {isCardMode ? '多卡片仅本名' : '常用优先'}
              </span>
              <div className="flex items-center gap-2">
                {selectedOptions.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => onChange([])}
                    className="border-0 bg-transparent text-[11.5px] text-[var(--tpr-muted)] hover:text-[var(--tpr-danger-fg)]"
                  >
                    清空已选
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="border-0 bg-transparent text-[11.5px] font-semibold text-[var(--tpr-accent-text)] hover:underline"
                >
                  完成
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {notice ? <span className="text-[11.5px] text-[var(--tpr-success)]">{notice}</span> : null}
      {error ? <span className="text-[11.5px] text-[var(--tpr-danger-fg)]">{error}</span> : null}
    </div>
  );
}
