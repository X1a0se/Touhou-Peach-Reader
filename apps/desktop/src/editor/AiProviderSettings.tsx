/**
 * 供应商设置面板：管理供应商档案、凭据状态与「哪个用途走谁」。
 *
 * 与导入面板一样只做编排：配置的持久化在 ai-provider-store，密钥只在原生进程，
 * 这里渲染界面并把改动交回调用方。所有判断都放在导出的纯函数里，便于静态渲染测试。
 */
import {
  AI_OPERATIONS,
  capabilityOf,
  type AiOperation,
  type AiProviderProfile,
  type AiProviderSettings,
} from './ai-provider.js';
import type { AiProbeResult } from './import-api.js';

const inputClass =
  'w-full rounded-lg border border-border bg-surface/60 px-3 py-2 text-sm outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-[var(--ring)]';
const labelClass = 'text-xs font-medium text-muted-foreground';
const buttonClass =
  'tpr-pressable rounded-lg border border-border px-3 py-1.5 text-sm transition-colors hover:bg-surface-strong disabled:cursor-not-allowed disabled:opacity-50';
const chipClass = 'rounded-full bg-surface-strong px-2 py-0.5 text-xs text-muted-foreground';

export const OPERATION_LABELS: Record<AiOperation, string> = {
  'text-tags': '文本标签',
  'vision-tags': '视觉标签',
  ocr: '图片识别文字',
};

const CAPABILITY_LABELS: Record<'text' | 'vision' | 'deepseek-ocr', string> = {
  text: '文本',
  vision: '视觉',
  'deepseek-ocr': 'DeepSeek OCR',
};

export interface ProviderPreset {
  id: string;
  label: string;
  protocol: AiProviderProfile['protocol'];
  baseUrl: string;
  auth: AiProviderProfile['auth'];
  model: string;
  enabledCapabilities: AiProviderProfile['enabledCapabilities'];
}

/** 计划要求的四种入口：两家云端、一家本机、再加一个自定义兼容模板。 */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    auth: 'bearer',
    model: 'deepseek-flash',
    enabledCapabilities: ['text', 'vision', 'deepseek-ocr'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    auth: 'bearer',
    model: '',
    enabledCapabilities: ['text', 'vision'],
  },
  {
    id: 'ollama',
    label: 'Ollama（本机）',
    protocol: 'openai-compatible',
    baseUrl: 'http://localhost:11434/v1',
    auth: 'none',
    model: '',
    enabledCapabilities: ['text', 'vision'],
  },
  {
    id: 'custom',
    label: '自定义兼容端点',
    protocol: 'openai-compatible',
    baseUrl: '',
    auth: 'bearer',
    model: '',
    enabledCapabilities: ['text'],
  },
];

export function presetById(id: string): ProviderPreset | null {
  return PROVIDER_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** 从模板生成一个新档案，id 重复时补序号。 */
export function profileFromPreset(preset: ProviderPreset, existing: readonly AiProviderProfile[]): AiProviderProfile {
  let id = preset.id;
  let index = 2;
  while (existing.some((profile) => profile.id === id)) {
    id = preset.id + '-' + index;
    index += 1;
  }
  return {
    id,
    name: preset.label,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    model: preset.model,
    auth: preset.auth,
    enabledCapabilities: [...preset.enabledCapabilities],
  };
}

function defaultMethod(profile: AiProviderProfile, operation: AiOperation): 'chat' | 'vision-chat' | 'deepseek-ocr' {
  if (operation === 'ocr') return profile.protocol === 'deepseek' ? 'deepseek-ocr' : 'vision-chat';
  if (operation === 'vision-tags') return 'vision-chat';
  return 'chat';
}

/** 该档案是否能承担这个用途（能力开关与协议都要对得上）。 */
export function canUseOperation(profile: AiProviderProfile, operation: AiOperation): boolean {
  if (!profile.enabledCapabilities.includes(capabilityOf(operation))) return false;
  if (operation === 'ocr' && profile.protocol !== 'deepseek' && !profile.enabledCapabilities.includes('vision')) {
    return false;
  }
  return true;
}

/** 一次发送的「目的地签名」：供应商、地址、模型、调用方式任一变化都要重新确认。 */
export function destinationSignature(settings: AiProviderSettings, operation: AiOperation): string {
  const route = settings.routes[operation];
  if (!route) return '';
  const profile = settings.profiles.find((item) => item.id === route.profileId);
  if (!profile) return '';
  return [profile.id, profile.baseUrl, profile.model, route.method].join('|');
}

/** 旧的发送确认是否仍然有效。切换目标后签名为空或不同，都必须重新确认。 */
export function consentSatisfied(
  consent: string | null,
  settings: AiProviderSettings,
  operation: AiOperation,
): boolean {
  const signature = destinationSignature(settings, operation);
  return signature !== '' && consent === signature;
}

/** 把一次发送的提示文案写给人看：金额未知时按供应商计费。 */
export function sendNotice(settings: AiProviderSettings, operation: AiOperation): string {
  const route = settings.routes[operation];
  const profile = route ? settings.profiles.find((item) => item.id === route.profileId) : undefined;
  const name = profile?.name ?? '所选供应商';
  if (profile?.protocol === 'deepseek' && route?.method === 'deepseek-ocr') {
    return '这些图片会发送到「' + name + '」的专用 OCR 接口，按页计费。';
  }
  return '这些内容会发送到「' + name + '」，按该供应商计费。';
}

export interface AiProviderSettingsPanelProps {
  settings: AiProviderSettings;
  keyStatus: Record<string, boolean>;
  probes: Partial<Record<AiOperation, AiProbeResult>>;
  busy: boolean;
  message: string | null;
  onChange: (settings: AiProviderSettings) => void;
  onSaveKey: (profileId: string, key: string) => void;
  onForgetKey: (profileId: string) => void;
  onProbe: (operation: AiOperation) => void;
}

export function AiProviderSettingsPanel({
  settings,
  keyStatus,
  probes,
  busy,
  message,
  onChange,
  onSaveKey,
  onForgetKey,
  onProbe,
}: AiProviderSettingsPanelProps) {
  function patchProfile(id: string, patch: Partial<AiProviderProfile>): void {
    onChange({
      ...settings,
      profiles: settings.profiles.map((profile) => (profile.id === id ? { ...profile, ...patch } : profile)),
    });
  }

  function toggleCapability(profile: AiProviderProfile, capability: AiProviderProfile['enabledCapabilities'][number]): void {
    const has = profile.enabledCapabilities.includes(capability);
    const next = has
      ? profile.enabledCapabilities.filter((item) => item !== capability)
      : [...profile.enabledCapabilities, capability];
    patchProfile(profile.id, { enabledCapabilities: next });
  }

  function removeProfile(id: string): void {
    const profiles = settings.profiles.filter((profile) => profile.id !== id);
    const routes = { ...settings.routes };
    for (const operation of AI_OPERATIONS) {
      if (routes[operation]?.profileId === id) delete routes[operation];
    }
    onChange({ profiles, routes });
  }

  function chooseRoute(operation: AiOperation, profileId: string): void {
    const routes = { ...settings.routes };
    if (profileId === '') {
      delete routes[operation];
      onChange({ ...settings, routes });
      return;
    }
    const profile = settings.profiles.find((item) => item.id === profileId);
    if (!profile) return;
    routes[operation] = { profileId, method: defaultMethod(profile, operation) };
    onChange({ ...settings, routes });
  }

  function routeSummary(operation: AiOperation): string {
    const route = settings.routes[operation];
    const profile = route ? settings.profiles.find((item) => item.id === route.profileId) : undefined;
    if (!route || !profile) return '未配置';
    return profile.name + ' · ' + route.method;
  }

  const usable = (operation: AiOperation) => settings.profiles.filter((profile) => canUseOperation(profile, operation));

  return (
    <div className="space-y-4 rounded-xl border border-border bg-background/40 p-4" data-testid="ai-provider-settings">
      <div className="space-y-1">
        <p className="text-sm font-medium">模型供应商</p>
        <p className="text-xs text-muted-foreground">
          文本标签、视觉标签与图片识别可以分别走不同供应商。密钥只保存在本机。
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {PROVIDER_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => onChange({ ...settings, profiles: [...settings.profiles, profileFromPreset(preset, settings.profiles)] })}
          >
            {'+ ' + preset.label}
          </button>
        ))}
      </div>

      {settings.profiles.length === 0 ? (
        <p className="text-xs text-destructive">还没有供应商，请从上面的模板添加一个。</p>
      ) : null}

      <div className="space-y-3">
        {settings.profiles.map((profile) => (
          <div key={profile.id} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">{profile.name}</span>
              <span className={chipClass}>
                {profile.auth === 'none'
                  ? '无需 API Key'
                  : keyStatus[profile.id] === true
                    ? '已设置 API Key'
                    : '未设置：重启后需要重新输入 API Key'}
              </span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1">
                <span className={labelClass}>显示名</span>
                <input
                  className={inputClass}
                  value={profile.name}
                  disabled={busy}
                  onChange={(event) => patchProfile(profile.id, { name: event.target.value })}
                />
              </label>
              <label className="space-y-1">
                <span className={labelClass}>模型 ID</span>
                <input
                  className={inputClass}
                  value={profile.model}
                  placeholder="例如 deepseek-chat"
                  disabled={busy}
                  onChange={(event) => patchProfile(profile.id, { model: event.target.value })}
                />
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className={labelClass}>API 地址</span>
                <input
                  className={inputClass}
                  value={profile.baseUrl}
                  placeholder="https://"
                  disabled={busy}
                  onChange={(event) => patchProfile(profile.id, { baseUrl: event.target.value })}
                />
              </label>
              <label className="space-y-1">
                <span className={labelClass}>认证方式</span>
                <select
                  className={inputClass}
                  value={profile.auth}
                  disabled={busy}
                  onChange={(event) => patchProfile(profile.id, { auth: event.target.value === 'none' ? 'none' : 'bearer' })}
                >
                  <option value="bearer">Bearer（填 API Key）</option>
                  <option value="none">无认证（本机端点）</option>
                </select>
              </label>
              <div className="space-y-1">
                <span className={labelClass}>可用能力</span>
                <div className="flex flex-wrap gap-2 pt-1">
                  {(['text', 'vision', 'deepseek-ocr'] as const).map((capability) => (
                    <label key={capability} className="flex items-center gap-1 text-xs">
                      <input
                        type="checkbox"
                        checked={profile.enabledCapabilities.includes(capability)}
                        disabled={busy}
                        onChange={() => toggleCapability(profile, capability)}
                      />
                      {CAPABILITY_LABELS[capability]}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {profile.auth === 'bearer' ? (
                <div className="flex flex-1 flex-wrap gap-2">
                  <input
                    type="password"
                    className={inputClass + ' flex-1'}
                    placeholder="sk-…（输入后保存）"
                    disabled={busy}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value.trim() === '') return;
                      onSaveKey(profile.id, value);
                      event.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy || keyStatus[profile.id] !== true}
                    onClick={() => onForgetKey(profile.id)}
                  >
                    清除密钥
                  </button>
                </div>
              ) : null}
              <button type="button" className={buttonClass} disabled={busy} onClick={() => removeProfile(profile.id)}>
                删除此供应商
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="space-y-3">
        <p className="text-sm font-medium">用途分配</p>
        {AI_OPERATIONS.map((operation) => {
          const options = usable(operation);
          return (
            <div key={operation} className="grid items-center gap-2 sm:grid-cols-[8rem_1fr_auto]">
              <span className={labelClass}>{OPERATION_LABELS[operation]}</span>
              <select
                className={inputClass}
                value={settings.routes[operation]?.profileId ?? ''}
                disabled={busy}
                onChange={(event) => chooseRoute(operation, event.target.value)}
              >
                <option value="">未配置</option>
                {options.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
              <button type="button" className={buttonClass} disabled={busy || !settings.routes[operation]} onClick={() => onProbe(operation)}>
                测试连接
              </button>
              <span className="text-xs text-muted-foreground sm:col-span-2">
                {'当前：' + routeSummary(operation)}
                {settings.routes[operation] === undefined && options.length === 0
                  ? '（没有可用供应商：需要启用「' + CAPABILITY_LABELS[capabilityOf(operation)] + '」能力）'
                  : ''}
                {probes[operation]
                  ? probes[operation]!.verified
                    ? ' · 连接正常'
                    : ' · ' + probes[operation]!.detail
                  : ''}
              </span>
            </div>
          );
        })}
      </div>

      {message ? <p className="text-xs text-muted-foreground">{message}</p> : null}
    </div>
  );
}
