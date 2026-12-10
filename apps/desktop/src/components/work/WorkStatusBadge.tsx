export interface WorkStatusBadgeProps {
  kind: 'oneshot' | 'ongoing' | 'completed';
  chapters?: number | undefined;
  r18?: boolean | undefined;
  compact?: boolean | undefined;
}

/**
 * 作品形态三态徽章 + R18 分级徽章（DESIGN.md §4.3 & §4.5）。
 */
export function WorkStatusBadge({
  kind,
  chapters,
  r18 = false,
  compact = false,
}: WorkStatusBadgeProps) {
  const chapterSuffix = chapters !== undefined && chapters > 0 ? ` · ${chapters}话` : '';

  return (
    <>
      {kind === 'oneshot' ? (
        <span className="tpr-badge-oneshot">短篇</span>
      ) : kind === 'ongoing' ? (
        <span className="tpr-badge-ongoing">
          {compact ? `连载中${chapterSuffix}` : `系列 · 连载中${chapterSuffix}`}
        </span>
      ) : (
        <span className="tpr-badge-completed">
          {compact ? `已完结${chapterSuffix}` : `系列 · 已完结${chapterSuffix}`}
        </span>
      )}
      {r18 ? (
        <span className="tpr-badge-r18" title="含 R18 成人向分级内容">
          R18
        </span>
      ) : null}
    </>
  );
}
