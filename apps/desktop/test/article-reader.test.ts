import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CHAPTER_READ_THRESHOLD,
  charsPerLineForWidth,
  consumeLegacyReaderLayoutPrefs,
  DEFAULT_READER_LAYOUT_PREFS,
  estimateReadingMinutes,
  loadReaderLayoutPrefs,
  nextChapterDisabledLabel,
  resolveReaderBackLabel,
  saveReaderLayoutPrefs,
} from '../src/reading/readerPrefs.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe('文章阅读器偏好与文案助手', () => {
  it('默认排版偏好为 40em 与开启段首缩进，并可往返持久化', () => {
    const store = memoryStorage();
    expect(loadReaderLayoutPrefs(store)).toEqual(DEFAULT_READER_LAYOUT_PREFS);

    saveReaderLayoutPrefs({ columnWidth: '46em', textIndent: false }, store);
    expect(loadReaderLayoutPrefs(store)).toEqual({ columnWidth: '46em', textIndent: false });
  });

  it('损坏 JSON、非法字段或存储异常时安全回退默认值', () => {
    expect(loadReaderLayoutPrefs(null)).toEqual(DEFAULT_READER_LAYOUT_PREFS);
    expect(loadReaderLayoutPrefs(memoryStorage({ tpr_reader_layout_prefs_v1: '{bad' }))).toEqual(
      DEFAULT_READER_LAYOUT_PREFS,
    );
    expect(
      loadReaderLayoutPrefs(
        memoryStorage({
          tpr_reader_layout_prefs_v1: JSON.stringify({ columnWidth: '99em', textIndent: 'yes' }),
        }),
      ),
    ).toEqual(DEFAULT_READER_LAYOUT_PREFS);

    const brokenStore = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadReaderLayoutPrefs(brokenStore)).toEqual(DEFAULT_READER_LAYOUT_PREFS);
    expect(() =>
      saveReaderLayoutPrefs({ columnWidth: '34em', textIndent: true }, brokenStore),
    ).not.toThrow();
  });

  it('consumeLegacyReaderLayoutPrefs 一次性读取并清除旧 localStorage 配置', () => {
    const store = memoryStorage({
      tpr_reader_layout_prefs_v1: JSON.stringify({ columnWidth: '34em', textIndent: false }),
    });
    expect(consumeLegacyReaderLayoutPrefs(store)).toEqual({
      columnWidth: '34em',
      textIndent: false,
    });
    // 第二次消费应返回 null（旧键已清除）
    expect(consumeLegacyReaderLayoutPrefs(store)).toBeNull();
  });

  it('按 600 字/分钟估算阅读时长，最少 1 分钟', () => {
    expect(estimateReadingMinutes(0)).toBe(1);
    expect(estimateReadingMinutes(200)).toBe(1);
    expect(estimateReadingMinutes(1800)).toBe(3);
    expect(estimateReadingMinutes(16800)).toBe(28);
  });

  it('版心宽度换算单行汉字数与末章文案符合 reader.html 规范', () => {
    expect(charsPerLineForWidth('34em')).toBe(32);
    expect(charsPerLineForWidth('40em')).toBe(38);
    expect(charsPerLineForWidth('46em')).toBe(44);
    expect(CHAPTER_READ_THRESHOLD).toBe(0.92);

    expect(nextChapterDisabledLabel('completed')).toBe('已是最终话 · 全文完');
    expect(nextChapterDisabledLabel('ongoing')).toBe('已是最新一话 · 敬请期待');
    expect(nextChapterDisabledLabel(null)).toBe('短篇 · 全文完');
  });

  it('按来源参数或历史栈解析阅读器返回文案', () => {
    expect(resolveReaderBackLabel(true, '?from=library')).toBe('返回文章库');
    expect(resolveReaderBackLabel(false, '?from=favorites')).toBe('返回收藏夹');
    expect(resolveReaderBackLabel(true, '?fromLabel=秘封系列')).toBe('返回秘封系列');
    expect(resolveReaderBackLabel(true, '?fromLabel=返回精选推荐')).toBe('返回精选推荐');
    expect(resolveReaderBackLabel(true, '')).toBe('返回上一页');
    expect(resolveReaderBackLabel(false, '')).toBe('返回文章库');
  });
});

describe('文章阅读器样式规范（DESIGN.md & reader.html）', () => {
  const readerCss = readFileSync(new URL('../src/styles/reader.css', import.meta.url), 'utf8');

  it('严禁使用毛玻璃 backdrop-filter，全部为纯实色纸面', () => {
    expect(readerCss).not.toMatch(/backdrop-filter/i);
  });

  it('文末插图采用全宽无裁剪阅读流排版，包含返回态与 Toast 样式', () => {
    expect(readerCss).toMatch(/\.tpr-illus-img\s*\{[^}]*width:\s*100%/);
    expect(readerCss).toMatch(/\.tpr-illus-img\s*\{[^}]*max-height:\s*none/);
    expect(readerCss).toContain('.tpr-back-btn--reader');
    expect(readerCss).toContain('.tpr-paper-tooltip');
    expect(readerCss).toContain('.tpr-reader-toast');
  });
});
