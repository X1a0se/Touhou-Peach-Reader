import type { DBSnapshot, Editor } from '@tpr/core';
import { countAuthorImpact, sortByUpdatedAtDesc } from '@tpr/core';
import type { Author, Tag, TagCategory } from '@tpr/schema';
import { isR18Tag, normalizeName } from '@tpr/schema';
import { R18Badge } from '@tpr/ui';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useServices } from '../../context.js';
import { editDraftId, findDraftForTarget } from '../../editor/drafts.js';
import { filterByQuery, joinSearchParts, matchesQuery } from '../../editor/filter.js';
import { useRecent } from '../../editor/RecentProvider.js';
import { TAG_CATEGORY_LABEL } from '../../editor/search.js';
import { useDraftAutosave, useDraftBox, useDraftStore } from '../../editor/useDraft.js';
import { editorEnter } from '../../motion/editorMotion.js';
import { useEditorEnter } from '../../motion/useEditorEnter.js';
import { useReducedMotion } from '../../motion/useReducedMotion.js';
import { useSettingsContext } from '../../settings/SettingsProvider.js';
import { DraftList } from '../DraftList.js';
import { ListSearchInput } from '../ListSearchInput.js';
import {
  CollapsedListExpandBar,
  EntityEmptyState,
  Field,
  ListPaneCollapseButton,
  type Run,
  useFocusJump,
} from './shared.js';

export interface AuthorDraftPayload {
  canonicalName: string;
  aliases: string;
  notes: string;
  sourceUrl: string;
}

function parseAliases(raw: string): string[] {
  return raw
    .split(/[，,、\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 别名胶囊 + 输入框添加/回车添加（底层仍与逗号分隔字符串双向同步，兼容原有草稿格式） */
function AliasChipsEditor({
  value,
  onChange,
  variant = 'creator',
  placeholder,
}: {
  value: string;
  onChange(next: string): void;
  variant?: 'creator' | 'plot';
  placeholder: string;
}) {
  const [pending, setPending] = useState('');
  const list = parseAliases(value);

  const add = () => {
    const trimmed = pending.trim();
    if (!trimmed) return;
    if (!list.includes(trimmed)) {
      onChange([...list, trimmed].join('，'));
    }
    setPending('');
  };

  const remove = (idx: number) => {
    const next = list.filter((_, i) => i !== idx);
    onChange(next.join('，'));
  };

  return (
    <div className="flex flex-col gap-2">
      {list.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {list.map((alias, idx) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: 别名列表顺序稳定
              key={`${alias}-${idx}`}
              className={`tpr-editor-tag-chip ${variant === 'creator' ? 'is-creator' : 'is-plot'}`}
            >
              <span>{alias}</span>
              <button
                type="button"
                onClick={() => remove(idx)}
                aria-label={`移除别名 ${alias}`}
                className="ml-0.5 cursor-pointer border-0 bg-transparent p-0 text-current opacity-70 hover:opacity-100"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={pending}
          onChange={(event) => setPending(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
          placeholder={placeholder}
          className="tpr-paper-input h-[36px] flex-1"
        />
        <button
          type="button"
          onClick={add}
          disabled={!pending.trim()}
          className="tpr-btn-ghost min-h-[36px] shrink-0 px-3 text-[12.5px]"
        >
          添加别名
        </button>
      </div>
    </div>
  );
}

export function AuthorsPanel({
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
  const [listQuery, setListQuery] = useState('');
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null);
  const [mergingAuthor, setMergingAuthor] = useState(false);
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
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

  const baseAuthors = visibleIds
    ? snapshot.authors.filter((author) => visibleIds.has(author.id))
    : snapshot.authors;
  const visibleAuthors = sortByUpdatedAtDesc(
    filterByQuery(baseAuthors, listQuery, (author) =>
      joinSearchParts([author.canonicalName, ...author.aliases]),
    ),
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

  const matchedExisting =
    editing && !editing.id && editing.canonicalName.trim()
      ? snapshot.authors.find((item) => {
          const key = normalizeName(editing.canonicalName);
          return (
            normalizeName(item.canonicalName) === key ||
            item.aliases.some((alias) => normalizeName(alias) === key)
          );
        })
      : undefined;

  const collapsedBar =
    listCollapsed && onToggleListCollapsed ? (
      <CollapsedListExpandBar
        label="作者"
        count={snapshot.authors.length}
        currentTitle={editing?.canonicalName || (editing ? '新建作者' : undefined)}
        onExpand={onToggleListCollapsed}
      />
    ) : null;

  return (
    <div className={`tpr-editor-master-detail ${listCollapsed ? 'is-list-collapsed' : ''}`}>
      <aside className="tpr-editor-list-pane" aria-label="作者列表栏">
        <div className="tpr-article-list-top-actions">
          <button
            type="button"
            className="tpr-btn-primary min-h-[32px] min-w-0 flex-1 px-2.5 text-[12px]"
            onClick={startNew}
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
            <span className="tpr-truncate">新建作者</span>
          </button>
          <button
            type="button"
            disabled={snapshot.authors.length < 2}
            title="合并重复作者并自动迁移引用与别名"
            onClick={() => {
              const source = editing?.id ?? visibleAuthors[0]?.id ?? snapshot.authors[0]?.id;
              if (source) setMergeSourceId(source);
            }}
            className="tpr-btn-secondary-accent min-h-[32px] shrink-0 px-2 text-[12px]"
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
              <circle cx="18" cy="18" r="3" />
              <circle cx="6" cy="6" r="3" />
              <path d="M6 21V9a9 9 0 0 0 9 9" />
            </svg>
            <span>合并</span>
          </button>
          {onToggleListCollapsed ? (
            <ListPaneCollapseButton onClick={onToggleListCollapsed} />
          ) : null}
        </div>

        {draftNotice ? (
          <div className="border-b border-[var(--tpr-border-soft)] px-3 py-2">
            <p className="tpr-status-banner tpr-status-banner--danger m-0 px-2.5 py-1.5 text-xs">
              {draftNotice}
            </p>
          </div>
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

        <div className="border-b border-[var(--tpr-border-soft)] p-3">
          <ListSearchInput
            value={listQuery}
            onChange={setListQuery}
            ariaLabel="过滤作者列表"
            placeholder="搜索作者规范名或别名…"
            className="h-[32px] text-[12.5px]"
          />
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
          {visibleAuthors.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--tpr-muted)]">
              没有匹配的作者。
            </div>
          ) : (
            visibleAuthors.map((author) => {
              const active = editing?.id === author.id;
              return (
                <button
                  key={author.id}
                  type="button"
                  onClick={() => openExisting(author.id)}
                  className={`tpr-editor-entity-row ${active ? 'is-active' : ''}`}
                >
                  <span className="tpr-truncate w-full text-[13px] font-semibold text-[var(--tpr-fg)]">
                    {author.canonicalName}
                  </span>
                  <span className="tpr-truncate w-full text-[11px] text-[var(--tpr-muted)]">
                    {author.aliases.length > 0 ? `别名：${author.aliases.join('、')}` : '无别名'}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {editing ? (
        <form
          className="tpr-editor-form-pane"
          onSubmit={(event) => {
            event.preventDefault();
            void (async () => {
              const ok = await run(
                async () => {
                  await editor.saveAuthor({
                    ...(editing.id ? { id: editing.id } : {}),
                    canonicalName: editing.canonicalName,
                    aliases: parseAliases(editing.aliases),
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
                    {editing.id ? '编辑作者 / 译者' : '新建作者 / 译者'}
                  </h2>
                  <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                    作者与译者共用同一实体库；新建时若命中已有名称或别名将自动复用
                  </p>
                </div>

                <Field label="规范名称 (canonicalName)" required containerRef={titleEnterRef}>
                  <input
                    className="tpr-paper-input h-[36px] font-semibold"
                    value={editing.canonicalName}
                    onChange={(event) =>
                      setEditing({ ...editing, canonicalName: event.target.value })
                    }
                    placeholder="输入作者或译者的规范笔名…"
                    required
                  />
                </Field>

                {matchedExisting ? (
                  <div className="tpr-status-banner tpr-status-banner--warn py-2 text-[12.5px]">
                    <span>
                      已命中现有作者「<strong>{matchedExisting.canonicalName}</strong>
                      」，保存时将自动复用该记录而不会重复创建。
                    </span>
                  </div>
                ) : null}

                <div className="flex flex-col gap-1.5">
                  <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
                    别名列表 (aliases)
                  </span>
                  <AliasChipsEditor
                    value={editing.aliases}
                    onChange={(next) => setEditing({ ...editing, aliases: next })}
                    variant="creator"
                    placeholder="输入新别名后按 Enter 或点击添加…"
                  />
                </div>

                <Field label="主页 / 原出处链接 (sourceUrl)">
                  <input
                    className="tpr-paper-input tpr-font-mono-num h-[36px] text-[12.5px]"
                    value={editing.sourceUrl}
                    onChange={(event) => setEditing({ ...editing, sourceUrl: event.target.value })}
                    placeholder="https://…"
                  />
                </Field>

                <Field label="备注 (notes)">
                  <textarea
                    className="tpr-paper-textarea"
                    rows={3}
                    value={editing.notes}
                    onChange={(event) => setEditing({ ...editing, notes: event.target.value })}
                    placeholder="记录作者风格、授权说明或译者分组备注…"
                  />
                </Field>
              </div>
            </div>
          </div>

          <div className="tpr-editor-action-footer">
            <div className="flex flex-wrap items-center gap-2">
              {editing.id ? (
                <>
                  <button
                    type="button"
                    className="tpr-btn-danger-ghost min-h-[34px] px-3 text-[12.5px]"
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
                    删除作者
                  </button>
                  <button
                    type="button"
                    className="tpr-btn-secondary-accent min-h-[34px] px-3 text-[12.5px]"
                    disabled={snapshot.authors.length < 2}
                    onClick={() => {
                      if (editing.id) setMergeSourceId(editing.id);
                    }}
                  >
                    合并到其他作者…
                  </button>
                </>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
                onClick={closeForm}
              >
                取消
              </button>
              <button type="submit" className="tpr-btn-primary min-h-[34px] px-4 text-[13px]">
                保存作者
              </button>
            </div>
          </div>
        </form>
      ) : (
        <EntityEmptyState
          collapsedBar={collapsedBar}
          text="从左侧选择一位作者进行编辑，或点击「新建作者」。"
        />
      )}

      {mergeSourceId ? (
        <MergeAuthorDialog
          snapshot={snapshot}
          sourceId={mergeSourceId}
          busy={mergingAuthor}
          onCancel={() => setMergeSourceId(null)}
          onConfirm={(targetId) => {
            const source = snapshot.maps.authors.get(mergeSourceId);
            const target = snapshot.maps.authors.get(targetId);
            if (!source || !target || mergingAuthor) return;
            setMergingAuthor(true);
            void run(
              async () => {
                await editor.mergeAuthors(source.id, target.id);
                recent.forget([source.id]);
              },
              `已将「${source.canonicalName}」合并到「${target.canonicalName}」`,
              { kind: 'notice', id: target.id },
            )
              .then((ok) => {
                if (!ok) return;
                box.discard(editDraftId('author', source.id));
                setMergeSourceId(null);
                closeForm();
              })
              .finally(() => setMergingAuthor(false));
          }}
        />
      ) : null}
    </div>
  );
}

function MergeAuthorDialog({
  snapshot,
  sourceId,
  busy,
  onCancel,
  onConfirm,
}: {
  snapshot: DBSnapshot;
  sourceId: string;
  busy: boolean;
  onCancel(): void;
  onConfirm(targetId: string): void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [targetId, setTargetId] = useState('');

  const source = snapshot.maps.authors.get(sourceId) ?? null;
  const impact = useMemo(() => countAuthorImpact(snapshot, sourceId), [snapshot, sourceId]);

  const candidates = useMemo(
    () =>
      sortByUpdatedAtDesc(
        snapshot.authors.filter(
          (author) =>
            author.id !== sourceId &&
            (author.id === targetId ||
              matchesQuery(joinSearchParts([author.canonicalName, ...author.aliases]), query)),
        ),
      ),
    [snapshot.authors, sourceId, targetId, query],
  );

  const target: Author | null = targetId ? (snapshot.maps.authors.get(targetId) ?? null) : null;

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

  if (!source) return null;

  return (
    <div className="tpr-dialog-mask tpr-dialog-backdrop">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="tpr-dialog-panel tpr-paper-dialog max-w-[540px] outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)] px-5 py-4">
          <div className="flex min-w-0 flex-col gap-1">
            <p className="tpr-font-mono-num m-0 text-[11px] font-semibold tracking-[0.1em] text-[var(--tpr-meta)] uppercase">
              MERGE DUPLICATE AUTHOR
            </p>
            <h2
              id={titleId}
              className="tpr-font-display m-0 text-[17px] font-bold text-[var(--tpr-fg)]"
            >
              将「{source.canonicalName}」合并到其他作者
            </h2>
            <p className="m-0 text-[12.5px] text-[var(--tpr-muted)]">
              源作者的主名与全部别名将并入目标作者的别名列表，全库引用自动改指目标作者后删除源作者。
            </p>
          </div>
          <button
            type="button"
            className="tpr-btn-icon-only shrink-0"
            aria-label="关闭合并作者弹窗"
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

        <div className="flex flex-col gap-4 bg-[var(--tpr-bg)] p-5">
          {/* Impact Summary */}
          <div className="rounded-lg border border-[var(--tpr-warn-border)] bg-[var(--tpr-warn-soft)] p-3.5 text-[12.5px] text-[var(--tpr-fg)]">
            <div className="font-semibold text-[var(--tpr-warn-fg)]">受影响范围确认</div>
            <ul className="m-0 mt-1.5 flex flex-col gap-1 pl-4 text-[12.5px] text-[var(--tpr-fg-2)]">
              <li>
                受影响文章：
                <strong className="tpr-font-mono-num text-[var(--tpr-fg)]">
                  {impact.articleCount}
                </strong>{' '}
                篇 （作者引用 {impact.articleAuthorRefs} 处 · 译者引用{' '}
                {impact.articleTranslatorRefs} 处）
              </li>
              <li>
                受影响系列：
                <strong className="tpr-font-mono-num text-[var(--tpr-fg)]">
                  {impact.seriesCount}
                </strong>{' '}
                个 （作者引用 {impact.seriesAuthorRefs} 处 · 译者引用 {impact.seriesTranslatorRefs}{' '}
                处）
              </li>
              <li>
                合并后「{source.canonicalName}」
                {source.aliases.length > 0 ? `及其 ${source.aliases.length} 个别名` : ''}
                将转为目标作者的别名，源作者实体将被永久删除。
              </li>
            </ul>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
              选择目标保留作者
            </span>
            <ListSearchInput
              value={query}
              onChange={setQuery}
              ariaLabel="搜索目标作者"
              placeholder="搜索目标作者规范名或别名…"
              className="h-[34px] text-[12.5px]"
            />
            <div className="max-h-[210px] divide-y divide-[var(--tpr-border-soft)] overflow-y-auto rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-surface)]">
              {candidates.length === 0 ? (
                <p className="m-0 px-3 py-4 text-center text-[12px] text-[var(--tpr-muted)]">
                  没有匹配的目标作者。
                </p>
              ) : (
                candidates.map((author) => {
                  const selected = targetId === author.id;
                  return (
                    <label
                      key={author.id}
                      className={`flex cursor-pointer items-center gap-2.5 px-3 py-2 text-[12.5px] transition-colors ${
                        selected
                          ? 'bg-[var(--tpr-accent-soft)]'
                          : 'hover:bg-[var(--tpr-surface-warm)]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="merge-author-target"
                        className="h-3.5 w-3.5 shrink-0 accent-[var(--tpr-accent)]"
                        checked={selected}
                        onChange={() => setTargetId(author.id)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="tpr-truncate block font-semibold text-[var(--tpr-fg)]">
                          {author.canonicalName}
                        </span>
                        <span className="tpr-truncate block text-[11px] text-[var(--tpr-muted)]">
                          {author.aliases.length > 0
                            ? `别名：${author.aliases.join('、')}`
                            : '无别名'}
                        </span>
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--tpr-border)] bg-[var(--tpr-surface)] px-5 py-3.5">
          <span className="tpr-truncate text-[12px] text-[var(--tpr-muted)]">
            {target ? `目标：「${target.canonicalName}」` : '请选择一位目标作者'}
          </span>
          <div className="flex shrink-0 items-center gap-2">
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
              className="tpr-btn-primary min-h-[34px] px-4 text-[12.5px]"
              disabled={!target || busy}
              onClick={() => {
                if (target) onConfirm(target.id);
              }}
            >
              {busy ? '合并中…' : '确认合并'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface TagDraftPayload {
  category: TagCategory;
  name: string;
  aliases: string;
}

const TAG_CATEGORIES: readonly TagCategory[] = ['character', 'plot', 'series', 'general'];

function tagChipClass(category: TagCategory, tag?: Pick<Tag, 'name' | 'aliases'>): string {
  if (category === 'plot' && tag && isR18Tag(tag)) return 'is-r18-plot';
  return `is-${category}`;
}

export function TagsPanel({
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
  const [listQuery, setListQuery] = useState('');
  const [openToken, setOpenToken] = useState(0);
  const [merging, setMerging] = useState(false);
  const reduced = useReducedMotion(useSettingsContext().settings.reduceMotion);
  const titleEnterRef = useEditorEnter<HTMLLabelElement>(
    editing ? editorEnter('tag', editing.id ?? 'new', openToken) : null,
    reduced,
  );
  const [draftNotice, setDraftNotice] = useState<string | null>(null);

  const baseList = visibleIds
    ? snapshot.tags.filter((tag) => visibleIds.has(tag.id))
    : snapshot.tags.filter((tag) => filter === 'all' || tag.category === filter);
  const list = sortByUpdatedAtDesc(
    filterByQuery(baseList, listQuery, (tag) =>
      joinSearchParts([tag.name, ...(tag.aliases ?? []), TAG_CATEGORY_LABEL[tag.category]]),
    ),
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

  const collapsedBar =
    listCollapsed && onToggleListCollapsed ? (
      <CollapsedListExpandBar
        label="标签"
        count={snapshot.tags.length}
        currentTitle={
          merging ? '同分类标签合并' : editing?.name || (editing ? '新建标签' : undefined)
        }
        onExpand={onToggleListCollapsed}
      />
    ) : null;

  return (
    <div className={`tpr-editor-master-detail ${listCollapsed ? 'is-list-collapsed' : ''}`}>
      <aside className="tpr-editor-list-pane" aria-label="标签列表栏">
        <div className="tpr-article-list-top-actions">
          <button
            type="button"
            className="tpr-btn-primary min-h-[32px] min-w-0 flex-1 px-2.5 text-[12px]"
            onClick={startNew}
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
            <span className="tpr-truncate">新建标签</span>
          </button>
          <button
            type="button"
            className={`tpr-btn-secondary-accent min-h-[32px] shrink-0 px-2 text-[12px] ${
              merging ? 'bg-[var(--tpr-accent-soft)]' : ''
            }`}
            onClick={() => {
              setMerging(true);
              setEditing(null);
              setDraftNotice(null);
              box.close();
            }}
          >
            合并标签
          </button>
          {onToggleListCollapsed ? (
            <ListPaneCollapseButton onClick={onToggleListCollapsed} />
          ) : null}
        </div>

        {draftNotice ? (
          <div className="border-b border-[var(--tpr-border-soft)] px-3 py-2">
            <p className="tpr-status-banner tpr-status-banner--danger m-0 px-2.5 py-1.5 text-xs">
              {draftNotice}
            </p>
          </div>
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

        <div className="flex flex-col gap-2 border-b border-[var(--tpr-border-soft)] p-3">
          <select
            aria-label="按标签分类筛选"
            className="tpr-paper-select h-[32px] text-[12.5px]"
            value={visibleIds ? 'all' : filter}
            onChange={(event) => setFilter(event.target.value as 'all' | TagCategory)}
          >
            <option value="all">全部类别</option>
            <option value="character">角色 (character)</option>
            <option value="plot">情节 (plot)</option>
            <option value="series">系列 (series)</option>
            <option value="general">通用 (general)</option>
          </select>
          <ListSearchInput
            value={listQuery}
            onChange={setListQuery}
            ariaLabel="过滤标签列表"
            placeholder="搜索标签名或别名…"
            className="h-[32px] text-[12.5px]"
          />
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
          {list.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--tpr-muted)]">
              没有匹配的标签。
            </div>
          ) : (
            list.map((tag) => {
              const active = editing?.id === tag.id;
              return (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => openExisting(tag.id)}
                  className={`tpr-editor-entity-row ${active ? 'is-active' : ''}`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span
                      className={`tpr-editor-tag-chip h-[22px] text-[11.5px] ${tagChipClass(tag.category, tag)}`}
                    >
                      {tag.category === 'plot' ? '#' : ''}
                      {tag.name}
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-[10.5px] text-[var(--tpr-muted)]">
                      {tag.category === 'plot' && isR18Tag(tag) ? <R18Badge /> : null}
                      <span>{TAG_CATEGORY_LABEL[tag.category]}</span>
                    </span>
                  </div>
                  {tag.aliases && tag.aliases.length > 0 ? (
                    <span className="tpr-truncate w-full text-[11px] text-[var(--tpr-muted)]">
                      别名：{tag.aliases.join('、')}
                    </span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </aside>

      {merging ? (
        <MergeTagsForm
          snapshot={snapshot}
          run={run}
          editor={editor}
          collapsedBar={collapsedBar}
          onDone={() => setMerging(false)}
        />
      ) : editing ? (
        <form
          className="tpr-editor-form-pane"
          onSubmit={(event) => {
            event.preventDefault();
            void (async () => {
              const ok = await run(
                async () => {
                  await editor.saveTag({
                    ...(editing.id ? { id: editing.id } : {}),
                    category: editing.category,
                    name: editing.name,
                    aliases: parseAliases(editing.aliases),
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
          <div className="tpr-editor-form-scroll">
            <div className="tpr-editor-form-inner">
              {collapsedBar}
              {draftError ? (
                <div className="tpr-status-banner tpr-status-banner--warn py-2.5 text-[12.5px]">
                  <span>草稿未保存：{draftError}</span>
                </div>
              ) : null}

              <div className="tpr-paper-card flex flex-col gap-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tpr-border-soft)] pb-2.5">
                  <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                    {editing.id ? '编辑标签' : '新建标签'}
                  </h2>
                  <span
                    className={`tpr-editor-tag-chip ${tagChipClass(editing.category, {
                      name: editing.name,
                      aliases: parseAliases(editing.aliases),
                    })}`}
                  >
                    {editing.category === 'plot' ? '#' : ''}
                    {editing.name.trim() || '标签预览'}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                  <Field label="标签分类">
                    <select
                      className="tpr-paper-select h-[36px]"
                      value={editing.category}
                      onChange={(event) =>
                        setEditing({ ...editing, category: event.target.value as TagCategory })
                      }
                    >
                      <option value="character">角色 (character)</option>
                      <option value="plot">情节 (plot)</option>
                      <option value="series">系列 (series)</option>
                      <option value="general">通用 (general)</option>
                    </select>
                  </Field>
                  <Field label="标签名称 (name)" required containerRef={titleEnterRef}>
                    <input
                      className="tpr-paper-input h-[36px] font-semibold"
                      value={editing.name}
                      onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                      placeholder="输入规范标签名…"
                      required
                    />
                  </Field>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
                    别名列表 (aliases)
                  </span>
                  <AliasChipsEditor
                    value={editing.aliases}
                    onChange={(next) => setEditing({ ...editing, aliases: next })}
                    variant="plot"
                    placeholder="添加搜索别名（如：红白、姆Q）…"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="tpr-editor-action-footer">
            <div>
              {editing.id ? (
                <button
                  type="button"
                  className="tpr-btn-danger-ghost min-h-[34px] px-3 text-[12.5px]"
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
                  删除标签
                </button>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
                onClick={closeForm}
              >
                取消
              </button>
              <button type="submit" className="tpr-btn-primary min-h-[34px] px-4 text-[13px]">
                保存标签
              </button>
            </div>
          </div>
        </form>
      ) : (
        <EntityEmptyState
          collapsedBar={collapsedBar}
          text="从左侧选择一个标签进行编辑，或点击「新建标签」/「合并标签」。"
        />
      )}
    </div>
  );
}

function MergeTagsForm({
  snapshot,
  run,
  editor,
  collapsedBar,
  onDone,
}: {
  snapshot: DBSnapshot;
  run: Run;
  editor: Editor;
  collapsedBar?: ReactNode;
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
    <div className="tpr-editor-form-pane">
      <div className="tpr-editor-form-scroll">
        <div className="tpr-editor-form-inner">
          {collapsedBar}
          <div className="tpr-paper-card flex flex-col gap-4 p-5">
            <div className="border-b border-[var(--tpr-border-soft)] pb-2.5">
              <h2 className="tpr-font-display m-0 text-[16px] font-bold text-[var(--tpr-fg)]">
                同分类标签合并
              </h2>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
                合并后，源标签名及其已有别名会自动归并进目标标签的别名列表，并同步更新文章与系列引用
              </p>
            </div>

            <Field label="联合过滤（同时筛选目标标签下拉框与源标签多选列表）">
              <ListSearchInput
                value={query}
                onChange={setQuery}
                ariaLabel="搜索要合并的标签"
                placeholder="搜索标签名或别名（同时过滤目标与候选）…"
              />
            </Field>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="目标保留标签">
                <select
                  className="tpr-paper-select h-[36px]"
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
                            {tag.aliases && tag.aliases.length > 0
                              ? `（${tag.aliases.join('、')}）`
                              : ''}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>
              </Field>

              <div className="flex flex-col gap-1.5">
                <span className="text-[12.5px] font-semibold text-[var(--tpr-fg-2)]">
                  待合并源标签（多选）
                </span>
                {target === null ? (
                  <p className="m-0 rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-3 text-[12px] text-[var(--tpr-muted)]">
                    请先选择目标标签。
                  </p>
                ) : candidates.length === 0 ? (
                  <p className="m-0 rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-3 text-[12px] text-[var(--tpr-muted)]">
                    该类别没有其他标签可合并。
                  </p>
                ) : visibleCandidates.length === 0 ? (
                  <p className="m-0 rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-3 text-[12px] text-[var(--tpr-muted)]">
                    没有匹配的标签；已勾选的标签仍会保留。
                  </p>
                ) : (
                  <div className="max-h-[180px] divide-y divide-[var(--tpr-border-soft)] overflow-y-auto rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)]">
                    {visibleCandidates.map((tag) => (
                      <label
                        key={tag.id}
                        className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[12.5px] hover:bg-[var(--tpr-surface-warm)]"
                      >
                        <input
                          type="checkbox"
                          className="tpr-checkbox h-4 w-4 shrink-0"
                          aria-label={`合并「${tag.name}」`}
                          checked={sourceIds.includes(tag.id)}
                          onChange={(event) =>
                            setSourceIds((prev) =>
                              event.target.checked
                                ? [...prev, tag.id]
                                : prev.filter((id) => id !== tag.id),
                            )
                          }
                        />
                        <span className="min-w-0 truncate font-medium text-[var(--tpr-fg)]">
                          {tag.name}
                        </span>
                        {tag.aliases && tag.aliases.length > 0 ? (
                          <span className="truncate text-[11px] text-[var(--tpr-muted)]">
                            {tag.aliases.join('、')}
                          </span>
                        ) : null}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--tpr-border-soft)] pt-3">
              <span className="flex items-center gap-1.5 text-[12px] text-[var(--tpr-warn-fg)]">
                <svg
                  className="h-[14px] w-[14px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                  <line x1="12" y1="9" x2="12" y2="13" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
                <span>合并后源标签将被删除并转为目标别名，此操作不可撤销。</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="tpr-editor-action-footer">
        <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
          已选 {selected.length} 个源标签
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="tpr-btn-ghost min-h-[34px] px-3 text-[12.5px]"
            onClick={onDone}
          >
            取消
          </button>
          <button
            type="button"
            className="tpr-btn-primary min-h-[34px] px-4 text-[13px]"
            disabled={!target || selected.length === 0 || busy}
            onClick={() => void submit()}
          >
            {busy ? '合并中…' : `执行合并 (${selected.length})`}
          </button>
        </div>
      </div>
    </div>
  );
}
