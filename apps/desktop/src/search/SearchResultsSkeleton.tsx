import { useDelayedFlag } from '../motion/useDelayedFlag.js';
import type { SearchViewMode } from './SearchResults.js';

const SKELETON_PRESETS = [
  {
    key: 'skel-1',
    meta: '38%',
    title: '72%',
    author: '46%',
    snip1: '96%',
    snip2: '74%',
    pills: [66, 54, 72],
  },
  {
    key: 'skel-2',
    meta: '32%',
    title: '64%',
    author: '40%',
    snip1: '92%',
    snip2: '68%',
    pills: [60, 78],
  },
  {
    key: 'skel-3',
    meta: '44%',
    title: '78%',
    author: '50%',
    snip1: '94%',
    snip2: '62%',
    pills: [68, 52, 64],
  },
  {
    key: 'skel-4',
    meta: '36%',
    title: '68%',
    author: '42%',
    snip1: '90%',
    snip2: '70%',
    pills: [62, 58, 70],
  },
] as const;

export interface SearchResultsSkeletonProps {
  viewMode?: SearchViewMode | undefined;
  count?: number | undefined;
}

/**
 * 全文搜索结果区的实色纸感骨架卡片（严格对照 search.html 与 DESIGN.md §6.1）：
 * - 自适应 list / grid 两种结果视图布局；
 * - 3:4 封面占位 + 元信息/标题/作者行 + 暖纸底命中摘录框 + 底部标签胶囊；
 * - 低对比柔和呼吸动画，自动响应 reduceMotion 与 prefers-reduced-motion。
 */
export function SearchResultsSkeleton({
  viewMode = 'list',
  count = 3,
}: SearchResultsSkeletonProps) {
  const items = SKELETON_PRESETS.slice(0, Math.max(1, Math.min(count, SKELETON_PRESETS.length)));

  return (
    <section
      aria-label="正在检索全文索引"
      aria-busy="true"
      className={viewMode === 'grid' ? 'tpr-search-results-grid' : 'tpr-search-results-list'}
    >
      {items.map((preset) => (
        <div key={preset.key} className="tpr-search-skel-card">
          <div className="tpr-search-skel-top">
            <div className="tpr-search-skel-cover" />
            <div className="tpr-search-skel-body">
              <div
                className="tpr-search-skel-line tpr-search-skel-line--meta"
                style={{ width: preset.meta }}
              />
              <div
                className="tpr-search-skel-line tpr-search-skel-line--title"
                style={{ width: preset.title }}
              />
              <div
                className="tpr-search-skel-line tpr-search-skel-line--author"
                style={{ width: preset.author }}
              />
              <div className="tpr-search-skel-snippet">
                <div className="tpr-search-skel-snippet-line" style={{ width: preset.snip1 }} />
                <div className="tpr-search-skel-snippet-line" style={{ width: preset.snip2 }} />
              </div>
            </div>
          </div>
          <div className="tpr-search-skel-tags">
            {preset.pills.map((width) => (
              <div key={width} className="tpr-search-skel-pill" style={{ width: `${width}px` }} />
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

export interface DelayedSearchResultsSkeletonProps extends SearchResultsSkeletonProps {
  active: boolean;
  delayMs?: number | undefined;
}

/**
 * 150ms 防闪烁延迟包装：仅当检索或书库加载持续超过 delayMs 才显示搜索结果骨架屏。
 */
export function DelayedSearchResultsSkeleton({
  active,
  viewMode = 'list',
  count = 3,
  delayMs = 150,
}: DelayedSearchResultsSkeletonProps) {
  const show = useDelayedFlag(active, delayMs);
  if (!active || !show) return null;
  return <SearchResultsSkeleton viewMode={viewMode} count={count} />;
}
