import type { Series } from '@tpr/schema';
import { normalizeName } from '@tpr/schema';
import { useState } from 'react';
import { useServices } from '../context.js';
import { useLibraryContext } from '../library/LibraryProvider.js';

export interface SeriesPickerProps {
  series: readonly Series[];
  value: string;
  onChange(seriesId: string): void;
}

/**
 * 系列选择器 + 内联新建（article 编辑页用）。
 * 标题按 `normalizeName` 判重：命中已有系列时直接选中，不产生重复系列。
 */
export function SeriesPicker({ series, value, onChange }: SeriesPickerProps) {
  const services = useServices();
  const { refresh } = useLibraryContext();
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = async (): Promise<void> => {
    const name = title.trim();
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const key = normalizeName(name);
      const existed = series.find((item) => normalizeName(item.title) === key);
      if (existed) {
        onChange(existed.id);
        setNotice(`已复用已有系列「${existed.title}」`);
      } else {
        const id = await services.editor.saveSeries({
          title: name,
          summary: '',
          status: 'ongoing',
          articleIds: [],
          authorIds: [],
          translatorIds: [],
          characterTagIds: [],
          plotTagIds: [],
        });
        await refresh();
        onChange(id);
        setNotice(`已新建系列「${name}」，保存文章后会加在目录末尾`);
      }
      setTitle('');
      setCreating(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <select
          className="tpr-paper-select h-[36px] min-w-0 flex-1"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-label="系列"
        >
          <option value="">独立短篇（不属于任何系列）</option>
          {series.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}（{item.status === 'completed' ? '已完结' : '连载中'}）
            </option>
          ))}
        </select>
        <button
          type="button"
          className="tpr-btn-ghost min-h-[36px] shrink-0 px-2.5 text-[12px]"
          onClick={() => {
            setCreating((open) => !open);
            setNotice(null);
            setError(null);
          }}
        >
          {creating ? '收起' : '+ 新建系列'}
        </button>
      </div>

      {creating ? (
        <div className="flex items-center gap-2">
          <input
            className="tpr-paper-input h-[34px] min-w-0 flex-1 text-[13px]"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              void create();
            }}
            placeholder="系列标题，例如「东方红魔乡」"
            aria-label="新建系列标题"
            maxLength={120}
          />
          <button
            type="button"
            className="tpr-btn-primary min-h-[34px] shrink-0 px-3 text-[12px]"
            onClick={() => void create()}
            disabled={busy || !title.trim()}
          >
            {busy ? '新建中…' : '新建并选中'}
          </button>
        </div>
      ) : null}

      {notice ? <span className="text-[11.5px] text-[var(--tpr-success)]">{notice}</span> : null}
      {error ? <span className="text-[11.5px] text-[var(--tpr-danger-fg)]">{error}</span> : null}
    </div>
  );
}
