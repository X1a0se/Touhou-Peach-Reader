import { cn } from '@tpr/ui';
import { useState } from 'react';
import { useSettingsContext } from '../settings/SettingsProvider.js';

export interface CompressImagesSwitchProps {
  /** 紧凑模式：用于表单内卡片标题栏右侧的轻量开关 */
  compact?: boolean;
  className?: string;
}

/**
 * 上传图片压缩开关。图片页与新建/编辑表单共用同一个全局设置，
 * 所以这里不保存"一次性的临时选择"，切换后立即落库。
 */
export function CompressImagesSwitch({ compact = false, className }: CompressImagesSwitchProps) {
  const { settings, ready, save } = useSettingsContext();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (checked: boolean): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      await save({ compressImages: checked });
    } catch (cause) {
      setError(`保存开关失败：${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  if (compact) {
    return (
      <div className={cn('flex flex-col items-end gap-0.5', className)}>
        <label
          className="tpr-paper-switch text-[12.5px] text-[var(--tpr-fg-2)]"
          title="开启后 PNG/JPEG 转 WebP（最长边 2560），GIF/WebP 保持原样"
        >
          <input
            type="checkbox"
            role="switch"
            aria-label="压缩上传图片"
            aria-checked={settings.compressImages}
            checked={settings.compressImages}
            disabled={!ready || saving}
            onChange={(event) => {
              void change(event.target.checked);
            }}
          />
          <span className="tpr-switch-track" aria-hidden="true">
            <span className="tpr-switch-thumb" />
          </span>
          <span>上传时压缩图片</span>
        </label>
        {error ? <span className="text-[11px] text-[var(--tpr-danger-fg)]">{error}</span> : null}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--tpr-border-soft)] bg-[var(--tpr-bg)] px-3.5 py-2.5',
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[13px] font-medium text-[var(--tpr-fg)]">
          上传时压缩图片（全局开关）
        </span>
        <span className="text-[11.5px] text-[var(--tpr-muted)]">
          开启后 PNG/JPEG 会转成 WebP（最长边 2560），GIF/WebP 保持原样；关闭后按原图保存。
        </span>
        {error ? <span className="text-[11.5px] text-[var(--tpr-danger-fg)]">{error}</span> : null}
      </div>
      <label className="tpr-paper-switch shrink-0 text-[12.5px] text-[var(--tpr-fg-2)]">
        <input
          type="checkbox"
          role="switch"
          aria-label="压缩上传图片"
          aria-checked={settings.compressImages}
          checked={settings.compressImages}
          disabled={!ready || saving}
          onChange={(event) => {
            void change(event.target.checked);
          }}
        />
        <span className="tpr-switch-track" aria-hidden="true">
          <span className="tpr-switch-thumb" />
        </span>
        <span className="sr-only">压缩上传图片</span>
      </label>
    </div>
  );
}
