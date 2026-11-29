/**
 * 供应商设置面板的渲染冒烟与纯函数测试。
 *
 * 与仓库其他组件测试一致：用 react-dom/server 静态渲染，不依赖 jsdom；
 * 交互行为（选择、切换、确认）通过导出的纯函数验证。
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AiProviderSettingsPanel,
  consentSatisfied,
  destinationSignature,
  profileFromPreset,
  PROVIDER_PRESETS,
  type AiProviderSettingsPanelProps,
} from '../src/editor/AiProviderSettings.js';
import type { AiProviderSettings } from '../src/editor/ai-provider.js';

function makeSettings(): AiProviderSettings {
  return {
    profiles: [
      {
        id: 'ds',
        name: 'DeepSeek',
        protocol: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        auth: 'bearer',
        enabledCapabilities: ['text', 'deepseek-ocr'],
      },
      {
        id: 'or',
        name: 'OpenRouter',
        protocol: 'openai-compatible',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'qwen/qwen-vl',
        auth: 'bearer',
        enabledCapabilities: ['vision', 'deepseek-ocr'],
      },
    ],
    routes: {
      'text-tags': { profileId: 'ds', method: 'chat' },
      'vision-tags': { profileId: 'or', method: 'vision-chat' },
      ocr: { profileId: 'or', method: 'vision-chat' },
    },
  };
}

function render(overrides: Partial<AiProviderSettingsPanelProps> = {}): string {
  const props: AiProviderSettingsPanelProps = {
    settings: makeSettings(),
    keyStatus: { ds: true, or: true },
    probes: {},
    busy: false,
    message: null,
    onChange: () => {},
    onSaveKey: () => {},
    onForgetKey: () => {},
    onProbe: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(createElement(AiProviderSettingsPanel, props));
}

describe('AiProviderSettingsPanel', () => {
  it('selectsIndependentProvidersForTagsAndOcr', () => {
    const html = render();
    expect(html).toContain('文本标签');
    expect(html).toContain('视觉标签');
    expect(html).toContain('图片识别文字');
    // 三种用途各走各自的路由，摘要里能看到不同的供应商名字。
    expect(html).toContain('当前：DeepSeek · chat');
    expect(html).toContain('当前：OpenRouter · vision-chat');
    // 下拉框里两种供应商都可供选择。
    expect(html).toContain('<option value="ds" selected="">DeepSeek</option>');
    expect(html).toContain('<option value="or" selected="">OpenRouter</option>');
  });

  it('requiresFreshConsentAfterProviderSwitch', () => {
    const before = makeSettings();
    const signature = destinationSignature(before, 'text-tags');
    expect(signature).not.toBe('');
    expect(consentSatisfied(signature, before, 'text-tags')).toBe(true);
    // 同一个档案改模型也要重新确认。
    const modelChanged: AiProviderSettings = {
      ...before,
      profiles: before.profiles.map((profile) =>
        profile.id === 'ds' ? { ...profile, model: 'deepseek-reasoner' } : profile,
      ),
    };
    expect(destinationSignature(modelChanged, 'text-tags')).not.toBe(signature);
    expect(consentSatisfied(signature, modelChanged, 'text-tags')).toBe(false);
    // 换供应商同样失效。
    const switched: AiProviderSettings = {
      ...before,
      routes: { ...before.routes, 'text-tags': { profileId: 'or', method: 'chat' } },
    };
    expect(consentSatisfied(signature, switched, 'text-tags')).toBe(false);
    // 路由被删掉时也没有可用的确认。
    const cleared: AiProviderSettings = { ...before, routes: { ...before.routes } };
    delete cleared.routes['text-tags'];
    expect(consentSatisfied(null, cleared, 'text-tags')).toBe(false);
  });

  it('disablesVisionWhenCapabilityUnavailable', () => {
    const settings: AiProviderSettings = {
      profiles: [
        {
          id: 'txt',
          name: '纯文本端点',
          protocol: 'openai-compatible',
          baseUrl: 'https://text.example.com/v1',
          model: 'text-model',
          auth: 'bearer',
          enabledCapabilities: ['text'],
        },
      ],
      routes: { 'text-tags': { profileId: 'txt', method: 'chat' } },
    };
    const html = render({ settings });
    expect(html).toContain('没有可用供应商');
    expect(html).toContain('「视觉」');
    // 视觉用途的下拉里不应该出现这个档案（能力未启用）。
    const visionSection = html.split('视觉标签')[1] ?? '';
    expect(visionSection.includes('<option value="txt">纯文本端点</option>')).toBe(false);
  });

  it('handlesRestartWithoutStoredKey', () => {
    const html = render({ keyStatus: { ds: false, or: false } });
    expect(html).toContain('重启后需要重新输入 API Key');
    // 本机无认证端点不应显示重新输入提示。
    const local = render({
      settings: {
        ...makeSettings(),
        profiles: [
          {
            id: 'ollama',
            name: 'Ollama',
            protocol: 'openai-compatible',
            baseUrl: 'http://localhost:11434/v1',
            model: 'qwen2.5',
            auth: 'none',
            enabledCapabilities: ['text'],
          },
        ],
      },
    });
    expect(local).toContain('无需 API Key');
  });

  it('offersDeepSeekOpenRouterOllamaAndCustomPresets', () => {
    const html = render();
    for (const preset of PROVIDER_PRESETS) {
      expect(html).toContain('+ ' + preset.label);
    }
    expect(PROVIDER_PRESETS.map((preset) => preset.baseUrl)).toEqual([
      'https://api.deepseek.com',
      'https://openrouter.ai/api/v1',
      'http://localhost:11434/v1',
      '',
    ]);
    const created = profileFromPreset(PROVIDER_PRESETS[0]!, makeSettings().profiles);
    expect(created.id).toBe('deepseek');
    expect(created.enabledCapabilities).toEqual(['text', 'vision', 'deepseek-ocr']);
    const again = profileFromPreset(PROVIDER_PRESETS[0]!, [...makeSettings().profiles, created]);
    expect(again.id).toBe('deepseek-2');
  });
});
