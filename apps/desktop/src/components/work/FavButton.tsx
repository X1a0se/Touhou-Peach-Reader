export interface FavButtonProps {
  active: boolean;
  onToggle(): void;
}

/**
 * 卡片右上角一键收藏书签按钮（DESIGN.md §4.2）。
 */
export function FavButton({ active, onToggle }: FavButtonProps) {
  return (
    <button
      type="button"
      className={`tpr-btn-icon-only tpr-btn-fav ${active ? 'is-fav' : ''}`}
      aria-label={active ? '取消收藏' : '加入收藏夹'}
      aria-pressed={active}
      title={active ? '已收藏' : '收藏'}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      <svg
        className="h-4 w-4 shrink-0"
        viewBox="0 0 24 24"
        fill={active ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
      </svg>
    </button>
  );
}
