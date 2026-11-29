import { afterEach, describe, expect, it } from 'vitest';
import type { ImportChapter } from '@tpr/core';
import {
  aiErrorMessage,
  aiErrorText,
  filterSuggestedTags,
  parseOcrResponse,
  probeAiRoute,
  recognizeImageDetailed,
  setAiProviderSettings,
  setAiTransport,
  suggestTags,
  type AiTransport,
  type TagCandidate,
} from '../src/editor/import-api.js';
import type { AiOperation, AiProviderSettings, AiRoute } from '../src/editor/ai-provider.js';

const signal = (): AbortSignal => new AbortController().signal;

const candidates: TagCandidate[] = [
  { id: 'tag-char-1', category: 'character', name: '博丽灵梦', aliases: ['灵梦'] },
  { id: 'tag-char-2', category: 'character', name: '雾雨魔理沙', aliases: ['魔理沙'] },
  { id: 'tag-plot-1', category: 'plot', name: '异变', aliases: [] },
];

function chapter(overrides: Partial<ImportChapter> = {}): ImportChapter {
  return {
    key: 'chapter-1',
    title: '月面旅行',
    markdown: '灵梦和魔理沙出发了。',
    blockIds: [],
    imageIds: [],
    characterTagIds: [],
    plotTagIds: [],
    ...overrides,
  };
}

afterEach(() => {
  setAiTransport(null);
  setAiProviderSettings(null);
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function imageFile(): File {
  return new File([PNG], 'page.png', { type: 'image/png' });
}

function settingsWith(routes: Partial<Record<AiOperation, AiRoute>>): AiProviderSettings {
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
    routes,
  };
}

describe('标签建议：只接受真实候选', () => {
  it('filtersInventedAndWrongCategoryIds', () => {
    const modelOutput = [
      '```json',
      JSON.stringify({
        characterTagIds: ['tag-char-1', 'tag-plot-1', 'tag-made-up', 'tag-char-1'],
        plotTagIds: ['tag-plot-1', 'tag-char-1', 'tag-fake'],
      }),
      '```',
    ].join('\n');

    expect(filterSuggestedTags(modelOutput, candidates)).toEqual({
      characterTagIds: ['tag-char-1'],
      plotTagIds: ['tag-plot-1'],
    });
  });

  it('returnsEmptyWhenNoCandidates', async () => {
    let calls = 0;
    setAiTransport({
      chat: async () => {
        calls += 1;
        return {};
      },
      ocr: async () => ({}),
    });

    const result = await suggestTags(chapter(), [], [], signal());
    expect(result).toEqual({ characterTagIds: [], plotTagIds: [] });
    expect(calls).toBe(0);
  });

  it('asksForJsonAndFiltersTransportResult', async () => {
    let promptText = '';
    const transport: AiTransport = {
      chat: async (payload) => {
        promptText = payload.messages.map((message) => message.content).join('\n');
        return { choices: [{ message: { content: '{"characterTagIds":["tag-char-2","tag-plot-1"],"plotTagIds":[]}' } }] };
      },
      ocr: async () => ({}),
    };
    setAiTransport(transport);

    const result = await suggestTags(chapter(), candidates, [], signal());
    expect(result).toEqual({ characterTagIds: ['tag-char-2'], plotTagIds: [] });
    expect(promptText).toContain('博丽灵梦');
    expect(promptText).toContain('月面旅行');
    expect(promptText).toContain('JSON');
  });
});

describe('OCR 响应', () => {
  it('marksTruncatedOcrAsIncomplete', () => {
    const result = parseOcrResponse({
      pages: [
        { index: 0, text: '第一页', finish_reason: 'stop' },
        { index: 1, text: '第二页', finish_reason: 'length' },
      ],
    });

    expect(result.text).toBe('第一页\n第二页');
    expect(result.incomplete).toBe(true);
    expect(result.notices.join('')).toContain('第 2 页');

    const complete = parseOcrResponse({
      pages: [{ index: 0, text: '整页', finish_reason: 'stop' }],
    });
    expect(complete.incomplete).toBe(false);
    expect(complete.notices).toEqual([]);
  });

  it('surfacesProviderErrorPayload', () => {
    expect(() => parseOcrResponse({ error: { message: 'quota exceeded', code: 'insufficient_balance' } })).toThrow(
      /quota exceeded/,
    );
  });
});

describe('AI 错误文案', () => {
  it('reportsAuthQuotaAndTimeout', () => {
    expect(aiErrorMessage(401)).toMatch(/API Key/);
    expect(aiErrorMessage(402)).toMatch(/余额/);
    expect(aiErrorMessage(429)).toMatch(/频繁|额度/);
    expect(aiErrorMessage(0, 'AI_TIMEOUT')).toMatch(/超时/);
    expect(aiErrorMessage(500)).toMatch(/请求失败/);
    expect(aiErrorMessage(0, 'AI_NETWORK')).toMatch(/无法连接/);
    expect(aiErrorMessage(0, 'AI_BAD_RESPONSE')).toMatch(/无法解析/);
  });
});
describe('按用途路由到不同供应商', () => {
  it('usesSelectedProfileForEachOperation', async () => {
    const seen: string[] = [];
    setAiTransport({
      chat: async (payload) => {
        seen.push(payload.route.baseUrl + '|' + payload.route.model + '|' + payload.route.method);
        return { choices: [{ message: { content: '{"characterTagIds":[],"plotTagIds":[]}' } }] };
      },
      ocr: async (payload) => {
        seen.push(payload.route.baseUrl + '|' + payload.route.method);
        return { pages: [{ index: 0, text: '图里的字' }] };
      },
    });
    setAiProviderSettings(
      settingsWith({
        'text-tags': { profileId: 'ds', method: 'chat' },
        'vision-tags': { profileId: 'or', method: 'vision-chat' },
        ocr: { profileId: 'ds', method: 'deepseek-ocr' },
      }),
    );

    await suggestTags(chapter(), candidates, [], signal());
    await suggestTags(chapter({ markdown: '' }), candidates, [{ id: 'img', file: imageFile() }], signal());
    const ocr = await recognizeImageDetailed({ id: 'img', file: imageFile() }, signal());

    expect(seen).toEqual([
      'https://api.deepseek.com|deepseek-flash|chat',
      'https://openrouter.ai/api/v1|qwen/qwen-vl|vision-chat',
      'https://api.deepseek.com|deepseek-ocr',
    ]);
    expect(ocr.text).toBe('图里的字');
  });

  it('fallsBackWhenJsonModeUnsupported', async () => {
    const modes: boolean[] = [];
    setAiTransport({
      chat: async (payload) => {
        modes.push(payload.json);
        if (modes.length === 1) throw new Error('AI_JSON_UNSUPPORTED: response_format is not supported');
        return { choices: [{ message: { content: '{"characterTagIds":["tag-char-1"],"plotTagIds":[]}' } }] };
      },
      ocr: async () => ({}),
    });
    setAiProviderSettings(null);

    const result = await suggestTags(chapter(), candidates, [], signal());
    expect(modes).toEqual([true, false]);
    expect(result.characterTagIds).toEqual(['tag-char-1']);
  });

  it('visionFailureKeepsTextRouteAvailable', async () => {
    let calls = 0;
    setAiTransport({
      chat: async (payload) => {
        calls += 1;
        if (payload.route.method === 'vision-chat') {
          throw new Error('AI_403: model does not accept images');
        }
        return '{"characterTagIds":[],"plotTagIds":[]}';
      },
      ocr: async () => ({}),
    });
    setAiProviderSettings(
      settingsWith({
        'text-tags': { profileId: 'ds', method: 'chat' },
        'vision-tags': { profileId: 'or', method: 'vision-chat' },
      }),
    );

    const vision = await probeAiRoute('vision-tags', signal());
    expect(vision.verified).toBe(false);
    expect(vision.capability).toBe('vision');
    expect(vision.detail).toMatch(/拒绝/);

    const text = await probeAiRoute('text-tags', signal());
    expect(text.verified).toBe(true);
    expect(calls).toBe(2);
  });

  it('neverRetriesAgainstAnotherProvider', async () => {
    let calls = 0;
    const urls: string[] = [];
    setAiTransport({
      chat: async (payload) => {
        calls += 1;
        urls.push(payload.route.baseUrl);
        throw new Error('AI_402: Insufficient Balance');
      },
      ocr: async () => ({}),
    });
    setAiProviderSettings(
      settingsWith({
        'text-tags': { profileId: 'ds', method: 'chat' },
        ocr: { profileId: 'or', method: 'vision-chat' },
      }),
    );

    await expect(suggestTags(chapter(), candidates, [], signal())).rejects.toThrow(/AI_402/);
    expect(calls).toBe(1);
    expect(urls).toEqual(['https://api.deepseek.com']);
  });

  it('normalizesVisionChatIntoOcrResult', async () => {
    setAiTransport({
      chat: async () => ({ choices: [{ message: { content: '第一行\n第二行' } }] }),
      ocr: async () => ({}),
    });
    setAiProviderSettings(settingsWith({ ocr: { profileId: 'or', method: 'vision-chat' } }));

    const result = await recognizeImageDetailed({ id: 'img', file: imageFile() }, signal());
    expect(result.text).toBe('第一行\n第二行');
    expect(result.incomplete).toBe(false);
    expect(result.notices.join('')).toMatch(/视觉模型/);
  });

  it('mapsNativeCodesToReadableText', () => {
    expect(aiErrorText(new Error('AI_401: bad key'))).toMatch(/API Key/);
    expect(aiErrorText(new Error('AI_402: x'))).toMatch(/余额/);
    expect(aiErrorText(new Error('AI_429: x'))).toMatch(/频繁|额度/);
    expect(aiErrorText(new Error('AI_TIMEOUT: x'))).toMatch(/超时/);
    expect(aiErrorText(new Error('AI_NO_KEY: x'))).toMatch(/API Key/);
    expect(aiErrorText(new Error('AI_MODEL_UNAVAILABLE: x'))).toMatch(/模型/);
  });
});
