import {
  FAVORITE_GROUP_NAME_MAX,
  type FavoriteEntry,
  type FavoriteGroup,
  type FavoriteKind,
} from '@tpr/core';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';

export interface ToggleFavoriteOptions {
  /** 是否在非收藏页新增收藏时弹出「选择加入分组」小弹窗（默认 true） */
  promptGroup?: boolean;
}

interface GroupPromptTarget {
  kind: FavoriteKind;
  id: string;
  title: string;
}

interface FavoritesContextValue {
  entries: { articles: FavoriteEntry[]; series: FavoriteEntry[] };
  groups: FavoriteGroup[];
  isFavorite(kind: FavoriteKind, id: string): boolean;
  groupsOf(kind: FavoriteKind, id: string): string[];
  toggle(kind: FavoriteKind, id: string, options?: ToggleFavoriteOptions): Promise<boolean>;
  remove(kind: FavoriteKind, id: string): Promise<void>;
  createGroup(name: string): Promise<FavoriteGroup>;
  renameGroup(groupId: string, name: string): Promise<FavoriteGroup>;
  deleteGroup(groupId: string): Promise<void>;
  setItemGroups(kind: FavoriteKind, id: string, groupIds: readonly string[]): Promise<string[]>;
  toggleItemGroup(kind: FavoriteKind, id: string, groupId: string): Promise<boolean>;
  refresh(): void;
}

const FavoritesContext = createContext<FavoritesContextValue | null>(null);

function isOnFavoritesRoute(): boolean {
  if (typeof window === 'undefined') return false;
  return /^#\/favorites(?:$|[/?])/.test(window.location.hash);
}

export function FavoritesProvider({ children }: { children: ReactNode }) {
  const services = useServices();
  const { snapshot } = useLibraryContext();
  const databaseId = snapshot?.manifest.databaseId ?? null;
  const [version, setVersion] = useState(0);
  const [promptTarget, setPromptTarget] = useState<GroupPromptTarget | null>(null);
  const [promptNewName, setPromptNewName] = useState('');
  const [promptError, setPromptError] = useState<string | null>(null);
  const [promptBusy, setPromptBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!actionError) return;
    const timer = window.setTimeout(() => setActionError(null), 6000);
    return () => window.clearTimeout(timer);
  }, [actionError]);

  const refresh = useCallback(() => setVersion((value) => value + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: databaseId 变化时需重新加载收藏列表
  useEffect(() => {
    let cancelled = false;
    setPromptTarget(null);
    void services.favorites.load().then(() => {
      if (!cancelled) refresh();
    });
    return () => {
      cancelled = true;
    };
  }, [services, databaseId, refresh]);

  useEffect(() => {
    if (!promptTarget) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPromptTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [promptTarget]);

  const toggle = useCallback(
    async (kind: FavoriteKind, id: string, options?: ToggleFavoriteOptions) => {
      setActionError(null);
      try {
        await services.favorites.load();
        const next = await services.favorites.toggle(kind, id);
        refresh();
        const shouldPrompt = next && options?.promptGroup !== false && !isOnFavoritesRoute();
        if (shouldPrompt) {
          const title =
            kind === 'article'
              ? (snapshot?.maps.articles.get(id)?.title ?? id)
              : (snapshot?.maps.series.get(id)?.title ?? id);
          setPromptNewName('');
          setPromptError(null);
          setPromptTarget({ kind, id, title });
        }
        return next;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        console.error('[favorites] 切换收藏状态失败', cause);
        setActionError(`收藏操作失败：${message}`);
        return services.favorites.isFavorite(kind, id);
      }
    },
    [services, refresh, snapshot],
  );

  const remove = useCallback(
    async (kind: FavoriteKind, id: string) => {
      await services.favorites.remove(kind, id);
      refresh();
    },
    [services, refresh],
  );

  const createGroup = useCallback(
    async (name: string) => {
      const created = await services.favorites.createGroup(name);
      refresh();
      return created;
    },
    [services, refresh],
  );

  const renameGroup = useCallback(
    async (groupId: string, name: string) => {
      const updated = await services.favorites.renameGroup(groupId, name);
      refresh();
      return updated;
    },
    [services, refresh],
  );

  const deleteGroup = useCallback(
    async (groupId: string) => {
      await services.favorites.deleteGroup(groupId);
      refresh();
    },
    [services, refresh],
  );

  const setItemGroups = useCallback(
    async (kind: FavoriteKind, id: string, groupIds: readonly string[]) => {
      const updated = await services.favorites.setItemGroups(kind, id, groupIds);
      refresh();
      return updated;
    },
    [services, refresh],
  );

  const toggleItemGroup = useCallback(
    async (kind: FavoriteKind, id: string, groupId: string) => {
      const next = await services.favorites.toggleItemGroup(kind, id, groupId);
      refresh();
      return next;
    },
    [services, refresh],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: version 只用来在收藏/分组变更后触发重算
  const entries = useMemo(() => services.favorites.list(snapshot), [services, snapshot, version]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version 只用来在分组变更后触发重算
  const groups = useMemo(() => services.favorites.groups(), [services, version]);

  const promptAssignedIds = promptTarget
    ? services.favorites.groupsOf(promptTarget.kind, promptTarget.id)
    : [];
  const promptAssignedSet = new Set(promptAssignedIds);

  const handlePromptToggleGroup = async (groupId: string): Promise<void> => {
    if (!promptTarget) return;
    setPromptError(null);
    try {
      await toggleItemGroup(promptTarget.kind, promptTarget.id, groupId);
    } catch (cause) {
      setPromptError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const handlePromptCreateGroup = async (): Promise<void> => {
    if (!promptTarget) return;
    const trimmed = promptNewName.trim();
    if (!trimmed) {
      setPromptError('请输入分组名称');
      return;
    }
    setPromptBusy(true);
    setPromptError(null);
    try {
      const created = await createGroup(trimmed);
      await toggleItemGroup(promptTarget.kind, promptTarget.id, created.id);
      setPromptNewName('');
    } catch (cause) {
      setPromptError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPromptBusy(false);
    }
  };

  const isFavorite = useCallback(
    (kind: FavoriteKind, id: string) =>
      (kind === 'article' ? entries.articles : entries.series).some((entry) => entry.id === id),
    [entries],
  );

  const groupsOf = useCallback(
    (kind: FavoriteKind, id: string) => services.favorites.groupsOf(kind, id),
    [services],
  );

  const value = useMemo<FavoritesContextValue>(
    () => ({
      entries,
      groups,
      isFavorite,
      groupsOf,
      toggle,
      remove,
      createGroup,
      renameGroup,
      deleteGroup,
      setItemGroups,
      toggleItemGroup,
      refresh,
    }),
    [
      entries,
      groups,
      isFavorite,
      groupsOf,
      toggle,
      remove,
      createGroup,
      renameGroup,
      deleteGroup,
      setItemGroups,
      toggleItemGroup,
      refresh,
    ],
  );

  const promptDialog = promptTarget ? (
    <div className="tpr-dialog-backdrop z-[90]" role="presentation">
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭分组选择弹窗"
        className="fixed inset-0 cursor-default border-0 bg-transparent p-0"
        onClick={() => setPromptTarget(null)}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="favGroupPromptTitle"
        className="tpr-paper-dialog relative z-10 w-full max-w-[400px]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--tpr-border-soft)] px-5 py-4">
          <div className="min-w-0">
            <h2
              id="favGroupPromptTitle"
              className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]"
            >
              已加入收藏夹
            </h2>
            <p className="tpr-truncate mt-1 mb-0 text-[12.5px] text-[var(--tpr-muted)]">
              《{promptTarget.title}》· 可勾选归属书单分组
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={() => setPromptTarget(null)}
            className="tpr-btn-icon-only h-8 w-8 shrink-0"
          >
            ×
          </button>
        </div>

        <div className="flex flex-col gap-3 px-5 py-4">
          {groups.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] px-3.5 py-4 text-[12.5px] leading-relaxed text-[var(--tpr-muted)]">
              当前还没有自定义分组。可以直接在下方新建一个书单，或点击「暂不分组」保留在未分组中。
            </div>
          ) : (
            <ul className="m-0 flex max-h-[210px] list-none flex-col gap-1 overflow-y-auto p-0">
              {groups.map((group) => {
                const checked = promptAssignedSet.has(group.id);
                const count = group.articles.length + group.series.length;
                return (
                  <li key={group.id}>
                    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-2 text-[13px] text-[var(--tpr-fg)] transition-colors hover:border-[var(--tpr-border-soft)] hover:bg-[var(--tpr-surface-hover)]">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <input
                          type="checkbox"
                          className="tpr-checkbox shrink-0"
                          checked={checked}
                          onChange={() => void handlePromptToggleGroup(group.id)}
                        />
                        <span className="tpr-truncate font-medium">{group.name}</span>
                      </span>
                      <span className="tpr-font-mono-num shrink-0 text-[11.5px] text-[var(--tpr-muted)]">
                        {count} 项
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="border-t border-[var(--tpr-border-soft)] pt-3">
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={FAVORITE_GROUP_NAME_MAX}
                value={promptNewName}
                disabled={promptBusy}
                onChange={(event) => {
                  setPromptNewName(event.target.value);
                  setPromptError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handlePromptCreateGroup();
                  }
                }}
                placeholder="新建分组并加入（如：秘封夜读）"
                aria-label="新建收藏分组名称"
                className="h-[34px] min-w-0 flex-1 rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] px-2.5 text-[12.5px] text-[var(--tpr-fg)] placeholder:text-[var(--tpr-muted)] focus:border-[var(--tpr-accent)] focus:outline-none"
              />
              <button
                type="button"
                disabled={promptBusy || promptNewName.trim().length === 0}
                onClick={() => void handlePromptCreateGroup()}
                className="tpr-btn-secondary-accent min-h-[34px] shrink-0 px-3 text-[12.5px]"
              >
                新建并加入
              </button>
            </div>
            {promptError !== null ? (
              <p className="mt-1.5 mb-0 text-[12px] text-[var(--tpr-danger)]">{promptError}</p>
            ) : null}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--tpr-border-soft)] px-5 py-3.5">
          <button
            type="button"
            onClick={() => setPromptTarget(null)}
            className={
              promptAssignedIds.length > 0
                ? 'tpr-btn-primary min-h-[34px] px-4 text-[13px]'
                : 'tpr-btn-ghost min-h-[34px] px-4 text-[13px]'
            }
          >
            {promptAssignedIds.length > 0
              ? `完成（已选 ${promptAssignedIds.length} 个分组）`
              : '暂不分组'}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  const errorToast = actionError ? (
    <div
      role="alert"
      className="fixed right-6 bottom-6 z-[95] flex max-w-[440px] items-center gap-3 rounded-lg border border-[var(--tpr-danger-border)] bg-[var(--tpr-danger-soft)] px-4 py-3 text-[13px] text-[var(--tpr-danger-fg)] shadow-[var(--tpr-elev-pop)]"
    >
      <span className="min-w-0 flex-1 break-words">{actionError}</span>
      <button
        type="button"
        aria-label="关闭错误提示"
        onClick={() => setActionError(null)}
        className="shrink-0 border-0 bg-transparent p-0 text-[15px] leading-none text-current opacity-80 hover:opacity-100"
      >
        ×
      </button>
    </div>
  ) : null;

  return (
    <FavoritesContext.Provider value={value}>
      {children}
      {promptDialog && typeof document !== 'undefined'
        ? createPortal(promptDialog, document.body)
        : null}
      {errorToast && typeof document !== 'undefined'
        ? createPortal(errorToast, document.body)
        : null}
    </FavoritesContext.Provider>
  );
}

export function useFavorites(): FavoritesContextValue {
  const value = useContext(FavoritesContext);
  if (!value) throw new Error('useFavorites 必须在 <FavoritesProvider> 内使用');
  return value;
}
