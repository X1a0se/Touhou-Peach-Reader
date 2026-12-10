import { type DraftEnvelope, isEditDraft } from '../editor/drafts.js';

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

export interface DraftListProps {
  drafts: DraftEnvelope[];
  selectedId?: string | null;
  onOpen(draft: DraftEnvelope): void;
  onDelete(id: string): void;
}

/** 编辑器左侧栏的本地草稿箱列表（对照 editor.html）：点整行恢复，右侧 × 删除 */
export function DraftList({ drafts, selectedId, onOpen, onDelete }: DraftListProps) {
  if (drafts.length === 0) return null;

  return (
    <div className="border-b border-[var(--tpr-border-soft)] bg-[var(--tpr-surface-warm)]/60 px-3 pt-2.5 pb-2">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--tpr-fg-2)]">
          <svg
            className="h-[13px] w-[13px] shrink-0 text-[var(--tpr-warn)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
          </svg>
          <span>本地草稿箱</span>
          <span className="tpr-font-mono-num text-[11px] text-[var(--tpr-muted)]">
            ({drafts.length})
          </span>
        </span>
      </div>
      <ul className="m-0 flex max-h-[124px] flex-col gap-1 overflow-y-auto pl-0">
        {drafts.map((draft) => {
          const active = draft.id === selectedId;
          const edit = isEditDraft(draft);
          return (
            <li
              key={draft.id}
              className={`flex list-none items-center gap-1.5 rounded-md border px-2 py-1.5 transition-colors ${
                active
                  ? 'border-[var(--tpr-warn-border)] bg-[var(--tpr-warn-soft)]'
                  : 'border-[var(--tpr-border-soft)] bg-[var(--tpr-surface)]'
              }`}
            >
              <button
                type="button"
                aria-label={`打开草稿《${draft.label}》`}
                onClick={() => onOpen(draft)}
                className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={`shrink-0 rounded px-1.5 py-px text-[10px] font-semibold ${
                      edit
                        ? 'bg-[var(--tpr-accent-soft)] text-[var(--tpr-accent-text)]'
                        : 'bg-[var(--tpr-surface-warm)] text-[var(--tpr-fg-2)]'
                    }`}
                  >
                    {edit ? '编辑' : '新建'}
                  </span>
                  <span className="tpr-truncate text-[12px] font-medium text-[var(--tpr-fg)]">
                    {draft.label || '未命名'}
                  </span>
                </div>
                <div className="tpr-font-mono-num mt-0.5 text-[10.5px] text-[var(--tpr-muted)]">
                  {formatTime(draft.updatedAt)} · 点击恢复
                </div>
              </button>
              <button
                type="button"
                aria-label={`删除草稿《${draft.label}》`}
                title="删除此草稿"
                onClick={() => onDelete(draft.id)}
                className="tpr-btn-icon-only h-6 w-6 shrink-0"
              >
                <svg
                  className="h-[12px] w-[12px]"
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
            </li>
          );
        })}
      </ul>
    </div>
  );
}
