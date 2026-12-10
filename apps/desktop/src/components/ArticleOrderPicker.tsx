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
 * 系列目录编辑器（对照 editor.html）：编号即 `articleIds` 的顺序。
 * 键盘可用的上移/下移足够，点击文章标题直接跳至「文章」Tab 打开该篇。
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
    <div className="tpr-paper-card flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="tpr-font-display m-0 text-[15px] font-bold text-[var(--tpr-fg)]">
            有序章节列表
          </h3>
          <p className="m-0 mt-0.5 text-[12px] text-[var(--tpr-muted)]">
            调整系列内章节阅读顺序；点击文章标题可直接跳转至「文章」标签页打开该篇
          </p>
        </div>
        <span className="tpr-font-mono-num text-[12px] text-[var(--tpr-muted)]">
          共 {value.length} 篇
        </span>
      </div>

      {value.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--tpr-border)] bg-[var(--tpr-bg)] px-4 py-5 text-center text-[12.5px] text-[var(--tpr-muted)]">
          当前系列暂无关联章节。可从下方列表添加，或在「文章」标签页将文章归入本系列。
        </div>
      ) : (
        <ol className="m-0 flex flex-col gap-1.5 pl-0">
          {value.map((id, index) => {
            const article = byId.get(id);
            return (
              <li
                key={id}
                className="flex list-none items-center justify-between gap-2 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-3 py-2"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="tpr-font-mono-num flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[var(--tpr-border)] bg-[var(--tpr-surface-warm)] text-[11.5px] font-semibold text-[var(--tpr-muted)]">
                    {index + 1}
                  </span>
                  {article && onOpenArticle ? (
                    <button
                      type="button"
                      className="tpr-truncate min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left text-[13.5px] font-medium text-[var(--tpr-accent-text)] underline-offset-2 hover:underline"
                      aria-label={`打开《${article.title}》`}
                      title="点击跳转至文章标签页编辑此篇"
                      onClick={() => onOpenArticle(article.id)}
                    >
                      {article.title}
                    </button>
                  ) : (
                    <span
                      className={`tpr-truncate min-w-0 flex-1 text-[13.5px] font-medium ${
                        article ? 'text-[var(--tpr-fg)]' : 'text-[var(--tpr-danger-fg)]'
                      }`}
                    >
                      {article?.title ?? `缺失的文章 ${id}`}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="tpr-btn-icon-only h-7 w-7"
                    aria-label={`上移《${article?.title ?? id}》`}
                    title="上移"
                    onClick={() => move(index, -1)}
                    disabled={index === 0}
                  >
                    <svg
                      className="h-[14px] w-[14px]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="18 15 12 9 6 15" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="tpr-btn-icon-only h-7 w-7"
                    aria-label={`下移《${article?.title ?? id}》`}
                    title="下移"
                    onClick={() => move(index, 1)}
                    disabled={index === value.length - 1}
                  >
                    <svg
                      className="h-[14px] w-[14px]"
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
                  </button>
                  <button
                    type="button"
                    className="tpr-btn-icon-only h-7 w-7 text-[var(--tpr-danger-fg)]"
                    aria-label={`移除《${article?.title ?? id}》`}
                    title="移出本系列"
                    onClick={() => remove(id)}
                  >
                    <svg
                      className="h-[14px] w-[14px]"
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
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-col gap-2 border-t border-[var(--tpr-border-soft)] pt-3">
        <input
          className="tpr-paper-input h-[34px] text-[12.5px]"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="搜索要加入目录的文章…"
          aria-label="搜索要加入目录的文章"
          maxLength={120}
        />
        <div className="flex max-h-32 flex-wrap gap-1.5 overflow-auto rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] p-2">
          {candidates.length === 0 ? (
            <span className="px-1 text-[12px] text-[var(--tpr-muted)]">
              {needle ? '没有匹配的文章。' : '所有文章都已在目录里。'}
            </span>
          ) : null}
          {candidates.map((article) => (
            <button
              key={article.id}
              type="button"
              className="tpr-editor-tag-chip is-plot cursor-pointer hover:border-[var(--tpr-accent-border)] hover:bg-[var(--tpr-accent-soft)] hover:text-[var(--tpr-accent-text)]"
              aria-label={`添加《${article.title}》`}
              onClick={() => add(article.id)}
            >
              <span>+ {article.title}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
