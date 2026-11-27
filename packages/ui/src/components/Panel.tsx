import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';

export interface PanelProps {
  children: ReactNode;
  className?: string;
  /** 锚点 id：设置页分区目录等需要滚动定位的场景 */
  id?: string;
  /** `plain` 去掉半透明与阴影，用于嵌套容器 */
  tone?: 'default' | 'plain';
}

/** 卡片容器：半透明表面 + 细边框，壁纸透出来但不影响阅读（Goal 14） */
export function Panel({ children, className, id, tone = 'default' }: PanelProps) {
  return (
    <section
      id={id}
      className={cn(
        'rounded-xl border border-border',
        tone === 'default' ? 'bg-surface p-5 shadow-[var(--shadow-card)] backdrop-blur-sm' : 'bg-transparent p-0',
        className,
      )}
    >
      {children}
    </section>
  );
}
