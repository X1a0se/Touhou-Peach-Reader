/**
 * 「AI 供应商与 API Key」卡片：设置页与导入面板共用同一份渲染，
 * 收起时只留一行提示，展开后才是完整的供应商、密钥与用途分配。
 * 状态由调用方通过 useAiProviderPanel 持有，两个页面看到的是同一套规则。
 */
import { useEffect, useState } from 'react';
import { AiProviderSettingsPanel } from './AiProviderSettings.js';
import type { AiProviderPanel } from './use-ai-provider-panel.js';

export interface AiProviderSectionProps {
  panel: AiProviderPanel;
  /** 外部正在忙（解析中）：测连接按钮一起禁用。 */
  busy?: boolean;
  /** 默认展开（设置页直接展开，导入面板默认收起）。 */
  defaultOpen?: boolean;
  /** 需要展示时自动展开：导入面板切到联网模式时传 true。 */
  forceOpen?: boolean;
}

export function AiProviderSection({
  panel,
  busy = false,
  defaultOpen = false,
  forceOpen = false,
}: AiProviderSectionProps) {
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    if (forceOpen) setOpen(true);
  }, [forceOpen]);

  return (
    <div className="space-y-2 rounded-lg border border-border bg-background/40 p-3">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 text-left text-sm font-medium"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span>AI 供应商与 API Key</span>
        <span className="text-xs text-muted-foreground">{open ? '收起' : '展开'}</span>
      </button>
      {!open && panel.hint !== null ? (
        <p
          className={
            panel.hint.warning ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
          }
        >
          {panel.hint.text}
        </p>
      ) : null}
      {open ? (
        <AiProviderSettingsPanel
          settings={panel.settings}
          keyStatus={panel.keyStatus}
          probes={panel.probes}
          busy={busy || panel.probing}
          message={panel.message}
          onChange={panel.change}
          onSaveKey={(profileId, key) => void panel.saveKey(profileId, key)}
          onForgetKey={(profileId) => void panel.forgetKey(profileId)}
          onProbe={(operation) => void panel.probe(operation)}
        />
      ) : null}
    </div>
  );
}
