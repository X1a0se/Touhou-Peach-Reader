import { Button, cn } from '@tpr/ui';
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

/** 编辑器里的草稿箱列表：点整行打开，右侧 ✕ 删除 */
export function DraftList({ drafts, selectedId, onOpen, onDelete }: DraftListProps) {
  if (drafts.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] p-3">
      <p className="m-0 text-[12px] font-semibold text-[var(--tpr-muted)]">
        草稿（{drafts.length}）
      </p>
      <ul className="m-0 flex flex-col gap-1 pl-0">
        {drafts.map((draft) => (
          <li key={draft.id} className="flex list-none items-center gap-1">
            <button
              type="button"
              aria-label={`打开草稿《${draft.label}》`}
              onClick={() => onOpen(draft)}
              className={cn('tpr-entity-row flex-1 py-1.5', draft.id === selectedId && 'is-active')}
            >
              <span className="truncate">{draft.label || '未命名'}</span>
              {isEditDraft(draft) ? (
                <span className="tpr-field-pill shrink-0" title="已有内容的未保存改动">
                  编辑
                </span>
              ) : null}
              <span className="tpr-font-mono-num ml-auto shrink-0 text-[11px] text-[var(--tpr-muted)]">
                {formatTime(draft.updatedAt)}
              </span>
            </button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`删除草稿《${draft.label}》`}
              onClick={() => onDelete(draft.id)}
              className="tpr-btn-icon-only h-7 w-7 shrink-0 px-0"
            >
              ✕
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
