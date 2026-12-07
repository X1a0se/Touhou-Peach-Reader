import type { Recommendation } from '@tpr/schema';
import { Markdown } from '@tpr/ui';

export interface RecommendationBodyProps {
  text: string;
  onLink?: ((url: string) => void) | undefined;
  /** 紧凑排版：字号更小、段距更紧，用于失效条目等次要位置。 */
  dense?: boolean | undefined;
}

/** 单条推荐语正文：Markdown 渲染（不注入 HTML）。 */
export function RecommendationBody({ text, onLink, dense = false }: RecommendationBodyProps) {
  return (
    <Markdown
      source={text}
      {...(onLink ? { onLink } : {})}
      className={dense ? 'space-y-1 text-xs leading-5' : 'space-y-1.5 text-sm leading-6'}
    />
  );
}

export interface RecommendationItemProps {
  recommendation: Recommendation;
  onLink?: ((url: string) => void) | undefined;
  dense?: boolean | undefined;
}

/**
 * 一条推荐语：左侧竖线 + 正文 + 独立一行的署名。
 *
 * 署名必须独占一行：Markdown 渲染出来是块级元素，和正文拼在同一个 <p> 里会破坏排版。
 */
export function RecommendationItem({
  recommendation,
  onLink,
  dense = false,
}: RecommendationItemProps) {
  return (
    <li className="rounded-lg border-l-2 border-accent/60 bg-background/40 px-3 py-2 text-sm leading-6">
      <RecommendationBody text={recommendation.text} onLink={onLink} dense={dense} />
      {recommendation.author ? (
        <p className="mt-1 text-xs text-muted-foreground">@{recommendation.author}</p>
      ) : null}
    </li>
  );
}

export interface RecommendationListProps {
  recommendations: Recommendation[];
  onLink?: ((url: string) => void) | undefined;
  dense?: boolean | undefined;
}

export function RecommendationList({ recommendations, onLink, dense }: RecommendationListProps) {
  return (
    <ul className="flex flex-col gap-1.5">
      {recommendations.map((recommendation, index) => (
        <RecommendationItem
          // biome-ignore lint/suspicious/noArrayIndexKey: 推荐语没有 id，同文本允许重复
          key={index}
          recommendation={recommendation}
          onLink={onLink}
          dense={dense}
        />
      ))}
    </ul>
  );
}
