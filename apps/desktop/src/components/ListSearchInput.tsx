import { cn } from '@tpr/ui';
import type { KeyboardEventHandler } from 'react';

export interface ListSearchInputProps {
  value: string;
  onChange(next: string): void;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  /** 额外按键处理；Escape 清空优先，其余事件转交这里。 */
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
}

/** 多选列表/面板里的小型搜索框；Escape 清空。 */
export function ListSearchInput({
  value,
  onChange,
  placeholder = '搜索…',
  ariaLabel,
  className,
  onKeyDown,
}: ListSearchInputProps) {
  return (
    <input
      type="search"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onChange('');
          return;
        }
        onKeyDown?.(event);
      }}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={cn(
        'w-full rounded-lg border border-border bg-surface/60 px-2.5 py-1.5 text-sm outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-[var(--ring)]',
        className,
      )}
    />
  );
}
