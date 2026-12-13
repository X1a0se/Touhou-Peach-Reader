import { useDelayedFlag } from '../../motion/useDelayedFlag.js';

export type PaperSkeletonVariant = 'grid' | 'detail' | 'reader';

const GRID_CARD_KEYS = ['card-1', 'card-2', 'card-3', 'card-4', 'card-5', 'card-6'] as const;
const DETAIL_ROW_KEYS = ['row-1', 'row-2', 'row-3', 'row-4', 'row-5', 'row-6'] as const;
const DETAIL_ROW_WIDTHS = [
  'w-[52%]',
  'w-[46%]',
  'w-[58%]',
  'w-[49%]',
  'w-[42%]',
  'w-[55%]',
] as const;

/**
 * 骨架屏 1：卡片网格骨架屏（首页 / 文章库 / 精选 / 收藏夹）。
 * 3:4 封面占位 + 状态徽章与字数行 + 标题/作者行 + 双行摘要 + 标签胶囊。
 */
export function CardGridSkeleton({
  count = 4,
  showHeader = true,
}: {
  count?: number | undefined;
  showHeader?: boolean | undefined;
}) {
  const items = GRID_CARD_KEYS.slice(0, Math.max(1, Math.min(count, GRID_CARD_KEYS.length)));
  return (
    <section className="flex flex-col gap-5" aria-label="内容载入中" aria-busy="true">
      {showHeader ? (
        <div className="flex items-end justify-between gap-3">
          <div className="flex flex-col gap-2">
            <div className="tpr-skel-block h-3 w-36" />
            <div className="tpr-skel-block h-7 w-48" />
          </div>
          <div className="tpr-skel-block h-6 w-20" />
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {items.map((key, idx) => (
          <div key={key} className="tpr-paper-card flex gap-4 p-[18px]">
            <div className="tpr-skel-block tpr-skel-block--framed h-[112px] w-[84px] shrink-0 rounded-[6px]" />
            <div className="flex min-w-0 flex-1 flex-col justify-between gap-2.5">
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <div className={`tpr-skel-block h-5 ${idx % 2 === 0 ? 'w-16' : 'w-24'}`} />
                  <div className="tpr-skel-block h-4 w-16" />
                </div>
                <div className={`tpr-skel-block h-5 ${idx % 2 === 0 ? 'w-[78%]' : 'w-[84%]'}`} />
                <div className="tpr-skel-block h-3.5 w-[44%]" />
                <div className="tpr-skel-block mt-0.5 h-3.5 w-full" />
                <div className="tpr-skel-block h-3.5 w-[82%]" />
              </div>
              <div className="flex items-center gap-1.5 pt-1">
                <div className="tpr-skel-pill h-[22px] w-16" />
                <div className="tpr-skel-pill h-[22px] w-20" />
                <div className="tpr-skel-pill h-[22px] w-14" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * 骨架屏 2：详情页骨架屏（系列详情页）。
 * 3:4 头图占位 + 标题与元数据行 + 简介与标签胶囊 + 章节目录行占位。
 */
export function DetailPageSkeleton({ chapterRows = 5 }: { chapterRows?: number | undefined }) {
  const rows = DETAIL_ROW_KEYS.slice(0, Math.max(1, Math.min(chapterRows, DETAIL_ROW_KEYS.length)));
  return (
    <section
      className="tpr-series-page flex flex-col gap-5"
      aria-label="详情内容载入中"
      aria-busy="true"
    >
      {/* 头图 + 元数据骨架 */}
      <div className="tpr-paper-card flex flex-col gap-6 p-6 sm:flex-row">
        <div className="tpr-skel-block tpr-skel-block--framed h-[176px] w-[132px] shrink-0 rounded-[8px]" />
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex items-center gap-2">
            <div className="tpr-skel-block h-5 w-12" />
            <div className="tpr-skel-block h-5 w-20" />
            <div className="tpr-skel-block h-4 w-28" />
          </div>
          <div className="tpr-skel-block h-8 w-[64%]" />
          <div className="tpr-skel-block h-4 w-[48%]" />
          <div className="flex flex-col gap-2 pt-1">
            <div className="tpr-skel-block h-3.5 w-full" />
            <div className="tpr-skel-block h-3.5 w-[92%]" />
            <div className="tpr-skel-block h-3.5 w-[68%]" />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <div className="tpr-skel-pill h-6 w-20" />
            <div className="tpr-skel-pill h-6 w-20" />
            <div className="tpr-skel-pill h-6 w-16" />
            <div className="tpr-skel-pill h-6 w-14" />
          </div>
          <div className="flex items-center gap-2.5 pt-2">
            <div className="tpr-skel-block h-9 w-36 rounded-[8px]" />
            <div className="tpr-skel-block h-9 w-24 rounded-[8px]" />
          </div>
        </div>
      </div>

      {/* 章节目录行骨架 */}
      <div className="tpr-paper-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--tpr-border-soft)] px-5 py-3.5">
          <div className="tpr-skel-block h-5 w-20" />
          <div className="tpr-skel-block h-4 w-28" />
        </div>
        <div className="divide-y divide-[var(--tpr-border-soft)]">
          {rows.map((key, idx) => (
            <div key={key} className="flex items-center justify-between px-[18px] py-[14px]">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <div className="tpr-skel-block h-4 w-6" />
                <div className={`tpr-skel-block h-4 ${DETAIL_ROW_WIDTHS[idx] ?? 'w-[50%]'}`} />
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <div className="tpr-skel-block h-3.5 w-14" />
                {idx === 3 ? (
                  <div className="tpr-skel-pill h-5 w-16" />
                ) : (
                  <div className="tpr-skel-block h-4 w-10" />
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * 骨架屏 3：长文阅读器骨架屏（正文阅读器）。
 * 居中版心 + 标题与作者行 + 含首行缩进（2em）且长短错落的中文段落占位。
 */
export function ReaderPageSkeleton({ embedded = false }: { embedded?: boolean | undefined }) {
  const paragraphs = (
    <div className="mx-auto max-w-[40em]">
      <div className="tpr-skel-reader-para">
        <div className="tpr-skel-block tpr-skel-indent h-[15px] w-[calc(100%-2em)]" />
        <div className="tpr-skel-block h-[15px] w-full" />
        <div className="tpr-skel-block h-[15px] w-[96%]" />
        <div className="tpr-skel-block h-[15px] w-[62%]" />
      </div>

      <div className="tpr-skel-reader-para">
        <div className="tpr-skel-block tpr-skel-indent h-[15px] w-[calc(94%-2em)]" />
        <div className="tpr-skel-block h-[15px] w-[98%]" />
        <div className="tpr-skel-block h-[15px] w-[48%]" />
      </div>

      <div className="tpr-skel-reader-para">
        <div className="tpr-skel-block tpr-skel-indent h-[15px] w-[calc(100%-2em)]" />
        <div className="tpr-skel-block h-[15px] w-[97%]" />
        <div className="tpr-skel-block h-[15px] w-full" />
        <div className="tpr-skel-block h-[15px] w-[76%]" />
      </div>

      <div className="tpr-skel-reader-para">
        <div className="tpr-skel-block tpr-skel-indent h-[15px] w-[calc(92%-2em)]" />
        <div className="tpr-skel-block h-[15px] w-[88%]" />
        <div className="tpr-skel-block h-[15px] w-[54%]" />
      </div>
    </div>
  );

  if (embedded) {
    return (
      <output aria-label="正文载入中" aria-busy="true" className="block py-2">
        {paragraphs}
      </output>
    );
  }

  return (
    <section aria-label="长文阅读器载入中" aria-busy="true" className="py-6">
      <div className="tpr-skel-reader-sheet">
        <div className="mb-8 flex flex-col gap-3 border-b border-[var(--tpr-border-soft)] pb-6">
          <div className="flex items-center justify-between gap-2">
            <div className="tpr-skel-block h-3.5 w-44" />
            <div className="tpr-skel-block h-3.5 w-28" />
          </div>
          <div className="tpr-skel-block h-8 w-[72%]" />
          <div className="tpr-skel-block h-4 w-48" />
        </div>
        {paragraphs}
      </div>
    </section>
  );
}

export interface DelayedSkeletonProps {
  active: boolean;
  variant: PaperSkeletonVariant;
  delayMs?: number | undefined;
  count?: number | undefined;
  showHeader?: boolean | undefined;
  embedded?: boolean | undefined;
}

/**
 * 防闪烁延迟骨架屏：仅当加载持续超过 150ms 才渲染对应纸感骨架屏，
 * 避免本地秒开时闪现骨架造成视觉割裂。
 */
export function DelayedSkeleton({
  active,
  variant,
  delayMs = 150,
  count,
  showHeader,
  embedded,
}: DelayedSkeletonProps) {
  const show = useDelayedFlag(active, delayMs);
  if (!active || !show) return null;

  if (variant === 'detail') return <DetailPageSkeleton />;
  if (variant === 'reader') return <ReaderPageSkeleton embedded={embedded} />;
  return <CardGridSkeleton count={count} showHeader={showHeader} />;
}
