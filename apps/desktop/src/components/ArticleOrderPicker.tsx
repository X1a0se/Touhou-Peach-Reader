import type { ArticleMeta } from '@tpr/schema';
import { useState } from 'react';

export interface ArticleOrderPickerProps {
  articles: readonly ArticleMeta[];
  value: string[];
  onChange(next: string[]): void;
  /** 点击目录标题时跳转；不传则标题保持纯展示 */
  onOpenArticle?: ((id: string) => void) | undefined;
}

/**
 * 系列目录编辑器：编号即 `articleIds` 的顺序。
 * 不用拖拽（键盘可用的上移/下移足够，也避免新增依赖）。
 */
export function ArticleOrderPicker({
  articles,
  value,
  onChange,
  onOpenArticle,
}: ArticleOrderPickerProps) {
  const [filter, setFilter] = useState('');

  const byId = new Map(articles.map((article) => [article.id, article]));
  const selected = new Set(value);
  const needle = filter.trim().toLowerCase();
  const candidates = articles.filter(
    (article) =>
      !selected.has(article.id) && (needle === '' || article.title.toLowerCase().includes(needle)),
  );

  const move = (index: number, delta: number): void => {
    const next = [...value];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [item] = next.splice(index, 1);
    if (item === undefined) return;
    next.splice(target, 0, item);
    onChange(next);
  };

  const remove = (id: string): void => onChange(value.filter((item) => item !== id));
  const add = (id: string): void => {
    if (selected.has(id)) return;
    onChange([...value, id]);
    setFilter('');
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-semibold text-[var(--tpr-fg-2)]">
          目录（编号即文章顺序，点标题跳到文章编辑）
        </span>
        <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
          {value.length} 篇
        </span>
      </div>

      {value.length === 0 ? (
        <p className="m-0 rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-bg)] px-3 py-2.5 text-xs text-[var(--tpr-muted)]">
          还没有文章。从下面的列表里添加，或用「文章」标签页新建。
        </p>
      ) : (
        <ol className="m-0 flex flex-col gap-1 rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-2">
          {value.map((id, index) => {
            const article = byId.get(id);
            return (
              <li
                key={id}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[13.5px] transition-colors hover:bg-[var(--tpr-surface-warm)]"
              >
                <span className="tpr-font-mono-num w-7 shrink-0 text-xs text-[var(--tpr-muted)]">
                  {String(index + 1).padStart(2, '0')}
                </span>
                {article && onOpenArticle ? (
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate border-0 bg-transparent p-0 text-left text-[var(--tpr-fg)] underline-offset-2 hover:text-[var(--tpr-accent-text)] hover:underline"
                    aria-label={`打开《${article.title}》`}
                    title="在「文章」页打开"
                    onClick={() => onOpenArticle(article.id)}
                  >
                    {article.title}
                  </button>
                ) : (
                  <span
                    className={`min-w-0 flex-1 truncate ${article ? 'text-[var(--tpr-fg)]' : 'text-[var(--tpr-danger-fg)]'}`}
                  >
                    {article?.title ?? `缺失的文章 ${id}`}
                  </span>
                )}
                <button
                  type="button"
                  className="tpr-btn-ghost min-h-[24px] px-2 text-xs"
                  aria-label={`上移《${article?.title ?? id}》`}
                  onClick={() => move(index, -1)}
                  disabled={index === 0}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="tpr-btn-ghost min-h-[24px] px-2 text-xs"
                  aria-label={`下移《${article?.title ?? id}》`}
                  onClick={() => move(index, 1)}
                  disabled={index === value.length - 1}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="tpr-btn-danger min-h-[24px] px-2 text-xs"
                  aria-label={`移除《${article?.title ?? id}》`}
                  onClick={() => remove(id)}
                >
                  移除
                </button>
              </li>
            );
          })}
        </ol>
      )}

      <input
        className="tpr-paper-input h-[36px] text-[13px]"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        placeholder="搜索要加入目录的文章"
        aria-label="搜索要加入目录的文章"
        maxLength={120}
      />
      <div className="flex max-h-36 flex-wrap gap-2 overflow-auto rounded-lg border border-[var(--tpr-border)] bg-[var(--tpr-bg)] p-2.5">
        {candidates.length === 0 ? (
          <span className="text-xs text-[var(--tpr-muted)]">
            {needle ? '没有匹配的文章。' : '所有文章都已在目录里。'}
          </span>
        ) : null}
        {candidates.map((article) => (
          <button
            key={article.id}
            type="button"
            className="tpr-tag-chip tpr-tag-chip--plot"
            aria-label={`添加《${article.title}》`}
            onClick={() => add(article.id)}
          >
            + {article.title}
          </button>
        ))}
      </div>
    </div>
  );
}
