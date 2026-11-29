import { afterEach, describe, expect, it } from 'vitest';
import type { ImportChapter } from '@tpr/core';
import {
  aiErrorMessage,
  filterSuggestedTags,
  parseOcrResponse,
  setAiTransport,
  suggestTags,
  type AiTransport,
  type TagCandidate,
} from '../src/editor/import-api.js';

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
});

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
    expect(aiErrorMessage(500)).toMatch(/DeepSeek/);
  });
});
