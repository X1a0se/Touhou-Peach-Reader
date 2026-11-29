import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AI_PROVIDER_SETTINGS,
  missingKeyProfiles,
  normalizeProviderSettings,
  profileById,
  providerHint,
  routeFor,
  serializeProviderSettings,
  validateProviderBaseUrl,
  type AiProviderSettings,
} from '../src/editor/ai-provider.js';

function settingsWith(patch: Partial<AiProviderSettings>): AiProviderSettings {
  return normalizeProviderSettings({ ...DEFAULT_AI_PROVIDER_SETTINGS, ...patch });
}

describe('模型供应商配置', () => {
  it('migratesDeepSeekDefaultRoutes', () => {
    for (const raw of [undefined, null, {}, { profiles: [], routes: {} }]) {
      const settings = normalizeProviderSettings(raw);
      expect(settings.profiles).toHaveLength(1);
      const profile = settings.profiles[0]!;
      expect(profile.id).toBe('deepseek');
      expect(profile.baseUrl).toBe('https://api.deepseek.com');
      expect(profile.model).toBe('deepseek-flash');
      expect(profile.auth).toBe('bearer');
      expect(settings.routes['text-tags']).toEqual({ profileId: 'deepseek', method: 'chat' });
      expect(settings.routes['vision-tags']).toEqual({
        profileId: 'deepseek',
        method: 'vision-chat',
      });
      expect(settings.routes.ocr).toEqual({ profileId: 'deepseek', method: 'deepseek-ocr' });
    }
  });

  it('neverSerializesCredentials', () => {
    const smuggled = {
      profiles: [
        {
          ...DEFAULT_AI_PROVIDER_SETTINGS.profiles[0]!,
          apiKey: 'sk-secret-value',
          key: 'sk-secret-value',
          token: 'sk-secret-value',
        },
      ],
      routes: DEFAULT_AI_PROVIDER_SETTINGS.routes,
      credential: 'sk-secret-value',
    };
    const text = serializeProviderSettings(normalizeProviderSettings(smuggled));
    expect(text).not.toContain('sk-secret-value');
    expect(text).not.toContain('apiKey');
    expect(text).not.toContain('token');
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['profiles', 'routes']);
    const first = (parsed.profiles as Record<string, unknown>[])[0]!;
    expect(Object.keys(first).sort()).toEqual([
      'auth',
      'baseUrl',
      'enabledCapabilities',
      'id',
      'model',
      'name',
      'protocol',
    ]);
  });

  it('rejectsCloudHttpAndCredentials', () => {
    expect(validateProviderBaseUrl('https://api.deepseek.com')).toBe('https://api.deepseek.com');
    expect(validateProviderBaseUrl('https://openrouter.ai/api/v1/')).toBe(
      'https://openrouter.ai/api/v1',
    );
    expect(validateProviderBaseUrl('http://localhost:11434/v1')).toBe(
      'http://localhost:11434/v1',
    );
    expect(validateProviderBaseUrl('http://127.0.0.1:11434/v1')).toBe(
      'http://127.0.0.1:11434/v1',
    );
    for (const bad of [
      'http://api.example.com/v1',
      'https://user:pass@api.example.com/v1',
      'https://api.example.com/v1?key=1',
      'https://api.example.com/v1#top',
      'ftp://api.example.com/v1',
      'api.example.com',
      '',
    ]) {
      expect(() => validateProviderBaseUrl(bad), bad).toThrow();
    }
  });

  it('keepsProvidersIndependentPerOperation', () => {
    const settings = settingsWith({
      profiles: [
        {
          id: 'cloud',
          name: '云端',
          protocol: 'openai-compatible',
          baseUrl: 'https://openrouter.ai/api/v1',
          model: 'vendor/model-x',
          auth: 'bearer',
          enabledCapabilities: ['text', 'vision'],
        },
        {
          id: 'local',
          name: '本机',
          protocol: 'openai-compatible',
          baseUrl: 'http://localhost:11434/v1',
          model: 'qwen2.5',
          auth: 'none',
          enabledCapabilities: ['text'],
        },
      ],
      routes: {
        'text-tags': { profileId: 'cloud', method: 'chat' },
        ocr: { profileId: 'cloud', method: 'deepseek-ocr' },
        'vision-tags': { profileId: 'local', method: 'vision-chat' },
      },
    });
    expect(profileById(settings, 'cloud')?.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(routeFor(settings, 'text-tags')).toEqual({ profileId: 'cloud', method: 'chat' });
    // deepseek-ocr 只属于 deepseek 协议；openai-compatible 上的 OCR 路由被丢弃。
    expect(routeFor(settings, 'ocr')).toBeNull();
    // 本机配置没声明视觉能力，视觉路由被丢弃。
    expect(routeFor(settings, 'vision-tags')).toBeNull();
  });

  it('dropsRoutesPointingAtMissingProfiles', () => {
    const settings = settingsWith({
      profiles: [
        {
          id: 'only',
          name: '唯一',
          protocol: 'openai-compatible',
          baseUrl: 'https://example.com/v1',
          model: 'm',
          auth: 'none',
          enabledCapabilities: ['text'],
        },
      ],
      routes: {
        'text-tags': { profileId: 'gone', method: 'chat' },
        'vision-tags': { profileId: 'gone', method: 'vision-chat' },
      },
    });
    expect(routeFor(settings, 'text-tags')).toBeNull();
    expect(routeFor(settings, 'vision-tags')).toBeNull();
    expect(settings.routes.ocr).toBeUndefined();
  });
});describe('供应商配置持久化', () => {
  function memoryStorage(): { getItem(k: string): string | null; setItem(k: string, v: string): void } {
    const map = new Map<string, string>();
    return {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
    };
  }

  it('roundTripsWithoutCredentials', async () => {
    const { readProviderSettings, writeProviderSettings, AI_PROVIDER_STORAGE_KEY } =
      await import('../src/editor/ai-provider-store.js');
    const storage = memoryStorage();
    const written = writeProviderSettings(storage, DEFAULT_AI_PROVIDER_SETTINGS);
    expect(written.profiles[0]?.model).toBe('deepseek-flash');
    const raw = storage.getItem(AI_PROVIDER_STORAGE_KEY) ?? '';
    expect(raw).not.toContain('sk-');
    expect(readProviderSettings(storage).routes.ocr?.method).toBe('deepseek-ocr');
  });

  it('fallsBackToDefaultsOnCorruptStorage', async () => {
    const { readProviderSettings, AI_PROVIDER_STORAGE_KEY } = await import(
      '../src/editor/ai-provider-store.js',
    );
    const storage = memoryStorage();
    storage.setItem(AI_PROVIDER_STORAGE_KEY, '{not json');
    expect(readProviderSettings(storage).profiles[0]?.id).toBe('deepseek');
  });
});
describe('缺 Key 的供应商', () => {
  it('listsBearerProfilesWithoutKey', () => {
    const settings = normalizeProviderSettings({
      profiles: [
        { ...DEFAULT_AI_PROVIDER_SETTINGS.profiles[0]! },
        {
          id: 'ollama',
          name: 'Ollama（本机）',
          protocol: 'openai-compatible',
          baseUrl: 'http://localhost:11434/v1',
          model: 'qwen2.5-vl',
          auth: 'none',
          enabledCapabilities: ['text', 'vision'],
        },
        {
          id: 'openrouter',
          name: 'OpenRouter',
          protocol: 'openai-compatible',
          baseUrl: 'https://openrouter.ai/api/v1',
          model: 'qwen/qwen-vl',
          auth: 'bearer',
          enabledCapabilities: ['text', 'vision'],
        },
      ],
    });
    expect(missingKeyProfiles(settings, { deepseek: true, openrouter: false })).toEqual([
      'OpenRouter',
    ]);
    expect(missingKeyProfiles(settings, { deepseek: true, openrouter: true })).toEqual([]);
  });
});
describe('供应商入口提示', () => {
  it('explainsKeyIsOptionalInTextMode', () => {
    const hint = providerHint(true, []);
    expect(hint).not.toBeNull();
    expect(hint!.warning).toBe(false);
    expect(hint!.text).toContain('不需要 API Key');
  });

  it('warnsAboutMissingKeysInNetworkMode', () => {
    const hint = providerHint(false, ['DeepSeek', 'OpenRouter']);
    expect(hint).not.toBeNull();
    expect(hint!.warning).toBe(true);
    expect(hint!.text).toContain('DeepSeek、OpenRouter');
  });

  it('staysQuietWhenEveryKeyIsReady', () => {
    expect(providerHint(false, [])).toBeNull();
  });
});
