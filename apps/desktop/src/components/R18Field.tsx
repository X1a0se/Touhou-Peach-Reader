import { isR18Tag, type Tag } from '@tpr/schema';
import { R18Badge } from '@tpr/ui';
import { useState } from 'react';

export interface R18FieldProps {
  /** 当前选中的情节标签 id */
  plotTagIds: string[];
  /** 库内所有情节标签；用于识别主名或别名是 R18 的标签 */
  plotTags: Tag[];
  onChange(ids: string[]): void;
  /** 库内还没有 R18 标签时新建一个；返回新标签 id */
  onCreate(name: string): Promise<{ id: string; created: boolean }>;
  disabled?: boolean;
  /** 紧凑内联模式（嵌入剧情标签标题行右侧，对照 editor.html） */
  inline?: boolean;
}

/**
 * 情节标签里的 R18 快捷选项：勾选即把 R18 加进情节标签，取消则移除所有 R18 情节标签。
 * 始终与下方 TagPicker 双向同步，不单独维护状态。
 */
export function R18Field({
  plotTagIds,
  plotTags,
  onChange,
  onCreate,
  disabled = false,
  inline = false,
}: R18FieldProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const r18Ids = plotTags.filter((tag) => isR18Tag(tag)).map((tag) => tag.id);
  const checked = r18Ids.some((id) => plotTagIds.includes(id));

  const toggle = async (next: boolean) => {
    if (busy || disabled) return;
    setError(null);
    if (!next) {
      onChange(plotTagIds.filter((id) => !r18Ids.includes(id)));
      return;
    }
    const existing = r18Ids.find((id) => plotTagIds.includes(id)) ?? r18Ids[0];
    if (existing) {
      if (!plotTagIds.includes(existing)) onChange([...plotTagIds, existing]);
      return;
    }
    setBusy(true);
    try {
      const result = await onCreate('R18');
      onChange(plotTagIds.includes(result.id) ? plotTagIds : [...plotTagIds, result.id]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  if (inline) {
    return (
      <span className="inline-flex flex-col items-end gap-0.5">
        <label
          className={`inline-flex cursor-pointer select-none items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11.5px] font-semibold transition-colors ${
            checked
              ? 'border-[var(--tpr-r18-border)] bg-[var(--tpr-r18-bg)] text-[var(--tpr-r18-fg)]'
              : 'border-[var(--tpr-border)] bg-[var(--tpr-surface)] text-[var(--tpr-fg-2)]'
          }`}
        >
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-[var(--tpr-danger)]"
            checked={checked}
            disabled={disabled || busy}
            onChange={(event) => void toggle(event.target.checked)}
          />
          <span>R18 成人分级</span>
          <span className="text-[10px] font-normal opacity-80">
            {busy ? '准备中…' : '联动 plot/R18'}
          </span>
        </label>
        {error ? (
          <span className="text-[11px] text-[var(--tpr-danger-fg)]">无法添加 R18：{error}</span>
        ) : null}
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--tpr-r18-border)] bg-[var(--tpr-r18-bg)] px-3.5 py-2.5">
      <label className="flex cursor-pointer items-center gap-2 text-[13.5px]">
        <input
          type="checkbox"
          className="tpr-checkbox"
          checked={checked}
          disabled={disabled || busy}
          onChange={(event) => void toggle(event.target.checked)}
        />
        <span className="font-semibold text-[var(--tpr-r18-fg)]">R18 内容</span>
        <R18Badge />
        {busy ? <span className="text-xs text-[var(--tpr-muted)]">正在准备标签…</span> : null}
      </label>
      <p className="m-0 pl-6 text-xs text-[var(--tpr-fg-2)]">
        勾选会自动在情节标签中选中 R18；取消会移除情节标签里的所有 R18。
      </p>
      {error ? (
        <p className="m-0 pl-6 text-xs text-[var(--tpr-danger-fg)]">无法添加 R18 标签：{error}</p>
      ) : null}
    </div>
  );
}
