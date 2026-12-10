export interface BookCoverProps {
  title: string;
  author?: string;
  isSeries?: boolean;
  r18?: boolean;
  coverUrl?: string | null;
  size?: 'lg' | 'featured' | 'md' | 'sm' | 'xs';
}

/**
 * 3:4 竖版书封（DESIGN.md §4.2）：
 * - 有本地封面时直接渲染 object-cover 图片（含可选 18+ 角标）
 * - 无封面时优雅兜底为「宣纸素笺」（--tpr-surface-warm + 虚线书框 + 绯桃单字印 + 宋体书名 + 作者名）
 */
export function BookCover({
  title,
  author = '',
  isSeries = false,
  r18 = false,
  coverUrl = null,
  size = 'md',
}: BookCoverProps) {
  const sealChar = isSeries ? '系' : '短';
  const shortTitle = title.length > 10 ? `${title.slice(0, 10)}…` : title;
  const titleSize =
    size === 'lg'
      ? 'text-[13.5px]'
      : size === 'featured'
        ? 'text-[12.5px]'
        : size === 'md'
          ? 'text-[11.5px]'
          : size === 'sm'
            ? 'text-[10.5px]'
            : 'text-[8px]';
  const authorSize = size === 'lg' ? 'text-[10.5px]' : 'text-[9.5px]';

  if (coverUrl) {
    return (
      <div className={`tpr-book-cover tpr-book-cover--${size} tpr-book-cover--img`}>
        <img src={coverUrl} alt={title} className="h-full w-full object-cover" loading="lazy" />
        {r18 && size !== 'xs' ? (
          <span className="tpr-cover-r18-corner absolute top-1.5 right-1.5 z-10">18+</span>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className={`tpr-book-cover tpr-book-cover--${size} tpr-book-cover--fallback`}
      aria-hidden="true"
      title="无封面素笺"
    >
      <div className="relative z-10 flex items-center justify-between gap-1">
        <span className="tpr-cover-seal">{sealChar}</span>
        {r18 && size !== 'xs' ? (
          <span className="tpr-cover-r18-corner">18+</span>
        ) : size === 'lg' ? (
          <span className="text-[9px] text-[var(--tpr-muted)]">素笺</span>
        ) : null}
      </div>
      {size !== 'xs' ? (
        <>
          <div className="relative z-10 my-auto py-1">
            <div
              className={`tpr-font-display font-bold leading-snug text-[var(--tpr-fg)] ${titleSize} tpr-clamp-3`}
            >
              {shortTitle}
            </div>
          </div>
          <div className={`relative z-10 ${authorSize} text-[var(--tpr-muted)] tpr-truncate`}>
            {author}
          </div>
        </>
      ) : null}
    </div>
  );
}
