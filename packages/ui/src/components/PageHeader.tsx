import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';

export interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  className?: string;
}

/** 页面主标题：全站统一的页头（前端重构 Task 5 起各页都换用它） */
export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <header
      className={cn(
        'flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4',
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="tpr-heading text-2xl font-semibold tracking-tight text-foreground">
          {title}
        </h1>
        {description !== undefined && (
          <p className="mt-1.5 text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {actions !== undefined && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
