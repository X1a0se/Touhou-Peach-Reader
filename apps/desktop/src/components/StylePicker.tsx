import type { PaletteId, UiStyleId } from '@tpr/core';
import { cn } from '@tpr/ui';

export interface StylePickerProps {
  value: UiStyleId;
  palette: PaletteId;
  dark: boolean;
  onChange(style: UiStyleId): void;
}

const STYLES: { id: UiStyleId; label: string; hint: string }[] = [
  { id: 'paper', label: '纸本书斋', hint: '米色纸面、衬线标题、细边框' },
  { id: 'minimal', label: '极简现代', hint: '纯白留白、无衬线、大圆角' },
  { id: 'night', label: '幻想夜色', hint: '深蓝夜色、柔光强调、圆润' },
];

/**
 * 界面风格选择（前端重构 Task 5）：每张卡片自带 data-style / data-palette / dark，
 * 让主题变量在卡片内部生效，预览的就是切换后的样子。
 */
export function StylePicker({ value, palette, dark, onChange }: StylePickerProps) {
  return (
    <div role="radiogroup" aria-label="界面风格" className="grid gap-3 sm:grid-cols-3">
      {STYLES.map((style) => {
        const selected = value === style.id;
        return (
          // biome-ignore lint/a11y/useSemanticElements: 自定义卡片式单选按钮，保留 button 交互与 radio 语义
          <button
            key={style.id}
            type="button"
            role="radio"
            aria-checked={selected}
            data-style={style.id}
            data-palette={palette}
            className={cn(
              'grid gap-2 rounded-xl border p-3 text-left transition-colors',
              dark && 'dark',
              selected
                ? 'border-primary bg-accent-soft ring-2 ring-[var(--ring)]'
                : 'border-border bg-surface/60 hover:bg-surface-strong',
            )}
            onClick={() => onChange(style.id)}
          >
            <span
              aria-hidden
              className="flex h-24 overflow-hidden rounded-lg border border-border bg-background"
            >
              <span className="flex w-11 shrink-0 flex-col gap-1.5 border-r border-border bg-surface p-2">
                <span className="h-1.5 w-6 rounded-full bg-primary" />
                <span className="h-1 w-5 rounded-full bg-muted" />
                <span className="h-1 w-5 rounded-full bg-muted" />
                <span className="h-1 w-4 rounded-full bg-muted" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1.5 p-2.5">
                <span className="tpr-heading truncate text-[0.7rem] font-semibold text-foreground">
                  幻想乡的午后
                </span>
                <span className="h-1 w-full rounded-full bg-muted" />
                <span className="h-1 w-4/5 rounded-full bg-muted" />
                <span className="mt-auto inline-flex w-fit rounded-md bg-primary px-1.5 py-0.5 text-[0.55rem] font-medium text-primary-foreground">
                  继续阅读
                </span>
              </span>
            </span>
            <span className="text-sm font-medium text-foreground">{style.label}</span>
            <span className="text-xs text-muted-foreground">{style.hint}</span>
          </button>
        );
      })}
    </div>
  );
}
