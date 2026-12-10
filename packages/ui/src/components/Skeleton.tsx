import { cn } from '../lib/cn.js';

export interface SkeletonProps {
  className?: string;
  /** 渲染几行占位；最后一行短一些，看起来更像段落 */
  lines?: number;
}

/** 骨架屏：加载中的占位，读屏忽略（内容由加载完成后的一次性刷新补上） */
export function Skeleton({ className, lines = 1 }: SkeletonProps) {
  return (
    <div aria-hidden="true" className={cn('flex flex-col gap-2', className)}>
      {Array.from({ length: lines }, (_, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: 骨架屏占位行无稳定业务 id
          key={index}
          className="tpr-shimmer h-3 rounded-[var(--radius)] bg-muted"
          style={{ width: index === lines - 1 && lines > 1 ? '62%' : '100%' }}
        />
      ))}
    </div>
  );
}
