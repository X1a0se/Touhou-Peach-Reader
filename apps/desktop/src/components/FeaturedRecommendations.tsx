import type { Recommendation } from '@tpr/schema';
import { useId, useState } from 'react';
import { RecommendationList } from './Recommendation.js';

export interface FeaturedRecommendationsProps {
  recommendations: Recommendation[];
  onLink?: ((url: string) => void) | undefined;
  /** 默认是否展开；精选页保持折叠，先看卡片信息。 */
  defaultExpanded?: boolean;
}

/**
 * 精选卡片底部的推荐语区块：默认折叠，点标题行展开。
 *
 * 折叠用 HTML hidden 而不是条件渲染，展开/收起时页面高度变化最小。
 */
export function FeaturedRecommendations({
  recommendations,
  onLink,
  defaultExpanded = false,
}: FeaturedRecommendationsProps) {
  const [open, setOpen] = useState(defaultExpanded);
  const panelId = useId();

  return (
    <div className="border-t border-border bg-surface-strong/60 px-4 py-3">
      {recommendations.length === 0 ? (
        <>
          <h4 className="text-xs font-medium text-muted-foreground">推荐语</h4>
          <p className="mt-1.5 text-xs text-muted-foreground">（暂无推荐语）</p>
        </>
      ) : (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}
            className="flex w-full items-center justify-between gap-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <span>推荐语（{recommendations.length}）</span>
            <span>{open ? '收起' : '展开'}</span>
          </button>
          <div id={panelId} hidden={!open} className="mt-2">
            <RecommendationList recommendations={recommendations} onLink={onLink} />
          </div>
        </>
      )}
    </div>
  );
}
